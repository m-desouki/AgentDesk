// (0.2.49) What the page needs to offer a report about AgentDesk itself: the errors its hooks wrote to <state>/logs/hooks.log in
// the last PROBLEM_WINDOW_MS, one entry per kind of error, and which version runs where. Nothing is sent from here: the page
// shows the text to the owner, who opens a filled-in GitHub form and presses Submit there.
//
// The report ends up on a public page, so the text is cleaned here, before it reaches the browser: secrets (lib/redact.js),
// folders, the project's name, the user's and the machine's name, addresses. Best effort by pattern, like redact(): the owner
// still reads the text before it goes out, and the page says so.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openStateFile } = require('./state-file');
const { redact } = require('./redact');

const PROBLEM_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_READ_BYTES = 64 * 1024;
const MAX_PROBLEMS = 5;
const MAX_MESSAGE = 500;
const MAX_RAW_MESSAGE = 1000; // cut after the secrets are masked and before the patterns below run: some of those take long on a very long line
const CLOCK_SLACK_MS = 5 * 60 * 1000;
const LINE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s+(?:(session-guard|record-tokens|guard-kill|guard-checkout)\b\s*)?(\w*): (.*)$/;
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');

const escapeRe = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const realOf = (dir) => { try { return fs.realpathSync(dir); } catch { return dir; } };
const quiet = (read) => { try { return read() || ''; } catch { return ''; } };

// The folders and names to hide for one project: [text to find, what to write instead].
const privateWords = ({ root, stateDir, name }, { home = quiet(() => os.homedir()), user = quiet(() => os.userInfo().username), host = quiet(() => os.hostname()), pluginRoot = PLUGIN_ROOT } = {}) => {
  const folders = [[stateDir, '<state>'], [pluginRoot, '<plugin>'], [root, '<project>'], [home, '~']]
    .filter(([dir]) => dir && path.isAbsolute(dir) && dir !== path.parse(dir).root)
    .flatMap(([dir, mark]) => [...new Set([dir, realOf(dir)])].map((one) => [one, mark]))
    .sort((a, b) => b[0].length - a[0].length); // the inner folder first: the state folder is inside the project
  const names = [[name, '<project>'], [root && path.basename(root), '<project>'], [user, '<user>'], [host, '<host>'], [host.split('.')[0], '<host>']]
    .filter(([word]) => word && [...word].length > 2 && !/^(agentdesk|localhost)$/i.test(word))
    .sort((a, b) => b[0].length - a[0].length);
  return { folders, names };
};

