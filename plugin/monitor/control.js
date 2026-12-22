#!/usr/bin/env node
// Start / stop / status of ONE project's monitor processes, and `init` for a new project.
//   control.js start    server (the project's port) + janitor --watch, both detached; safe to run again
//   control.js stop     stops this project's server (found by its port) and janitor, nothing else
//   control.js restart  stop + start, then waits for /api/state 200
//   control.js status
//   control.js init --name <name> --port <port> [--repo <dir>] [--title "<title>"]
// The button watcher is not started here: it has to print into the coordinator's session (run `agentdesk watch --once`
// with Bash run_in_background). Run start outside the Claude sandbox: the janitor needs `ps` and `lsof`.
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { loadConfig, MonitorConfigError, CONFIG_RELATIVE_PATH, findConfigFile, isTooWideRoot } = require('./lib/config');
const { ensureLaunchEntry, LAUNCH_RELATIVE_PATH } = require('./lib/launch-config');
const { inspectPids } = require('./lib/file-lock');
const { latestRequests, splitOpenRequests, STALE_HINT } = require('./lib/open-requests');

const WHOAMI_TIMEOUT_MS = 1500;
const SERVER_READY_TIMEOUT_MS = 8000;
const LOG_ROTATE_BYTES = 5 * 1024 * 1024; // a daemon log bigger than this is moved to <log>.1 at the next start (one old copy is kept)
const NESTED_SEARCH_DEPTH = 4;
const NESTED_SEARCH_MAX_DIRS = 5000;
const MIN_PORT = 1024; // the same range lib/config.js accepts
const MAX_PORT = 65535;
const SERVICES = {
  server: { script: 'server.js', args: [], log: 'server.log' },
  janitor: { script: 'janitor.js', args: ['--watch'], log: 'janitor-watch.log' },
};

class ControlError extends Error {}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const runDir = (config) => path.join(config.stateDir, 'run');
const pidFile = (config, service) => path.join(runDir(config), `${service}.json`);

