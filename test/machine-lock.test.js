// The machine lock (plugin/monitor/lib/machine-lock.js): one heavy run of any project at a time on this computer, on the system's lock.
// Every test has a home of its own (AGENTDESK_HOME in a temp folder), so none touches the account's real ~/.agentdesk lock.
// Holders are small node programs that take the lock and keep it until a file appears, or until they are killed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { tmpDir, waitFor, makeProject, startScript } = require('./helpers');

const MODULE = path.join(__dirname, '..', 'plugin', 'monitor', 'lib', 'machine-lock.js');
const ml = require(MODULE);
const MAC = process.platform === 'darwin';
const POSIX = process.platform !== 'win32';
const SLOW = { timeout: 60000 };

// Takes the lock as the environment says, prints one JSON line, then keeps it until <dir>/go (or the file GO names) exists. CHILDREN=1 starts children the
// way the gate does first (detached with log descriptors, a shell that leaves a background job, a shell command) and prints their pids.
const HOLDER = `
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const ml = require(${JSON.stringify(MODULE)});
const env = process.env;
const h = ml.take({ kind: env.KIND || 'gate', info: JSON.parse(env.INFO || '{}'), budgetMs: Number(env.BUDGET || 60000), pollMs: Number(env.POLL || 100), secondLevel: env.SECOND !== '0', platform: env.PLATFORM || undefined });
const out = { state: h.state, mech: h.mech, level: h.level, token: h.token, waitedMs: h.waitedMs, lines: h.lines, pid: process.pid, children: [] };
if (env.CHILDREN) {
  const log = fs.openSync(path.join(env.DIR, 'child.log'), 'a');
  const a = spawn('sleep', ['30'], { detached: true, stdio: ['ignore', log, log] });
  a.unref();
  const b = spawnSync('sh', ['-c', 'sleep 30 > /dev/null 2>&1 & echo $!'], { encoding: 'utf8' });
  const c = spawn('sleep 30', { shell: true, detached: true, stdio: 'ignore' });
  c.unref();
  out.children = [a.pid, Number(b.stdout.trim()), c.pid];
}
if (env.PGID) h.update({ pgid: Number(env.PGID) });
console.log(JSON.stringify(out));
const t = setInterval(() => { if (fs.existsSync(path.join(env.DIR, env.GO || 'go'))) { clearInterval(t); h.release(); process.exit(0); } }, 30);
`;

