// Runs the test suite: `npm test`, on every system. cmd.exe knows no `NAME=value command`, and Node 20 does not expand `*.test.js`
// itself, so both are done here. Arguments go to `node --test` as options: npm test -- --test-name-pattern "a name".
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

  const child = spawn(process.execPath, ['--test', ...process.argv.slice(2), ...run.map((file) => `test/${file}`)], {
    cwd: ROOT, stdio: 'inherit', env: { ...process.env, MONITOR_CONFIG: 'test/fixture-project/.claude/monitor.json' },
  });
  // whoever stops this script means the tests, and must not leave them running
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of signals) process.on(signal, () => child.kill(signal));
  child.on('error', (error) => { console.error(`the tests could not be started: ${error.message}`); process.exitCode = 1; });
  child.on('exit', (status, signal) => {
    if (!signal) { process.exitCode = status; return; }
    for (const name of signals) process.removeAllListeners(name);
    process.kill(process.pid, signal);
  });
};

module.exports = { selectTests };
if (require.main === module) main();