const readPidRecord = (config, service) => {
  let text;
  try { text = fs.readFileSync(pidFile(config, service), 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  try { return JSON.parse(text); } catch { return null; }
};

// Is the recorded process still the one we started? 'running', 'gone', or 'unknown' (ps is blocked, so nothing can be proven).
// A pid file outlives its process (reboot, crash) and pids are reused: the pid alone once made `stop` kill an unrelated program.
// So the pid must still exist, have the recorded start time, and its command line must name the script.
// A record without a start time (written by an older version, or while ps was blocked) proves less: every project's janitor has
// the same script name. Then the process must also be running in THIS project's root (start sets cwd = root); when its working
// directory cannot be read the answer is 'unknown', and nothing is killed on it.
const workingDirOf = (pid) => {
  try {
    const out = execFileSync('lsof', ['-a', '-d', 'cwd', '-Fn', '-p', String(pid)], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    return (out.split('\n').find((line) => line.startsWith('n')) || '').slice(1);
  } catch { return ''; }
};
const samePath = (a, b) => { const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } }; return real(a) === real(b); };

const recordState = (record, service, { inspect = inspectPids, cwdOf = workingDirOf, root = '' } = {}) => {
  if (!record || !Number.isInteger(record.pid) || record.pid <= 0) return 'gone';
  try { process.kill(record.pid, 0); } catch (e) { if (e.code !== 'EPERM') return 'gone'; }
  const info = inspect([record.pid]).get(record.pid);
  if (!info) return inspect([process.pid]).size ? 'gone' : 'unknown';
  if (!info.command.includes(SERVICES[service].script)) return 'gone';
  if (record.procStart) return info.start === record.procStart ? 'running' : 'gone';
  const cwd = cwdOf(record.pid);
  if (!cwd || !root) return 'unknown';
  return samePath(cwd, root) ? 'running' : 'gone';
};

// { record, state }: record is null when there is no pid file.
const serviceRecord = (config, service) => {
  const record = readPidRecord(config, service);
  return { record, state: recordState(record, service, { root: config.root }) };
};

const rotateLog = (file) => {
  try { if (fs.statSync(file).size > LOG_ROTATE_BYTES) fs.renameSync(file, `${file}.1`); } catch { /* no log yet */ }
};

// Who answers on the port: { project, root, pid } from a monitor, 'other' for anything else that listens, null when the port is free.
const askPort = (port) => new Promise((resolve) => {
  const request = http.get({ host: '127.0.0.1', port, path: '/api/whoami', timeout: WHOAMI_TIMEOUT_MS, headers: { Host: `127.0.0.1:${port}` } }, (response) => {
    let body = '';
    response.on('data', (chunk) => { body += chunk; });
    response.on('end', () => {
      try { const who = JSON.parse(body); resolve(who && typeof who.root === 'string' ? who : 'other'); }
      catch { resolve('other'); }
    });
  });
  request.on('timeout', () => { request.destroy(); resolve('other'); });
  request.on('error', (e) => resolve(e.code === 'ECONNREFUSED' ? null : 'other'));
});

const describeOccupant = (who) => (who === 'other' ? 'another program (or an older monitor)' : `the monitor of project "${who.project}" (${who.root})`);

const startDetached = (config, service) => {
  const { script, args, log } = SERVICES[service];
  const logsDir = path.join(config.stateDir, 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(runDir(config), { recursive: true });
  rotateLog(path.join(logsDir, log));
  const logFd = fs.openSync(path.join(logsDir, log), 'a');
  // cwd = the project root, so the child (and everything it starts) resolves this project's config and no other
  const child = spawn(process.execPath, [path.join(__dirname, script), ...args], { cwd: config.root, detached: true, stdio: ['ignore', logFd, logFd] });
  fs.closeSync(logFd);
  child.unref();
  const procStart = inspectPids([child.pid]).get(child.pid)?.start || '';
  fs.writeFileSync(pidFile(config, service), `${JSON.stringify({ pid: child.pid, procStart, startedAt: new Date().toISOString(), script })}\n`);
  return child.pid;
};

const startServer = async (config) => {
  const who = await askPort(config.port);
  if (who && (who === 'other' || path.resolve(who.root) !== config.root)) {
    throw new ControlError(`port ${config.port} is already used by ${describeOccupant(who)}. Each project needs its own port: change "port" in ${config.file}, or stop that program.`);
  }
  if (who) return `server already running (pid ${who.pid})`;
  const pid = startDetached(config, 'server');
  const deadline = Date.now() + SERVER_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(250);
    const now = await askPort(config.port);
    if (now && now !== 'other' && path.resolve(now.root) === config.root) return `server started (pid ${pid})`;
  }
  throw new ControlError(`the server did not answer on port ${config.port} within ${SERVER_READY_TIMEOUT_MS / 1000}s; see ${path.join(config.stateDir, 'logs', SERVICES.server.log)}`);
};

const UNVERIFIED = 'cannot be checked (ps or lsof gave no answer: run this outside the sandbox; if it still cannot be checked, stop that process by hand and delete its file in <stateDir>/run)';

const startJanitor = (config) => {
  const { record, state } = serviceRecord(config, 'janitor');
  if (state === 'running') return `janitor watcher already running (pid ${record.pid})`;
  if (state === 'unknown') return `janitor watcher not started: pid ${record.pid} from an earlier start ${UNVERIFIED}`;
  return `janitor watcher started (pid ${startDetached(config, 'janitor')})`;
};

const start = async (config) => {
  console.log(`project ${config.name} (${config.root})`);
  console.log(await startServer(config));
  console.log(startJanitor(config));
  console.log(`monitor: http://127.0.0.1:${config.port}`);
  const browserLine = launchLine(config);
  if (browserLine) console.log(browserLine);
  console.log('button watcher: run `agentdesk watch --once` with Bash run_in_background (it must print into this session); run it again after each batch');
};

// Processes that listen on the port (lsof), [] when lsof is blocked or nothing listens.
const listenersOn = (port) => {
  try {
    const out = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    return [...new Set(out.split('\n').map((l) => Number(l.trim())).filter((n) => Number.isInteger(n) && n > 0))];
  } catch { return []; }
};
const parentOf = (pid) => {
  try { return Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()) || 0; } catch { return 0; }
};
const isServerProcess = (pid, root, { checkCwd }) => {
  const info = inspectPids([pid]).get(pid);
  if (!info || !info.command.includes(SERVICES.server.script)) return false;
  if (!checkCwd) return true;
  const cwd = workingDirOf(pid);
  return Boolean(cwd) && samePath(cwd, root);
};
const alivePid = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const signal = (pid, sig) => { try { process.kill(pid, sig); } catch { /* already gone */ } };
const waitPortFree = async (port, ms) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) { if (!(await askPort(port))) return true; await sleep(150); }
  return !(await askPort(port));
};

