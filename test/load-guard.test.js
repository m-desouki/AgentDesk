// The automatic intervention in danger (lib/load-guard.js) and the record of test runs it acts on (lib/test-runs.js).
// The fakes stand in for ps and signals; the last test pauses and resumes a process group this test started itself, in a throwaway
// project. Nothing else on the machine is ever signalled.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { createGuard, readGuard, healIfStale, validRequeue, guardFile, STALE_MS } = require('../plugin/monitor/lib/load-guard');
const testRuns = require('../plugin/monitor/lib/test-runs');

const BASE = process.env.AGENTDESK_TEST_TMP || path.join(os.tmpdir(), 'agentdesk-load-guard');
const tempDir = () => { fs.mkdirSync(BASE, { recursive: true }); return fs.mkdtempSync(path.join(BASE, 'g-')); };
const PROJECT = '/work/project';
const START = 'Sat Dec 26 10:00:00 2026';

// A fake machine: processes { pid, ppid, cpu, command, cwd, start }, and a log of every signal and priority change.
const fakeMachine = (procs) => {
  const calls = [];
  return {
    calls,
    procs,
    deps: (stateDir) => ({
      list: () => testRuns.list(stateDir),
      starts: (pids) => new Map(pids.filter((pid) => procs.some((p) => p.pid === pid)).map((pid) => [pid, procs.find((p) => p.pid === pid).start])),
      processes: () => procs,
      cwdOf: (pid) => procs.find((p) => p.pid === pid)?.cwd || '',
      inProject: (proc) => proc.cwd === PROJECT || proc.cwd.startsWith(`${PROJECT}/`) || proc.command.includes(`${PROJECT}/`),
      signal: (pid, sig) => calls.push(`${sig} ${pid}`),
      priority: (pids, background) => { calls.push(`${background ? 'bg' : 'fg'} ${pids.join(',')}`); return { ok: true }; },
      feed: (kind, text) => calls.push(`feed ${text}`),
      translate: (_language, key, vars) => `${key} ${JSON.stringify(vars)}`,
      spawnGate: ({ task, target }) => calls.push(`spawn ${task} ${target}`),
      alive: (pid) => procs.some((p) => p.pid === pid),
      selfPids: new Set([1]),
    }),
  };
};

const gateTree = (owner, root, task, cpu = 50) => [
  { pid: owner, ppid: 900, cpu: 0, command: `node /plugin/monitor/verify.js ${task} ${PROJECT}-wt/${task}`, cwd: PROJECT, start: START },
  { pid: root, ppid: owner, cpu: cpu / 2, command: 'npm run verify', cwd: `${PROJECT}-wt`, start: START },
  { pid: root + 1, ppid: root, cpu: cpu / 2, command: 'node --test', cwd: `${PROJECT}-wt`, start: START },
];
const record = (stateDir, kind, task, owner, root) => testRuns.register(stateDir, { kind, task, owner, ownerStart: START, root, rootStart: START, group: true, target: `${PROJECT}-wt/${task}` });

// drive the guard: one reading every 5 s
const drive = (guard, readings) => { let view; for (const [second, one] of readings) view = guard.tick({ one, cores: 10, at: second * 1000 }); return view; };
const steady = (from, to, one) => { const out = []; for (let s = from; s <= to; s += 5) out.push([s, one]); return out; };

test('steps: nothing before 20 s above 3n; then background priority, pause at +2 min, stop the heaviest TASK gate at +5 min; leaving undoes all', () => {
  const dir = tempDir();
  const m = fakeMachine([{ pid: 900, ppid: 1, cpu: 0, command: 'claude', cwd: PROJECT, start: START }, ...gateTree(100, 101, 'TASK-7', 20), ...gateTree(200, 201, 'TASK-8', 90)]);
  record(dir, 'gate', 'TASK-7', 100, 101);
  record(dir, 'gate', 'TASK-8', 200, 201);
  const guard = createGuard({ stateDir: dir, deps: m.deps(dir) });

  let view = drive(guard, steady(0, 15, 40));
  assert.equal(view.guard.active, false);
  assert.equal(view.level, 'high');
  assert.deepEqual(m.calls, []);

  view = drive(guard, [[20, 40]]);
  assert.equal(view.level, 'danger');
  assert.deepEqual(view.guard.step, 1);
  assert.deepEqual(m.calls.filter((c) => c.startsWith('bg')), ['bg 101,102', 'bg 201,202']);
  assert.ok(m.calls.some((c) => c.startsWith('feed lguard.feed.step1')));
  assert.equal(m.calls.some((c) => c.startsWith('SIGSTOP')), false);
  assert.equal(readGuard(dir, 20000 + 1000).active, true, 'agents, gates and test runs are held from step 1');

  drive(guard, steady(25, 135, 40));
  assert.equal(m.calls.some((c) => c.startsWith('SIGSTOP')), false, 'no pause before 2 min');
  drive(guard, [[140, 40]]);
  assert.deepEqual(m.calls.filter((c) => c.startsWith('SIGSTOP')), ['SIGSTOP 101', 'SIGSTOP 102', 'SIGSTOP 201', 'SIGSTOP 202']);
  assert.ok(testRuns.isPaused(path.join(testRuns.dirOf(dir), 'gate-101.json')));

  drive(guard, steady(145, 315, 40));
  assert.equal(m.calls.some((c) => c.startsWith('SIGTERM')), false, 'no stop before 5 min');
  drive(guard, [[320, 40]]);
  // TASK-8 weighed more when it was paused: it is resumed so it can end cleanly, then its verify.js gets SIGTERM
  assert.deepEqual(m.calls.filter((c) => /^SIG(TERM|CONT)/.test(c)), ['SIGCONT 201', 'SIGCONT 202', 'SIGTERM 200']);
  assert.ok(m.calls.some((c) => c === 'feed lguard.feed.step3 {"load":"40.0","id":"TASK-8"}'));

  m.calls.length = 0;
  drive(guard, steady(325, 440, 20));
  view = drive(guard, [[445, 20]]);
  assert.equal(view.guard.active, false);
  assert.deepEqual(m.calls.filter((c) => /^(SIGCONT|fg|spawn)/.test(c)), ['SIGCONT 101', 'SIGCONT 102', 'fg 101,102', 'fg 201,202', `spawn TASK-8 ${PROJECT}-wt/TASK-8`]);
  assert.ok(m.calls.some((c) => c.startsWith('feed lguard.feed.leaveGates')));
  assert.equal(testRuns.isPaused(path.join(testRuns.dirOf(dir), 'gate-101.json')), false);
  assert.equal(readGuard(dir, 446000).active, false);
});

