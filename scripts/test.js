// Runs the test suite: `npm test`, on every system. cmd.exe knows no `NAME=value command`, and Node 20 does not expand `*.test.js`
// itself, so both are done here. Arguments that are no option and no option's value are the files to run, and then no other file
// runs: node scripts/test.js test/cli.test.js. One that is not there stops the run. Options go to `node --test`:
// npm test -- --test-name-pattern "a name".
// One heavy run at a time on this computer: a second one, or one beside a full gate of any project, waits (scripts/test-lock.js).
// `node --test <files>` takes no lock.
// The run has its own time limit, counted from the start of the tests, not from the wait before them: AGENTDESK_TEST_TIMEOUT_S
// (default 1800, 0 = none). So no `timeout 600 npm test` is needed around it, and the wait for the lock never kills a run. A gate
// gives its lane AGENTDESK_TEST_TIMEOUT_S=0: a run under a gate has the gate's limit instead. AGENTDESK_TEST_LOCK=off skips the locks,
// says so, and keeps the limit.
// On Windows the suite leaves out the files listed in test/windows-skips.json, each printed with its reason; a named file runs.
// The machine load (TASK-498): `node --test` gets --test-concurrency=<half the cores> unless the caller passed one. A run of named files
// takes the light lock (scripts/test-lock.js: at most two of this project at once, none while the load is above 3 x the cores) instead
// of the machine lock; every run waits while the monitor's load guard holds the project (danger), and is on record for it
// (plugin/monitor/lib/test-runs.js), which may pause it: paused time does not count against the time limit.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DEFAULT_TIMEOUT_S = 1800;

const selectTests = (files, windowsSkips, platform) => {
  const isSkipped = (file) => platform === 'win32' && Object.hasOwn(windowsSkips, file);
  return { run: files.filter((file) => !isSkipped(file)), skipped: files.filter(isSkipped) };
};

// the options of node whose value may be the next argument; any other option takes its value as --name=value
const OPTIONS_WITH_VALUE = new Set(['--test-name-pattern', '--test-skip-pattern', '--test-reporter', '--test-reporter-destination',
  '--test-concurrency', '--test-timeout', '--test-shard', '--test-coverage-include', '--test-coverage-exclude', '--test-coverage-lines',
  '--test-coverage-branches', '--test-coverage-functions', '--test-global-setup', '--test-isolation', '--require', '-r', '--import',
  '--loader', '--conditions', '-C', '--env-file']);

const splitArguments = (args) => {
  const named = [];
  const options = [];
  args.forEach((arg, index) => (arg.startsWith('-') || OPTIONS_WITH_VALUE.has(args[index - 1]) ? options : named).push(arg));
  return { named, options };
};

const timeLimitSeconds = (env) => {
  const value = Number(env.AGENTDESK_TEST_TIMEOUT_S ?? DEFAULT_TIMEOUT_S);
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_TIMEOUT_S;
};

// lib/load-level.js says the same; a copy of this script without the plugin folder (its own tests) needs it here.
const coreCount = () => { const n = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length; return Number.isInteger(n) && n > 0 ? n : 1; };
const withConcurrency = (options, cores = coreCount()) => (options.some((option) => option === '--test-concurrency' || option.startsWith('--test-concurrency='))
  ? options : [`--test-concurrency=${Math.max(1, Math.floor(cores / 2))}`, ...options]);

// The state folder of the project this checkout belongs to (a worktree finds its main folder), '' when none: found from the folder
// only, never from the session's binding or CLAUDE_PROJECT_DIR, so a copy of this script never writes into another project.
const projectStateDir = () => {
  try {
    const config = require('../plugin/monitor/lib/config');
    const file = config.findConfigFile(ROOT);
    return file ? config.loadConfigFile(file).stateDir : '';
  } catch { return ''; }
};

// Why no run may start now, '' when it may. Inside a gate's lane (its token) the gate has waited already.
const loadBusy = ({ stateDir, named, env = process.env, load = () => os.loadavg()[0], cores = coreCount() }) => () => {
  if (env.AGENTDESK_MACHINE_LOCK_TOKEN) return '';
  if (stateDir) { try { if (require('../plugin/monitor/lib/load-guard').readGuard(stateDir).active) return 'the load to leave the danger level (the monitor holds new test runs of this project)'; } catch { /* no guard to ask */ } }
  if (!named) return '';
  const one = load();
  return one > 3 * cores ? `the load to fall (${one.toFixed(1)}, above ${3 * cores}, 3 x the cores)` : '';
};

const suiteFiles = () => {
  const files = fs.readdirSync(path.join(ROOT, 'test')).filter((name) => name.endsWith('.test.js')).sort();
  const windowsSkips = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'windows-skips.json'), 'utf8'));
  const { run, skipped } = selectTests(files, windowsSkips, process.platform);
  for (const file of skipped) console.log(`skipped on Windows: ${file} (${windowsSkips[file]})`);
  if (skipped.length) console.log(`${skipped.length} of ${files.length} test files skipped on Windows, ${run.length} run`);
  return run.map((file) => `test/${file}`);
};

