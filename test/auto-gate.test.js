// TASK-550: the server starts the next batch gate by itself (lib/auto-gate.js). Which branches go in (a reviewer's `pass` and nothing
// after it), when nothing starts (a gate, a merge, the load, the switch), one try per set of tips, and the real `merge` command on a
// fixture repo with its feed lines.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { git, makeProject, projectEnv, waitFor, readJson } = require('./helpers');
const {
  createAutoGate, serverDeps, pickBatch, holdOf, keyOf, verdictOf, mergeUnderWay, refsOf, resultOf, mergeSpawner, STATE_FILE, SETTLE_MS, MAX_BATCH,
} = require('../plugin/monitor/lib/auto-gate');
const { loadConfig } = require('../plugin/monitor/lib/config');

const NOW = Date.parse('2026-12-27T10:00:00Z');
const at = (minutesAgo) => new Date(NOW - minutesAgo * 60000).toISOString();
const build = (task, minutesAgo = 30) => ({ id: `b-${task}`, role: 'executor', status: 'done', task, startedAt: at(minutesAgo), updatedAt: at(minutesAgo - 5) });
const review = (task, verdict = 'pass', minutesAgo = 20, extra = {}) => ({ id: `r-${task}`, role: 'reviewer', status: 'done', task, startedAt: at(minutesAgo), updatedAt: at(minutesAgo - 4), ...(verdict ? { verdict, verdictAt: at(minutesAgo - 5) } : {}), ...extra });
const row = (id, extra = {}) => ({ id, step: 2, state: 'wait', local: false, branch: id.toLowerCase(), ...extra });
const line = (item, action = 'task-gate') => ({ item, action });
const refsFor = (ids, minutesAgo = 40) => new Map(ids.map((id) => [id.toLowerCase(), { tip: `${id.slice(5)}`.padEnd(40, 'a'), at: NOW - minutesAgo * 60000 }]));

test('a reviewed branch with nothing after its pass verdict goes in, in the order of «Ready now»', () => {
  const ids = ['TASK-2', 'TASK-1'];
  const { pairs, skipped } = pickBatch({ lines: ids.map((id) => line(id)), rows: ids.map((id) => row(id)), agents: ids.flatMap((id) => [build(id), review(id)]), refs: refsFor(ids), now: NOW });
  assert.deepEqual(pairs.map(({ task, branch }) => `${task}:${branch}`), ['TASK-2:task-2', 'TASK-1:task-1']);
  assert.deepEqual(skipped, []);
  assert.equal(keyOf(pairs), keyOf([...pairs].reverse()), 'the set, not its order');
});