test('never touched: a MAIN gate, a run whose start time differs (reused pid), a run outside the project, the agent above a test run', () => {
  const dir = tempDir();
  const outside = gateTree(300, 301, 'TASK-9').map((p) => ({ ...p, cwd: '/other/project', command: p.command.replaceAll(PROJECT, '/other/project') }));
  const reused = gateTree(400, 401, 'TASK-10').map((p) => (p.pid === 401 ? { ...p, start: 'Sat Dec 26 11:11:11 2026' } : p));
  const agent = { pid: 500, ppid: 1, cpu: 0, command: 'claude', cwd: PROJECT, start: START };
  const npmTest = [{ pid: 501, ppid: 500, cpu: 30, command: 'node scripts/test.js', cwd: PROJECT, start: START }, { pid: 502, ppid: 501, cpu: 30, command: 'node --test', cwd: PROJECT, start: START }];
  const m = fakeMachine([...gateTree(100, 101, 'MAIN'), ...outside, ...reused, agent, ...npmTest]);
  record(dir, 'gate', 'MAIN', 100, 101);
  record(dir, 'gate', 'TASK-9', 300, 301);
  record(dir, 'gate', 'TASK-10', 400, 401);
  testRuns.register(dir, { kind: 'npm-test', task: 'npm test', owner: 501, ownerStart: START, root: 502, rootStart: START, group: false });
  const guard = createGuard({ stateDir: dir, deps: m.deps(dir) });
  drive(guard, steady(0, 400, 45));
  const touched = new Set(m.calls.filter((c) => /^(SIG|bg|fg)/.test(c)).flatMap((c) => c.split(' ')[1].split(',').map(Number)));
  assert.deepEqual([...touched].sort(), [502], 'only the recorded npm test tree, below its owner and the agent');
  assert.equal(m.calls.some((c) => c.startsWith('SIGTERM')), false, 'no TASK gate of this project to stop: MAIN never is');
  assert.ok(m.calls.some((c) => c.startsWith('feed lguard.feed.step3none')));
});

test('a guard file that is not kept fresh holds nothing', () => {
  const dir = tempDir();
  fs.writeFileSync(guardFile(dir), JSON.stringify({ active: true, step: 1, updatedAt: new Date(1000).toISOString() }));
  assert.equal(readGuard(dir, 1000 + STALE_MS - 1).active, true);
  assert.equal(readGuard(dir, 1000 + STALE_MS + 1).active, false);
  assert.equal(readGuard(path.join(dir, 'none')).active, false);
});

test('a new server resumes what a stopped server left paused, by the stopped pids alone, and starts its stopped gate once the load is under 3n', () => {
  const dir = tempDir();
  // the owner (verify.js, 100) died while its tree was paused: the stopped pids are resumed all the same
  const m = fakeMachine([{ pid: 900, ppid: 1, cpu: 0, command: 'claude', cwd: PROJECT, start: START }, ...gateTree(100, 101, 'TASK-7').filter((p) => p.pid !== 100)]);
  const file = record(dir, 'gate', 'TASK-7', 100, 101);
  testRuns.setPaused(file, true);
  const held = { [file]: { root: 101, rootStart: START, paused: true, stopped: [[101, START], [102, START], [555, 'Sat Dec 26 01:00:00 2026']], lowered: [[101, START], [102, START]] } };
  fs.writeFileSync(guardFile(dir), JSON.stringify({ active: true, step: 3, held, requeue: [{ task: 'TASK-8', target: '/t', lane: 'fast' }, { task: 'MAIN', target: '/t' }, { task: 'TASK-9; rm -rf /', target: '/t' }, { task: 'TASK-10', target: 'relative' }], updatedAt: new Date(0).toISOString() }));
  const guard = createGuard({ stateDir: dir, deps: m.deps(dir) });
  guard.tick({ one: 12, cores: 10, at: 5000 });
  assert.deepEqual(m.calls.filter((c) => /^(SIGCONT|fg|spawn)/.test(c)), ['SIGCONT 101', 'SIGCONT 102', 'fg 101,102', 'spawn TASK-8 /t'], 'pid 555 is no longer the stopped process; MAIN, a forged id and a relative folder are never started');
  assert.equal(testRuns.isPaused(file), false);
});

