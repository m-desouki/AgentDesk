// Does the shell of a background job still run? Claude Code tells the session when a job of its own ended. For a job a subagent started no
// hook hears of it: the result goes to the agent alone. So the hook that records the job looks its shell up once, and the server asks the
// system for that process.
//   shell: { pid, space }             the job's shell, a child of Claude Code
//   shell: { pid: 0, space, parent }  no such process any more when the hook looked: a job that failed at once. In case the hook only did not
//                                     know the shell again, the job counts as ended when `parent`, Claude Code, has no other child from that moment
// What cannot be told stays unknown, and then nothing is concluded. A quiet job is told from an ended one by its process alone, never by how
// long it said nothing, and what it prints is not looked at. No dependencies.
const { execFile, execFileSync } = require('child_process');
const { pidSpace, pidIsLocal } = require('./file-lock');

const LOOK_MS = 3000; // for the hook
const SWEEP_LOOK_MS = 10000;
const REUSED_AFTER_MS = 2 * 60 * 1000; // a process this much younger than its job is another one with the same number
const BORN_WITHIN_MS = 60 * 1000; // a job's shell starts before its row is written, at most this long
const CLOCK_SLACK_MS = 2 * 1000; // ps counts whole seconds
const MAX_OUTPUT = 32 * 1024 * 1024;

// Claude Code wraps and quotes the command, and ps writes line breaks and letters outside ASCII in its own way (macOS: \012, M-CM-)): what
// counts is the words of each plain piece, whole ones except where a letter outside ASCII touches them.
const wordsOf = (text) => text.replace(/\\[0-7]{3}/g, ' ').replace(/[^A-Za-z0-9]+/g, ' ').trim();
const piecesOf = (command) => [...command.matchAll(/[\x20-\x7e]+/g)].map(({ 0: text, index }) => {
  const edge = (neighbour) => (neighbour > '\x7f' ? '' : ' ');
  return wordsOf(text) && `${edge(command[index - 1])}${wordsOf(text)}${edge(command[index + text.length])}`;
}).filter(Boolean);

// [[days-]hours:]minutes:seconds, the same in every language and time zone
const elapsedMs = (text) => {
  const [, days = 0, hours = 0, minutes, seconds] = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(text) || [];
  return seconds === undefined ? NaN : (((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000;
};

// The shell that runs `command`, among the children of Claude Code: `claude`, or where its number is not known, any program above this one.
// Only one born in the last minute: an older child, an MCP server say, may hold the words of a short command too.
// `taken`: shells that belong to other jobs. Its pid, 0 when there is none, null when that cannot be told.
const shellIn = (listing, command, { self = process.pid, claude = 0, taken = [] } = {}) => {
  const procs = new Map();
  for (const line of String(listing).split('\n')) {
    const found = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (found) procs.set(Number(found[1]), { parent: Number(found[2]), ageMs: elapsedMs(found[3]), command: found[4] });
  }
  const pieces = piecesOf(String(command || ''));
  if (!procs.has(self) || !pieces.length) return null;
  const above = new Set();
  for (let pid = self; pid > 1 && procs.has(pid) && !above.has(pid); pid = procs.get(pid).parent) above.add(pid);
  const isParent = (pid) => (above.has(claude) ? pid === claude : above.has(pid));
  const fitting = [...procs].filter(([pid, proc]) => isParent(proc.parent) && proc.ageMs <= BORN_WITHIN_MS && !above.has(pid) && !taken.includes(pid))
    .filter(([, proc]) => { const words = ` ${wordsOf(proc.command)} `; return pieces.every((piece) => words.includes(piece)); });
  return fitting.length ? Math.max(...fitting.map(([pid]) => pid)) : 0;
};

// The `shell` of a job that has just started, or null.
const shellOf = (command, taken) => {
  let listing;
  try { listing = execFileSync('ps', ['-axww', '-o', 'pid=,ppid=,etime=,command='], { encoding: 'utf8', timeout: LOOK_MS, maxBuffer: MAX_OUTPUT, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
  const claude = Number(process.env.CLAUDE_PID);
  const pid = shellIn(listing, command, { claude, taken });
  if (pid) return { pid, space: pidSpace() };
  return pid === 0 && Number.isInteger(claude) && claude > 1 ? { pid: 0, space: pidSpace(), parent: claude } : null;
};

// pid -> { parent, startedMs } of every process that runs; null when ps does not even show this one. A process that has ended and waits for
// its parent to notice does not run (Z or X, as in lib/pid-alive.js).
const runningNow = async () => {
  let look;
  const listing = await new Promise((resolve) => {
    // where no child process can be started (a sandbox) execFile throws at once
    try { look = execFile('ps', ['-ax', '-o', 'pid=,ppid=,stat=,etime='], { timeout: SWEEP_LOOK_MS, maxBuffer: MAX_OUTPUT }, (error, stdout) => resolve(error ? '' : String(stdout))); }
    catch { resolve(''); }
  });
  const now = Date.now();
  const running = new Map();
  for (const line of listing.split('\n')) {
    const [pid, parent, stat, elapsed] = line.trim().split(/\s+/);
    if (elapsed && !/^[ZX]/.test(stat)) running.set(Number(pid), { parent: Number(parent), startedMs: now - elapsedMs(elapsed) });
  }
  if (look) running.delete(look.pid);
  return running.has(process.pid) ? running : null;
};

const isKnown = ({ shell }) => Boolean(shell) && Number.isInteger(shell.pid) && shell.pid >= 0 && pidIsLocal({ space: shell.space });

// row id -> true (its shell runs) or false (it has ended), for the job rows of which that can be told. taken: the shells of all recorded jobs.
const lookAtShells = async (rows, taken = []) => {
  const looked = new Map();
  const known = rows.filter(isKnown);
  const running = known.length ? await runningNow() : null;
  if (!running) return looked;
  for (const { id, shell, startedAt } of known) {
    const rowMs = Date.parse(startedAt);
    if (shell.pid) { const proc = running.get(shell.pid); looked.set(id, Boolean(proc) && !(proc.startedMs > rowMs + REUSED_AFTER_MS)); continue; }
    if (!running.has(shell.parent)) continue;
    const isFromThen = ({ startedMs }) => !(startedMs > rowMs + CLOCK_SLACK_MS || startedMs < rowMs - BORN_WITHIN_MS);
    const mayBeIt = ([pid, proc]) => proc.parent === shell.parent && !taken.includes(pid) && isFromThen(proc);
    if (![...running].some(mayBeIt)) looked.set(id, false);
  }
  return looked;
};

module.exports = { shellOf, shellIn, lookAtShells, elapsedMs };
