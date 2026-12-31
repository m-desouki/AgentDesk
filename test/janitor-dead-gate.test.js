// A gate killed outright (lib/dead-gates.js): the janitor closes its test processes, frees its locks and records the run as
// interrupted. First with fake process lists, then once for real in a temp project with its own machine lock (AGENTDESK_HOME from
// helpers.js): never the account's.
const { makeProject, tmpDir, startScript, runScript, readJson, waitFor } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const deadGates = require('../plugin/monitor/lib/dead-gates');
const testRuns = require('../plugin/monitor/lib/test-runs');
const ml = require('../plugin/monitor/lib/machine-lock');
const { lockFile } = require('../plugin/monitor/lib/gate-lock');
const { pidSpace } = require('../plugin/monitor/lib/file-lock');

const POSIX = { skip: process.platform === 'win32' };
const UID = process.getuid ? process.getuid() : 0;
const OWNER = 500001;
const ROOT = 500002;
const proc = (pid, ppid, pgid, o = {}) => ({ pid, ppid, pgid, uid: UID, command: 'node x', ...o });
const record = (o = {}) => ({ kind: 'gate', task: 'TASK-7', owner: OWNER, ownerStart: 'mar. o1', ownerStartC: 'o1', root: ROOT, rootStart: 'mar. r1', rootStartC: 'r1', target: '/work/wt', at: '2026-11-15T12:00:01.000Z', ...o });
const tree = [
  proc(ROOT, 1, ROOT), // the lane
  proc(500003, ROOT, ROOT), // its test
  proc(500004, 500003, 500004), // a detached server of that test
  proc(500005, 1, ROOT), // a test whose parent ended
  proc(600001, 1, 600001, { command: 'node x' }), // the same command, nobody's
  proc(600002, 1, 600002, { command: 'node --test other.test.js' }),
];
const members = (o = {}) => deadGates.membersOf({ record: record(), procs: tree, starts: new Map([[ROOT, 'r1']]), selfPid: 1, uid: UID, ...o });
const pids = (found) => found.members.map((p) => p.pid).sort();

test('the group of the recorded leader and its descendants, never a process by its command', () => {
  assert.deepEqual(pids(members()), [ROOT, 500003, 500004, 500005]);
});

test('a leader with another start time: the group is not the gate\'s', () => {
  assert.deepEqual(members({ starts: new Map([[ROOT, 'other']]) }), { members: [], left: 3 });
  assert.equal(members({ starts: new Map() }).members.length, 0, 'start not known');
});

test('with the leader gone, one member inside the gate\'s checkout proves the group', { skip: process.platform === 'win32' && 'asks the closing janitor, which is off on Windows' }, () => {
  const procs = tree.slice(1);
  assert.deepEqual(members({ procs, starts: new Map() }), { members: [], left: 2 });
  assert.equal(members({ procs, starts: new Map(), cwds: { 500003: '/work/wt-other' } }).members.length, 0);
  assert.deepEqual(pids(members({ procs, starts: new Map(), cwds: { 500005: '/work/wt/test' } })), [500003, 500004, 500005]);
});

test('spared: a protected port, another user, the janitor with its ancestors, a live gate with its tree', () => {
  assert.deepEqual(pids(members({ ports: { 500004: [6441] }, protectedPorts: [6441] })), [ROOT, 500003, 500005]);
  assert.deepEqual(pids(members({ procs: tree.map((p) => (p.pid === 500005 ? { ...p, uid: UID + 1 } : p)) })), [ROOT, 500003, 500004]);
  assert.deepEqual(pids(members({ selfPid: 500003 })), [500004, 500005], 'the janitor and the lane above it');
  assert.deepEqual(pids(members({ liveGatePids: [500003] })), [ROOT, 500005]);
});

