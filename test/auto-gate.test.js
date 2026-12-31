// TASK-550: the server starts the next batch gate by itself (lib/auto-gate.js). Which branches go in (a reviewer's `pass` and nothing
// after it), when nothing starts (a gate, a merge, the load, the switch), one try per set of tips, and the real `merge` command on a
// fixture repo with its feed lines.
const test = require('node:test');
const { START_FORMAT } = require('../plugin/monitor/lib/platform');
const { MAX_UNVERIFIED_HOLD_MS } = require('../plugin/monitor/lib/gate-lock');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { git, makeProject, projectEnv, waitFor, readJson } = require('./helpers');
const {
  createAutoGate, serverDeps, pickBatch, lastMove, carriedVerdict, branchesToRead, RETRY_AFTER_MS, holdOf, keyOf, verdictOf, mergeUnderWay, refsOf, resultOf, mergeSpawner, STATE_FILE, SETTLE_MS, MAX_BATCH,
} = require('../plugin/monitor/lib/auto-gate');
const { loadConfig } = require('../plugin/monitor/lib/config');
const { withArchived, markMerged } = require('../plugin/monitor/lib/auto-gate');
const { stageFromRuns } = require('../plugin/monitor/lib/task-stage');
const { buildSnapshot } = require('../plugin/monitor/lib/scheduler/inputs');

const NOW = Date.parse('2026-12-27T10:00:00Z');
const at = (minutesAgo) => new Date(NOW - minutesAgo * 60000).toISOString();
const build = (task, minutesAgo = 30) => ({ id: `b-${task}`, role: 'executor', status: 'done', task, startedAt: at(minutesAgo), updatedAt: at(minutesAgo - 5) });
const review = (task, verdict = 'pass', minutesAgo = 20, extra = {}) => ({ id: `r-${task}`, role: 'reviewer', status: 'done', task, startedAt: at(minutesAgo), updatedAt: at(minutesAgo - 4), ...(verdict ? { verdict, verdictAt: at(minutesAgo - 5) } : {}), ...extra });
const row = (id, extra = {}) => ({ id, step: 2, state: 'wait', local: false, branch: id.toLowerCase(), ...extra });
const line = (item, action = 'task-gate') => ({ item, action });
const tipOf = (id) => `${id.slice(5)}`.padEnd(40, 'a');
const refsFor = (ids) => new Map(ids.map((id) => [id.toLowerCase(), { tip: tipOf(id) }]));
// the branch's last move in its reflog, before the review began (it began 20 minutes ago)
const movesFor = (ids, minutesAgo = 40) => new Map(ids.map((id) => [id.toLowerCase(), { tip: tipOf(id), at: NOW - minutesAgo * 60000 }]));
const pick = ({ ids = ['TASK-1'], agents, rows, refs = refsFor(ids), moves = movesFor(ids), ...rest } = {}) => pickBatch({
  lines: ids.map((id) => line(id)), rows: rows || ids.map((id) => row(id)), agents: agents || ids.flatMap((id) => [build(id), review(id)]), refs, moves, now: NOW, ...rest,
});

test('a reviewed branch that has not moved since its review goes in, in the order of «Ready now»', () => {
  const { pairs, skipped } = pick({ ids: ['TASK-2', 'TASK-1'] });
  assert.deepEqual(pairs.map(({ task, branch, tip }) => `${task}:${branch}@${tip.slice(0, 2)}`), ['TASK-2:task-2@2a', 'TASK-1:task-1@1a']);
  assert.deepEqual(skipped, []);
  assert.equal(keyOf(pairs), keyOf([...pairs].reverse()), 'the set, not its order');
});

test('never without a pass from every review since the last build, nor with a working one or no build before them', () => {
  const second = (verdict, minutesAgo = 12, extra = {}) => ({ ...review('TASK-1', verdict, minutesAgo, extra), id: 'r2-TASK-1' });
  const cases = [
    ['no verdict', [build('TASK-1'), review('TASK-1', '')], 'no recorded review verdict'],
    ['changes', [build('TASK-1'), review('TASK-1', 'changes')], 'a review verdict is changes'],
    ['a build after the review', [review('TASK-1', 'pass', 40), build('TASK-1', 10)], 'no review after its last build'],
    ['resumed after its verdict', [build('TASK-1'), review('TASK-1', 'pass', 20, { resumedAt: at(2) })], 'no recorded review verdict'],
    ['still working', [build('TASK-1'), { ...review('TASK-1'), status: 'working' }], 'no recorded review verdict'],
    ['no build at all', [review('TASK-1')], 'no build before its review'],
    ['two reviews, the older says changes', [build('TASK-1'), review('TASK-1', 'changes'), second('pass')], 'a review verdict is changes'],
    ['two reviews, the newer says changes', [build('TASK-1'), review('TASK-1'), second('changes')], 'a review verdict is changes'],
    ['two reviews, a second one still working', [build('TASK-1'), review('TASK-1'), { ...second('pass'), status: 'working' }], 'no recorded review verdict'],
  ];
  for (const [what, agents, why] of cases) assert.deepEqual(Object.values(pick({ agents })), [[], [{ task: 'TASK-1', why }]], what);
  assert.deepEqual(pick({ agents: [build('TASK-1'), review('TASK-1'), second('pass')] }).pairs.length, 1, 'two reviews, both pass');
  // a changes before the last build is the past: the fix was built and reviewed again
  assert.equal(pick({ agents: [review('TASK-1', 'changes', 60), build('TASK-1', 30), review('TASK-1')] }).pairs.length, 1);
  assert.equal(verdictOf([build('TASK-1'), review('TASK-1')]).verdict, 'pass');
});

// TASK-644 (A4-15): each done row is archived 24 h after its own last update, so an older `changes` could leave before a newer `pass`
test('a review with `changes` that was archived still keeps the branch from the gate; a live row wins over its archived copy', () => {
  const older = { ...review('TASK-1', 'changes', 25), id: 'r1-TASK-1' };
  const newer = { ...review('TASK-1', 'pass', 15), id: 'r2-TASK-1' };
  const agents = withArchived([build('TASK-1', 40), newer], () => [older, { ...newer, verdict: 'changes' }]);
  assert.deepEqual(agents.map((row) => row.id), ['b-TASK-1', 'r2-TASK-1', 'r1-TASK-1']);
  assert.deepEqual(pick({ agents }).skipped, [{ task: 'TASK-1', why: 'a review verdict is changes' }]);
  assert.equal(withArchived([newer], () => { throw new Error('no archive'); }).length, 1, 'an archive that cannot be read: the live rows');
});

