// The end of a coordinator turn while work is ready (TASK-549, TASK-633): lib/idle-stop.js, lib/places-line.js, the scheduler's stopFacts
// and the hooks. A task that can start beside a free agent place is refused also while work runs; a gate only when nothing runs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const { PLUGIN_DIR, makeStartedProject, makeProject, projectEnv, readJson, tmpDir } = require('./helpers');
const { patternsIn, deadWaitsOf, waitCyclesOf, idleStopOf, idleStopText, keyOf } = require('../plugin/monitor/lib/idle-stop');
const { placesLineOf } = require('../plugin/monitor/lib/places-line');
const { changeCredit } = require('../plugin/monitor/lib/credit-spend');
const { createScheduler } = require('../plugin/monitor/lib/scheduler/service');
const { loadConfig } = require('../plugin/monitor/lib/config');

const { hooks } = readJson(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'));
const STOP = hooks.Stop[0].hooks[0].command;
const MINUTE = 60000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const IDLE = /work is ready and nothing of this project runs/;
const BESIDE = /work is running, and tasks can start beside it/;

// ---- the pure part ----
const LOOP = (pattern, then = 'node /p/cli/agentdesk.js merge TASK-527:task-527') => `while pgrep -f "${pattern}" >/dev/null; do sleep 30; done; ${then}`;
const shell = (id, command) => ({ id, type: 'shell', status: 'running', description: 'x', command });

test('the pattern of a pgrep -f wait loop, and nothing for other commands', () => {
  assert.deepEqual(patternsIn(LOOP('agentdesk.js merge TASK')), ['agentdesk.js merge TASK']);
  assert.deepEqual(patternsIn("until ! pgrep -fl 'verify.js MAIN'; do sleep 5; done"), ['verify.js MAIN']);
  assert.deepEqual(patternsIn('while pgrep -u me -f -- gate; do sleep 1; done'), ['gate']);
  assert.deepEqual(patternsIn('while pgrep node; do sleep 1; done'), [], 'without -f pgrep reads the process name only');
  assert.deepEqual(patternsIn('pgrep -f verify.js && echo running'), [], 'a look, not a wait');
  assert.deepEqual(patternsIn('until grep -q "^merge:" /s/out.txt; do sleep 10; done'), []);
});

test('background waits that can never end: a loop that matches itself (not on macOS without -a), a ring, and one that waits on a dead one', () => {
  const self = shell('b1', LOOP('agentdesk.js merge TASK'));
  const quiet = shell('b2', LOOP('[a]gentdesk.js merge TASK-9', 'echo'));
  assert.deepEqual(deadWaitsOf([quiet], 'linux'), [], 'written not to match itself, and nothing else matches: it ends');
  assert.deepEqual(deadWaitsOf([self], 'linux').map((wait) => [wait.id, wait.self]), [['b1', true]], 'procps pgrep leaves out only itself');
  assert.deepEqual(deadWaitsOf([self], 'darwin'), [], 'BSD pgrep leaves out its own ancestors, the waiting shell too');
  assert.deepEqual(deadWaitsOf([shell('b1', 'while pgrep -af "verify.js" >/dev/null; do sleep 5; done')], 'darwin').map((wait) => wait.self), [true], 'unless -a');
  for (const platform of ['darwin', 'linux']) {
    const ringA = shell('r1', LOOP('[s]tep-two', 'echo step-one'));
    const ringB = shell('r2', LOOP('[s]tep-one', 'echo step-two'));
    assert.deepEqual(deadWaitsOf([ringA, ringB], platform).map((wait) => [wait.id, wait.self, wait.on]), [['r1', false, ['r2']], ['r2', false, ['r1']]], platform);
    const sameA = shell('q1', LOOP('agentdesk.js merge TASK', 'node agentdesk.js merge TASK-527:t'));
    const sameB = shell('q2', LOOP('agentdesk.js merge TASK', 'node agentdesk.js merge TASK-540:t'));
    assert.deepEqual(deadWaitsOf([sameA, sameB], platform).map((wait) => wait.id), ['q1', 'q2'], `last night's two queued gates, ${platform}`);
  }
  const onDead = shell('b3', LOOP('[a]gentdesk.js merge TASK-527', 'echo'));
  assert.deepEqual(deadWaitsOf([self, onDead], 'linux').map((wait) => wait.id), ['b1', 'b3'], 'b3 waits on b1, which never ends');
  assert.deepEqual(deadWaitsOf([shell('g', 'gh run watch 1'), shell('s', 'sleep 600')], 'linux'), []);
});

test('a bounded pgrep loop ends: a second condition, or a break or exit in its body', () => {
  const ring = (a, b) => [shell('r1', a), shell('r2', b)];
  const bounded = 'n=0; while pgrep -f "[s]tep-two" >/dev/null && [ $n -lt 20 ]; do n=$((n+1)); sleep 30; done; echo step-one';
  assert.deepEqual(deadWaitsOf(ring(bounded, LOOP('[s]tep-one', 'echo step-two')), 'linux').map((wait) => wait.id), [], 'r2 waits on r1, which ends');
  assert.deepEqual(deadWaitsOf([shell('b1', 'n=0; while pgrep -f vitest >/dev/null && [ $n -lt 20 ]; do n=$((n+1)); sleep 30; done')], 'linux'), []);
  assert.deepEqual(deadWaitsOf([shell('b1', 'while pgrep -f vitest; do sleep 3; [ -f stop ] && break; done')], 'linux'), []);
  assert.deepEqual(deadWaitsOf([shell('b1', 'while pgrep -f vitest; do sleep 3; done')], 'linux').map((wait) => wait.id), ['b1']);
});

test('recorded waits that wait on each other: each cycle once, a chain into it and other waits are not one', () => {
  const waits = { 'TASK-540': { on: 'task', target: 'TASK-527' }, 'TASK-527': { on: 'task', target: 'TASK-540' }, 'TASK-9': { on: 'task', target: 'TASK-527' }, 'TASK-3': { on: 'checks' } };
  assert.deepEqual(waitCyclesOf(waits), [['TASK-527', 'TASK-540']]);
  assert.deepEqual(waitCyclesOf({ 'TASK-1': { on: 'task', target: 'TASK-2' }, 'TASK-2': { on: 'task', target: 'TASK-3' }, 'TASK-3': { on: 'task', target: 'TASK-1' } }), [['TASK-1', 'TASK-2', 'TASK-3']]);
  assert.deepEqual(waitCyclesOf({ 'TASK-1': { on: 'task', target: 'TASK-2' } }), []);
  assert.deepEqual(waitCyclesOf(null), []);
});

const FACTS = () => ({
  status: 'ok', ready: [{ item: 'TASK-5', action: 'task-gate' }, { item: 'TASK-6', action: 'start-build' }, { item: 'DEPLOY', action: 'deploy' }],
  load: { level: 'safe', high: false }, gatesRunning: [], mergeRunning: false, working: [], agents: { running: 0, limit: 2, paused: false }, creditStarts: [], waits: {},
});
const check = (change = {}, extra = {}) => idleStopOf({ facts: { ...FACTS(), ...change }, background: [], ...extra });

test('refused: a gate-ready and a start-ready item while nothing runs; the deploy is the owner\'s call', () => {
  const result = check();
  assert.deepEqual([result.gateReady.map((l) => l.item), result.startReady.map((l) => l.item), result.places], [['TASK-5'], ['TASK-6'], 2]);
  const text = idleStopText(result, (args) => `agentdesk ${args}`);
  assert.match(text, /ready for the gate \(reviewed, not merged\): TASK-5/);
  assert.match(text, /ready to start \(2 agent places free\): TASK-6 build/);
  assert.match(text, /Next step: run the gate on the reviewed branch: agentdesk merge TASK-5:<branch>\./);
  assert.doesNotMatch(text, /DEPLOY/);
  const startOnly = idleStopText(check({ ready: [{ item: 'TASK-6', action: 'start-review' }] }), (args) => args);
  assert.match(startOnly, /Next step: start TASK-6 \(review\) with an agent whose description starts with TASK-6\./);
});

test('never refused when nothing may or can be done, or a fact is missing', () => {
  const never = {
    'off': { status: 'off' },
    'nothing ready': { ready: [] },
    'only the deploy and the MAIN gate': { ready: [{ item: 'DEPLOY', action: 'deploy' }, { item: 'MAIN', action: 'main-gate' }] },
    'paused': { agents: { running: 0, limit: 2, paused: true } },
    'agent limit reached': { agents: { running: 2, limit: 2, paused: false } },
    'settings unreadable': { agents: { running: 0, limit: 2, paused: false, problem: 'x' } },
    'load unknown': { load: null },
    'the ready ones wait on something recorded': { waits: { 'TASK-5': { on: 'checks' }, 'TASK-6': { on: 'owner' } } },
    'the start-ready one starts on credit by itself': { ready: [{ item: 'TASK-6', action: 'start-build' }], creditStarts: ['TASK-6'] },
    'a gate alone, while an agent runs': { ready: [{ item: 'TASK-5', action: 'task-gate' }], working: [{ name: 'exec-1' }] },
  };
  for (const [why, change] of Object.entries(never)) assert.equal(check(change), null, why);
  assert.equal(check({}, { background: null }), null, 'Claude Code did not say what still runs');
  assert.equal(check({}, { planLimited: true }), null);
  assert.equal(check({}, { ownerPending: true }), null);
  assert.equal(check({}, { onIt: ['task-6'], background: [shell('b1', 'gh run watch 12')] }), null, 'a row is on the start-ready task already');
  assert.equal(idleStopOf({ facts: null, background: [] }), null);
  assert.equal(idleStopOf({ facts: { status: 'ok' }, background: [] }), null, 'an old server: no list');
});

test('while something runs, a task that can start on a free place is still refused, and no gate is', () => {
  const busy = {
    'a gate': [{ gatesRunning: ['TASK-5'] }], 'a merge': [{ mergeRunning: true }], 'an agent': [{ working: [{ name: 'exec-1' }] }],
    'a credit run': [{ working: [{ name: 'credit-1', credit: true }] }], 'a job row': [{ working: [{ name: 'job-gate-1', kind: 'job' }] }],
    'a background shell': [{}, { background: [shell('b1', 'gh run watch 12')] }], 'a background agent': [{}, { background: [{ id: 'a1', type: 'agent', status: 'running' }] }],
    'a job of another session': [{}, { jobs: [{ id: 'job-1', agentId: 'b9' }] }],
  };
  for (const [why, [change, extra]] of Object.entries(busy)) {
    const result = check(change, extra);
    assert.deepEqual([result.gateReady, result.startReady.map((l) => l.item), result.places], [[], ['TASK-6'], 2], why);
    const text = idleStopText(result, (args) => args);
    assert.match(text, BESIDE, why);
    assert.match(text, /Next step: start TASK-6 \(build\)/, why);
    assert.doesNotMatch(text, IDLE, why);
  }
});

test('the places line: free places, what can start now, the credit, and what waits for an area', () => {
  const facts = {
    ...FACTS(), agents: { running: 1, limit: 3, paused: false }, ready: [{ item: 'TASK-5', action: 'start-review' }, { item: 'TASK-6', action: 'start-build' }, { item: 'TASK-9', action: 'merge' }],
    waits: { 'TASK-6': { on: 'owner' } }, credit: { atOnce: 3, running: 1 },
    waiting: [{ item: 'TASK-7', area: 'page', behind: 'TASK-3' }, { item: 'TASK-8', area: 'page', behind: 'TASK-3' }],
  };
  assert.equal(placesLineOf(facts), 'AgentDesk places: 2 of 3 agent places free; startable now: TASK-5 review; Console credit: 2 of 3 places free; 2 wait on area:page behind TASK-3. Fill the free places now.');
  assert.equal(placesLineOf(facts, { onIt: ['TASK-5'], isCreditSaid: true }), 'AgentDesk places: 2 of 3 agent places free; nothing more can start now; 2 wait on area:page behind TASK-3.');
  for (const change of [{ agents: { running: 0, limit: 2, paused: true } }, { load: { level: 'danger' } }, { status: 'off' }]) assert.equal(placesLineOf({ ...facts, ...change }), '');
  assert.match(placesLineOf({ ...facts, agents: { running: 3, limit: 3, paused: false } }), /0 of 3 agent places free; ready for the next free place: TASK-5 review;.*TASK-3\.$/);
  assert.equal(placesLineOf({ ...FACTS(), ready: [], idle: [{ item: 'TASK-4', action: 'start-build' }] }), 'AgentDesk places: 2 of 2 agent places free; ready but untouched over 6 h: TASK-4 build.');
  assert.equal(placesLineOf({ ...FACTS(), ready: [] }), '', 'nothing to start and no area wait: no line');
  assert.equal(placesLineOf({ ...FACTS(), ready: [], credit: { atOnce: 3, running: 0 } }), '');
  assert.equal(placesLineOf({ ...FACTS(), failed: ['TASK-6'] }), '', 'its last run failed or was stopped');
  assert.equal(check({ failed: ['TASK-6'], working: [{ name: 'exec-1' }] }), null);
  assert.equal(placesLineOf(null), '');
});

test('a task with a recorded wait on the owner is not in the ready list; another kind of wait does not hold it there', async () => {
  const config = loadConfig({ cwd: makeStartedProject().root, env: {} });
  const task = (id) => ({ id, title: id, status: 'To Do', labels: [], dependencies: [], created_date: ago(MINUTE) });
  const state = { tasks: [task('TASK-1'), task('TASK-2')], workers: [], decisions: [], userActions: [], taskWaits: { 'TASK-1': { on: 'owner' }, 'TASK-2': { on: 'other' } }, pipeline: { rows: [] }, machine: { one: 1, cores: 10, gateIds: [] } };
  const list = await createScheduler({ stateDir: tmpDir(), config: config.scheduler, gate: config.gate, deploy: config.deploy, mainBranch: 'main', getState: async () => state, git: async () => '', listWorktrees: async () => [], mainMerges: async () => [], workSettings: () => ({ parallel: true, agents: 3, paused: false }), writeEnabled: false }).current();
  assert.deepEqual(list.ready.map((line) => line.item), ['TASK-2']);
  assert.deepEqual(list.waiting.map((line) => [line.item, line.hold.code]), [['TASK-1', 'owner']]);
});

test('a high load holds the gate only: a build, fix or review still counts', () => {
  const load = { level: 'high', high: true };
  const result = check({ load });
  assert.deepEqual([result.gateReady, result.startReady.map((l) => l.item)], [[], ['TASK-6']]);
  assert.doesNotMatch(idleStopText(result, (args) => args), /ready for the gate/);
  assert.equal(check({ load, ready: [{ item: 'TASK-5', action: 'task-gate' }] }), null, 'a gate alone waits');
  assert.equal(check({ load: { level: 'danger', high: true } }), null, 'in danger no new agent starts');
});

test('last night: queued gates that wait on each other with pgrep are no live work, and are named with the way out', () => {
  const background = [shell('b1', LOOP('agentdesk.js merge TASK', 'node agentdesk.js merge TASK-527:task-527')), shell('b2', LOOP('agentdesk.js merge TASK', 'node agentdesk.js merge TASK-540:task-540'))];
  const rows = { 'gate-527-wait': 'b1' };
  const facts = { ready: [{ item: 'TASK-527', action: 'task-gate' }, { item: 'TASK-540', action: 'task-gate' }], working: [{ name: 'gate-527-wait' }] };
  const result = check(facts, { background, agentIdOf: (name) => rows[name] || '', jobs: [{ id: 'job-x', agentId: 'b2' }], platform: 'linux' });
  assert.deepEqual(result.deadWaits.map((wait) => wait.id), ['b1', 'b2']);
  const text = idleStopText(result, (args) => args);
  assert.match(text, /background waits that can never end: b1 \(pgrep -f "agentdesk\.js merge TASK" matches its own command line\), b2/);
  const onMac = idleStopText(check(facts, { background, agentIdOf: (name) => rows[name] || '', jobs: [{ id: 'job-x', agentId: 'b2' }], platform: 'darwin' }), (args) => args);
  assert.match(onMac, /b1 \(pgrep -f "agentdesk\.js merge TASK" waits on b2\), b2 \(pgrep -f "agentdesk\.js merge TASK" waits on b1\)/);
  assert.match(text, /Next step: stop b1, b2 \(TaskStop\), then run the gate on the reviewed branches as one batch: merge TASK-527:<branch> TASK-540:<branch>\./);
  assert.equal(check(facts, { background: [...background, shell('b3', 'sleep 60')], agentIdOf: (name) => rows[name] || '' }), null, 'another shell still runs');
});

test('recorded waits in a cycle hold nothing and are named; other waits hold their own task only', () => {
  const waits = { 'TASK-5': { on: 'task', target: 'TASK-6' }, 'TASK-6': { on: 'task', target: 'TASK-5' } };
  const result = check({ waits });
  assert.deepEqual([result.gateReady.map((l) => l.item), result.startReady.map((l) => l.item), result.cycles], [['TASK-5'], ['TASK-6'], [['TASK-5', 'TASK-6']]]);
  assert.match(idleStopText(result, (args) => args), /recorded waits that wait on each other: TASK-5 → TASK-6 → TASK-5[\s\S]*clear one wait of each cycle \(wait TASK-n --clear\)/);
  assert.deepEqual(check({ waits: { 'TASK-5': { on: 'checks' } } }).gateReady, [], 'TASK-5 waits on the load; TASK-6 still counts');
});

test('a recorded wait the server found stale (TASK-637) holds nothing, and the refusal names it', () => {
  const waits = { 'TASK-5': { on: 'checks' }, 'TASK-6': { on: 'checks' } };
  assert.equal(check({ waits }), null, 'both wait');
  const result = check({ waits, staleWaits: ['TASK-5', 'TASK-6'] });
  assert.deepEqual([result.gateReady.map((l) => l.item), result.startReady.map((l) => l.item), result.staleWaits], [['TASK-5'], ['TASK-6'], ['TASK-5', 'TASK-6']]);
  assert.match(idleStopText(result, (args) => args), /recorded waits that hold no more \(no gate, batch or reviewer runs for them\): TASK-5, TASK-6; clear them \(wait TASK-n --clear\)/);
});

test('a reviewed branch under the 6-hour fold still counts; a task to start there does not', () => {
  assert.deepEqual(check({ ready: [], idle: [{ item: 'TASK-8', action: 'merge' }] }).gateReady, [{ item: 'TASK-8', action: 'merge' }]);
  assert.equal(check({ ready: [], idle: [{ item: 'TASK-9', action: 'start-build' }] }), null);
});

test('a merge under way in a temporary worktree: queued shells may be past their loop, so nothing is called dead', () => {
  const ring = [shell('b1', LOOP('agentdesk.js merge', 'node agentdesk.js merge TASK-527:t')), shell('b2', LOOP('agentdesk.js merge', 'node agentdesk.js merge TASK-540:t'))];
  const facts = { ready: [{ item: 'TASK-527', action: 'task-gate' }, { item: 'TASK-540', action: 'task-gate' }] };
  assert.equal(check({ ...facts, mergeRunning: true }, { background: ring, platform: 'linux' }), null, 'one of them merges (a remote gate takes no local lock)');
  assert.equal(check({ ...facts, mergeRunning: undefined }, { background: ring, platform: 'linux' }), null, 'an older server does not say');
  assert.deepEqual(check(facts, { background: ring, platform: 'linux' }).deadWaits.map((wait) => wait.id), ['b1', 'b2']);
});

test('a pgrep loop under `timeout N sh -c` is bounded', () => {
  assert.deepEqual(deadWaitsOf([shell('b1', 'timeout 600 sh -c \'while pgrep -f "vitest" >/dev/null; do sleep 5; done\'')], 'linux'), []);
  assert.deepEqual(deadWaitsOf([shell('b1', 'timeout -k 5 30m bash -c "while pgrep -f vitest; do sleep 5; done"')], 'linux'), []);
  assert.deepEqual(deadWaitsOf([shell('b1', 'timeout 600 sh -c "sleep 1"; while pgrep -f vitest; do sleep 5; done')], 'linux').map((wait) => wait.id), ['b1'], 'a loop outside the timeout is not');
});

test('with "autoGate" on the server starts the gate itself: only a task to start counts', () => {
  assert.deepEqual(check({}, { autoGate: true }).gateReady, []);
  assert.deepEqual(check({}, { autoGate: true }).startReady.map((l) => l.item), ['TASK-6']);
  assert.equal(check({ ready: [{ item: 'TASK-5', action: 'task-gate' }] }, { autoGate: true }), null);
});

test('the key of a situation changes with its items, waits and cycles', () => {
  const one = keyOf(check());
  assert.equal(keyOf(check()), one);
  assert.notEqual(keyOf(check({ ready: [{ item: 'TASK-5', action: 'task-gate' }] })), one);
});

// ---- the scheduler's facts ----
test('stopFacts: the list «Ready now» as fields, with what runs and the owner\'s settings', async () => {
  const task = (n, extra = {}) => ({ id: `TASK-${n}`, title: `Work ${n}`, status: 'To Do', labels: [], dependencies: [], created_date: ago(30 * MINUTE), ...extra });
  const state = {
    tasks: [task(1), task(2, { labels: ['needs-decision'] }), task(3, { labels: ['later'] }), task(4, { labels: ['visual'] })],
    workers: [{ name: 'job-x', kind: 'job', active: true }, { name: 'old', active: false }],
    pipeline: { rows: [] }, machine: { one: 1, cores: 10, gateIds: ['TASK-9'] }, taskWaits: { 'TASK-1': { on: 'checks' } },
  };
  const facts = await createScheduler({
    stateDir: tmpDir(), config: loadConfig({ cwd: makeProject({}).root, env: {} }).scheduler, mainBranch: 'main', getState: async () => state, git: async () => '',
    listWorktrees: async () => [], mainMerges: async () => [], workSettings: () => ({ parallel: true, agents: 3, paused: false }), beside: () => ({ isOn: true, running: [], left: [], next: ['TASK-1'] }), writeEnabled: false,
  }).stopFacts();
  assert.deepEqual([facts.ready, facts.idle], [[{ item: 'TASK-1', action: 'start-build' }], []], 'the owner\'s tasks are not in the list');
  assert.deepEqual([facts.status, facts.gatesRunning, facts.working, facts.agents, facts.creditStarts, facts.waits], ['ok', ['TASK-9'], [{ name: 'job-x', kind: 'job' }], { running: 0, limit: 3, paused: false }, ['TASK-1'], { 'TASK-1': { on: 'checks' } }]);
  assert.deepEqual(facts.load, { level: 'safe', high: false });
  assert.equal(facts.mergeRunning, false, 'git lists no merge worktree');
});

test('stopFacts: a merge worktree, or a list git could not give, is a merge running', async () => {
  const state = { tasks: [], workers: [], pipeline: { rows: [] }, machine: { one: 1, cores: 10, gateIds: [] } };
  const facts = (git) => createScheduler({
    stateDir: tmpDir(), config: loadConfig({ cwd: makeProject({}).root, env: {} }).scheduler, mainBranch: 'main', project: '/r', getState: async () => state, git,
    listWorktrees: async () => [], mainMerges: async () => [], workSettings: () => ({ parallel: true, agents: 3, paused: false }), beside: () => ({ isOn: false, running: [], left: [] }), writeEnabled: false,
  }).stopFacts();
  // a folder that is there: one that is gone is no merge (lib/merge-owner.js), and no owner on record counts as running
  const porcelain = `worktree /r\nHEAD 1\nbranch refs/heads/main\n\nworktree ${__dirname}\nHEAD 2\ndetached\nlocked a batch of merges is built here\n`;
  let asked = null;
  assert.equal((await facts(async (dir, args) => { asked = [dir, args]; return porcelain; })).mergeRunning, true);
  assert.deepEqual(asked, ['/r', ['worktree', 'list', '--porcelain']]);
  assert.equal((await facts(async () => null)).mergeRunning, true, 'not known: running');
  assert.equal((await facts(async () => { throw new Error('x'); })).mergeRunning, true);
  assert.equal((await facts(async () => 'worktree /r\nHEAD 1\nbranch refs/heads/main\n')).mergeRunning, false);
});

test('stopFacts: a reviewed branch is for the gate only by the batch gate\'s rules (hold, stopped, queued, a review with no verdict)', async () => {
  const at = (minutes) => ago(minutes * MINUTE);
  const task = (n, labels = []) => ({ id: `TASK-${n}`, title: `Work ${n}`, status: 'In Progress', labels, dependencies: [], created_date: at(300) });
  const row = (n, extra = {}) => ({ id: `TASK-${n}`, step: 2, state: 'wait', since: at(20), ...extra });
  const runs = (n, review = { verdict: 'pass', verdictAt: at(25) }) => ({
    [`exec-${n}`]: { id: `exec-${n}`, task: `TASK-${n}`, role: 'executor', status: 'done', startedAt: at(60), updatedAt: at(40) },
    [`rev-${n}`]: { id: `rev-${n}`, task: `TASK-${n}`, role: 'reviewer', status: 'done', startedAt: at(35), updatedAt: at(25), ...review },
  });
  const stateDir = tmpDir();
  fs.writeFileSync(path.join(stateDir, 'agents.json'), JSON.stringify({ ...runs(1), ...runs(2), ...runs(3), ...runs(4), ...runs(5, {}), ...runs(6, {}) }));
  fs.writeFileSync(path.join(stateDir, 'checks.json'), JSON.stringify({ 'TASK-90': { result: 'passed', finishedAt: at(600) } }));
  const state = {
    tasks: [task(1), task(2, ['hold']), task(3), task(4), task(5), task(6)],
    workers: [], machine: { one: 1, cores: 10, gateIds: [] },
    pipeline: { rows: [row(1), row(2), row(3, { stopped: true }), row(4, { queued: true }), row(5), row(6, { step: 3 })] },
  };
  const facts = await createScheduler({
    stateDir, config: loadConfig({ cwd: makeProject({}).root, env: {} }).scheduler, mainBranch: 'main', getState: async () => state, git: async () => '',
    listWorktrees: async () => [], mainMerges: async () => [], workSettings: () => ({ parallel: true, agents: 3, paused: false }), beside: () => ({ isOn: false, running: [], left: [] }), writeEnabled: false,
  }).stopFacts();
  assert.deepEqual([...facts.ready, ...facts.idle], [{ item: 'TASK-6', action: 'merge' }, { item: 'TASK-1', action: 'task-gate' }], 'a passed gate needs no verdict to merge');
  assert.deepEqual(Object.fromEntries(facts.gateHeld.map(({ item, why }) => [item, why])), {
    'TASK-2': 'it is held', 'TASK-3': 'its last gate was stopped on purpose', 'TASK-4': 'a gate of it waits for the machine', 'TASK-5': 'no recorded review verdict',
  });
});

// ---- the Stop hook, with a stand-in for the monitor server ----
const writeState = (project, name, value) => { fs.mkdirSync(path.dirname(path.join(project.stateDir, name)), { recursive: true }); fs.writeFileSync(path.join(project.stateDir, name), typeof value === 'string' ? value : JSON.stringify(value)); };
const quietProject = (options) => {
  const project = makeStartedProject(options);
  writeState(project, path.join('run', 'button-watcher.json'), { pid: 1, at: new Date().toISOString() });
  writeState(project, 'hook-nudges.json', { sessions: { s1: { questions: [], turn: { at: ago(MINUTE) }, at: ago(0) } } });
  return project;
};
const serve = async (project, answer) => {
  const port = readJson(project.configFile).port;
  const server = http.createServer((req, res) => {
    const body = typeof answer === 'function' ? answer(req) : answer;
    if (req.url !== '/api/schedule/stop-facts' || body === null) { res.writeHead(404); res.end('{}'); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return server;
};
// Runs the Stop hook as the harness does, without blocking this process (the stand-in server answers in it); why it blocks, '' for silence.
const stop = (project, event = {}, env = {}) => new Promise((resolve, reject) => {
  const child = spawn('sh', ['-c', STOP], { cwd: project.root, env: projectEnv(project, { CLAUDE_PLUGIN_ROOT: PLUGIN_DIR, CLAUDE_PROJECT_DIR: project.root, ...env }) });
  let out = '';
  let err = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.stderr.on('data', (chunk) => { err += chunk; });
  const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('the hook did not end')); }, 30000);
  child.on('close', (code) => {
    clearTimeout(timer);
    try {
      assert.deepEqual([code, err], [0, '']);
      if (!out) return resolve('');
      const output = JSON.parse(out);
      assert.equal(output.decision, 'block');
      return resolve(output.reason);
    } catch (error) { return reject(error); }
  });
  child.stdin.end(JSON.stringify({ hook_event_name: 'Stop', session_id: 's1', cwd: project.root, background_tasks: [], last_assistant_message: 'Fine.', ...event }));
});
const withServer = async (change, work, options) => {
  const project = quietProject(options);
  const server = await serve(project, typeof change === 'function' ? change : { root: project.root, ...FACTS(), ...change });
  try { return await work(project); } finally { await new Promise((resolve) => server.close(resolve)); }
};

test('the hook refuses with the items and the next step, twice for one situation, and again when it changes', async () => {
  let facts = FACTS();
  await withServer(() => facts, async (project) => {
    facts = { root: project.root, ...FACTS() };
    const said = await stop(project);
    assert.match(said, IDLE);
    assert.match(said, /TASK-5[\s\S]*TASK-6 build[\s\S]*Next step: run the gate on the reviewed branch: .*merge TASK-5:<branch>/);
    assert.match(await stop(project), IDLE);
    assert.equal(await stop(project), '', 'at most twice for the same situation');
    assert.equal(await stop(project, { stop_hook_active: true }), '');
    const first = facts;
    facts = { ...facts, ready: [{ item: 'TASK-7', action: 'start-fix' }] };
    assert.match(await stop(project), /TASK-7 fix/);
    facts = first;
    assert.equal(await stop(project), '', 'a situation that comes back keeps its count');
    facts = { ...facts, ready: [{ item: 'TASK-7', action: 'start-fix' }] };
    assert.match(await stop(project), /TASK-7 fix/);
    assert.equal(await stop(project), '', 'twice for TASK-7 too, however the situations took turns');
  });
});

test('the hook stays silent whenever the end is right or a fact cannot be read', async () => {
  await withServer({}, async (project) => {
    assert.equal(await stop(project, { background_tasks: undefined }), '', 'an older Claude Code');
    assert.equal(await stop(project, { session_crons: [{ id: 'c1', cron: '*/10 * * * *', prompt: 'look again' }] }), '', 'a wake-up the session set itself');
    assert.doesNotMatch(await stop(project, { last_assistant_message: 'Shall I merge TASK-5 now?' }), IDLE, 'a question to the owner');
    writeState(project, 'user-actions.json', { 'ua-1': { id: 'ua-1', title: 'Type the release words for TASK-5', status: 'open', createdAt: new Date().toISOString() } });
    assert.equal(await stop(project), '', 'a card made in this turn');
    fs.rmSync(path.join(project.stateDir, 'user-actions.json'));
    writeState(project, 'agents.json', '{ broken');
    assert.equal(await stop(project), '', 'agents.json cannot be read');
    writeState(project, 'agents.json', { 'exec-6': { id: 'exec-6', task: 'TASK-6', status: 'working', agentId: 'a7', startedAt: new Date().toISOString() } });
    assert.doesNotMatch(await stop(project, { background_tasks: [shell('b1', 'gh run watch 12')] }), /TASK-6/, 'an agent is on the start-ready task already');
    fs.rmSync(path.join(project.stateDir, 'agents.json'));
    writeState(project, 'plan-limit.json', { limits: { '5-hour': { reachedAt: ago(10 * MINUTE), lastSeenAt: new Date().toISOString(), resetsAt: new Date(Date.now() + 60 * MINUTE).toISOString() } } });
    assert.equal(await stop(project), '', 'the plan\'s limit is reached');
    fs.rmSync(path.join(project.stateDir, 'plan-limit.json'));
    writeState(project, 'hook-nudges.json', { sessions: { s1: { questions: [], turn: { at: ago(MINUTE), quiet: true }, at: ago(0) } } });
    assert.equal(await stop(project), '', 'a turn that is only /agentdesk:status');
    writeState(project, 'hook-nudges.json', { sessions: { s1: { questions: [], turn: { at: ago(MINUTE) }, at: ago(0) } } });
    assert.equal(await stop(project, {}, { AGENTDESK_SESSION_GUARD: '0' }), '');
    assert.equal(await stop(project, { cwd: path.join(project.root, '..') }), '', 'a session outside the project');
    assert.match(await stop(project), IDLE, 'and with all of that gone it refuses');
  });
  await withServer((req) => ({ root: '/another/project', ...FACTS() }), async (project) => assert.equal(await stop(project), '', 'another project\'s monitor'));
  await withServer(() => null, async (project) => assert.equal(await stop(project), '', 'an older server without the route'));
  await withServer({ agents: { running: 0, limit: 2, paused: true } }, async (project) => assert.equal(await stop(project), '', 'paused'));
  await withServer({ load: { level: 'high', high: true } }, async (project) => assert.match(await stop(project), IDLE, 'load high: a start-ready task still counts'));
  await withServer({ gatesRunning: ['TASK-5'] }, async (project) => assert.match(await stop(project), BESIDE, 'a gate runs: the free places count all the same'));
  await withServer({}, async (project) => assert.match(await stop(project, { background_tasks: [shell('b1', 'gh run watch 12 --exit-status')] }), BESIDE, 'a background shell runs'));
  await withServer({}, async (project) => assert.equal(await stop(project), ''), { config: { coordinatorReminders: false } });
  await withServer({ ready: [{ item: 'TASK-5', action: 'task-gate' }] }, async (project) => assert.equal(await stop(project), '', 'the server gates it'), { config: { autoGate: true } });
  assert.equal(await stop(quietProject()), '', 'no server at all');
});

test('the hook names last night\'s deadlock: pgrep waits that match each other, and their job row, are no live work', async () => {
  await withServer({ ready: [{ item: 'TASK-527', action: 'task-gate' }, { item: 'TASK-540', action: 'task-gate' }], working: [{ name: 'job-w1', kind: 'job' }] }, async (project) => {
    writeState(project, 'agents.json', { 'job-w1': { id: 'job-w1', recordedBy: 'hook-job', status: 'working', agentId: 'b1', session: 's1', startedAt: new Date().toISOString() } });
    const background = [shell('b1', LOOP('agentdesk.js merge TASK')), shell('b2', LOOP('agentdesk.js merge TASK', 'node agentdesk.js merge TASK-540:task-540'))];
    const said = await stop(project, { background_tasks: background });
    assert.match(said, /background waits that can never end: b1 \(pgrep -f "agentdesk\.js merge TASK" (?:matches its own command line|waits on b2)\)/);
    assert.match(said, /Next step: stop b1, b2 \(TaskStop\), then run the gate on the reviewed branches as one batch: .*merge TASK-527:<branch> TASK-540:<branch>/);
  });
});

test('the places line goes with each prompt and each hand-back of the coordinator', async () => {
  await withServer({ agents: { running: 1, limit: 3, paused: false } }, async (project) => {
    const run = (command, event) => new Promise((resolve) => {
      const child = spawn('sh', ['-c', command], { cwd: project.root, env: projectEnv(project, { CLAUDE_PLUGIN_ROOT: PLUGIN_DIR, CLAUDE_PROJECT_DIR: project.root }) });
      let out = '';
      child.stdout.on('data', (chunk) => { out += chunk; });
      child.on('close', () => resolve(out ? JSON.parse(out).hookSpecificOutput.additionalContext : ''));
      child.stdin.end(JSON.stringify({ session_id: 's1', cwd: project.root, ...event }));
    });
    const places = /AgentDesk places: 2 of 3 agent places free; startable now: TASK-6 build\./;
    const prompt = hooks.UserPromptSubmit[0].hooks[0].command;
    assert.match(await run(prompt, { hook_event_name: 'UserPromptSubmit', prompt: 'hello' }), places);
    assert.match(await run(prompt, { hook_event_name: 'UserPromptSubmit', prompt: '<task-notification><task-id>a1</task-id><status>completed</status><result>done</result></task-notification>' }), places);
    const post = hooks.PostToolUse.flatMap((entry) => entry.hooks.map((hook) => ({ matcher: entry.matcher || '', command: hook.command }))).find((hook) => /Agent/.test(hook.matcher) && /record-agent/.test(hook.command)).command;
    assert.match(await run(post, { hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'toolu_1', tool_input: { description: 'TASK-6 build' }, tool_response: { status: 'completed', agentId: 'a1', content: [] } }), places);
  });
});

test('refusals while something runs do not use up those for when everything stops', async () => {
  let facts = null;
  await withServer(() => facts, async (project) => {
    const running = { root: project.root, ...FACTS(), ready: [{ item: 'TASK-6', action: 'start-build' }], working: [{ name: 'exec-1' }] };
    facts = running;
    assert.match(await stop(project), BESIDE);
    assert.match(await stop(project), BESIDE);
    assert.equal(await stop(project), '');
    facts = { ...running, working: [] };
    assert.match(await stop(project), IDLE);
  });
});

test('the credit places are said once beside the real record, which has dollars in it', async () => {
  await withServer({ credit: { atOnce: 3, running: 0 } }, async (project) => {
    fs.mkdirSync(path.join(project.root, 'backlog', 'tasks'), { recursive: true });
    fs.writeFileSync(path.join(project.root, 'backlog', 'tasks', 'task-7 - w.md'), '---\nid: TASK-7\ntitle: w\nstatus: In Progress\n---\n');
    changeCredit(project.root, { enabled: true }, { AGENTDESK_HOME: projectEnv(project).AGENTDESK_HOME });
    const said = await new Promise((resolve) => {
      const child = spawn('sh', ['-c', hooks.UserPromptSubmit[0].hooks[0].command], { cwd: project.root, env: projectEnv(project, { CLAUDE_PLUGIN_ROOT: PLUGIN_DIR, CLAUDE_PROJECT_DIR: project.root }) });
      let out = '';
      child.stdout.on('data', (chunk) => { out += chunk; });
      child.on('close', () => resolve(JSON.parse(out).hookSpecificOutput.additionalContext));
      child.stdin.end(JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: project.root, prompt: 'hello' }));
    });
    assert.match(said, /Console credit: on, \$\d+\.\d\d left, 3 of 3 places free/);
    assert.equal(said.match(/3 of 3 places free/g).length, 1);
    assert.match(said, /AgentDesk places:/);
  });
});

