// macOS and Linux, with `ps` and `lsof` (procps and lsof on Linux). Both can be missing, reduced (BusyBox) or blocked by a command sandbox.
// Each question keeps its own arguments, time limit and answer for "not known": which process is stopped depends on them.
// No dependencies: the hooks load this.
const fs = require('fs');
const { execFile, execFileSync, spawnSync } = require('child_process');

const QUIET = ['ignore', 'pipe', 'ignore'];
const MB = 1024 * 1024;

// ---- Can the tools be used? ----

const PROBE_OPTIONS = { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] };
const PROBES = {
  ps: { args: () => ['-ww', '-o', 'pid=,lstart=', '-p', String(process.pid)], works: (out) => out.trim().startsWith(String(process.pid)), package: 'procps' },
  lsof: { args: () => ['-a', '-d', 'cwd', '-Fn', '-p', String(process.pid)], works: (out) => /^n\//m.test(out), package: 'lsof' },
  git: { args: () => ['--version'], works: (out) => /^git version/.test(out), package: 'git' },
};

// '' when the tool answers about this very process, else one clause that says why not.
const toolProblem = (tool, { run = spawnSync } = {}) => {
  const probe = PROBES[tool];
  const res = run(tool, probe.args(), PROBE_OPTIONS);
  if (res.error && res.error.code === 'ENOENT') return `\`${tool}\` is not installed (on Debian and Ubuntu it is in the package ${probe.package})`;
  if (probe.works(String(res.stdout || ''))) return '';
  if (/unrecognized option|invalid option|illegal option|BusyBox/i.test(String(res.stderr || ''))) return `the \`${tool}\` installed here does not know the options AgentDesk needs (BusyBox has a reduced one; install the package ${probe.package})`;
  if (tool === 'git') return '`git` is installed but does not run here';
  return `\`${tool}\` is installed but may not look at processes here: a sandbox hides them, so run this command outside the sandbox, and tell the user which command and why`;
};

// Is `ps` refused here, as in a command sandbox? A machine with no `ps` at all is not one: false.
const processListRefused = () => {
  try { execFileSync('ps', ['-p', String(process.pid)], { timeout: 5000, stdio: 'ignore' }); return false; }
  catch (e) { return e.code === 'EPERM' || e.code === 'EACCES'; }
};

// Why nothing may be stopped on this system, '' where stopping works. Asked before a signal is sent.
const stopRefusal = () => '';

// ---- One process, or a few ----

// Its start time as `ps` prints it, or '' when ps is not allowed (sandbox) or the pid is gone.
const startOf = (pid) => {
  try { return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000, stdio: QUIET }).trim(); } catch { return ''; }
};

const LSTART_WIDTH = 24; // `Wed Nov 18 22:00:00 2026`

// pid -> { start, command } for the pids ps still knows, in ONE ps call; empty when ps fails. (Windows adds `unreadable`: see there.)
const inspectPids = (pids) => {
  const found = new Map();
  if (!pids.length) return found;
  let out = '';
  try { out = execFileSync('ps', ['-ww', '-o', 'pid=,lstart=,command=', '-p', pids.join(',')], { encoding: 'utf8', timeout: 5000, stdio: QUIET }); } catch (e) { out = e.stdout ? String(e.stdout) : ''; }
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s(.*)$/.exec(line);
    if (m) found.set(Number(m[1]), { start: m[2].slice(0, LSTART_WIDTH).trim(), command: m[2].slice(LSTART_WIDTH).trim() });
  }
  return found;
};

// 0 when it cannot be told.
const parentOf = (pid) => {
  try { return Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000, stdio: QUIET }).trim()) || 0; } catch { return 0; }
};

// The folder it runs in, '' when it cannot be read.
const workingDirOf = (pid) => {
  if (process.platform === 'linux') { try { return fs.readlinkSync(`/proc/${pid}/cwd`); } catch { /* not ours to read: lsof says the same */ } }
  try {
    const out = execFileSync('lsof', ['-a', '-d', 'cwd', '-Fn', '-p', String(pid)], { encoding: 'utf8', timeout: 5000, stdio: QUIET });
    return (out.split('\n').find((line) => line.startsWith('n')) || '').slice(1);
  } catch { return ''; }
};

// Processes that listen on the port, [] when lsof is blocked or nothing listens.
const listenersOn = (port) => {
  try {
    const out = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8', timeout: 5000, stdio: QUIET });
    return [...new Set(out.split('\n').map((l) => Number(l.trim())).filter((n) => Number.isInteger(n) && n > 0))];
  } catch { return []; }
};

// Seconds in an etime column, [[days-]hours:]minutes:seconds, the same in every language and time zone. NaN when it is not one.
// Linux: a process born in the same moment as the look can get an age below zero, which procps prints as 441077234-00:18:40. It has just
// started: taken as it stands, it would be older than everything else.
const NO_SUCH_AGE_DAYS = 100 * 365;
const ageSeconds = (text) => {
  const [, days = 0, hours = 0, minutes, seconds] = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(String(text).trim()) || [];
  if (Number(days) > NO_SUCH_AGE_DAYS) return 0;
  return seconds === undefined ? NaN : ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds);
};

