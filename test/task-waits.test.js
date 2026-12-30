// Why a task waits has one place that the page can read: task-waits.json, written by `wait` and monitor_task_wait, given as taskWaits.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { CLI_FILE, PLUGIN_DIR, git, makeStartedProject, projectEnv, readJson, runScript, startScript, waitFor, freshPort } = require('./helpers');
const { waitsIn, splitWaits, setWait, forgetEnded, parseOn } = require('../plugin/monitor/lib/task-waits');

const NOW = Date.parse('2030-01-10T12:00:00Z');
const at = (minutes) => new Date(NOW + minutes * 60000).toISOString();
const waitOf = (more = {}) => ({ on: 'other', target: null, why: 'a reason', at: at(0), until: null, status: 'To Do', ...more });
const factsOf = ({ board = {}, own = {}, ...more } = {}) => ({ now: NOW + 60000, agents: [], tags: null, statusOf: (id) => board[id] || '', ownStatusOf: (id) => own[id] || '', ...more });
const isLive = (wait, facts) => 'TASK-9' in splitWaits({ 'TASK-9': wait }, factsOf(facts)).live;

const taskFile = (n, status) => `---\nid: TASK-${n}\ntitle: Task ${n}\nstatus: ${status}\nlabels: []\ncreated_date: '2026-11-01T00:00:00Z'\nupdated_date: '2026-11-01T00:00:00Z'\n---\n`;
const FILES = { 'backlog/tasks/task-7 - A.md': taskFile(7, 'Done'), 'backlog/tasks/task-8 - B.md': taskFile(8, 'To Do'), 'backlog/tasks/task-9 - C.md': taskFile(9, 'To Do') };
const projectOf = (more = {}) => makeStartedProject({ withGit: true, files: FILES, ...more });
const fileOf = (project) => path.join(project.stateDir, 'task-waits.json');
const wait = (project, ...args) => runScript(project, CLI_FILE, ['wait', ...args]);
const callTool = (project, input) => {
  const out = spawnSync(process.execPath, [path.join(PLUGIN_DIR, 'mcp', 'server.js')], { cwd: project.root, encoding: 'utf8', env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root }), timeout: 20000,
    input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'monitor_task_wait', arguments: input } })}\n` });
  return JSON.parse(out.stdout).result;
};

test('every kind ends when a build or fix starts on the task, its status changes, or it is Done', () => {
  const kinds = [waitOf(), waitOf({ on: 'checks' }), waitOf({ on: 'review' }), waitOf({ on: 'task', target: 'TASK-8' }), waitOf({ on: 'release', tags: [] }), waitOf({ on: 'time', until: at(60) })];
  const agent = (startedAt, task = 'TASK-9') => ({ id: 'a', task, startedAt });
  for (const one of kinds) {
    assert.equal(isLive(one), true, one.on);
    assert.equal(isLive(one, { board: { 'TASK-9': 'To Do' }, own: { 'TASK-9': 'To Do' }, agents: [agent(at(-1)), agent(at(1), 'TASK-90')] }), true, `${one.on}: no evidence`);
    assert.equal(isLive(one, { agents: [agent(at(1))] }), false, `${one.on}: an agent started after it`);
    assert.equal(isLive(one, { agents: [{ ...agent(at(1)), role: 'executor' }] }), false, `${one.on}: a build started after it`);
    for (const more of [{ role: 'reviewer' }, { role: 'researcher' }, { role: 'planner' }, { role: 'executor', sideOf: 'TASK-9' }]) {
      assert.equal(isLive(one, { agents: [{ ...agent(at(1)), ...more }] }), true, `${one.on}: ${JSON.stringify(more)} leaves it`);
    }
    assert.equal(isLive(one, { own: { 'TASK-9': 'Blocked' } }), false, `${one.on}: the status changed`);
    // the status is often set before the run's row exists: In Progress alone says nothing about who works on it
    assert.equal(isLive(one, { own: { 'TASK-9': 'In Progress' } }), true, `${one.on}: In Progress`);
    assert.equal(isLive(one, { board: { 'TASK-9': 'Done' } }), false, `${one.on}: Done`);
  }
});

test('a wait on a task, a moment or the release ends with its own evidence, and not with that of another kind', () => {
  const onTask = waitOf({ on: 'task', target: 'TASK-8' });
  assert.equal(isLive(onTask, { board: { 'TASK-8': 'In Progress' } }), true);
  assert.equal(isLive(onTask, { board: { 'TASK-8': 'Done' } }), false);
  assert.equal(isLive(waitOf({ on: 'time', until: at(2) })), true);
  assert.equal(isLive(waitOf({ on: 'time', until: at(1) })), false);
  const onRelease = waitOf({ on: 'release', tags: ['v1.0.0'] });
  assert.equal(isLive(onRelease, { tags: ['v1.0.0'] }), true);
  assert.equal(isLive(onRelease, { tags: null }), true, 'git gave no answer');
  assert.equal(isLive(onRelease, { tags: ['v1.0.0', 'v1.1.0'] }), false);
  for (const on of ['checks', 'review', 'other']) assert.equal(isLive(waitOf({ on }), { board: { 'TASK-8': 'Done' }, tags: ['v1.1.0'] }), true, on);
});

test('what the page gets has the five fields, and an entry that is no wait is left out', () => {
  const waits = waitsIn({ 'TASK-9': waitOf(), 'TASK-1': null, 'TASK-2': waitOf({ on: 'weather' }), 'TASK-3': waitOf({ why: 'a\u0007b' }), 'TASK-4': waitOf({ on: 'task', target: 'x' }), 'TASK-5': waitOf({ at: 'soon' }), oops: waitOf() });
  assert.deepEqual(splitWaits(waits, factsOf()).live, { 'TASK-9': { on: 'other', target: null, why: 'a reason', at: at(0), until: null } });
  for (const broken of [null, [], 'text']) assert.deepEqual(waitsIn(broken), {});
});

test('an ended wait is forgotten, one set anew in between stays', () => {
  const { stateDir } = projectOf();
  const file = path.join(stateDir, 'task-waits.json');
  const set = (id, now) => setWait(stateDir, id, { ...parseOn('checks', id), why: 'x' }, now);
  const old = set('TASK-9', NOW);
  set('TASK-8', NOW);
  set('TASK-9', NOW + 1000);
  forgetEnded(stateDir, [['TASK-9', old.at], ['TASK-8', old.at]]);
  assert.deepEqual(Object.keys(readJson(file)), ['TASK-9']);
});

// the server can hold an older, good value of a file that someone has just broken or is editing
test('forgetting an ended wait leaves a file that is no JSON object as it is, and makes none', () => {
  const { stateDir } = projectOf();
  const file = path.join(stateDir, 'task-waits.json');
  const set = setWait(stateDir, 'TASK-9', { ...parseOn('checks', 'TASK-9'), why: 'x' }, NOW);
  setWait(stateDir, 'TASK-8', { ...parseOn('checks', 'TASK-8'), why: 'x' }, NOW); // the second write leaves a .prev copy
  for (const text of ['{ broken', '[]', 'null', '"text"']) {
    fs.writeFileSync(file, text);
    forgetEnded(stateDir, [['TASK-9', set.at]]);
    assert.equal(fs.readFileSync(file, 'utf8'), text);
  }
  fs.rmSync(file);
  forgetEnded(stateDir, [['TASK-9', set.at]]);
  assert.equal(fs.existsSync(file), false);
});

test('the command records each kind, replaces the wait of a task and clears it', () => {
  const project = projectOf();
  git(project.root, 'tag', 'v1.0.0');
  const until = new Date(Date.now() + 3600 * 1000).toISOString();
  for (const [given, on, target, moment] of [['task:task-8', 'task', 'TASK-8', null], ['release', 'release', null, null], ['checks', 'checks', null, null], ['review', 'review', null, null], [`time:${until}`, 'time', null, until], ['other', 'other', null, null]]) {
    const out = wait(project, 'TASK-9', '--on', given, '--why', 'a reason');
    assert.equal(out.status, 0, out.stderr);
    const waits = readJson(fileOf(project));
    assert.deepEqual(Object.keys(waits), ['TASK-9']);
    const { at: setAt, tags, ...rest } = waits['TASK-9'];
    assert.ok(Date.parse(setAt) <= Date.now());
    assert.deepEqual(rest, { on, target, why: 'a reason', until: moment, status: 'To Do' });
    assert.deepEqual(tags, on === 'release' ? ['v1.0.0'] : undefined);
  }
  assert.equal(wait(project, 'TASK-9', '--clear').status, 0);
  assert.deepEqual(readJson(fileOf(project)), {});
});

test('a refused input writes nothing, from the command and from the tool', () => {
  const project = projectOf();
  const good = ['--on', 'checks', '--why', 'x'];
  const refused = [[], ['TASK-9'], ['nine', ...good], ['TASK-9', 'TASK-8', ...good], ['TASK-9', '--on', 'checks'], ['TASK-9', '--on', 'checks', '--why'], ['TASK-9', '--on', 'checks', '--why', ' '],
    ['TASK-9', '--on', 'weather', '--why', 'x'], ['TASK-9', '--on', 'checks:now', '--why', 'x'], ['TASK-9', '--on', 'task:nine', '--why', 'x'], ['TASK-9', '--on', 'task:TASK-9', '--why', 'x'],
    ['TASK-9', '--on', 'time:tomorrow', '--why', 'x'], ['TASK-9', '--on', 'time:2020-01-01T00:00:00Z', '--why', 'x'], ['TASK-9', '--on', 'time:2090-01-01T00:00:00', '--why', 'x'], ['TASK-9', '--on', 'time:2090-02-30T00:00:00Z', '--why', 'x'],
    ['TASK-9', '--on', 'checks', '--why', 'a\nb'], ['TASK-9', '--on', 'checks', '--why', 'a\u001b[31mb'], ['TASK-9', '--on', 'checks', '--why', 'x'.repeat(201)], ['TASK-9', ...good, '--what'], ['TASK-9', '--clear', ...good]];
  for (const args of refused) {
    const out = wait(project, ...args);
    assert.equal(out.status, 2, JSON.stringify(args));
    assert.match(out.stderr, /^wait: .+\nusage: /);
  }
  for (const args of [['TASK-7', ...good], ['TASK-9', '--on', 'task:TASK-7', '--why', 'x']]) assert.equal(wait(project, ...args).status, 1, 'a Done task');
  for (const input of [{}, { task: 'TASK-9' }, { task: 'nine', on: 'checks', why: 'x' }, { task: 'TASK-9', on: 'weather', why: 'x' }, { task: 'TASK-9', on: 'checks', why: 'a\u0007b' }, { task: 'TASK-9', on: 'checks', why: 'x'.repeat(201) }, { task: '--clear', on: 'checks', why: 'x' }]) {
    assert.equal(callTool(project, input).isError, true, JSON.stringify(input));
  }
  assert.equal(fs.existsSync(fileOf(project)), false);
});

test('a task that was put away counts as Done for the command, as it does for the page', () => {
  const project = projectOf({ files: { ...FILES, 'backlog/completed/task-5 - E.md': taskFile(5, 'Done'), 'backlog/archive/tasks/task-6 - F.md': taskFile(6, 'To Do') } });
  for (const args of [['TASK-5', '--on', 'checks'], ['TASK-9', '--on', 'task:TASK-5'], ['TASK-9', '--on', 'task:TASK-6']]) assert.equal(wait(project, ...args, '--why', 'x').status, 1, args.join(' '));
  assert.equal(fs.existsSync(fileOf(project)), false);
});

test('the tool records and clears a wait', () => {
  const project = projectOf();
  assert.equal(callTool(project, { task: 'TASK-9', on: 'task:TASK-8', why: '--needs its table' }).isError, undefined);
  assert.equal(readJson(fileOf(project))['TASK-9'].why, '--needs its table');
  assert.equal(callTool(project, { task: 'TASK-9', clear: true }).isError, undefined);
  assert.deepEqual(readJson(fileOf(project)), {});
});

test('a broken file is not written over, and the command says so', () => {
  const project = projectOf();
  fs.writeFileSync(fileOf(project), '{ broken');
  const out = wait(project, 'TASK-9', '--on', 'checks', '--why', 'x');
  assert.equal(out.status, 1);
  assert.match(out.stderr, /not valid JSON/);
  assert.equal(fs.readFileSync(fileOf(project), 'utf8'), '{ broken');
});

test('a wait for the release ends when a release made as one squashed commit off main is tagged', async (t) => {
  const port = freshPort();
  const project = projectOf({ config: { port } });
  const squash = () => git(project.root, 'commit-tree', '-m', 'Release', 'HEAD^{tree}');
  git(project.root, 'tag', 'v1.0.0', squash());
  assert.equal(wait(project, 'TASK-9', '--on', 'release', '--why', 'the next version').status, 0);
  assert.deepEqual(readJson(fileOf(project))['TASK-9'].tags, ['v1.0.0']);
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const read = async () => { try { const answer = await fetch(`http://127.0.0.1:${port}/api/state`); return answer.ok ? await answer.json() : null; } catch { return null; } };
  const first = await waitFor(read, { what: 'the server', timeoutMs: 60000 });
  assert.deepEqual(Object.keys(first.taskWaits), ['TASK-9'], 'the release it already knew ends nothing');
  git(project.root, 'tag', '-a', '-m', 'v1.1.0', 'v1.1.0', squash());
  await waitFor(async () => { const state = await read(); return state && !state.taskWaits['TASK-9']; }, { what: 'the wait to end', timeoutMs: 90000 });
});

