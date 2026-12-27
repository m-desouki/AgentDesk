// The browser tests stop Chrome in t.after. A Chrome that ended before that never says 'exit' again, so the hook must not wait for it.
const test = require('node:test');
const assert = require('assert/strict');
const { spawn } = require('child_process');
const { EventEmitter, once } = require('events');
const { stopChrome } = require('./support/chrome');

const standIn = () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
const took = async (work) => { const began = Date.now(); await work; return Date.now() - began; };

for (const signal of ['SIGKILL', 'SIGTERM', null]) {
  test(`a Chrome that already ended (${signal || 'by itself'}) is not waited for`, { timeout: 30000 }, async () => {
    const child = signal ? standIn() : spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    const gone = once(child, 'exit');
    if (signal) child.kill(signal);
    await gone;
    assert.ok(await took(stopChrome(child, 20000)) < 1000);
  });
}

test('a Chrome still running is killed and waited for', { timeout: 30000 }, async () => {
  const child = standIn();
  await stopChrome(child);
  assert.equal(child.signalCode, 'SIGKILL');
});

test('a Chrome that never says it ended is waited for only so long', { timeout: 30000 }, async () => {
  const stuck = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kill: () => true });
  assert.ok(await took(stopChrome(stuck, 200)) < 5000);
});