test('the lane of a stopped gate goes with its restart', () => {
  const dir = tempDir();
  const m = fakeMachine([{ pid: 900, ppid: 1, cpu: 0, command: 'claude', cwd: PROJECT, start: START }, ...gateTree(100, 101, 'TASK-7')]);
  testRuns.register(dir, { kind: 'gate', task: 'TASK-7', owner: 100, ownerStart: START, root: 101, rootStart: START, group: true, target: '/w/TASK-7', lane: 'fast' });
  const spawned = [];
  const guard = createGuard({ stateDir: dir, deps: { ...m.deps(dir), spawnGate: (r) => spawned.push(r) } });
  drive(guard, steady(0, 360, 40));
  drive(guard, steady(365, 490, 5));
  assert.deepEqual(spawned, [{ task: 'TASK-7', target: '/w/TASK-7', lane: 'fast' }]);
  assert.equal(validRequeue({ task: 'TASK-7', target: '/w', lane: 'slow' }), false);
});

test('forged or borrowed records are never acted on: no owner, a root that is not the owner\'s child, an owner that is not verify.js or scripts/test.js', () => {
  const dir = tempDir();
  const agent = { pid: 900, ppid: 1, cpu: 0, command: 'claude', cwd: PROJECT, start: START };
  const merge = { pid: 950, ppid: 900, cpu: 50, command: 'git merge task-7', cwd: PROJECT, start: START };
  const m = fakeMachine([agent, merge, ...gateTree(100, 101, 'TASK-7')]);
  testRuns.register(dir, { kind: 'npm-test', task: 'x', root: 950, rootStart: START }); // no owner
  testRuns.register(dir, { kind: 'npm-test', task: 'x', owner: 900, ownerStart: START, root: 950, rootStart: START }); // owner is the agent
  testRuns.register(dir, { kind: 'gate', task: 'TASK-7', owner: 900, ownerStart: START, root: 102, rootStart: START }); // 102 is not 900's child
  testRuns.register(dir, { kind: 'npm-test', task: 'x', owner: 100, ownerStart: START, root: 101, rootStart: START }); // verify.js is no scripts/test.js
  const guard = createGuard({ stateDir: dir, deps: m.deps(dir) });
  drive(guard, steady(0, 400, 45));
  assert.deepEqual(m.calls.filter((c) => /^(SIG|bg|fg)/.test(c)), []);
});

test('the npm test inside a MAIN gate\'s lane is never lowered nor paused; one inside a TASK gate goes with its gate', () => {
  const dir = tempDir();
  const inner = (owner, root) => [{ pid: owner, ppid: 102, cpu: 1, command: 'node scripts/test.js', cwd: `${PROJECT}-wt`, start: START }, { pid: root, ppid: owner, cpu: 40, command: 'node --test', cwd: `${PROJECT}-wt`, start: START }];
  const m = fakeMachine([{ pid: 900, ppid: 1, cpu: 0, command: 'claude', cwd: PROJECT, start: START }, ...gateTree(100, 101, 'MAIN'), ...inner(103, 104)]);
  record(dir, 'gate', 'MAIN', 100, 101);
  testRuns.register(dir, { kind: 'npm-test', task: 'npm test', owner: 103, ownerStart: START, root: 104, rootStart: START });
  drive(createGuard({ stateDir: dir, deps: m.deps(dir) }), steady(0, 400, 45));
  assert.deepEqual(m.calls.filter((c) => /^(SIG|bg|fg)/.test(c)), [], 'MAIN and everything under it');
  const dir2 = tempDir();
  const m2 = fakeMachine([{ pid: 900, ppid: 1, cpu: 0, command: 'claude', cwd: PROJECT, start: START }, ...gateTree(100, 101, 'TASK-7'), ...inner(103, 104)]);
  record(dir2, 'gate', 'TASK-7', 100, 101);
  testRuns.register(dir2, { kind: 'npm-test', task: 'npm test', owner: 103, ownerStart: START, root: 104, rootStart: START });
  drive(createGuard({ stateDir: dir2, deps: m2.deps(dir2) }), steady(0, 180, 45));
  assert.deepEqual(m2.calls.filter((c) => c.startsWith('bg')), ['bg 101,102,103,104'], 'once, as part of its gate\'s tree');
});

