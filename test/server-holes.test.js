// TASK-647: the server's small holes (audit TASK-641, R28, R29, R30, R33, R34).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, startScript, waitFor, sleep, tmpDir, freshPort, pageCookie } = require('./helpers');
const { createSettleTries } = require('../plugin/monitor/lib/settle-tries');
const { lockFreed } = require('../plugin/monitor/lib/file-lock');

const taskFile = (n) => `---\nid: TASK-${n}\ntitle: Work ${n}\nstatus: To Do\nlabels: []\ncreated_date: '2026-11-19T10:00:00Z'\n---\n\n<!-- SECTION:DESCRIPTION:BEGIN -->\nfirst\n<!-- SECTION:DESCRIPTION:END -->\n`;
const started = async (t, { env = {}, prepare = () => {} } = {}) => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port }, files: { 'backlog/tasks/task-1 - A.md': taskFile(1) } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  prepare(project);
  const server = startScript(project, 'server.js', [], { env });
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  const get = async (route, headers = {}) => { try { const res = await fetch(`${base}${route}`, { headers }); return { code: res.status, body: await res.json() }; } catch { return null; } };
  await waitFor(async () => (await get('/api/state'))?.code === 200, { what: 'the server', timeoutMs: 60000 });
  return { project, port, base, get, server };
};

test('a feed that cannot be opened for a while keeps its lines, and the page says so', { skip: process.platform === 'win32' || process.getuid() === 0 }, async (t) => {
  const line = (n) => `${JSON.stringify({ id: `a${n}`, at: `2026-11-19T10:0${n}:00Z`, kind: 'info', text: `line ${n}` })}\n`;
  const s = await started(t, { prepare: (project) => fs.writeFileSync(path.join(project.stateDir, 'feed.jsonl'), line(1)) });
  const file = path.join(s.project.stateDir, 'feed.jsonl');
  await waitFor(async () => (await s.get('/api/state')).body.feed.length === 1, { what: 'the line' });
  fs.chmodSync(file, 0);
  t.after(() => fs.chmodSync(file, 0o600));
  fs.writeFileSync(path.join(s.project.stateDir, 'agents.json'), '{}\n'); // any state file: the state is built again
  const state = await waitFor(async () => { const { body } = await s.get('/api/state'); return body.stateWarnings.some((one) => one.name === 'feed.jsonl') ? body : null; }, { what: 'the warning', timeoutMs: 60000 });
  assert.deepEqual(state.feed.map((one) => one.text), ['line 1']);
});

test('a backlog write that keeps failing is tried again for a new click, and after an hour', () => {
  let now = 0;
  const tries = createSettleTries({ retryMs: 60000, maxTries: 5, backoffMs: 3600000, now: () => now });
  for (let i = 0; i < 5; i++) { assert.ok(tries.can('decision-1', 'one'), `try ${i + 1}`); tries.failed('decision-1', 'one'); now += 60000; }
  assert.equal(tries.can('decision-1', 'one'), false);
  assert.ok(tries.can('decision-1', 'two'), 'a new click');
  now += 3600000;
  assert.ok(tries.can('decision-1', 'one'), 'an hour later');
  tries.failed('decision-1', 'one');
  assert.equal(tries.can('decision-1', 'one'), false);
  tries.done('decision-1');
  assert.ok(tries.can('decision-1', 'one'));
});

test('a credit request whose handler fails is answered, with 503', async (t) => {
  const preload = path.join(tmpDir(), 'broken-credit.js');
  const service = path.join(__dirname, '..', 'plugin', 'monitor', 'lib', 'credit-client.js');
  fs.writeFileSync(preload, `const service = require(${JSON.stringify(service)});\nconst make = service.createCredit;\nservice.createCredit = (deps) => ({ ...make(deps), handle: async () => { throw new Error('broken'); }, announce: async () => { throw new Error('broken'); } });\n`);
  const s = await started(t, { env: { NODE_OPTIONS: `--require ${JSON.stringify(preload)}` } });
  const cookie = await pageCookie(s.base);
  const headers = { 'Content-Type': 'application/json', Origin: `http://localhost:${s.port}`, 'X-AgentDesk': '1', Cookie: cookie };
  for (const name of ['settings', 'restart']) {
    const res = await fetch(`${s.base}/api/credit/${name}`, { method: 'POST', headers, body: '{}', signal: AbortSignal.timeout(10000) });
    assert.equal(res.status, 503, name);
  }
});

test('another site cannot make the browser start a rebuild or a pass', async (t) => {
  const s = await started(t);
  for (const route of ['/api/state', '/api/schedule?fresh=1', '/api/schedule/ready-pass', '/api/schedule/next', '/api/work/events?fresh=1', '/api/work/holds?task=TASK-1', '/api/diagnostics']) {
    assert.equal((await s.get(route, { 'Sec-Fetch-Site': 'cross-site' })).code, 403, route);
  }
  assert.equal((await s.get('/api/state', { 'Sec-Fetch-Site': 'same-origin' })).code, 200);
  assert.equal((await s.get('/api/whoami', { 'Sec-Fetch-Site': 'none' })).code, 200);
});

test('a task read again after its file changed shows the new text', async (t) => {
  const s = await started(t);
  assert.equal((await s.get('/api/item/TASK-1')).body.description, 'first');
  fs.writeFileSync(path.join(s.project.root, 'backlog/tasks/task-1 - A.md'), taskFile(1).replace('first', 'second, and longer'));
  assert.equal((await s.get('/api/item/TASK-1')).body.description, 'second, and longer');
});

test('waiting for a lock leaves the event loop free', async () => {
  const lock = path.join(tmpDir(), 'x.lock');
  fs.writeFileSync(lock, `${JSON.stringify({ pid: process.pid, space: '', at: new Date().toISOString() })}\n`);
  let ticked = false;
  setTimeout(() => { ticked = true; fs.rmSync(lock); }, 50);
  await lockFreed(lock);
  assert.ok(ticked);
  assert.equal(fs.existsSync(lock), false);
  await sleep(0);
});
