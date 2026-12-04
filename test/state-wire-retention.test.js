// A lighter /api/state (finished tasks' gate records cut, gzip) and retention for the files that only grow.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const zlib = require('zlib');
const { makeProject, startScript, waitFor, tmpDir } = require('./helpers');
const { wireState, acceptsGzip, createGzipCache } = require('../plugin/monitor/lib/state-wire');
const { pruneJsonlByAge, pruneDetails, finishedCards, openCards, restoreDetails } = require('../plugin/monitor/lib/retention');

const DAY = 86400000;
const NOW = Date.parse('2026-11-29T12:00:00Z');
const iso = (daysAgo) => new Date(NOW - daysAgo * DAY).toISOString();

test('wireState cuts a finished task\'s gate record to result and commit, and leaves open tasks and the original alone', () => {
  const check = { task: 'TASK-1', result: 'passed', exitCode: 0, commit: 'abc', finishedAt: 'x', log: '/state/logs/TASK-1.log', passed: 3 };
  const state = { rev: 'r', tasks: [{ id: 'TASK-1', status: 'Done', check }, { id: 'TASK-2', status: 'In Progress', check }, { id: 'TASK-3', status: 'Done', check: null }], other: 1 };
  const wire = wireState(state);
  assert.deepEqual(wire.tasks[0].check, { result: 'passed', commit: 'abc' });
  assert.equal(wire.tasks[1].check, check);
  assert.equal(wire.tasks[2].check, null);
  assert.equal(state.tasks[0].check, check, 'the server keeps the full record');
  assert.equal(wire.other, 1);
});

test('gzip: only for clients that accept it and bodies worth it; one compressed copy per body', () => {
  assert.ok(acceptsGzip('gzip, deflate, br'));
  assert.ok(!acceptsGzip('') && !acceptsGzip(undefined) && !acceptsGzip('identity'));
  const pack = createGzipCache();
  assert.equal(pack('{}'), null);
  const body = JSON.stringify({ a: 'x'.repeat(5000) });
  const first = pack(body);
  assert.equal(pack(body), first);
  assert.equal(zlib.gunzipSync(first).toString(), body);
  assert.notEqual(pack(body + ' '), first);
});

test('pruneJsonlByAge drops lines older than keepDays, keeps newer, unreadable and time-less lines, rewrites atomically', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'sched-samples.jsonl');
  const lines = [JSON.stringify({ at: iso(40), one: 1 }), JSON.stringify({ at: iso(34), one: 2 }), 'not json', JSON.stringify({ one: 3 }), JSON.stringify({ at: iso(1), one: 4 })];
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  assert.equal(pruneJsonlByAge(file, { now: NOW }), 1);
  assert.deepEqual(fs.readFileSync(file, 'utf8').trim().split('\n'), lines.slice(1));
  assert.equal(pruneJsonlByAge(file, { now: NOW }), 0);
  assert.equal(pruneJsonlByAge(path.join(dir, 'missing.jsonl'), { now: NOW }), 0);
  assert.deepEqual(fs.readdirSync(dir), ['sched-samples.jsonl'], 'no temp file left');
});

test('the default keep (35 days) covers every window learning and the comparison read (30 days)', () => {
  const { DEFAULT_KEEP_DAYS } = require('../plugin/monitor/lib/retention');
  assert.ok(DEFAULT_KEEP_DAYS > 30);
});