test('never without a recorded pass, nor after a later commit, a later build or a resumed review', () => {
  const cases = [
    ['no verdict', [build('TASK-1'), review('TASK-1', '')], 'no recorded review verdict'],
    ['changes', [build('TASK-1'), review('TASK-1', 'changes')], 'the review verdict is changes'],
    ['a build after the review', [review('TASK-1', 'pass', 40), build('TASK-1', 10)], 'no recorded review verdict'],
    ['resumed after its verdict', [build('TASK-1'), review('TASK-1', 'pass', 20, { resumedAt: at(2) })], 'no recorded review verdict'],
    ['still working', [build('TASK-1'), { ...review('TASK-1'), status: 'working' }], 'no recorded review verdict'],
  ];
  for (const [what, agents, why] of cases) {
    const { pairs, skipped } = pickBatch({ lines: [line('TASK-1')], rows: [row('TASK-1')], agents, refs: refsFor(['TASK-1']), now: NOW });
    assert.deepEqual([pairs, skipped], [[], [{ task: 'TASK-1', why }]], what);
  }
  const later = pickBatch({ lines: [line('TASK-1')], rows: [row('TASK-1')], agents: [build('TASK-1'), review('TASK-1')], refs: refsFor(['TASK-1'], 1), now: NOW });
  assert.deepEqual(later.skipped, [{ task: 'TASK-1', why: 'commits after the review' }]);
  const fresh = pickBatch({ lines: [line('TASK-1')], rows: [row('TASK-1')], agents: [build('TASK-1', 10), review('TASK-1', 'pass', 6)], refs: refsFor(['TASK-1'], 9), now: NOW });
  assert.deepEqual(fresh.skipped, [{ task: 'TASK-1', why: 'reviewed a moment ago' }]);
  assert.equal(verdictOf([build('TASK-1'), review('TASK-1')]).verdict, 'pass');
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
  const agents = [build('TASK-1'), review('TASK-1')];
  for (const [given, why] of cases) assert.deepEqual(pickBatch({ lines: [line('TASK-1')], rows: [given], agents, refs: refsFor(['TASK-1']), now: NOW }).skipped, [{ task: 'TASK-1', why }], why);
  const held = pickBatch({ lines: [line('TASK-1')], rows: [row('TASK-1')], tasks: [{ id: 'TASK-1', labels: ['hold'] }], agents, refs: refsFor(['TASK-1']), now: NOW });
  assert.deepEqual(held.skipped, [{ task: 'TASK-1', why: 'it is held' }]);
  assert.deepEqual(pickBatch({ lines: [line('TASK-1', 'merge'), line('TASK-1', 'start-review')], rows: [row('TASK-1')], agents, refs: refsFor(['TASK-1']), now: NOW }), { pairs: [], skipped: [] });
  const many = Array.from({ length: MAX_BATCH + 2 }, (_, i) => `TASK-${i + 1}`);
  const full = pickBatch({ lines: many.map((id) => line(id)), rows: many.map((id) => row(id)), agents: many.flatMap((id) => [build(id), review(id)]), refs: refsFor(many), now: NOW });
  assert.equal(full.pairs.length, MAX_BATCH);
  assert.deepEqual(full.skipped.map(({ why }) => why), ['the batch is full', 'the batch is full']);
});

test('nothing starts while a gate or a merge runs, the load is not safe, the guard acts, or a gate just ended', () => {
  const safe = { gateIds: [], level: 'safe', guard: { active: false } };
  assert.equal(holdOf({ machine: safe, now: NOW }), '');
  assert.equal(holdOf({ machine: { ...safe, gateIds: ['MAIN'] }, now: NOW }), 'a gate runs (MAIN)');
  assert.equal(holdOf({ machine: safe, mergeBusy: true, now: NOW }), 'a merge is under way');
  assert.equal(holdOf({ machine: { ...safe, guard: { active: true } }, now: NOW }), 'the load guard acts');
  assert.equal(holdOf({ machine: { ...safe, level: 'high' }, now: NOW }), 'the load is high');
  assert.equal(holdOf({ machine: safe, checks: { 'TASK-1': { finishedAt: at(1) } }, now: NOW }), 'a gate ended a moment ago');
  assert.equal(holdOf({ machine: safe, checks: { 'TASK-1': { finishedAt: new Date(NOW - SETTLE_MS - 1000).toISOString() } }, now: NOW }), '');

  const porcelain = (reason, extra = '') => `worktree /r\nHEAD 1\nbranch refs/heads/main\n\nworktree /t/tree\nHEAD 2\ndetached\nlocked ${reason}\n${extra}`;
  assert.equal(mergeUnderWay(porcelain('a merge of a batch is tested here')), true);
  assert.equal(mergeUnderWay(porcelain('a batch of merges is built here')), true);
  assert.equal(mergeUnderWay(porcelain('a merge is tested here')), true);
  assert.equal(mergeUnderWay(porcelain('a merge is tested here', 'prunable gitdir file points to non-existent location\n')), false, 'its folder is gone');
  assert.equal(mergeUnderWay(porcelain('someone else')), false);
  assert.deepEqual([...refsOf('task-1\0abc\x001766829600\nmain\0def\x000\n')], [['task-1', { tip: 'abc', at: 1766829600000 }], ['main', { tip: 'def', at: 0 }]]);
});