test('stopFacts names the tasks whose last run failed or was stopped', async () => {
  const config = loadConfig({ cwd: makeStartedProject().root, env: {} });
  const run = (n, status, at) => ({ name: `exec-${n}-${at}`, taskId: `TASK-${n}`, status, active: false, startedAt: ago(at * MINUTE) });
  const state = { tasks: [], workers: [run(1, 'failed', 5), run(2, 'stopped', 5), run(3, 'failed', 9), run(3, 'done', 5)], decisions: [], userActions: [], taskWaits: {}, pipeline: { rows: [] }, machine: { one: 1, cores: 10, gateIds: [] } };
  const facts = await createScheduler({ stateDir: tmpDir(), config: config.scheduler, gate: config.gate, deploy: config.deploy, mainBranch: 'main', project: '.', getState: async () => state, git: async () => '', listWorktrees: async () => [], mainMerges: async () => [], workSettings: () => ({ parallel: true, agents: 3, paused: false }), writeEnabled: false }).stopFacts();
  assert.deepEqual(facts.failed.sort(), ['TASK-1', 'TASK-2']);
});

test('P8-7: the hook still refuses under a Sonnet limit, and names it', async () => {
  await withServer({}, async (project) => {
    writeState(project, 'plan-limit.json', { limits: { sonnet: { reachedAt: ago(10 * MINUTE), lastSeenAt: new Date().toISOString(), resetsAt: new Date(Date.now() + 60 * MINUTE).toISOString() } } });
    const said = await stop(project);
    assert.match(said, IDLE);
    assert.match(said, /The Sonnet usage limit is reached: start on another model, or wait/);
  });
});
