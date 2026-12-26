// The temp folders of runs on Console credit that a killed server left (lib/credit-leftovers.js). Only throwaway temp folders of the test's own.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { makeProject, startScript, tmpDir, waitFor } = require('./helpers');
const { prefixOf, STAND_INS, standIn, removeLeftovers: remove } = require('../plugin/monitor/lib/credit-leftovers');

const DAY = 24 * 60 * 60 * 1000;
const later = () => Date.now() + 2 * DAY; // the folders are two days old from here
const STATE = tmpDir('agentdesk-state-');
const removeLeftovers = (options) => remove({ stateDir: STATE, ...options });
const homeEnv = () => ({ AGENTDESK_HOME: tmpDir('agentdesk-home-') });
// As lib/credit-run.js makes it.
const scratch = (tmp, suffix, stateDir = STATE) => {
  const dir = path.join(tmp, `${prefixOf(stateDir)}${suffix}`);
  fs.mkdirSync(dir, { mode: 0o700 });
  for (const name of ['bin', 'home', 'config', 'tmp']) fs.mkdirSync(path.join(dir, name), { mode: 0o700 });
  for (const [name, code] of STAND_INS) fs.writeFileSync(path.join(dir, 'bin', name), standIn(code), { mode: 0o700 });
  fs.symlinkSync(process.execPath, path.join(dir, 'bin', 'node'));
  return dir;
};
const skip = !process.getuid && 'nothing is removed where folders have no owner to compare';

test('an old folder with nothing but what a run is given is removed; anything else stays', { skip }, async () => {
  const tmp = tmpDir('agentdesk-tmp-');
  const gone = [scratch(tmp, 'aaaaa1')];
  const cutWhileMade = path.join(tmp, `${prefixOf(STATE)}aaaaa2`);
  fs.mkdirSync(path.join(cutWhileMade, 'bin'), { recursive: true, mode: 0o700 });
  gone.push(cutWhileMade);
  const changes = {
    wrote: (dir) => fs.writeFileSync(path.join(dir, 'config', '.claude.json'), '{}'),
    extra: (dir) => fs.writeFileSync(path.join(dir, 'notes.txt'), 'mine'),
    inBin: (dir) => fs.writeFileSync(path.join(dir, 'bin', 'other'), 'mine'),
    edited: (dir) => fs.writeFileSync(path.join(dir, 'bin', 'security'), '#!/bin/sh\nexit 0\n'),
    linked: (dir) => { fs.rmdirSync(path.join(dir, 'home')); fs.symlinkSync(tmpDir('agentdesk-elsewhere-'), path.join(dir, 'home')); },
    open: (dir) => fs.chmodSync(dir, 0o770),
    openInside: (dir) => fs.chmodSync(path.join(dir, 'bin'), 0o702),
    aFile: (dir) => { fs.rmSync(path.join(dir, 'bin', 'node')); fs.writeFileSync(path.join(dir, 'bin', 'node'), 'x'); },
  };
  const kept = Object.values(changes).map((change, i) => { const dir = scratch(tmp, `bbbbb${i}`); change(dir); return dir; });
  const target = scratch(tmpDir('agentdesk-elsewhere-'), 'ccccc1');
  const link = path.join(tmp, `${prefixOf(STATE)}ccccc2`);
  fs.symlinkSync(target, link);
  kept.push(link, target, scratch(tmp, 'long-name'), scratch(tmp, 'abc'));
  const before = (dir) => (fs.lstatSync(dir).isDirectory() ? fs.readdirSync(dir, { recursive: true }).sort() : []);
  const contents = kept.map(before);

  assert.equal(await removeLeftovers({ tmp, env: homeEnv(), now: Date.now() + DAY - 60000 }), 0, 'not yet a day old');
  assert.equal(await removeLeftovers({ tmp, env: homeEnv(), now: later(), uid: process.getuid() + 1 }), 0, 'another user\'s');
  assert.equal(await removeLeftovers({ tmp, env: homeEnv(), now: later() }), gone.length);
  assert.deepEqual(gone.map((dir) => fs.existsSync(dir)), [false, false]);
  assert.deepEqual(kept.map(before), contents, 'what stays is not touched');
});