test('what `merge` printed is read back', () => {
  assert.deepEqual(resultOf('merge: x\nmerge: 1 gate run(s); merged: TASK-1, TASK-2; failing: none; left out: none\n', 0), { outcome: 'merged', merged: ['TASK-1', 'TASK-2'], failed: [], left: [], pending: [], why: '' });
  assert.equal(resultOf('merge: 4 gate run(s); merged: TASK-1; failing: TASK-2; left out: TASK-3; not tried: TASK-4\n', 1).outcome, 'partly');
  assert.deepEqual(resultOf('merge: 4 gate run(s); merged: TASK-1; failing: TASK-2; left out: TASK-3; not tried: TASK-4\n', 1).pending, ['TASK-4']);
  assert.equal(resultOf('merge: 1 gate run(s); merged: none; failing: TASK-1; left out: none\n', 1).outcome, 'none');
  assert.deepEqual(resultOf('merge: the main checkout is on "x", not on a protected branch\n', 1), { outcome: 'not-run', merged: [], failed: [], left: [], pending: [], why: 'the main checkout is on "x", not on a protected branch' });
  assert.equal(resultOf('', 1).why, 'merge ended with code 1');
});

// A fixture project: main, a gate that fails when bad.txt is there, and one branch per task committed before its review.
const GATE = "process.exit(require('fs').existsSync('bad.txt') ? 1 : 0)\n";
const setUp = (files, extra = { autoGate: true }) => {
  const project = makeProject({ withGit: true, config: { language: 'en', ...extra, gate: { lanes: { full: { command: 'node gate.js' } } } } });
  const { root } = project;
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

const autoGateFor = (project, tasks, { now = () => Date.now() + 10 * 60000, alive = () => false, machine = { gateIds: [], level: 'safe' }, spawnMerge } = {}) => {
  const feed = [];
  const spawned = [];
  const verdictAt = new Date(Date.now() + 60000).toISOString(); // after every commit of the fixture, and older than SETTLE_MS for now()
  const spawner = mergeSpawner({ repo: project.root, configFile: project.configFile, env: projectEnv(project, { AGENTDESK_GATE_NO_PREFLIGHT: '1', AGENTDESK_GATE_NO_CAFFEINATE: '1', AGENTDESK_MACHINE_LOCK: 'off', AGENTDESK_GATE_LOCK_WAIT_S: '0' }) });
  const auto = createAutoGate({
    stateDir: project.stateDir,
    enabled: () => loadConfig({ cwd: project.root, env: {} }).autoGate.enabled,
    readState: async () => ({ machine, tasks: tasks.map((id) => ({ id, status: 'In Progress' })), pipeline: { rows: tasks.map((id) => row(id)) } }),
    readLines: async () => tasks.map((id) => line(id)),
    readAgents: () => tasks.flatMap((id) => [{ ...build(id), startedAt: '2026-01-01T00:00:00Z' }, { ...review(id), startedAt: '2026-01-01T01:00:00Z', verdictAt }]),
    readChecks: () => readJson(path.join(project.stateDir, 'checks.json')),
    git: async (args) => git(project.root, ...args),
    protectedBranches: () => ['main'],
    spawnMerge: spawnMerge || ((args, fd) => { spawned.push(args); return spawner(args, fd); }),
    feed: (kind, ref, text) => feed.push({ kind, ref, text }),
    translate: (language, key, vars) => `${key} ${JSON.stringify(vars)}`, language: 'en',
    startOf: () => 'start', alive, now, log: (text) => { throw new Error(text); },
  });
  return { auto, feed, spawned };
};

test('the real `merge` on a fixture repo: one batch, bisected on its fail, a feed line at the start and at the end, and no second try', async () => {
  const project = setUp({ 'TASK-1': 'one.txt', 'TASK-2': 'bad.txt', 'TASK-3': 'three.txt' });
  const { auto, feed, spawned } = autoGateFor(project, ['TASK-1', 'TASK-2', 'TASK-3']);
  assert.equal(await auto.tick(), 'started');
  assert.deepEqual(spawned, [['TASK-1:task-1', 'TASK-2:task-2', 'TASK-3:task-3']]);
  assert.equal(await auto.tick(), 'its batch runs', 'one batch at a time, and no git while it runs');
  await waitFor(() => !auto.running() && feed.length === 2, { timeoutMs: 120000, what: 'the end of the batch' });
  assert.deepEqual(feed.map(({ kind, ref }) => [kind, ref]), [['info', ''], ['warn', '']]);
  assert.match(feed[0].text, /^autogate\.feed\.start .*TASK-1, TASK-2, TASK-3/);
  assert.equal(feed[1].text, 'autogate.feed.partly {"merged":"TASK-1, TASK-3","failed":"TASK-2","left":"-","pending":"-"}');
  assert.deepEqual(git(project.root, 'log', '--first-parent', '--format=%s', `${project.base}..main`).split('\n').reverse(), ['Merge TASK-1: branch task-1', 'Merge TASK-3: branch task-3']);
  const state = readJson(path.join(project.stateDir, STATE_FILE));
  assert.equal(state.running, null);
  assert.deepEqual(state.tried.map(({ tasks, outcome }) => [tasks, outcome]), [[['TASK-1', 'TASK-2', 'TASK-3'], 'partly']]);
  // the records still say the same three wait (as a stale read would): the same tips are never started again
  assert.match(await auto.tick(), /^tried already: /);
  assert.equal(spawned.length, 1);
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
  fs.writeFileSync(path.join(on.stateDir, STATE_FILE), JSON.stringify({ running: { pid: 424242, key: 'k', tasks: ['TASK-7'] }, tried: [] }));
  const waiting = autoGateFor(on, ['TASK-1'], { alive: () => true });
  assert.equal(await waiting.auto.tick(), 'a batch of an earlier server runs');
  const busy = autoGateFor(on, ['TASK-1'], { machine: { gateIds: ['TASK-9'], level: 'safe' } });
  assert.equal(await busy.auto.tick(), 'a gate runs (TASK-9)');
  assert.deepEqual(busy.feed.map(({ kind, text }) => [kind, text]), [['warn', 'autogate.feed.unknown {"tasks":"TASK-7","log":"logs/auto-gate.log"}']]);
  assert.equal(readJson(path.join(on.stateDir, STATE_FILE)).running, null);
  const high = autoGateFor(on, ['TASK-1'], { machine: { gateIds: [], level: 'high' } });
  assert.equal(await high.auto.tick(), 'the load is high');
  assert.equal(feed.length + waiting.spawned.length + busy.spawned.length + high.spawned.length, 0);
});

test('the server\'s switch is the file as it is now: off when unset, broken or false, on for true and { enabled: true }', () => {
  const project = makeProject({ config: { language: 'en' } });
  const deps = serverDeps({ stateDir: project.stateDir, configFile: project.configFile, repo: project.root, language: 'en', translate: (language, key) => key });
  const write = (value) => fs.writeFileSync(project.configFile, typeof value === 'string' ? value : JSON.stringify({ name: 'temp', language: 'en', ...value }));
  assert.equal(deps.enabled(), false);
  for (const [value, enabled] of [[{ autoGate: true }, true], [{ autoGate: { enabled: true } }, true], [{ autoGate: false }, false], [{ autoGate: 'true' }, false], ['{ "autoGate": tr', false]]) {
    write(value);
    assert.equal(deps.enabled(), enabled, JSON.stringify(value));
  }
  write({ protectedBranches: ['main', 'release'] });
  assert.deepEqual(deps.protectedBranches(), ['main', 'release']);
  assert.equal(deps.alive(process.pid, deps.startOf(process.pid)), true);
  assert.equal(deps.alive(process.pid, 'Mon Jan  1 00:00:00 2001'), false, 'its pid, another process');
});