test('the branch must not have moved since the review began, whatever date its commits carry', () => {
  const skippedFor = (moves, agents) => pick({ moves, agents }).skipped;
  // a commit made during the review (it began 20 minutes ago)
  assert.deepEqual(skippedFor(movesFor(['TASK-1'], 18)), [{ task: 'TASK-1', why: 'task-1 moved after its review began' }]);
  // reset afterwards to an older commit, one an earlier review asked changes for: the reset itself is a move
  assert.deepEqual(skippedFor(movesFor(['TASK-1'], 1)), [{ task: 'TASK-1', why: 'task-1 moved after its review began' }]);
  // a resumed review looks again from its resume, and the earliest look of several reviews counts
  assert.equal(skippedFor(movesFor(['TASK-1'], 18), [build('TASK-1', 40), review('TASK-1', 'pass', 20, { resumedAt: at(17), verdictAt: at(10) })]).length, 0);
  assert.deepEqual(skippedFor(movesFor(['TASK-1'], 18), [build('TASK-1', 40), review('TASK-1', 'pass', 20), { ...review('TASK-1', 'pass', 16), id: 'r2' }]), [{ task: 'TASK-1', why: 'task-1 moved after its review began' }]);
  // no reflog, or one whose last entry is not the tip: not known, so not gated
  assert.deepEqual(skippedFor(new Map()), [{ task: 'TASK-1', why: 'no reflog of task-1 that names its tip' }]);
  assert.deepEqual(skippedFor(new Map([['task-1', { tip: 'b'.repeat(40), at: NOW - 40 * 60000 }]])), [{ task: 'TASK-1', why: 'no reflog of task-1 that names its tip' }]);
  assert.deepEqual(pick({ agents: [build('TASK-1', 10), review('TASK-1', 'pass', 6)], moves: movesFor(['TASK-1'], 9) }).skipped, [{ task: 'TASK-1', why: 'reviewed a moment ago' }]);
  assert.deepEqual(branchesToRead([line('TASK-1'), line('TASK-2', 'merge')], [row('TASK-1'), row('TASK-2'), row('TASK-3')]), ['task-1']);
});

test('real git: a commit dated before the review, made during it, and a reset to an older commit are both moves after it', async () => {
  const project = makeProject({ withGit: true });
  const { root } = project;
  const read = (branch) => lastMove({ git: async (args) => { try { return git(root, ...args); } catch { return ''; } }, commonDir: path.join(root, '.git'), branch });
  git(root, 'checkout', '-q', '-b', 'task-1');
  fs.writeFileSync(path.join(root, 'a.txt'), 'a\n');
  git(root, 'add', 'a.txt');
  git(root, 'commit', '-q', '-m', 'reviewed with changes');
  const old = git(root, 'rev-parse', 'HEAD');
  const reviewBegan = Date.now() - 1000;
  fs.writeFileSync(path.join(root, 'b.txt'), 'b\n');
  git(root, 'add', 'b.txt');
  execFileSync('git', ['commit', '-q', '-m', 'during the review'], { cwd: root, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_COMMITTER_DATE: '2001-01-01T00:00:00Z' } });
  const during = await read('task-1');
  assert.equal(during.tip, git(root, 'rev-parse', 'HEAD'));
  assert.ok(during.at >= reviewBegan - 1000, 'the reflog has the time of the move, not the commit date');
  git(root, 'reset', '-q', '--hard', old);
  const reset = await read('task-1');
  assert.equal(await read('nope'), null);
  assert.deepEqual([reset.tip, reset.at >= reviewBegan - 1000], [old, true]);
  const agents = [{ ...build('TASK-1'), startedAt: new Date(reviewBegan - 60000).toISOString() }, { ...review('TASK-1'), startedAt: new Date(reviewBegan).toISOString(), verdictAt: new Date(reviewBegan + 500).toISOString() }];
  const skipped = pickBatch({ lines: [line('TASK-1')], rows: [row('TASK-1')], agents, refs: new Map([['task-1', { tip: old }]]), moves: new Map([['task-1', reset]]), now: Date.now() + SETTLE_MS * 2 }).skipped;
  assert.deepEqual(skipped, [{ task: 'TASK-1', why: 'task-1 moved after its review began' }]);
});

test('rows that do not wait for their gate, held tasks, other steps and protected branches stay out', () => {
  const cases = [
    [row('TASK-1', { step: 1 }), 'its row does not wait for a gate'],
    [row('TASK-1', { state: 'fail' }), 'its row does not wait for a gate'],
    [row('TASK-1', { local: true }), 'its row does not wait for a gate'],
    [row('TASK-1', { queued: true }), 'a gate of it waits for the machine'],
    [row('TASK-1', { stopped: true }), 'its last gate was stopped on purpose'],
    [row('TASK-1', { waitingOn: 'TASK-9' }), 'it waits on TASK-9'],
    [row('TASK-1', { branch: 'main' }), 'no branch of its own'],
    [row('TASK-1', { branch: 'gone' }), 'no branch gone'],
  ];
  for (const [given, why] of cases) assert.deepEqual(pick({ rows: [given] }).skipped, [{ task: 'TASK-1', why }], why);
  assert.deepEqual(pick({ tasks: [{ id: 'TASK-1', labels: ['hold'] }] }).skipped, [{ task: 'TASK-1', why: 'it is held' }]);
  assert.deepEqual(pickBatch({ lines: [line('TASK-1', 'merge'), line('TASK-1', 'start-review')], rows: [row('TASK-1')], agents: [build('TASK-1'), review('TASK-1')], refs: refsFor(['TASK-1']), moves: movesFor(['TASK-1']), now: NOW }), { pairs: [], skipped: [] });
  const many = Array.from({ length: MAX_BATCH + 2 }, (_, i) => `TASK-${i + 1}`);
  const full = pick({ ids: many });
  assert.equal(full.pairs.length, MAX_BATCH);
  assert.deepEqual(full.skipped.map(({ why }) => why), ['the batch is full', 'the batch is full']);
});

