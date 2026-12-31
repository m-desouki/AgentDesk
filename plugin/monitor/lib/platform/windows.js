// Windows: the same questions as posix.js, answered by two programs that every Windows has, PowerShell 5.1 and netstat. It only reads.
// - One look at the processes costs 0.2 s and more, nearly all of it the start of PowerShell. So every question is one listing of all of
//   them, and nothing is asked twice inside an answer.
// - An account without administrator rights cannot read the command line of most processes. Such a process runs, but nobody can say whose it
//   is: `unreadable` in inspectPids, '(unknown)' in a list. Never "not running", never "ours".
// - The system keeps the number of a parent that ended, and gives numbers out again. So a parent counts only if it started before its child.
// - The folder a process runs in and its owner are not asked for: not known.
// Both programs are started by their full path, without a shell, without a window and with a time limit. The hooks load this.
const path = require('path').win32;
const { execFile, execFileSync, spawnSync } = require('child_process');
const { programPath } = require('../program-path');
const { PS_COLUMNS, ageSeconds, stableEnv, toolProblem: posixToolProblem } = require('./posix');
const { SYSTEM, cleanEnv } = require('./windows-system');

const POWERSHELL = path.join(SYSTEM, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const NETSTAT = path.join(SYSTEM, 'netstat.exe');

const LIMIT_MS = 10000; // the first PowerShell after a start of the computer is slow
const optionsNow = () => ({ encoding: 'utf8', timeout: LIMIT_MS, maxBuffer: 32 * 1024 * 1024, windowsHide: true, cwd: process.platform === 'win32' ? SYSTEM : undefined, env: cleanEnv() });
const QUIET = ['ignore', 'pipe', 'ignore'];

// ---- Processes ----

// One line a process: `pid parent start name command`, name and command in base64 (UTF-8), '-' for what cannot be read; then
// `end <lines> <the pid of this PowerShell>`. So the output is plain ASCII, whatever code page, language or time zone the computer has: the
// start is UTC in the fixed form 2026-12-23T20:54:51.1234560Z. No double quote in here: the command line would need them escaped.
const LIST_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  '$text=New-Object System.Text.StringBuilder',
  '$count=0',
  "function Pack($value){if($value){[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$value))}else{'-'}}",
  'foreach($p in @(Get-CimInstance -ClassName Win32_Process -Property ProcessId,ParentProcessId,CreationDate,Name,CommandLine)){'
    + "$start='-'",
  "if($p.CreationDate){$start=$p.CreationDate.ToUniversalTime().ToString('o',[Globalization.CultureInfo]::InvariantCulture)}",
  "[void]$text.Append(([string]$p.ProcessId)+' '+([string]$p.ParentProcessId)+' '+$start+' '+(Pack $p.Name)+' '+(Pack $p.CommandLine)+[char]10)",
  '$count++}',
  "[Console]::Out.Write($text.ToString()+'end '+$count+' '+$PID)",
].join(';');
const LIST_ARGS = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', LIST_SCRIPT];

const START = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/; // one width, so earlier is also smaller as text
const LSTART_WIDTH = 28;
const LOOK_EVERY_MS = 30000; // for a look that comes back by itself, as the one for the page's header
const unpack = (word) => (word === '-' ? '' : Buffer.from(word, 'base64').toString('utf8'));

// pid -> { pid, parent, start, name, command }, '' for what cannot be read and 0 for a parent that is not known. null when the listing is not
// whole: cut off, or without this very process.
const parseProcesses = (text, self = process.pid) => {
  const lines = String(text).split(/\r?\n/).filter(Boolean);
  const end = /^end (\d+) (\d+)$/.exec(lines.pop() || '');
  if (!end || Number(end[1]) !== lines.length) return null;
  const found = new Map();
  for (const line of lines) {
    const m = /^(\d+) (\d+) (\S+) ([\w+/=-]+) ([\w+/=-]+)$/.exec(line);
    if (!m) return null;
    found.set(Number(m[1]), { pid: Number(m[1]), parent: Number(m[2]), start: START.test(m[3]) ? m[3] : '', name: unpack(m[4]), command: unpack(m[5]) });
  }
  if (!found.has(self)) return null;
  const startedBefore = (parent, child) => Boolean(parent && parent.start && child.start) && parent.start < child.start;
  const parents = new Map([...found.values()].map((proc) => [proc.pid, startedBefore(found.get(proc.parent), proc) ? proc.parent : 0]));
  for (const proc of found.values()) proc.parent = parents.get(proc.pid);
  found.delete(Number(end[2])); // the PowerShell that made the list
  return found;
};

