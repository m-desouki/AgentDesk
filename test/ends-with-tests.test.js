// A run that is cut off leaves nothing running (support/ends-with-tests.js): what a test file started ends once that file is gone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { waitFor, tmpDir } = require('./helpers');

// Not process.kill(pid, 0): a process that ended still has its number until its new parent asks for it.
const runs = (pid) => { try { return !/^Z/.test(execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim()); } catch { return false; } };
const canSee = () => { try { return runs(process.pid); } catch { return false; } };

test('a test file killed with -9 takes along the programs it started, and those that they started', { skip: !canSee() && 'ps is blocked here (sandbox)' }, async (t) => {
  const forever = 'setInterval(() => {}, 1000);';
  const starts = `const inner = require('child_process').spawn(process.execPath, ['-e', process.env.FOREVER], { detached: true, stdio: 'ignore' }); console.log(process.pid, inner.pid); ${forever}`;
  const file = `require(process.env.HELPERS_FILE); require('child_process').spawn(process.execPath, ['-e', process.env.STARTS], { stdio: ['ignore', 'inherit', 'ignore'] }); ${forever}`;
  // NODE_TEST_CONTEXT: it stands for a test file, but is no part of this run. TMPDIR: killed, it leaves its folders, so they lie in one of ours
  const testFile = spawn(process.execPath, ['-e', file], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, TMPDIR: tmpDir(), NODE_TEST_CONTEXT: '', HELPERS_FILE: require.resolve('./helpers'), STARTS: starts, FOREVER: forever } });
  let said = '';
  testFile.stdout.on('data', (chunk) => { said += chunk; });
  t.after(() => testFile.kill('SIGKILL'));
  const pids = await waitFor(() => /^(\d+) (\d+)\n/m.exec(said)?.slice(1).map(Number), { what: 'both programs', timeoutMs: 20000 });
  assert.deepEqual(pids.map(runs), [true, true]);
  testFile.kill('SIGKILL');
  await waitFor(() => !pids.some(runs), { what: 'both to end', timeoutMs: 20000 });
});

test('a test file whose test never settles is stopped at its time limit and named, also without npm test', async (t) => {
  const file = path.join(tmpDir(), 'never-settles.js');
  fs.writeFileSync(file, 'require(process.env.HELPERS_FILE); setInterval(() => {}, 1000);');
  const testFile = spawn(process.execPath, [file], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, TMPDIR: tmpDir(), NODE_TEST_CONTEXT: 'child', AGENTDESK_TEST_TIMEOUT_S: '2', HELPERS_FILE: require.resolve('./helpers') } });
  t.after(() => testFile.kill('SIGKILL'));
  let said = '';
  testFile.stderr.on('data', (chunk) => { said += chunk; });
  const status = await new Promise((resolve) => testFile.on('close', resolve));
  assert.equal(status, 1);
  assert.match(said, /test file stopped after 2s \(AGENTDESK_TEST_TIMEOUT_S\): .*never-settles\.js/);
});
