// A profile folder is removed at the end of a browser test while Chrome's children may still write to it. Stand-ins here, no Chrome.
const test = require('node:test');
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { once } = require('events');
const { tmpDir, waitFor } = require('./helpers');
const { stopChrome, removeDir } = require('./support/chrome');

// Adds files under the folder, making it again if it was removed; it ends by itself after 20 s.
const WRITER = "const fs = require('fs'); const dir = process.argv[1]; let n = 0; setInterval(() => { try { fs.mkdirSync(dir + '/Default', { recursive: true }); fs.writeFileSync(dir + '/Default/' + n++, ''); } catch {} }, 1); setTimeout(() => process.exit(), 20000);";
// As Chrome: a leader of its own group, with a child that writes.
const LEADER = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(WRITER)}, process.argv[1]], { stdio: 'ignore' }); setTimeout(() => process.exit(), 20000);`;

const startLeader = async (t) => {
  const dir = tmpDir('agentdesk-profile-');
  const leader = spawn(process.execPath, ['-e', LEADER, dir], { stdio: 'ignore', detached: true });
  t.after(() => { try { process.kill(-leader.pid, 'SIGKILL'); } catch { /* all ended */ } fs.rmSync(dir, { recursive: true, force: true }); });
  await waitFor(() => fs.existsSync(path.join(dir, 'Default', '0')), { what: 'the writer', timeoutMs: 20000 });
  return { dir, leader };
};
const staysRemoved = async (dir) => {
  await removeDir(dir);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(fs.existsSync(dir), false);
};

for (const leaderEnded of [false, true]) {
  test(`the writing child is gone before the folder is removed (leader ${leaderEnded ? 'already ended' : 'running'})`, { timeout: 30000 }, async (t) => {
    const { dir, leader } = await startLeader(t);
    if (leaderEnded) { const gone = once(leader, 'exit'); leader.kill('SIGKILL'); await gone; }
    await stopChrome(leader);
    assert.throws(() => process.kill(-leader.pid, 0));
    await staysRemoved(dir);
  });
}

// A real ENOTEMPTY, as when a file lands between the emptying of a folder and its removal.
const writtenDuringRemoval = (t, times) => {
  const rm = fs.rmSync;
  let left = times;
  return t.mock.method(fs, 'rmSync', (dir, options) => {
    if (left-- <= 0) return rm(dir, options);
    fs.writeFileSync(path.join(dir, `late-${left}`), '');
    return fs.rmdirSync(dir);
  });
};

test('a folder written to during its removal is removed by a later try', { timeout: 30000 }, async (t) => {
  const dir = tmpDir('agentdesk-profile-');
  const rm = writtenDuringRemoval(t, 3);
  await removeDir(dir);
  assert.equal(rm.mock.callCount(), 4);
  assert.equal(fs.existsSync(dir), false);
});

test('a folder that is written to without end fails the removal, and no wait is for ever', { timeout: 30000 }, async (t) => {
  const dir = tmpDir('agentdesk-profile-');
  writtenDuringRemoval(t, Infinity);
  await assert.rejects(removeDir(dir, 300), { code: 'ENOTEMPTY' });
});