const processesNow = (timeout = LIMIT_MS) => {
  try { return parseProcesses(execFileSync(POWERSHELL, LIST_ARGS, { ...optionsNow(), timeout, stdio: QUIET, windowsHide: true })); } catch { return null; }
};
// done(error, processes), the processes null with an error. Throws at once where no program can be started, as execFile does.
const processesLater = (done) => {
  const child = execFile(POWERSHELL, LIST_ARGS, { ...optionsNow(), windowsHide: true }, (error, out) => {
    const running = error ? null : parseProcesses(out);
    if (running) done(null, running); else done(error || new Error('the list of processes is not whole'), null);
  });
  if (child && child.stdin) child.stdin.end(); // PowerShell can wait for the end of an open input
  return child;
};
// The same for the server, which must go on answering meanwhile: null when nothing is known. It never throws, never rejects and always ends.
const ANSWER_MS = LIMIT_MS + 1000;
const processesAnswer = () => new Promise((resolve) => {
  const limit = setTimeout(resolve, ANSWER_MS, null);
  const answer = (running) => { clearTimeout(limit); resolve(running); };
  try { processesLater((_error, running) => answer(running)); } catch { answer(null); }
});

// '' when it is not known or the process is gone.
const startOf = (pid) => processesNow()?.get(Number(pid))?.start || '';

// A start time is read here in one form only, UTC (START), whoever asks: the same process is the same text. true, false, or null when one
// of the two is missing. A record in the form of posix.js is no start time of this system: another process.
const START_FORMAT = 'ISO UTC';
const sameStart = (recorded, now) => (!recorded || !now ? null : String(recorded).trim() === String(now).trim());
// ms since 1970, NaN when it is not one (listWithStart pads it to LSTART_WIDTH)
const startMs = (text) => { const start = String(text || '').trim(); return START.test(start) ? Date.parse(start) : NaN; };

// pid -> { start, command } for the pids that run; empty when nothing is known. `unreadable`: it runs, and its command line or its start
// cannot be read ('').
const inspected = (running, pids) => {
  const found = new Map();
  if (!running) return found;
  for (const pid of pids) {
    const proc = running.get(pid);
    if (proc) found.set(pid, { start: proc.start, command: proc.command, ...(proc.start && proc.command ? {} : { unreadable: true }) });
  }
  return found;
};
const inspectPids = (pids) => inspected(pids.length ? processesNow() : null, pids);
const inspectPidsAsync = async (pids) => inspected(pids.length ? await processesAnswer() : null, pids);

const parentOf = (pid) => processesNow()?.get(Number(pid))?.parent || 0;

// ---- The lists of posix.js, one process a line, for the readers they have ----