test('a guard file written in the future holds nothing', () => {
  const dir = tempDir();
  fs.writeFileSync(guardFile(dir), JSON.stringify({ active: true, step: 1, updatedAt: new Date(Date.now() + 60000).toISOString() }));
  assert.equal(readGuard(dir).active, false);
});

test('healIfStale: an owner resumes its own tree when no live server holds it any more, and its paused time stops counting', () => {
  const dir = tempDir();
  const file = path.join(dir, 'gate-1.json');
  testRuns.setPaused(file, true);
  let resumed = 0;
  fs.writeFileSync(guardFile(dir), JSON.stringify({ active: true, step: 2, updatedAt: new Date().toISOString() }));
  assert.equal(healIfStale({ file, stateDir: dir, resume: () => { resumed += 1; } }), false, 'a live server holds it');
  assert.equal(healIfStale({ file, stateDir: dir, resume: () => { resumed += 1; }, now: Date.now() + STALE_MS + 1000 }), true);
  assert.equal(resumed, 1);
  assert.equal(testRuns.isPaused(file), false);
  testRuns.setPaused(file, true);
  let t = 0;
  const tick = testRuns.pausedClock(file, () => t, () => false);
  t = 5000;
  assert.equal(tick(), 0, 'a mark no live server stands behind is no pause');
});

test('pausedClock: paused time is reported so a time limit can leave it out', () => {
  const dir = tempDir();
  const file = path.join(dir, 'x.json');
  let t = 0;
  const tick = testRuns.pausedClock(file, () => t);
  t = 1000; assert.equal(tick(), 0);
  testRuns.setPaused(file, true);
  t = 4000; assert.equal(tick(), 3000);
  testRuns.setPaused(file, false);
  t = 6000; assert.equal(tick(), 0);
});

// --- a real process group of a throwaway project: paused and resumed by the guard, by its recorded pid and start time ---
const stateOf = (pid) => { try { return execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim(); } catch { return ''; } };
const startOf = (pid) => { try { return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).trim(); } catch { return ''; } };
const psList = () => execFileSync('ps', ['-axo', 'pid=,ppid=,pcpu=,command='], { encoding: 'utf8' }).split('\n').map((line) => {
  const m = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)$/.exec(line);
  return m ? { pid: Number(m[1]), ppid: Number(m[2]), cpu: Number(m[3]), command: m[4] } : null;
}).filter(Boolean);
const waitUntil = async (check, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (check()) return true; return check(); };

test('a heavy process group of a throwaway project is paused in danger and resumed when it ends', { skip: process.platform === 'win32' }, async () => {
  const project = tempDir();
  const stateDir = path.join(project, 'state');
  // an owner named scripts/test.js that starts a group leader with one busy child, like `npm test` and its tests
  fs.mkdirSync(path.join(project, 'scripts'));
  fs.writeFileSync(path.join(project, 'scripts', 'test.js'), `const { spawn } = require('child_process');
    const leader = spawn(process.execPath, ['-e', "require('child_process').spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }); setInterval(() => {}, 1000)"], { detached: true, stdio: 'ignore' });
    require('fs').writeFileSync('leader', String(leader.pid));
    setInterval(() => { try { process.kill(${process.pid}, 0); } catch { process.kill(-leader.pid, 'SIGKILL'); process.exit(); } }, 200);`);
  const owner = spawn(process.execPath, ['scripts/test.js'], { cwd: project, stdio: 'ignore' });
  let leader = null;
  const kids = () => psList().filter((p) => p.ppid === leader.pid).map((p) => p.pid);
  try {
    assert.ok(await waitUntil(() => fs.existsSync(path.join(project, 'leader'))), 'the owner started its tests');
    leader = { pid: Number(fs.readFileSync(path.join(project, 'leader'), 'utf8')) };
    assert.ok(await waitUntil(() => kids().length === 1), 'the busy child started');
    const file = testRuns.register(stateDir, { kind: 'npm-test', task: 'npm test', owner: owner.pid, ownerStart: startOf(owner.pid), root: leader.pid, rootStart: startOf(leader.pid), group: true });
    const deps = {
      list: () => testRuns.list(stateDir),
      starts: (pids) => new Map(pids.map((pid) => [pid, startOf(pid)])),
      processes: psList,
      cwdOf: (pid) => (pid === owner.pid ? project : ''),
      inProject: (proc) => proc.cwd === project,
      signal: (pid, sig) => process.kill(pid, sig), // only pids of the tree this test started
      priority: () => ({ ok: false, line: 'left alone in this test' }),
      selfPids: new Set([process.pid]),
    };
    const guard = createGuard({ stateDir, deps, pauseAfterMs: 0, stopAfterMs: 60 * 60 * 1000 });
    for (let s = 0; s <= 60; s += 5) guard.tick({ one: 99, cores: 10, at: s * 1000 }); // enters danger at 20 s; pause after 0 ms
    guard.tick({ one: 99, cores: 10, at: 65000 });
    const child = kids()[0];
    assert.ok(await waitUntil(() => stateOf(leader.pid).startsWith('T') && stateOf(child).startsWith('T')), `paused: ${stateOf(leader.pid)} ${stateOf(child)}`);
    assert.ok(testRuns.isPaused(file));
    for (let s = 70; s <= 190; s += 5) guard.tick({ one: 5, cores: 10, at: s * 1000 });
    assert.equal(guard.state().active, false);
    assert.ok(await waitUntil(() => !stateOf(leader.pid).startsWith('T') && !stateOf(child).startsWith('T')), `resumed: ${stateOf(leader.pid)} ${stateOf(child)}`);
    assert.equal(testRuns.isPaused(file), false);
  } finally {
    if (leader) { try { process.kill(-leader.pid, 'SIGCONT'); process.kill(-leader.pid, 'SIGKILL'); } catch { /* gone */ } }
    owner.kill('SIGKILL');
  }
});

