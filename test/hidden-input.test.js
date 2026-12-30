// The hidden question of credit-key.js (lib/hidden-input.js) when what it reads from goes away. A made-up value, no store.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const MODULE = JSON.stringify(path.join(__dirname, '..', 'plugin', 'monitor', 'lib', 'hidden-input'));
const TYPED = 'made-up-value-0123456789';
const ASK = `const keyboard = require(${MODULE}); keyboard.open();
keyboard.askHidden({ question: 'Value: ', problemOf: () => '' }).then(async (value) => {
  process.stdout.write(value === null ? 'Cancelled.' : 'Read.');
  await keyboard.swallow(500); // as credit-key.js does: the end of the input is read in this time
  process.exit(value === null ? 1 : 0);
});`;
const hasTerminal = process.platform !== 'win32' && spawnSync('python3', ['-c', 'import pty, os; os.close(pty.openpty()[0])']).status === 0;

const run = async (t, command, args, input) => {
  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => child.kill('SIGTERM'));
  let out = ''; let errors = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { out += chunk; if (input !== undefined && out.includes('Value: ')) child.stdin.end(input); });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { errors += chunk; });
  const status = await new Promise((resolve) => { child.on('close', resolve); });
  assert.equal((out + errors).includes(TYPED.slice(0, 12)), false, 'what was typed is shown');
  return { status, out, errors };
};
const inTerminal = (t, steps, script) => run(t, 'python3', [path.join(__dirname, 'support', 'terminal.py'), JSON.stringify(steps), process.execPath, '-e', script]);

test('input that ends at the question cancels it, with a non-zero exit, and raw mode is turned off', { timeout: 30000 }, async (t) => {
  // no pty: raw mode is a stand-in that says what was asked of it
  const script = `process.stdin.setRawMode = (on) => process.stderr.write('raw ' + on + ';');\n${ASK}`;
  const { status, out, errors } = await run(t, process.execPath, ['-e', script], TYPED);
  assert.deepEqual([status, /Cancelled\./.test(out), errors.endsWith('raw false;')], [1, true, true]);
});

test('a terminal that closes at the question ends the process', { skip: !hasTerminal && 'no pseudo-terminal here', timeout: 30000 }, async (t) => {
  for (const steps of [[['Value: ', 'close']], [['Value: ', TYPED], ['', 'close']]]) {
    const { status } = await inTerminal(t, steps, ASK);
    assert.equal(status, 1, status === 99 ? 'it did not end' : 'exit status');
  }
});

test('Ctrl-C or a signal after the answer ends a save that hangs', { skip: !hasTerminal && 'no pseudo-terminal here', timeout: 30000 }, async (t) => {
  const hangs = `const keyboard = require(${MODULE}); keyboard.open();
keyboard.askHidden({ question: 'Value: ', problemOf: () => '' }).then(() => { process.stdout.write('Saving.'); setInterval(() => {}, 1000); });`;
  for (const stop of ['\u0003', 'signal:15']) {
    const { status } = await inTerminal(t, [['Value: ', `${TYPED}\r`], ['Saving.', stop]], hangs);
    assert.equal(status, 130, status === 99 ? 'it did not end' : 'exit status');
  }
});

test('SIGHUP cancels the question and leaves the terminal with its echo', { skip: !hasTerminal && 'no pseudo-terminal here', timeout: 30000 }, async (t) => {
  // stty runs after the module's own handler of the exit
  const script = `${ASK}\nprocess.on('exit', () => require('child_process').spawnSync('stty', ['-a'], { stdio: 'inherit' }));`;
  const { status, out } = await inTerminal(t, [['Value: ', 'signal:1']], script);
  assert.equal(status, 1);
  assert.match(out, /Cancelled\./);
  assert.match(out, /(^|\s)icanon(\s|$)/);
  assert.match(out, /(^|\s)echo(\s|$)/);
});
