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
  const res = run(tool, probe.args(), { ...PROBE_OPTIONS, windowsHide: true });
  if (res.error && res.error.code === 'ENOENT') return `\`${tool}\` is not installed (on Debian and Ubuntu it is in the package ${probe.package})`;
  if (probe.works(String(res.stdout || ''))) return '';
  if (res.error && res.error.code === 'ETIMEDOUT') return `\`${tool}\` did not answer within ${PROBE_OPTIONS.timeout / 1000} seconds: run this command again when the computer is less busy`;
  if (/unrecognized option|invalid option|illegal option|BusyBox/i.test(String(res.stderr || ''))) return `the \`${tool}\` installed here does not know the options AgentDesk needs (BusyBox has a reduced one; install the package ${probe.package})`;
  if (tool === 'git') return '`git` is installed but does not run here';
  return `\`${tool}\` is installed but may not look at processes here: a sandbox hides them, so run this command outside the sandbox, and tell the user which command and why`;
};

// Is `ps` refused here, as in a command sandbox? A machine with no `ps` at all is not one: false.
const processListRefused = () => {
  try { execFileSync('ps', ['-p', String(process.pid)], { timeout: 5000, stdio: 'ignore', windowsHide: true }); return false; }
  catch (e) { return e.code === 'EPERM' || e.code === 'EACCES'; }
};
// The same for the server, which must go on answering while a `ps` hangs: true, false, or null when `ps` did not answer in time (not known:
// ask again later). It never rejects and always ends.
const processListRefusedAsync = () => new Promise((resolve) => {
  const limit = setTimeout(resolve, ANSWER_MS, null);
  const answer = (value) => { clearTimeout(limit); resolve(value); };
  try {
    execFile('ps', ['-p', String(process.pid)], { timeout: 3000, killSignal: 'SIGKILL', stdio: 'ignore', windowsHide: true }, (e) => {
      if (!e) answer(false);
      else if (e.code === 'EPERM' || e.code === 'EACCES') answer(true);
      else answer(e.killed || e.signal ? null : false);
    });
  } catch (e) { answer(e.code === 'EPERM' || e.code === 'EACCES'); }
});

// Why nothing may be stopped on this system, '' where stopping works. Asked before a signal is sent.
const stopRefusal = () => '';

// ---- One process, or a few ----

// ---- Start times ----
// A start time tells a process from a later one that got the same pid, so two processes compare what each read. `ps` prints it in the
// language and time zone of whoever asks ("Tue Dec 29 …", "Di. 29 Dez. …", two hours apart under TZ=UTC), so every read here is made
// in one: C and UTC, whatever the caller's environment. Its text is then always 24 characters (`Wed Nov 18 22:00:00 2026`).
const stableEnv = () => ({ ...process.env, LC_ALL: 'C', TZ: 'UTC0' });

// Its start time, or '' when ps is not allowed (sandbox) or the pid is gone. env: only for a caller that must read it as another would.
const startOf = (pid, { env = stableEnv() } = {}) => {
  try { return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000, stdio: QUIET, env, windowsHide: true }).trim(); } catch { return ''; }
};

const LSTART_WIDTH = 24; // `Wed Nov 18 22:00:00 2026`, in C
// Where the date ends: the first `HH:MM:SS YYYY`, in every language (a text of 25 or 32 characters, which a width would cut).
const DATE_END = /^(.*?\d{1,2}:\d{2}:\d{2}\s+\d{4})(?:\s+|$)/;
const splitStart = (rest) => {
  const m = DATE_END.exec(rest);
  if (!m) return { start: rest.slice(0, LSTART_WIDTH).trim(), command: rest.slice(LSTART_WIDTH).trim() };
  return { start: m[1].trim(), command: rest.slice(m[0].length).trim() };
};

const inspectArgs = (pids) => ['-ww', '-o', 'pid=,lstart=,command=', '-p', pids.join(',')];
const inspected = (out) => {
  const found = new Map();
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s(.*)$/.exec(line);
    if (m) found.set(Number(m[1]), splitStart(m[2]));
  }
  return found;
};