test('nothing starts while a gate or a merge runs, the load is not safe, the guard acts, or a gate just ended', () => {
  const safe = { gateIds: [], level: 'safe', guard: { active: false } };
  assert.equal(holdOf({ machine: safe, now: NOW }), '');
  assert.equal(holdOf({ machine: { ...safe, gateIds: ['MAIN'] }, now: NOW }), 'a gate runs (MAIN)');
  const checks = { MAIN: { result: 'running', phase: 'queued' } };
  assert.equal(holdOf({ machine: { ...safe, gateIds: ['MAIN'] }, checks, now: NOW }), 'a gate waits for its turn (MAIN)');
  assert.equal(holdOf({ machine: { ...safe, gateIds: ['TASK-9', 'MAIN'] }, checks, now: NOW }), 'a gate runs (TASK-9), a gate waits for its turn (MAIN)');
  assert.equal(holdOf({ machine: safe, mergeBusy: true, now: NOW }), 'a merge is under way');
  assert.equal(holdOf({ machine: { ...safe, guard: { active: true } }, now: NOW }), 'the load guard acts');
  assert.equal(holdOf({ machine: { ...safe, level: 'high' }, now: NOW }), 'the load is high');
  assert.equal(holdOf({ machine: { gateIds: [] }, now: NOW }), 'the load is not known yet');
  assert.equal(holdOf({ now: NOW }), 'the load is not known yet');
  assert.equal(holdOf({ machine: safe, checks: { 'TASK-1': { finishedAt: at(1) } }, now: NOW }), 'a gate ended a moment ago');
  assert.equal(holdOf({ machine: safe, checks: { 'TASK-1': { finishedAt: new Date(NOW - SETTLE_MS - 1000).toISOString() } }, now: NOW }), '');

  const porcelain = (reason, extra = '') => `worktree /r\nHEAD 1\nbranch refs/heads/main\n\nworktree /t/tree\nHEAD 2\ndetached\nlocked ${reason}\n${extra}`;
  const there = { exists: () => true };
  assert.equal(mergeUnderWay(porcelain('a merge of a batch is tested here'), there), true);
  assert.equal(mergeUnderWay(porcelain('a batch of merges is built here'), there), true);
  assert.equal(mergeUnderWay(porcelain('a merge is tested here'), there), true);
  assert.equal(mergeUnderWay(porcelain('a merge is tested here', 'prunable gitdir file points to non-existent location\n'), there), false, 'its folder is gone');
  assert.equal(mergeUnderWay(porcelain('someone else'), there), false);
  // TASK-644: the owner in the lock reason; a dead one, or a folder that is gone, holds nothing (git never prunes a locked worktree)
  const owned = 'a merge (pid 4242, started Tue Dec 29 14:27:03 2026) is tested here';
  assert.equal(mergeUnderWay(porcelain(owned), { ...there, alive: (pid, start) => pid === 4242 && start === 'Tue Dec 29 14:27:03 2026' }), true, 'its merge runs');
  assert.equal(mergeUnderWay(porcelain(owned), { ...there, alive: () => false }), false, 'its merge died');
  assert.equal(mergeUnderWay(porcelain(owned), { exists: () => false, alive: () => true }), false, 'its folder is gone, locked or not');
  assert.equal(mergeUnderWay(porcelain('a merge is tested here'), there), true, 'no owner recorded: in use');
  assert.equal(mergeUnderWay(porcelain('a batch of merges (pid 7) is built here'), { ...there, alive: (pid) => pid === 7 }), true);
  assert.deepEqual([...refsOf('task-1\0abc\nmain\0def\n')], [['task-1', { tip: 'abc' }], ['main', { tip: 'def' }]]);
});

test('what `merge` printed is read back', () => {
  assert.deepEqual(resultOf('merge: x\nmerge: 1 gate run(s); merged: TASK-1, TASK-2; failing: none; left out: none\n', 0), { outcome: 'merged', merged: ['TASK-1', 'TASK-2'], failed: [], left: [], pending: [], why: '', leftWhy: {}, mainAlsoFails: [] });
  // TASK-637: why each branch was left out, from its own line, for the coordinator's wake line
  assert.deepEqual(resultOf('merge: TASK-3 left out: conflict: CONFLICT (content) in a.js\nmerge: 2 gate run(s); merged: none; failing: none; left out: TASK-3\n', 1).leftWhy, { 'TASK-3': 'conflict: CONFLICT (content) in a.js' });
  assert.equal(resultOf('merge: 4 gate run(s); merged: TASK-1; failing: TASK-2; left out: TASK-3; not tried: TASK-4\n', 1).outcome, 'partly');
  assert.deepEqual(resultOf('merge: 4 gate run(s); merged: TASK-1; failing: TASK-2; left out: TASK-3; not tried: TASK-4\n', 1).pending, ['TASK-4']);
  assert.equal(resultOf('merge: 1 gate run(s); merged: none; failing: TASK-1; left out: none\n', 1).outcome, 'none');
  assert.deepEqual(resultOf('merge: the main checkout is on "x", not on a protected branch\n', 1), { outcome: 'not-run', merged: [], failed: [], left: [], pending: [], mainAlsoFails: [], why: 'the main checkout is on "x", not on a protected branch' });
  assert.equal(resultOf('', 1).why, 'merge ended with code 1');
  const stopped = resultOf('merge: 2 gate run(s); merged: TASK-1; failing: none; left out: none; not tried: TASK-2; stopped: moved\n', 1);
  assert.deepEqual([stopped.outcome, stopped.merged, stopped.pending, stopped.why], ['not-run', ['TASK-1'], ['TASK-2'], 'stopped: moved']);
});

// A fixture project: main, a gate that fails when bad.txt is there, and one branch per task committed before its review.
const GATE = "process.exit(require('fs').existsSync('bad.txt') ? 1 : 0)\n";
const setUp = (files, extra = { autoGate: true }) => {
  const project = makeProject({ withGit: true, config: { language: 'en', ...extra, gate: { lanes: { full: { command: 'node gate.js' } } } } });
  const { root } = project;
  // the merge commits are made by `merge` itself, whose HOME is the test's: without a name here git guesses one from the host,
  // which works on a Mac and fails in a container ("Committer identity unknown")
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'user.email', 't@example.invalid');
  const commit = (name, text) => { fs.writeFileSync(path.join(root, name), text); git(root, 'add', '--', name); git(root, 'commit', '-q', '-m', name); };
  commit('gate.js', GATE);
  for (const [task, file] of Object.entries(files)) {
    git(root, 'checkout', '-q', '-b', task.toLowerCase(), 'main');
    commit(file, `${task}\n`);
  }
  git(root, 'checkout', '-q', 'main');
  const config = loadConfig({ cwd: root, env: {} });
  return { ...project, config, base: git(root, 'rev-parse', 'main') };
};

