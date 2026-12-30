// Runs the test suite: `npm test`, on every system. cmd.exe knows no `NAME=value command` and expands no
// `*.test.js`, and some files are left out on Windows, so all of that is done here. Arguments that are no option and no option's value are the files to run, and then no other file
// runs: node scripts/test.js test/cli.test.js. One that is not there stops the run. Options go to `node --test`:
// npm test -- --test-name-pattern "a name".
// One heavy run at a time on this computer: a second one, or one beside a full gate of any project, waits (scripts/test-lock.js).
// `node --test <files>` takes no lock.
// The run has its own time limit, counted from the start of the tests, not from the wait before them, and not while the machine
// sleeps: AGENTDESK_TEST_TIMEOUT_S (default 1800, 0 = none). So no `timeout 600 npm test` is needed around it, and the wait for the lock never kills a run. A gate
// gives its lane AGENTDESK_TEST_TIMEOUT_S=0: a run under a gate has the gate's limit instead. AGENTDESK_TEST_LOCK=off skips the locks,
// says so, and keeps the limit.
// With no file named it first looks for the owner's words in the lines added since main (scripts/owner-text-check.js): the gate
// runs `npm test` before a merge. A run of named files leaves it out: it is a quick run while working, and the gate still looks.
// Then, again only with no file named, `claude plugin validate plugin` where `claude` is on PATH (scripts/plugin-validate.js).
// On Windows the suite leaves out the files listed in test/windows-skips.json, each printed with its reason; a named file runs.
// The machine load (TASK-498): `node --test` gets --test-concurrency=<half the cores> unless the caller passed one. The gate's own full
// run (no file named) keeps node's own parallelism instead when no other test run or gate is seen as it starts, and the load guard
// holds nothing (TASK-552); the gate log says which, and why. A run of named files
// takes the light lock (scripts/test-lock.js: at most two of this project at once, none while the load is above 3 x the cores) instead
// of the machine lock; every run waits while the monitor's load guard holds the project (danger), and is on record for it
// (plugin/monitor/lib/test-runs.js), which may pause it: paused time does not count against the time limit.
// A shard (TASK-651): AGENTDESK_TEST_SHARD=<i>/<n> runs part i of the suite cut in n, and prints the files of that part on one line
// (`test shard i/n: k of N files: test/a.test.js ...`). The remote gate runs the n parts side by side, one container each, and its
// record lists every part's files and counts. The cut puts the longest files first (test/durations.json, seconds per file, from a
// gate log: node scripts/test-durations.js <log>) each into the part that has the least time so far; a file not in that list weighs the
// median. The same commit always gives the same parts. `node --test` runs the files of one part in name order, whatever order it is
// given them, so a part with one file at a time is the cut that balances best. A named file and a shard do not go together.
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
const choseConcurrency = (options) => options.some((option) => option === '--test-concurrency' || option.startsWith('--test-concurrency='));
const withConcurrency = (options, cores = coreCount(), full = false) => (full || choseConcurrency(options)
  ? options : [`--test-concurrency=${Math.max(1, Math.floor(cores / 2))}`, ...options]);

// The names that point AgentDesk at a project or a state folder: a copy of PROJECT_POINTERS in plugin/monitor/lib/env-names.js (a copy of this
// script without the plugin folder, in its own tests, needs it here; test/test-script.test.js keeps the two the same). The tests get none
// of them from the shell or the gate: an AGENTDESK_CONFIG left in beat the fixture's MONITOR_CONFIG, and a test's `control.js stop`
// stopped the owner's real monitor (TASK-599).
const PROJECT_POINTERS = ['AGENTDESK_CONFIG', 'MONITOR_CONFIG', 'MONITOR_STATE_DIR', 'MONITOR_REPLAY', 'AGENTDESK_TRANSCRIPTS_DIR', 'MONITOR_TRANSCRIPTS_DIR', 'CLAUDE_PROJECT_DIR'];
// AGENTDESK_TEST_SHARD is this run's: a test that runs this script again must run what it names, not a part of it.
const testsEnv = (env = process.env) => ({ ...Object.fromEntries(Object.entries(env).filter(([name]) => !PROJECT_POINTERS.includes(name) && name !== 'AGENTDESK_TEST_SHARD')), MONITOR_CONFIG: 'test/fixture-project/.claude/monitor.json' });

// The state folder of the project this checkout belongs to (a worktree finds its main folder), '' when none: found from the folder
// only, never from the session's binding or CLAUDE_PROJECT_DIR, so a copy of this script never writes into another project.
const projectStateDir = () => {
  try {
    const config = require('../plugin/monitor/lib/config');
    const file = config.findConfigFile(ROOT);
    return file ? config.loadConfigFile(file).stateDir : '';
  } catch { return ''; }
};

