// Scheduler self-learning, phase 0 (plan: scheduler-learning): the data plumbing and the shadow mode. Nothing learns yet:
// these tests pin what is recorded, how big it may grow, and that no mode changes a suggestion.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { makeProject, runScript, readJson, projectEnv, tmpDir, PLUGIN_DIR } = require('./helpers');
const { loadConfig, MonitorConfigError } = require('../plugin/monitor/lib/config');
const { plan, normalizeConfig } = require('../plugin/monitor/lib/scheduler/solve');
const { createScheduler } = require('../plugin/monitor/lib/scheduler/service');
const store = require('../plugin/monitor/lib/scheduler/learn/store');
const { appendCapped, appendDaily, pruneDaily, dayStamp } = require('../plugin/monitor/lib/scheduler/learn/rotate');
const { snapshotRecord, MAX_FILES } = require('../plugin/monitor/lib/scheduler/learn/snapshot');
const { outcomesOf } = require('../plugin/monitor/lib/scheduler/learn/outcomes');
const { backfillFrom, classFor, gateLogsIn } = require('../plugin/monitor/lib/scheduler/learn/backfill');
const { recordOverride, readOverrides, tally } = require('../plugin/monitor/lib/scheduler/learn/overrides');
const learner = require('../plugin/monitor/lib/scheduler/learn');

const NOW = Date.parse('2026-11-20T12:00:00Z');
const MIN = 60000;
const lines = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const item = (id, action, extra = {}) => ({ id, title: `title of ${id}`, action, priority: 'medium', cls: 'normal', areas: [], files: [], readyAt: NOW - 5 * MIN, dependents: 0, ...extra });
const snapshotOf = (items, extra = {}) => ({ now: NOW, load: { one: 2, five: 2 }, recentStarts: [], gatesRunning: [], running: [], items, durations: {}, spent: {}, ...extra });

// ---------- config and mode ----------

test('config: scheduler.learning.mode defaults to shadow, takes the four modes and refuses anything else', () => {
  const read = (scheduler) => loadConfig({ cwd: makeProject({ config: { scheduler } }).root, env: {} }).scheduler.learning.mode;
  assert.equal(read(undefined), 'shadow');
  assert.equal(read({}), 'shadow');
  for (const mode of ['shadow', 'on', 'frozen', 'off']) assert.equal(read({ learning: { mode } }), mode);
  assert.throws(() => read({ learning: { mode: 'auto' } }), (e) => e instanceof MonitorConfigError && /scheduler\.learning\.mode/.test(e.message));
  assert.deepEqual(store.MODES, ['shadow', 'on', 'frozen', 'off']);
});

test('store: no mode reads learned values while the store is empty; unknown groups (constraints) are dropped', () => {
  const empty = store.emptyStore();
  for (const mode of store.MODES) assert.equal(store.usesLearned(mode, empty), false, mode);
  assert.equal(store.usesLearned('on', { ...empty, durations: { 'build|sonnet': { value: 9 } } }), true);
  assert.equal(store.usesLearned('frozen', { ...empty, durations: { 'build|sonnet': { value: 9 } } }), false);
  assert.equal(store.usesLearned('shadow', { ...empty, durations: { 'build|sonnet': { value: 9 } } }), false);
  assert.equal(store.collecting('off'), false);
  for (const mode of ['shadow', 'on', 'frozen']) assert.equal(store.collecting(mode), true);
  const clean = store.sanitize({ loadHard: 99, maxGates: 40, durations: { a: 1 }, weights: [1], tod: 'x', updatedAt: 5 });
  assert.deepEqual(Object.keys(clean).sort(), ['anchors', 'control', 'durations', 'impact', 'learnedAt', 'meta', 'shadowStartedAt', 'success', 'tod', 'updatedAt', 'version', 'weights']);
  assert.deepEqual(clean.durations, { a: 1 });
  assert.deepEqual(clean.weights, {}, 'an array is not a group');
  assert.equal(clean.updatedAt, null);
  const dir = tmpDir();
  assert.deepEqual(store.readStore(dir), store.emptyStore(), 'a missing file is the empty store');
  fs.writeFileSync(path.join(dir, store.STORE_FILE), '{broken');
  assert.deepEqual(store.readStore(dir), store.emptyStore(), 'a broken file is the empty store');
  store.writeStore(dir, { ...empty, loadHard: 1 }, NOW);
  assert.equal(readJson(path.join(dir, store.STORE_FILE)).loadHard, undefined);
  assert.equal(readJson(path.join(dir, store.STORE_FILE)).updatedAt, new Date(NOW).toISOString());
});

// ---------- rotation and size limits ----------