const autoGateFor = (project, tasks, { now = () => Date.now() + 10 * 60000, alive = () => false, machine = { gateIds: [], level: 'safe' }, spawnMerge, remote = false, live = null, reviewAt = new Date(Date.now() + 30000).toISOString() } = {}) => {
  const feed = [];
  const spawned = [];
  // the review began after every commit of the fixture, and its verdict is older than SETTLE_MS for now()
  const verdictAt = new Date(Date.now() + 60000).toISOString();
  const spawner = mergeSpawner({ repo: project.root, configFile: project.configFile, env: projectEnv(project, { AGENTDESK_GATE_NO_PREFLIGHT: '1', AGENTDESK_GATE_NO_CAFFEINATE: '1', AGENTDESK_MACHINE_LOCK: 'off', AGENTDESK_GATE_LOCK_WAIT_S: '0' }) });
  const auto = createAutoGate({
    stateDir: project.stateDir,
    enabled: () => loadConfig({ cwd: project.root, env: {} }).autoGate.enabled,
    readState: async () => ({ machine, tasks: tasks.map((id) => ({ id, status: 'In Progress' })), pipeline: { rows: live ? live.rows() : tasks.map((id) => row(id)) } }),
    readLines: async () => (live ? live.lines() : tasks.map((id) => line(id))),
    ...(live ? { markMerged: live.markMerged } : {}),
    readAgents: () => live ? live.readAgents() : tasks.flatMap((id) => [{ ...build(id), startedAt: '2026-01-01T00:00:00Z' }, { ...review(id), startedAt: reviewAt, verdictAt }]),
    readChecks: () => readJson(path.join(project.stateDir, 'checks.json')),
    repo: project.root, git: async (args) => git(project.root, ...args),
    remoteGate: () => remote,
    protectedBranches: () => ['main'],
    spawnMerge: spawnMerge || ((args, fd) => { spawned.push(args); return spawner(args, fd); }),
    feed: (kind, ref, text) => feed.push({ kind, ref, text }),
    translate: (language, key, vars) => `${key} ${JSON.stringify(vars)}`, language: 'en',
    startOf: () => 'start', alive, now, log: (text) => { throw new Error(text); },
  });
  return { auto, feed, spawned };
};

// A locked worktree as `merge` leaves it when it is killed before its `finally`: <tmp>/agentdesk-merge-XXXX/tree.
const leftMerge = (project, reason) => {
  const dir = path.join(fs.mkdtempSync(path.join(path.dirname(project.root), 'agentdesk-merge-')), 'tree');
  git(project.root, 'worktree', 'add', '-q', '--lock', '--reason', reason, '--detach', '--', dir, 'main');
  return dir;
};
const stubMerge = (spawned) => (args, fd) => {
  spawned.push(args);
  fs.writeSync(fd, 'merge: 1 gate run(s); merged: TASK-1; failing: none; left out: none\n');
  const child = new (require('events'))();
  child.pid = 0;
  setImmediate(() => child.emit('close', 0));
  return child;
};

// TASK-672 (audit P4-F2): the state was written before the child had listeners; a write that throws (a full disk) left a running batch
// that nobody listened to (a spawn error would end the server) and that no state named, so it was started again at each look.
test('a state that cannot be written stops the batch it just started, and the batch has its listeners before that', async () => {
  const project = setUp({ 'TASK-1': 'one.txt' });
  fs.mkdirSync(path.join(project.stateDir, 'auto-gate.json', 'in-the-way'), { recursive: true }); // rename onto it fails
  const kids = [];
  const spawnMerge = () => {
    const kid = new (require('events'))();
    kid.pid = 0;
    kid.killed = [];
    kid.kill = (signal) => { kid.killed.push(signal || 'SIGTERM'); return true; }; // no close: its end would write the state again
    kids.push(kid);
    return kid;
  };
  const { auto } = autoGateFor(project, ['TASK-1'], { spawnMerge });
  await assert.rejects(auto.tick(), /auto gate failed/);
  assert.equal(kids.length, 1);
  assert.deepEqual(kids[0].killed, ['SIGTERM'], 'the batch nobody could record is stopped');
  assert.ok(kids[0].listenerCount('error') > 0 && kids[0].listenerCount('close') > 0, 'listened to before the write');
});

test('a merge worktree whose merge died holds no start; one with no owner on record holds, and the feed says so once', async () => {
  const project = setUp({ 'TASK-1': 'one.txt' });
  let clock = Date.now() + 10 * 60000;
  const spawned = [];
  leftMerge(project, 'a merge (pid 999999, started Thu Jan  1 00:00:00 1970) is tested here');
  const { auto, feed } = autoGateFor(project, ['TASK-1'], { now: () => clock, spawnMerge: stubMerge(spawned) });
  assert.equal(await auto.tick(), 'started', 'the dead merge holds nothing');
  await waitFor(() => !auto.running() && feed.length === 2, { what: 'the end of the batch' });

  const other = setUp({ 'TASK-1': 'one.txt' });
  const dir = leftMerge(other, 'a merge is tested here');
  const held = autoGateFor(other, ['TASK-1'], { now: () => clock, spawnMerge: stubMerge(spawned) });
  assert.equal(await held.auto.tick(), 'a merge is under way');
  assert.deepEqual(held.feed, [], 'not at once');
  clock += 11 * 60000;
  assert.equal(await held.auto.tick(), 'a merge is under way');
  assert.equal(held.feed.length, 1);
  assert.equal(held.feed[0].kind, 'warn');
  assert.match(held.feed[0].text, /^autogate\.feed\.mergeUnknown /);
  assert.ok(held.feed[0].text.includes(fs.realpathSync.native(dir).replaceAll('\\', '/')), held.feed[0].text);
  clock += 60 * 60000;
  await held.auto.tick();
  assert.equal(held.feed.length, 1, 'once for the same worktree');
  assert.equal(spawned.length, 1);

  // a merge that runs (this very process): an info line only after a gate's usual time limit
  const third = setUp({ 'TASK-1': 'one.txt' });
  leftMerge(third, `a merge (pid ${process.pid}) is tested here`);
  const live = autoGateFor(third, ['TASK-1'], { now: () => clock, spawnMerge: stubMerge(spawned) });
  assert.equal(await live.auto.tick(), 'a merge is under way');
  clock += 30 * 60000;
  await live.auto.tick();
  assert.deepEqual(live.feed, [], 'not after 30 minutes');
  clock += 31 * 60000;
  await live.auto.tick();
  assert.deepEqual(live.feed.map(({ kind }) => kind), ['info']);
  assert.match(live.feed[0].text, new RegExp(`^autogate\\.feed\\.mergeHeld .*"pid":${process.pid}`));
});

