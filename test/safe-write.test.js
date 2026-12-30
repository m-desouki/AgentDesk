const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpDir } = require('./helpers');
const { updateJson, CorruptStateError } = require('../plugin/monitor/lib/safe-write');
const { withFileLock, shortLockStale, pidSpace } = require('../plugin/monitor/lib/file-lock');
const gateLock = require('../plugin/monitor/lib/gate-lock');

const space = pidSpace(); // a lock written by a process this one can look at
const DEAD_PID = 2 ** 22 + 4321; // above the macOS pid range: never a live process

test('a lock left by a writer that died is taken over at once, not after a 3s wait', () => {
  const file = path.join(tmpDir(), 'agents.json');
  fs.writeFileSync(`${file}.lock`, JSON.stringify({ pid: DEAD_PID, space, at: new Date().toISOString() }));
  const started = Date.now();
  updateJson(file, (data) => { data.a = 1; });
  assert.ok(Date.now() - started < 2900, 'the 3 s wait was not taken');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { a: 1 });
  assert.equal(fs.existsSync(`${file}.lock`), false);
});

test('a live holder is waited for, and an old-style empty lock only goes stale by age', () => {
  const lock = path.join(tmpDir(), 'x.lock');
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, space, at: new Date().toISOString() }));
  assert.throws(() => withFileLock(lock, () => 1, { waitMs: 120 }), /could not lock/);
  assert.equal(fs.existsSync(lock), true, 'a live holder keeps its lock');
  assert.equal(shortLockStale({ unreadable: true, ageMs: 500 }, 10000), false);
  assert.equal(shortLockStale({ unreadable: true, ageMs: 10001 }, 10000), true);
  assert.equal(shortLockStale({ holder: { pid: DEAD_PID, space }, ageMs: 5 }, 10000), true);
});

test('the lock of a writer that ended is not taken over when the next writer made its own meanwhile', () => {
  const lock = path.join(tmpDir(), 'x.lock');
  const lockOf = (pid) => JSON.stringify({ pid, space, at: new Date().toISOString() });
  const next = lockOf(process.pid);
  fs.writeFileSync(lock, lockOf(DEAD_PID));
  let looks = 0;
  // the second look is the one before the lock is removed: just then the ended writer's lock goes and the next one is made
  const alive = (pid) => { if (pid !== DEAD_PID) return true; if (++looks === 2) { fs.unlinkSync(lock); fs.writeFileSync(lock, next); } return false; };
  assert.throws(() => withFileLock(lock, () => assert.fail('two writers at once'), { waitMs: 150, alive }), /could not lock/);
  assert.equal(looks, 2);
  assert.equal(fs.readFileSync(lock, 'utf8'), next);
});

test('0.2.1: a lock whose holder is alive is not broken after 10 s, only after HELD_ALIVE_MAX_MS', () => {
  const { HELD_ALIVE_MAX_MS } = require('../plugin/monitor/lib/file-lock');
  const alive = () => true;
  assert.equal(shortLockStale({ holder: { pid: 4242, space }, ageMs: 30000 }, 10000, alive), false);
  assert.equal(shortLockStale({ holder: { pid: 4242, space }, ageMs: HELD_ALIVE_MAX_MS + 1 }, 10000, alive), true, 'a hung writer or a reused pid');
  assert.equal(shortLockStale({ holder: { at: 'x' }, ageMs: 10001 }, 10000, alive), true, 'no pid: by age, as before');
});

// TASK-672 (audit P7-L2): A holds the lock in the middle of a write, B waits, the lid closes for 3 minutes. On wake B saw a lock older
// than 2 minutes with a live pid, broke it and wrote over A's change. The time asleep is no age of a live holder's lock.
test('a live holder\'s lock is not broken by a waiter that slept through its age', () => {
  const lock = path.join(tmpDir(), 'agents.json.lock');
  const body = JSON.stringify({ pid: 4242, space, at: new Date().toISOString() });
  fs.writeFileSync(lock, body);
  const threeMinutesAgo = (Date.now() - 3 * 60 * 1000) / 1000;
  fs.utimesSync(lock, threeMinutesAgo, threeMinutesAgo);
  let calls = 0;
  const now = () => Date.now() + (calls++ > 0 ? 3 * 60 * 1000 : 0); // after its first look the waiter's clock is 3 minutes on, its monotonic one is not
  assert.throws(() => withFileLock(lock, () => assert.fail('two writers at once'), { waitMs: 150, alive: () => true, now }), /could not lock/);
  assert.equal(fs.readFileSync(lock, 'utf8'), body, 'the holder keeps its lock');
  assert.equal(shortLockStale({ holder: { pid: 4242, space }, ageMs: 3 * 60 * 1000 }, 10000, () => true, 3 * 60 * 1000), false);
  assert.equal(shortLockStale({ holder: { pid: 4242, space }, ageMs: 3 * 60 * 1000 }, 10000, () => true, 0), true, 'awake, it is a hung writer as before');
});