test('nothing is removed while a run of this user may be on, or while that cannot be read', { skip }, async () => {
  const tmp = tmpDir('agentdesk-tmp-');
  const dir = scratch(tmp, 'aaaaa1');
  const env = homeEnv();
  const record = path.join(env.AGENTDESK_HOME, 'credit', 'other-project.json');
  const write = (text) => { fs.mkdirSync(path.dirname(record), { recursive: true, mode: 0o700 }); fs.writeFileSync(record, text, { mode: 0o600 }); };
  const run = (more) => JSON.stringify({ runs: [{ id: 'x', at: new Date().toISOString(), pid: process.pid, spentUsd: null, ...more }] });
  for (const text of [run(), 'not JSON']) {
    write(text);
    assert.equal(await removeLeftovers({ tmp, env, now: later() }), 0, text);
  }
  assert.ok(fs.existsSync(dir));
  write(run({ spentUsd: 0.1 }));
  assert.equal(await removeLeftovers({ tmp, env, now: later() }), 1, 'the run has ended');
});

test('a limited number each time', { skip }, async () => {
  const tmp = tmpDir('agentdesk-tmp-');
  for (let i = 0; i < 25; i += 1) scratch(tmp, `aaaa${10 + i}`);
  const env = homeEnv();
  assert.deepEqual([await removeLeftovers({ tmp, env, now: later() }), await removeLeftovers({ tmp, env, now: later() })], [20, 5]);
});

test('only the folders of the same state folder are removed: not another server\'s, not those with no owner in the name', { skip }, async () => {
  const tmp = tmpDir('agentdesk-tmp-');
  const [real, demo] = [tmpDir('agentdesk-state-'), tmpDir('agentdesk-state-')];
  const ofReal = scratch(tmp, 'aaaaa1', real);
  const ofDemo = scratch(tmp, 'aaaaa2', demo);
  const noOwner = scratch(tmp, 'aaaaa3', '');
  const left = () => [ofReal, ofDemo, noOwner].map((dir) => fs.existsSync(dir));
  const env = homeEnv();

  assert.equal(await remove({ tmp, env, now: later() }), 0, 'a server with no state folder owns none');
  assert.equal(await remove({ stateDir: demo, tmp, env, now: later() }), 1);
  assert.deepEqual(left(), [true, false, true]);
  const link = path.join(tmpDir('agentdesk-elsewhere-'), 'state');
  fs.symlinkSync(real, link);
  assert.equal(await remove({ stateDir: link, tmp, env, now: later() }), 1, 'the same folder through a link');
  assert.deepEqual(left(), [false, false, true]);
});

test('the server removes its own at its start, and no other server\'s', { skip }, async (t) => {
  const tmp = tmpDir('agentdesk-tmp-');
  const port = await new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port: free } = s.address(); s.close(() => resolve(free)); }); });
  const project = makeProject({ withGit: true, config: { port, net: false } });
  const { stateDir } = project;
  fs.mkdirSync(stateDir, { recursive: true });
  const dir = scratch(tmp, 'aaaaa1', stateDir);
  const young = scratch(tmp, 'aaaaa2', stateDir);
  const others = scratch(tmp, 'aaaaa3', tmpDir('agentdesk-state-'));
  const old = new Date(Date.now() - 2 * DAY);
  for (const folder of [dir, others]) for (const name of ['bin', 'home', 'config', 'tmp', '.']) fs.utimesSync(path.join(folder, name), old, old);
  const server = startScript(project, 'server.js', [], { env: { TMPDIR: tmp, AGENTDESK_KEEP_TEMP: '', ...homeEnv() } });
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  await waitFor(() => !fs.existsSync(dir), { what: 'the old folder to go', timeoutMs: 20000 });
  assert.ok(fs.existsSync(young));
  assert.ok(fs.existsSync(others), 'another state folder\'s stays');
  await waitFor(() => server.output().includes('removed 1 old folders of credit runs'), { what: 'the line in the log' });
});