// TASK-653 (decision-353): what was added after the review began. TASK-1 changes one.txt, CHANGELOG.md and docs/a.md; then its review
// begins, and main gets a commit with `files`. add(root, commit) puts something on the branch. records: the recorded runs, when they are
// not one build and its review.
const afterReview = async (files, add, records) => {
  const project = setUp({});
  const { root } = project;
  const put = (all) => { for (const [name, text] of Object.entries(all)) { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); git(root, 'add', '--', name); } };
  const commit = (all, message = 'c') => { put(all); git(root, 'commit', '-q', '-m', message); };
  commit({ 'one.txt': 'base\n', 'CHANGELOG.md': 'base\n', 'docs/a.md': 'base\n' });
  git(root, 'checkout', '-q', '-b', 'task-1');
  commit({ 'one.txt': 'task\n', 'CHANGELOG.md': 'task\n', 'docs/a.md': 'task\n' });
  await new Promise((resolve) => { setTimeout(resolve, 1100); }); // a reflog entry has whole seconds only
  const reviewAt = new Date().toISOString();
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  git(root, 'checkout', '-q', 'main');
  commit(files);
  git(root, 'checkout', '-q', 'task-1');
  // resolved: the files written over the merge before its commit; with none, git's own merge
  const mergeMain = (resolved = {}, from = 'main') => {
    try { git(root, 'merge', '-q', '--no-ff', '--no-commit', from); } catch { /* a conflict, resolved below */ }
    commit(resolved, 'Merge main');
  };
  add({ root, commit, mergeMain });
  git(root, 'checkout', '-q', 'main');
  const spawned = [];
  const live = records ? await records({ project, reviewAt }) : null;
  const { auto, feed } = autoGateFor(project, ['TASK-1'], { reviewAt, spawnMerge: stubMerge(spawned), live });
  const why = await auto.tick();
  const again = live && why.startsWith('only main was merged') ? await auto.tick() : ''; // the look after the one that marked the run
  if ([why, again].includes('started')) await waitFor(() => !auto.running() && feed.at(-1).kind === 'done', { what: 'the end of the batch' });
  return { why, again, live, spawned, carried: feed.filter(({ text }) => text.startsWith('autogate.feed.carried')) };
};
const DROPPED = 'nothing to gate: TASK-1 task-1 moved after its review began';

test('clean merges of main after the review keep its verdict, and the feed says so', async () => {
  const { why, spawned, carried } = await afterReview({ 'other.txt': 'main\n' }, ({ root, mergeMain }) => {
    mergeMain();
    git(root, 'checkout', '-q', 'main');
    git(root, 'commit', '-q', '--allow-empty', '-m', 'more');
    git(root, 'checkout', '-q', 'task-1');
    mergeMain();
  });
  assert.equal(why, 'started');
  assert.equal(spawned.length, 1);
  assert.deepEqual(carried, [{ kind: 'info', ref: 'TASK-1', text: 'autogate.feed.carried {"task":"TASK-1","branch":"task-1","merges":2,"files":""}' }]);
});

test('a merge of main whose conflicts were resolved in the changelog and the docs only keeps the verdict', async () => {
  const { why, carried } = await afterReview({ 'CHANGELOG.md': 'main\n', 'docs/a.md': 'main\n', 'other.txt': 'main\n' }, ({ mergeMain }) => mergeMain({ 'CHANGELOG.md': 'main\ntask\n', 'docs/a.md': 'main\ntask\n' }));
  assert.equal(why, 'started');
  assert.deepEqual(carried.map(({ text }) => text), ['autogate.feed.carriedDocs {"task":"TASK-1","branch":"task-1","merges":1,"files":"CHANGELOG.md, docs/a.md"}']);
});

test('anything else added after the review drops the verdict as before', async () => {
  const datedBack = (run) => {
    const before = process.env.GIT_COMMITTER_DATE;
    process.env.GIT_COMMITTER_DATE = '2001-01-01T00:00:00Z';
    try { run(); } finally { if (before === undefined) delete process.env.GIT_COMMITTER_DATE; else process.env.GIT_COMMITTER_DATE = before; }
  };
  const cases = [
    ['a commit of its own', { 'other.txt': 'main\n' }, ({ commit }) => commit({ 'two.txt': 'x\n' })],
    ['a commit of its own under a clean merge', { 'other.txt': 'main\n' }, ({ commit, mergeMain }) => { commit({ 'two.txt': 'x\n' }); mergeMain(); }],
    ['a conflict resolved in code', { 'one.txt': 'main\n' }, ({ mergeMain }) => mergeMain({ 'one.txt': 'main\ntask\n' })],
    ['conflicts in the changelog and in code', { 'one.txt': 'main\n', 'CHANGELOG.md': 'main\n' }, ({ mergeMain }) => mergeMain({ 'one.txt': 'both\n', 'CHANGELOG.md': 'both\n' })],
    ['a hand edit inside a merge without conflict', { 'other.txt': 'main\n' }, ({ mergeMain }) => mergeMain({ 'one.txt': 'edited\n' })],
    ['a hand edit of a doc that had no conflict', { 'other.txt': 'main\n' }, ({ mergeMain }) => mergeMain({ 'docs/a.md': 'edited\n' })],
    ['a merge of another branch', { 'other.txt': 'main\n' }, ({ root, commit, mergeMain }) => {
      git(root, 'checkout', '-q', '-b', 'side', 'main');
      commit({ 'side.txt': 'x\n' });
      git(root, 'checkout', '-q', 'task-1');
      mergeMain({}, 'side');
    }],
    ['a commit with a date from before the review, under a clean merge', { 'other.txt': 'main\n' }, ({ root, mergeMain }) => {
      datedBack(() => git(root, 'commit', '-q', '--allow-empty', '-m', 'dated back'));
      mergeMain();
    }],
    ['a reset to an older commit with a date from before the review, under a clean merge', { 'other.txt': 'main\n' }, ({ root, mergeMain }) => {
      datedBack(() => git(root, 'reset', '-q', '--hard', 'HEAD~1'));
      mergeMain();
    }],
  ];
  for (const [what, files, add] of cases) {
    const { why, spawned, carried } = await afterReview(files, add);
    assert.deepEqual([why, spawned.length, carried.length], [DROPPED, 0, 0], what);
  }
});

