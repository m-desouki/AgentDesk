#!/usr/bin/env node
// Start / stop / status of ONE project's monitor processes, and `init` for a new project.
//   control.js start    server (the project's port) + janitor --watch, both detached; safe to run again. With janitor.enabled false:
//                       the server only, and a janitor that still runs is stopped
//   control.js stop     stops this project's server (found by its port) and janitor, nothing else. The credit host (credit-host.js) ends with the
//                       server; one that was left without a server is ended too, by a touch of the credit record and never by a signal
//                       stop refuses while a gate of the project runs, and keeps the janitor of a server it could not stop
//   control.js restart  stop + start (the janitor is stopped only once the new server is up), then waits for /api/state 200. The credit host is told before, and waits for the new server
//                       stop and restart refuse inside a git worktree, unless --from-worktree is given (lib/from-worktree.js); start
//                       then does not restart a broken server either
//   control.js status
//   control.js diagnostics   the text a problem report can carry (lib/diagnostics.js); works when the server is down too
//   control.js init [<name>] [<port>] [--name <name>] [--port <port>] [--repo <dir>] [--title "<title>"]
//                       without a name the folder's is used, without a port the first one from 6400 that is free and no other project holds
// The button watcher is not started here: it has to print into the coordinator's session (`watch --once` with
// Bash run_in_background). start refuses to run where a sandbox would cripple the server and the janitor (sandboxBlocks below).
require('./lib/node-version').requireNode();
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { loadConfig, sayBindingUnknown, MonitorConfigError, CONFIG_RELATIVE_PATH, INIT_LANES, findConfigFile, isTooWideRoot, normalize } = require('./lib/config');
const { configErrorText } = require('./lib/config-broken');
const { staleHookWarning } = require('./lib/guard-install');
const { isRootOf, isSameFolder } = require('./lib/checkouts');
const { configNotes } = require('./lib/config-keys');
const { ensureLaunchEntry, monitorUrl, LAUNCH_RELATIVE_PATH } = require('./lib/launch-config');
const { isFileError, fileErrorText, isSystemError, systemErrorText } = require('./lib/file-error');
const { isBranchName } = require('./lib/branch-name');
const { inspectPids, pidSpace, pidIsLocal, pidAlive, withFileLock } = require('./lib/file-lock');
const { toolProblem, gitProblem } = require('./lib/system-tools');
const { workingDirOf, listenersOn, parentOf, processListRefused, sameStart, START_FORMAT, stopRefusal } = require('./lib/platform');
const { offlineText } = require('./lib/diagnostics');
const { programPath, backlogHint } = require('./lib/program-path');
const { askToStop } = require('./lib/stop-request');
const { CLI_FILE, cliCommand, shownPath, fitsInRule, allowRules } = require('./lib/cli-command');
const { withoutSession, bindingUnknown, sessionIdIn, boundSessions } = require('./lib/session-binding');
const { refusalFromWorktree } = require('./lib/from-worktree');
const { plainName, oneWord, named, inQuotes } = require('./lib/plain-name');
const { field } = require('./lib/watch-verdict');
const { isOwnFolder } = require('./lib/own-folder');
const { NO_DEBUGGER } = require('./lib/no-debugger');
const { liveGateHolders } = require('./lib/gate-lock');
const { parseFrontmatter } = require('./lib/frontmatter');
const { stateNotIgnored, ignoreState, isFirstWarning, forgetWarning } = require('./lib/state-ignored');
const { readPlainFile } = require('./lib/project-file');
const { phase0Line } = require('./lib/phase0-status');
const { checkWritable, isRefused, readStateJson, readStateText, openToAppend } = require('./lib/state-file');
const { survey, countsOf, hasHistory } = require('./lib/survey');
const { pageTrouble, troubleWords, statusTail } = require('./lib/page-health');
const { isTakeoverPending, setTakeover, TAKEOVER_LINE } = require('./lib/takeover');
const { runningVersion, staleServerLine } = require('./lib/server-version');
const { hostThere, hostWords, endLeftHost } = require('./lib/credit-host-file');
const { otherInstallLine } = require('./lib/marketplace-name');
const { latestRequests, splitOpenRequests, STALE_HINT } = require('./lib/open-requests');
const EXIT = require('./lib/exit-codes');
const { portsFile, listedPorts, listedPortsOf, claimPort } = require('./lib/port-list');
const { getAnswer } = require('./lib/http-answer');

const WHOAMI_TIMEOUT_MS = 1500;
const SERVER_READY_TIMEOUT_MS = process.platform === 'win32' ? 20000 : 8000; // the first start of node after a restart of Windows is slow
const STARTING_UP_MS = 60 * 1000; // a recorded server younger than this may not listen yet
const LOG_ROTATE_BYTES = 5 * 1024 * 1024; // a daemon log bigger than this is moved to <log>.1 at the next start (one old copy is kept)
const NESTED_SEARCH_DEPTH = 4;
const NESTED_SEARCH_MAX_DIRS = 5000;
const MIN_PORT = 1024; // the same range lib/config.js accepts
const MAX_PORT = 65535;
const FIRST_PORT = 6400; // where `init` looks when no port is given
const PORTS_LOOKED_AT = 200;
const CLAIM_ATTEMPTS = 3;
// The janitor writes at least one line to its log every 5 minutes (janitor.js WATCH_MS). Where its process cannot be looked at (another
// container), a log quiet for longer than this means it is gone.
const JANITOR_QUIET_MS = 15 * 60 * 1000;
const SERVICES = {
  server: { script: 'server.js', args: [], log: 'server.log' },
  janitor: { script: 'janitor.js', args: ['--watch'], log: 'janitor-watch.log' },
};

class ControlError extends Error {
  constructor(message, exitCode = EXIT.FAILED) { super(message); this.exitCode = exitCode; }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const runDir = (config) => path.join(config.stateDir, 'run');
const pidFile = (config, service) => path.join(runDir(config), `${service}.json`);

const readPidRecord = (config, service) => {
  let text;
  try { text = readStateText(pidFile(config, service)); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  try { return JSON.parse(text); } catch { return null; }
};

// Is the recorded process still the one we started? 'running', 'gone', 'unknown' (ps is missing or blocked, so nothing can be proven),
// or 'elsewhere' (started in another container or sandbox: its pid means nothing here).
// A pid file outlives its process (reboot, crash) and pids are reused: the pid alone once made `stop` kill an unrelated program.
// So the pid must still exist, have the recorded start time, and its command line must name the script.
// A record without a start time (written by an older version, or while ps was blocked) proves less: every project's janitor has
// the same script name. Then the process must also be running in THIS project's root (start sets cwd = root); when its working
// directory cannot be read the answer is 'unknown', and nothing is killed on it.
const samePath = (a, b) => { const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } }; return real(a) === real(b); };

const recordState = (record, service, { inspect = inspectPids, cwdOf = workingDirOf, root = '' } = {}) => {
  if (!record || !Number.isInteger(record.pid) || record.pid <= 0) return 'gone';
  if (record.space && !pidIsLocal(record)) return 'elsewhere';
  if (!pidAlive(record.pid)) return 'gone';
  // one question for both: a `ps` that hung for the first and answered the second would make a process that runs look gone
  const seen = inspect([record.pid, process.pid]);
  const info = seen.get(record.pid);
  if (!info) return seen.has(process.pid) ? 'gone' : 'unknown';
  // it runs, but Windows does not show whose it is: only another start time proves that it is a later program
  if (info.unreadable) return record.procStart && info.start && info.start !== record.procStart ? 'gone' : 'unknown';
  if (!info.command.includes(SERVICES[service].script)) return 'gone';
  // a record of an older version in another language cannot be read: then it proves as little as one without a start time
  const same = record.procStart ? sameStart(record.procStart, info.start, record.startFormat) : null;
  if (same !== null) return same ? 'running' : 'gone';
  const cwd = cwdOf(record.pid);
  if (!cwd || !root) return 'unknown';
  return samePath(cwd, root) ? 'running' : 'gone';
};

// { record, state }: record is null when there is no pid file. 'foreign': the process runs in another folder, so it is not this project's;
// the record came with a copy of the project folder. It is never signalled, and its record is left.
const serviceRecord = (config, service) => {
  const record = readPidRecord(config, service);
  const state = recordState(record, service, { root: config.root });
  if (state === 'running') {
    const cwd = workingDirOf(record.pid);
    // a folder that cannot be read could be another project's, whose record came with a copy of the folder: not ours to signal
    if (!cwd) return { record, state: 'unknown' };
    if (fs.existsSync(cwd) && !isSameFolder(cwd, config.root)) return { record, state: 'foreign' };
  }
  return { record, state: state === 'elsewhere' && service === 'janitor' && logQuietMs(config, service) > JANITOR_QUIET_MS ? 'gone' : state };
};
const logQuietMs = (config, service) => { try { return Date.now() - fs.statSync(path.join(config.stateDir, 'logs', SERVICES[service].log)).mtimeMs; } catch { return Infinity; } };

