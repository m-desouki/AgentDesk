// The credit record while a credit host lives (lib/credit-spend.js keepOwn): only the host may change it, and it knows of every other change.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpDir, makeProject, MONITOR_DIR } = require('./helpers');

const SPEND = path.join(MONITOR_DIR, 'lib', 'credit-spend.js');
// In a program of its own: what it keeps, it keeps for good. `steps` runs there with spend, file, root and said (the calls of onForeign).
const keep = (steps) => {
  const { root } = makeProject();
  const home = path.join(tmpDir(), 'desk');
  const script = `const fs = require('fs'); const spend = require(${JSON.stringify(SPEND)}); const root = ${JSON.stringify(root)}; const file = spend.creditFile(root); let said = 0;
    const out = (value) => process.stdout.write(JSON.stringify(value)); const later = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    ${steps}`;
  const { status, stdout, stderr } = spawnSync(process.execPath, ['-e', script], { cwd: '/', encoding: 'utf8', env: { ...process.env, AGENTDESK_HOME: home } });
  assert.equal(status, 0, stderr);
  return JSON.parse(stdout);
};
const KEEP = 'const own = spend.keepOwn(root, () => { said += 1; }); spend.changeCredit(root, { enabled: true, capUsd: 20 });';

test('its own writes, one after the other, are no change by another; a record is made where there was none', () => {
  const [problem, isOwn, said, sum] = keep(`${KEEP} spend.reserve(root, { id: 'a', task: 'TASK-9', model: 'sonnet', reserveUsd: 1, agreedUsd: 20 }); spend.settle(root, 'a', { spentUsd: 0.5, basis: 'reported', outcome: 'done' });
    out([spend.readCredit(root).problem || '', own.check(), said, spend.readCredit(root).spentUsd]);`);
  assert.deepEqual([problem, isOwn, said, sum], ['', true, 0, 0.5]);
});

for (const [name, change] of [
  ['a touch', 'fs.utimesSync(file, new Date(), new Date());'],
  ['the same words again, in place', "fs.writeFileSync(file, fs.readFileSync(file, 'utf8'));"],
  ['the same words in another file, with the old time of change', "const old = fs.statSync(file); fs.writeFileSync(file + '.x', fs.readFileSync(file, 'utf8'), { mode: 0o600 }); fs.renameSync(file + '.x', file); fs.utimesSync(file, old.atime, old.mtime);"],
  ['off, and on again at once', "const text = fs.readFileSync(file, 'utf8'); fs.writeFileSync(file, text.replace('true', 'false')); fs.writeFileSync(file, text);"],
  ['no file any more', 'fs.rmSync(file);'],
]) {
  test(`${name}: known at the next look, the record is off here for good, and nothing can be set aside`, () => {
    const [isOwn, said, enabled, problem, refusal, again] = keep(`${KEEP} later(20); ${change} const isOwn = own.check(); const now = spend.readCredit(root); let refusal = '';
      try { spend.reserve(root, { id: 'a', task: 'TASK-9', model: 'sonnet', reserveUsd: 1, agreedUsd: 20 }); } catch (e) { refusal = e.code; }
      out([isOwn, said, now.enabled, Boolean(now.problem), refusal, own.check()]);`);
    assert.deepEqual([isOwn, said, enabled, problem, refusal, again], [false, 1, false, true, 'unusable', false]);
  });
}

test('without a host nothing of this counts: a record changed by hand is read as it is', () => {
  assert.deepEqual(keep("spend.changeCredit(root, { capUsd: 20 }); fs.utimesSync(file, new Date(), new Date()); const now = spend.readCredit(root); out([now.capUsd, now.problem || '']);"), [20, '']);
});