// The flow of a left-out branch: an agent recorded as executor merges main after the `pass`. The row and the «Ready now» lines come from
// the recorded runs (stageFromRuns, buildSnapshot), as in the server.
const afterMerger = (files, add) => afterReview(files, add, async ({ project, reviewAt }) => {
  const file = path.join(project.stateDir, 'agents.json');
  const later = (seconds) => new Date(Date.now() + seconds * 1000).toISOString();
  const runs = [
    { ...build('TASK-1'), startedAt: '2026-01-01T00:00:00Z' },
    { ...review('TASK-1'), startedAt: reviewAt, verdictAt: later(60), updatedAt: later(60) },
    { ...build('TASK-1'), id: 'merger', startedAt: later(70), updatedAt: later(80) },
  ];
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(Object.fromEntries(runs.map((run) => [run.id, run]))));
  const readAgents = () => Object.values(readJson(file));
  const rows = () => { const { step, state } = stageFromRuns(readAgents()); return [row('TASK-1', { step, state })]; };
  const lines = () => buildSnapshot({ machine: { gateIds: [] }, tasks: [{ id: 'TASK-1', title: 'one', status: 'In Progress', labels: [], dependencies: [] }], pipeline: { rows: rows() }, workers: [] }, { gateRuns: { fast: [{ seconds: 60 }] } }).items.map(({ id, action }) => line(id, action));
  assert.deepEqual(lines(), [line('TASK-1', 'start-review')], 'the merger counts as a build until git was asked');
  return { readAgents, rows, lines, markMerged: (builds, at) => markMerged(project.stateDir, builds, at) };
});

test('an executor that only merged main after the pass keeps the verdict: the task is at its gate again and the batch starts', async () => {
  const docs = { 'CHANGELOG.md': 'main\n', 'docs/a.md': 'main\n' };
  for (const [what, files, resolved, key] of [
    ['a clean merge', { 'other.txt': 'main\n' }, {}, 'autogate.feed.carried '],
    ['conflicts in the changelog and docs', docs, { 'CHANGELOG.md': 'both\n', 'docs/a.md': 'both\n' }, 'autogate.feed.carriedDocs '],
  ]) {
    const { why, again, spawned, carried, live } = await afterMerger(files, ({ mergeMain }) => mergeMain(resolved));
    assert.deepEqual([why, again], ['only main was merged after the review: TASK-1', 'started'], what);
    assert.deepEqual([live.rows()[0].step, live.lines()], [2, [line('TASK-1')]], what);
    assert.equal(spawned.length, 1, what);
    assert.equal(carried.length, 1, what);
    assert.ok(carried[0].text.startsWith(key), what);
  }
});

test('an executor that also changed code after the pass drops the verdict: the task waits for its review', async () => {
  for (const [what, files, add] of [
    ['a commit beside the merge', { 'other.txt': 'main\n' }, ({ commit, mergeMain }) => { mergeMain(); commit({ 'two.txt': 'x\n' }); }],
    ['a conflict resolved in code', { 'one.txt': 'main\n' }, ({ mergeMain }) => mergeMain({ 'one.txt': 'both\n' })],
  ]) {
    const { why, spawned, live } = await afterMerger(files, add);
    assert.deepEqual([why, spawned.length], ['no branch waits for a gate', 0], what);
    assert.deepEqual([live.rows()[0].step, live.lines()], [1, [line('TASK-1', 'start-review')]], what);
    assert.ok(live.readAgents().every((run) => !run.mainMergeOnly), what);
  }
});

test('a git that cannot answer, or an unknown reflog, never keeps a verdict', async () => {
  const tip = 'a'.repeat(40);
  assert.equal(await carriedVerdict({ git: async () => '', commonDir: '/nowhere', branch: 'task-1', tip, from: Date.now(), main: 'main' }), null);
  // a kept verdict is good for its own tip and its own review only
  const moves = movesFor(['TASK-1'], 1), from = NOW - 20 * 60000;
  const kept = { tip: tipOf('TASK-1'), from, merges: 1, docs: [] };
  assert.equal(pick({ moves, carried: new Map([['TASK-1', kept]]) }).pairs.length, 1);
  for (const other of [{ ...kept, tip }, { ...kept, from: from - 1 }]) assert.equal(pick({ moves, carried: new Map([['TASK-1', other]]) }).pairs.length, 0);
});

// TASK-652: a merge that moved main past tests failing on main too says so in the feed, beside its result line
test('tests that fail on main too, named by `merge`, get a feed line of their own', async () => {
  const project = setUp({ 'TASK-1': 'one.txt' });
  const spawned = [];
  const spawnMerge = (args, fd) => {
    spawned.push(args);
    fs.writeSync(fd, 'merge: also fails on main: a | b (not counted against TASK-1)\nmerge: 1 gate run(s); merged: TASK-1; failing: none; left out: none\n');
    const child = new (require('events'))();
    child.pid = 0;
    setImmediate(() => child.emit('close', 0));
    return child;
  };
  const { auto, feed } = autoGateFor(project, ['TASK-1'], { spawnMerge });
  assert.equal(await auto.tick(), 'started');
  await waitFor(() => !auto.running() && feed.length === 3, { what: 'the end of the batch' });
  assert.deepEqual(feed.slice(1).map(({ kind, text }) => [kind, text]), [['done', 'autogate.feed.merged {"tasks":"TASK-1"}'], ['warn', 'autogate.feed.mainAlsoFails {"tests":"a | b","tasks":"TASK-1"}']]);
});

test('the real `merge` on a fixture repo: one batch, bisected on its fail, a feed line at the start and at the end, and no second try', async () => {
  const project = setUp({ 'TASK-1': 'one.txt', 'TASK-2': 'bad.txt', 'TASK-3': 'three.txt' });
  const { auto, feed, spawned } = autoGateFor(project, ['TASK-1', 'TASK-2', 'TASK-3']);
  assert.equal(await auto.tick(), 'started');
  const tips = ['task-1', 'task-2', 'task-3'].map((branch) => git(project.root, 'rev-parse', branch));
  assert.deepEqual(spawned, [['TASK-1:task-1', 'TASK-2:task-2', 'TASK-3:task-3', ...tips.map((tip, i) => `--tip=TASK-${i + 1}:${tip}`)]]);
  assert.equal(await auto.tick(), 'its batch runs', 'one batch at a time, and no git while it runs');
  await waitFor(() => !auto.running() && feed.length === 2, { timeoutMs: 120000, what: 'the end of the batch' });
  assert.deepEqual(feed.map(({ kind, ref }) => [kind, ref]), [['info', ''], ['warn', '']]);
  assert.match(feed[0].text, /^autogate\.feed\.start .*TASK-1, TASK-2, TASK-3/);
  assert.equal(feed[1].text, 'autogate.feed.partly {"merged":"TASK-1, TASK-3","failed":"TASK-2","left":"-","pending":"-"}');
  assert.deepEqual(git(project.root, 'log', '--first-parent', '--format=%s', `${project.base}..main`).split('\n').reverse(), ['Merge TASK-1: branch task-1', 'Merge TASK-3: branch task-3']);
  const state = readJson(path.join(project.stateDir, STATE_FILE));
  assert.equal(state.running, null);
  assert.deepEqual(state.tried.map(({ tasks, outcome }) => [tasks, outcome]), [[['TASK-1', 'TASK-2', 'TASK-3'], 'partly']]);
  // TASK-637: the whole result and the lane stay with the set, for the coordinator's wake lines (lib/work-events.js)
  assert.deepEqual([state.tried[0].merged, state.tried[0].failed, state.tried[0].left, state.tried[0].lane], [['TASK-1', 'TASK-3'], ['TASK-2'], [], 'local']);
  assert.ok(state.tried[0].endedAt);
  // the records still say the same three wait (as a stale read would): the same tips are never started again
  assert.match(await auto.tick(), /^tried already: /);
  assert.equal(spawned.length, 1);
});