test('releasesAt: empty while the load is high, set when it has fallen, empty again when it rises and after the release', () => {
  const dir = tempDir();
  const m = fakeMachine([]);
  const guard = createGuard({ stateDir: dir, deps: m.deps(dir) });
  const at = (second) => new Date(second * 1000).toISOString();

  assert.equal(drive(guard, steady(0, 20, 40)).guard.releasesAt, '', 'high reading');
  assert.equal(drive(guard, [[25, 8.5]]).guard.releasesAt, at(145), 'fallen reading: 2 minutes from the first low one');
  assert.equal(readGuard(dir, 26000).releasesAt, at(145));
  drive(guard, steady(30, 140, 8.5));
  assert.equal(drive(guard, [[142, 40]]).guard.releasesAt, '', 'risen again');
  assert.equal(readGuard(dir, 143000).releasesAt, '');
  const view = drive(guard, steady(145, 265, 8.5));
  assert.equal(view.guard.active, false, 'released');
  assert.equal(view.guard.releasesAt, '');
  assert.equal(readGuard(dir, 266000).releasesAt, '');
});

// The load has fallen (under 0.8 x the danger line, 24 here) while the guard waits out its 2 minutes: nothing is paused and nothing is
// stopped then; what was paused before stays paused until the guard lets go. Danger starts at 20 s, so the steps are due at 140 and 320 s.
const guardedGate = (options = {}) => {
  const dir = tempDir();
  const m = fakeMachine([{ pid: 900, ppid: 1, cpu: 0, command: 'claude', cwd: PROJECT, start: START }, ...gateTree(100, 101, 'TASK-7')]);
  const file = record(dir, 'gate', 'TASK-7', 100, 101);
  const signals = () => m.calls.filter((c) => c.startsWith('SIG'));
  return { dir, m, file, signals, guard: createGuard({ stateDir: dir, deps: m.deps(dir), ...options }) };
};

test('the load falls before 2 minutes: nothing is paused, also on the tick the guard lets go; a new danger starts over', () => {
  const { dir, m, signals, guard } = guardedGate();
  drive(guard, steady(0, 95, 40));
  let view = drive(guard, steady(100, 215, 8.5));
  assert.deepEqual([view.guard.active, view.guard.step], [true, 1], 'the guard still holds, at step 1');
  assert.equal(readGuard(dir, 216000).active, true, 'new agents, gates and test runs still wait');
  view = drive(guard, [[220, 8.5]]);
  assert.equal(view.guard.active, false, 'released 2 minutes after the fall');
  assert.deepEqual(signals(), []);
  assert.ok(m.calls.includes('fg 101,102'), 'the priority comes back');

  view = drive(guard, steady(225, 360, 40)); // above the line from 225 s: danger from 245 s, so step 2 is due at 365 s
  assert.equal(view.guard.step, 1);
  assert.deepEqual(signals(), []);
  assert.equal(drive(guard, [[365, 40]]).guard.step, 2);
  assert.deepEqual(signals(), ['SIGSTOP 101', 'SIGSTOP 102']);
});

test('a step due on the very tick the guard lets go does not run', () => {
  const { m, signals, guard } = guardedGate({ pauseAfterMs: 125000, stopAfterMs: 125000 }); // the load falls at 25 s: both are due at 145 s
  assert.equal(drive(guard, [...steady(0, 20, 40), ...steady(25, 145, 8.5)]).guard.active, false);
  assert.deepEqual(signals(), []);
  assert.equal(m.calls.some((c) => /^feed lguard\.feed\.step[23]/.test(c)), false);
});

test('the load falls between 2 and 5 minutes: nothing is stopped, and the paused run stays paused until the guard lets go', () => {
  const { m, file, signals, guard } = guardedGate();
  drive(guard, steady(0, 205, 40));
  const view = drive(guard, steady(210, 325, 8.5));
  assert.deepEqual([view.guard.active, view.guard.step], [true, 2]);
  assert.deepEqual(signals(), ['SIGSTOP 101', 'SIGSTOP 102'], 'past 5 minutes, and no stop');
  assert.ok(testRuns.isPaused(file));
  assert.equal(drive(guard, [[330, 8.5]]).guard.active, false);
  assert.deepEqual(signals(), ['SIGSTOP 101', 'SIGSTOP 102', 'SIGCONT 101', 'SIGCONT 102']);
  assert.equal(testRuns.isPaused(file), false);
  assert.equal(m.calls.some((c) => c.startsWith('spawn')), false, 'no gate was stopped, so none starts again');
});

