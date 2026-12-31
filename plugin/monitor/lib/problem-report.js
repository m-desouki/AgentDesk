// (0.2.49) What the page needs to offer a report about AgentDesk itself: the errors its hooks wrote to <state>/logs/hooks.log and
// (TASK-692) the labelled errors of the server's own log, in the last PROBLEM_WINDOW_MS, one entry per kind of error, and which version
// runs where. Nothing is sent from here: the page
// shows the text to the owner, who opens a filled-in GitHub form and presses Submit there.
//
// The report ends up on a public page, so the text is cleaned here, before it reaches the browser: secrets (lib/redact.js),
// folders and relative paths, the project's name, the user's login and full name, the machine's name, branch names, addresses and
// internal hosts. Best effort by pattern, like redact(): the owner still reads the text before it goes out, and the page says so.
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openStateFile } = require('./state-file');
const { redact } = require('./redact');
const { namesPattern, strictClean } = require('./strict-clean');
const { SERVER_LOG } = require('./server-errors');

const PROBLEM_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_READ_BYTES = 64 * 1024;
const MAX_PROBLEMS = 5;
const MAX_MESSAGE = 500;
const MAX_RAW_MESSAGE = 1000; // cut after the secrets are masked and before the patterns below run: some of those take long on a very long line
const CLOCK_SLACK_MS = 5 * 60 * 1000;
// The hooks that write hooks.log under their own name (`<time> guard-push: ...`, `<time> session-guard Stop: ...`); record-agent writes
// only the event's name. A line names a hook by a lower-case word with a dash in it; a hook not in this list is read as `other`, so a
// new hook's errors still reach the page (test/problem-report.test.js checks the list against plugin/hooks).
// The events a hook writes after its name; any other word there is read as `other`, so no free text reaches the report as an event.
const HOOK_EVENTS = ['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'SubagentStart', 'SubagentStop', 'Stop', 'StopFailure', 'Interrupt', 'Notification'];
const HOOK_SOURCES = ['record-agent', 'record-tokens', 'session-guard', 'guard-kill', 'guard-checkout', 'guard-push', 'guard-temp', 'guard-task'];
const LINE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s+(?:([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\b\s*)?(\w*): (.*)$/;
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');

const escapeRe = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const realOf = (dir) => { try { return fs.realpathSync(dir); } catch { return dir; } };
const quiet = (read) => { try { return read() || ''; } catch { return ''; } };

// The user's full name as the system has it ("Jane Doe"), read once: macOS `id -F`, the comment field of /etc/passwd on Linux.
let systemFullName = null;
const fullNameOfUser = () => {
  if (systemFullName !== null) return systemFullName;
  systemFullName = '';
  try {
    if (process.platform === 'darwin') systemFullName = execFileSync('/usr/bin/id', ['-F'], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
    else if (process.platform === 'linux') {
      const uid = String(os.userInfo().uid);
      const entry = fs.readFileSync('/etc/passwd', 'utf8').split('\n').map((line) => line.split(':')).find((fields) => fields[2] === uid);
      systemFullName = String(entry?.[4] || '').split(',')[0].trim();
    }
  } catch {}
  return systemFullName;
};

// The folders and names to hide for one project: [text to find, what to write instead]. known: one pattern for the names the
// server knows this project by (its branches, its gate hosts), written <name>.
const privateWords = ({ root, stateDir, name, names: knownNames = [] }, { home = quiet(() => os.homedir()), user = quiet(() => os.userInfo().username), fullName = quiet(fullNameOfUser), host = quiet(() => os.hostname()), pluginRoot = PLUGIN_ROOT } = {}) => {
  const folders = [[stateDir, '<state>'], [pluginRoot, '<plugin>'], [root, '<project>'], [home, '~']]
    .filter(([dir]) => dir && path.isAbsolute(dir) && dir !== path.parse(dir).root)
    .flatMap(([dir, mark]) => [...new Set([dir, realOf(dir)])].map((one) => [one, mark]))
    .sort((a, b) => b[0].length - a[0].length); // the inner folder first: the state folder is inside the project
  const fullNames = [fullName, ...String(fullName || '').split(/\s+/)].map((word) => [word, '<user>']);
  const names = [[name, '<project>'], [root && path.basename(root), '<project>'], [user, '<user>'], ...fullNames, [host, '<host>'], [host.split('.')[0], '<host>']]
    .filter(([word]) => word && [...word].length > 2 && !/^(agentdesk|localhost)$/i.test(word))
    .sort((a, b) => b[0].length - a[0].length);
  return { folders, names, known: namesPattern(Array.isArray(knownNames) ? knownNames : []) };
};

// The plugin's and the state folder keep their file names (they say which file failed), and so does the project's
// .claude/monitor.json; every other path loses everything after its mark.
// Characters nobody can see go first: one inside a name or a folder would hide it from the patterns.
const withoutInvisible = (text) => text.replace(/\p{Cf}/gu, '').replace(/[\p{Cc}\p{Cs}]/gu, ' ');
// A word with a slash in it is a relative path (src/pay/refund.ts, refs/heads/x, ./lib/a.js), unless it is plain words like and/or or
// numbers like 3/4: one slash between letters only, or between digits only.
const RELATIVE_PATH = /(?<![\p{L}\p{N}_<>/\\.@~-])(?:\.{1,2}\/)?[\p{L}\p{N}_.@-]+(?:\/[\p{L}\p{N}_.@-]+)+\/?/gu;
const isPlainSlash = (word) => /^\d+\/\d+$/.test(word) || /^\p{L}+\/\p{L}+$/u.test(word);
// Hosts inside a network: a name under a suffix kept for that, or the name a failed connection gives (getaddrinfo ENOTFOUND db.corp).
const INTERNAL_HOST = /(?<![\p{L}\p{N}_.<-])[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*\.(?:local|localdomain|internal|intranet|lan|corp|home|private|test|example|invalid)(?![\p{L}\p{N}_.-])/giu;
const FAILED_HOST = /\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH) +(?!localhost\b|127\.0\.0\.1\b|::1\b|\[?<|\[::1\])[^\s:,;)'"`]+/g;
// An IPv6 address: one with :: in it or with at least four colons, so a time like 12:30:45 stays. ::1 is this machine, like 127.0.0.1.
const IPV6 = /(?<![\w:.])(?=[0-9a-f:]*\d)(?=(?:[0-9a-f]{0,4}:)*:|(?:[0-9a-f]{0,4}:){4})(?:[0-9a-f]{0,4}:){2,}[0-9a-f]{0,4}(?![\w:])/gi;
const cleanText = (text, { folders, names, known = null }) => {
  let out = [...redact(withoutInvisible(String(text ?? '')).replace(/\s+/g, ' ').trim())].slice(0, MAX_RAW_MESSAGE).join('');
  for (const [dir, mark] of folders) out = out.replace(new RegExp(`${escapeRe(dir)}(?=$|\\.(?:\\s|$)|[/\\\\\\s'"\`:;,)\\]}>|])`, 'g'), mark);
  if (known) out = out.replace(known, '<name>');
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
    .replace(/\b(?!127\.0\.0\.1\b)\d{1,3}(?:\.\d{1,3}){3}\b/g, '<ip>')
    .replace(IPV6, (address) => (address === '::1' ? address : '<ip>'))
    .replace(FAILED_HOST, '$1 <host>')
    .replace(INTERNAL_HOST, '<host>')
    .replace(RELATIVE_PATH, (word) => (isPlainSlash(word) ? word : '<path>'));
  for (const [word, mark] of names) out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}_<])${escapeRe(word)}(?![\\p{L}\\p{N}_>])`, 'giu'), mark);
  const chars = [...out];
  return chars.length > MAX_MESSAGE ? `${chars.slice(0, MAX_MESSAGE - 1).join('')}…` : out;
};

// One line of hooks.log -> { at, source, event, message }; null for a line that is not the first line of an error.
const parseLine = (line) => {
  const found = LINE.exec(line);
  if (!found) return null;
  const source = !found[2] ? 'record-agent' : HOOK_SOURCES.includes(found[2]) ? found[2] : 'other';
  const event = !found[3] || HOOK_EVENTS.includes(found[3]) ? found[3] : 'other';
  return { at: found[1], source, event, message: found[4] };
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
    const namesKey = crypto.createHash('sha1').update(JSON.stringify(config.names || [])).digest('hex');
    const stamp = JSON.stringify([file, ino, size, mtimeMs, config.name, namesKey, identity]);
    if (lastClean.get(log.file)?.stamp !== stamp) {
      const words = privateWords(config, identity);
      const lines = readTail(file).map(log.parse).filter(Boolean).map((parsed) => ({ ...parsed, message: cleanText(parsed.message, words) }));
      lastClean.set(log.file, { stamp, lines: lines.map((line) => ({ ...line, key: keyOf(line) })) });
    }
    return lastClean.get(log.file).lines;
  } catch { return []; }
};

// [{ key, source, event, message, count, at }], the newest first; [] when there is no log or it cannot be read.
// config.names: the project's branch names and gate hosts, taken out of the messages as <name>.
// keep: which lines count at all (a filter before the newest MAX_PROBLEMS are taken).
const readProblems = (config, { now = Date.now(), identity, log = HOOKS_LOG, keep = () => true } = {}) => {
  const problems = new Map();
  for (const { key, ...problem } of cleanLines(config, identity, log)) {
    if (!keep(problem)) continue;
    const age = now - Date.parse(problem.at);
    if (!(age <= PROBLEM_WINDOW_MS && age >= -CLOCK_SLACK_MS)) continue;
    const count = (problems.get(key)?.count || 0) + 1;
    problems.delete(key); // back to the end: the map stays in the order of the newest line of each
    problems.set(key, { key, source: problem.source, event: problem.event, message: problem.message, count, at: problem.at });
  }
  return [...problems.values()].reverse().slice(0, MAX_PROBLEMS);
};

// The project's name as folders, branches and packages write it: "My App", my-app, my_app, myapp.
const spellings = (name) => { const words = String(name || '').split(/[\s_-]+/).filter(Boolean); return ['-', '_', ' ', ''].map((joint) => words.join(joint)); };

// (TASK-692) The errors the page's report alert names: the hooks' and the server's, the newest first, at most MAX_PROBLEMS, each with
// origin 'hook' or 'server'. A server line counts only with a label of lib/server-errors.js (one nobody listed is counted in the
// diagnostics, never an alert: it may be no error at all). A server message can quote a card's JSON, a title or a branch
// (janitor card failed: Command failed: ... decision {...}), so it is cleaned once more, as the diagnostics clean it (lib/strict-clean.js).
const readOwnProblems = (config, { now = Date.now(), identity } = {}) => {
  const pattern = namesPattern([...(Array.isArray(config.names) ? config.names : []), ...[config.name, config.root && path.basename(config.root)].flatMap(spellings)]);
  const hooks = readProblems(config, { now, identity }).map((problem) => ({ ...problem, origin: 'hook' }));
  const server = readProblems(config, { now, identity, log: SERVER_LOG, keep: (problem) => problem.source !== 'other' })
    .map((problem) => ({ ...problem, origin: 'server', message: strictClean(problem.message, pattern) }));
  return [...hooks, ...server].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, MAX_PROBLEMS);
};

const SYSTEM_NAMES = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' };
const aboutThisInstall = () => {
  let version = '';
  try { version = String(JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).version || ''); } catch {}
  return { version, system: `${SYSTEM_NAMES[process.platform] || process.platform} (${os.type()} ${os.release()}), Node ${process.version.slice(1)}` };
};

module.exports = { readProblems, readOwnProblems, aboutThisInstall, cleanText, privateWords, parseLine, HOOK_SOURCES, HOOK_EVENTS, PROBLEM_WINDOW_MS, MAX_MESSAGE };