// The monitor is found by what answers on THIS project's port (/api/whoami names its root), not by the pid file: the file is
// missing or wrong when another shell started the server, or when a wrapper (the Claude desktop "disclaimer" helper) sits
// between the shell and node. What is killed: the answering pid and the port's listeners, each only if its command names
// server.js (the listeners other than the answering pid must also run in this root), plus a wrapper parent whose command
// names server.js and runs in this root. Anything else is never signalled. Then it waits until the port is free.
const stopServer = async (config) => {
  const who = await askPort(config.port);
  if (!who) { fs.rmSync(pidFile(config, 'server'), { force: true }); return 'server: not running'; }
  if (who === 'other' || path.resolve(who.root) !== config.root) return `server: port ${config.port} is used by ${describeOccupant(who)}, not this project; nothing was stopped`;
  const targets = new Set();
  if (Number.isInteger(who.pid) && who.pid > 0 && isServerProcess(who.pid, config.root, { checkCwd: false })) targets.add(who.pid);
  for (const pid of listenersOn(config.port)) if (isServerProcess(pid, config.root, { checkCwd: true })) targets.add(pid);
  if (!targets.size) return `server: answers on port ${config.port} as pid ${who.pid} but that process cannot be verified (ps or lsof gave no answer: run this outside the sandbox); nothing was stopped`;
  const wrappers = new Set();
  for (const pid of targets) {
    const parent = parentOf(pid);
    if (parent > 1 && !targets.has(parent) && isServerProcess(parent, config.root, { checkCwd: true })) wrappers.add(parent);
  }
  const all = [...wrappers, ...targets]; // the wrapper first, so it cannot restart its child
  for (const pid of all) signal(pid, 'SIGTERM');
  let free = await waitPortFree(config.port, 5000);
  if (!free) { for (const pid of all) signal(pid, 'SIGKILL'); free = await waitPortFree(config.port, 3000); }
  if (!free) throw new ControlError(`server: sent stop to pid ${all.join(', ')} but port ${config.port} is still in use`);
  fs.rmSync(pidFile(config, 'server'), { force: true });
  return `server: stopped (pid ${all.join(', ')})`;
};

const stopJanitor = (config) => {
  const { record, state } = serviceRecord(config, 'janitor');
  if (state === 'unknown') return `janitor: pid ${record.pid} ${UNVERIFIED}; nothing was stopped`;
  if (state !== 'running') { fs.rmSync(pidFile(config, 'janitor'), { force: true }); return 'janitor: not running'; }
  // (state 'unknown' returned above: an unverifiable record is never signalled and its pid file is kept)
  process.kill(record.pid, 'SIGTERM');
  fs.rmSync(pidFile(config, 'janitor'), { force: true });
  return `janitor: stopped (pid ${record.pid})`;
};

const stop = async (config) => { console.log(await stopServer(config)); console.log(stopJanitor(config)); };

const STATE_READY_TIMEOUT_MS = 20000;
const stateAnswers = (port) => new Promise((resolve) => {
  const request = http.get({ host: '127.0.0.1', port, path: '/api/state', timeout: 3000, headers: { Host: `127.0.0.1:${port}` } }, (response) => { response.resume(); resolve(response.statusCode === 200); });
  request.on('timeout', () => { request.destroy(); resolve(false); });
  request.on('error', () => resolve(false));
});