test('the load rises again after a step\'s time has passed: the step runs on that reading, from the leave line up', () => {
  const { m, signals, guard } = guardedGate();
  drive(guard, steady(0, 95, 40));
  drive(guard, steady(100, 195, 23.9));
  assert.deepEqual(signals(), [], 'step 2 is due since 140 s and waits');
  assert.equal(drive(guard, [[200, 24]]).guard.step, 2, 'at the line itself');
  assert.deepEqual(signals(), ['SIGSTOP 101', 'SIGSTOP 102']);
  assert.ok(m.calls.includes('feed lguard.feed.step2 {"load":"24.0","n":1}'));
  drive(guard, steady(205, 320, 8.5));
  assert.equal(signals().includes('SIGTERM 100'), false, 'step 3 is due at 320 s and waits');
  assert.equal(drive(guard, [[324, 40]]).guard.step, 3);
  assert.ok(signals().includes('SIGTERM 100'));
  assert.ok(m.calls.includes('feed lguard.feed.step3 {"load":"40.0","id":"TASK-7"}'));
});

test('a run that appears at step 2 while the load has fallen is not paused; it is when the load rises again', () => {
  const { dir, m, signals, guard } = guardedGate({ stopAfterMs: 60 * 60 * 1000 });
  drive(guard, steady(0, 145, 40));
  m.procs.push(...gateTree(200, 201, 'TASK-8'));
  const late = record(dir, 'gate', 'TASK-8', 200, 201);
  drive(guard, steady(150, 200, 8.5));
  assert.deepEqual(signals(), ['SIGSTOP 101', 'SIGSTOP 102']);
  assert.ok(m.calls.includes('bg 201,202'), 'background priority as before');
  assert.equal(testRuns.isPaused(late), false);
  drive(guard, [[205, 40]]);
  assert.deepEqual(signals(), ['SIGSTOP 101', 'SIGSTOP 102', 'SIGSTOP 201', 'SIGSTOP 202']);
});

test('a run paused before the load fell, and resumed by its owner meanwhile, is paused again until the guard lets go', () => {
  const { file, signals, guard } = guardedGate({ stopAfterMs: 60 * 60 * 1000 });
  drive(guard, steady(0, 145, 40));
  testRuns.setPaused(file, false); // healIfStale in the owner
  drive(guard, [[150, 8.5]]);
  assert.deepEqual(signals(), ['SIGSTOP 101', 'SIGSTOP 102', 'SIGSTOP 101', 'SIGSTOP 102']);
  assert.ok(testRuns.isPaused(file));
});

// --- step 1 in the agent hook: a fresh danger file refuses a new launch and leaves no row; a stale one refuses nothing ---
test('the agent hook refuses a launch while the load guard holds the project, and only then', (t) => {
  const { makeProject, runScript, tmpDir, PLUGIN_DIR } = require('./helpers');
  const project = makeProject({ withGit: true });
  const env = { AGENTDESK_HOME: path.join(tmpDir('lguard-home-'), 'desk'), CLAUDE_PROJECT_DIR: project.root };
  t.after(() => fs.rmSync(path.dirname(env.AGENTDESK_HOME), { recursive: true, force: true }));
  const start = (id) => runScript(project, path.join(PLUGIN_DIR, 'hooks', 'record-agent.js'), [], { env, input: JSON.stringify({ session_id: 's', cwd: project.root, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: id, tool_input: { description: 'TASK-1 work', prompt: 'Task: TASK-1' } }) }).stdout;
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(guardFile(project.stateDir), JSON.stringify({ active: true, step: 1, one: 41.2, danger: 30, updatedAt: new Date().toISOString() }));
  assert.match(start('toolu_a'), /"permissionDecision":"deny".*load is in danger \(1-minute load 41\.2, above 30\)/);
  const launches = path.join(project.stateDir, 'hook-launches.json');
  assert.equal(fs.existsSync(launches) && Object.keys(JSON.parse(fs.readFileSync(launches, 'utf8'))).includes('toolu_a'), false, 'no row for the refused launch');
  fs.writeFileSync(guardFile(project.stateDir), JSON.stringify({ active: true, step: 1, one: 8.5, danger: 30, releasesAt: new Date(Date.now() + 60000).toISOString(), updatedAt: new Date().toISOString() }));
  const fallen = start('toolu_c');
  assert.match(fallen, /"permissionDecision":"deny".*load has fallen to 8\.5, and the load guard lets go at about \d\d:\d\d if it stays low/);
  assert.doesNotMatch(fallen, /load is in danger/);
  fs.writeFileSync(guardFile(project.stateDir), JSON.stringify({ active: true, step: 1, updatedAt: new Date(Date.now() - 2 * STALE_MS).toISOString() }));
  assert.doesNotMatch(start('toolu_b'), /deny/, 'the file of a server that is gone holds nothing');
});