// Why a recorded process cannot be judged from here, and what to do about it. Nothing here proves the record stale (a process that
// is gone is found and replaced without a word), so no line tells anyone to stop a process: the one recorded may well be healthy.
const whyUnverified = (config, service, state, verb, record) => {
  if (state === 'elsewhere') return 'was started in another container or sandbox and cannot be reached from here: do this where it was started';
  const tool = toolProblem('ps') || toolProblem('lsof');
  if (/is not installed|does not know the options|did not answer|on this Windows/.test(tool)) return `cannot be checked: ${tool}`;
  // `status` is approved ahead in its slash command, so its output never asks Claude to leave the sandbox.
  if (tool && verb === 'status') return `cannot be checked from here, a command sandbox hides it: \`status\` in your own terminal shows it`;
  if (tool) return `cannot be checked from here: run \`${verb}\` again outside the command sandbox`;
  if (record.procStart && workingDirOf(record.pid)) return `could not be checked, \`ps\` gave no answer about it: run \`${verb}\` again`; // it answers by now
  const proof = stopRefusal() ? 'Task Manager (Details) shows no node.exe with that pid' : `\`ps -p <pid>\` shows that it is not this project's ${service}`;
  return `cannot be checked: ${stopRefusal() ? 'Windows does not show whose it is' : 'its working folder cannot be read'}. Delete ${shownPath(pidFile(config, service))} only if ${proof}`;
};

const rotateLog = (file) => {
  try { if (fs.statSync(file).size > LOG_ROTATE_BYTES) fs.renameSync(file, `${file}.1`); } catch { /* no log yet */ }
};

// Who answers on the port: { project, root, pid } from a monitor, 'other' for anything else that listens, null when the port is free.
// onSilent is called as well for an 'other' that gave no answer at all (too slow, or it dropped the connection): it may be our own.
const WHOAMI_MAX_BYTES = 64 * 1024;
const askPort = async (port, onSilent = () => {}) => {
  let answer;
  try { answer = await getAnswer({ host: '127.0.0.1', port, path: '/api/whoami', timeout: WHOAMI_TIMEOUT_MS, headers: { Host: `127.0.0.1:${port}` } }, { deadlineMs: WHOAMI_TIMEOUT_MS * 2, maxBytes: WHOAMI_MAX_BYTES }); }
  catch (e) {
    if (e.code === 'ECONNREFUSED') return null;
    if (e.code === 'ECONNRESET' || e.code === 'ETIMEDOUT') onSilent(); // it may be our own: too slow, or it dropped the connection
    return 'other';
  }
  try { const who = JSON.parse(answer.body); return who && typeof who.root === 'string' ? { ...who, pid: Number.isInteger(who.pid) ? who.pid : 0 } : 'other'; }
  catch { return 'other'; }
};

// { who, isSilent }
const lookAtPort = async (port) => {
  let isSilent = false;
  const who = await askPort(port, () => { isSilent = true; });
  return { who, isSilent };
};

// The recorded server, for when nobody answers on the port in the settings: { record, state } as serviceRecord gives it. Where `ps` says
// nothing, the port it was started on can: this project's own answer there proves it runs ('running'), and a port that does not listen, long
// after the start, proves that it serves nowhere ('not-serving'; its record stays, for the process may still be there).
const recordedServer = async (config) => {
  const { record, state } = serviceRecord(config, 'server');
  if (state !== 'unknown' || !Number.isInteger(record.port)) return { record, state };
  const { who, isSilent } = await lookAtPort(record.port);
  if (who && who !== 'other' && who.pid === record.pid && isRootOf(who.root, config.root)) return { record, state: 'running' };
  return { record, state: isSilent || isStartingUp(record) ? state : 'not-serving' };
};
const isStartingUp = (record) => Math.abs(Date.now() - Date.parse(record.startedAt)) < STARTING_UP_MS;
const mayServe = ({ state }) => state === 'running' || state === 'unknown';

// For a server that is proven to be this project's ('running') while the port in the settings gives no answer.
const silentServer = (config, record) => `this project's monitor is there (pid ${record.pid}, ${Number.isInteger(record.port) ? `started on port ${record.port}` : 'the port it was started on is not recorded'}) but does not answer on port ${config.port}`;
const whatToDo = (config, record, verb) => {
  if (Number.isInteger(record.port) && record.port !== config.port) return `The port was changed while it ran: set "port" in ${shownPath(config.file)} back to ${record.port}, run \`${cliCommand('stop')}\`, then set the new port and run \`${cliCommand('start')}\``;
  return `It may be busy or hung: run \`${cliCommand(verb)}\` again in a moment; if it still does not answer, end pid ${record.pid} yourself, then run \`${cliCommand(verb)}\``;
};

// Windows keeps ranges of ports for itself (Hyper-V, WSL): nothing answers on such a port, and no server can open it either. So there a port
// is free only when it can be opened. Elsewhere this is not asked: a command sandbox may refuse it.
const canOpen = (port) => new Promise((resolve) => {
  if (process.platform !== 'win32') { resolve(true); return; }
  const probe = net.createServer();
  probe.once('error', () => resolve(false));
  probe.listen({ port, host: '127.0.0.1', exclusive: true }, () => probe.close(() => resolve(true)));
});
const isFree = async (port) => !(await askPort(port)) && canOpen(port);
const KEPT_PORT = 'Windows itself or a program that does not answer';

const describeOccupant = (who) => (who === 'other' ? 'another program (or an older monitor)' : `the monitor of project ${inQuotes(who.project, 80)} (${shownPath(who.root)})`);

// Not there at all, or holding nothing but the state folder: a server that still runs makes that one again after its project was
// moved. A folder that merely cannot be looked at counts as there.
const isGone = (config, dir) => {
  const [state] = path.relative(config.root, config.stateDir).split(path.sep);
  try { return fs.readdirSync(dir).every((name) => name === state); } catch (e) { return e.code === 'ENOENT' || e.code === 'ENOTDIR'; }
};
const isElsewhere = (who) => Boolean(who.pidSpace) && who.pidSpace !== pidSpace();
// Whether the server that answers is this project's own, left naming the path the project folder had before it was moved or
// renamed: the record (which moved with the folder) names its pid, process start and port, that path is gone, and the process
// runs in this folder. Without the last, a copy of the folder would take a moved original's server for its own.
const isMovedServer = (config, who) => {
  if (who === 'other' || isElsewhere(who) || !path.isAbsolute(who.root) || !isGone(config, who.root)) return false;
  const { record, state } = serviceRecord(config, 'server');
  if (state !== 'running' || !record.procStart || record.pid !== who.pid || record.port !== config.port) return false;
  const cwd = workingDirOf(record.pid);
  return Boolean(cwd) && isSameFolder(cwd, config.root);
};
// For a server of another root that may still be this project's: its old path is gone, or this folder's record names it.
// '' for any other, else what the user can do.
const maybeOwn = (config, who) => {
  // a pid from another container or sandbox names some other process here
  if (who === 'other' || !(who.pid > 0) || isElsewhere(who)) return '';
  if (isGone(config, who.root)) return ` The project is not at that path any more, but it is not proven that pid ${who.pid} is this project's monitor from before a move: if it is, end pid ${who.pid} yourself, then run \`${cliCommand('start')}\``;
  if (readPidRecord(config, 'server')?.pid !== who.pid) return '';
  return ` This folder's record names that server too (pid ${who.pid}), as in a copy of a project folder: run \`stop\` in the folder it names`;
};