// A state folder as a killed gate leaves it, and a fake process list its signals act on.
const scene = ({ ownerAlive = false, stubborn = [], rec = record(), lockStart } = {}) => {
  const stateDir = tmpDir();
  const env = { AGENTDESK_HOME: path.join(tmpDir(), 'desk') };
  const lock = (name, holder) => { fs.mkdirSync(path.join(stateDir, 'locks'), { recursive: true }); fs.writeFileSync(lockFile(name, path.join(stateDir, 'locks')), JSON.stringify({ space: pidSpace(), at: record().at, task: 'TASK-7', ...holder })); };
  lock('id-TASK-7', { pid: OWNER, ...(lockStart ? { procStart: lockStart } : {}) });
  lock('lane-full', { pid: OWNER });
  lock('id-TASK-8', { pid: 700001, task: 'TASK-8' });
  testRuns.register(stateDir, rec);
  fs.writeFileSync(path.join(stateDir, 'checks.json'), JSON.stringify({ 'TASK-7': { task: 'TASK-7', result: 'running', startedAt: '2026-11-15T12:00:00.000Z' } }));
  ml.ensureFile(env);
  fs.mkdirSync(ml.locksDir(env), { recursive: true });
  fs.writeFileSync(ml.infoPath(ml.locksDir(env)), JSON.stringify({ pid: OWNER, pgid: ROOT, project: 'temp', task: 'TASK-7' }));
  const live = new Map(tree.map((p) => [p.pid, p]));
  const sent = [];
  let clock = Date.parse('2026-11-15T12:05:00.000Z');
  const starts = { [ROOT]: 'r1' };
  const deps = {
    processes: () => [...live.values()],
    inspect: (list) => new Map(list.filter((pid) => live.has(pid) || (ownerAlive && pid === OWNER)).map((pid) => [pid, { start: pid === OWNER ? 'o1' : starts[pid] || `s${pid}` }])),
    alive: (pid) => live.has(pid) || (ownerAlive && pid === OWNER),
    cwdsOf: () => ({}),
    ports: () => ({}),
    signal: (pid, sig) => { sent.push([pid, sig]); if (sig === 'SIGKILL' || (sig === 'SIGTERM' && !stubborn.includes(pid))) live.delete(pid); },
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
  };
  const reap = (apply = true) => deadGates.reap({ stateDir, apply, env, deps, feedText: (gate) => `${gate.task} ${gate.closed}` });
  return { stateDir, env, sent, reap, locks: () => fs.readdirSync(path.join(stateDir, 'locks')).sort(), check: () => readJson(path.join(stateDir, 'checks.json'))['TASK-7'] };
};

test('a dead gate: tests closed, locks freed, run recorded as interrupted, one feed line, a second round does nothing', POSIX, async () => {
  const s = scene({ stubborn: [500003] });
  const [result] = await s.reap();
  assert.deepEqual([result.closed, result.marked], [4, true]);
  assert.deepEqual([...new Set(s.sent.map(([pid]) => pid))].sort(), [ROOT, 500003, 500004, 500005]);
  assert.ok(s.sent.some(([pid, sig]) => pid === 500003 && sig === 'SIGKILL'));
  assert.deepEqual(s.locks(), ['id-TASK-8.lock']);
  assert.deepEqual([s.check().result, s.check().interrupted, s.check().exitCode], ['stopped', 'killed', 5]);
  assert.deepEqual(ml.readInfo(ml.locksDir(s.env)), {});
  assert.equal(testRuns.list(s.stateDir).length, 0);
  assert.match(fs.readFileSync(path.join(s.stateDir, 'feed.jsonl'), 'utf8'), /^\{.*"ref":"TASK-7","text":"TASK-7 4".*\}\n$/);
  assert.deepEqual(await s.reap(), []);
});

test('a live gate is left alone', POSIX, async () => {
  const s = scene({ ownerAlive: true });
  assert.deepEqual(await s.reap(), []);
  assert.deepEqual(s.sent, []);
  assert.equal(s.check().result, 'running');
  assert.equal(s.locks().length, 3);
});

test('a live gate whose recorded start reads differently, and an old record without the C times, are not judged dead', POSIX, async () => {
  const { ownerStartC, rootStartC, ...old } = record({ ownerStart: 'mar. o1' });
  for (const rec of [record({ ownerStart: 'Tue o1 +09' }), old]) {
    const s = scene({ ownerAlive: true, rec });
    assert.deepEqual(await s.reap(), []);
    assert.equal(s.check().result, 'running');
    assert.equal(s.locks().length, 3);
  }
  const s = scene({ rec: old });
  const [result] = await s.reap();
  assert.equal(result.closed, 0, 'its leader cannot be proven without the C time');
});

test('a lock of the same pid with another start time is not the dead gate\'s', POSIX, async () => {
  const s = scene({ lockStart: 'another start' });
  await s.reap();
  assert.ok(s.locks().includes('id-TASK-7.lock'));
  assert.ok(!s.locks().includes('lane-full.lock'));
});

