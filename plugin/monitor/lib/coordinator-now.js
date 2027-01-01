// What the coordinator session does right now, for the page's «Now» line (TASK-702, decision-483). No dependencies.
//
// Written by the hooks, for the coordinator session only (lib/coordinator-role.js isCoordinatorSession), in <state>/run/coordinator
// (0700, its files 0600):
//   <session>.now          one line per event: "<mark> <unix seconds> <call id or -> <tool> <text>"
//                            + - f   a tool call starts, ends, failed (hooks/on-agent-tool.sh, with the shell alone; on + of Bash,
//                                    Monitor, Agent and Task the first 1 KB of the call's input as raw JSON text)
//                            t       the session's prompt came: a turn started            (hooks/session-guard.js, UserPromptSubmit)
//                            s       the turn ended: the coordinator waits for the owner  (Stop)
//                            e       the session ended                                    (SessionEnd)
//                          At each of those three, node rewrites the file with every raw input reduced to its step ("=" and
//                          { kind, args }), so no raw input outlives the turn, and keeps the last 80 lines.
//   <session>.waits.json   the session's background commands (run_in_background, Monitor) that still run: { "<task id>": { at, tool, input } },
//                          input holding only the masked command and description; closed by their task notification or when the Stop
//                          event no longer lists them, as job rows are (lib/background-jobs.js)
//   <AgentDesk home>/coordinator/<session>   the path of the session's .now file: the shell hooks write only to a file named there, so
//                          no other session (another one in the project, a worktree's) writes a line or keeps a raw input. Made at the
//                          prompt, removed at the session's end.
//
// Read by the server at every answer of /api/state (merged like the machine load): the newest session's file, each field masked
// (lib/redact.js) before anything is taken from it, each call named in plain words by its kind (the page's dictionary: now.k.*).
// Nothing of the raw input reaches the page: only a kind and short checked values (a PR number, a branch, a tag, a TASK id, a program).
const fs = require('fs');
const path = require('path');
const { redact } = require('./redact');
const { isOwnFolder } = require('./own-folder');
const { homeOf } = require('./session-binding');