test('20 processes updating one file lose no write', () => {
  const file = path.join(tmpDir(), 'count.json');
  const script = `const { updateJson } = require(${JSON.stringify(path.join(__dirname, '..', 'plugin', 'monitor', 'lib', 'safe-write.js'))}); updateJson(${JSON.stringify(file)}, (d) => { d[process.argv[1]] = true; });`;
  const children = Array.from({ length: 20 }, (_unused, i) => require('child_process').spawn(process.execPath, ['-e', script, `w${i}`], { stdio: 'ignore' }));
  return Promise.all(children.map((child) => new Promise((resolve) => child.on('close', resolve)))).then((codes) => {
    assert.deepEqual(codes.filter((code) => code !== 0), []);
    assert.equal(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))).length, 20);
  });
});

test('a corrupt file is restored from its last good copy, with a feed warning, instead of starting empty', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'agents.json');
  fs.writeFileSync(path.join(dir, 'feed.jsonl'), '');
  updateJson(file, (agents) => { agents.one = { status: 'working' }; });
  updateJson(file, (agents) => { agents.two = { status: 'working' }; }); // .prev now holds { one }
  fs.writeFileSync(file, '{"one": {"status": "wor'); // a broken hand edit
  const next = updateJson(file, (agents) => { agents.three = { status: 'done' }; });
  assert.deepEqual(Object.keys(next).sort(), ['one', 'three'], 'rows of the last good copy survive');
  assert.equal(fs.readdirSync(dir).filter((name) => name.startsWith('agents.json.corrupt-')).length, 1);
  const feed = fs.readFileSync(path.join(dir, 'feed.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(feed.length, 1);
  assert.equal(feed[0].kind, 'warn');
});

test('a corrupt file with no good copy stops the write (and is reported once); a cache may reset', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'checks.json');
  fs.writeFileSync(path.join(dir, 'feed.jsonl'), '');
  fs.writeFileSync(file, 'not json');
  assert.throws(() => updateJson(file, (d) => { d.x = 1; }), CorruptStateError);
  assert.throws(() => updateJson(file, (d) => { d.x = 1; }), CorruptStateError);
  assert.equal(fs.readFileSync(file, 'utf8'), 'not json', 'the broken file is left for repair');
  assert.equal(fs.readFileSync(path.join(dir, 'feed.jsonl'), 'utf8').trim().split('\n').length, 1, 'one warning, not one per attempt');
  const cache = path.join(dir, 'gate-cache.json');
  fs.writeFileSync(cache, 'not json');
  assert.deepEqual(updateJson(cache, (d) => { d.k = 1; }, {}, { onCorrupt: 'reset' }), { k: 1 });
});

test('with ps blocked, a gate lock of a live pid is trusted only while a gate could still be running', () => {
  const blocked = { alive: () => true, startOf: () => '' };
  const now = Date.now();
  assert.equal(gateLock.holderAlive({ pid: 4242, space, procStart: 'x', at: new Date(now - 60 * 1000).toISOString() }, { ...blocked, now }), true);
  assert.equal(gateLock.holderAlive({ pid: 4242, space, procStart: 'x', at: new Date(now - gateLock.MAX_UNVERIFIED_HOLD_MS - 1000).toISOString() }, { ...blocked, now }), false);
  // ps answers: the start time decides, whatever the age
  assert.equal(gateLock.holderAlive({ pid: 4242, space, procStart: 'A', at: new Date(now - 10 * 3600 * 1000).toISOString() }, { alive: () => true, startOf: () => 'A', now }), true);
  assert.equal(gateLock.holderAlive({ pid: 4242, space, procStart: 'A', at: new Date(now).toISOString() }, { alive: () => true, startOf: () => 'B', now }), false);
});

test('an over-long line is never cut silently; a locked request line is written whole', () => {
  const { appendLine, MAX_LINE } = require('../plugin/monitor/lib/safe-write');
  const file = path.join(tmpDir('agentdesk-append-'), 'log.jsonl');
  const text = 'ن'.repeat(3000); // 6000 bytes
  appendLine(file, { id: 'a', text });
  appendLine(file, { id: 'b', comment: text }, { whole: true });
  const [cut, whole] = fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(cut.truncated, true, 'the cut line says so');
  assert.ok(Buffer.byteLength(JSON.stringify(cut)) <= MAX_LINE);
  assert.deepEqual(whole, { id: 'b', comment: text });
});

