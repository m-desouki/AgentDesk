// The coordinator's role line (Work tab): how many agents the coordinator session handed work to, and what it did itself, since the
// monitor's start. The hooks write <state>/role-line.json under its lock, the server reads it. Only the coordinator session counts
// (lib/coordinator-role.js isCoordinatorSession); agents never do. "roleLine": false in .claude/monitor.json turns it off.
//   { epoch, current: <session id>, sessions: { <id>: { at, handed, own, list: [{ at, tool, file, refused }] } } }
// epoch: the time of the action token the server writes at each start; counts of an earlier start are dropped.
// What Bash writes is read from the command's words, conservatively: > and >> (a here-document to a file too), tee, sed -i, and
// cp or mv into the project. A target that cannot be read (a variable), a device or a temporary folder outside the project is not counted.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isCoordinatorSession, openFolders } = require('./coordinator-role');
const { EDIT_TOOLS } = require('./direct-edit');
const { stripHeredocs, unwrap } = require('./kill-guard');
const { updateJson } = require('./safe-write');
const { readStateJsonOr } = require('./state-file');
const { redact } = require('./redact');

const MAX_SESSIONS = 8;
const MAX_LIST = 30;
const MAX_FILE = 200;
const MAX_COMMAND = 65536;
const LOCK_MS = 2000;

const fileOf = (stateDir) => path.join(stateDir, 'role-line.json');
const epochOf = (stateDir) => { try { return Math.round(fs.statSync(path.join(stateDir, 'action-token')).mtimeMs); } catch { return 0; } };

// ---- what a Bash command writes -------------------------------------------------------------------------------------------
// Shell text -> simple commands, each { words, writes }: writes are the targets of > and >>. Quoted text is never an operator.
const commandsOf = (text) => {
  const src = stripHeredocs(text);
  const commands = [];
  let words = [];
  let writes = [];
  let cur = null;
  let next = ''; // what the next word is: '' an argument, 'write' a file written, 'skip' the input of < or <<
  let quote = '';
  const endWord = () => {
    if (cur === null) return;
    if (next === 'write') writes.push(cur); else if (!next) words.push(cur);
    next = '';
    cur = null;
  };
  const endCommand = () => { endWord(); next = ''; if (words.length || writes.length) commands.push({ words, writes }); words = []; writes = []; };
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quote === "'") { if (ch === "'") quote = ''; else cur += ch; continue; }
    if (ch === '\\' && i + 1 < src.length) { if (src[i + 1] !== '\n') cur = (cur ?? '') + src[i + 1]; i += 1; continue; }
    if (quote === '"') { if (ch === '"') quote = ''; else cur += ch; continue; }
    if (ch === "'" || ch === '"') { quote = ch; cur = cur ?? ''; continue; }
    // (( a > b )) and [[ a > b ]] compare
    if (cur === null && (src.startsWith('((', i) || src.startsWith('[[ ', i))) {
      const end = src.indexOf(ch === '(' ? '))' : ']]', i + 2);
      if (end !== -1) { i = end + 1; continue; }
    }
    if (ch === ' ' || ch === '\t') { endWord(); continue; }
    if (ch === '&' && src[i + 1] === '>') continue; // &> writes a file: the > says so
    if ('\n;|&()`'.includes(ch)) { endCommand(); continue; }
    if (ch === '#' && cur === null) { while (i < src.length && src[i] !== '\n') i += 1; i -= 1; continue; }
    if (ch === '<') {
      endWord();
      while (src[i + 1] === '<' || src[i + 1] === '-') i += 1;
      next = 'skip';
      continue;
    }
    if (ch === '>') {
      if (cur !== null && /^\d+$/.test(cur)) cur = null; else endWord(); // 2> : a file descriptor, not a word
      if (src[i + 1] === '>' || src[i + 1] === '|') i += 1;
      if (src[i + 1] === '&') {
        i += 1;
        if (/^\s*[\d-]/.test(src.slice(i + 1, i + 4))) { next = 'skip'; continue; } // 2>&1, >&-
      }
      next = 'write';
      continue;
    }
    cur = (cur ?? '') + ch;
  }
  endCommand();
  return commands;
};

const baseName = (word) => word.slice(word.lastIndexOf('/') + 1);
const teeTargets = (args) => args.filter((arg) => !arg.startsWith('-'));
// sed -i: every file after the script. `-i ''` (macOS) passes an empty suffix.
const sedTargets = (args) => {
  let inPlace = false;
  let scripted = false;
  const rest = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (/^(?:-[nErsz]*i|--in-place)/.test(arg)) { inPlace = true; if (args[i + 1] === '') i += 1; continue; }
    if (arg === '-e' || arg === '-f') { scripted = true; i += 1; continue; }
    if (!arg.startsWith('-') || arg === '-') rest.push(arg);
  }
  return inPlace ? rest.slice(scripted ? 0 : 1) : [];
};
// cp and mv: the destination.
const copyTarget = (args) => {
  const at = args.findIndex((arg) => arg === '-t' || arg === '--target-directory');
  if (at !== -1) return args.slice(at + 1, at + 2);
  const named = args.filter((arg) => !arg.startsWith('-'));
  return named.length > 1 ? named.slice(-1) : [];
};