// Inside a gate's lane (AGENTDESK_GATE_RUN, or the machine lock's token) the run is part of that gate: the gate has waited already, and
// the load guard judges the gate's tree, never this run on its own (a MAIN gate is never touched, nor anything under it).
const inGate = (env = process.env) => Boolean(env.AGENTDESK_GATE_RUN || env.AGENTDESK_MACHINE_LOCK_TOKEN);

// The gates of this project whose tests run now (their test-group records, with a live owner of the recorded start time), [] when none or not known. A gate that
// only waits for the load is not one: a run of named files never queues behind a wait that may last half an hour.
const projectGates = (stateDir) => {
  if (!stateDir) return [];
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  const { startOf } = require('../plugin/monitor/lib/platform');
  try { return require('../plugin/monitor/lib/test-runs').list(stateDir).filter((run) => run.kind === 'gate' && Number.isInteger(run.owner) && run.owner > 1 && alive(run.owner) && Boolean(run.ownerStart) && startOf(run.owner) === run.ownerStart).map((run) => String(run.task)); } catch { return []; }
};

const guardHolds = (stateDir) => {
  if (!stateDir) return false;
  try { return Boolean(require('../plugin/monitor/lib/load-guard').readGuard(stateDir).active); } catch { return false; /* no guard to ask */ }
};

// The first `node --test` in a `ps -o pid=,command=` listing of this computer: the runner of a test run. An agent's `node --test <files>`
// takes no lock and is on no record, so only the list shows it. The processes of the test files have no `--test`.
const TEST_RUNNER = /^\s*(\d+)\s+(?:\S*\/)?node\s(?:.*\s)?--test(?:\s|$)/;
const testRunnerIn = (listing) => listing.split('\n').map((line) => TEST_RUNNER.exec(line)?.[1]).find(Boolean) || '';
const processList = () => require('child_process').execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', timeout: 5000, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });

// What else is at work on tests as a gate's full run starts, '' when nothing is. Not known (no `ps`: Windows, a sandbox) counts as something.
const otherTestWork = ({ stateDir, env = process.env, gates = () => projectGates(stateDir), list = processList }) => {
  if (guardHolds(stateDir)) return 'the load is at the danger level';
  const others = gates().filter((task) => task !== env.AGENTDESK_GATE_RUN);
  if (others.length) return `another gate runs (${others.join(', ')})`;
  try {
    const pid = testRunnerIn(list());
    return pid ? `another test run (pid ${pid})` : '';
  } catch { return 'the process list cannot be read'; }
};

// Why no run may start now, '' when it may. A run of named files also yields to this project's running gates and to a load above 3n.
const loadBusy = ({ stateDir, named, env = process.env, load = () => os.loadavg()[0], cores = coreCount(), gates = () => projectGates(stateDir) }) => () => {
  if (inGate(env)) return '';
  if (guardHolds(stateDir)) return 'the load to leave the danger level (the monitor holds new test runs of this project)';
  if (!named) return '';
  const running = gates();
  if (running.length) return `this project's gate to finish (${running.join(', ')})`;
  const one = load();
  return one > 3 * cores ? `the load to fall (${one.toFixed(1)}, above ${3 * cores}, 3 x the cores)` : '';
};