test('rotate: a capped jsonl keeps its newest lines; a daily file stops at its ceiling; old days are deleted', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'x.jsonl');
  let rotated = 0;
  for (let i = 0; i < 400; i++) if (appendCapped(file, { i, pad: 'p'.repeat(100) }, { maxBytes: 20000, keepLines: 50 })) rotated++;
  assert.ok(rotated >= 1);
  assert.ok(fs.statSync(file).size <= 20000 + 200, `size ${fs.statSync(file).size}`);
  const rows = lines(file);
  assert.equal(rows[rows.length - 1].i, 399, 'the newest line is kept');
  assert.ok(rows.length <= 200 && rows.length >= 50);

  let written = 0;
  for (let i = 0; i < 100; i++) if (appendDaily(dir, 'sched-snapshots', NOW, { i, pad: 'p'.repeat(500) }, { maxBytes: 5000 })) written++;
  assert.ok(written >= 9 && written <= 11, `written ${written}`);
  assert.ok(fs.statSync(path.join(dir, `sched-snapshots-${dayStamp(NOW)}.jsonl`)).size < 5000 + 700);

  for (const d of [1, 29, 31, 60]) fs.writeFileSync(path.join(dir, `sched-snapshots-${dayStamp(NOW - d * 86400000)}.jsonl`), '{}\n');
  fs.writeFileSync(path.join(dir, 'sched-snapshots-notes.jsonl'), '{}\n');
  const removed = pruneDaily(dir, 'sched-snapshots', NOW, 30);
  assert.equal(removed.length, 2);
  assert.ok(fs.existsSync(path.join(dir, `sched-snapshots-${dayStamp(NOW - 29 * 86400000)}.jsonl`)));
  assert.ok(fs.existsSync(path.join(dir, 'sched-snapshots-notes.jsonl')), 'only dated files are touched');
});

// ---------- the snapshot ----------

test('snapshot: a logged line re-solves to the same suggestions (so a replay can use it) and stays compact', () => {
  const many = Array.from({ length: 400 }, (_, i) => `src/app/f${i}.js`);
  const snapshot = snapshotOf([
    item('TASK-1', 'start-build', { files: many, areas: ['admin'] }),
    item('TASK-2', 'task-gate', { priority: 'high' }),
    item('TASK-3', 'start-review', { dependents: 2 }),
    { id: 'MAIN', title: 'MAIN Gate', action: 'main-gate', covers: [item('TASK-4', 'main-gate', { files: many })], priority: 'medium', readyAt: NOW - MIN, dependents: 0, areas: [], files: [] },
  ], { load: { one: 3, five: 3 }, running: [{ item: 'TASK-9', action: 'start-build', model: 'opus', startedAt: new Date(NOW - 30 * MIN).toISOString(), areas: [], files: many }] });
  const cfg = normalizeConfig({ impact: { agent: 1.5 } });
  const result = plan(snapshot, cfg);
  const record = snapshotRecord({ snapshot, result, cfg, mode: 'shadow' });
  const roundTripped = JSON.parse(JSON.stringify(record));
  assert.equal(roundTripped.learning, 'shadow');
  assert.equal(roundTripped.input.items.find((i) => i.id === 'TASK-1').files.length, MAX_FILES);
  assert.equal(roundTripped.input.items.find((i) => i.id === 'TASK-1').filesTotal, 400);
  assert.equal(roundTripped.input.items.find((i) => i.id === 'MAIN').covers[0].filesTotal, 400);
  assert.equal(roundTripped.input.running[0].filesTotal, 400);
  assert.ok(!JSON.stringify(roundTripped).includes('title of'), 'titles are not logged');
  assert.ok(JSON.stringify(roundTripped).length < 20000);
  // replay: the snapshot as the line holds it, and the config numbers the line holds
  const again = plan({ ...snapshotOf([]), now: roundTripped.now, ...roundTripped.input }, normalizeConfig(roundTripped.cfg));
  const names = (r) => r.suggestions.map((s) => `${s.action}:${s.item}@${s.model || ''}`);
  assert.deepEqual(names(again), names(result));
  assert.deepEqual(roundTripped.output.suggestions.map((s) => `${s.action}:${s.item}@${s.model || ''}`), names(result));
  assert.equal(roundTripped.output.status, result.status);
});

// ---------- override reasons ----------

test('overrides: one line per reason, validated, with what the scheduler had suggested; the file stays small', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'sched-suggestions.jsonl'), `${JSON.stringify({ at: '2026-11-20T11:00:00Z', suggestions: [{ rank: 1, action: 'start-build', item: 'TASK-5', model: 'sonnet' }] })}\n{broken\n${JSON.stringify({ at: '2026-11-20T11:03:00Z', suggestions: [{ rank: 2, action: 'start-build', item: 'TASK-5', model: 'opus' }] })}\n`);
  const row = recordOverride(dir, { item: 'task-5', code: 'order', note: '  the  owner\nwanted it later ', now: NOW });
  assert.equal(row.item, 'TASK-5');
  assert.equal(row.note, 'the owner wanted it later');
  assert.deepEqual(row.suggested, { at: '2026-11-20T11:03:00Z', action: 'start-build', model: 'opus', rank: 2 });
  recordOverride(dir, { item: 'MAIN', code: 'owner', now: NOW + 1 });
  assert.equal(recordOverride(dir, { item: 'TASK-77', code: 'rule', now: NOW + 2 }).suggested, null);
  for (const bad of [{ item: 'TASK-1', code: 'because' }, { item: 'DRAFT-1', code: 'order' }, { item: '', code: 'order' }, { code: 'order' }]) assert.throws(() => recordOverride(dir, bad), /invalid/);
  assert.equal(lines(path.join(dir, 'sched-overrides.jsonl')).length, 3, 'a refused call writes nothing');
  assert.equal(recordOverride(dir, { item: 'TASK-1', code: 'unseen', note: 'x'.repeat(900), now: NOW }).note.length, 200);
  const rows = readOverrides(dir, 0);
  assert.deepEqual(tally(rows), { owner: 1, rule: 1, unseen: 1, order: 1, model: 0 });
  assert.equal(readOverrides(dir, NOW + 1).length, 2, 'since filter');
  for (let i = 0; i < 3000; i++) recordOverride(dir, { item: 'TASK-1', code: 'model', note: 'n'.repeat(150), now: NOW + i });
  assert.ok(fs.statSync(path.join(dir, 'sched-overrides.jsonl')).size < 400 * 1024);
});

