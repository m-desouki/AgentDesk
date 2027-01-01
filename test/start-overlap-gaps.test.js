// TASK-370: the overlap check of lib/start-overlap.js on the ways TASK-365 left open. A decision's explanation written again with another
// task or other options (card.js details), a run on the owner's Console credit, a row left "working" after its agent died, a step card
// and the owner's Start click. A false refusal is worse than a miss: only a row with a sign of an agent at work holds.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { PLUGIN_DIR, makeProject, pageCookie, readJson, runScript, startScript, tmpDir, waitFor, freshPort } = require('./helpers');
const { startOverlap, behindEach, overlapRefusal } = require('../plugin/monitor/lib/start-overlap');

const isoAgo = (ms = 0) => new Date(Date.now() - ms).toISOString();
const taskFile = (n, status = 'To Do', dependencies = []) => `---\nid: TASK-${n}\ntitle: Task ${n}\nstatus: ${status}\ndependencies: [${dependencies.join(', ')}]\ncreated_date: '2026-11-01 10:00'\n---\n`;
const decisionFile = (n, title, status = 'proposed') => `---\nid: decision-${n}\ntitle: ${title}\ndate: '2026-11-19 10:00'\nstatus: ${status}\n---\n\nbody\n`;
const BACKLOG_CONFIG = 'project_name: "temp"\nstatuses: ["To Do", "In Progress", "Done"]\nauto_commit: false\ncheck_active_branches: false\nremote_operations: false\n';
// TASK-1 is being built; TASK-2 depends on it; TASK-5 depends on nothing
const LIST = { 'backlog/tasks/task-1 - T.md': taskFile(1, 'In Progress'), 'backlog/tasks/task-2 - T.md': taskFile(2, 'To Do', ['TASK-1']), 'backlog/tasks/task-5 - T.md': taskFile(5) };
const atWork = (task, more = {}) => ({ id: `exec-${task}`, agentId: `a-${task}`, recordedBy: 'hook', session: 's', task, role: 'executor', status: 'working', startedAt: isoAgo(60000), updatedAt: isoAgo(1000), lastActivity: isoAgo(1000), ...more });
// a run on Console credit as lib/credit-claims.js takeTask writes it: no agent id, touched every minute by its server
const creditRun = (task, more = {}) => ({ id: 'credit-r1', role: 'executor', status: 'working', task, model: 'claude-sonnet-5-6', credit: true, stepKind: 'build', serverPid: process.pid, startedAt: isoAgo(60000), updatedAt: isoAgo(1000), ...more });
const HOURS_AGO = isoAgo(5 * 60 * 60 * 1000);
// the agent died: no event since hours, the row still says working
const deadRow = (task) => atWork(task, { startedAt: HOURS_AGO, updatedAt: HOURS_AGO, lastActivity: HOURS_AGO });

