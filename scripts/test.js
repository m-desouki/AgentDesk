// Runs the test suite: `npm test`, on every system. cmd.exe knows no `NAME=value command`, and Node 20 does not expand `*.test.js`
// itself, so both are done here. Arguments that end in .test.js are the files to run, and then no other file runs: node scripts/test.js test/cli.test.js.
// The others go to `node --test` as options: npm test -- --test-name-pattern "a name".
// One heavy run at a time on this computer: a second one, or one beside a full gate of any project, waits (scripts/test-lock.js).
// `node --test <files>` takes no lock.
// The run has its own time limit, counted from the start of the tests, not from the wait before them: AGENTDESK_TEST_TIMEOUT_S
// (default 1800, 0 = none). So no `timeout 600 npm test` is needed around it, and the wait for the lock never kills a run. A gate
// gives its lane AGENTDESK_TEST_TIMEOUT_S=0: a run under a gate has the gate's limit instead. AGENTDESK_TEST_LOCK=off skips the locks,
// says so, and keeps the limit.
// On Windows the suite leaves out the files listed in test/windows-skips.json, each printed with its reason; a named file runs.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DEFAULT_TIMEOUT_S = 1800;

const selectTests = (files, windowsSkips, platform) => {
  const isSkipped = (file) => platform === 'win32' && Object.hasOwn(windowsSkips, file);
  return { run: files.filter((file) => !isSkipped(file)), skipped: files.filter(isSkipped) };
};

// paths as `node --test` takes them, from the repository's root
const splitArguments = (args) => {
  const isTestFile = (arg) => !arg.startsWith('-') && /\.test\.[cm]?js$/.test(arg);
  return { named: args.filter(isTestFile), options: args.filter((arg) => !isTestFile(arg)) };
};

const timeLimitSeconds = (env) => {
  const value = Number(env.AGENTDESK_TEST_TIMEOUT_S ?? DEFAULT_TIMEOUT_S);
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_TIMEOUT_S;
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
  const run = named.length ? named : suiteFiles();
  // with no file named, `node --test` would look for tests by itself and run the skipped ones too
  if (!run.length) { console.error('no test files to run'); process.exitCode = 1; return; }

  // loaded only when a lock is wanted: the tests of this script run a copy of it that has no plugin folder
  const locked = process.env.AGENTDESK_TEST_LOCK !== 'off';
  if (!locked) console.log('test lock: skipped (AGENTDESK_TEST_LOCK=off): this run does not wait for other heavy runs on this computer, and they do not wait for it');
  const limit = timeLimitSeconds(process.env);
  const locks = locked ? require('./test-lock').takeTestLocks({ worktree: ROOT, limitSeconds: limit }) : null;
  const release = () => locks?.release();
  // macOS: the system lock's descriptor goes to `node --test` as its fd 3, so a wrapper killed outright (SIGKILL) leaves the lock with
  // the tests. The processes of the test files do not get it (node passes on only the descriptors it is told to).
  const stdio = locks && locks.fd !== null ? ['inherit', 'inherit', 'inherit', locks.fd] : 'inherit';
  const child = spawn(process.execPath, ['--test', ...options, ...run], {
    cwd: ROOT, stdio,
    // a test that runs this script is part of this run: it must not wait for the lock its own run holds
    env: { ...process.env, MONITOR_CONFIG: 'test/fixture-project/.claude/monitor.json', AGENTDESK_TEST_LOCK: 'off', ...(locks ? locks.machine.laneEnv : {}) },
  });
  // the old lock is the tests', not this script's: killed outright, it leaves them running and still holding it
  if (child.pid) locks?.handTo(child.pid);
  // whoever stops this script means the tests, and must not leave them running. SIGHUP goes on as SIGTERM: on SIGHUP `node --test`
  // ends without the processes it started for the test files
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  let stopped = null;
  for (const signal of signals) process.on(signal, () => { stopped = signal; child.kill(signal === 'SIGHUP' ? 'SIGTERM' : signal); });
  let timedOut = false;
  if (limit > 0) {
    setTimeout(() => {
      timedOut = true;
      console.error(`test run: stopped after ${limit}s (AGENTDESK_TEST_TIMEOUT_S), counted from the start of the tests`);
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 8000).unref();
    }, limit * 1000).unref();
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

module.exports = { selectTests, timeLimitSeconds };
if (require.main === module) main();
