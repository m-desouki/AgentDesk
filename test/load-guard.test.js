// The automatic intervention in danger (lib/load-guard.js) and the record of test runs it acts on (lib/test-runs.js).
// The fakes stand in for ps and signals; the last test pauses and resumes a process group this test started itself, in a throwaway
// project. Nothing else on the machine is ever signalled.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { createGuard, readGuard, guardFile, STALE_MS } = require('../plugin/monitor/lib/load-guard');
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

test('steps: nothing before 60 s above 3n; then background priority, pause at +2 min, stop the heaviest TASK gate at +5 min; leaving undoes all', () => {
  const dir = tempDir();
  const m = fakeMachine([{ pid: 900, ppid: 1, cpu: 0, command: 'claude', cwd: PROJECT, start: START }, ...gateTree(100, 101, 'TASK-7', 20), ...gateTree(200, 201, 'TASK-8', 90)]);
  record(dir, 'gate', 'TASK-7', 100, 101);
  record(dir, 'gate', 'TASK-8', 200, 201);
  const guard = createGuard({ stateDir: dir, deps: m.deps(dir) });

  let view = drive(guard, steady(0, 55, 40));
  assert.equal(view.guard.active, false);
  assert.equal(view.level, 'high');
  assert.deepEqual(m.calls, []);

  view = drive(guard, [[60, 40]]);
  assert.equal(view.level, 'danger');
  assert.deepEqual(view.guard.step, 1);
  assert.deepEqual(m.calls.filter((c) => c.startsWith('bg')), ['bg 101,102', 'bg 201,202']);
  assert.ok(m.calls.some((c) => c.startsWith('feed lguard.feed.step1')));
  assert.equal(m.calls.some((c) => c.startsWith('SIGSTOP')), false);
  assert.equal(readGuard(dir, 60000 + 1000).active, true, 'agents, gates and test runs are held from step 1');

  drive(guard, steady(65, 175, 40));
  assert.equal(m.calls.some((c) => c.startsWith('SIGSTOP')), false, 'no pause before 2 min');
  drive(guard, [[180, 40]]);
  assert.deepEqual(m.calls.filter((c) => c.startsWith('SIGSTOP')), ['SIGSTOP 101', 'SIGSTOP 102', 'SIGSTOP 201', 'SIGSTOP 202']);
  assert.ok(testRuns.isPaused(path.join(testRuns.dirOf(dir), 'gate-101.json')));

  drive(guard, steady(185, 355, 40));
  assert.equal(m.calls.some((c) => c.startsWith('SIGTERM')), false, 'no stop before 5 min');
  drive(guard, [[360, 40]]);
  // TASK-8 weighed more when it was paused: it is resumed so it can end cleanly, then its verify.js gets SIGTERM
  assert.deepEqual(m.calls.filter((c) => /^SIG(TERM|CONT)/.test(c)), ['SIGCONT 201', 'SIGCONT 202', 'SIGTERM 200']);
  assert.ok(m.calls.some((c) => c === 'feed lguard.feed.step3 {"id":"TASK-8"}'));

  m.calls.length = 0;
  drive(guard, steady(365, 480, 20));
  view = drive(guard, [[485, 20]]);
  assert.equal(view.guard.active, false);
  assert.deepEqual(m.calls.filter((c) => /^(SIGCONT|fg|spawn)/.test(c)), ['SIGCONT 101', 'SIGCONT 102', 'fg 101,102', 'fg 201,202', `spawn TASK-8 ${PROJECT}-wt/TASK-8`]);
  assert.ok(m.calls.some((c) => c.startsWith('feed lguard.feed.leaveGates')));
  assert.equal(testRuns.isPaused(path.join(testRuns.dirOf(dir), 'gate-101.json')), false);
  assert.equal(readGuard(dir, 486000).active, false);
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

test('a new server resumes what a stopped server left paused, and starts its stopped gate once the load is under 3n', () => {
  const dir = tempDir();
  const m = fakeMachine([{ pid: 900, ppid: 1, cpu: 0, command: 'claude', cwd: PROJECT, start: START }, ...gateTree(100, 101, 'TASK-7')]);
  const file = record(dir, 'gate', 'TASK-7', 100, 101);
  testRuns.setPaused(file, true);
  fs.writeFileSync(guardFile(dir), JSON.stringify({ active: true, step: 3, paused: [file], lowered: [file], requeue: [{ task: 'TASK-8', target: '/t' }], updatedAt: new Date(0).toISOString() }));
  const guard = createGuard({ stateDir: dir, deps: m.deps(dir) });
  guard.tick({ one: 12, cores: 10, at: 5000 });
  assert.deepEqual(m.calls.filter((c) => /^(SIGCONT|fg|spawn)/.test(c)), ['SIGCONT 101', 'SIGCONT 102', 'fg 101,102', 'spawn TASK-8 /t']);
  assert.equal(testRuns.isPaused(file), false);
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
  // a group leader that starts one busy child, like a gate's test group
  const leader = spawn(process.execPath, ['-e', `require('child_process').spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }); setInterval(() => {}, 1000)`], { cwd: project, detached: true, stdio: 'ignore' });
  const kids = () => psList().filter((p) => p.ppid === leader.pid).map((p) => p.pid);
  try {
    assert.ok(await waitUntil(() => kids().length === 1), 'the busy child started');
    const file = testRuns.register(stateDir, { kind: 'npm-test', task: 'npm test', root: leader.pid, rootStart: startOf(leader.pid), group: true });
    const deps = {
      list: () => testRuns.list(stateDir),
      starts: (pids) => new Map(pids.map((pid) => [pid, startOf(pid)])),
      processes: psList,
      cwdOf: (pid) => (pid === leader.pid ? project : ''),
      inProject: (proc) => proc.cwd === project,
      signal: (pid, sig) => process.kill(pid, sig), // only pids of the tree this test started
      priority: () => ({ ok: false, line: 'left alone in this test' }),
      selfPids: new Set([process.pid]),
    };
    const guard = createGuard({ stateDir, deps, pauseAfterMs: 0, stopAfterMs: 60 * 60 * 1000 });
    guard.tick({ one: 99, cores: 10, at: 0 });
    guard.tick({ one: 99, cores: 10, at: 60000 }); // enters danger; pause after 0 ms
    guard.tick({ one: 99, cores: 10, at: 65000 });
    const child = kids()[0];
    assert.ok(await waitUntil(() => stateOf(leader.pid).startsWith('T') && stateOf(child).startsWith('T')), `paused: ${stateOf(leader.pid)} ${stateOf(child)}`);
    assert.ok(testRuns.isPaused(file));
    for (let s = 70; s <= 190; s += 5) guard.tick({ one: 5, cores: 10, at: s * 1000 });
    assert.equal(guard.state().active, false);
    assert.ok(await waitUntil(() => !stateOf(leader.pid).startsWith('T') && !stateOf(child).startsWith('T')), `resumed: ${stateOf(leader.pid)} ${stateOf(child)}`);
    assert.equal(testRuns.isPaused(file), false);
  } finally {
    try { process.kill(-leader.pid, 'SIGCONT'); process.kill(-leader.pid, 'SIGKILL'); } catch { /* gone */ }
  }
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
  fs.writeFileSync(guardFile(project.stateDir), JSON.stringify({ active: true, step: 1, updatedAt: new Date(Date.now() - 2 * STALE_MS).toISOString() }));
  assert.doesNotMatch(start('toolu_b'), /deny/, 'the file of a server that is gone holds nothing');
});