const writePidRecord = (config, service, pid) => {
  const procStart = inspectPids([pid]).get(pid)?.start || '';
  fs.writeFileSync(pidFile(config, service), `${JSON.stringify({ pid, space: pidSpace(), procStart, startFormat: START_FORMAT, startedAt: new Date().toISOString(), script: SERVICES[service].script, ...(service === 'server' && { port: config.port }) })}\n`);
};
const startDetached = (config, service) => {
  const { script, args, log } = SERVICES[service];
  const logsDir = path.join(config.stateDir, 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(runDir(config), { recursive: true });
  if (isOwnFolder(logsDir, config)) rotateLog(path.join(logsDir, log));
  checkWritable(path.join(logsDir, log), { maxBytes: Infinity });
  const logFd = openToAppend(path.join(logsDir, log));
  // cwd = the project root, so the child (and everything it starts) resolves this project's config and no other
  const child = spawn(process.execPath, [...NO_DEBUGGER, path.join(__dirname, script), ...args], { cwd: config.root, env: withoutSession(), detached: true, stdio: ['ignore', logFd, logFd], windowsHide: true });
  fs.closeSync(logFd);
  child.unref();
  try { writePidRecord(config, service, child.pid); } catch (e) {
    child.kill(); // a process with no record could not be stopped later
    throw e;
  }
  return child.pid;
};

// '' unless the server that answers is older than this plugin, or runs from its install under the marketplace's other name.
const oldServerLine = async (config, who) => {
  const command = inspectPids([who.pid]).get(who.pid)?.command;
  return staleServerLine(await runningVersion(config.port, config.root, { who, command })) || otherInstallLine(command, cliCommand('restart'));
};

// Nobody answers on the port. A server that an earlier `start` began a moment ago gets the time to start up; then a recorded one that runs,
// or may run, means that no other is started. Gives what the port says now.
const waitForRecorded = async (config, first) => {
  let port = first;
  let found = await recordedServer(config);
  if (mayServe(found) && isStartingUp(found.record) && (found.record.port ?? config.port) === config.port) {
    const deadline = Date.now() + SERVER_READY_TIMEOUT_MS;
    while (Date.now() < deadline && pidAlive(found.record.pid)) {
      await sleep(250);
      port = await lookAtPort(config.port);
      if (port.who && !port.isSilent) return port;
    }
    found = await recordedServer(config);
  }
  const { record, state } = found;
  if (state === 'running') throw new ControlError(`${silentServer(config, record)}. Nothing was started. ${whatToDo(config, record, 'start')}.`);
  const why = ['unknown', 'elsewhere'].includes(state) ? ` The recorded pid ${record.pid} ${whyUnverified(config, 'server', state, 'start', record)}.` : '';
  // a record with no port (1.6.0 and before wrote none) has nothing else to be checked by, so asking again may never help
  const wayOut = record && !Number.isInteger(record.port) ? ` An older version wrote this record, with no port to check it by. If this stays: when your system's list of processes shows that pid ${record.pid} is not this project's monitor, delete ${shownPath(pidFile(config, 'server'))} and run \`${cliCommand('start')}\` again; when it is, end it first.` : '';
  if (state === 'unknown' && !port.isSilent) throw new ControlError(`this project's monitor may still run.${why} Nothing was started.${wayOut}`);
  if (port.isSilent) throw new ControlError(`port ${config.port} is held by something that does not answer, so it is not known whose it is: it may be this project's monitor, busy or hung. Nothing was started.${why} Run \`${cliCommand('start')}\` again in a moment; if it still does not answer, see which program holds the port.`, EXIT.PORT_TAKEN);
  return port;
};

// The deploys that run now: background rows the page knows as deploys (lib/background-jobs.js).
const runningDeploys = (config) => {
  let rows = {};
  try { rows = readStateJson(path.join(config.stateDir, 'agents.json')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return Object.values(rows).filter((row) => row && row.status === 'working' && (/^deploy-/.test(row.id || '') || row.jobKind === 'deploy'));
};
const gateNames = (gates) => gates.map((gate) => `${oneWord(gate.id, '?')}, pid ${gate.pid}${gate.elsewhere ? ' in another container or sandbox' : ''}`).join('; ');

// A server of this project whose page does not load or whose code folder is gone: it is replaced, unless a gate or a deploy runs.
// Gives { lines, isStopped }.
const replaceBroken = async (config, who, trouble, args) => {
  const found = `server running (pid ${who.pid}), but ${troubleWords(trouble)}`;
  // the new server would run the worktree's code for every session of the project
  const refusal = refusalFromWorktree(config, { what: 'restart the monitor of', args });
  if (refusal) {
    process.exitCode = EXIT.FAILED;
    return { isStopped: false, lines: [found, `not restarted: ${refusal.replace(/^refused: /, '')}`] };
  }
  const gates = liveGateHolders(path.join(config.stateDir, 'locks'));
  const deploys = runningDeploys(config);
  if (gates.length || deploys.length) {
    const what = gates.length ? `a gate is running (${gateNames(gates)})` : `a deploy is running (${deploys.map((row) => oneWord(row.id, '?')).join('; ')})`;
    process.exitCode = EXIT.FAILED;
    return { isStopped: false, lines: [found, `not restarted: ${what}. Run /agentdesk:start again when it has finished`] };
  }
  if (await announceRestart(config)) console.log('credit host: told of the restart, the yes for work on Console credit stays');
  const server = await stopServer(config);
  if (!server.ok) throw new ControlError(`${found}. ${server.line}`);
  const janitor = await stopJanitor(config); // it runs from the same folder
  return { isStopped: true, lines: [`${found}: restarting`, server.line, janitor.line] };
};

const startServer = async (config, args) => {
  const seen = await lookAtPort(config.port);
  let { who } = !seen.who || seen.isSilent ? await waitForRecorded(config, seen) : seen;
  // this project's server and janitor from before a move still hold the old paths: both are ended, and new ones start
  const replaced = [];
  if (who && isMovedServer(config, who)) {
    const server = await stopServer(config);
    if (!server.ok) throw new ControlError(server.line);
    replaced.push(server.line, (await stopJanitor(config)).line);
    who = null;
  }
  if (who && (who === 'other' || !isRootOf(who.root, config.root))) {
    const own = maybeOwn(config, who);
    throw new ControlError(`port ${config.port} is already used by ${describeOccupant(who)}. Each project needs its own port: change "port" in ${shownPath(config.file)}, or stop that program.${own}`, EXIT.PORT_TAKEN);
  }
  if (who) {
    const trouble = await pageTrouble(config.port, who);
    const broken = trouble && await replaceBroken(config, who, trouble, args);
    if (broken?.isStopped) replaced.push(...broken.lines);
    else {
      const old = await oldServerLine(config, who);
      return [...(broken ? broken.lines : [`server already running (pid ${who.pid})`]), old].filter(Boolean).join('\n');
    }
  }
  if (!(await canOpen(config.port))) throw new ControlError(`port ${config.port} is already used by ${KEPT_PORT}. Change "port" in ${shownPath(config.file)}.`, EXIT.PORT_TAKEN);
  const pid = startDetached(config, 'server');
  const deadline = Date.now() + SERVER_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(250);
    const now = await askPort(config.port);
    if (!now || now === 'other') continue;
    if (isRootOf(now.root, config.root)) {
      if (!now.pid || now.pid === pid || (now.pidSpace && now.pidSpace !== pidSpace())) {
        const trouble = await pageTrouble(config.port, now);
        if (trouble) process.exitCode = EXIT.FAILED;
        const warning = trouble ? [`warning: ${troubleWords(trouble)}; see ${shownPath(path.join(config.stateDir, 'logs', SERVICES.server.log))}`] : [];
        return [...replaced, `server started (pid ${pid})`, ...warning].join('\n');
      }
      // another `start` at the same moment was first and ours ends by itself: the record names the one that serves
      writePidRecord(config, 'server', now.pid);
      return [...replaced, `server already running (pid ${now.pid})`].join('\n');
    }
    // another project's server took the port between the look above and ours
    throw new ControlError(`port ${config.port} is already used by ${describeOccupant(now)}. Each project needs its own port: change "port" in ${shownPath(config.file)}, or stop that program.`, EXIT.PORT_TAKEN);
  }
  throw new ControlError(`the server did not answer on port ${config.port} within ${SERVER_READY_TIMEOUT_MS / 1000}s; see ${shownPath(path.join(config.stateDir, 'logs', SERVICES.server.log))}`);
};

// What does not work on Windows yet, said at every start: '' elsewhere.
const offLine = () => (stopRefusal() ? `off on Windows for now: the gate, and with it its kill guard and checkout guard, which refuse nothing here; the janitor: leftover processes and merged worktrees stay, and an agent's background jobs are not closed; keeping the computer awake; \`bind\`; work on Console credit; the computer's load, shown as not known. AgentDesk does not support Windows yet: this has not been tried on a Windows computer` : '');

const JANITOR_OFF = 'off (janitor.enabled is false in monitor.json)';
// `start` still succeeds then, so the line says what is missing.
const NO_JANITOR = '\nwarning: the monitor runs WITHOUT its janitor: nothing closes leftover processes or merged worktrees';
// The line for a janitor that is there, or may be; '' when one can be started.
const janitorThere = (config, { record, state }) => {
  if (state === 'running') return `janitor watcher already running (pid ${record.pid})`;
  if (state === 'unknown' || state === 'elsewhere') return `janitor watcher not started: pid ${record.pid} from an earlier start ${whyUnverified(config, 'janitor', state, 'start', record)}${NO_JANITOR}`;
  return '';
};
// Longer than the lock's own default: under it `ps` looks at processes, which can take seconds on a busy machine.
const JANITOR_LOCK_WAIT_MS = 20000;
const startJanitor = async (config) => {
  const found = serviceRecord(config, 'janitor');
  const { state } = found;
  if (!config.janitor.enabled) {
    // one still running was started before the setting changed: it holds the old config, so it is stopped here
    if (state === 'gone' || state === 'foreign') return `janitor watcher: ${JANITOR_OFF}`;
    const { ok, line } = await stopJanitor(config);
    if (!ok) process.exitCode = 1;
    return `janitor watcher: ${JANITOR_OFF}\n${line}`;
  }
  const there = janitorThere(config, found);
  if (there) return there;
  const refusal = stopRefusal(); // closing is all it does
  if (refusal) return `janitor watcher not started: ${refusal}${NO_JANITOR}`;
  const psProblem = toolProblem('ps');
  if (psProblem) return `janitor watcher not started: ${psProblem}${NO_JANITOR}`;
  fs.mkdirSync(runDir(config), { recursive: true });
  // looked at again under the lock: another `start` may have begun one since the look above
  let isMine = false;
  try {
    return withFileLock(`${pidFile(config, 'janitor')}.lock`, () => {
      isMine = true;
      return janitorThere(config, serviceRecord(config, 'janitor')) || `janitor watcher started (pid ${startDetached(config, 'janitor')})`;
    }, { waitMs: JANITOR_LOCK_WAIT_MS });
  } catch (e) {
    if (isMine) throw e;
    return `janitor watcher not started: ${e.message}. Another start may be at work: run \`${cliCommand('status')}\`, and start again if there is no janitor${NO_JANITOR}`;
  }
};

// A server or janitor started inside a command sandbox inherits it: git and ps fail for as long as they live, and on Linux the port
// opens in the sandbox's own network, where no browser reaches it. Better to start nothing and say why; the user decides.
const sandboxBlocks = () => (process.platform === 'linux' && Boolean(process.env.SANDBOX_RUNTIME)) || processListRefused();
const refuseInSandbox = () => {
  if (sandboxBlocks()) throw new ControlError('blocked by the command sandbox: the server and the janitor need ps, lsof, git and a port the browser can reach, for as long as they run. Nothing was started or stopped. Run this command outside the sandbox, and tell the user which command and why.');
};

// One line when the folder has no git history to work with: everything else still runs.
const gitNote = (dir) => { const why = gitProblem(dir); return why ? `note: ${why}: gates name no commit, and tasks show no branches or merges` : ''; };

// Why this command acts on another project than the folder's; nothing for a session that is not bound.
const boundLines = (config) => (bindingUnknown(sessionIdIn()) ? [`session:  ${bindingUnknown(sessionIdIn())}`] : config.bound ? [`session:  bound to this monitor since ${named(config.bound.at)}, with \`bind\`, instead of the monitor of the session's folder (\`${cliCommand('unbind')}\` undoes it)`] : []);

// What `start` says when it could not list its port; '' when it did.
const distrustLine = (why) => `port list: ${shownPath(portsFile())} is not used (${why}), so ports other projects hold are not known from it; delete or fix that file`;
const portListLine = (port, { holder, distrust, failed }) => {
  if (holder) return `port list: port ${port} stays listed for the project in ${shownPath(holder)}, whose monitor.json names it too; give one of the two projects another port`;
  if (distrust) return distrustLine(distrust);
  return failed ? `port list: ${shownPath(portsFile())} could not be written (${failed}): while this monitor is stopped, a new project may be given its port` : '';
};

const usedPortOf = (config) => readPidRecord(config, 'server')?.port;
const start = async (config, { usedPort: knownPort, args = [], replacesJanitor = false } = {}) => {
  refuseInSandbox();
  const usedPort = knownPort ?? usedPortOf(config); // before the new server writes its own
  console.log([`project ${named(config.name, 80)} (${shownPath(config.root)})`, ...boundLines(config)].join('\n'));
  console.log(await startServer(config, args));
  // read before the claim replaces it: a port changed before the first start has no other record of the one `init` wrote an entry for
  const listedBefore = listedPortsOf(config.root);
  const listLine = portListLine(config.port, claimPort(config.port, config.root));
  if (listLine) console.log(listLine);
  // a restart's: only here, after the new server is up, so that a restart that fails leaves the old janitor at work
  if (replacesJanitor) {
    const { ok, line } = await stopJanitor(config);
    (ok ? console.log : console.error)(line);
    if (!ok) process.exitCode = EXIT.FAILED;
  }
  console.log(await startJanitor(config));
  if (offLine()) console.log(offLine());
  const staleGuard = staleHookWarning(config);
  if (staleGuard) console.error(staleGuard);
  const notIgnored = stateNotIgnored(config);
  if (notIgnored) { if (isFirstWarning(config.stateDir)) console.error(notIgnored); }
  else forgetWarning(config.stateDir); // ignored now: said again if that ever stops
  if (hostWords(config.root)) console.log(`credit host: ${hostWords(config.root)}`);
  console.log(`monitor: http://127.0.0.1:${config.port}`);
  const browserLine = launchLine(config, [usedPort, ...listedBefore]);
  if (browserLine) console.log(browserLine);
  const noGit = gitNote(config.repo);
  if (noGit) console.log(noGit);
  for (const note of config.notes()) console.log(note);
  console.log(`button watcher: run \`${cliCommand('watch --once')}\` with Bash run_in_background (it must print into this session); run it again after each batch`);
  if (isTakeoverPending(config)) console.log(TAKEOVER_LINE);
};

const isServerProcess = (pid, root, { checkCwd }) => {
  const info = inspectPids([pid]).get(pid);
  if (!info || !info.command.includes(SERVICES.server.script)) return false;
  if (!checkCwd) return true;
  const cwd = workingDirOf(pid);
  return Boolean(cwd) && samePath(cwd, root);
};
const signal = (pid, sig) => { try { process.kill(pid, sig); } catch { /* already gone */ } };
const waitPortFree = async (port, ms) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) { if (!(await askPort(port))) return true; await sleep(150); }
  return !(await askPort(port));
};