// stop + start, then wait until /api/state answers 200 (the new server code is really serving).
const restart = async (config) => {
  await stop(config);
  await start(config);
  const deadline = Date.now() + STATE_READY_TIMEOUT_MS;
  while (Date.now() < deadline) { if (await stateAnswers(config.port)) { console.log('server: ready (/api/state 200)'); return; } await sleep(300); }
  throw new ControlError(`the server restarted but /api/state did not answer 200 within ${STATE_READY_TIMEOUT_MS / 1000}s; see ${path.join(config.stateDir, 'logs', SERVICES.server.log)}`);
};

const requestLines = (config) => {
  let text = '';
  try { text = fs.readFileSync(path.join(config.stateDir, 'requests.jsonl'), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const { openRequests, staleRequests } = splitOpenRequests(latestRequests(text), { staleAfterHours: config.requests.staleAfterHours });
  const line = (r) => `  ${r.id} ${r.type} ${r.target || ''} ${r.status} ${r.ageHours === null ? '?' : `${r.ageHours}h`}`;
  return [
    `requests: ${openRequests.length} open, ${staleRequests.length} stale`,
    ...openRequests.map(line),
    ...staleRequests.map((r) => `${line(r)}  <- ${STALE_HINT}`),
  ];
};

const status = async (config) => {
  const who = await askPort(config.port);
  const serverLine = !who ? 'not running'
    : who !== 'other' && path.resolve(who.root) === config.root ? `running (pid ${who.pid})`
      : `PORT CONFLICT: ${config.port} is used by ${describeOccupant(who)}`;
  const janitor = serviceRecord(config, 'janitor');
  const janitorLine = janitor.state === 'running' ? `running (pid ${janitor.record.pid})`
    : janitor.state === 'unknown' ? `pid ${janitor.record.pid} ${UNVERIFIED}` : 'not started by `agentdesk start`';
  console.log([
    `project:  ${config.name}`,
    `root:     ${config.root}`,
    `config:   ${config.file}`,
    `state:    ${config.stateDir}`,
    `url:      http://127.0.0.1:${config.port}`,
    `server:   ${serverLine}`,
    `janitor:  ${janitorLine}`,
    ...requestLines(config),
  ].join('\n'));
  // a script or the owner can tell from the exit code that the page is not there: 2 = not running, 3 = another program on the port
  if (!who) process.exitCode = 2;
  else if (serverLine.startsWith('PORT CONFLICT')) process.exitCode = 3;
};

const readFlags = (argv) => {
  const flags = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] === undefined) throw new ControlError(`init: expected --flag value pairs, got ${argv[i]}`);
    flags[argv[i].slice(2)] = argv[i + 1];
  }
  return flags;
};

// A config in a folder below startDir (bounded search; dependency and dot folders are skipped), or ''.
const findConfigBelow = (startDir) => {
  let visited = 0;
  const queue = [{ dir: startDir, depth: 0 }];
  while (queue.length && visited < NESTED_SEARCH_MAX_DIRS) {
    const { dir, depth } = queue.shift();
    visited++;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const child = path.join(dir, entry.name);
      if (fs.existsSync(path.join(child, CONFIG_RELATIVE_PATH))) return path.join(child, CONFIG_RELATIVE_PATH);
      if (depth + 1 < NESTED_SEARCH_DEPTH) queue.push({ dir: child, depth: depth + 1 });
    }
  }
  return '';
};

// Ports named by the monitor configs of the folders beside this one (sibling projects, which may not be running now):
// { port: config file }. Unreadable or broken configs are skipped.
const siblingConfigPorts = (dir) => {
  const parent = path.dirname(dir);
  const ports = new Map();
  let entries = [];
  try { entries = fs.readdirSync(parent, { withFileTypes: true }); } catch { return ports; }
  for (const entry of entries.slice(0, NESTED_SEARCH_MAX_DIRS)) {
    if (!entry.isDirectory() || path.join(parent, entry.name) === dir) continue;
    const file = path.join(parent, entry.name, CONFIG_RELATIVE_PATH);
    try { const port = Number(JSON.parse(fs.readFileSync(file, 'utf8')).port); if (Number.isInteger(port) && !ports.has(port)) ports.set(port, file); } catch { /* none or broken */ }
  }
  return ports;
};