test('a whole line after a half-written one starts on a line of its own', () => {
  const { appendLine } = require('../plugin/monitor/lib/safe-write');
  const file = path.join(tmpDir('agentdesk-append-'), 'requests.jsonl');
  fs.writeFileSync(file, '{"id":"ok"}\n{"id":"half', 'utf8'); // a writer died mid-line
  appendLine(file, { id: 'next', comment: 'ن'.repeat(3000) }, { whole: true });
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  assert.deepEqual(lines.slice(0, 2), ['{"id":"ok"}', '{"id":"half']);
  assert.equal(JSON.parse(lines[2]).id, 'next');
  appendLine(file, { id: 'after' }, { whole: true });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\n').at(-1)).id, 'after', 'no empty line added after a whole one');
  assert.equal(fs.readFileSync(file, 'utf8').split('\n').filter((line) => !line).length, 1, 'only the final newline');
});

test('two processes adding long requests at once leave two whole lines', async () => {
  const dir = tmpDir('agentdesk-requests-');
  const file = path.join(dir, 'requests.jsonl');
  const lib = path.join(__dirname, '..', 'plugin', 'monitor', 'lib', 'requests.js');
  const startAt = Date.now() + 400;
  const script = (n) => `const { addRequest } = require(${JSON.stringify(lib)}); while (Date.now() < ${startAt}) {}
    addRequest(${JSON.stringify(file)}, { id: 'req-${n}', type: 'note', target: 'decision-${n}', comment: ${JSON.stringify(`${n}`.repeat(1) + 'ملاحظة '.repeat(2000))}, status: 'pending' }, { staleAfterHours: 6 });`;
  const { spawn } = require('child_process');
  const run = (n) => new Promise((resolve) => spawn(process.execPath, ['-e', script(n)], { stdio: 'inherit' }).on('close', resolve));
  assert.deepEqual(await Promise.all([run(1), run(2)]), [0, 0]);
  const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(rows.map((row) => row.id).sort(), ['req-1', 'req-2']);
  for (const row of rows) assert.equal(row.comment.length, 1 + 'ملاحظة '.repeat(2000).length);
});

// (0.2.42) A process that holds the feed lock for 500 ms, as lib/archive-feed.js does while it rewrites feed.jsonl.
const holdFeedLock = (feed, ms = 500) => {
  const { spawn } = require('child_process');
  const lock = `${feed}.lock`;
  const program = `const fs = require('fs'); const lock = process.argv[1]; fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString() })); setTimeout(() => fs.unlinkSync(lock), Number(process.argv[2]));`;
  const child = spawn(process.execPath, ['-e', program, lock, String(ms)], { stdio: 'ignore' });
  const deadline = Date.now() + 5000;
  while (!fs.existsSync(lock) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  assert.ok(fs.existsSync(lock), 'the helper holds the lock');
  return child;
};

test('feed lines from a corrupt-file report and from a background job wait for the feed lock the archive holds (0.2.42)', async () => {
  const dir = tmpDir();
  const feed = path.join(dir, 'feed.jsonl');
  fs.writeFileSync(feed, '');
  const file = path.join(dir, 'cache.json');
  fs.writeFileSync(file, '{"broken');
  let child = holdFeedLock(feed);
  let started = Date.now();
  updateJson(file, (data) => { data.a = 1; }, {}, { onCorrupt: 'reset' });
  assert.ok(Date.now() - started >= 300, 'the corrupt-file warning waited for the lock');
  await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(fs.readFileSync(feed, 'utf8').trim().split('\n').length, 1, 'and was written after it');

  const { recordJob } = require('../plugin/monitor/lib/background-jobs');
  child = holdFeedLock(feed);
  started = Date.now();
  const id = recordJob({ stateDir: dir, language: 'en', gate: {} }, { tool_name: 'Bash', tool_input: { command: 'npm run deploy -- deploy 1a2b3c4', run_in_background: true }, tool_response: { backgroundTaskId: 'bgl9' }, session_id: 's1' });
  assert.equal(id, 'deploy-1a2b3c4');
  assert.ok(Date.now() - started >= 300, 'the job line waited for the lock');
  await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(fs.readFileSync(feed, 'utf8').trim().split('\n').length, 2);
});