test('pruneDetails moves old finished cards to the archive; open cards and unknown ids never move', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'details.json');
  const archive = path.join(dir, 'archive', 'details-pruned.jsonl');
  const entry = (s) => ({ summary: s, options: [], recommendation: '' });
  fs.writeFileSync(file, JSON.stringify({ 'TASK-1': entry('old done'), 'TASK-2': entry('recent done'), 'TASK-3': entry('open'), 'decision-9': entry('old closed'), 'decision-10': entry('old but open'), 'ua-x': entry('unknown') }));
  const state = {
    tasks: [{ id: 'TASK-1', status: 'Done', updated_date: iso(90) }, { id: 'TASK-2', status: 'Done', updated_date: iso(5) }, { id: 'TASK-3', status: 'To Do', updated_date: iso(200) }],
    decisions: [{ id: 'decision-9', open: false, date: iso(80) }, { id: 'decision-10', open: true, date: iso(300) }],
  };
  const moved = pruneDetails(file, archive, finishedCards(state), { now: NOW });
  assert.deepEqual(moved.sort(), ['TASK-1', 'decision-9']);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))).sort(), ['TASK-2', 'TASK-3', 'decision-10', 'ua-x']);
  const archived = fs.readFileSync(archive, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(archived.map((a) => a.id).sort(), ['TASK-1', 'decision-9']);
  assert.equal(archived.find((a) => a.id === 'TASK-1').entry.summary, 'old done');
  assert.deepEqual(pruneDetails(file, archive, finishedCards(state), { now: NOW }), []);
});

test('a card reopened after its details were pruned gets them back from the archive; present entries are never overwritten', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'details.json');
  const archive = path.join(dir, 'archive', 'details-pruned.jsonl');
  fs.writeFileSync(file, JSON.stringify({ 'TASK-5': { summary: 'pruned' } }));
  const finished = { tasks: [{ id: 'TASK-1', status: 'Done', updated_date: iso(90) }] };
  fs.mkdirSync(path.dirname(archive), { recursive: true });
  fs.writeFileSync(archive, `${JSON.stringify({ id: 'TASK-1', entry: { summary: 'old' } })}\n${JSON.stringify({ id: 'TASK-1', entry: { summary: 'newer' } })}\n${JSON.stringify({ id: 'TASK-5', entry: { summary: 'stale' } })}\nbroken\n`);
  assert.deepEqual(restoreDetails(file, archive, openCards(finished)), []);
  const reopened = { tasks: [{ id: 'TASK-1', status: 'In Progress' }, { id: 'TASK-5', status: 'To Do' }], decisions: [] };
  assert.deepEqual(restoreDetails(file, archive, openCards(reopened)), ['TASK-1']);
  const now = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(now['TASK-1'].summary, 'newer');
  assert.equal(now['TASK-5'].summary, 'pruned');
});

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const get = (url, headers) => new Promise((resolve, reject) => http.get(url, { headers }, (res) => { const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks) })); }).on('error', reject));

test('/api/state: gzip for a client that accepts it, the same JSON as without', async (t) => {
  const port = await freePort();
  const tasks = {};
  for (let i = 1; i <= 12; i++) tasks[`backlog/tasks/task-${i} - T.md`] = `---\nid: TASK-${i}\ntitle: ${'Task '.repeat(8)}${i}\nstatus: Done\nlabels: []\ncreated_date: '2026-11-01T00:00:00Z'\n---\n`;
  const project = makeProject({ withGit: true, config: { port }, files: tasks });
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}/api/state`;
  await waitFor(async () => { try { return (await fetch(base)).ok; } catch { return false; } }, { what: 'the server', timeoutMs: 15000 });
  const plain = await get(base, { 'Accept-Encoding': 'identity' });
  const packed = await get(base, { 'Accept-Encoding': 'gzip' });
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(packed.headers['content-encoding'], 'gzip');
  assert.ok(packed.body.length < plain.body.length);
  const a = JSON.parse(plain.body.toString());
  const b = JSON.parse(zlib.gunzipSync(packed.body).toString());
  for (const k of ['machine', 'generatedAt', 'computeMs', 'net']) { delete a[k]; delete b[k]; }
  assert.deepEqual(b, a);
  const unchanged = await get(`${base}?since=${a.rev}`, { 'Accept-Encoding': 'gzip' });
  assert.equal(JSON.parse(unchanged.body.toString()).unchanged, true);
});
