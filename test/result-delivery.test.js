// A TASK agent's result that has not reached the owner (lib/result-delivery.js, hooks/record-agent.js, hooks/session-guard.js): marked at
// the hand-back, delivered by a feed line, a card or the turn's last message, and Stop asks at most twice per hand-back.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { PLUGIN_DIR, makeStartedProject, projectEnv, runScript, readJson } = require('./helpers');

const { tracksResult, resultMarkOf, deliveryOf, undeliveredByTask, UNDELIVERED, DELIVERED } = require(path.join(PLUGIN_DIR, 'monitor', 'lib', 'result-delivery'));

const HOOK = path.join(PLUGIN_DIR, 'hooks', 'record-agent.js');
const { hooks } = readJson(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'));
const STOP = hooks.Stop[0].hooks[0].command;
const MINUTE = 60000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();

const writeState = (project, name, value) => { fs.mkdirSync(path.dirname(path.join(project.stateDir, name)), { recursive: true }); fs.writeFileSync(path.join(project.stateDir, name), typeof value === 'string' ? value : JSON.stringify(value)); };
// A started project with a live button watcher and a turn that began a minute ago, so the end of a turn says nothing else.
const quietProject = (options) => {
  const project = makeStartedProject(options);
  writeState(project, path.join('run', 'button-watcher.json'), { pid: 1, at: new Date().toISOString() });
  writeState(project, 'hook-nudges.json', { sessions: { s1: { questions: [], turn: { at: ago(MINUTE) }, at: ago(0) } } });
  return project;
};
const fire = (project, event) => assert.equal(runScript(project, HOOK, [], { input: JSON.stringify({ session_id: 's1', cwd: project.root, ...event }), env: { CLAUDE_PROJECT_DIR: project.root }, cwd: project.root }).status, 0);
const rows = (project) => Object.values(readJson(path.join(project.stateDir, 'agents.json')));
const rowOf = (project, agentId) => rows(project).find((row) => row.agentId === agentId);

// The main session launches an agent with this description, it starts and hands back.
const runAgent = (project, agentId, description, { stopOnly = false, from = '' } = {}) => {
  fire(project, { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: `l-${agentId}`, ...(from ? { agent_id: from } : {}), tool_input: { description, subagent_type: 'general-purpose', model: 'sonnet' } });
  fire(project, { hook_event_name: 'SubagentStart', agent_id: agentId, agent_type: 'general-purpose' });
  if (!stopOnly) fire(project, { hook_event_name: 'PostToolUse', tool_name: 'SubagentHandback', agent_id: agentId, tool_input: { message: 'report' } });
  fire(project, { hook_event_name: 'SubagentStop', agent_id: agentId, agent_type: 'general-purpose' });
};

// Runs the Stop hook of hooks.json as the harness does; why it blocks, '' for silence.
const stop = (project, event = {}) => {
  const result = spawnSync('sh', ['-c', STOP], {
    cwd: project.root, encoding: 'utf8', timeout: 30000,
    input: JSON.stringify({ hook_event_name: 'Stop', session_id: 's1', cwd: project.root, background_tasks: [], last_assistant_message: 'Fine.', ...event }),
    env: projectEnv(project, { CLAUDE_PLUGIN_ROOT: PLUGIN_DIR, CLAUDE_PROJECT_DIR: project.root }),
  });
  assert.deepEqual([result.status, result.stderr], [0, '']);
  if (!result.stdout) return '';
  const output = JSON.parse(result.stdout);
  assert.equal(output.decision, 'block');
  return output.reason;
};
const ASKED = /has not reached the owner yet/;

// A row the hook recorded, handed back five minutes ago, with its result open.
const openRow = (task, extra = {}) => ({ id: 'exec-1', role: 'executor', status: 'done', task, startedAt: ago(30 * MINUTE), endedAt: ago(5 * MINUTE), agentId: 'a1', session: 's1', recordedBy: 'hook', result: UNDELIVERED, resultAt: ago(5 * MINUTE), resultAsks: 0, ...extra });
const withAgents = (project, ...list) => writeState(project, 'agents.json', Object.fromEntries(list.map((one) => [one.id, one])));
const feedLine = (fields) => `${JSON.stringify({ id: 'f1', at: new Date().toISOString(), kind: 'info', ref: '', text: '', ...fields })}\n`;

test('only a TASK run of the main session is tracked: helpers with no task, agents of agents and jobs are not', () => {
  const base = { recordedBy: 'hook', task: 'TASK-7' };
  assert.equal(tracksResult(base), true);
  assert.equal(tracksResult({ recordedBy: 'hook', task: '' }), false, 'a helper with no task');
  assert.equal(tracksResult({ ...base, parentAgentId: 'p1' }), false, 'started by another agent');
  assert.equal(tracksResult({ ...base, sideOf: 'TASK-7', task: '' }), false);
  assert.equal(tracksResult({ ...base, recordedBy: 'hook-job' }), false, 'a background job');
  assert.equal(tracksResult({ ...base, recordedBy: 'manual' }), false, 'recorded by hand');
  assert.deepEqual(resultMarkOf({ recordedBy: 'hook', task: '' }, 'x'), {});
  assert.deepEqual(resultMarkOf(base, 'x'), { result: UNDELIVERED, resultAt: 'x', resultAsks: 0 });
});

test('deliveryOf: a later feed line or card that names the task, or the message; earlier or automatic lines do not count', () => {
  const row = openRow('TASK-7');
  const later = new Date().toISOString();
  assert.equal(deliveryOf(row, {}), '');
  assert.equal(deliveryOf(row, { feed: [{ at: later, ref: 'TASK-7', text: 'built' }] }), 'feed');
  assert.equal(deliveryOf(row, { feed: [{ at: later, ref: '', text: 'TASK-7 is built' }] }), 'feed');
  assert.equal(deliveryOf(row, { feed: [{ at: ago(10 * MINUTE), ref: 'TASK-7', text: 'started' }] }), '', 'before the hand-back');
  assert.equal(deliveryOf(row, { feed: [{ at: later, ref: 'TASK-7', text: 'gate passed', auto: true }] }), '', 'the monitor wrote it by itself');
  assert.equal(deliveryOf(row, { feed: [{ at: later, ref: 'TASK-70', text: 'TASK-70 built' }] }), '', 'another task');
  assert.equal(deliveryOf(row, { cards: [{ id: 'decision-3', title: 'Merge TASK-7?', text: '', madeMs: Date.now() }] }), 'card');
  assert.equal(deliveryOf(row, { cards: [{ id: 'decision-3', title: 'Merge TASK-7?', text: '', madeMs: Date.now() - 10 * MINUTE, atMs: Date.now() - 10 * MINUTE }] }), '', 'an older card');
  assert.equal(deliveryOf(row, { message: 'TASK-7 is built and reviewed.' }), 'message');
  assert.equal(deliveryOf(row, { message: 'All fine.' }), '');
});

test('the hand-back marks a TASK run not delivered; a stop without a hand-back too; a helper and an agent of an agent are ignored', () => {
  const project = makeStartedProject();
  runAgent(project, 'agent-t1', 'TASK-7 build it');
  assert.equal(rowOf(project, 'agent-t1').result, UNDELIVERED);
  assert.ok(rowOf(project, 'agent-t1').resultAt);
  runAgent(project, 'agent-t2', 'TASK-8 build it', { stopOnly: true });
  assert.equal(rowOf(project, 'agent-t2').result, UNDELIVERED, 'SubagentStop when there was no hand-back');
  runAgent(project, 'agent-h1', 'look something up');
  assert.equal(rowOf(project, 'agent-h1').result, undefined, 'a helper with no task');
  runAgent(project, 'agent-c1', 'TASK-9 part of it', { from: 'agent-t1' });
  assert.equal(rowOf(project, 'agent-c1').result, undefined, 'started by another agent');
});

test('"resultGuard": false marks nothing and asks nothing', () => {
  const project = quietProject({ config: { resultGuard: false } });
  runAgent(project, 'agent-t1', 'TASK-7 build it');
  assert.equal(rowOf(project, 'agent-t1').result, undefined);
  withAgents(project, openRow('TASK-7'));
  assert.equal(stop(project), '');
});

test('Stop asks at most twice per hand-back; a Stop that goes on because of a Stop hook never asks', () => {
  const project = quietProject();
  withAgents(project, openRow('TASK-7'));
  const said = stop(project);
  assert.match(said, ASKED);
  assert.match(said, /TASK-7/);
  assert.equal(stop(project, { stop_hook_active: true }), '');
  assert.match(stop(project), ASKED);
  assert.equal(stop(project), '');
  assert.equal(rows(project)[0].resultAsks, 2);
  assert.equal(rows(project)[0].result, UNDELIVERED, 'still marked on the page');
  // the same agent continued and handed back again: a new hand-back
  withAgents(project, openRow('TASK-7', { resultAt: ago(MINUTE) }));
  assert.match(stop(project), ASKED);
});

test('the last message that names the task delivers it, even at a Stop that goes on because of a Stop hook', () => {
  const project = quietProject();
  withAgents(project, openRow('TASK-7'));
  assert.match(stop(project), ASKED);
  assert.equal(stop(project, { stop_hook_active: true, last_assistant_message: 'TASK-7 is built: the tests pass.' }), '');
  assert.equal(rows(project)[0].result, DELIVERED);
  assert.equal(rows(project)[0].deliveredBy, 'message');
  assert.equal(stop(project), '');
});

test('a feed line or a card with the task\'s ref delivers it', () => {
  const byFeed = quietProject();
  withAgents(byFeed, openRow('TASK-7'));
  writeState(byFeed, 'feed.jsonl', feedLine({ ref: 'TASK-7', text: 'built, under review' }));
  assert.equal(stop(byFeed), '');
  assert.equal(rows(byFeed)[0].deliveredBy, 'feed');

  const byCard = quietProject();
  withAgents(byCard, openRow('TASK-7'));
  writeState(byCard, 'user-actions.json', { 'ua-1': { id: 'ua-1', title: 'Try TASK-7 on your phone', status: 'open', createdAt: new Date().toISOString() } });
  assert.equal(stop(byCard), '');
  assert.equal(rows(byCard)[0].deliveredBy, 'card');

  const automatic = quietProject();
  withAgents(automatic, openRow('TASK-7'));
  writeState(automatic, 'feed.jsonl', feedLine({ ref: 'TASK-7', text: 'gate passed', auto: true }));
  assert.match(stop(automatic), ASKED, 'a line the monitor wrote by itself');
});

test('another session\'s open result is not asked about here', () => {
  const project = quietProject();
  withAgents(project, openRow('TASK-7', { session: 's2' }));
  assert.equal(stop(project), '');
  assert.equal(rows(project)[0].result, UNDELIVERED);
});

test('undeliveredByTask: the newest run of each task, read lazily, without delivered ones', () => {
  let reads = 0;
  const none = () => { reads += 1; return {}; };
  assert.deepEqual([...undeliveredByTask({ a: { ...openRow('TASK-7'), result: DELIVERED } }, none)], []);
  assert.equal(reads, 0, 'nothing open: the feed and cards are not read');
  const one = openRow('TASK-7');
  assert.deepEqual([...undeliveredByTask({ a: one }, none)], [['TASK-7', { agentId: 'a1', at: one.resultAt }]]);
  const newer = { ...openRow('TASK-7', { id: 'exec-2', agentId: 'a2', startedAt: ago(MINUTE) }), result: undefined };
  assert.deepEqual([...undeliveredByTask({ a: openRow('TASK-7'), b: newer }, none)], [], 'a newer run supersedes it');
  const delivered = () => ({ feed: [{ at: new Date().toISOString(), ref: 'TASK-7', text: 'x' }] });
  assert.deepEqual([...undeliveredByTask({ a: openRow('TASK-7') }, delivered)], []);
});

// ---- after review: how a task is named, cards closed in the turn, other sessions, Done tasks ----
const { namedKeys } = require(path.join(PLUGIN_DIR, 'monitor', 'lib', 'result-delivery'));
const writeTask = (project, id, status, folder = 'tasks') => {
  const dir = path.join(project.root, 'backlog', folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id.toLowerCase()} - Sample.md`), `---\nid: ${id}\ntitle: Sample\nstatus: ${status}\n---\n\ntext\n`);
};

test('a task is named as TASK-n with any hyphen and padding, as #n, or as n standing alone; numbers inside other things are not', () => {
  const named = (text) => [...namedKeys(text)];
  for (const text of ['المهمة 536 جاهزة', '536: built and reviewed', '| 536 | MERGE |', 'see #536', 'task 536 is done', 'TASK-0536 done', 'TASK\u2011536 done', 'TASK\u2010536 done', 'task-536 done']) assert.deepEqual(named(text), ['TASK-536'], text);
  for (const text of ['0.4.1 released', 'on 2026-12-27', 'at 10:30', 'v536', '5360 lines', '536.5 MB', 'TASK-5360']) assert.equal(named(text).includes('TASK-536'), false, text);
  assert.deepEqual(named('TASK-12.1 and TASK-003'), ['TASK-12.1', 'TASK-3']);
  // Arabic joins a one-letter word to the next: the id is read all the same
  assert.deepEqual(named('TASK-536 وTASK-537').sort(), ['TASK-536', 'TASK-537']);
  for (const text of ['لـTASK-536', 'بTASK-536', 'للمهمةTASK-536', 'المهمة536', 'TASK-536وبعد', 'و#536']) assert.deepEqual(named(text), ['TASK-536'], text);
  assert.equal(deliveryOf(openRow('TASK-537'), { message: 'تم TASK-536 وTASK-537' }), 'message');
  assert.equal(deliveryOf(openRow('TASK-003'), { message: 'TASK-3 is built.' }), 'message', 'padded row, plain message');
  assert.equal(deliveryOf(openRow('TASK-3'), { message: 'TASK-003 is built.' }), 'message', 'plain row, padded message');
  assert.equal(deliveryOf(openRow('TASK-536'), { message: '| 536 | MERGE |' }), 'message');
  assert.equal(deliveryOf(openRow('TASK-7'), { feed: [{ at: openRow('TASK-7').resultAt, ref: 'TASK-007', text: '' }] }), 'feed', 'a line written in the same second');
});

test('the block says that only the last message is read, and names the task', () => {
  const project = quietProject();
  withAgents(project, openRow('TASK-7'));
  assert.match(stop(project), /name the task \(TASK-7\) in your message, as only the last message of the turn is read/);
});

test('a card made before the hand-back and closed during the turn delivers it', () => {
  const project = quietProject();
  withAgents(project, openRow('TASK-7'));
  const old = ago(20 * MINUTE);
  writeState(project, 'user-actions.json', { 'ua-1': { id: 'ua-1', title: 'Try TASK-7 on your phone', status: 'done', createdAt: old, updatedAt: old, doneAt: new Date().toISOString() } });
  assert.equal(stop(project), '');
  assert.equal(rows(project)[0].deliveredBy, 'card');
});

test('a message in another session delivers that session\'s result; asking stays with the row\'s own session', () => {
  const project = quietProject();
  withAgents(project, openRow('TASK-7', { session: 's2' }));
  assert.equal(stop(project), '', 'not asked in s1');
  assert.equal(rows(project)[0].resultAsks, 0);
  assert.equal(stop(project, { last_assistant_message: 'المهمة 7 جاهزة' }), '');
  assert.equal(rows(project)[0].result, DELIVERED);
});

test('a task that is Done or archived is not asked about, and not marked on the page', () => {
  const done = quietProject();
  writeTask(done, 'TASK-7', 'Done');
  withAgents(done, openRow('TASK-7'));
  assert.equal(stop(done), '');
  const archived = quietProject();
  writeTask(archived, 'TASK-7', 'In Progress', path.join('archive', 'tasks'));
  withAgents(archived, openRow('TASK-7'));
  assert.equal(stop(archived), '');
  const open = quietProject();
  writeTask(open, 'TASK-7', 'In Progress');
  withAgents(open, openRow('TASK-7'));
  assert.match(stop(open), ASKED);
  assert.deepEqual([...undeliveredByTask({ a: openRow('TASK-7') }, () => ({}), (id) => id === 'TASK-7')], []);
});