// ---- What the janitor asks ----

// What the program printed, also when it ended with an error; null when it printed nothing then.
const printed = (tool, args, timeout) => {
  try { return execFileSync(tool, args, { encoding: 'utf8', timeout, stdio: QUIET, maxBuffer: 32 * MB }); } catch (e) { return e.stdout ? String(e.stdout) : null; }
};

// Lines of these columns, read by parsePs in lib/janitor-rules.js. The owner is the numeric uid: on Linux `ps` cuts a user name longer than
// 8 characters ("develop+"), so names cannot be compared.
const PS_COLUMNS = 'pid=,ppid=,etime=,%cpu=,uid=,command=';
const allProcesses = () => printed('ps', ['-axww', '-o', PS_COLUMNS], 15000);
const oneProcess = (pid) => printed('ps', ['-ww', '-o', PS_COLUMNS, '-p', String(pid)], 15000);
// The same lines for the page, cut at the width ps chooses. done(error, text)
const LOOK_EVERY_MS = 5000; // how often the server takes this look
const allProcessesAsync = (done) => execFile('ps', ['-axo', PS_COLUMNS], { timeout: 3000, maxBuffer: 16 * MB }, done);

// lsof -F output: lines "p<pid>" then "n<name>" (and "f<fd>" / "t<type>" lines we ignore)
const lsofGroups = (text) => {
  const out = new Map();
  let pid = 0;
  for (const line of (text || '').split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    else if (line[0] === 'n' && pid) out.set(pid, [...(out.get(pid) || []), line.slice(1)]);
  }
  return out;
};

// { pid: [ports] } of everything that listens. Empty also when lsof does not answer: ask toolProblem('lsof') before believing it.
const listeningPorts = () => {
  const ports = {};
  for (const [pid, names] of lsofGroups(printed('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn'], 30000))) {
    ports[pid] = names.map((n) => Number(/:(\d+)$/.exec(n)?.[1])).filter(Boolean);
  }
  return ports;
};

// { pid: folder }, only these pids: lsof on all processes is slow. One that cannot be read is left out.
const workingDirsOf = (pids) => {
  const dirs = {};
  if (pids.length) for (const [pid, names] of lsofGroups(printed('lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', pids.join(',')], 30000))) dirs[pid] = names[0];
  return dirs;
};

// ---- Lists for the others, as text: one process a line, the command last. Where no child process can be started (a sandbox) the
// asynchronous ones throw at once, as execFile does. done(error, text) ----

// `pid ppid elapsed command`, null when ps does not answer in time for a hook.
const listWithAge = () => {
  try { return execFileSync('ps', ['-axww', '-o', 'pid=,ppid=,etime=,command='], { encoding: 'utf8', timeout: 3000, maxBuffer: 32 * MB, stdio: QUIET }); } catch { return null; }
};
// `pid ppid state elapsed`. Returns the child, which is in the list itself.
const listStates = (done) => execFile('ps', ['-ax', '-o', 'pid=,ppid=,stat=,etime='], { timeout: 10000, maxBuffer: 32 * MB }, done);
// `pid ppid command`
const listCommands = (done) => execFile('ps', ['-axww', '-o', 'pid=,ppid=,command='], { timeout: 4000, maxBuffer: 16 * MB }, done);
// `pid ppid start command`, the start LSTART_WIDTH characters wide
const listWithStart = (done) => execFile('ps', ['-axww', '-o', 'pid=,ppid=,lstart=,command='], { timeout: 5000, maxBuffer: 32 * MB }, done);

// [{ pid, ppid, name, command }] from two `ps` calls (an executable path may hold spaces, so name and command cannot share one).
// Empty when ps is not allowed.
const namedProcesses = () => {
  const ps = (format) => { try { return execFileSync('ps', ['-axww', '-o', format], { encoding: 'utf8', timeout: 4000, maxBuffer: 32 * MB, stdio: QUIET }); } catch { return ''; } };
  const procs = new Map();
  for (const line of ps('pid=,ppid=,comm=').split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) procs.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), name: m[3].trim().slice(m[3].trim().lastIndexOf('/') + 1), command: m[3].trim() });
  }
  for (const line of ps('pid=,command=').split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m && procs.has(Number(m[1]))) procs.get(Number(m[1])).command = m[2];
  }
  return [...procs.values()];
};

module.exports = {
  toolProblem, processListRefused, stopRefusal, startOf, inspectPids, parentOf, workingDirOf, listenersOn, ageSeconds, LSTART_WIDTH, LOOK_EVERY_MS,
  PS_COLUMNS, allProcesses, oneProcess, allProcessesAsync, listeningPorts, workingDirsOf,
  listWithAge, listStates, listCommands, listWithStart, namedProcesses,
};