// Is a start time on record the one read now (startOf, inspectPids)? true, false, or null when it cannot be told. A record written by an
// older version (no format) holds the text in its writer's language and zone, perhaps cut at 24 characters: one in English is read as a moment, and
// the same moment seen in another zone (a whole number of quarter hours, at most 14 hours) is the same process. One in another language
// cannot be read: null, and the caller keeps what it would keep when `ps` gives no answer. A text with no digit is none: false.
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MAX_ZONE_SECONDS = 14 * 3600;
const ZONE_STEP_SECONDS = 15 * 60;
const momentOf = (text) => {
  const words = String(text).trim().split(/\s+/);
  if (words.length !== 5) return null;
  const month = words.findIndex((w) => MONTHS.includes(w.toLowerCase()) && w.length === 3);
  const day = words.findIndex((w, i) => i !== month && /^\d{1,2}$/.test(w));
  const time = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(words[3] || '');
  const year = /^\d{4}$/.exec(words[4] || '');
  if (month < 0 || day < 0 || !time || !year) return null;
  return Date.UTC(Number(year[0]), MONTHS.indexOf(words[month].toLowerCase()), Number(words[day]), Number(time[1]), Number(time[2]), Number(time[3])) / 1000;
};
// format: START_FORMAT for a record that was read here too (written with it), whose text must then be the same.
const START_FORMAT = 'C UTC';
const sameStart = (recorded, now, format = '') => {
  if (!recorded || !now) return null;
  if (recorded === now) return true;
  if (format === START_FORMAT) return false;
  const [was, is] = [momentOf(recorded), momentOf(now)];
  // a text with no digit in it is no start time in any language (a damaged record): another process. One with digits may be a date in a form
  // read nowhere here (ko_KR `18시 04분 25초`, or ru_RU cut at 24 characters by 1.8.x before its time): not known
  const hasDigit = (text) => /\d/.test(text);
  if (!hasDigit(recorded) || !hasDigit(now)) return false;
  if (was === null || is === null) return null;
  const shift = Math.abs(is - was);
  return shift <= MAX_ZONE_SECONDS && shift % ZONE_STEP_SECONDS === 0;
};

// A start time as ms since 1970, NaN when it is not one. Read here (format START_FORMAT, which every startOf and inspectPids answer is) it is
// UTC: Date.parse would take that text, which names no zone, for local time. A record of an older version holds its writer's local time,
// which Date.parse reads as before (in this process's zone, most likely the writer's).
const startMs = (text, format = '') => {
  if (format !== START_FORMAT) return Date.parse(String(text || ''));
  const seconds = momentOf(text);
  return seconds === null ? NaN : seconds * 1000;
};

// pid -> { start, command } for the pids ps still knows, in ONE ps call; empty when ps fails.
const inspectPids = (pids, { env = stableEnv() } = {}) => {
  if (!pids.length) return new Map();
  let out = '';
  try { out = execFileSync('ps', inspectArgs(pids), { encoding: 'utf8', timeout: 5000, stdio: QUIET, env, windowsHide: true }); } catch (e) { out = e.stdout ? String(e.stdout) : ''; }
  return inspected(out);
};
// What `ps` prints, for the server, which must go on answering while a `ps` hangs: '' when nothing is known. It never throws, never rejects
// and always ends, also when not even SIGKILL ends that `ps` (it can be stuck inside the system).
const ANSWER_MS = 6000;
const psAnswer = (args, more = {}) => new Promise((resolve) => {
  const limit = setTimeout(resolve, ANSWER_MS, '');
  const answer = (text) => { clearTimeout(limit); resolve(text); };
  try { execFile('ps', args, { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL', ...more, windowsHide: true }, (_error, stdout) => answer(String(stdout || ''))); }
  catch { answer(''); }
});
const inspectPidsAsync = async (pids) => (pids.length ? inspected(await psAnswer(inspectArgs(pids), { env: stableEnv() })) : new Map());

// 0 when it cannot be told.
const parentOf = (pid) => {
  try { return Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000, stdio: QUIET, windowsHide: true }).trim()) || 0; } catch { return 0; }
};

// The folder it runs in, '' when it cannot be read.
const workingDirOf = (pid) => {
  if (process.platform === 'linux') { try { return fs.readlinkSync(`/proc/${pid}/cwd`); } catch { /* not ours to read: lsof says the same */ } }
  try {
    const out = execFileSync('lsof', ['-a', '-d', 'cwd', '-Fn', '-p', String(pid)], { encoding: 'utf8', timeout: 5000, stdio: QUIET, windowsHide: true });
    return (out.split('\n').find((line) => line.startsWith('n')) || '').slice(1);
  } catch { return ''; }
};