const isInside = (folder, target) => target === folder || target.startsWith(`${folder}${path.sep}`);
const real = (target) => {
  try { return fs.realpathSync(target); } catch { /* not there yet: its folder may be */ }
  const parent = path.dirname(target);
  return parent === target ? target : path.join(real(parent), path.basename(target));
};
// '' for a word that names no file this can judge.
const resolved = (word, cwd, env) => {
  const home = env.HOME || os.homedir();
  const named = word === '~' || word.startsWith('~/') ? `${home}${word.slice(1)}` : word;
  if (!named || /[$*?]/.test(named) || (!path.isAbsolute(named) && !cwd)) return '';
  return real(path.resolve(cwd || '/', named));
};
const tempFolders = (env) => ['/tmp', '/var/folders', os.tmpdir(), env.TMPDIR].filter(Boolean).map((dir) => real(path.resolve(dir)));

// The files a command writes, as absolute paths. A `cd` earlier in the line is followed; after one that cannot be read, relative names are left out.
const bashWritesOf = (command, { cwd, root, env = process.env }) => {
  const project = real(root);
  const temps = tempFolders(env);
  const counts = (file) => file && !isInside('/dev', file) && (isInside(project, file) || !temps.some((dir) => isInside(dir, file)));
  const found = [];
  let here = cwd;
  for (const { words, writes } of commandsOf(String(command).slice(0, MAX_COMMAND))) {
    const { argv } = unwrap(words);
    const tool = argv.length ? baseName(argv[0]) : '';
    const args = argv.slice(1);
    for (const word of writes) found.push(resolved(word, here, env));
    if (tool === 'tee') for (const word of teeTargets(args)) found.push(resolved(word, here, env));
    if (tool === 'sed' || tool === 'gsed') for (const word of sedTargets(args)) found.push(resolved(word, here, env));
    if (tool === 'cp' || tool === 'mv') {
      for (const word of copyTarget(args)) { const file = resolved(word, here, env); if (file && isInside(project, file)) found.push(file); }
    }
    if (tool === 'cd') here = args.length === 1 ? resolved(args[0], here, env) || null : null;
  }
  return [...new Set(found.filter(counts))];
};

// ---- recording ------------------------------------------------------------------------------------------------------------
const isOn = (config) => !(config.roleLine && config.roleLine.enabled === false);
const sessionOf = (event) => (typeof event.session_id === 'string' && /^[\w-]{1,80}$/.test(event.session_id) ? event.session_id : '');
const counted = (config, event, env) => isOn(config) && Boolean(sessionOf(event)) && isCoordinatorSession(config, event, env);

// change(session) adds to the current session's counts.
const write = (config, event, change) => {
  const epoch = epochOf(config.stateDir);
  const id = sessionOf(event);
  updateJson(fileOf(config.stateDir), (data) => {
    const sessions = data && data.epoch === epoch && data.sessions ? data.sessions : {};
    const session = sessions[id] || { handed: 0, own: 0, list: [] };
    change(session);
    session.at = new Date().toISOString();
    sessions[id] = session;
    const kept = Object.entries(sessions).sort(([, a], [, b]) => String(b.at).localeCompare(String(a.at))).slice(0, MAX_SESSIONS);
    return { epoch, current: id, sessions: Object.fromEntries(kept) };
  }, {}, { onCorrupt: 'reset', waitMs: LOCK_MS });
};

// The coordinator session was heard from: the line shows this session.
const noteSession = (config, event, env = process.env) => { if (counted(config, event, env)) write(config, event, () => {}); };
const noteHandedOut = (config, event, env = process.env) => { if (counted(config, event, env)) write(config, event, (session) => { session.handed += 1; }); };

// An Edit, Write, NotebookEdit or Bash call of the coordinator session. refused: the edit border said no. Its memory folder and
// plan files are its own and are not work.
const noteOwnWork = (config, event, { refused = false, env = process.env } = {}) => {
  const isEdit = EDIT_TOOLS.includes(event.tool_name);
  if ((!isEdit && event.tool_name !== 'Bash') || !counted(config, event, env)) return;
  const input = event.tool_input || {};
  const cwd = event.cwd || process.cwd();
  const named = input.file_path || input.notebook_path;
  let files;
  if (isEdit) files = typeof named === 'string' && named ? [real(path.resolve(cwd, named))] : [];
  else files = typeof input.command === 'string' ? bashWritesOf(input.command, { cwd, root: config.root, env }) : [];
  const own = openFolders(config, event, env);
  files = files.filter((file) => !own.some((folder) => isInside(folder, file)));
  if (!files.length) return;
  const root = real(config.root);
  const home = real(env.HOME || os.homedir());
  const shown = (file) => {
    const short = isInside(root, file) ? path.relative(root, file) : isInside(home, file) ? `~/${path.relative(home, file)}` : file;
    return redact(short).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').slice(-MAX_FILE);
  };
  const more = files.length > 1 ? ` +${files.length - 1}` : '';
  write(config, event, (session) => {
    session.own += 1; // one call, however many files
    session.list = [...session.list, { at: new Date().toISOString(), tool: event.tool_name, file: `${shown(files[0])}${more}`, ...(refused ? { refused: true } : {}) }].slice(-MAX_LIST);
  });
};

// For the page: the current session's counts, the newest work first; null when nothing was heard since this start, or the line is off.
const roleLineOf = (config) => {
  if (!isOn(config)) return null;
  const data = readStateJsonOr(fileOf(config.stateDir), null);
  const session = data && data.epoch === epochOf(config.stateDir) && data.sessions && data.sessions[data.current];
  if (!session) return null;
  return { handed: Number(session.handed) || 0, own: Number(session.own) || 0, list: (Array.isArray(session.list) ? session.list : []).slice().reverse() };
};

module.exports = { bashWritesOf, noteSession, noteHandedOut, noteOwnWork, roleLineOf, epochOf, MAX_LIST };
