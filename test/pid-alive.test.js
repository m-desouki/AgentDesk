const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { tmpDir, waitFor } = require('./helpers');
const { pidAlive, hasEnded, stateInStat } = require('../plugin/monitor/lib/pid-alive');

const onLinux = { skip: process.platform !== 'linux' && 'no /proc/<pid>/stat here' };
const stat = (name, state) => `4242 (${name}) ${state} 1 4242 4242 0 -1 4194304 123 0 0 0\n`;
const ODD_NAMES = ['node', '', 'my server', 'a) R 1', ') Z (', '((deep)) name', 'ends with )', 'two\nlines', 'S) Z', 'ünï (çødé)'];

test('the state in /proc/<pid>/stat is read after the last bracket, whatever the process calls itself', () => {
  for (const name of ODD_NAMES) for (const state of ['R', 'S', 'D', 'T', 'Z', 'X', 'I']) assert.equal(stateInStat(stat(name, state)), state, `${JSON.stringify(name)} ${state}`);
  for (const text of ['', 'garbage', '4242 (cut off', '4242 (node)', '4242 (node) ', '4242 (node) Sleeping 1']) assert.equal(stateInStat(text), '', JSON.stringify(text));
});

const proc = (state, { self = String(process.pid), platform = 'linux' } = {}) => ({ platform, read: () => stat('a) Z', state), readlink: () => self });

test('only a zombie or a dead process has ended, and only Linux is asked', () => {
  for (const state of ['Z', 'X']) assert.equal(hasEnded(4242, proc(state)), true, state);
  for (const state of ['R', 'S', 'D', 'T', 't', 'I']) assert.equal(hasEnded(4242, proc(state)), false, state);
  assert.equal(hasEnded(4242, proc('Z', { platform: 'darwin' })), false);
});

test('a /proc that cannot be read, or that numbers another namespace, changes nothing', () => {
  const refuse = () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); };
  assert.equal(hasEnded(4242, { platform: 'linux', read: refuse }), false);
  assert.equal(hasEnded(4242, { ...proc('Z'), readlink: refuse }), false);
  assert.equal(hasEnded(4242, proc('Z', { self: String(process.pid + 1) })), false);
});

test('a running process is alive, a pid nobody has is not', () => {
  assert.equal(pidAlive(process.pid), true);
  assert.equal(pidAlive(2 ** 22 + 99), false);
});

// The shell starts a child, then becomes a program that never collects it: a zombie for as long as that program runs, with or
// without an init process.
test('a real zombie is not alive, to any of those who ask', onLinux, async () => {
  const parent = spawn('sh', ['-c', 'sleep 0.2 & echo $!; exec sleep 60'], { stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    let out = '';
    parent.stdout.on('data', (chunk) => { out += chunk; });
    const pid = await waitFor(() => (out.includes('\n') ? Number(out) : 0), { what: 'the child pid' });
    await waitFor(() => stateInStat(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')) === 'Z', { what: 'the zombie' });
    assert.doesNotThrow(() => process.kill(pid, 0), 'a signal still finds it');
    assert.equal(pidAlive(pid), false);
    assert.equal(pidAlive(parent.pid), true);

    const { holderAlive } = require('../plugin/monitor/lib/gate-lock');
    const { withFileLock, pidSpace } = require('../plugin/monitor/lib/file-lock');
    const { recordState } = require('../plugin/monitor/control.js');
    const at = new Date().toISOString();
    assert.equal(holderAlive({ pid, space: pidSpace(), at }), false, 'a gate lock it held is free');
    const lock = path.join(tmpDir(), 'short.lock');
    fs.writeFileSync(lock, `${JSON.stringify({ pid, space: pidSpace(), at })}\n`);
    assert.equal(withFileLock(lock, () => 'taken', { waitMs: 500 }), 'taken');
    assert.equal(recordState({ pid }, 'server'), 'gone');
    const { lookAtShells } = require('../plugin/monitor/lib/job-process');
    const looked = await lookAtShells([pid, parent.pid].map((shell) => ({ id: shell, startedAt: at, shell: { pid: shell, space: pidSpace() } })));
    assert.deepEqual([...looked], [[pid, false], [parent.pid, true]], 'a background job whose shell it was has ended');
  } finally { parent.kill('SIGKILL'); }
});

test('a pid that is not a positive whole number is no process: 0 and -1 would name process groups', () => {
  const { pidAlive } = require('../plugin/monitor/lib/pid-alive');
  for (const pid of [0, -1, -process.pid, 1.5, NaN, '42', null, undefined]) assert.equal(pidAlive(pid), false, String(pid));
  assert.equal(pidAlive(process.pid), true);
});
