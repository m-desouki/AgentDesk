// Runs the test suite: `npm test`, on every system. cmd.exe knows no `NAME=value command`, and Node 20 does not expand `*.test.js`
// itself, so both are done here. Arguments go to `node --test` as options: npm test -- --test-name-pattern "a name".
// One run at a time on this computer: a second one waits (scripts/test-lock.js). `node --test <files>` takes no lock.
// On Windows the files listed in test/windows-skips.json are left out, each printed with its reason. Elsewhere every file runs.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');

const selectTests = (files, windowsSkips, platform) => {
  const isSkipped = (file) => platform === 'win32' && Object.hasOwn(windowsSkips, file);
  return { run: files.filter((file) => !isSkipped(file)), skipped: files.filter(isSkipped) };
};

const main = () => {
  const files = fs.readdirSync(path.join(ROOT, 'test')).filter((name) => name.endsWith('.test.js')).sort();
  const windowsSkips = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'windows-skips.json'), 'utf8'));
  const { run, skipped } = selectTests(files, windowsSkips, process.platform);
  for (const file of skipped) console.log(`skipped on Windows: ${file} (${windowsSkips[file]})`);
  if (skipped.length) console.log(`${skipped.length} of ${files.length} test files skipped on Windows, ${run.length} run`);
  // with no file named, `node --test` would look for tests by itself and run the skipped ones too
  if (!run.length) { console.error('no test files to run'); process.exitCode = 1; return; }

  // loaded only when a lock is wanted: the tests of this script run a copy of it that has no plugin folder
  const release = process.env.AGENTDESK_TEST_LOCK === 'off' ? null : require('./test-lock').takeSuiteLock({ worktree: ROOT });
  const child = spawn(process.execPath, ['--test', ...process.argv.slice(2), ...run.map((file) => `test/${file}`)], {
    cwd: ROOT, stdio: 'inherit',
    // a test that runs this script is part of this run: it must not wait for the lock its own run holds
    env: { ...process.env, MONITOR_CONFIG: 'test/fixture-project/.claude/monitor.json', AGENTDESK_TEST_LOCK: 'off' },
  });
  // the lock is the tests', not this script's: killed outright (SIGKILL), it leaves them running and still holding it
  if (child.pid) release?.handTo(child.pid);
  // whoever stops this script means the tests, and must not leave them running. SIGHUP goes on as SIGTERM: on SIGHUP `node --test`
  // ends without the processes it started for the test files
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  let stopped = null;
  for (const signal of signals) process.on(signal, () => { stopped = signal; child.kill(signal === 'SIGHUP' ? 'SIGTERM' : signal); });
  child.on('error', (error) => { release?.(); console.error(`the tests could not be started: ${error.message}`); process.exitCode = 1; });
  child.on('exit', (status, signal) => {
    release?.();
    if (!signal) { process.exitCode = status; return; }
    for (const name of signals) process.removeAllListeners(name);
    process.kill(process.pid, stopped || signal);
  });
};

module.exports = { selectTests };
if (require.main === module) main();