test('a set that stopped before it could say is tried once more after a wait; one that failed or merged never again', async () => {
  const project = setUp({ 'TASK-1': 'one.txt' });
  let clock = Date.now() + 10 * 60000;
  const outputs = ['merge: 1 gate run(s); merged: none; failing: none; left out: none; not tried: TASK-1; stopped: not-run\n', 'merge: 1 gate run(s); merged: none; failing: none; left out: none; not tried: TASK-1; stopped: moved\n'];
  const spawned = [];
  const spawnMerge = (args, fd) => {
    spawned.push(args);
    fs.writeSync(fd, outputs[spawned.length - 1]);
    const child = new (require('events'))();
    child.pid = 0;
    setImmediate(() => child.emit('close', 1));
    return child;
  };
  const { auto, feed } = autoGateFor(project, ['TASK-1'], { now: () => clock, spawnMerge });
  const ended = async (n) => waitFor(() => !auto.running() && feed.length === n, { what: `feed line ${n}` });
  assert.equal(await auto.tick(), 'started');
  await ended(2);
  assert.match(feed[1].text, /^autogate\.feed\.notRun .*stopped: not-run/);
  assert.match(await auto.tick(), /^tried already/, 'not at once');
  clock += RETRY_AFTER_MS;
  assert.equal(await auto.tick(), 'started', 'once more after the wait');
  await ended(4);
  clock += RETRY_AFTER_MS * 10;
  assert.match(await auto.tick(), /^tried already/, 'and only once');
  assert.equal(spawned.length, 2);
  assert.deepEqual(readJson(path.join(project.stateDir, STATE_FILE)).tried.map(({ outcome, retry }) => [outcome, Boolean(retry)]), [['not-run', false], ['not-run', true]]);
});

test('off by default and when switched off; an earlier server\'s batch is waited for, and one that ended unseen gets its line', async () => {
  const project = setUp({ 'TASK-1': 'one.txt' }, {});
  assert.equal(project.config.autoGate.enabled, false, 'off unless the config says true');
  const { auto, spawned, feed } = autoGateFor(project, ['TASK-1']);
  assert.equal(await auto.tick(), 'off');
  fs.writeFileSync(project.configFile, JSON.stringify({ ...readJson(project.configFile), autoGate: { enabled: false } }));
  assert.equal(await auto.tick(), 'off', 'read again on each look');
  assert.equal(spawned.length, 0);

  const on = setUp({ 'TASK-1': 'one.txt' });
  fs.mkdirSync(on.stateDir, { recursive: true });
  fs.writeFileSync(path.join(on.stateDir, STATE_FILE), JSON.stringify({ running: { pid: 424242, key: 'k', tasks: ['TASK-7'], startedAt: '2026-12-27T09:00:00.000Z' }, tried: [{ key: 'k', tasks: ['TASK-7'], at: '2026-12-27T09:00:00.000Z' }] }));
  const waiting = autoGateFor(on, ['TASK-1'], { alive: () => true });
  assert.equal(await waiting.auto.tick(), 'a batch of an earlier server runs');
  const busy = autoGateFor(on, ['TASK-1'], { machine: { gateIds: ['TASK-9'], level: 'safe' } });
  assert.equal(await busy.auto.tick(), 'a gate runs (TASK-9)');
  assert.deepEqual(busy.feed.map(({ kind, text }) => [kind, text]), [['warn', `autogate.feed.unknown ${JSON.stringify({ tasks: 'TASK-7', log: path.join('logs', 'auto-gate.log') })}`]]);
  assert.equal(readJson(path.join(on.stateDir, STATE_FILE)).running, null);
  assert.equal(readJson(path.join(on.stateDir, STATE_FILE)).tried[0].outcome, 'unknown', 'its end is told to the coordinator as unknown');
  const high = autoGateFor(on, ['TASK-1'], { machine: { gateIds: [], level: 'high' } });
  assert.equal(await high.auto.tick(), 'the load is high');
  assert.equal(feed.length + waiting.spawned.length + busy.spawned.length + high.spawned.length, 0);
});

test('with the remote gate the load level holds nothing; the load guard, a running gate and a merge still do (decision-265)', async () => {
  const project = setUp({ 'TASK-1': 'one.txt' });
  const hold = (machine) => autoGateFor(project, ['TASK-1'], { remote: true, machine, spawnMerge: () => { throw new Error('nothing may start'); } }).auto.tick();
  assert.equal(await hold({ gateIds: [], level: 'danger', guard: { active: true } }), 'the load guard acts');
  assert.equal(await hold({ gateIds: ['TASK-9'], level: 'high' }), 'a gate runs (TASK-9)');
  assert.equal(holdOf({ machine: { gateIds: [], level: 'high' }, remote: true, mergeBusy: true }), 'a merge is under way');
  for (const level of ['high', 'danger', undefined]) assert.equal(holdOf({ machine: { gateIds: [], level }, remote: true }), '', String(level));
  assert.equal(holdOf({ machine: { gateIds: [], level: 'high' } }), 'the load is high', 'without the remote gate as before');
  const child = { pid: 424243, on: () => {} };
  const { auto } = autoGateFor(project, ['TASK-1'], { remote: true, machine: { gateIds: [], level: 'high' }, spawnMerge: () => child });
  assert.equal(await auto.tick(), 'started');
});