test('a gate record whose id is not the one its verify.js names is not believed (MAIN rewritten to a TASK id)', () => {
  const { gateIdOf } = require('../plugin/monitor/lib/load-guard');
  assert.equal(gateIdOf('node /x/plugin/monitor/verify.js MAIN /p'), 'MAIN');
  assert.equal(gateIdOf('/usr/bin/node verify.js TASK-12'), 'TASK-12');
  assert.equal(gateIdOf('node scripts/test.js'), '');
});

test('a record rewritten from MAIN to TASK-1 is never lowered or paused', () => {
  const dir = tempDir();
  const m = fakeMachine([{ pid: 900, ppid: 1, cpu: 0, command: 'claude', cwd: PROJECT, start: START }, ...gateTree(100, 101, 'MAIN', 90)]);
  record(dir, 'gate', 'TASK-1', 100, 101); // its owner is `verify.js MAIN`
  const guard = createGuard({ stateDir: dir, deps: m.deps(dir) });
  drive(guard, steady(0, 400, 40));
  assert.equal(m.calls.filter((c) => /^(bg|SIGSTOP|SIGTERM)/.test(c)).length, 0, m.calls.join('\n'));
});

// R10: a record holds two start times; the one read in C and UTC (rootStartC, ownerStartC) is what ps is asked in now.
test('a gate whose record has its start times also in C and UTC is acted on although its own text differs (another language)', () => {
  const dir = tempDir();
  const m = fakeMachine([{ pid: 900, ppid: 1, cpu: 0, command: 'claude', cwd: PROJECT, start: START }, ...gateTree(100, 101, 'TASK-7')]);
  testRuns.register(dir, { kind: 'gate', task: 'TASK-7', owner: 100, ownerStart: 'Sa. 26 Dez. 11:00:00 2026', ownerStartC: START, root: 101, rootStart: 'Sa. 26 Dez. 11:00:00 2026', rootStartC: START, group: true, target: `${PROJECT}-wt/TASK-7` });
  const guard = createGuard({ stateDir: dir, deps: m.deps(dir) });
  drive(guard, steady(0, 200, 40));
  assert.deepEqual(m.calls.filter((c) => c.startsWith('SIGSTOP')), ['SIGSTOP 101', 'SIGSTOP 102']);
});

// R11: ps gives no answer at the moment the danger ends.
test('a paused tree whose start times ps does not give when the danger ends stays on record, gets SIGCONT by its group, and is resumed on a later tick', () => {
  const dir = tempDir();
  const m = fakeMachine([{ pid: 900, ppid: 1, cpu: 0, command: 'claude', cwd: PROJECT, start: START }, ...gateTree(100, 101, 'TASK-7')]);
  const file = record(dir, 'gate', 'TASK-7', 100, 101);
  const deps = m.deps(dir);
  let psSilent = false;
  const guard = createGuard({ stateDir: dir, deps: { ...deps, starts: (pids) => (psSilent ? new Map() : deps.starts(pids)) } });
  drive(guard, steady(0, 200, 40));
  assert.ok(testRuns.isPaused(file));
  m.calls.length = 0;
  psSilent = true;
  drive(guard, steady(205, 330, 5)); // the danger ends while ps does not answer
  assert.ok(m.calls.includes('SIGCONT -101'), 'the gate\'s test group is resumed anyway');
  assert.ok(testRuns.isPaused(file), 'the mark stays, so the owner resumes its own tree too');
  assert.deepEqual(guard.state().held[file].stopped.map(([pid]) => pid), [101, 102], 'the stopped pids are not forgotten');
  m.calls.length = 0;
  psSilent = false;
  drive(guard, [[335, 5]]);
  assert.deepEqual(m.calls.filter((c) => c.startsWith('SIGCONT')), ['SIGCONT 101', 'SIGCONT 102']);
  assert.equal(testRuns.isPaused(file), false);
  assert.deepEqual(guard.state().held, {});
});

// R12: a merge runs verify.js TASK-n in a temporary worktree of its own.
test('the gate of a merge (a target outside the project and its worktrees) is never paused nor stopped, and a gate whose folder is gone is not started again', () => {
  const dir = tempDir();
  const m = fakeMachine([{ pid: 900, ppid: 1, cpu: 0, command: 'claude', cwd: PROJECT, start: START }, ...gateTree(100, 101, 'TASK-7'), ...gateTree(200, 201, 'TASK-8')]);
  testRuns.register(dir, { kind: 'gate', task: 'TASK-7', owner: 100, ownerStart: START, root: 101, rootStart: START, group: true, target: '/tmp/agentdesk-merge-x/tree' });
  record(dir, 'gate', 'TASK-8', 200, 201);
  const spawned = [];
  let gone = false;
  const isGateTarget = (target) => !gone && target.startsWith(`${PROJECT}-wt/`);
  const guard = createGuard({ stateDir: dir, deps: { ...m.deps(dir), isGateTarget, spawnGate: (r) => spawned.push(r.task) } });
  drive(guard, steady(0, 360, 40));
  const touched = new Set(m.calls.filter((c) => /^(SIG|bg)/.test(c)).flatMap((c) => c.split(' ')[1].split(',').map(Number)));
  assert.deepEqual([...touched].sort(), [200, 201, 202]);
  gone = true; // the stopped gate's worktree was removed meanwhile
  drive(guard, steady(365, 490, 5));
  assert.deepEqual(spawned, []);
});