const UNKNOWN = '(unknown)';
const two = (n) => String(n).padStart(2, '0');
// [[days-]hours:]minutes:seconds, as in an etime column; '-' when the start is not known
const elapsed = (start, now) => {
  if (!start) return '-';
  const seconds = Math.max(0, Math.floor((now - Date.parse(start)) / 1000));
  const [days, hours] = [Math.floor(seconds / 86400), Math.floor(seconds / 3600) % 24];
  return `${days ? `${days}-` : ''}${days || hours ? `${two(hours)}:` : ''}${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;
};
const oneLine = (command) => command.replace(/\s+/g, ' ').trim() || UNKNOWN;
const textOf = (procs, line) => [...procs].map(line).filter(Boolean).map((text) => `${text}\n`).join('');

// The columns PS_COLUMNS. Its share of the processor is not asked for (0.0), nor its owner ('-', which is nobody to the janitor).
const janitorLine = (now) => (proc) => `${proc.pid} ${proc.parent} ${elapsed(proc.start, now)} 0.0 - ${oneLine(proc.command)}`;
const janitorText = (running) => textOf(running.values(), janitorLine(Date.now()));
const allProcesses = () => { const running = processesNow(); return running && janitorText(running); };
const oneText = (running, pid) => running && textOf([running.get(Number(pid))].filter(Boolean), janitorLine(Date.now()));
const oneProcess = (pid, timeout) => oneText(processesNow(timeout), pid);
const oneProcessAsync = async (pid) => oneText(await processesAnswer(), pid) || '';

// done(error, text), the text '' with an error.
const listLater = (toText, done) => processesLater((error, running) => (error ? done(error, '') : done(null, toText(running))));
// also when PowerShell cannot be started: the server's state build waits for this answer
const allProcessesAsync = (done) => { try { return listLater(janitorText, done); } catch (e) { done(e, ''); return null; } };
const listCommands = (done) => listLater((running) => textOf(running.values(), (proc) => `${proc.pid} ${proc.parent} ${oneLine(proc.command)}`), done);
// without those whose start is not known: a start is what the readers of this list prove a process by
const listWithStart = (done) => listLater((running) => textOf(running.values(), (proc) => proc.start && `${proc.pid} ${proc.parent} ${proc.start.padEnd(LSTART_WIDTH)} ${oneLine(proc.command)}`), done);

// The shell of a background job is not looked for: Git Bash runs a program in a new process, so a shell with the number that was recorded can be
// gone while its job runs, and the job would be called ended. Not known, so nothing is recorded and no job is closed by it.
const listWithAge = () => null;
const listsAges = false; // so a reader of listWithAge tells "never known here" from "did not answer this time"
const listStates = (done) => { setImmediate(done, new Error('the shells of background jobs are not known on Windows'), ''); };

// [{ pid, ppid, name, command }]: the name without .exe, and in the place of a command line that cannot be read.
const namedProcesses = () => [...(processesNow() || new Map()).values()].map((proc) => {
  const name = proc.name.replace(/\.exe$/i, '');
  return { pid: proc.pid, ppid: proc.parent, name, command: proc.command || name };
});

// ---- Ports ----

// { pid: [ports] } of every TCP listener, IPv4 and IPv6. The word for the state is in the language of the computer, and can be more than one
// word: a listener is known by its other end, which is no address and port 0.
const parseListeners = (text) => {
  const ports = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*TCP\s+\S+:(\d+)\s+(?:0\.0\.0\.0|\[::\]):0\s(?:.*\s)?(\d+)\s*$/.exec(line);
    if (!m || !Number(m[1]) || !Number(m[2])) continue;
    const own = ports[m[2]] || (ports[m[2]] = []);
    if (!own.includes(Number(m[1]))) own.push(Number(m[1]));
  }
  return ports;
};
const NETSTAT_ARGS = ['-ano']; // both kinds of TCP in one call
const netstatOptions = () => ({ ...optionsNow(), encoding: 'latin1' }); // the words are in an old code page, and are not read

// Empty also when netstat does not answer: ask toolProblem('lsof') before believing it.
const listeningPorts = () => {
  try { return parseListeners(execFileSync(NETSTAT, NETSTAT_ARGS, { ...netstatOptions(), stdio: QUIET, windowsHide: true })); } catch { return {}; }
};
const listenersOn = (port) => Object.entries(listeningPorts()).filter(([, ports]) => ports.includes(Number(port))).map(([pid]) => Number(pid));

// ---- What is not known, and what is not done ----

// A program of the system folder, by its full path.
const systemProgram = (name) => path.join(SYSTEM, name);

const workingDirOf = () => '';
const processGroups = () => null; // Windows has no process groups
const workingDirsOf = () => ({});
const processListRefused = () => false; // Claude Code has no command sandbox here
const processListRefusedAsync = () => Promise.resolve(false); // the server's form of the same answer

// Why nothing is stopped, for whoever would send a signal. A signal here ends one process at once and leaves its children.
const stopRefusal = () => 'AgentDesk does not stop processes on Windows yet';

// The two questions by the names they have elsewhere: 'ps' is the list of processes, 'lsof' the ports.
const PROBES = {
  ps: { program: POWERSHELL, args: LIST_ARGS, options: optionsNow, works: (out) => parseProcesses(out) !== null, what: 'the list of processes cannot be read on this Windows: PowerShell' },
  lsof: { program: NETSTAT, args: NETSTAT_ARGS, options: netstatOptions, works: (out) => Object.keys(parseListeners(out)).length > 0, what: 'the open ports cannot be read on this Windows: netstat' },
};
const toolProblem = (tool, { run = spawnSync } = {}) => {
  if (!PROBES[tool]) return posixToolProblem(tool, { run: (name, args, options) => run(programPath(name), args, { ...options, windowsHide: true }) });
  const { program, args, options, works, what } = PROBES[tool];
  const res = run(program, args, { ...options(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  if (res.error && res.error.code === 'ENOENT') return `${what} is not in the system folder`;
  if (!res.error && res.status === 0 && works(String(res.stdout || ''))) return '';
  return `${what} ${res.error && res.error.code === 'ETIMEDOUT' ? 'did not answer in time' : 'did not give it (a rule of this computer may restrict it)'}`;
};

module.exports = {
  toolProblem, processListRefused, processListRefusedAsync, stableEnv, stopRefusal, startOf, sameStart, startMs, START_FORMAT, inspectPids, inspectPidsAsync, parentOf, workingDirOf, listenersOn, systemProgram, ageSeconds, LSTART_WIDTH, LOOK_EVERY_MS,
  PS_COLUMNS, allProcesses, processGroups, oneProcess, oneProcessAsync, allProcessesAsync, listeningPorts, workingDirsOf,
  listWithAge, listsAges, listStates, listCommands, listWithStart, namedProcesses,
  parseProcesses, parseListeners, // for the tests
};