// Where nothing may be stopped from outside (Windows): the server is asked to end itself (lib/stop-request.js). When it is not proven to be
// ours, refuses, or goes on, it is left as it is. The pid is named for the user only when the system says that it holds the port.
const STOPS_WITHIN_MS = 8000;
const stopByAsking = async (config, who) => {
  const why = await askToStop(config, who.pid);
  if (!why && await waitPortFree(config.port, STOPS_WITHIN_MS)) {
    fs.rmSync(pidFile(config, 'server'), { force: true });
    return { ok: true, line: `server: stopped (pid ${who.pid}), it ended itself` };
  }
  const isListener = who.pid > 0 && listenersOn(config.port).includes(who.pid);
  const byHand = `To end it yourself: Task Manager, Details, ${isListener ? `the node.exe with pid ${who.pid}` : 'a node.exe'}, only if you know it as this monitor`;
  return { ok: false, line: `server: NOT stopped, it still answers on port ${config.port}: ${why || 'it was asked to stop and still runs'}. ${stopRefusal()}, so nothing was ended. ${byHand}` };
};

// The monitor is found by what answers on THIS project's port (/api/whoami names its root), not by the pid file: the file is
// missing or wrong when another shell started the server, or when a wrapper (the Claude desktop "disclaimer" helper) sits
// between the shell and node. What is killed: the answering pid and the port's listeners, each only if its command names
// server.js (the listeners other than the answering pid must also run in this root), plus a wrapper parent whose command
// names server.js and runs in this root. Anything else is never signalled. Then it waits until the port is free.
// Both stop functions return { ok, line }; ok is false when something of this project was left running.
const stopServer = async (config, verb = 'stop') => { // verb: what the advice says to run again
  const { who, isSilent } = await lookAtPort(config.port);
  if (!who || isSilent) {
    // no answer proves nothing about the recorded process: it may hang, or run on the port the settings named before
    const { record, state } = await recordedServer(config);
    if (state === 'running') return { ok: false, isSilent: true, line: `server: NOT stopped, ${silentServer(config, record)}. Its record is kept. ${whatToDo(config, record, verb)}` };
    if (state === 'unknown') return { ok: false, isSilent: true, line: `server: NOT stopped, port ${config.port} does not answer and the recorded pid ${record.pid} ${whyUnverified(config, 'server', state, verb, record)}. Its record is kept` };
    if (isSilent) return { ok: true, portTaken: true, line: `server: port ${config.port} is held by something that does not answer, so it is not known whose it is; nothing was stopped` };
    if (state === 'elsewhere') return { ok: true, line: 'server: not running here; it was last started in another container or sandbox: if it still runs, stop it there' };
    if (state === 'gone') fs.rmSync(pidFile(config, 'server'), { force: true });
    return { ok: true, line: 'server: not running' };
  }
  if (who === 'other' || (!isRootOf(who.root, config.root) && !isMovedServer(config, who))) {
    const own = maybeOwn(config, who);
    // a server this folder's record names, whose path is gone, is probably ours and still runs: that is no success
    const ok = !(own && isGone(config, who.root) && readPidRecord(config, 'server')?.pid === who.pid);
    return { ok, portTaken: true, line: `server: port ${config.port} is used by ${describeOccupant(who)}, not this project; nothing was stopped${own && `.${own}`}` };
  }
  if (who.pidSpace && who.pidSpace !== pidSpace()) return { ok: false, line: `server: NOT stopped, it still answers on port ${config.port}: it runs in another container or sandbox (pid ${who.pid} there), so stop it where it was started` };
  if (stopRefusal()) return stopByAsking(config, who);
  const targets = new Set();
  // the pid an answer names is taken on its word only when it is the recorded one: any program can answer on the port and name another
  if (Number.isInteger(who.pid) && who.pid > 0 && isServerProcess(who.pid, config.root, { checkCwd: readPidRecord(config, 'server')?.pid !== who.pid })) targets.add(who.pid);
  for (const pid of listenersOn(config.port)) if (isServerProcess(pid, config.root, { checkCwd: true })) targets.add(pid);
  if (!targets.size) return { ok: false, line: `server: NOT stopped, it still answers on port ${config.port} (pid ${who.pid}): ${toolProblem('ps') || `\`ps\` does not show that process as this monitor's server; if a sandbox hides it, run this command outside the sandbox, and tell the user which command and why`}` };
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
  return { ok: true, line: `server: stopped (pid ${all.join(', ')})` };
};

const JANITOR_ENDS_MS = 8000;
const stopJanitor = async (config, verb = 'stop') => {
  const { record, state } = serviceRecord(config, 'janitor');
  if (state === 'unknown' || state === 'elsewhere') return { ok: false, line: `janitor: NOT stopped, pid ${record.pid} ${whyUnverified(config, 'janitor', state, verb, record)}` };
  if (state === 'foreign') return { ok: true, line: 'janitor: not running' };
  if (state !== 'running') { fs.rmSync(pidFile(config, 'janitor'), { force: true }); return { ok: true, line: 'janitor: not running' }; }
  const refusal = stopRefusal();
  if (refusal) return { ok: false, line: `janitor: NOT stopped (pid ${record.pid}): ${refusal}` };
  // (an unverifiable record returned above: it is never signalled and its pid file is kept). It may end by itself meanwhile.
  signal(record.pid, 'SIGTERM');
  // its record stays until it is gone: without it a new janitor starts beside one that is in the middle of a round
  const until = Date.now() + JANITOR_ENDS_MS;
  while (pidAlive(record.pid) && Date.now() < until) await sleep(100);
  const isEnding = pidAlive(record.pid);
  fs.rmSync(pidFile(config, 'janitor'), { force: true });
  return { ok: true, line: isEnding ? `janitor: told to stop (pid ${record.pid}), still ending its round` : `janitor: stopped (pid ${record.pid})` };
};

// For a server that could not be stopped: signals nothing and removes nothing, and says what is there.
const leftJanitor = (config, verb) => {
  const { record, state } = serviceRecord(config, 'janitor');
  if (state === 'unknown' || state === 'elsewhere') return stopJanitor(config, verb); // which only says so for these
  return { ok: true, line: state === 'running' ? `janitor: left running (pid ${record.pid})` : 'janitor: not running' };
};

// It ends by itself with its server. One that does not is told through the record, which works also where nobody can talk to it.
const HOST_ENDS_MS = 3000;
const HOST_TOLD_MS = 8000;
const endHost = async (config) => {
  const host = hostThere(config.root);
  if (!host) return { ok: true, line: '' };
  const until = Date.now() + HOST_ENDS_MS;
  while (hostThere(config.root) && Date.now() < until) await sleep(100);
  const ok = await endLeftHost(config.root, { ms: HOST_TOLD_MS });
  return { ok, line: ok ? 'credit host: ended' : `credit host: NOT ended, pid ${host.pid} still holds its place. If your system's list of processes shows that this pid is credit-host.js, end it yourself. Deleting the Console key ends all work with it too` };
};
// Before a restart: the server passes it on, and the host then waits a minute for the next one. An older server knows nothing of it.
const ANNOUNCE_TIMEOUT_MS = 5000;
const announceRestart = async (config) => {
  try {
    const { who } = await lookAtPort(config.port);
    if (!who || who === 'other' || !isRootOf(who.root, config.root)) return false;
    // the action token goes to the recorded server only, never to whatever else answers on the port
    const { record, state } = serviceRecord(config, 'server');
    if (state !== 'running' || record.pid !== who.pid) return false;
    const response = await fetch(`http://127.0.0.1:${config.port}/api/credit/restart`, { method: 'POST', body: '{}', signal: AbortSignal.timeout(ANNOUNCE_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${config.port}`, 'X-AgentDesk': '1', 'X-Monitor-Token': readStateText(path.join(config.stateDir, 'action-token')).trim() } });
    return response.ok && (await response.json()).isKept === true;
  } catch { return false; } // then the owner is asked again, as after a stop
};

// What could not be stopped makes the command fail: a script (or a person who reads only the exit code) must not take it for stopped.
const stop = async (config, { saysBound = true, ofRestart = false } = {}) => {
  if (saysBound) for (const line of boundLines(config)) console.log(line);
  const verb = ofRestart ? 'restart' : 'stop';
  const server = await stopServer(config, verb);
  // a server that stays keeps its janitor; a restart stops it only in the start() that follows, once the new server is up
  const janitor = !server.ok ? await leftJanitor(config, verb) : ofRestart ? { ok: true, line: '' } : await stopJanitor(config);
  const host = ofRestart || !server.ok ? { ok: true, line: '' } : await endHost(config);
  for (const { ok, line } of [server, janitor, host]) if (line) (ok ? console.log : console.error)(line);
  // (in a restart the start that follows says it)
  if (!server.ok || !janitor.ok || !host.ok) process.exitCode = EXIT.FAILED;
  else if (server.portTaken && !ofRestart) process.exitCode = EXIT.PORT_TAKEN;
  return { serverStopped: server.ok, isSilent: server.isSilent };
};

const STATE_READY_TIMEOUT_MS = 20000;
const stateAnswers = (port) => new Promise((resolve) => {
  const request = http.get({ host: '127.0.0.1', port, path: '/api/state', timeout: 3000, headers: { Host: `127.0.0.1:${port}` } }, (response) => { response.resume(); resolve(response.statusCode === 200); });
  request.on('timeout', () => { request.destroy(); resolve(false); });
  request.on('error', () => resolve(false));
});

// Both logs the start below opens, looked at while the old server still runs.
const refuseBadLogs = (config) => {
  for (const service of ['server', ...(config.janitor.enabled ? ['janitor'] : [])]) {
    try { checkWritable(path.join(config.stateDir, 'logs', SERVICES[service].log), { maxBytes: Infinity }); }
    catch (e) { if (!isRefused(e)) throw e; throw new ControlError(`not restarted: ${e.message}. Nothing was stopped`); }
  }
};

// A stop or restart in the middle of a gate takes the page away from whoever watches it.
const refuseDuringGate = (config, { not, then }) => {
  const locks = path.join(config.stateDir, 'locks');
  const gates = liveGateHolders(locks);
  if (!gates.length) return;
  // a lock from another container or sandbox counts until it is too old: only the user can know that its gate has ended
  const elsewhere = gates.filter((gate) => gate.elsewhere).map((gate) => shownPath(gate.file));
  const stuck = elsewhere.length ? `. If no gate runs there, delete that lock file: ${elsewhere.join(', ')}` : '';
  throw new ControlError(`${not}: a gate is running (${gateNames(gates)}). Nothing was stopped; ${then} when it has finished. Its lock is in ${shownPath(locks)}${stuck}`);
};

// stop + start, then wait until /api/state answers 200 (the new server code is really serving).
const restart = async (config) => {
  refuseInSandbox(); // before the stop: a refused restart must leave the running server alone
  refuseBadLogs(config);
  refuseDuringGate(config, { not: 'not restarted', then: 'restart' });
  const usedPort = usedPortOf(config); // the stop deletes the record
  const isKept = await announceRestart(config);
  if (isKept) console.log('credit host: told of the restart, the yes for work on Console credit stays');
  const { serverStopped, isSilent } = await stop(config, { saysBound: false, ofRestart: true }); // the start below says it
  if (!serverStopped) throw new ControlError(`${isSilent ? 'not restarted: the old server was not stopped, and no second one was started' : 'not restarted: the old server is still the one that serves'}. Nothing was stopped, the janitor included`);
  await start(config, { usedPort, replacesJanitor: true });
  const deadline = Date.now() + STATE_READY_TIMEOUT_MS;
  while (Date.now() < deadline) { if (await stateAnswers(config.port)) { console.log('server: ready (/api/state 200)'); return; } await sleep(300); }
  throw new ControlError(`the server restarted but /api/state did not answer 200 within ${STATE_READY_TIMEOUT_MS / 1000}s; see ${shownPath(path.join(config.stateDir, 'logs', SERVICES.server.log))}`);
};

const requestLines = (config) => {
  let text = '';
  try { text = readStateText(path.join(config.stateDir, 'requests.jsonl')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const { openRequests, staleRequests } = splitOpenRequests(latestRequests(text), { staleAfterHours: config.requests.staleAfterHours });
  const line = (r) => `  ${field(r.id)} ${field(r.type)} ${field(r.target)} ${field(r.status)} ${r.ageHours === null ? '?' : `${r.ageHours}h`}`;
  return [
    `requests: ${openRequests.length} open, ${staleRequests.length} stale`,
    ...openRequests.map(line),
    ...staleRequests.map((r) => `${line(r)}  <- ${STALE_HINT}`),
  ];
};

const status = async (config) => {
  const { who, isSilent } = await lookAtPort(config.port);
  const recorded = !who || isSilent ? await recordedServer(config) : { state: 'gone' };
  const isOurs = Boolean(who) && who !== 'other' && isRootOf(who.root, config.root);
  const old = isOurs ? await oldServerLine(config, who) : '';
  const trouble = isOurs && recorded.state === 'gone' ? await pageTrouble(config.port, who) : null;
  const serverLine = recorded.state === 'running' ? `${silentServer(config, recorded.record)}. ${whatToDo(config, recorded.record, 'status')}`
    : recorded.state === 'unknown' ? `port ${config.port} does not answer; the recorded pid ${recorded.record.pid} ${whyUnverified(config, 'server', recorded.state, 'status', recorded.record)}`
    : !who ? 'not running'
    : isSilent ? `PORT CONFLICT: ${config.port} is held by something that does not answer, so it is not known whose it is`
    : isOurs ? `running (pid ${who.pid})${trouble ? statusTail(trouble, shownPath(path.join(config.stateDir, 'logs', SERVICES.server.log))) : ''}`
      : `PORT CONFLICT: ${config.port} is used by ${describeOccupant(who)}`;
  const janitor = serviceRecord(config, 'janitor');
  const janitorOn = config.janitor.enabled;
  // a monitor without its janitor looks fine on the page, so this is where it is said
  const isThere = isOurs || mayServe(recorded);
  const missing = isThere ? `NOT running - warning: nothing closes leftover processes or merged worktrees; ${isOurs && recorded.state === 'gone' ? 'run /agentdesk:start to bring it back' : '/agentdesk:start brings it back once the server answers'}` : 'not started';
  const janitorLine = janitor.state === 'running' ? `running (pid ${janitor.record.pid})${janitorOn ? '' : `, but janitor.enabled is now false: \`${cliCommand('start')}\` stops it`}`
    : janitor.state === 'unknown' || janitor.state === 'elsewhere' ? `pid ${janitor.record.pid} ${whyUnverified(config, 'janitor', janitor.state, 'status', janitor.record)}` : !janitorOn ? JANITOR_OFF : stopRefusal() ? `off: ${stopRefusal()}` : missing;
  console.log([
    `project:  ${named(config.name, 80)}`,
    `root:     ${shownPath(config.root)}`,
    ...boundLines(config),
    `config:   ${shownPath(config.file)}`,
    ...config.notes(),
    `state:    ${shownPath(config.stateDir)}`,
    `url:      http://127.0.0.1:${config.port}`,
    `server:   ${serverLine}`,
    ...(old ? [`version:  ${old}`] : []),
    `janitor:  ${janitorLine}`,
    ...(hostWords(config.root) ? [`credit:   ${hostWords(config.root)}`] : []),
    `command:  ${cliCommand('<command>')}`,
    phase0Line(config),
    ...requestLines(config),
  ].join('\n'));
  // a script or the owner can tell from the exit code that the page is not there
  if (!who || mayServe(recorded)) process.exitCode = EXIT.NOT_RUNNING;
  else if (serverLine.startsWith('PORT CONFLICT')) process.exitCode = EXIT.PORT_TAKEN;
  else if (trouble) process.exitCode = EXIT.FAILED;
};

// The server's own text, or '' when it gives none (down, an older version, a failure).
const DIAGNOSTICS_TIMEOUT_MS = 10000;
const askDiagnostics = async (port) => {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/diagnostics`, { signal: AbortSignal.timeout(DIAGNOSTICS_TIMEOUT_MS) });
    const { text } = response.ok ? await response.json() : {};
    return typeof text === 'string' ? text : '';
  } catch { return ''; }
};
// The titles of the tasks, drafts and decisions, archived ones too.
const MAX_CARD_BYTES = 1024 * 1024;
const MAX_TITLE = 200;
const backlogTitles = (backlogDir) => ['tasks', 'drafts', 'decisions', 'completed', 'archive/tasks', 'archive/drafts', 'archive/decisions'].flatMap((folder) => {
  const dir = path.join(backlogDir, folder);
  let files = [];
  try { files = fs.readdirSync(dir).filter((name) => name.endsWith('.md')); } catch { return []; }
  return files.map((name) => {
    const file = path.join(dir, name);
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size > MAX_CARD_BYTES) return '';
      return String(parseFrontmatter(fs.readFileSync(file, 'utf8')).title || '').slice(0, MAX_TITLE);
    } catch { return ''; }
  });
});
// Titles, branch and agent names, for taking them out of the error messages; whatever cannot be read is left out.
const projectWords = (config) => {
  const read = (work) => { try { return work(); } catch { return []; } };
  return [
    ...read(() => execFileSync(programPath('git'), ['for-each-ref', '--format=%(refname:short)'], { windowsHide: true, cwd: config.repo, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).split('\n')),
    ...read(() => Object.values(readStateJson(path.join(config.stateDir, 'agents.json'))).flatMap((agent) => (agent ? [agent.id, agent.note, agent.step] : []))),
    ...backlogTitles(config.backlogDir),
    ...config.remoteHosts,
  ];
};
const diagnostics = async (config) => {
  const who = await askPort(config.port);
  const isOurs = Boolean(who) && who !== 'other' && isRootOf(who.root, config.root);
  const text = isOurs ? await askDiagnostics(config.port) : '';
  if (text) { console.log(text); return; }
  const portState = !who ? 'free' : isOurs ? 'this project\'s server answers, without diagnostics' : who === 'other' ? 'another program' : 'the monitor of another project';
  const { state } = serviceRecord(config, 'server');
  console.log(offlineText({ config, processState: state === 'foreign' ? 'gone' : state, portState, names: projectWords(config) }));
};

const INIT_FLAGS = ['name', 'port', 'repo', 'title', 'language'];
// `--flag value` pairs (only the options of INIT_FLAGS); a word on its own is the port when it is a number, else the name, each of them said once.
const readFlags = (argv) => {
  const flags = {};
  const words = [];
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i];
    if (!word.startsWith('-')) { words.push(word); continue; }
    if (!word.startsWith('--') || argv[i + 1] === undefined) throw new ControlError(`init: expected --flag value pairs, got ${word}`, EXIT.USAGE);
    if (!INIT_FLAGS.includes(word.slice(2))) throw new ControlError(`init: unknown option ${word}; the options are ${INIT_FLAGS.map((flag) => `--${flag}`).join(', ')}`, EXIT.USAGE);
    flags[word.slice(2)] = argv[++i];
  }
  for (const word of words) {
    const key = /^\d+$/.test(word) ? 'port' : 'name';
    if (flags[key] !== undefined) throw new ControlError(`init: the ${key} was given twice, got ${word} (a name with spaces goes in quotes)`, EXIT.USAGE);
    flags[key] = word;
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
    try { const port = Number(JSON.parse(readPlainFile(file)).port); if (Number.isInteger(port) && !ports.has(port)) ports.set(port, file); } catch { /* none or broken */ }
  }
  return ports;
};

// The same for every project this account's records know: the monitors a session was ever bound to, or was bound from.
const boundConfigPorts = () => {
  const ports = new Map();
  let records = [];
  try { records = boundSessions(); } catch { /* they cannot be read: the other checks stand */ }
  const files = records.flatMap(({ binding }) => (binding ? [binding.config, binding.folder, ...binding.earlier] : []));
  for (const file of new Set(files.filter(Boolean))) {
    try { const port = Number(JSON.parse(readPlainFile(file)).port); if (Number.isInteger(port)) ports.set(port, file); } catch { /* gone or broken */ }
  }
  return ports;
};

// For `init` without a port: the first one from FIRST_PORT that no other project holds and nothing listens on, or 0; and why each one before
// it was passed over. listed: the computer's port list (lib/port-list.js); the configs known beside it cover projects not in it yet.
const freePortFor = async (dir, listed) => {
  const taken = new Map([...boundConfigPorts(), ...siblingConfigPorts(dir)]);
  const passed = [];
  for (let port = FIRST_PORT; port < FIRST_PORT + PORTS_LOOKED_AT; port++) {
    if (listed.has(port)) { passed.push(`${port} is held by the project in ${shownPath(listed.get(port))}`); continue; }
    if (taken.has(port)) { passed.push(`${port} is named by ${shownPath(taken.get(port))}`); continue; }
    const who = await askPort(port);
    if (!who && await canOpen(port)) return { port, passed };
    passed.push(`${port} is used by ${who ? describeOccupant(who) : KEPT_PORT}`);
  }
  return { port: 0, passed };
};

// The first port after `port` that no program listens on and no sibling config names, or 0.
const suggestPort = async (port, taken) => {
  for (let candidate = port + 1; candidate <= Math.min(port + 50, MAX_PORT); candidate++) {
    if (!taken.has(candidate) && await isFree(candidate)) return candidate;
  }
  return 0;
};

// The desktop app's browser pane opens pages listed in .claude/launch.json: keep an entry for the monitor there (config openInBrowser).
const launchLine = (config, usedPort) => {
  if (!config.openInBrowser) return '';
  const launch = ensureLaunchEntry({ root: config.root, port: config.port, usedPort });
  if (launch.blocked) return `browser pane: not added, ${launch.skipped}; the command sandbox protects this file. The next \`start\` that can write it adds it (/agentdesk:start can, once it runs outside the sandbox); the page opens at its address without it.`;
  if (!launch.name) return `browser pane: no entry added (${launch.skipped}); open ${monitorUrl(config.port)} in a browser`;
  return `browser pane: ${launch.changed ? 'added' : 'has'} the ${inQuotes(launch.name, 80)} entry in ${LAUNCH_RELATIVE_PATH} (Claude desktop app: open it beside the chat)`;
};

// What tasks need, said before the first start: without the folder the existing work has nowhere to go.
const backlogLine = (facts) => (facts.backlog.present ? '' : `\ntasks: this project has no Backlog.md folder. Tasks, decision cards and existing work recorded as tasks need it: \`npm install -g backlog.md\`, then \`backlog init\` here, best before the first start${backlogHint()}`);
// A project that has history gets the marker that asks the first session to record it (lib/takeover.js); a new one gets one quiet line.
// The setup is done by now, so nothing here may fail it.
const noteExistingWork = () => {
  try {
    const config = loadConfig({ cwd: process.cwd(), env: {} });
    const facts = survey(config);
    if (!hasHistory(facts)) return `existing work: none found, the page starts empty${backlogLine(facts)}`;
    let later = 'not on the page yet; Claude records it after /agentdesk:start';
    try { setTakeover(config, 'pending'); } catch (e) { later = `not marked for recording, ${shownPath(config.stateDir)} could not be written (${e.code || inQuotes(e.message)}): after /agentdesk:start, ask Claude to record the existing work`; }
    return `existing work: ${countsOf(facts).join(', ') || `${facts.commits} commits, nothing open`} (${later})${backlogLine(facts)}`;
  } catch (e) { return `existing work: could not be looked at (${inQuotes(e.message)})`; }
};

// Said, never written: the settings are the user's.
const permissionLines = (cliFile = CLI_FILE) => [
  fitsInRule(cliFile)
    ? 'optional: Claude Code asks before Claude uses the monitor\'s tools and before it waits for your clicks again. To allow only these two, add to .claude/settings.local.json (the second rule names this version: after an update, change the version in it, or Claude Code asks about the wait again):'
    : 'optional: Claude Code asks before Claude uses the monitor\'s tools. To allow only them, add to .claude/settings.local.json:',
  `  ${JSON.stringify({ permissions: { allow: allowRules(cliFile) } })}`,
  ...(fitsInRule(cliFile) ? [] : [`no rule for the wait for your clicks: the path of this plugin has a "*" or a parenthesis, and a rule with it could allow other commands too (${cliFile}). Claude Code goes on asking about it.`]),
].join('\n');

// The notes about a config that is there already; one that cannot be read is `start`'s to refuse.
const notesIn = (file) => {
  try { return configNotes(JSON.parse(readPlainFile(file))).map((line) => `\n${line}`).join(''); } catch { return ''; }
};

// What `init` chose itself, and how to change it; '' when both were given.
const PASSED_SHOWN = 5;
const passedLine = (passed) => `passed over: ${passed.slice(0, PASSED_SHOWN).join('; ')}${passed.length > PASSED_SHOWN ? `; and ${passed.length - PASSED_SHOWN} more` : ''}`;
const chosenLines = ({ name, port }, chosen, file, passed) => {
  const lines = [
    chosen.name && `name: ${named(name, 80)} (none given: the folder's name)`,
    chosen.port && `port: ${port} (none given: the first free one from ${FIRST_PORT}); the page will be at http://127.0.0.1:${port}`,
    chosen.port && passed.length && passedLine(passed),
  ].filter(Boolean);
  if (!lines.length) return '';
  const keys = Object.keys(chosen).filter((key) => chosen[key]).map((key) => `"${key}"`).join(' or ');
  return `\n${lines.join('\n')}\nto change: edit ${keys} in ${shownPath(file)} (with the monitor stopped)`;
};

// The repository's main branch when git shows it and it is not the default `main`, else ''. origin/HEAD says it; without that,
// the branch checked out here counts when it is the only one or is called master or trunk (and there is no `main`).
const mainBranchToWrite = (repo) => {
  const git = (...args) => { try { return execFileSync(programPath('git'), args, { cwd: repo, windowsHide: true, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
  const remote = git('symbolic-ref', '-q', 'refs/remotes/origin/HEAD').replace(/^refs\/remotes\/origin\//, '');
  if (remote) return remote === 'main' || !isBranchName(remote) ? '' : remote; // never a name the config would refuse
  const current = git('symbolic-ref', '--short', '-q', 'HEAD');
  const branches = git('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean);
  if (!isBranchName(current) || current === 'main' || branches.includes('main')) return '';
  const onlyOne = branches.every((name) => name === current); // none yet before the first commit
  return onlyOne || ['master', 'trunk'].includes(current) ? current : '';
};

// The one file the setup cannot do without. When it cannot be written, nothing half-made stays.
const writeConfig = (file, raw) => {
  const folder = path.dirname(file);
  const madeFolder = !fs.existsSync(folder);
  try {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`, { flag: 'wx' });
  } catch (e) {
    if (e.code !== 'EEXIST') { try { fs.rmSync(file, { force: true }); } catch { /* it was never made */ } }
    if (madeFolder) { try { fs.rmdirSync(folder); } catch { /* never made, or not empty */ } }
    throw new ControlError(`nothing was set up: ${shownPath(file)} could not be written (${e.code}). If the command sandbox blocked it, run this command outside the sandbox, and tell the user which command and why.`);
  }
};

// The settings init would write, read as every later command reads them: what they would refuse is refused now, before anything is written.
const refuseUnreadable = (raw, file) => {
  try { normalize(raw, file, false); } catch (e) {
    if (e instanceof MonitorConfigError) throw new ControlError(`nothing was set up: ${e.message.replace(`${file}: `, '')}`, EXIT.USAGE);
    throw e;
  }
};

const NPM_INIT_TEST = 'echo "Error: no test specified" && exit 1'; // it always fails
// What `npm test` misses in this repository, or '' (also for a package.json that cannot be read: npm says that itself).
const lackingForNpmTest = (file) => {
  if (!fs.existsSync(file)) return 'there is no package.json';
  let script;
  try { script = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')).scripts?.test; } catch { return ''; }
  if (!script) return 'package.json has no "test" script';
  return String(script).trim() === NPM_INIT_TEST ? 'package.json has only the "test" script that `npm init` writes' : '';
};

const init = async (argv) => {
  const flags = readFlags(argv);
  const chosen = { name: flags.name === undefined, port: flags.port === undefined };
  if (flags.name === '' || (!chosen.port && !Number.isInteger(Number(flags.port)))) throw new ControlError(`usage: ${cliCommand('init [--name <name>] [--port <port>] [--repo <dir>] [--title "<title>"] [--language ar|en]')}`, EXIT.USAGE);
  if (flags.language !== undefined && !['ar', 'en'].includes(flags.language)) throw new ControlError('--language must be ar or en', EXIT.USAGE);
  const file = path.join(process.cwd(), CONFIG_RELATIVE_PATH);
  if (fs.existsSync(file)) throw new ControlError(`this project is set up already (${shownPath(file)}). Run /agentdesk:start in a session, or ${cliCommand('start')}. To change the port or the name, edit that file.${notesIn(file)}`);
  if (isTooWideRoot(path.resolve(process.cwd()))) throw new ControlError('a monitor project cannot be the home folder, a folder around it or the disk root: every folder and process below would belong to it. Run init inside the project folder.');
  const parentConfig = findConfigFile(process.cwd());
  if (parentConfig) throw new ControlError(`this folder already belongs to the monitor project at ${shownPath(parentConfig)}; a project inside a project would share its agents`);
  const nestedConfig = findConfigBelow(process.cwd());
  if (nestedConfig) throw new ControlError(`a folder below this one is already a monitor project (${shownPath(nestedConfig)}); a project around another project would treat its processes as its own`);
  const dir = path.resolve(process.cwd());
  const name = chosen.name ? plainName(path.basename(process.cwd())) || 'project' : flags.name.trim();
  const repo = flags.repo || '.';
  const mainBranch = mainBranchToWrite(path.resolve(process.cwd(), repo));
  let port;
  let passed;
  let raw;
  let claim;
  // again only when another setup took the chosen port between the look and the write
  for (let attempt = 1; ; attempt++) {
    const listed = listedPorts(dir);
    ({ port, passed } = chosen.port ? await freePortFor(dir, listed) : { port: Number(flags.port), passed: [] });
    if (!chosen.port && (port < MIN_PORT || port > MAX_PORT)) throw new ControlError(`--port must be a whole number between ${MIN_PORT} and ${MAX_PORT}`, EXIT.USAGE);
    if (!port) throw new ControlError(`no free port from ${FIRST_PORT} to ${FIRST_PORT + PORTS_LOOKED_AT - 1}: give one with --port <port>`);
    if (port < MIN_PORT || port > MAX_PORT) throw new ControlError(`--port must be a whole number between ${MIN_PORT} and ${MAX_PORT}`, EXIT.USAGE);
    if (!chosen.port) {
      const taken = siblingConfigPorts(dir);
      const who = await askPort(port);
      const usedBy = who ? describeOccupant(who)
        : taken.has(port) ? `the monitor config ${shownPath(taken.get(port))} (not running now)`
          : listed.has(port) ? `the project in ${shownPath(listed.get(port))} (in this computer's port list ${shownPath(portsFile())}, not running now)`
            : !(await canOpen(port)) ? KEPT_PORT : '';
      if (usedBy) {
        const free = await suggestPort(port, new Map([...taken, ...listed]));
        const keep = !who && !taken.has(port) ? ` To keep port ${port}: if that project is no longer used, remove its line from that file (or change its port) and run init again.` : '';
        throw new ControlError(`port ${port} is already used by ${usedBy}; each project needs its own port. ${free ? `Port ${free} is free: run init again with --port ${free}` : 'Pick another port.'}${keep}`);
      }
    }
    raw = { name, ...(flags.title ? { title: flags.title } : {}), port, language: flags.language || 'en', repo, stateDir: '.monitor/state', gate: { lanes: INIT_LANES } };
    // the merge and the branch guard protect ["main"] unless told: a repository without it would get neither
    if (mainBranch) Object.assign(raw, { mainBranch, protectedBranches: [mainBranch] });
    refuseUnreadable(raw, file);
    claim = claimPort(port, dir, { write: () => writeConfig(file, raw) });
    if (!claim.holder) break;
    if (attempt === CLAIM_ATTEMPTS) throw new ControlError(`other setups kept taking the chosen port (last: ${port}, now held by the project in ${shownPath(claim.holder)}). Run the same init command again.`);
  }
  const browserLine = launchLine({ root: process.cwd(), port, openInBrowser: true });
  const lacking = lackingForNpmTest(path.resolve(process.cwd(), raw.repo, 'package.json'));
  const noTest = !lacking ? '' : `\nwarning: the check before a merge runs \`${INIT_LANES.full.command}\`, but ${lacking} here, so it would fail: put this project's test command in gate.lanes.full.command in ${shownPath(file)}`;
  const noGit = gitNote(path.resolve(process.cwd(), raw.repo));
  if (noGit) console.log(noGit);
  const ignored = ignoreState({ root: process.cwd(), repo: path.resolve(process.cwd(), raw.repo), stateDir: path.resolve(process.cwd(), raw.stateDir) });
  console.log(`created ${shownPath(file)}${chosenLines(raw, chosen, file, passed)}${claim.distrust ? `\n${distrustLine(claim.distrust)}` : claim.failed ? `\nport list: not written (${claim.failed}; a command sandbox perhaps); the first start adds this project` : ''}${mainBranch ? `\nmain branch: ${named(mainBranch)} (written as mainBranch and protectedBranches, from git)` : ''}${noTest}\n${browserLine}${ignored ? `\n${ignored}` : ''}\n${noteExistingWork()}\nstate will live in ${shownPath(path.join(process.cwd(), '.monitor'))}\nnext: /agentdesk:start in a session, or ${cliCommand('start')}\n${permissionLines()}`);
};

const main = async () => {
  const [verb, ...rest] = process.argv.slice(2);
  if (verb === 'init') return init(rest);
  if (!['start', 'stop', 'restart', 'status', 'diagnostics'].includes(verb)) throw new ControlError(`usage: ${cliCommand('start|stop|restart|status|diagnostics|init')}`, EXIT.USAGE);
  const config = loadConfig();
  const refusal = ['stop', 'restart'].includes(verb) && refusalFromWorktree(config, { what: `${verb} the monitor of`, args: rest });
  if (refusal) throw new ControlError(refusal);
  if (verb === 'start') return start(config, { args: rest });
  if (verb === 'stop') { refuseDuringGate(config, { not: 'not stopped', then: 'stop' }); return stop(config); }
  if (verb === 'restart') return restart(config);
  if (verb === 'diagnostics') { sayBindingUnknown('agentdesk'); return diagnostics(config); }
  return status(config);
};

module.exports = { recordState, findConfigBelow };

if (require.main === module) main().catch((e) => {
  if (isFileError(e)) { console.error(`agentdesk: ${fileErrorText(e, { staysInside: process.argv[2] === 'status' })}`); process.exit(EXIT.FAILED); }
  if (isRefused(e)) { console.error(`agentdesk: ${e.message}`); process.exit(EXIT.FAILED); }
  if (isSystemError(e)) { console.error(`agentdesk: ${systemErrorText(e)}`); process.exit(EXIT.FAILED); }
  if (!(e instanceof ControlError) && !(e instanceof MonitorConfigError)) throw e;
  console.error(`agentdesk: ${e instanceof MonitorConfigError ? configErrorText(e) : e.message}`);
  process.exit(e instanceof ControlError ? e.exitCode : EXIT.USAGE); // else no config, or a broken one
});