test('the server gives the live waits, drops one that ended, and answers with a broken file', async (t) => {
  const port = freshPort();
  const project = projectOf({ config: { port } });
  // a tag without a date of its own, on a commit older than the wait: still a new release
  assert.equal(wait(project, 'TASK-9', '--on', 'release', '--why', 'goes out with the next version').status, 0);
  assert.equal(wait(project, 'TASK-8', '--on', 'checks', '--why', 'the checks run').status, 0);
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const read = async () => { try { const answer = await fetch(`http://127.0.0.1:${port}/api/state`); return answer.ok ? await answer.json() : null; } catch { return null; } };
  const first = await waitFor(read, { what: 'the server', timeoutMs: 60000 });
  assert.deepEqual(Object.keys(first.taskWaits).sort(), ['TASK-8', 'TASK-9']);
  assert.deepEqual(Object.keys(first.taskWaits['TASK-9']).sort(), ['at', 'on', 'target', 'until', 'why']);

  git(project.root, 'tag', 'v1.0.0');
  fs.writeFileSync(path.join(project.root, 'backlog/tasks/task-8 - B.md'), taskFile(8, 'Blocked'));
  await waitFor(async () => { const state = await read(); return state && !Object.keys(state.taskWaits).length; }, { what: 'both waits to end', timeoutMs: 90000 });
  await waitFor(() => !Object.keys(readJson(fileOf(project), { unread: 1 })).length, { what: 'the ended waits to leave the file' });

  // a wait that ends while the file is broken is left off the page, and the broken file is not written over
  assert.equal(wait(project, 'TASK-9', '--on', 'release', '--why', 'the next version').status, 0);
  await waitFor(async () => (await read())?.taskWaits['TASK-9'], { what: 'the server to read the new wait', timeoutMs: 90000 });

  fs.writeFileSync(fileOf(project), '{ broken');
  const broken = await waitFor(async () => { const state = await read(); return state?.stateWarnings.some((one) => one.name === 'task-waits.json') ? state : null; }, { what: 'the warning', timeoutMs: 90000 });
  assert.deepEqual(Object.keys(broken.taskWaits), ['TASK-9']);
  git(project.root, 'tag', 'v1.1.0');
  fs.writeFileSync(path.join(project.root, 'backlog/tasks/task-8 - B.md'), taskFile(8, 'To Do'));
  await waitFor(async () => { const state = await read(); return state && !state.taskWaits['TASK-9']; }, { what: 'the wait to end', timeoutMs: 90000 });
  assert.equal(fs.readFileSync(fileOf(project), 'utf8'), '{ broken');
});

// TASK-647 (R31): a deleted task never becomes Done, so its wait, or a wait on it, stayed for ever.
test('a wait of a task that is gone, or on one that is gone, ends; what is not known ends nothing', () => {
  const later = { now: NOW + 60 * 60000 };
  const gone = (...ids) => ({ ...later, isGone: (id) => ids.includes(id) });
  const onTask = waitOf({ on: 'task', target: 'TASK-8' });
  assert.equal(isLive(onTask, gone('TASK-8')), false);
  assert.equal(isLive(waitOf(), gone('TASK-9')), false);
  assert.equal(isLive(onTask, gone()), true);
  assert.equal(isLive(onTask, later), true);
  // a wait set a moment ago may name a task the server has not read yet
  assert.equal(isLive(onTask, { ...gone('TASK-8'), now: NOW + 60000 }), true);
});