test('systemDeps: a gate target is the project, or a folder under its worktrees folder that is still there', () => {
  const { systemDeps } = require('../plugin/monitor/lib/load-guard');
  const root = tempDir();
  const worktrees = path.join(root, 'worktrees');
  fs.mkdirSync(path.join(worktrees, 'TASK-1'), { recursive: true });
  const { isGateTarget } = systemDeps({ stateDir: root, root, worktreesDir: worktrees });
  assert.equal(isGateTarget(''), true);
  assert.equal(isGateTarget(root), true);
  assert.equal(isGateTarget(path.join(worktrees, 'TASK-1')), true);
  assert.equal(isGateTarget(path.join(worktrees, 'TASK-2')), false, 'gone');
  assert.equal(isGateTarget(path.join(os.tmpdir(), 'agentdesk-merge-x', 'tree')), false, 'a merge\'s own worktree');
  assert.equal(isGateTarget(`${worktrees}-other/TASK-1`), false);
});

// TASK-672 (audit P4-F9): in step 1 the lid closes for 10 minutes; on wake the load average still reads high. Step 2 and 3 used to run
// in that first tick, though the danger had lasted seconds of awake time.
test('a machine sleep is no time in danger: after a wake the steps go on from where they were', () => {
  const dir = tempDir();
  const m = fakeMachine([{ pid: 900, ppid: 1, cpu: 0, command: 'claude', cwd: PROJECT, start: START }, ...gateTree(100, 101, 'TASK-7')]);
  record(dir, 'gate', 'TASK-7', 100, 101);
  const guard = createGuard({ stateDir: dir, deps: m.deps(dir) });
  let view = drive(guard, steady(0, 90, 40));
  assert.equal(view.guard.step, 1);
  view = drive(guard, [[690, 40]]);
  assert.equal(view.guard.step, 1, 'no pause and no stop on wake');
  assert.equal(m.calls.some((c) => /^SIG(STOP|TERM)/.test(c)), false);
  view = drive(guard, steady(695, 735, 40));
  assert.equal(view.guard.step, 1, '70 s before sleeping and 45 s after: under 2 min');
  view = drive(guard, [[740, 40]]);
  assert.equal(view.guard.step, 2, 'two minutes awake');
});

// TASK-672 (audit P4-F32): the server restarts after step 3; its first tick still reads above 3n, then the load falls. It never entered
// the danger itself, so no leave, and the stopped gate was never started again.
test('a gate a previous server stopped starts again when the load falls after a first tick in danger', () => {
  const dir = tempDir();
  const m = fakeMachine([{ pid: 900, ppid: 1, cpu: 0, command: 'claude', cwd: PROJECT, start: START }]);
  fs.writeFileSync(guardFile(dir), JSON.stringify({ active: true, step: 3, held: {}, requeue: [{ task: 'TASK-8', target: '/t' }], updatedAt: new Date(0).toISOString() }));
  const guard = createGuard({ stateDir: dir, deps: m.deps(dir) });
  drive(guard, [[0, 40]]);
  assert.equal(m.calls.some((c) => c.startsWith('spawn')), false, 'not while the load is above 3n');
  drive(guard, steady(5, 30, 12));
  assert.deepEqual(m.calls.filter((c) => c.startsWith('spawn')), ['spawn TASK-8 /t'], 'started once');
  assert.deepEqual(JSON.parse(fs.readFileSync(guardFile(dir), 'utf8')).requeue, []);
});

// TASK-672 (audit P4-F33): the owner resumed its own tree when the guard file went stale and took the mark away; the guard's next pause
// only wrote the mark again, so the tests ran with the record saying paused.
test('a tree its owner resumed is stopped again by the next pause, not only marked', () => {
  const dir = tempDir();
  const m = fakeMachine([{ pid: 900, ppid: 1, cpu: 0, command: 'claude', cwd: PROJECT, start: START }, ...gateTree(100, 101, 'TASK-7')]);
  const file = record(dir, 'gate', 'TASK-7', 100, 101);
  const guard = createGuard({ stateDir: dir, deps: m.deps(dir), stopAfterMs: 60 * 60 * 1000 });
  drive(guard, steady(0, 180, 40));
  assert.deepEqual(m.calls.filter((c) => c.startsWith('SIGSTOP')), ['SIGSTOP 101', 'SIGSTOP 102']);
  testRuns.setPaused(file, false); // healIfStale in the owner: SIGCONT to its group, mark removed
  drive(guard, [[185, 40]]);
  assert.deepEqual(m.calls.filter((c) => c.startsWith('SIGSTOP')), ['SIGSTOP 101', 'SIGSTOP 102', 'SIGSTOP 101', 'SIGSTOP 102']);
  assert.ok(testRuns.isPaused(file));
  drive(guard, [[190, 40]]);
  assert.equal(m.calls.filter((c) => c.startsWith('SIGSTOP')).length, 4, 'a tree still marked is not signalled again');
});
