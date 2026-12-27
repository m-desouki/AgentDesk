// scripts/plugin-validate.js against a fake `claude` on PATH, and the place where scripts/test.js runs it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpDir } = require('./helpers');

const SCRIPTS = path.join(__dirname, '..', 'scripts');

// A project of its own with the two scripts, one test file, and a `bin` that is the whole PATH. `claude` is the body of the fake
// command, in sh with builtins only; without it there is no `claude` at all.
const project = (t, claude) => {
  const root = tmpDir('plugin-validate-test-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['scripts', 'test', 'bin', 'plugin']) fs.mkdirSync(path.join(root, dir));
  for (const name of ['test.js', 'plugin-validate.js']) fs.copyFileSync(path.join(SCRIPTS, name), path.join(root, 'scripts', name));
  fs.writeFileSync(path.join(root, 'test', 'windows-skips.json'), '{}');
  fs.writeFileSync(path.join(root, 'test', 'one.test.js'), "require('node:test')('one', () => require('fs').writeFileSync(require('path').join(__dirname, '..', 'ran'), ''));");
  if (claude) fs.writeFileSync(path.join(root, 'bin', 'claude'), `#!/bin/sh\n${claude}\n`, { mode: 0o755 });
  return root;
};

const npmTest = (root, args = []) => {
  const env = { ...process.env, PATH: path.join(root, 'bin'), AGENTDESK_TEST_LOCK: 'off', ANTHROPIC_API_KEY: 'fake-key', CLAUDE_CODE_OAUTH_TOKEN: 'fake-token' };
  delete env.NODE_TEST_CONTEXT;
  const out = spawnSync(process.execPath, [path.join(root, 'scripts', 'test.js'), ...args], { cwd: root, env, encoding: 'utf8', timeout: 60000 });
  return { status: out.status, text: out.stdout + out.stderr, testsRan: fs.existsSync(path.join(root, 'ran')) };
};

const SEEN = 'echo "$@|$HOME|$CLAUDE_CONFIG_DIR|${ANTHROPIC_API_KEY-none}|${CLAUDE_CODE_OAUTH_TOKEN-none}" > "${0%/bin/claude}/seen"';

test('a valid plugin: validate runs with a scratch home and no key, then the tests', (t) => {
  const root = project(t, `${SEEN}\necho "quiet on a pass"`);
  const { status, text, testsRan } = npmTest(root);
  assert.equal(status, 0, text);
  assert.ok(testsRan);
  assert.match(text, /^claude plugin validate plugin: passed$/m);
  assert.doesNotMatch(text, /quiet on a pass/);
  const [args, home, config, key, token] = fs.readFileSync(path.join(root, 'seen'), 'utf8').trim().split('|');
  assert.equal(args, 'plugin validate plugin');
  assert.notEqual(home, process.env.HOME);
  assert.equal(config, path.join(home, 'config'));
  assert.deepEqual([key, token], ['none', 'none']);
  assert.ok(!fs.existsSync(home), 'the scratch folder is removed');
});

test('a validate failure fails the run with its output, and no test runs', (t) => {
  const { status, text, testsRan } = npmTest(project(t, 'echo "bad manifest"\necho "on stderr" >&2\nexit 3'));
  assert.equal(status, 3, text);
  assert.match(text, /bad manifest/);
  assert.match(text, /on stderr/);
  assert.match(text, /claude plugin validate plugin: failed \(exit 3\)/);
  assert.ok(!testsRan);
});

test('no claude on PATH: one line says so and the tests run', (t) => {
  const { status, text, testsRan } = npmTest(project(t));
  assert.equal(status, 0, text);
  assert.match(text, /^claude plugin validate plugin: skipped, claude is not on PATH$/m);
  assert.ok(testsRan);
});

test('a claude that outlives the time limit is killed and fails, also one that ignores or traps TERM', (t) => {
  for (const trap of ["trap '' TERM", "trap 'exit 0' TERM"]) {
    const root = project(t, `${trap}\nwhile :; do :; done`);
    const script = `process.exit(require('./scripts/plugin-validate').main(process.cwd(), process.env, 1000))`;
    const out = spawnSync(process.execPath, ['-e', script], { cwd: root, env: { ...process.env, PATH: path.join(root, 'bin') }, encoding: 'utf8', timeout: 20000, killSignal: 'SIGKILL' });
    assert.equal(out.status, 1, trap + out.stdout + out.stderr);
    assert.match(out.stderr, /failed \(no answer after 1s, stopped\)/);
    assert.doesNotMatch(out.stdout, /passed/);
  }
});

test('a claude on PATH that cannot be started fails: it is not a missing one', (t) => {
  const root = project(t, 'exit 0');
  fs.writeFileSync(path.join(root, 'bin', 'claude'), '#!/no/such/shell\n');
  const { status, text, testsRan } = npmTest(root);
  assert.equal(status, 1, text);
  assert.match(text, /claude plugin validate plugin: failed \(.*ENOENT/);
  assert.doesNotMatch(text, /not on PATH/);
  assert.ok(!testsRan);
});

test('a run of named files leaves validate out', (t) => {
  const { status, text } = npmTest(project(t, 'exit 3'), ['test/one.test.js']);
  assert.equal(status, 0, text);
  assert.doesNotMatch(text, /plugin validate/);
});