const main = () => {
  const { named, options } = splitArguments(process.argv.slice(2));
  // `node --test` drops a file that is not there when another one is, and exits 0
  const missing = named.filter((file) => !fs.statSync(path.resolve(ROOT, file), { throwIfNoEntry: false })?.isFile());
  if (missing.length) {
    console.error(`no such test file: ${missing.join(', ')} (paths are from ${ROOT}; a value of an option not known here is written --name=value). Nothing was run.`);
    process.exitCode = 1;
    return;
  }
  const run = named.length ? named : suiteFiles();
  // with no file named, `node --test` would look for tests by itself and run the skipped ones too
  if (!run.length) { console.error('no test files to run'); process.exitCode = 1; return; }

  // loaded only when a lock is wanted: the tests of this script run a copy of it that has no plugin folder
  const locked = process.env.AGENTDESK_TEST_LOCK !== 'off';
  if (!locked) console.log('test lock: skipped (AGENTDESK_TEST_LOCK=off): this run does not wait for other heavy runs on this computer, and they do not wait for it');
  const limit = timeLimitSeconds(process.env);
  const stateDir = locked ? projectStateDir() : '';
  const busy = loadBusy({ stateDir, named: named.length > 0 });
  const light = locked && named.length && !process.env.AGENTDESK_MACHINE_LOCK_TOKEN;
  const testLock = locked ? require('./test-lock') : null;
  const lightRelease = light ? testLock.takeLightLock({ dir: stateDir ? path.join(stateDir, 'locks') : testLock.lockDir(), worktree: ROOT, busy }) : null;
  if (locked && !light) testLock.waitWhileBusy({ busy });
  const locks = locked && !light ? testLock.takeTestLocks({ worktree: ROOT, limitSeconds: limit }) : null;
  let testRun = '';
  const release = () => { locks?.release(); lightRelease?.(); if (testRun) require('../plugin/monitor/lib/test-runs').unregister(testRun); };
  // macOS: the system lock's descriptor goes to `node --test` as its fd 3, so a wrapper killed outright (SIGKILL) leaves the lock with
  // the tests. The processes of the test files do not get it (node passes on only the descriptors it is told to).
  const stdio = locks && locks.fd !== null ? ['inherit', 'inherit', 'inherit', locks.fd] : 'inherit';
  const child = spawn(process.execPath, ['--test', ...withConcurrency(options), ...run], {
    cwd: ROOT, stdio,
    // a test that runs this script is part of this run: it must not wait for the lock its own run holds
    env: { ...process.env, MONITOR_CONFIG: 'test/fixture-project/.claude/monitor.json', AGENTDESK_TEST_LOCK: 'off', ...(locks ? locks.machine.laneEnv : {}) },
  });
  // the old lock is the tests', not this script's: killed outright, it leaves them running and still holding it
  if (child.pid) locks?.handTo(child.pid);
  if (child.pid && stateDir) {
    try {
      const { startOf } = require('../plugin/monitor/lib/platform');
      testRun = require('../plugin/monitor/lib/test-runs').register(stateDir, { kind: 'npm-test', task: named.length ? 'named tests' : 'npm test', owner: process.pid, ownerStart: startOf(process.pid), root: child.pid, rootStart: startOf(child.pid), group: false });
    } catch { /* the guard only goes without it */ }
  }
  // whoever stops this script means the tests, and must not leave them running. SIGHUP goes on as SIGTERM: on SIGHUP `node --test`
  // ends without the processes it started for the test files
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  let stopped = null;
  for (const signal of signals) process.on(signal, () => { stopped = signal; child.kill(signal === 'SIGHUP' ? 'SIGTERM' : signal); });
  let timedOut = false;
  if (limit > 0) {
    let deadline = Date.now() + limit * 1000;
    const pausedMs = testRun ? require('../plugin/monitor/lib/test-runs').pausedClock(testRun) : () => 0;
    const timer = setInterval(() => {
      deadline += pausedMs(); // paused by the monitor's load guard: not the run's time
      if (Date.now() < deadline) return;
      clearInterval(timer);
      timedOut = true;
      console.error(`test run: stopped after ${limit}s (AGENTDESK_TEST_TIMEOUT_S), counted from the start of the tests`);
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 8000).unref();
    }, Math.min(1000, limit * 1000));
    timer.unref();
  }
  child.on('error', (error) => { release(); console.error(`the tests could not be started: ${error.message}`); process.exitCode = 1; });
  child.on('exit', (status, signal) => {
    release();
    if (timedOut) { process.exitCode = 1; return; }
    if (!signal) { process.exitCode = status; return; }
    for (const name of signals) process.removeAllListeners(name);
    process.kill(process.pid, stopped || signal);
  });
};

module.exports = { selectTests, timeLimitSeconds, withConcurrency, loadBusy };
if (require.main === module) main();