test('the server reads the remote gate as `merge` does: a real true in gate.remote.enabled, read again each time', () => {
  const project = makeProject({ config: { language: 'en' } });
  const deps = serverDeps({ stateDir: project.stateDir, configFile: project.configFile, repo: project.root, language: 'en', translate: (language, key) => key });
  assert.equal(deps.remoteGate(), false);
  for (const [gate, remote] of [[{ remote: { enabled: true } }, true], [{ remote: { enabled: 'true' } }, false], [{ remote: { enabled: false } }, false], [{}, false]]) {
    fs.writeFileSync(project.configFile, JSON.stringify({ name: 'temp', language: 'en', gate }));
    assert.equal(deps.remoteGate(), remote, JSON.stringify(gate));
  }
  fs.writeFileSync(project.configFile, '{ "gate": {');
  assert.equal(deps.remoteGate(), false);
});

test('the server\'s switch is the file as it is now: off when unset, broken or false, on for true and { enabled: true }', () => {
  const project = makeProject({ config: { language: 'en' } });
  const deps = serverDeps({ stateDir: project.stateDir, configFile: project.configFile, repo: project.root, language: 'en', translate: (language, key) => key, startTime: () => 'Tue Dec 29 12:27:03 2026' });
  const write = (value) => fs.writeFileSync(project.configFile, typeof value === 'string' ? value : JSON.stringify({ name: 'temp', language: 'en', ...value }));
  assert.equal(deps.enabled(), false);
  for (const [value, enabled] of [[{ autoGate: true }, true], [{ autoGate: { enabled: true } }, true], [{ autoGate: false }, false], [{ autoGate: 'true' }, false], ['{ "autoGate": tr', false]]) {
    write(value);
    assert.equal(deps.enabled(), enabled, JSON.stringify(value));
  }
  write({ protectedBranches: ['main', 'release'] });
  assert.deepEqual(deps.protectedBranches(), ['main', 'release']);
  assert.equal(deps.alive(process.pid, 'Tue Dec 29 12:27:03 2026'), true);
  assert.equal(deps.alive(process.pid, 'Mon Jan  1 00:00:00 2001'), false, 'its pid, another process');
});

test('a batch of an earlier server is known by its start time, however that was written (TASK-650)', () => {
  const project = makeProject({ config: { language: 'en' } });
  let now = 'Tue Dec 29 12:27:03 2026';
  const deps = serverDeps({ stateDir: project.stateDir, configFile: project.configFile, repo: project.root, language: 'en', translate: (language, key) => key, startTime: () => now });
  const alive = (start, format) => deps.alive(process.pid, start, format);
  assert.equal(alive('Tue 29 Dec 14:27:03 2026'), true, 'another zone and word order: the same process');
  assert.equal(alive('Tue 29 Dec 14:31:40 2026'), false, 'another process');
  assert.equal(alive('Tue Dec 29 12:12:03 2026', START_FORMAT), false, 'read here too: the text must be the same');
  assert.equal(alive('화 12월 29 14시 27분 03초 2026'), null, 'a form read nowhere here: not known');
  now = '';
  assert.equal(alive('Tue Dec 29 12:27:03 2026', START_FORMAT), null, '`ps` gave no answer: not known');
});

test('a batch that cannot be checked holds the gate as long as any gate can run, then counts as gone, with why (TASK-650)', async () => {
  const project = setUp({ 'TASK-1': 'one.txt' });
  fs.mkdirSync(project.stateDir, { recursive: true });
  const startedAt = '2026-12-27T09:00:00.000Z';
  fs.writeFileSync(path.join(project.stateDir, STATE_FILE), JSON.stringify({ running: { pid: 424242, key: 'k', tasks: ['TASK-7'], startedAt }, tried: [{ key: 'k', tasks: ['TASK-7'], at: startedAt }] }));
  const after = (ms) => autoGateFor(project, ['TASK-1'], { alive: () => null, now: () => Date.parse(startedAt) + ms, machine: { gateIds: ['TASK-9'], level: 'safe' } });
  const held = after(MAX_UNVERIFIED_HOLD_MS);
  assert.equal(await held.auto.tick(), 'a batch of an earlier server runs');
  assert.equal(held.feed.length, 0);
  const late = after(MAX_UNVERIFIED_HOLD_MS + 1);
  assert.equal(await late.auto.tick(), 'a gate runs (TASK-9)');
  assert.deepEqual(late.feed.map(({ kind, text }) => [kind, text]), [['warn', `autogate.feed.unverified ${JSON.stringify({ pid: 424242, hours: 3, tasks: 'TASK-7', log: path.join('logs', 'auto-gate.log') })}`]]);
  assert.equal(readJson(path.join(project.stateDir, STATE_FILE)).running, null);
  assert.equal(readJson(path.join(project.stateDir, STATE_FILE)).tried[0].outcome, 'unknown');
});


// TASK-676 (audit P4-F3, L-E): a time written while the clock was ahead holds nothing back
test('a record or a verdict dated in the future holds no start', () => {
  const safe = { gateIds: [], level: 'safe' };
  const future = new Date(NOW + 2 * 86400000).toISOString();
  assert.equal(holdOf({ machine: safe, checks: { 'TASK-1': { finishedAt: future } }, now: NOW }), '');
  assert.equal(holdOf({ machine: safe, checks: { 'TASK-1': { finishedAt: future }, 'TASK-2': { finishedAt: at(1) } }, now: NOW }), 'a gate ended a moment ago', 'a real recent end still counts');
  assert.equal(pick({ agents: [build('TASK-1'), review('TASK-1', 'pass', 20, { verdictAt: future })] }).pairs.length, 1);
});

// TASK-676 (audit P4-F4): with reftable a branch has no reflog file, so nothing could ever be gated
test('a repository that keeps its refs as reftable is said once in the feed', async () => {
  const project = setUp({ 'TASK-1': 'one.txt' });
  const feed = [];
  const auto = createAutoGate({
    stateDir: project.stateDir, repo: project.root, enabled: () => true,
    readState: async () => ({ machine: { gateIds: [], level: 'safe' }, tasks: [], pipeline: { rows: [] } }),
    readLines: async () => [line('TASK-1')], readAgents: () => [], readChecks: () => ({}), protectedBranches: () => ['main'],
    git: async (args) => (args.includes('--show-ref-format') ? 'reftable\n' : ''),
    feed: (kind, ref, text) => feed.push(`${kind} ${text}`), translate: (language, key) => key, language: 'en', log: (text) => { throw new Error(text); },
  });
  assert.match(await auto.tick(), /reftable/);
  assert.match(await auto.tick(), /reftable/);
  assert.deepEqual(feed, ['warn autogate.feed.reftable']);
});