test('sched-why.js and monitor_sched_why: record a reason, list them, refuse a bad one', async () => {
  const project = makeProject();
  const ok = runScript(project, 'sched-why.js', ['TASK-12', 'order', 'ranked below TASK-9']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /TASK-12: order/);
  assert.equal(runScript(project, 'sched-why.js', ['TASK-12', 'nope']).status, 1);
  assert.match(runScript(project, 'sched-why.js', ['TASK-12']).stderr, /usage/);
  assert.match(runScript(project, 'sched-why.js', ['TASK-x', 'order']).stderr, /invalid item/);
  const list = JSON.parse(runScript(project, 'sched-why.js', ['--list']).stdout);
  assert.deepEqual([list.total, list.byCode.order, list.recent[0].note], [1, 1, 'ranked below TASK-9']);
  const viaTool = await callTool(project, 'monitor_sched_why', { item: 'MAIN', code: 'rule', note: 'merge window' });
  assert.equal(viaTool.result.isError, undefined, JSON.stringify(viaTool.result));
  const bad = await callTool(project, 'monitor_sched_why', { item: 'MAIN', code: 'whim' });
  assert.equal(bad.result.isError, true);
  assert.deepEqual(lines(path.join(project.stateDir, 'sched-overrides.jsonl')).map((r) => r.code), ['order', 'rule']);
});