test('for real: a gate started in another language and time zone is left running', { ...POSIX, timeout: 120000 }, async () => {
  const p = makeProject({ withGit: true, config: { name: 'alive', gate: { lanes: { full: { command: 'node lane.js' } } } }, files: { 'lane.js': "setInterval(() => { if (require('fs').existsSync('.monitor/go')) process.exit(0); }, 30); setTimeout(() => process.exit(1), 90000);\n" } });
  const gate = startScript(p, 'verify.js', ['MAIN'], { env: { VERIFY_NO_PREFLIGHT: '1', VERIFY_NO_CAFFEINATE: '1', VERIFY_NO_CACHE: '1', LC_ALL: 'fr_FR.UTF-8', TZ: 'Asia/Tokyo' } });
  try {
    await waitFor(() => testRuns.list(p.stateDir).length, { timeoutMs: 30000, what: 'the lane to run' });
    const run = runScript(p, 'janitor.js', ['--apply'], { env: { LC_ALL: 'C', TZ: 'America/New_York' } });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.equal(readJson(path.join(p.stateDir, 'checks.json')).MAIN.result, 'running', run.stdout);
    assert.ok(fs.readdirSync(path.join(p.stateDir, 'locks')).includes('id-MAIN.lock'));
  } finally {
    fs.mkdirSync(path.join(p.root, '.monitor'), { recursive: true });
    fs.writeFileSync(path.join(p.root, '.monitor', 'go'), '');
  }
  const done = await gate.exited;
  assert.equal(done.status, 0, done.stdout + done.stderr);
});

test('a dry run only says what it would close', POSIX, async () => {
  const s = scene();
  const [result] = await s.reap(false);
  assert.equal(result.closing.length, 4);
  assert.deepEqual(s.sent, []);
  assert.equal(s.check().result, 'running');
  assert.equal(testRuns.list(s.stateDir).length, 1);
});

test('a newer run of the same id keeps its record and its lock', POSIX, async () => {
  const s = scene();
  fs.writeFileSync(path.join(s.stateDir, 'checks.json'), JSON.stringify({ 'TASK-7': { result: 'running', startedAt: '2026-11-15T12:03:00.000Z' } }));
  const [result] = await s.reap();
  assert.equal(result.marked, false);
  assert.equal(s.check().result, 'running');
});

test('for real: kill -9 of a gate, then `janitor --apply` ends its tests and records it', { ...POSIX, timeout: 120000 }, async () => {
  // the lane leaves a child of its own and one in a process group of its own, and says their pids
  const lane = "const { spawn } = require('child_process'); const fs = require('fs'); const idle = (detached) => spawn(process.execPath, ['-e', 'setTimeout(() => {}, 90000)'], { stdio: 'ignore', detached }).pid; fs.mkdirSync('.monitor', { recursive: true }); fs.writeFileSync('.monitor/pids', JSON.stringify([process.pid, idle(false), idle(true)])); setTimeout(() => {}, 90000);\n";
  const p = makeProject({ withGit: true, config: { name: 'dead', gate: { lanes: { full: { command: 'node lane.js' } } } }, files: { 'lane.js': lane } });
  const gate = startScript(p, 'verify.js', ['MAIN'], { env: { VERIFY_NO_PREFLIGHT: '1', VERIFY_NO_CAFFEINATE: '1', VERIFY_NO_CACHE: '1' } });
  const file = path.join(p.root, '.monitor', 'pids');
  await waitFor(() => fs.existsSync(file) && testRuns.list(p.stateDir).length, { timeoutMs: 30000, what: 'the lane to run' });
  const started = JSON.parse(fs.readFileSync(file, 'utf8'));
  const running = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  try {
    gate.child.kill('SIGKILL');
    await gate.exited;
    assert.ok(started.every(running), 'the tests outlive their gate');
    const run = runScript(p, 'janitor.js', ['--apply']);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    await waitFor(() => !started.some(running), { timeoutMs: 15000, what: 'the tests to end' });
    const check = readJson(path.join(p.stateDir, 'checks.json')).MAIN;
    assert.deepEqual([check.result, check.interrupted], ['stopped', 'killed'], run.stdout);
    assert.deepEqual(fs.readdirSync(path.join(p.stateDir, 'locks')).filter((name) => name.endsWith('.lock')), []);
    assert.deepEqual(ml.readInfo(ml.locksDir()), {});
  } finally {
    for (const pid of started.filter(running)) process.kill(pid, 'SIGKILL');
  }
});