// The pids of a tree this script started: the root first, then everything below it (only the root when `ps` cannot say).
const treeOf = (root) => {
  let lines = [];
  try { lines = require('child_process').execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8', timeout: 5000 }).split('\n'); } catch { /* only the root then */ }
  const procs = lines.map((line) => line.trim().split(/\s+/).map(Number)).filter(([pid, ppid]) => pid > 1 && ppid >= 0);
  const tree = [root];
  for (let grew = true; grew;) { grew = false; for (const [pid, ppid] of procs) if (tree.includes(ppid) && !tree.includes(pid)) { tree.push(pid); grew = true; } }
  return tree;
};
const signalAll = (pids, signal) => { for (const pid of pids) { try { process.kill(pid, signal); } catch { /* gone */ } } };
// SIGCONT to a tree this script started (the root and everything below it), for a pause no live monitor stands behind any more.
const resumeTree = (root) => signalAll(treeOf(root), 'SIGCONT');

// The run's own time in ms, for its limit: each look adds the time since the one before, a gap longer than maxStepMs (a machine that
// slept, a clock set forward) as maxStepMs only, and a clock set back as nothing. The day's clock alone let a closed lid use the limit up.
const runClock = ({ now = Date.now, maxStepMs = 5000 } = {}) => {
  let used = 0;
  let last = now();
  return () => {
    const at = now();
    used += Math.min(Math.max(0, at - last), maxStepMs);
    last = at;
    return used;
  };
};

// Does this run record itself for the monitor's load guard? Not inside a gate (the gate's record covers it) and not when `merge` runs
// it on a temporary checkout (AGENTDESK_MERGE_RUN, lib/merge-checks.js): the guard never touches a merge.
const recordsItself = (env = process.env) => !inGate(env) && !env.AGENTDESK_MERGE_RUN;

const MAX_SHARDS = 64;
// '<i>/<n>' -> { index, total }, null when it is not one (i from 1 to n, n at most MAX_SHARDS)
const parseShard = (value) => {
  const found = /^(\d{1,3})\/(\d{1,3})$/.exec(String(value ?? ''));
  if (!found) return null;
  const [index, total] = [Number(found[1]), Number(found[2])];
  return index >= 1 && index <= total && total <= MAX_SHARDS ? { index, total } : null;
};

// test/durations.json: { "<file>.test.js": seconds }; {} when it is not there or not readable (a copy of this script in its own tests)
const readDurations = (dir = path.join(ROOT, 'test')) => {
  try {
    const table = JSON.parse(fs.readFileSync(path.join(dir, 'durations.json'), 'utf8'));
    return table && typeof table === 'object' && !Array.isArray(table) ? table : {};
  } catch { return {}; }
};

// The files of part `index` of `total`: the longest first, each into the part with the least time so far (the lowest number on a tie).
// A file with no time in `durations` weighs the median of the known ones (1 when none is known). Every file is in exactly one part.
const shardFiles = (files, durations, { index, total }) => {
  const known = (file) => (Number.isFinite(durations[file]) && durations[file] > 0 ? durations[file] : null);
  const times = files.map(known).filter((seconds) => seconds !== null).sort((a, b) => a - b);
  const median = times.length ? times[Math.floor(times.length / 2)] : 1;
  const weight = (file) => known(file) ?? median;
  const parts = Array.from({ length: total }, () => ({ load: 0, files: [] }));
  for (const file of [...files].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0))) {
    const part = parts.reduce((least, candidate) => (candidate.load < least.load ? candidate : least));
    part.load += weight(file);
    part.files.push(file);
  }
  return parts[index - 1].files.sort();
};

const suiteFiles = (shard = null) => {
  const files = fs.readdirSync(path.join(ROOT, 'test')).filter((name) => name.endsWith('.test.js')).sort();
  const windowsSkips = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'windows-skips.json'), 'utf8'));
  const { run, skipped } = selectTests(files, windowsSkips, process.platform);
  for (const file of skipped) console.log(`skipped on Windows: ${file} (${windowsSkips[file]})`);
  if (skipped.length) console.log(`${skipped.length} of ${files.length} test files skipped on Windows, ${run.length} run`);
  if (!shard) return run.map((file) => `test/${file}`);
  const part = shardFiles(run, readDurations(), shard).map((file) => `test/${file}`);
  console.log(`test shard ${shard.index}/${shard.total}: ${part.length} of ${run.length} files: ${part.join(' ')}`);
  return part;
};