const SESSION = /^[\w-]{1,128}$/;
const NOW_FILE = /^([\w-]{1,128})\.now$/;
const KEEP_LINES = 80; // what is kept of the file at each turn's start and end: enough for the trail
const MAX_READ = 64 * 1024; // only the end of a file is read
const MAX_INPUT = 1024;
const OLD_MS = 2 * 24 * 60 * 60 * 1000; // a session not heard from in two days: its files go at the next prompt
const WAIT_MS = 12 * 60 * 60 * 1000; // a wait whose end was never seen (an older Claude Code): dropped after 12 hours
const TRAIL = 3;
const NOISE = new Set(['read', 'monitor']);
// the CLI's button watcher runs in the background all session long: it is no work of the coordinator (hooks/session-guard.js uses it too)
const BUTTON_WATCHER = /agentdesk(?:\.js)?["']?\s+watch(?![\w-])|watch-buttons\.js/;

const dirOf = (stateDir) => path.join(stateDir, 'run', 'coordinator');
const ownDir = (where) => { const dir = dirOf(where.stateDir); return isOwnFolder(dir, where) ? dir : ''; };
const pointerDir = (env) => path.join(homeOf(env), 'coordinator');
const isPlainFile = (file) => { try { return fs.lstatSync(file).isFile(); } catch { return false; } };
const missing = (file) => { try { fs.lstatSync(file); return false; } catch { return true; } };
// a folder of ours, made or found, only its owner may enter
const privateDir = (dir) => { if (missing(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.chmodSync(dir, 0o700); };
// A new file in the place of whatever was there, never through a link: written aside, then renamed over it.
const replaceFile = (file, text) => {
  const temp = `${file}.${process.pid}.tmp`;
  fs.rmSync(temp, { force: true });
  fs.writeFileSync(temp, text, { mode: 0o600, flag: 'wx' });
  fs.renameSync(temp, file);
};

// ---- written by hooks/session-guard.js ----------------------------------------------------------------------------------
const nowFileOf = (dir, session) => path.join(dir, `${session}.now`);
const appendTo = (file, mark, nowMs) => {
  if (!isPlainFile(file)) return; // never through a link, never a file this session was not given
  fs.appendFileSync(file, `${mark} ${Math.floor(nowMs / 1000)} - ${{ t: 'turn', s: 'stop', e: 'end' }[mark]}\n`);
};
// Every raw input reduced to its step, and only the last lines kept: what the shell wrote stays no longer than the turn.
const reduce = (file) => {
  if (!isPlainFile(file)) return;
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-KEEP_LINES).map((line) => {
    const event = parseLine(line);
    if (!event || event.mark !== '+' || event.raw.startsWith('=')) return event ? line : '';
    return `+ ${Math.floor(event.at / 1000)} ${event.call} ${event.tool} =${JSON.stringify(classify(event.tool, event.raw))}`;
  }).filter(Boolean);
  replaceFile(file, lines.length ? `${lines.join('\n')}\n` : '');
};
const dropOld = (dir, nowMs, fits) => {
  for (const name of fs.readdirSync(dir)) {
    if (!fits.test(name)) continue;
    const file = path.join(dir, name);
    try { const stat = fs.lstatSync(file); if (stat.isFile() && nowMs - stat.mtimeMs > OLD_MS) fs.rmSync(file, { force: true }); } catch { /* gone meanwhile */ }
  }
};

// UserPromptSubmit of the coordinator session: the folder and the session's own file (the shell hook writes only to it), its pointer,
// what the last turn left reduced, then "turn started".
const noteTurnStart = (where, session, nowMs = Date.now(), env = process.env) => {
  if (!SESSION.test(session || '') || !fs.existsSync(where.stateDir)) return;
  const dir = dirOf(where.stateDir);
  if (missing(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!ownDir(where)) return;
  fs.chmodSync(dir, 0o700);
  const file = nowFileOf(dir, session);
  if (missing(file)) fs.writeFileSync(file, '', { mode: 0o600, flag: 'wx' });
  if (!isPlainFile(file)) return;
  fs.chmodSync(file, 0o600);
  reduce(file);
  dropOld(dir, nowMs, /^[\w-]{1,128}\.(?:now|waits\.json)(?:\.\d+\.tmp)?$/);
  // the pointer first: without it the shell writes no call, and a "turn started" alone would read «working on your message» for ever
  const pointers = pointerDir(env);
  try {
    privateDir(pointers);
    dropOld(pointers, nowMs, /^[\w-]{1,128}(?:\.\d+\.tmp)?$/);
    replaceFile(path.join(pointers, session), `${file}\n`);
  } catch { return; }
  appendTo(file, 't', nowMs);
};

const readWaits = (file) => { try { const value = JSON.parse(fs.readFileSync(file, 'utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; } catch { return {}; } };
const writeWaits = (file, waits) => {
  if (!missing(file) && !isPlainFile(file)) return;
  if (!Object.keys(waits).length) { fs.rmSync(file, { force: true }); return; }
  replaceFile(file, JSON.stringify(waits));
};
const changeWaits = (where, session, change) => {
  if (!SESSION.test(session || '')) return;
  const dir = ownDir(where);
  if (!dir) return;
  const file = path.join(dir, `${session}.waits.json`);
  const before = readWaits(file);
  const after = change({ ...before });
  if (JSON.stringify(after) !== JSON.stringify(before)) writeWaits(file, after);
};

// What a wait keeps of its command: the command and its description, each masked on its own (masking the JSON text could take a
// quote's escape with a secret and spoil the rest), nothing else of the input (an env, a list).
const maskedInput = (input) => {
  const kept = {};
  for (const name of ['command', 'description']) if (input && typeof input[name] === 'string') kept[name] = redact(input[name].slice(0, MAX_INPUT));
  return JSON.stringify(kept).slice(0, MAX_INPUT);
};
// PostToolUse of a background command of the coordinator (Bash run_in_background, Monitor): a wait until its notification.
const noteWait = (where, { session, taskId, tool, input, nowMs = Date.now() }) => {
  const command = String((input && input.command) || '');
  if (!taskId || !/^[\w-]{1,128}$/.test(String(taskId)) || BUTTON_WATCHER.test(command)) return;
  changeWaits(where, session, (waits) => ({ ...waits, [taskId]: { at: new Date(nowMs).toISOString(), tool: String(tool || 'Bash').slice(0, 80), input: maskedInput(input) } }));
};
// The task notifications a prompt brought: those waits are over.
const settleWaits = (where, session, taskIds) => {
  const ids = [...taskIds].map(String);
  if (ids.length) changeWaits(where, session, (waits) => { for (const id of ids) delete waits[id]; return waits; });
};
// Stop: "waiting for the owner", the turn's raw inputs reduced, and the waits the event no longer lists are over (running: null from a
// Claude Code that lists none).
const noteTurnEnd = (where, session, running, nowMs = Date.now()) => {
  const dir = SESSION.test(session || '') ? ownDir(where) : '';
  if (!dir) return;
  appendTo(nowFileOf(dir, session), 's', nowMs);
  reduce(nowFileOf(dir, session));
  changeWaits(where, session, (waits) => {
    const listed = running ? new Set(running.map((task) => String(task.id))) : null;
    for (const [id, wait] of Object.entries(waits)) if ((listed && !listed.has(id)) || nowMs - Date.parse(wait.at || 0) > WAIT_MS) delete waits[id];
    // one started in an earlier turn of this session that no hook saw (a Monitor before this version): it runs, so it is a wait
    for (const task of running || []) {
      const command = String(task.command || task.description || '');
      if (!waits[task.id] && task.type === 'shell' && command && !BUTTON_WATCHER.test(command) && /^[\w-]{1,128}$/.test(String(task.id))) waits[task.id] = { at: new Date(nowMs).toISOString(), tool: 'Bash', input: maskedInput({ command }) };
    }
    return waits;
  });
};
// SessionEnd: "ended", the file reduced, the waits and the pointer gone (the shell writes no more lines for it).
const noteSessionEnd = (where, session, nowMs = Date.now(), env = process.env) => {
  if (!SESSION.test(session || '')) return;
  try { fs.rmSync(path.join(pointerDir(env), session), { force: true }); } catch { /* the file's own checks still hold */ }
  const dir = ownDir(where);
  if (!dir) return;
  appendTo(nowFileOf(dir, session), 'e', nowMs);
  reduce(nowFileOf(dir, session));
  writeWaits(path.join(dir, `${session}.waits.json`), {});
};

// ---- read by the server -------------------------------------------------------------------------------------------------
// A string field of a JSON text that may be cut off anywhere: its value up to the cut, with escapes read.
const fieldOf = (raw, name) => {
  const found = new RegExp(`"${name}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)("?)`).exec(raw);
  if (!found) return '';
  const body = found[1].replace(/\\u[0-9a-fA-F]{0,3}$|\\$/, ''); // an escape the cut split
  try { return JSON.parse(`"${body}"`); } catch { return body; }
};

const ok = (value, re) => (typeof value === 'string' && re.test(value) ? value : '');
const PR = /^\d{1,7}$/;
const REF = /^[\w][\w./+-]{0,79}$/;
const TASK = /^TASK-\d+(?:\.\d+)*$/;
const PROGRAM = /^[\w][\w.+-]{0,31}$/;
const TOOL = /^[\w.:-]{1,80}$/;
const taskIn = (text) => ok(((/\bTASK-\d+(?:\.\d+)*\b/i.exec(text) || [])[0] || '').toUpperCase(), TASK);
// The words of one command of a line (up to ; && || | or a newline outside quotes), a quoted word as one, its quotes taken off.
const wordsAfter = (text, at) => {
  const words = [];
  for (const found of text.slice(at).matchAll(/"((?:[^"\\]|\\.)*)"?|'([^']*)'?|(;|&&|\|\|?|\n)|([^\s"';&|]+)/g)) {
    if (found[3]) break;
    if (found[1] !== undefined || found[2] !== undefined || found[4]) words.push(found[1] ?? found[2] ?? found[4]);
  }
  return words;
};
const lastPlain = (words) => [...words].reverse().find((word) => !word.startsWith('-')) || '';

// The program a line runs: the first word after any `cd …`, `VAR=value` or `time`/`env`/`exec`.
const programOf = (command) => {
  for (const part of command.split(/;|&&|\|\||\n/)) {
    const words = part.trim().split(/\s+/).filter((word) => word && !/^\w+=/.test(word) && !['time', 'env', 'exec', 'command', 'nohup', 'sudo'].includes(word));
    if (!words.length || words[0] === 'cd') continue;
    return ok(path.basename(words[0].replace(/^["']|["']$/g, '')), PROGRAM);
  }
  return '';
};

// The tag of `gh release create [flags] <tag> [files]`: the first word that is no flag and no flag's value (--title X, -n "…").
const RELEASE_VALUE_FLAGS = new Set(['-t', '--title', '-n', '--notes', '-F', '--notes-file', '--target', '-R', '--repo', '--discussion-category', '--notes-start-tag', '--notes-from-tag']);
const releaseTag = (words) => {
  for (let at = 0; at < words.length; at += 1) {
    if (RELEASE_VALUE_FLAGS.has(words[at])) { at += 1; continue; }
    if (!words[at].startsWith('-')) return words[at];
  }
  return '';
};
const READ_PROGRAMS = new Set(['cat', 'head', 'tail', 'grep', 'rg', 'ls', 'find', 'wc', 'less', 'stat', 'file', 'tree', 'diff', 'jq']);
// A Bash or Monitor command in plain words: { kind, args }. The text is masked already.
const commandKind = (command) => {
  let found;
  if ((found = /\bgh\s+pr\s+checks\b/.exec(command))) return { kind: 'checks', args: { pr: ok(wordsAfter(command, found.index + found[0].length).find((word) => PR.test(word)) || '', PR) } };
  if (/\bgh\s+run\s+watch\b/.test(command)) return { kind: 'checks', args: {} };
  if ((found = /\bgh\s+pr\s+merge\b/.exec(command))) return { kind: 'prMerge', args: { pr: ok(wordsAfter(command, found.index + found[0].length).find((word) => PR.test(word)) || '', PR) } };
  if (/\bgh\s+pr\s+create\b/.test(command)) return { kind: 'prCreate', args: {} };
  if ((found = /\bgh\s+release\s+create\b/.exec(command))) return { kind: 'release', args: { tag: ok(releaseTag(wordsAfter(command, found.index + found[0].length)), REF) } };
  if (/\b(?:npm|yarn|pnpm)\s+publish\b/.test(command)) return { kind: 'publish', args: {} };
  if ((found = /\bgit\s+(?:-C\s+\S+\s+)?push\b/.exec(command))) {
    const plain = wordsAfter(command, found.index + found[0].length).filter((word) => !word.startsWith('-'));
    const ref = plain.length > 1 ? plain[plain.length - 1].split(':').pop().replace(/^\+/, '').replace(/^refs\/heads\//, '') : '';
    return { kind: 'push', args: { branch: ok(ref, REF) } };
  }
  if (/\bverify\.js\b|\bnpm\s+(?:run\s+)?(?:test|guards)\b|\bnode\s+--test\b|\bnpx\s+(?:jest|vitest|mocha)\b/.test(command)) return { kind: 'tests', args: {} };
  if ((found = /\bgit\s+(?:-C\s+\S+\s+)?merge\b/.exec(command))) return { kind: 'merge', args: { branch: ok(lastPlain(wordsAfter(command, found.index + found[0].length)), REF) } };
  if (/\bgit\s+(?:-C\s+\S+\s+)?commit\b/.test(command)) return { kind: 'commit', args: {} };
  if (/agentdesk(?:\.js)?["']?\s+[a-z]/.test(command) || /\bplugin\/(?:monitor|cli)\/\S+\.js\b/.test(command)) return { kind: 'monitor', args: {} };
  if (/^\s*sleep\b|\b(?:until|while)\b[\s\S]*\bsleep\b|\bpgrep\b[\s\S]*\bsleep\b/.test(command)) return { kind: 'wait', args: {} };
  const program = programOf(command);
  if (READ_PROGRAMS.has(program) || /^\s*(?:cd\s+\S+\s*&&\s*)?(?:git\s+(?:-C\s+\S+\s+)?(?:log|status|diff|show|branch|worktree\s+list)|sed\s+-n)\b/.test(command)) return { kind: 'read', args: {} };
  return { kind: 'other', args: { program } };
};

const shortTool = (tool) => ok(String(tool || '').startsWith('mcp__') ? String(tool).split('__').pop() : String(tool || ''), TOOL);
// One call in plain words. raw: the first 1 KB of its input as the hook wrote it. Each field is masked as it is read, before anything
// is taken from it (masking the JSON text first could take a quote's escape with a secret and lose the rest of the field).
const classify = (tool, raw) => {
  const text = String(raw || '').slice(0, MAX_INPUT);
  const name = String(tool || '');
  if (name === 'Bash' || name === 'Monitor') {
    const command = redact(fieldOf(text, 'command'));
    const found = command ? commandKind(command) : { kind: 'other', args: {} };
    // a Monitor is a wait by its nature: what it watches, when that has a name, else "wait"
    if (name === 'Monitor' && ['other', 'read'].includes(found.kind)) return { kind: 'wait', args: {} };
    return found.kind === 'other' ? { kind: 'other', args: { tool: name, ...(found.args.program ? { program: found.args.program } : {}) } } : found;
  }
  if (name === 'Agent' || name === 'Task') return { kind: 'agent', args: { task: taskIn(redact(fieldOf(text, 'description'))) || taskIn(redact(fieldOf(text, 'prompt'))) } };
  if (name === 'SendMessage') return { kind: 'message', args: {} };
  if (name === 'AskUserQuestion') return { kind: 'ask', args: {} };
  if (/^mcp__.*monitor_/.test(name) || /^mcp__.*agentdesk/.test(name)) return { kind: 'monitor', args: {} };
  if (['Read', 'Grep', 'Glob', 'NotebookRead', 'TaskOutput'].includes(name)) return { kind: 'read', args: {} };
  if (['Edit', 'Write', 'NotebookEdit'].includes(name)) return { kind: 'edit', args: {} };
  if (['WebFetch', 'WebSearch'].includes(name)) return { kind: 'web', args: {} };
  return { kind: 'other', args: { tool: shortTool(name) } };
};
const clean = (args) => Object.fromEntries(Object.entries(args).filter(([, value]) => value));

const parseLine = (line) => {
  const found = /^([+\-ftse]) (\d{1,12}) (\S+) (\S+)(?: ([\s\S]*))?$/.exec(line);
  return found ? { mark: found[1], at: Number(found[2]) * 1000, call: found[3], tool: found[4], raw: found[5] || '' } : null;
};
const tailOf = (file) => {
  const handle = fs.openSync(file, 'r');
  try {
    const { size } = fs.fstatSync(handle);
    const length = Math.min(size, MAX_READ);
    const buffer = Buffer.alloc(length);
    fs.readSync(handle, buffer, 0, length, size - length);
    const text = buffer.toString('utf8');
    return size > length ? { text: text.slice(text.indexOf('\n') + 1), cut: true } : { text, cut: false };
  } finally { fs.closeSync(handle); }
};

// The session heard from last: its file and its waits.
const newestSession = (dir) => {
  let best = null;
  for (const name of fs.readdirSync(dir)) {
    const session = (NOW_FILE.exec(name) || [])[1];
    if (!session) continue;
    try { const stat = fs.lstatSync(path.join(dir, name)); if (stat.isFile() && (!best || stat.mtimeMs > best.mtimeMs)) best = { session, mtimeMs: stat.mtimeMs }; } catch { /* gone meanwhile */ }
  }
  return best;
};
// A line the hook wrote holds the raw input; one node reduced holds "=" and the step itself, whose values are checked again here.
const ARG_RULES = { pr: PR, branch: REF, tag: REF, task: TASK, tool: TOOL, program: PROGRAM };
const KINDS = new Set(['push', 'prCreate', 'prMerge', 'checks', 'release', 'publish', 'tests', 'merge', 'commit', 'monitor', 'wait', 'read', 'edit', 'web', 'agent', 'message', 'ask', 'other']);
const reducedStep = (text) => {
  let step;
  try { step = JSON.parse(text); } catch { return { kind: 'other', args: {} }; }
  const args = step && step.args && typeof step.args === 'object' ? step.args : {};
  return { kind: KINDS.has(step && step.kind) ? step.kind : 'other', args: Object.fromEntries(Object.entries(ARG_RULES).map(([name, rule]) => [name, ok(args[name], rule)])) };
};
const stepOf = (event) => {
  const { kind, args } = event.raw.startsWith('=') ? reducedStep(event.raw.slice(1)) : classify(event.tool, event.raw);
  return { kind, args: clean(args), at: new Date(event.at).toISOString() };
};
const sameStep = (a, b) => a && b && a.kind === b.kind && JSON.stringify(a.args) === JSON.stringify(b.args);

// { session, at, turn: { open, since }, ended, call, trail, last, waits } or null when no session wrote anything. Times are ISO; the page
// says how long ago, and that the record is stale after 15 minutes without a sign.
const coordinatorNow = (where, nowMs = Date.now()) => {
  const dir = ownDir(where);
  if (!dir) return null;
  let newest;
  try { newest = newestSession(dir); } catch { return null; }
  if (!newest) return null;
  let lines;
  let cut;
  try { const tail = tailOf(path.join(dir, `${newest.session}.now`)); cut = tail.cut; lines = tail.text.split('\n').map(parseLine).filter(Boolean); } catch { return null; }
  // One pass over the lines. A turn mark (t, s, e) ends every call still open: a call that never ended (refused) or failed is never a
  // step that was done. A call after a Stop (one a Stop hook let go on) opens the turn again. Steps that ended well are kept in order.
  let open = [];
  const done = [];
  let mark = null; // the last turn mark: { mark, at }
  let reopenedAt = null;
  for (const line of lines) {
    if ('tse'.includes(line.mark)) { open = []; mark = line; reopenedAt = null; continue; }
    if (mark && mark.mark !== 't' && reopenedAt === null) reopenedAt = line.at;
    if (line.mark === '+') { open.push(line); continue; }
    const index = line.call !== '-' ? open.findIndex((call) => call.call === line.call) : open.findIndex((call) => call.tool === line.tool);
    if (index < 0) continue;
    if (line.mark === '-') done.push(open[index]);
    open.splice(index, 1);
  }
  // the turn: open after its prompt, or after a Stop when calls came since; with no mark in what was read (the end of a long turn whose
  // prompt was cut off) it is open too
  const turnOpen = mark ? mark.mark === 't' || reopenedAt !== null : cut || lines.length > 0;
  const since = mark ? (mark.mark === 't' ? mark.at : reopenedAt !== null ? reopenedAt : mark.at) : null;
  const current = turnOpen && open.length ? open[open.length - 1] : null;
  const waits = Object.entries(readWaits(path.join(dir, `${newest.session}.waits.json`)))
    .filter(([, wait]) => wait && nowMs - Date.parse(wait.at || 0) < WAIT_MS)
    .map(([, wait]) => { const { kind, args } = classify(String(wait.tool || 'Bash'), String(wait.input || '')); return { kind: kind === 'other' || kind === 'read' ? 'wait' : kind, args: clean(kind === 'other' || kind === 'read' ? {} : args), at: wait.at }; })
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  // the steps before it, newest first, one of each run of the same step; reading files and updating the monitor only when nothing else was done
  const steps = [];
  const shown = current ? stepOf(current) : null;
  for (const line of [...done].reverse()) {
    const step = stepOf(line);
    // the start of a background wait that still runs is the wait itself, shown as such
    if (!sameStep(step, steps[steps.length - 1]) && !(sameStep(step, shown) && !steps.length) && !waits.some((wait) => sameStep(step, wait))) steps.push(step);
    if (steps.length >= 40) break;
  }
  const real = steps.filter((step) => !NOISE.has(step.kind));
  const trail = (real.length ? real : steps).slice(0, TRAIL);
  const marks = lines.map((line) => line.at);
  return {
    session: newest.session.slice(0, 8),
    at: new Date(Math.max(newest.mtimeMs, ...marks)).toISOString(),
    turn: { open: turnOpen, ...(since ? { since: new Date(since).toISOString() } : {}) },
    ended: Boolean(mark && mark.mark === 'e' && !turnOpen),
    call: shown,
    trail,
    waits,
  };
};

module.exports = { noteTurnStart, noteTurnEnd, noteSessionEnd, noteWait, settleWaits, coordinatorNow, classify, fieldOf, dirOf, pointerDir, BUTTON_WATCHER };