// Processes that listen on the port, [] when lsof is blocked or nothing listens.
const listenersOn = (port) => {
  try {
    const out = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8', timeout: 5000, stdio: QUIET, windowsHide: true });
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
const printed = (tool, args, timeout, more = {}) => {
  try { return execFileSync(tool, args, { encoding: 'utf8', timeout, stdio: QUIET, maxBuffer: 32 * MB, ...more, windowsHide: true }); } catch (e) { return e.stdout ? String(e.stdout) : null; }
};

// Lines of these columns, read by parsePs in lib/janitor-rules.js. The owner is the numeric uid: on Linux `ps` cuts a user name longer than
// 8 characters ("develop+"), so names cannot be compared.
const PS_COLUMNS = 'pid=,ppid=,etime=,%cpu=,uid=,command=';
const allProcesses = () => printed('ps', ['-axww', '-o', PS_COLUMNS], 15000);
// Map pid -> process group; null when ps gives nothing.
const processGroups = () => {
  const text = printed('ps', ['-ax', '-o', 'pid=,pgid='], 15000);
  return text ? new Map(text.split('\n').map((line) => line.trim().split(/\s+/).map(Number)).filter(([pid, pgid]) => pid > 0 && pgid > 0)) : null;
};
const oneArgs = (pid) => ['-ww', '-o', PS_COLUMNS, '-p', String(pid)];
const oneProcess = (pid, timeout = 15000) => printed('ps', oneArgs(pid), timeout, { killSignal: 'SIGKILL' });
const oneProcessAsync = (pid) => psAnswer(oneArgs(pid));
// The same lines for the page, cut at the width ps chooses. done(error, text), also when `ps` cannot be started: a refused one makes
// execFile throw at once (a sandbox: EPERM), and the server's state build waits for this answer.
const LOOK_EVERY_MS = 5000; // how often the server takes this look
const allProcessesAsync = (done) => {
  try { return execFile('ps', ['-axo', PS_COLUMNS], { timeout: 3000, maxBuffer: 16 * MB, windowsHide: true }, done); } catch (e) { done(e); return null; }
};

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
  try { return execFileSync('ps', ['-axww', '-o', 'pid=,ppid=,etime=,command='], { encoding: 'utf8', timeout: 3000, maxBuffer: 32 * MB, stdio: QUIET, windowsHide: true }); } catch { return null; }
};
// `pid ppid state elapsed`. Returns the child, which is in the list itself.
const listStates = (done) => execFile('ps', ['-ax', '-o', 'pid=,ppid=,stat=,etime='], { timeout: 10000, maxBuffer: 32 * MB, windowsHide: true }, done);
// `pid ppid command`
const listCommands = (done) => execFile('ps', ['-axww', '-o', 'pid=,ppid=,command='], { timeout: 4000, maxBuffer: 16 * MB, windowsHide: true }, done);
// `pid ppid start command`, the start LSTART_WIDTH characters wide (read in C, as every start time here)
const listWithStart = (done) => execFile('ps', ['-axww', '-o', 'pid=,ppid=,lstart=,command='], { timeout: 5000, maxBuffer: 32 * MB, env: stableEnv(), windowsHide: true }, done);

// [{ pid, ppid, name, command }] from two `ps` calls (an executable path may hold spaces, so name and command cannot share one).
// Empty when ps is not allowed.
const namedProcesses = () => {
  const ps = (format) => { try { return execFileSync('ps', ['-axww', '-o', format], { encoding: 'utf8', timeout: 4000, maxBuffer: 32 * MB, stdio: QUIET, windowsHide: true }); } catch { return ''; } };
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
  toolProblem, processListRefused, processListRefusedAsync, stableEnv, startOf, sameStart, startMs, START_FORMAT, inspectPids, inspectPidsAsync, parentOf, workingDirOf, listenersOn, ageSeconds, LSTART_WIDTH, stopRefusal, LOOK_EVERY_MS,
  PS_COLUMNS, allProcesses, processGroups, oneProcess, oneProcessAsync, allProcessesAsync, listeningPorts, workingDirsOf,
  listWithAge, listStates, listCommands, listWithStart, namedProcesses,
};