const main = () => {
  const { named, options } = splitArguments(process.argv.slice(2));
  const shardValue = process.env.AGENTDESK_TEST_SHARD;
  const shard = shardValue ? parseShard(shardValue) : null;
  if (shardValue && !shard) { console.error(`AGENTDESK_TEST_SHARD is ${JSON.stringify(shardValue)}, not <i>/<n> with i from 1 to n and n at most ${MAX_SHARDS}. Nothing was run.`); process.exitCode = 1; return; }
  if (shard && named.length) { console.error('AGENTDESK_TEST_SHARD cuts the whole suite: name no file with it. Nothing was run.'); process.exitCode = 1; return; }
  // `node --test` drops a file that is not there when another one is, and exits 0
  const missing = named.filter((file) => !fs.statSync(path.resolve(ROOT, file), { throwIfNoEntry: false })?.isFile());
  if (missing.length) {
    console.error(`no such test file: ${missing.join(', ')} (paths are from ${ROOT}; a value of an option not known here is written --name=value). Nothing was run.`);
    process.exitCode = 1;
    return;
  }
  // not there in the copy the tests of this script run
  if (!named.length && fs.existsSync(path.join(__dirname, 'owner-text-check.js'))) {
    const found = require('./owner-text-check').main([ROOT]);
    if (found) { process.exitCode = found; return; }
  }
  if (!named.length && fs.existsSync(path.join(__dirname, 'plugin-validate.js'))) {
    const failed = require('./plugin-validate').main(ROOT);
    if (failed) { process.exitCode = failed; return; }
  }
  const run = named.length ? named : suiteFiles(shard);
  // with no file named, `node --test` would look for tests by itself and run the skipped ones too
  if (!run.length) { console.error('no test files to run'); process.exitCode = 1; return; }

  // loaded only when a lock is wanted: the tests of this script run a copy of it that has no plugin folder
  const locked = process.env.AGENTDESK_TEST_LOCK !== 'off';
  if (!locked) console.log('test lock: skipped (AGENTDESK_TEST_LOCK=off): this run does not wait for other heavy runs on this computer, and they do not wait for it');
  const limit = timeLimitSeconds(process.env);
  const stateDir = locked ? projectStateDir() : '';
  const busy = loadBusy({ stateDir, named: named.length > 0 });
  const light = locked && named.length && !inGate();
  const testLock = locked ? require('./test-lock') : null;
  const lightRelease = light ? testLock.takeLightLock({ dir: stateDir ? path.join(stateDir, 'locks') : testLock.lockDir(), worktree: ROOT, busy }) : null;
  if (locked && !light) testLock.waitWhileBusy({ busy });
  const locks = locked && !light ? testLock.takeTestLocks({ worktree: ROOT, limitSeconds: limit }) : null;
  // decided once, as the tests start: a run of named files that begins later waits for this gate, and the load guard still acts above 3n
  let full = false;
  if (!named.length && inGate() && !choseConcurrency(options)) {
    const other = otherTestWork({ stateDir });
    full = !other;
    console.log(`test concurrency: ${full ? 'full (no other test run or gate seen)' : `half the cores: ${other}`}`);
  }
  let testRun = '';
  const release = () => { locks?.release(); lightRelease?.(); if (testRun) require('../plugin/monitor/lib/test-runs').unregister(testRun); };
  // macOS: the system lock's descriptor goes to `node --test` as its fd 3, so a wrapper killed outright (SIGKILL) leaves the lock with
  // the tests. The processes of the test files do not get it (node passes on only the descriptors it is told to).
  const stdio = locks && locks.fd !== null ? ['inherit', 'inherit', 'inherit', locks.fd] : 'inherit';
  const child = spawn(process.execPath, ['--test', ...withConcurrency(options, coreCount(), full), ...run], {
    cwd: ROOT, stdio,
    // a test that runs this script is part of this run: it must not wait for the lock its own run holds
    env: { ...testsEnv(), AGENTDESK_TEST_LOCK: 'off', ...(locks ? locks.machine.laneEnv : {}) },
  });
  // the old lock is the tests', not this script's: killed outright, it leaves them running and still holding it
  if (child.pid) locks?.handTo(child.pid);
  if (child.pid && stateDir && recordsItself()) {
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
  // Paused by the monitor's load guard: not the run's time. A pause no live monitor stands behind (killed outright) is undone here.
  let pausedTotal = 0;
  if (testRun) {
    const runs = require('../plugin/monitor/lib/test-runs');
    const guard = require('../plugin/monitor/lib/load-guard');
    const pausedTick = runs.pausedClock(testRun, Date.now, () => guard.readGuard(stateDir).active);
    setInterval(() => {
      if (guard.healIfStale({ file: testRun, stateDir, resume: () => resumeTree(child.pid) })) console.error('test run: the monitor that paused these tests is gone; they go on');
      pausedTotal += pausedTick();
    }, 500).unref();
  }
  if (limit > 0) {
    const used = runClock();
    const timer = setInterval(() => {
      if (used() - pausedTotal < limit * 1000) return;
      clearInterval(timer);
      timedOut = true;
      console.error(`test run: stopped after ${limit}s (AGENTDESK_TEST_TIMEOUT_S), counted from the start of the tests`);
      // the runner alone does not take its test files (and the servers they started) with it when it is killed outright: the whole tree,
      // as it is now, gets SIGKILL 8 s later, the deepest first. This timer keeps the script alive for it.
      const tree = treeOf(child.pid);
      child.kill('SIGTERM');
      setTimeout(() => signalAll([...tree].reverse(), 'SIGKILL'), 8000);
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

module.exports = { PROJECT_POINTERS, runClock, recordsItself, testsEnv, selectTests, parseShard, shardFiles, readDurations, timeLimitSeconds, withConcurrency, loadBusy, inGate, projectGates, otherTestWork, testRunnerIn };
if (require.main === module) main();