// The plugin's and the state folder keep their file names (they say which file failed), and so does the project's
// .claude/monitor.json; every other path loses everything after its mark.
// Characters nobody can see go first: one inside a name or a folder would hide it from the patterns.
const withoutInvisible = (text) => text.replace(/\p{Cf}/gu, '').replace(/[\p{Cc}\p{Cs}]/gu, ' ');
const cleanText = (text, { folders, names }) => {
  let out = [...redact(withoutInvisible(String(text ?? '')).replace(/\s+/g, ' ').trim())].slice(0, MAX_RAW_MESSAGE).join('');
  for (const [dir, mark] of folders) out = out.replace(new RegExp(`${escapeRe(dir)}(?=$|\\.(?:\\s|$)|[/\\\\\\s'"\`:;,)\\]}>|])`, 'g'), mark);
  out = out
    // JSON.parse quotes a piece of the file it could not read
    .replace(/(?:\.{3})?"[^]*"(?:\.{3})?(?= is not valid JSON)/, '<text>')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"`]+/gi, '<url>')
    .replace(/(['"`])(?:~|\/|[A-Za-z]:[\\/])(?:(?!\1(?:[\s,;:.)\]}]|$)).)*\1/g, '$1<path>$1')
    .replace(/(['"`])<project>[\\/](?!\.claude[\\/]monitor\.json\1)(?:(?!\1(?:[\s,;:.)\]}]|$)).)*\1/g, '$1<project>/<path>$1')
    // without quotes a path ends at a space, unless the next word goes on with a slash (a folder name with a space in it)
    .replace(/<project>[\\/](?!\.claude[\\/]monitor\.json\b|<path>)[^\s'"`]+(?:\s[^\s'"`:]*[\\/][^\s'"`]*)*/g, '<project>/<path>')
    .replace(/(?<![\p{L}\p{N}_.~/\\]|<\w{1,9}>)(?:~[\\/]|\/(?=[^\s/])|[A-Za-z]:[\\/])[^\s'"`\]})]+(?:\s[^\s'"`:<]*[\\/][^\s'"`\]})]*)*/gu, '<path>')
    .replace(/[^\s@<>'"`]+@[^\s@<>'"`]+\.[^\s@<>'"`]+/g, '<email>')
    .replace(/\b(?!127\.0\.0\.1\b)\d{1,3}(?:\.\d{1,3}){3}\b/g, '<ip>');
  for (const [word, mark] of names) out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}_<])${escapeRe(word)}(?![\\p{L}\\p{N}_>])`, 'giu'), mark);
  const chars = [...out];
  return chars.length > MAX_MESSAGE ? `${chars.slice(0, MAX_MESSAGE - 1).join('')}…` : out;
};

// One line of hooks.log -> { at, source, event, message }; null for a line that is not the first line of an error.
const parseLine = (line) => {
  const found = LINE.exec(line);
  return found && { at: found[1], source: found[2] || 'record-agent', event: found[3], message: found[4] };
};

// The same error with another number or id in it (a pid, a temp file) is the same problem.
const keyOf = ({ source, event, message }) => crypto.createHash('sha1').update(JSON.stringify([source, event, message.replace(/[0-9a-f]{8,}|\d+/gi, '#')])).digest('hex').slice(0, 12);

const readTail = (file) => {
  const { fd, stat: { size } } = openStateFile(file);
  try {
    const start = Math.max(0, size - MAX_READ_BYTES);
    const buffer = Buffer.alloc(size - start);
    const read = fs.readSync(fd, buffer, 0, buffer.length, start);
    const lines = buffer.subarray(0, read).toString('utf8').split('\n');
    return start > 0 ? lines.slice(1) : lines;
  } finally { fs.closeSync(fd); }
};

// A log of errors AgentDesk writes about itself: the file under <state>/logs, and how one of its lines is read
// (the server's log is described in lib/server-errors.js).
const HOOKS_LOG = { file: 'hooks.log', parse: parseLine };

// Every error line of a log, cleaned. The server asks at each build of its state, so an unchanged file is cleaned once.
const lastClean = new Map(); // log file name -> { stamp, lines }
const cleanLines = (config, identity, log) => {
  const file = path.join(config.stateDir, 'logs', log.file);
  try {
    const { ino, size, mtimeMs } = fs.statSync(file);
    const stamp = JSON.stringify([file, ino, size, mtimeMs, config.name, identity]);
    if (lastClean.get(log.file)?.stamp !== stamp) {
      const words = privateWords(config, identity);
      const lines = readTail(file).map(log.parse).filter(Boolean).map((parsed) => ({ ...parsed, message: cleanText(parsed.message, words) }));
      lastClean.set(log.file, { stamp, lines: lines.map((line) => ({ ...line, key: keyOf(line) })) });
    }
    return lastClean.get(log.file).lines;
  } catch { return []; }
};

// [{ key, source, event, message, count, at }], the newest first; [] when there is no log or it cannot be read.
const readProblems = (config, { now = Date.now(), identity, log = HOOKS_LOG } = {}) => {
  const problems = new Map();
  for (const { key, ...problem } of cleanLines(config, identity, log)) {
    const age = now - Date.parse(problem.at);
    if (!(age <= PROBLEM_WINDOW_MS && age >= -CLOCK_SLACK_MS)) continue;
    const count = (problems.get(key)?.count || 0) + 1;
    problems.delete(key); // back to the end: the map stays in the order of the newest line of each
    problems.set(key, { key, source: problem.source, event: problem.event, message: problem.message, count, at: problem.at });
  }
  return [...problems.values()].reverse().slice(0, MAX_PROBLEMS);
};

const SYSTEM_NAMES = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' };
const aboutThisInstall = () => {
  let version = '';
  try { version = String(JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).version || ''); } catch {}
  return { version, system: `${SYSTEM_NAMES[process.platform] || process.platform} (${os.type()} ${os.release()}), Node ${process.version.slice(1)}` };
};

module.exports = { readProblems, aboutThisInstall, cleanText, privateWords, parseLine, PROBLEM_WINDOW_MS, MAX_MESSAGE };