const callTool = (project, name, args) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [path.join(PLUGIN_DIR, 'mcp', 'server.js')], { cwd: project.root, env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root }), stdio: ['pipe', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; if (out.includes('\n')) { child.kill(); try { resolve(JSON.parse(out.split('\n')[0])); } catch (e) { reject(e); } } });
  child.on('error', reject);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })}\n`);
});

// ---------- reviewer verdict ----------

test('agent.js --verdict: only a reviewer row takes it, also after it finished; a new run starts without it', async () => {
  const project = makeProject();
  const agents = () => readJson(path.join(project.stateDir, 'agents.json'));
  runScript(project, 'agent.js', ['exec-1', 'executor', 'working', 'TASK-7', 'Build']);
  runScript(project, 'agent.js', ['rev-1', 'reviewer', 'working', 'TASK-7', 'Review']);
  runScript(project, 'agent.js', ['rev-1', 'reviewer', 'done', 'TASK-7', 'Reviewed']);
  const ok = runScript(project, 'agent.js', ['--task', 'TASK-7', '--verdict', 'changes']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /rev-1: verdict changes/);
  assert.deepEqual([agents()['rev-1'].verdict, agents()['rev-1'].status, agents()['rev-1'].note], ['changes', 'done', 'Reviewed']);
  assert.equal(agents()['exec-1'].verdict, undefined);
  for (const args of [['exec-1', '--verdict', 'pass'], ['rev-1', '--verdict', 'maybe'], ['--task', 'TASK-99', '--verdict', 'pass']]) assert.equal(runScript(project, 'agent.js', args).status, 1, args.join(' '));
  assert.equal(agents()['rev-1'].verdict, 'changes');
  assert.equal(runScript(project, 'agent.js', ['rev-1', '--verdict', 'pass']).status, 0);
  assert.equal(agents()['rev-1'].verdict, 'pass');
  // a progress report on the finished row is refused and leaves the verdict alone
  assert.equal(runScript(project, 'agent.js', ['rev-1', '--progress', '50']).status, 1);
  assert.equal(agents()['rev-1'].verdict, 'pass');
  const viaTool = await callTool(project, 'monitor_review_verdict', { task: 'TASK-7', verdict: 'changes' });
  assert.equal(viaTool.result.isError, undefined, JSON.stringify(viaTool.result));
  assert.equal(agents()['rev-1'].verdict, 'changes');
  assert.equal((await callTool(project, 'monitor_review_verdict', { task: 'TASK-7', verdict: 'fine' })).result.isError, true);
  runScript(project, 'agent.js', ['rev-1', 'reviewer', 'working', 'TASK-7', 'Second run']);
  assert.equal(agents()['rev-1'].verdict, undefined);
  // the full form takes it too
  assert.equal(runScript(project, 'agent.js', ['rev-2', 'reviewer', 'done', 'TASK-8', 'ok', '--verdict', 'pass']).status, 0);
  assert.equal(agents()['rev-2'].verdict, 'pass');
});

// ---------- outcomes ----------

const at = (min) => new Date(NOW + min * MIN).toISOString();
const agentRow = (id, role, task, startMin, extra = {}) => ({ id, role, task, status: 'done', model: 'claude-sonnet-4', startedAt: at(startMin), ...extra });

test('outcomes: first pass = one executor and the first gate passed; verdicts are recorded or inferred; the first gate result is kept', () => {
  const agents = [
    agentRow('b1', 'executor', 'TASK-1', 0), agentRow('r1', 'reviewer', 'TASK-1', 30, { verdict: 'pass' }),
    agentRow('b2', 'executor', 'TASK-2', 0, { model: 'opus' }), agentRow('r2', 'reviewer', 'TASK-2', 30), agentRow('f2', 'executor', 'TASK-2', 50, { model: 'opus' }),
    agentRow('b3', 'executor', 'TASK-3', 0), agentRow('r3', 'reviewer', 'TASK-3', 30),
    agentRow('b4', 'executor', 'TASK-4', 0), agentRow('side', 'executor', '', 0), agentRow('p', 'planner', 'TASK-4', 1),
  ];
  const checks = { 'TASK-1': { result: 'passed', finishedAt: at(40) }, 'TASK-2': { result: 'passed', finishedAt: at(70) }, 'TASK-3': { result: 'failed', finishedAt: at(40) }, 'TASK-4': { result: 'running' } };
  const out = outcomesOf({ agents, checks, now: NOW });
  assert.deepEqual(Object.keys(out).sort(), ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4']);
  assert.equal(out['TASK-1'].firstPass, true);
  assert.deepEqual(out['TASK-1'].reviews, [{ id: 'r1', model: 'sonnet', verdict: 'pass', source: 'recorded' }]);
  assert.equal(out['TASK-1'].builder.model, 'sonnet');
  assert.equal(out['TASK-2'].firstPass, null, 'the first gate record was overwritten by the rework: unknown, never guessed');
  assert.equal(out['TASK-2'].executors, 2);
  assert.deepEqual(out['TASK-2'].reviews.map((r) => [r.verdict, r.source]), [['changes', 'inferred']]);
  assert.equal(out['TASK-3'].firstPass, false);
  assert.equal(out['TASK-3'].reviews[0].verdict, 'pass');
  assert.equal(out['TASK-4'].firstPass, null);
  assert.equal(out['TASK-4'].gateFirst, null);

  // the first result stays when a later run of the gate replaces checks.json's record
  const later = outcomesOf({ agents, checks: { ...checks, 'TASK-3': { result: 'passed', finishedAt: at(90) }, 'TASK-4': { result: 'passed', finishedAt: at(60) } }, previous: out, now: NOW + MIN });
  assert.equal(later['TASK-3'].gateFirst.result, 'failed');
  assert.equal(later['TASK-3'].firstPass, false);
  assert.equal(later['TASK-4'].firstPass, true);
  // idempotent; a task that left the records stays in the file
  assert.deepEqual(Object.keys(outcomesOf({ agents, checks, previous: later, now: NOW + MIN })).sort(), Object.keys(later).sort());
  const kept = outcomesOf({ agents: [], checks: {}, previous: later, now: NOW });
  assert.deepEqual(Object.keys(kept).sort(), Object.keys(later).sort());
});

test('outcomes: bounded to the newest 500 tasks', () => {
  const agents = Array.from({ length: 700 }, (_, i) => agentRow(`b${i}`, 'executor', `TASK-${i + 1}`, i));
  const out = outcomesOf({ agents, now: NOW });
  assert.equal(Object.keys(out).length, 500);
  assert.ok(out['TASK-700'] && !out['TASK-1']);
});

// ---------- the service: collection per mode, and no effect on suggestions ----------

const makeService = (stateDir, learning, { writeEnabled = true } = {}) => {
  const state = {
    tasks: [{ id: 'TASK-1', title: 'one', status: 'To Do', labels: [] }, { id: 'TASK-2', title: 'two', status: 'To Do', labels: ['priority:high'] }],
    pipeline: { rows: [] }, workers: [], archivedWorkers: [], machine: { one: 1, five: 1, fifteen: 1, cores: 10, gateIds: [] }, timing: {}, usage: {},
  };
  const cfg = { mode: 'suggest', intervalSeconds: 180, sampleSeconds: 60, ...normalizeConfig({}), areaPaths: {}, ...(learning ? { learning } : {}) };
  return createScheduler({
    stateDir, config: cfg, language: 'en', mainBranch: 'main', project: stateDir, getState: async () => state,
    git: async () => '', listWorktrees: async () => [], mainMerges: async () => [], deployRecords: () => [], writeEnabled, now: () => NOW,
  });
};
const stable = (v) => JSON.stringify({ ...v, at: 0, learning: 0, lastLoggedAt: 0, elapsedMs: 0 });

test('service: a cycle logs one snapshot, the outcomes file and the empty store; the suggestions equal the no-learning ones in every mode', async () => {
  const seen = {};
  for (const mode of ['shadow', 'on', 'frozen']) {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify({ b1: agentRow('b1', 'executor', 'TASK-9', -50), r1: agentRow('r1', 'reviewer', 'TASK-9', -20, { verdict: 'pass' }) }));
    fs.writeFileSync(path.join(dir, 'checks.json'), JSON.stringify({ 'TASK-9': { result: 'passed', finishedAt: at(-10) } }));
    const svc = makeService(dir, { mode });
    const value = await svc.cycle();
    assert.ok(value && value.suggestions.length >= 1);
    assert.equal(value.learning.mode, mode);
    const snaps = lines(path.join(dir, `sched-snapshots-${dayStamp(NOW)}.jsonl`));
    assert.equal(snaps.length, 1);
    assert.equal(snaps[0].learning, mode);
    assert.deepEqual(snaps[0].output.suggestions.map((s) => s.item), value.suggestions.map((s) => s.item));
    assert.ok(snaps[0].input.items.length >= 2);
    assert.equal(readJson(path.join(dir, 'sched-outcomes.json'))['TASK-9'].firstPass, true);
    const saved = store.readStore(dir);
    assert.equal(saved.shadowStartedAt, new Date(NOW).toISOString());
    assert.equal(saved.learnedAt, new Date(NOW).toISOString(), 'the first cycle runs the first learning');
    assert.equal(learner.hasParams(learner.learnedParams(saved)), false, 'two records: nothing is trusted, nothing is applied');
    seen[mode] = stable(value);
  }
  assert.equal(seen.shadow, seen.on);
  assert.equal(seen.shadow, seen.frozen);
  const none = makeService(tmpDir(), undefined);
  assert.equal((await none.current()).learning.mode, 'shadow', 'no learning block: shadow');
});

test('service: off collects nothing; a read-only instance writes nothing; the snapshot file stops at its daily ceiling', async () => {
  const off = tmpDir();
  const offSvc = makeService(off, { mode: 'off' });
  const offValue = await offSvc.cycle();
  assert.ok(offValue.suggestions.length >= 1, 'the suggestions are unaffected');
  assert.deepEqual(fs.readdirSync(off).filter((n) => /snapshots|outcomes|learned/.test(n)), []);
  assert.equal(lines(path.join(off, 'sched-suggestions.jsonl')).length, 1, 'the existing log still runs');

  const ro = tmpDir();
  await makeService(ro, { mode: 'shadow' }, { writeEnabled: false }).cycle();
  assert.deepEqual(fs.readdirSync(ro), []);

  const big = tmpDir();
  fs.writeFileSync(path.join(big, `sched-snapshots-${dayStamp(NOW)}.jsonl`), 'x'.repeat(4 * 1024 * 1024));
  fs.writeFileSync(path.join(big, `sched-snapshots-${dayStamp(NOW - 40 * 86400000)}.jsonl`), '{}\n');
  await makeService(big, { mode: 'shadow' }).cycle();
  assert.equal(fs.statSync(path.join(big, `sched-snapshots-${dayStamp(NOW)}.jsonl`)).size, 4 * 1024 * 1024, 'nothing appended past the ceiling');
  assert.equal(fs.existsSync(path.join(big, `sched-snapshots-${dayStamp(NOW - 40 * 86400000)}.jsonl`)), false, 'a 40-day-old file is pruned');
});

test('service: the new files are not part of /api/state (they live beside the other sched-* logs and are only read by the scheduler)', () => {
  const server = fs.readFileSync(path.join(PLUGIN_DIR, 'monitor', 'server.js'), 'utf8');
  for (const name of ['sched-snapshots', 'sched-outcomes', 'sched-overrides', 'sched-learned']) assert.equal(server.includes(name), false, name);
});

// ---------- shadow period and readiness ----------

test('config and store: shadowHours defaults to 24 and is bounded; ready needs the hours and no violation, and always the owner click', () => {
  const read = (learning) => loadConfig({ cwd: makeProject({ config: { scheduler: { learning } } }).root, env: {} }).scheduler.learning;
  assert.equal(read({}).shadowHours, 24);
  assert.equal(read({ shadowHours: 12 }).shadowHours, 12);
  assert.equal(read({ shadowHours: 0 }).shadowHours, 24, 'out of range: the default');
  assert.equal(read({ shadowHours: 'a day' }).shadowHours, 24);
  const start = new Date(NOW - 23 * 3600000).toISOString();
  assert.equal(store.readiness({ shadowStartedAt: start, now: NOW }).ready, false);
  const ok = store.readiness({ shadowStartedAt: start, now: NOW + 3600000 });
  assert.deepEqual([ok.ready, ok.hours, ok.needsOwnerClick], [true, 24, true]);
  assert.equal(store.readiness({ shadowStartedAt: start, now: NOW + 3600000, violations: 1 }).ready, false);
  assert.equal(store.readiness({ shadowStartedAt: null, now: NOW }).ready, false);
  assert.equal(store.readiness({ shadowStartedAt: start, now: NOW, shadowHours: 6 }).ready, true);
  assert.equal(store.loadConfidence({ samples: 1440, days: 1 }), 'low', 'a day of samples is still low');
  assert.equal(store.loadConfidence({ samples: 500, days: 4 }), 'medium');
});

test('service: the result says how long the shadow has run and that the load-impact confidence is low', async () => {
  const dir = tmpDir();
  const svc = makeService(dir, { mode: 'shadow', shadowHours: 24 });
  await svc.cycle();
  const first = (await svc.current({ fresh: true })).learning;
  assert.deepEqual([first.mode, first.hours, first.ready, first.loadImpactConfidence, first.needsOwnerClick], ['shadow', 0, false, 'low', true]);
  const store0 = store.readStore(dir);
  assert.equal(store0.shadowStartedAt, new Date(NOW).toISOString());
  await svc.cycle();
  assert.equal(store.readStore(dir).shadowStartedAt, store0.shadowStartedAt, 'the start is kept');
});

// ---------- backfill ----------

test('backfill: durations, gates, merges, deploys and lead times from history, all marked backfill; class inferred and counted', () => {
  const row = (id, role, model, task, startMin, endMin, extra = {}) => ({ id, role, model, task, status: 'done', startedAt: at(startMin), endedAt: at(endMin), ...extra });
  const out = backfillFrom({
    now: NOW,
    agents: [
      row('a', 'executor', 'sonnet', 'TASK-1', 0, 10), row('a', 'executor', 'sonnet', 'TASK-1', 0, 10), // the same row twice (current + archive)
      row('b', 'executor', 'opus', 'TASK-2', 0, 30, { note: 'إعادة بناء الصفحة' }),
      row('c', 'reviewer', 'fable', 'TASK-3', 0, 8, { note: 'review the admin permissions' }),
      row('d', 'executor', '', 'TASK-4', 0, 5),
      row('e', 'executor', 'sonnet', 'TASK-5', 0, 5, { status: 'stopped' }),
      row('f', 'executor', 'sonnet', 'TASK-6', 0, 0.05), row('g', 'executor', 'sonnet', 'TASK-7', 0, 900),
      row('h', 'executor', 'haiku', 'TASK-8', 0, 2),
      row('i', 'executor', 'sonnet', 'TASK-9', 0, 6),
    ],
    tasks: [{ id: 'TASK-9', title: 'x', labels: ['class:tweak'], status: 'Done', created: at(-120), updated: at(-60) }, { id: 'TASK-1', title: 'small tweak to the footer', labels: [], status: 'Done', created: at(-300), updated: at(-240) }, { id: 'TASK-2', title: 'open', labels: [], status: 'To Do', created: at(-30), updated: at(-10) }],
    checks: { 'TASK-1': { task: 'TASK-1', result: 'passed', lane: 'fast', seconds: 50, finishedAt: at(11) }, MAIN: { task: 'MAIN', result: 'failed', lane: 'full', seconds: 600, finishedAt: at(40) } },
    gateRuns: { fast: [{ task: 'TASK-1', seconds: 50, at: at(11) }], full: [{ task: 'MAIN', seconds: 640, at: at(80) }] },
    gateLogs: [{ task: 'TASK-30', lane: 'fast', result: 'failed', seconds: 30, at: at(5) }],
    merges: [{ backlogId: 'TASK-1', date: at(12) }, { backlogId: '', date: at(13) }], deploys: [{ deployedAt: at(90), release: 'abc' }],
  });
  assert.ok([...out.durations, ...out.gates, ...out.merges, ...out.deploys, ...out.lead].every((r) => r.source === 'backfill'));
  assert.equal(out.durations.length, 6, 'duplicates, stopped rows, noise and absurd rows are not durations');
  assert.deepEqual([out.counts.censored, out.counts.noise, out.counts.unknownModel], [1, 2, 1]);
  const by = (task) => out.durations.find((d) => d.task === task);
  assert.deepEqual([by('TASK-1').class, by('TASK-1').classSource], ['tweak', 'inferred'], 'a word of the task title');
  assert.deepEqual([by('TASK-2').class, by('TASK-3').class, by('TASK-4').class, by('TASK-8').class], ['big', 'security', 'normal', 'mechanical']);
  assert.deepEqual([by('TASK-9').class, by('TASK-9').classSource], ['tweak', 'label'], 'a backlog label wins and is not inferred');
  assert.equal(by('TASK-4').model, 'unknown');
  assert.equal(out.counts.classInferred, 5);
  assert.equal(out.counts.perModelClass['build|sonnet|tweak'], 2);
  assert.equal(out.counts.perModel['build|sonnet'], 2);
  assert.equal(out.gates.length, 4, 'one record per task and finish minute, from checks, gate-runs and logs');
  assert.deepEqual(out.counts.gateLanes, { 'fast|passed': 1, 'full|failed': 1, 'full|passed': 1, 'fast|failed': 1 });
  assert.equal(out.merges.length, 1);
  assert.equal(out.deploys[0].release, 'abc');
  assert.deepEqual(out.lead.map((l) => [l.task, l.hours]).sort(), [['TASK-1', 1], ['TASK-9', 1]], 'only Done tasks');
  assert.match(out.loadSamples, /not backfillable/);
  assert.equal(backfillFrom({ agents: [row('x', 'executor', 'sonnet', 'TASK-1', -10000, -9990)], since: NOW - 86400000 }).durations.length, 0, 'since');
  assert.equal(classFor({ model: 'fable' }).value, 'design');
});

test('backfill: gate logs give the lane, the result and the seconds from their last line', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'TASK-5.log'), `test output\n${'x'.repeat(9000)}\n\ngate lane: fast (npm run verify:fast): exit 0 in 41.5s\n`.replace(/\\n/g, '\n'));
  fs.writeFileSync(path.join(dir, 'MAIN.log'), 'stuff\n\ngate lane: full (npm run verify): exit 1 in 600s\n'.replace(/\\n/g, '\n'));
  fs.writeFileSync(path.join(dir, 'TASK-6.log'), 'killed before it finished\n');
  const logs = gateLogsIn(dir).sort((a, b) => a.task.localeCompare(b.task));
  assert.deepEqual(logs.map((l) => [l.task, l.lane, l.result, l.seconds]), [['MAIN', 'full', 'failed', 600], ['TASK-5', 'fast', 'passed', 41.5]]);
});

test('sched-backfill.js: writes sched-backfill.json and adds old tasks to the outcomes without touching live ones; a dry run writes nothing', () => {
  const project = makeProject();
  fs.mkdirSync(path.join(project.stateDir, 'archive'), { recursive: true });
  const old = { id: 'old1', role: 'executor', status: 'done', task: 'TASK-1', model: 'sonnet', startedAt: at(-3000), endedAt: at(-2990) };
  fs.writeFileSync(path.join(project.stateDir, 'archive', 'agents-before-20261118.json'), JSON.stringify({ old1: old }));
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({ live: { id: 'live', role: 'executor', status: 'done', task: 'TASK-2', model: 'opus', startedAt: at(-60), endedAt: at(-30) } }));
  fs.writeFileSync(path.join(project.stateDir, 'sched-outcomes.json'), JSON.stringify({ 'TASK-2': { task: 'TASK-2', source: 'live', executors: 1, builder: { startedAt: at(-60) } } }));
  const dry = runScript(project, 'sched-backfill.js', ['--dry-run']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(fs.existsSync(path.join(project.stateDir, 'sched-backfill.json')), false);
  const run = runScript(project, 'sched-backfill.js', []);
  assert.equal(run.status, 0, run.stderr);
  const result = readJson(path.join(project.stateDir, 'sched-backfill.json'));
  assert.equal(result.durations.length, 2);
  assert.equal(result.source, 'backfill');
  const outcomes = readJson(path.join(project.stateDir, 'sched-outcomes.json'));
  assert.equal(outcomes['TASK-1'].source, 'backfill');
  assert.equal(outcomes['TASK-2'].source, 'live', 'a live record stays live');
});

// ---------- False-alarm fixes ----------
const iso = (t) => new Date(t).toISOString();
const { checkPlan: checkPlan584, introducedViolations } = require('../plugin/monitor/lib/scheduler/solve');
const { isShortBuild, MIN_BUILD_MINUTES } = require('../plugin/monitor/lib/scheduler/learn/durations');
const ignoreList = require('../plugin/monitor/lib/scheduler/learn/ignore');

test('C9: raised only when the suggestion adds a heavy agent, not when heavy agents already run', () => {
  const running = ['opus', 'opus', 'fable', 'opus'].map((model, i) => ({ id: `r${i}`, item: `TASK-${90 + i}`, model, areas: [], files: [] }));
  const s = snapshotOf([item('TASK-1', 'build')], { running });
  const adds = { suggestions: [{ action: 'build', item: 'TASK-1', model: 'opus' }] };
  const none = { suggestions: [{ action: 'build', item: 'TASK-1', model: 'sonnet' }] };
  assert.equal(checkPlan584(s, adds, { maxHeavy: 3, loadStart: 99, loadHard: 99 }).filter((v) => v.constraint === 'C9').length, 1);
  assert.equal(checkPlan584(s, none, { maxHeavy: 3, loadStart: 99, loadHard: 99 }).filter((v) => v.constraint === 'C9').length, 0);
});

test('freeze: only violations the learned plan adds over the fixed plan count', () => {
  const same = { constraint: 'C9', item: '', detail: '4 heavy' };
  assert.deepEqual(introducedViolations([same], [{ ...same, detail: '5 heavy' }]), []);
  const extra = { constraint: 'C3', item: '', detail: '3 gates' };
  assert.deepEqual(introducedViolations([same], [same, extra]), [extra]);
  assert.deepEqual(introducedViolations([], [extra]), [extra]);
});

test('outcomes: a reviewer that started before the first executor is not counted as changes', () => {
  const agents = [agentRow('r0', 'reviewer', 'TASK-7', 0), agentRow('b7', 'executor', 'TASK-7', 10), agentRow('r7', 'reviewer', 'TASK-7', 40)];
  const out = outcomesOf({ agents, checks: {}, now: NOW });
  const early = out['TASK-7'].reviews.find((r) => r.id === 'r0');
  assert.equal(early.verdict, null);
  assert.equal(out['TASK-7'].reviews.find((r) => r.id === 'r7').verdict, 'pass');
  assert.equal(out['TASK-7'].reviews.some((r) => r.verdict === 'changes'), false);
});

test('durations: builds shorter than 3 minutes (re-dispatches) are not duration samples; reviews and longer builds are', () => {
  const dir = tmpDir();
  const rowAt = (id, role, minutes, startMin) => ({ id, role, task: 'TASK-3', status: 'done', model: 'claude-opus-4', startedAt: at(startMin), endedAt: at(startMin + minutes) });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify({
    long: rowAt('long', 'executor', 30, -300), short: rowAt('short', 'executor', MIN_BUILD_MINUTES - 0.5, -200),
    edge: rowAt('edge', 'executor', MIN_BUILD_MINUTES, -100), rev: rowAt('rev', 'reviewer', 1, -50),
  }));
  const kept = learner.collectInputs({ stateDir: dir, tasks: [], now: NOW }).durationRecords.map((r) => `${r.kind}:${r.minutes}`).sort();
  assert.deepEqual(kept, ['build:3', 'build:30', 'review:1']);
  const only = learner.collectInputs({ stateDir: (() => { const d = tmpDir(); fs.writeFileSync(path.join(d, 'agents.json'), JSON.stringify({ h: { ...rowAt('h', 'executor', 1.5, -100), task: 'TASK-4', model: 'claude-haiku-4' } })); return d; })(), tasks: [], now: NOW }).durationRecords;
  assert.deepEqual(only.map((r) => `${r.kind}:${r.minutes}`), ['build:1.5'], 'a task\'s only build stays, however short');
  assert.equal(isShortBuild({ kind: 'build', minutes: 2.9 }), true);
  assert.equal(isShortBuild({ kind: 'review', minutes: 0.5 }), false);
});

test('ignore list: by task/agent id or time range, in files and CLI; collectInputs drops them', () => {
  const dir = tmpDir();
  assert.deepEqual(ignoreList.readIgnore(dir), { ids: [], ranges: [] });
  ignoreList.addIgnore(dir, 'TASK-5');
  ignoreList.addIgnore(dir, '2026-11-20T10:00:00Z..2026-11-20T11:00:00Z', 'false alarm');
  ignoreList.addIgnore(dir, '2026-11-25..2026-11-25');
  const list = ignoreList.readIgnore(dir);
  assert.deepEqual(list.ids, ['TASK-5']);
  assert.equal(list.ranges.length, 2);
  assert.equal(list.ranges[1].to, '2026-11-25T23:59:59.999Z');
  const recs = [{ id: 'a', task: 'TASK-5', at: iso(NOW) }, { id: 'b', task: 'TASK-6', at: '2026-11-20T10:30:00Z' }, { id: 'c', task: 'TASK-6', at: iso(NOW) }, { id: 'task-9' , at: iso(NOW) }];
  assert.deepEqual(ignoreList.applyIgnore(list, recs).map((r) => r.id), ['c', 'task-9']);
  assert.equal(ignoreList.isIgnored(list, { task: 'TASK-6', builder: { startedAt: '2026-11-25T08:00:00Z' } }), true);
  assert.throws(() => ignoreList.addIgnore(dir, '2026-11-25..2026-11-20'));
  ignoreList.removeIgnore(dir, 'TASK-5');
  assert.deepEqual(ignoreList.readIgnore(dir).ids, []);
  ignoreList.addIgnore(dir, 'task-5');

  fs.writeFileSync(path.join(dir, 'sched-samples.jsonl'), `${JSON.stringify({ at: '2026-11-20T10:30:00Z', one: 1 })}\n${JSON.stringify({ at: iso(NOW - MIN), one: 2 })}\n`);
  fs.writeFileSync(path.join(dir, 'sched-outcomes.json'), JSON.stringify({ 'TASK-8': { task: 'TASK-8', builder: { id: 'x', startedAt: iso(NOW) } }, 'TASK-5': { task: 'TASK-5', builder: { id: 'y', startedAt: iso(NOW) } } }));
  const inputs = learner.collectInputs({ stateDir: dir, tasks: [], now: NOW });
  assert.deepEqual(inputs.samples.map((s) => s.one), [2]);
  assert.deepEqual(inputs.outcomes.map((o) => o.task), ['TASK-8']);
});

test('ignore list: a corrupt file reads as empty (ignores nothing) and a change refuses to overwrite it', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, ignoreList.IGNORE_FILE), '{ not json');
  assert.deepEqual(ignoreList.readIgnore(dir), { ids: [], ranges: [] });
  assert.throws(() => ignoreList.addIgnore(dir, 'TASK-1'), /not valid JSON/);
  assert.equal(fs.readFileSync(path.join(dir, ignoreList.IGNORE_FILE), 'utf8'), '{ not json');
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp') || f.endsWith('.lock')), []);
});
