// scripts/test.js, which `npm test` runs: every test file on macOS and Linux, and on Windows all but those in windows-skips.json.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpDir } = require('./helpers');
const { selectTests } = require('../scripts/test');

const SKIPS = JSON.parse(fs.readFileSync(path.join(__dirname, 'windows-skips.json'), 'utf8'));
const FILES = fs.readdirSync(__dirname).filter((name) => name.endsWith('.test.js'));

test('every file in windows-skips.json exists and has a short reason', () => {
  assert.deepEqual(Object.keys(SKIPS).filter((file) => !FILES.includes(file)), [], 'remove the entries whose file is gone');
  assert.deepEqual(Object.entries(SKIPS).filter(([, reason]) => typeof reason !== 'string' || !reason.trim() || reason.length > 100), []);
});

test('macOS and Linux run every test file; Windows leaves out the listed ones only, so a new file runs', () => {
  for (const platform of ['darwin', 'linux']) assert.deepEqual(selectTests(FILES, SKIPS, platform), { run: FILES, skipped: [] });
  const files = [...FILES, 'brand-new.test.js'];
  const { run, skipped } = selectTests(files, SKIPS, 'win32');
  assert.deepEqual(skipped.toSorted(), Object.keys(SKIPS).toSorted());
  assert.deepEqual(run, files.filter((file) => !skipped.includes(file)));
  assert.ok(run.includes('brand-new.test.js'));
});

// A folder with the script and two test files of its own; the platform is set before the script starts.
const runScriptAs = (t, platform, args = []) => {
  const root = tmpDir('test-script-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['scripts', 'test']) fs.mkdirSync(path.join(root, dir));
  fs.copyFileSync(path.join(__dirname, '..', 'scripts', 'test.js'), path.join(root, 'scripts', 'test.js'));
  const write = (name, text) => fs.writeFileSync(path.join(root, name), text);
  write('platform.js', `Object.defineProperty(process, 'platform', { value: '${platform}' });`);
  write('test/windows-skips.json', JSON.stringify({ 'fails.test.js': 'needs ps' }));
  write('test/fails.test.js', "require('node:test')('this one fails', () => { throw new Error('no'); });");
  write('test/passes.test.js', "const test = require('node:test'); test('config is ' + process.env.MONITOR_CONFIG, () => {}); test('second', () => {});");
  const env = { ...process.env, MONITOR_CONFIG: 'of-the-shell' };
  delete env.NODE_TEST_CONTEXT; // set by the run this test is part of; with it the inner run would report to that one
  const out = spawnSync(process.execPath, ['--require', path.join(root, 'platform.js'), path.join(root, 'scripts', 'test.js'), '--test-reporter=tap', ...args], { cwd: root, env, encoding: 'utf8', timeout: 60000 });
  return { status: out.status, stdout: out.stdout, stderr: out.stderr };
};

test('on Windows a listed file is named with its reason and not run', (t) => {
  const { status, stdout, stderr } = runScriptAs(t, 'win32');
  assert.equal(status, 0, stdout + stderr);
  assert.match(stdout, /^skipped on Windows: fails\.test\.js \(needs ps\)\r?\n1 of 2 test files skipped on Windows, 1 run\r?\n/);
  assert.match(stdout, /^# tests 2\r?$/m);
  assert.match(stdout, /ok \d+ - config is test\/fixture-project\/\.claude\/monitor\.json/);
});

test('elsewhere the list changes nothing: every file runs, and a failure is the exit code', (t) => {
  const { status, stdout } = runScriptAs(t, 'linux');
  assert.equal(status, 1);
  assert.doesNotMatch(stdout, /skipped on Windows/);
  assert.match(stdout, /^# tests 3\r?$/m);
  assert.match(stdout, /^# fail 1\r?$/m);
});

test('arguments reach node --test', (t) => {
  const { status, stdout, stderr } = runScriptAs(t, 'linux', ['--test-name-pattern', 'second']);
  assert.equal(status, 0, stdout + stderr);
  assert.match(stdout, /ok \d+ - second/);
  assert.doesNotMatch(stdout, /this one fails|config is/);
});