const projectOf = ({ agents = [], files = {}, config = {} } = {}) => {
  const project = makeProject({ config, files: { 'backlog/config.yml': BACKLOG_CONFIG, ...LIST, ...files } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify(Object.fromEntries(agents.map((row) => [row.id, row]))));
  return project;
};
const configOf = (project) => ({ root: project.root, stateDir: project.stateDir, backlogDir: path.join(project.root, 'backlog') });
const detailsOf = (project) => readJson(path.join(project.stateDir, 'details.json'));
const writeDetails = (project, details) => fs.writeFileSync(path.join(project.stateDir, 'details.json'), JSON.stringify(details));
const card = (project, verb, input) => runScript(project, 'card.js', [verb, JSON.stringify(input)]);

// ---- (1) card.js details: another task or other options on an open decision ----
const withDecision = ({ agents = [atWork('TASK-1')], title = 'Which way for the export?', status = 'proposed', details = { task: 'TASK-5', summary: 's', options: [{ label: 'A', effect: '' }], recommendation: '' } } = {}) => {
  const project = projectOf({ agents, files: { 'backlog/decisions/decision-1 - D.md': decisionFile(1, title, status) } });
  writeDetails(project, { 'decision-1': details });
  return project;
};
const START = [{ label: 'Start TASK-2 now', effect: 'an agent builds it' }];

test('details: moving an open decision onto a task behind a running one is refused, and nothing is written', () => {
  const project = withDecision();
  const before = detailsOf(project);
  const out = card(project, 'details', { id: 'decision-1', summary: 's', task: 'TASK-2', options: START });
  assert.equal(out.status, 1, out.stdout);
  assert.match(out.stderr, /TASK-2 waits on TASK-1, which an agent is working on\. decision-1 must not offer to start it: nothing was changed.*startsNothing: true/);
  assert.deepEqual(detailsOf(project), before);
});

test('details: other options on a decision whose kept task, or whose title, is behind a running one are refused', () => {
  const kept = withDecision({ details: { task: 'TASK-2', summary: 's', options: [], recommendation: '' } });
  assert.match(card(kept, 'details', { id: 'decision-1', summary: 's', options: START }).stderr, /TASK-2 waits on TASK-1/);
  const titled = withDecision({ title: 'Start TASK-2 now?', details: { summary: 's', options: [], recommendation: '' } });
  assert.match(card(titled, 'details', { id: 'decision-1', summary: 's', options: START }).stderr, /TASK-2 waits on TASK-1/);
});

test('details: words alone, startsNothing (said now or when the card was made), a closed decision and task none pass', () => {
  const kept = withDecision({ details: { task: 'TASK-2', summary: 's', options: [], recommendation: '' } });
  const words = card(kept, 'details', { id: 'decision-1', summary: 'clearer words', recommend: 'A' });
  assert.equal(words.status, 0, words.stderr);
  const said = card(kept, 'details', { id: 'decision-1', summary: 's', options: START, startsNothing: true });
  assert.equal(said.status, 0, said.stderr);
  assert.equal(detailsOf(kept)['decision-1'].startsNothing, true, 'the card keeps what the call said');
  const again = card(kept, 'details', { id: 'decision-1', summary: 's', options: [{ label: 'Keep it' }] });
  assert.equal(again.status, 0, again.stderr);
  assert.equal(detailsOf(kept)['decision-1'].startsNothing, true);
  const taken = card(kept, 'details', { id: 'decision-1', summary: 's', options: START, startsNothing: false });
  assert.equal(taken.status, 1, 'false takes it off, and the check applies again');
  const made = withDecision({ details: { task: 'TASK-2', startsNothing: true, summary: 's', options: [], recommendation: '' } });
  assert.equal(card(made, 'details', { id: 'decision-1', summary: 's', options: START }).status, 0);
  const closed = withDecision({ status: 'accepted', details: { task: 'TASK-2', summary: 's', options: [], recommendation: '' } });
  assert.equal(card(closed, 'details', { id: 'decision-1', summary: 's', options: START }).status, 0);
  assert.equal(card(withDecision(), 'details', { id: 'decision-1', summary: 's', task: 'none', options: START }).status, 0);
  assert.equal(card(withDecision(), 'details', { id: 'decision-1', summary: 's', task: 'TASK-5', options: START }).status, 0);
});

test('details: the same task and options sent again pass on a card with no stored startsNothing', () => {
  const project = withDecision({ details: { task: 'TASK-2', summary: 's', options: START, recommendation: '' } });
  const again = card(project, 'details', { id: 'decision-1', summary: 'better words', options: START });
  assert.equal(again.status, 0, again.stderr);
  assert.equal(detailsOf(project)['decision-1'].summary, 'better words');
  const named = card(project, 'details', { id: 'decision-1', summary: 's', task: 'task-2', options: [{ label: START[0].label, effect: 'said another way' }] });
  assert.equal(named.status, 0, named.stderr);
  const other = card(project, 'details', { id: 'decision-1', summary: 's', options: [...START, { label: 'Start TASK-2 tonight' }] });
  assert.match(other.stderr, /TASK-2 waits on TASK-1/);
});

test('details: startsNothing is a decision field, true or false', () => {
  const project = withDecision();
  const onTask = card(project, 'details', { id: 'TASK-5', summary: 's', startsNothing: true });
  assert.equal(onTask.status, 2, onTask.stderr);
  assert.match(onTask.stderr, /"startsNothing" says that no option of a decision starts work/);
  const wrong = card(project, 'details', { id: 'decision-1', summary: 's', startsNothing: 'yes' });
  assert.equal(wrong.status, 2, wrong.stderr);
  assert.match(wrong.stderr, /"startsNothing" must be true or false/);
});

// ---- (2) a run on the owner's Console credit ----
test('a run on Console credit holds like an agent, and the card and the hook say it is one', () => {
  const project = projectOf({ agents: [creditRun('TASK-1')] });
  assert.deepEqual(startOverlap(configOf(project), ['TASK-2']), { task: 'TASK-2', running: 'TASK-1', credit: true });
  const refusal = overlapRefusal({ config: configOf(project), event: { session_id: 's', tool_use_id: 'new' }, launch: { role: 'executor', task: 'TASK-2' }, agents: readJson(path.join(project.stateDir, 'agents.json')), launches: {} });
  assert.match(refusal, /TASK-2 depends or waits on TASK-1, which a run on the owner's Console credit is working on/);
  assert.doesNotMatch(refusal, /row credit-r1/, 'no row to close with monitor_agent');
  const decision = withDecision({ agents: [creditRun('TASK-1')] });
  assert.match(card(decision, 'details', { id: 'decision-1', summary: 's', task: 'TASK-2', options: START }).stderr, /TASK-2 waits on TASK-1, which a run on the owner's Console credit is working on/);
});

test('a run on Console credit on the asked task itself makes it one that has its build', () => {
  const project = projectOf({ agents: [atWork('TASK-1'), creditRun('TASK-2')] });
  assert.equal(startOverlap(configOf(project), ['TASK-2']), null);
});

test('a run on Console credit that gives no sign for long holds nothing', () => {
  const project = projectOf({ agents: [creditRun('TASK-1', { startedAt: HOURS_AGO, updatedAt: HOURS_AGO, serverPid: 999999 })] });
  assert.equal(startOverlap(configOf(project), ['TASK-2']), null);
});

// ---- (3) a row left "working" after its agent died ----
test('the card: a row left working after its agent died refuses nothing, a live one does', () => {
  assert.equal(startOverlap(configOf(projectOf({ agents: [deadRow('TASK-1')] })), ['TASK-2']), null);
  assert.equal(startOverlap(configOf(projectOf({ agents: [atWork('TASK-1', { transcript: '/x.jsonl', lastActivity: undefined })] })), ['TASK-2']), null, 'a transcript and not one sign');
  assert.deepEqual(startOverlap(configOf(projectOf({ agents: [atWork('TASK-1')] })), ['TASK-2']), { task: 'TASK-2', running: 'TASK-1', credit: false });
  const decision = withDecision({ agents: [deadRow('TASK-1')] });
  const out = card(decision, 'details', { id: 'decision-1', summary: 's', task: 'TASK-2', options: START });
  assert.equal(out.status, 0, out.stderr);
});

test('the card: a review or research run on the asked task does not make it one that has its agent', () => {
  for (const role of ['reviewer', 'researcher']) {
    const project = projectOf({ agents: [atWork('TASK-1'), atWork('TASK-2', { role })] });
    assert.deepEqual(startOverlap(configOf(project), ['TASK-2']), { task: 'TASK-2', running: 'TASK-1', credit: false }, role);
  }
  assert.equal(startOverlap(configOf(projectOf({ agents: [atWork('TASK-1'), atWork('TASK-2')] })), ['TASK-2']), null, 'a build of its own');
});

// ---- (4) step cards and the Start click ----
test('a step card about a task behind a running one opens, and says that no build or fix starts on it', () => {
  const project = projectOf({ agents: [atWork('TASK-1')] });
  const out = card(project, 'action-open', { id: 'renew-cert', title: 'Renew the certificate', task: 'TASK-2' });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /user action renew-cert is open\. NOTE: TASK-2 waits on TASK-1, which an agent is working on: do not start a build or fix on TASK-2 for this step, nor when the owner hands it to you, until TASK-1 has no agent at work/);
  assert.equal(readJson(path.join(project.stateDir, 'user-actions.json'))['renew-cert'].status, 'open');
  const free = card(project, 'action-open', { id: 'other', title: 'Other', task: 'TASK-5' });
  assert.doesNotMatch(free.stdout, /NOTE/);
  const dead = projectOf({ agents: [deadRow('TASK-1')] });
  assert.doesNotMatch(card(dead, 'action-open', { id: 'renew-cert', title: 'Renew', task: 'TASK-2' }).stdout, /NOTE/);
});

const startServer = async (agents) => {
  const port = freshPort();
  const project = projectOf({ agents, config: { port } });
  const fakeBacklog = tmpDir('agentdesk-fake-backlog-');
  fs.writeFileSync(path.join(fakeBacklog, 'backlog'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(__dirname, 'support', 'fake-backlog.js')}" "$@"\n`, { mode: 0o755 });
  const server = startScript(project, 'server.js', [], { env: { PATH: `${fakeBacklog}${path.delimiter}${process.env.PATH}`, FAKE_BACKLOG_DIR: fakeBacklog } });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  const click = async (body) => fetch(`${base}/api/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port}`, 'X-AgentDesk': '1', Cookie: await pageCookie(base) }, body: JSON.stringify(body) });
  const startWaits = async () => Object.fromEntries((await (await fetch(`${base}/api/state`)).json()).tasks.filter((t) => t.startWait).map((t) => [t.id, t.startWait]));
  return { project, click, startWaits, stop: async () => { server.child.kill('SIGTERM'); await server.exited; } };
};

test('the Start click on a task behind a running one is refused with the reason, and one with a dead row or none ahead is not', async (t) => {
  const live = await startServer([atWork('TASK-1')]);
  t.after(live.stop);
  const refused = await live.click({ type: 'start_task', target: 'TASK-2' });
  assert.equal(refused.status, 400);
  assert.match(JSON.stringify(await refused.json()), /task waits on a task that is being worked on/);
  assert.equal((await live.click({ type: 'start_task', target: 'TASK-5' })).status, 200);
  const dead = await startServer([deadRow('TASK-1')]);
  t.after(dead.stop);
  assert.equal((await dead.click({ type: 'start_task', target: 'TASK-2' })).status, 200);
});

// TASK-710: the page offers no Start for a task with startWait, so every task whose click is refused must have it
test('the state says which To Do tasks wait, and on which task: behind a running one by the click\'s own rule, else an open dependency', async (t) => {
  // TASK-7 has no dependency: only what the coordinator said holds it, behind the running TASK-1
  const live = await startServer([atWork('TASK-1'), atWork('TASK-7', { role: 'reviewer', status: 'done', waitingOn: 'TASK-2' })]);
  fs.writeFileSync(path.join(live.project.root, 'backlog/tasks/task-7 - T.md'), taskFile(7));
  t.after(live.stop);
  await waitFor(async () => (await live.startWaits())['TASK-7'], { what: 'TASK-7 in the state', timeoutMs: 15000 });
  assert.deepEqual(await live.startWaits(), { 'TASK-2': { waitingOn: 'TASK-1' }, 'TASK-7': { waitingOn: 'TASK-1', waitingMore: 1 } });
  for (const target of ['TASK-2', 'TASK-7']) assert.equal((await live.click({ type: 'start_task', target })).status, 400, target);
  const dead = await startServer([deadRow('TASK-1')]);
  t.after(dead.stop);
  assert.deepEqual(await dead.startWaits(), { 'TASK-2': { waitingOn: 'TASK-1' } }, 'nobody works on TASK-1, and TASK-2 still depends on it');
});

// TASK-710: the parsed task files are kept between state builds
test('a task file is read again only when it changed', (t) => {
  const project = projectOf({ agents: [atWork('TASK-1')] });
  const file = path.join(project.root, 'backlog/tasks/task-2 - T.md');
  const behind = () => [...behindEach(configOf(project), ['TASK-2', 'TASK-5'])];
  const reads = t.mock.method(fs, 'readFileSync');
  const readsOfTask = () => reads.mock.calls.filter((call) => call.arguments[0] === file).length;
  assert.deepEqual(behind(), [['TASK-2', 'TASK-1']]);
  assert.deepEqual(behind(), [['TASK-2', 'TASK-1']]);
  assert.equal(readsOfTask(), 1, 'not read a second time');
  // the same size, so only the time of the write tells
  fs.writeFileSync(file, taskFile(2, 'To Do', ['TASK-9']));
  fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.deepEqual(behind(), []);
  assert.equal(readsOfTask(), 2);
});

test('the page has the words of the new answer in both languages', () => {
  const text = fs.readFileSync(path.join(PLUGIN_DIR, 'monitor', 'i18n.js'), 'utf8');
  assert.equal(text.split("'task waits on a task that is being worked on':").length - 1, 2);
});