// The first port after `port` that no program listens on and no sibling config names, or 0.
const suggestPort = async (port, taken) => {
  for (let candidate = port + 1; candidate <= Math.min(port + 50, MAX_PORT); candidate++) {
    if (!taken.has(candidate) && !(await askPort(candidate))) return candidate;
  }
  return 0;
};

// The desktop app's browser pane opens pages listed in .claude/launch.json: keep an entry for the monitor there (config openInBrowser).
const launchLine = (config) => {
  if (!config.openInBrowser) return '';
  const launch = ensureLaunchEntry(config);
  if (!launch.name) return `browser pane: no entry added (${launch.skipped})`;
  return `browser pane: ${launch.changed ? 'added' : 'has'} the "${launch.name}" entry in ${LAUNCH_RELATIVE_PATH} (Claude desktop app: open it beside the chat)`;
};

const init = async (argv) => {
  const flags = readFlags(argv);
  const port = Number(flags.port);
  if (!flags.name || !Number.isInteger(port)) throw new ControlError('usage: agentdesk init --name <name> --port <port> [--repo <dir>] [--title "<title>"] [--language ar|en]');
  if (flags.language !== undefined && !['ar', 'en'].includes(flags.language)) throw new ControlError('--language must be ar or en');
  const file = path.join(process.cwd(), CONFIG_RELATIVE_PATH);
  if (fs.existsSync(file)) throw new ControlError(`${file} already exists`);
  if (isTooWideRoot(path.resolve(process.cwd()))) throw new ControlError('a monitor project cannot be the home folder or the disk root: every folder and process below would belong to it. Run init inside the project folder.');
  const parentConfig = findConfigFile(process.cwd());
  if (parentConfig) throw new ControlError(`this folder already belongs to the monitor project at ${parentConfig}; a project inside a project would share its agents`);
  const nestedConfig = findConfigBelow(process.cwd());
  if (nestedConfig) throw new ControlError(`a folder below this one is already a monitor project (${nestedConfig}); a project around another project would treat its processes as its own`);
  if (port < MIN_PORT || port > MAX_PORT) throw new ControlError(`--port must be a whole number between ${MIN_PORT} and ${MAX_PORT}`);
  const taken = siblingConfigPorts(path.resolve(process.cwd()));
  const who = await askPort(port);
  const usedBy = who ? describeOccupant(who) : taken.has(port) ? `the monitor config ${taken.get(port)} (not running now)` : '';
  if (usedBy) {
    const free = await suggestPort(port, taken);
    throw new ControlError(`port ${port} is already used by ${usedBy}; each project needs its own port. ${free ? `Port ${free} is free: agentdesk init --name ${flags.name} --port ${free}` : 'Pick another port.'}`);
  }
  const raw = { name: flags.name, ...(flags.title ? { title: flags.title } : {}), port, language: flags.language || 'en', repo: flags.repo || '.', stateDir: '.monitor/state', gate: { lanes: { full: { command: 'npm test' } } } };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`, { flag: 'wx' });
  const browserLine = launchLine({ root: process.cwd(), port, openInBrowser: true });
  console.log(`created ${file}\n${browserLine}\nstate will live in ${path.join(process.cwd(), '.monitor')} (add .monitor/ to .gitignore)\nnext: agentdesk start`);
};

const main = async () => {
  const [verb, ...rest] = process.argv.slice(2);
  if (verb === 'init') return init(rest);
  if (!['start', 'stop', 'restart', 'status'].includes(verb)) throw new ControlError('usage: control.js start|stop|restart|status|init');
  const config = loadConfig();
  if (verb === 'start') return start(config);
  if (verb === 'stop') return stop(config);
  if (verb === 'restart') return restart(config);
  return status(config);
};

module.exports = { recordState, findConfigBelow };

if (require.main === module) main().catch((e) => {
  if (!(e instanceof ControlError) && !(e instanceof MonitorConfigError)) throw e;
  console.error(`agentdesk: ${e.message}`);
  process.exit(1);
});