const setup = () => {
  const dir = tmpDir('machine-lock-');
  const home = path.join(dir, 'home');
  fs.writeFileSync(path.join(dir, 'holder.js'), HOLDER);
  return { dir, home, env: { AGENTDESK_HOME: home }, locks: path.join(home, 'locks') };
};
const started = new Set();
test.after(() => { for (const child of started) { try { child.kill('SIGKILL'); } catch { /* gone */ } } });
const holder = (ctx, env = {}) => {
  const child = spawn(process.execPath, [path.join(ctx.dir, 'holder.js')], { env: { ...process.env, ...ctx.env, DIR: ctx.dir, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  started.add(child);
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const exited = new Promise((resolve) => child.on('close', (status, signal) => { started.delete(child); resolve({ status, signal, output }); }));
  const result = async () => { await waitFor(() => output.includes('\n'), { timeoutMs: 30000, what: 'the holder to print its line' }); return JSON.parse(output.split('\n')[0]); };
  return { child, exited, result, output: () => output };
};
const go = (ctx) => fs.writeFileSync(path.join(ctx.dir, 'go'), '');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const killAll = (pids) => { for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } } };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// In this process, with a home of its own.
const takeHere = (ctx, options = {}) => ml.take({ pollMs: 100, budgetMs: 2000, ...options, env: { ...process.env, ...ctx.env, ...(options.env || {}) } });

for (const [label, mechEnv] of [['system lock', {}], ['fallback file lock', { AGENTDESK_MACHINE_LOCK_MECH: 'file' }]]) {
  test(`${label}: a second run waits and takes the lock when the first ends; after SIGKILL of the first it takes it within one poll`, { ...SLOW, skip: !POSIX }, async () => {
    const ctx = setup();
    Object.assign(ctx.env, mechEnv);
    const first = holder(ctx, { INFO: JSON.stringify({ project: 'one', task: 'MAIN' }) });
    const one = await first.result();
    assert.equal(one.state, 'held');
    assert.equal(one.mech, mechEnv.AGENTDESK_MACHINE_LOCK_MECH ? 'file' : ml.chooseMech());
    const second = holder(ctx, { INFO: JSON.stringify({ project: 'two', task: 'MAIN' }) });
    await pause(600);
    assert.equal(second.output(), '', 'it waits while the first holds the lock');
    go(ctx);
    const two = await second.result();
    assert.equal(two.state, 'held');
    assert.match(two.lines.join('\n'), /taken after \d+s of waiting/);
    await second.exited;
    await first.exited;

    const ctx2 = setup();
    Object.assign(ctx2.env, mechEnv);
    const third = holder(ctx2);
    await third.result();
    const fourth = holder(ctx2, { POLL: '200' });
    await pause(500);
    assert.equal(fourth.output(), '');
    const killedAt = Date.now();
    third.child.kill('SIGKILL');
    const four = await fourth.result();
    assert.equal(four.state, 'held');
    assert.ok(Date.now() - killedAt < 5000, `taken ${Date.now() - killedAt} ms after the kill`);
    go(ctx2);
    await fourth.exited;
  });
}

test('a test run leaves the free lock to a waiting gate; a gate does not, and a stale mark holds nobody back', { skip: !POSIX }, () => {
  const ctx = setup();
  takeHere(ctx).release(); // makes the lock folder
  const file = path.join(ctx.locks, `heavy.waiting-gate-${process.pid}.json`);
  const mark = (beatMs) => fs.writeFileSync(file, JSON.stringify({ pid: process.pid, project: 'one', task: 'TASK-1', kind: 'gate', at: new Date(beatMs).toISOString(), beatAt: new Date(beatMs).toISOString() }));
  const options = { kind: 'test', budgetMs: 500, secondLevel: false };

  mark(Date.now());
  const seen = [];
  const yielded = takeHere(ctx, { ...options, onWait: (view, { next }) => seen.push(next && next.task) });
  assert.equal(yielded.state, 'gave-up', 'it does not take the lock ahead of the gate');
  assert.deepEqual(seen, ['TASK-1']);
  yielded.release();

  const gate = takeHere(ctx, { budgetMs: 500 });
  assert.equal(gate.state, 'held');
  gate.release();

  mark(Date.now() - 60000);
  const run = takeHere(ctx, options);
  assert.equal(run.state, 'held');
  run.release();
});

test('a gate that waits for the load claims the next turn before it is at the lock, until it drops it', { skip: !POSIX }, () => {
  const ctx = setup();
  takeHere(ctx).release(); // makes the lock folder
  const file = path.join(ctx.locks, `heavy.waiting-gate-${process.pid}.json`);
  const turn = ml.claimTurn({ info: { task: 'TASK-1' }, env: ctx.env });
  turn.beat();
  const run = takeHere(ctx, { kind: 'test', budgetMs: 500, secondLevel: false });
  assert.equal(run.state, 'gave-up');
  run.release();
  turn.drop();
  assert.ok(!fs.existsSync(file));
});

test('a gate marks that it waits and removes the mark once it has the lock', { ...SLOW, skip: !POSIX }, async () => {
  const ctx = setup();
  const first = holder(ctx);
  await first.result();
  const second = holder(ctx);
  const file = path.join(ctx.locks, `heavy.waiting-gate-${second.child.pid}.json`);
  await waitFor(() => fs.existsSync(file), { timeoutMs: 30000, what: 'the mark of the waiting gate' });
  go(ctx);
  assert.equal((await second.result()).state, 'held');
  assert.ok(!fs.existsSync(file));
  await second.exited;
  await first.exited;
});

test('the lock file stays, with the same inode, after take, release and a killed holder; a file made again is taken again', { ...SLOW, skip: !MAC }, async () => {
  const ctx = setup();
  const file = ml.lockPath(ctx.locks);
  const a = takeHere(ctx);
  const ino = fs.statSync(file).ino;
  a.release();
  assert.equal(fs.statSync(file).ino, ino);
  const killed = holder(ctx);
  await killed.result();
  killed.child.kill('SIGKILL');
  await killed.exited;
  assert.equal(fs.statSync(file).ino, ino, 'never deleted or rewritten');
  // somebody removes the file between the open and the check: the lock on the old file keeps nobody out, so it is taken again
  const realOpen = fs.openSync;
  let raced = false;
  fs.openSync = function racedOpen(target, ...rest) {
    const fd = realOpen.call(this, target, ...rest);
    if (!raced && target === file) { raced = true; fs.unlinkSync(file); fs.writeFileSync(file, '', { mode: 0o600 }); }
    return fd;
  };
  let b;
  try { b = takeHere(ctx); } finally { fs.openSync = realOpen; }
  assert.equal(raced, true);
  assert.equal(b.state, 'held');
  assert.equal(fs.fstatSync(b.fd).ino, fs.statSync(file).ino, 'the lock is on the file that is there now');
  b.release();
});

test('a holder that started children like the gate does is killed: the lock is free while the children live', { ...SLOW, skip: !POSIX }, async () => {
  const ctx = setup();
  const first = holder(ctx, { CHILDREN: '1' });
  const { children } = await first.result();
  try {
    assert.equal(children.length, 3);
    first.child.kill('SIGKILL');
    await first.exited;
    for (const pid of children) assert.ok(alive(pid), `child ${pid} still runs`);
    const second = takeHere(ctx, { budgetMs: 3000 });
    assert.equal(second.state, 'held', 'no child kept the lock');
    second.release();
  } finally { killAll(children); }
});

test('self-test: with the flag removed the module says there is no system lock and uses the file lock', { skip: !MAC }, () => {
  const ctx = setup();
  const got = takeHere(ctx, { exlockFlag: 0 });
  assert.equal(got.state, 'held');
  assert.equal(got.mech, 'file');
  assert.match(got.lines.join('\n'), /did not keep a second open out \(self-test\), so the file lock is used/);
  got.release();
});

test('holder file: written after take, {} after release; a dead pid gives "holder unknown"; exclusion holds without it', { ...SLOW, skip: !POSIX }, async () => {
  const ctx = setup();
  const a = takeHere(ctx, { info: { project: 'teampulse', task: 'MAIN', lane: 'full', expectedSeconds: 300 } });
  const info = ml.readInfo(ctx.locks);
  assert.equal(info.pid, process.pid);
  assert.equal(info.project, 'teampulse');
  assert.equal(info.token, a.token);
  assert.equal(info.mech, a.mech);
  a.release();
  assert.deepEqual(ml.readInfo(ctx.locks), {});

  const first = holder(ctx, { INFO: JSON.stringify({ project: 'teampulse', task: 'MAIN' }) });
  const one = await first.result();
  const seen = [];
  const behind = (env) => takeHere(ctx, { budgetMs: 600, secondLevel: false, onWait: (view) => seen.push(view), ...(env ? { env } : {}) });
  const known = behind();
  assert.equal(known.state, 'gave-up');
  assert.equal(seen[0].project, 'teampulse');
  assert.equal(seen[0].task, 'MAIN');
  const file = ml.infoPath(ctx.locks);
  for (const [what, write] of [
    ['a dead pid', () => fs.writeFileSync(file, JSON.stringify({ pid: 999999, project: 'gone' }))],
    ['no file', () => fs.rmSync(file)],
    ['garbage', () => fs.writeFileSync(file, '{not json')],
    ['a forged holder naming a live pid', () => fs.writeFileSync(file, JSON.stringify({ pid: process.pid, project: 'forged', at: new Date().toISOString(), maxSeconds: 3600 }))],
  ]) {
    write();
    seen.length = 0;
    const got = behind();
    assert.equal(got.state, 'gave-up', `${what}: the lock still keeps it out`);
    if (what !== 'a forged holder naming a live pid') assert.equal(seen[0], null, `${what}: holder unknown`);
  }
  go(ctx);
  await first.exited;
  assert.ok(one.token);
});

test('give-up: a budget of 1 s behind a live holder runs and says so; a holder past its cap is given up at once; a gap between polls uses no budget', { ...SLOW, skip: !POSIX }, async () => {
  const ctx = setup();
  const first = holder(ctx, { INFO: JSON.stringify({ project: 'one', task: 'MAIN', maxSeconds: 3600 }) });
  await first.result();
  const budget = takeHere(ctx, { budgetMs: 1000, secondLevel: false });
  assert.equal(budget.state, 'gave-up');
  assert.equal(budget.gaveUp.reason, 'budget');
  assert.match(budget.lines.join('\n'), /gave up waiting for one \(MAIN\)/);
  assert.deepEqual(budget.laneEnv, { AGENTDESK_MACHINE_LOCK: 'off' });
  // a closed lid: every sleep jumps the clock by a minute, yet each step counts at most twice the poll interval
  let clock = Date.now();
  let polls = 0;
  const lid = takeHere(ctx, { budgetMs: 2000, pollMs: 100, secondLevel: false, now: () => clock, sleep: () => { polls += 1; clock += 60000; } });
  assert.equal(lid.state, 'gave-up');
  assert.ok(polls >= 9, `${polls} polls before giving up`);
  go(ctx);
  await first.exited;

  const ctx2 = setup();
  const hung = holder(ctx2, { INFO: JSON.stringify({ project: 'hung', task: 'MAIN', maxSeconds: 1 }) });
  await hung.result();
  await pause(1200);
  const at = Date.now();
  const capped = takeHere(ctx2, { budgetMs: 30000, secondLevel: false });
  assert.equal(capped.state, 'gave-up');
  assert.equal(capped.gaveUp.reason, 'past-cap');
  assert.ok(Date.now() - at < 2000, 'at once');
  go(ctx2);
  await hung.exited;
});

// TASK-672 (audit P4-F10): a full gate holds the lock 10 minutes into its 60-minute cap, the machine sleeps 2 hours; on wake a waiter saw
// it past its cap, gave up and ran beside it. The time both slept is no time the holder held past its cap.
test('a holder is not past its cap by the time the machine slept while the waiter waited', { ...SLOW, skip: !POSIX }, async () => {
  const ctx = setup();
  const first = holder(ctx, { INFO: JSON.stringify({ project: 'one', task: 'MAIN', maxSeconds: 3600 }) });
  await first.result();
  let clock = Date.now();
  let polls = 0;
  const woke = takeHere(ctx, { budgetMs: 1000, pollMs: 100, secondLevel: false, now: () => clock, sleep: () => { polls += 1; clock += polls === 1 ? 2 * 3600 * 1000 : 100; } });
  assert.equal(woke.state, 'gave-up');
  assert.equal(woke.gaveUp.reason, 'budget', 'not past its cap: it slept as long as the waiter');
  go(ctx);
  await first.exited;
});

test('second-level lock: two runs that gave up on a hung holder do not run together', { ...SLOW, skip: !POSIX }, async () => {
  const ctx = setup();
  const hung = holder(ctx, { INFO: JSON.stringify({ project: 'hung', task: 'MAIN', maxSeconds: 1 }) });
  await hung.result();
  await pause(1200);
  const b = holder(ctx, { BUDGET: '30000' });
  const one = await b.result();
  assert.equal(one.state, 'gave-up');
  assert.equal(one.level, 1, 'it holds the second-level lock');
  const c = holder(ctx, { BUDGET: '30000' });
  await pause(800);
  assert.equal(c.output(), '', 'the second one waits for the first on the second level');
  fs.writeFileSync(path.join(ctx.dir, 'go'), '');
  const two = await c.result();
  assert.equal(two.level, 1);
  await Promise.all([hung.exited, b.exited, c.exited]);
});

test('token: the right token of a live holder skips the wait; a wrong, missing or dead holder\'s token waits', { ...SLOW, skip: !POSIX }, async () => {
  for (const mechEnv of [{}, { AGENTDESK_MACHINE_LOCK_MECH: 'file' }]) {
    const ctx = setup();
    Object.assign(ctx.env, mechEnv);
    const first = holder(ctx);
    const { token } = await first.result();
    const right = takeHere(ctx, { env: { AGENTDESK_MACHINE_LOCK_TOKEN: token } });
    assert.equal(right.state, 'reentered');
    assert.deepEqual(right.laneEnv, { AGENTDESK_MACHINE_LOCK_TOKEN: token });
    for (const wrong of ['not-the-token', '']) assert.equal(takeHere(ctx, { budgetMs: 400, secondLevel: false, env: { AGENTDESK_MACHINE_LOCK_TOKEN: wrong } }).state, 'gave-up');
    first.child.kill('SIGKILL');
    await first.exited;
    const dead = takeHere(ctx, { env: { AGENTDESK_MACHINE_LOCK_TOKEN: token } });
    assert.equal(dead.state, 'held', 'the token of a dead holder is not trusted: it takes the lock as anyone would');
    dead.release();
  }
});

test('a lock folder others can write, a link as the lock file, or a file that is missing and cannot be made: runs without the lock and says so', { skip: !POSIX || process.getuid?.() === 0 }, () => {
  const open = setup();
  fs.mkdirSync(open.locks, { recursive: true });
  fs.chmodSync(open.locks, 0o777);
  const loose = takeHere(open);
  assert.equal(loose.state, 'none');
  assert.match(loose.lines[0], /could be written by another user; this run and others do not wait for each other/);
  assert.deepEqual(loose.laneEnv, { AGENTDESK_MACHINE_LOCK: 'off' });

  const link = setup();
  fs.mkdirSync(link.locks, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(link.dir, 'elsewhere'), '');
  fs.symlinkSync(path.join(link.dir, 'elsewhere'), ml.lockPath(link.locks));
  const linked = takeHere(link);
  assert.equal(linked.state, 'none');
  assert.match(linked.lines[0], /is a link/);

  const shut = setup();
  fs.mkdirSync(shut.locks, { recursive: true, mode: 0o700 });
  fs.chmodSync(shut.locks, 0o500);
  try {
    const none = takeHere(shut);
    assert.equal(none.state, 'none');
    assert.equal(none.missing, true);
    assert.match(none.lines[0], /the lock file is missing and cannot be created/);
  } finally { fs.chmodSync(shut.locks, 0o700); }
});

test('AGENTDESK_MACHINE_LOCK=off skips the lock and says so', () => {
  const ctx = setup();
  const off = takeHere(ctx, { env: { AGENTDESK_MACHINE_LOCK: 'off' } });
  assert.equal(off.state, 'off');
  assert.match(off.lines[0], /skipped \(AGENTDESK_MACHINE_LOCK=off\)/);
  assert.equal(fs.existsSync(ctx.locks), false, 'nothing made');
});

test('the orphan check: a test group left by a gate that was killed outright is waited for, holding the lock', { skip: !POSIX }, () => {
  let clock = 0;
  const said = [];
  let groupLives = 3;
  const line = ml.orphanWait({ pid: 999999, pgid: 4242, project: 'teampulse', task: 'MAIN', at: new Date().toISOString(), maxSeconds: 3600 }, {
    now: () => clock, sleep: (ms) => { clock += ms; groupLives -= 1; }, say: (text) => said.push(text), alive: () => false,
    kill: () => { if (groupLives <= 0) throw Object.assign(new Error('gone'), { code: 'ESRCH' }); },
  });
  assert.match(said[0], /test group 4242 of teampulse \(MAIN\) still runs after its gate ended: waiting up to 120s/);
  assert.match(line, /waited 3s for the test group 4242/);
  assert.equal(ml.orphanWait({ pid: 1, pgid: 4242, at: new Date(0).toISOString(), maxSeconds: 1 }, { now: Date.now, sleep: () => {}, say: () => {}, kill: () => {}, alive: () => false }), '', 'past its cap: skipped');
});

test('platform: macOS uses the system lock; Linux and Windows stay on the file lock until a run on them proved theirs', () => {
  assert.equal(ml.chooseMech('darwin', {}), 'darwin');
  assert.equal(ml.chooseMech('linux', {}), 'file');
  assert.equal(ml.chooseMech('win32', {}), 'file');
  assert.equal(ml.chooseMech('linux', { AGENTDESK_MACHINE_LOCK_MECH: 'kernel' }), 'flock');
  assert.equal(ml.chooseMech('win32', { AGENTDESK_MACHINE_LOCK_MECH: 'kernel' }), 'win32');
  assert.equal(ml.chooseMech('darwin', { AGENTDESK_MACHINE_LOCK_MECH: 'file' }), 'file');
  assert.equal(ml.UV_FS_O_EXLOCK_WIN, 0x10000000, 'libuv include/uv/win.h');
  assert.equal(ml.O_EXLOCK_DARWIN, 0x20);
});

// ---- TASK-453: the review of the machine lock
const ROOT_USER = process.getuid?.() === 0;

test('a holder that cannot write its holder file gives its runs AGENTDESK_MACHINE_LOCK=off, not a token they cannot check, and says so', { skip: !POSIX }, () => {
  const ctx = setup();
  fs.mkdirSync(path.join(ml.infoPath(ctx.locks), 'in-the-way'), { recursive: true }); // neither a rename nor a write in place can land
  const got = takeHere(ctx);
  try {
    assert.equal(got.state, 'held');
    assert.equal(got.wrote, false);
    assert.deepEqual(got.laneEnv, { AGENTDESK_MACHINE_LOCK: 'off' });
    assert.match(got.lines.join('\n'), /the holder file cannot be written here \(a sandbox\?\): others see "holder unknown", and the runs inside this one take no machine lock/);
  } finally { got.release(); }
});

test('ensureFile makes both levels and their holder files; a holder in a folder it cannot write still names itself in place', { skip: !POSIX || ROOT_USER }, () => {
  const ctx = setup();
  const notYet = ml.ensureFile(ctx.env);
  assert.deepEqual([notYet.ok, fs.existsSync(ctx.home)], [false, false], 'no AgentDesk folder of its own: the monitor\'s start writes nothing there');
  fs.mkdirSync(ctx.home, { mode: 0o700 });
  assert.equal(ml.ensureFile(ctx.env).ok, true);
  for (const level of [0, 1]) {
    assert.ok(fs.statSync(ml.lockPath(ctx.locks, level)).isFile(), `level ${level} lock file`);
    assert.deepEqual(fs.readFileSync(ml.infoPath(ctx.locks, level), 'utf8'), '', `level ${level} holder file, empty`);
  }
  if (!MAC) return; // the file lock must make a file in the folder (see the next test)
  fs.chmodSync(ctx.locks, 0o500);
  let got;
  try {
    got = takeHere(ctx, { info: { project: 'sandboxed', task: 'MAIN' } });
    assert.equal(got.state, 'held');
    assert.equal(got.wrote, true, 'written in place');
    assert.equal(ml.readInfo(ctx.locks).project, 'sandboxed');
    assert.deepEqual(got.laneEnv, { AGENTDESK_MACHINE_LOCK_TOKEN: got.token });
  } finally { got?.release(); fs.chmodSync(ctx.locks, 0o700); }
  assert.deepEqual(ml.readInfo(ctx.locks), {}, 'cleared on release');
});

test('the file lock in a folder it cannot write runs at once and says so, instead of waiting for nobody', { skip: !POSIX || ROOT_USER }, () => {
  const ctx = setup();
  fs.mkdirSync(ctx.home, { mode: 0o700 });
  ml.ensureFile(ctx.env);
  fs.chmodSync(ctx.locks, 0o500);
  try {
    const at = Date.now();
    const got = takeHere(ctx, { budgetMs: 30000, env: { AGENTDESK_MACHINE_LOCK_MECH: 'file' } });
    assert.ok(Date.now() - at < 2000, `at once, not after the budget (${Date.now() - at} ms)`);
    assert.equal(got.state, 'none');
    assert.deepEqual(got.laneEnv, { AGENTDESK_MACHINE_LOCK: 'off' });
    assert.match(got.lines.join('\n'), /not taken, the file lock cannot be made \((EACCES|EPERM)\); this run starts at once/);
  } finally { fs.chmodSync(ctx.locks, 0o700); }
});

test('a run that gave up and cannot take the second level says that it runs without any lock', { ...SLOW, skip: !POSIX }, async () => {
  const ctx = setup();
  const hung = holder(ctx, { INFO: JSON.stringify({ project: 'hung', task: 'MAIN', maxSeconds: 1 }) });
  await hung.result();
  await pause(1200);
  fs.writeFileSync(path.join(ctx.dir, 'elsewhere'), '');
  fs.symlinkSync(path.join(ctx.dir, 'elsewhere'), ml.lockPath(ctx.locks, 1));
  const got = takeHere(ctx, { budgetMs: 30000 });
  assert.equal(got.state, 'gave-up');
  assert.deepEqual(got.laneEnv, { AGENTDESK_MACHINE_LOCK: 'off' });
  assert.match(got.lines.join('\n'), /the lock file is a link, so this run starts without any machine lock/);
  go(ctx);
  await hung.exited;
});

test('AGENTDESK_MACHINE_LOCK_MECH=file beside a holder of the system lock warns and leaves that holder\'s file as it is', { ...SLOW, skip: !MAC }, async () => {
  const ctx = setup();
  const first = holder(ctx, { INFO: JSON.stringify({ project: 'kernel-holder', task: 'MAIN' }) });
  const one = await first.result();
  assert.equal(one.mech, 'darwin');
  const got = takeHere(ctx, { env: { AGENTDESK_MACHINE_LOCK_MECH: 'file' } });
  try {
    assert.equal(got.state, 'held');
    assert.equal(got.mech, 'file');
    const said = got.lines.join('\n');
    assert.match(said, /AGENTDESK_MACHINE_LOCK_MECH=file: this run takes the file lock, which does not keep out the runs that take the system lock/);
    assert.match(said, /kernel-holder \(MAIN\).* holds the darwin lock and this run the file lock: they do not keep each other out, and its holder file is left as it is/);
    const info = ml.readInfo(ctx.locks);
    assert.equal(info.token, one.token, 'the holder file still names the holder');
    assert.equal(info.pid, one.pid);
    assert.deepEqual(got.laneEnv, { AGENTDESK_MACHINE_LOCK: 'off' });
  } finally { got.release(); }
  assert.equal(ml.readInfo(ctx.locks).token, one.token, 'the release leaves it too');
  go(ctx);
  await first.exited;
});

test('an AGENTDESK_HOME that homeOf refuses is said, not silently replaced by the account\'s home', () => {
  const said = /AGENTDESK_HOME is not used \(not an absolute path, or inside the project or the current folder\): the lock is the one in ~\/\.agentdesk/;
  assert.match(ml.homeNote({ AGENTDESK_HOME: 'relative/home' }), said);
  assert.match(ml.homeNote({ AGENTDESK_HOME: path.join(process.cwd(), 'inside') }), said);
  assert.equal(ml.homeNote({ AGENTDESK_HOME: setup().home }), '');
  assert.equal(ml.homeNote({}), '');
  const ctx = setup();
  const got = takeHere(ctx);
  got.release();
  assert.ok(!got.lines.some((line) => said.test(line)), 'a home outside the project says nothing');
});

test('the tests of the lock pass when the npm test they run under hands them AGENTDESK_MACHINE_LOCK=off or a token (a sandboxed run)', { ...SLOW, timeout: 120000, skip: !POSIX }, () => {
  const env = { ...process.env, AGENTDESK_MACHINE_LOCK: 'off', AGENTDESK_MACHINE_LOCK_TOKEN: 'from-the-outer-run' };
  delete env.NODE_TEST_CONTEXT; // set by the run this test is part of
  const pattern = '^(token: the right token|a second full run waits|holder file: written after take)';
  const out = require('child_process').spawnSync(process.execPath, ['--test', '--test-reporter=tap', `--test-name-pattern=${pattern}`, 'test/machine-lock.test.js', 'test/test-lock.test.js'], { cwd: path.join(__dirname, '..'), env, encoding: 'utf8', timeout: 110000 });
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.match(out.stdout, /^# pass 3$/m, out.stdout);
  assert.match(out.stdout, /^# fail 0$/m);
});

// The Linux lock is a `flock` helper that waits in the kernel and keeps the lock through the `cat` it starts. Linux runs the real
// `flock`; macOS has none, so this file puts one of its own on PATH that does the same, in perl.
const FLOCK = `#!/usr/bin/perl
use Fcntl qw(:flock F_SETFD);
$^F = 1000;
shift;
my $file = shift;
open(my $lock, '>>', $file) or die;
flock($lock, LOCK_EX) or die;
fcntl($lock, F_SETFD, 0);
system(@ARGV);
`;
const flockSetup = () => {
  const ctx = setup();
  Object.assign(ctx.env, { PLATFORM: 'linux', AGENTDESK_MACHINE_LOCK_MECH: 'kernel', SECOND: '0', TMPDIR: ctx.dir });
  if (MAC) {
    fs.writeFileSync(path.join(ctx.dir, 'flock'), FLOCK, { mode: 0o755 });
    ctx.env.PATH = `${ctx.dir}${path.delimiter}${process.env.PATH}`;
  }
  return ctx;
};
// The folder of a run's helper is in its temp folder while it waits or holds.
const helpers = (ctx) => fs.readdirSync(ctx.dir).filter((name) => name.startsWith('agentdesk-flock-'));
const CAN_FLOCK = MAC || (process.platform === 'linux' && !spawnSync('flock', ['--help']).error);
const gateMark = (ctx, pid) => path.join(ctx.locks, `heavy.waiting-gate-${pid}.json`);

for (const [label, poll, isFreedFirst] of [
  ['its helper, still queued, is ended', '100', false],
  ['the lock its helper already got is let go', '5000', true],
]) {
  test(`flock: a waiting test run stands aside for a gate: ${label}`, { ...SLOW, skip: !CAN_FLOCK }, async () => {
    const ctx = flockSetup();
    const first = holder(ctx, { GO: 'go-first' });
    assert.equal((await first.result()).mech, 'flock');
    const before = helpers(ctx);
    const run = holder(ctx, { KIND: 'test', POLL: poll });
    await waitFor(() => helpers(ctx).length > before.length, { timeoutMs: 30000, what: 'the helper of the test run' });
    await pause(500); // the helper is queued on the lock
    const release = () => fs.writeFileSync(path.join(ctx.dir, 'go-first'), '');
    if (isFreedFirst) {
      const [name] = helpers(ctx).filter((entry) => !before.includes(entry));
      release();
      // the run sleeps its long poll while its helper takes the free lock
      await waitFor(() => fs.readFileSync(path.join(ctx.dir, name, 'out'), 'utf8').includes('held'), { what: 'the helper to hold the lock' });
    }
    const gate = holder(ctx, { BUDGET: '12000', GO: 'go-gate' });
    if (!isFreedFirst) {
      await waitFor(() => fs.existsSync(gateMark(ctx, gate.child.pid)), { timeoutMs: 30000, what: 'the mark of the waiting gate' });
      await pause(500); // several polls of the test run
      release();
    }
    assert.equal((await gate.result()).state, 'held', 'the gate gets the lock');
    assert.equal(run.output(), '', 'the test run waits behind it');
    fs.writeFileSync(path.join(ctx.dir, 'go-gate'), '');
    assert.equal((await run.result()).state, 'held');
    go(ctx);
    await Promise.all([first.exited, gate.exited, run.exited]);
  });
}

// TASK-676: the claim counts awake time, as the other waits do (TASK-672)
test('the claim\'s time is the time the machine was awake: a sleep counts as one turn', () => {
  let clock = 1000;
  const claimed = ml.awakeClock({ now: () => clock, maxStepMs: 5000 });
  clock += 1000;
  assert.equal(claimed(), 1000);
  clock += 2 * 3600 * 1000;
  assert.equal(claimed(), 6000);
  clock -= 60000;
  assert.equal(claimed(), 6000, 'a clock set back counts nothing');
});

test('a full gate claims the next turn while it waits for the load: not while the load guard holds it, nor after 10 minutes', { timeout: 150000, skip: !POSIX }, async (t) => {
  const ctx = setup();
  const lane = { command: 'node -e 0', machineLock: true };
  const project = makeProject({ withGit: true, config: { name: 'claim', gate: { lanes: { full: lane, fast: lane } } } });
  // the gate's clock jumps 11 minutes ahead (a sleep) from the moment this file is there; the claim lasts 30 s here, not 10 minutes
  const later = path.join(ctx.dir, 'later');
  const clock = path.join(ctx.dir, 'clock.js');
  fs.writeFileSync(clock, `const fs = require('fs');\nconst real = Date.now;\nDate.now = () => real() + (fs.existsSync(${JSON.stringify(later)}) ? 11 * 60000 : 0);\nrequire(${JSON.stringify(MODULE)}).CLAIM_MS = 30000;\n`);
  const gate = startScript(project, 'verify.js', ['TASK-7'], { env: {
    ...ctx.env, NODE_OPTIONS: `--require ${JSON.stringify(clock)}`, VERIFY_NO_PREFLIGHT: '1', VERIFY_NO_CAFFEINATE: '1', VERIFY_NO_CACHE: '1',
    VERIFY_LOAD_MAX: '0.0001', VERIFY_LOAD_WAIT_S: '3600', VERIFY_LOAD_POLL_S: '1',
  } });
  t.after(async () => { gate.child.kill('SIGKILL'); await gate.exited; });
  const claimed = () => fs.existsSync(gateMark(ctx, gate.child.pid));
  const staysUnclaimed = async () => { for (let i = 0; i < 10; i += 1) { await pause(200); assert.equal(claimed(), false, 'still no claim'); } };
  await waitFor(claimed, { timeoutMs: 30000, what: 'the claim during the load wait' });

  const guard = path.join(project.stateDir, 'load-guard.json');
  fs.mkdirSync(project.stateDir, { recursive: true });
  const hold = () => fs.writeFileSync(guard, JSON.stringify({ active: true, updatedAt: new Date().toISOString() }));
  hold();
  const beat = setInterval(hold, 200);
  t.after(() => clearInterval(beat));
  await waitFor(() => !claimed(), { what: 'no claim while the guard holds the gate' });
  await staysUnclaimed();
  clearInterval(beat);
  fs.rmSync(guard);
  await waitFor(claimed, { what: 'the claim again' });

  fs.writeFileSync(later, '');
  for (let i = 0; i < 10; i += 1) { await pause(200); assert.equal(claimed(), true, 'a sleep does not end the claim'); }
  await waitFor(() => !claimed(), { timeoutMs: 60000, what: 'no claim after its awake time' });
  await staysUnclaimed();
  assert.equal(gate.child.exitCode, null, 'the gate still waits for the load');
});
