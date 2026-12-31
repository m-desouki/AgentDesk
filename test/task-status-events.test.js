// A builder's confirmed launch moves its task from To Do to In Progress (lib/task-status-events.js): only an executor's, only from To Do,
// only main's file, once per task, never while the backlog CLI writes, and not with statusFromEvents false. Done is never set.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { PLUGIN_DIR, makeProject, runScript, readJson, tmpDir } = require('./helpers');

const LIB = path.join(PLUGIN_DIR, 'monitor', 'lib');
const HOOK = path.join(PLUGIN_DIR, 'hooks', 'record-agent.js');
const events = require(path.join(LIB, 'task-status-events'));
const { builderTaskOf, withStatus, statusOf, busyBacklogPids, tryMove, moveOnLaunch, retryPending, statusNotesOf, readLedger, taskFileOf, backlogWriting } = events;
const { ageSeconds } = require(path.join(LIB, 'platform'));

const taskText = (status, { id = 'TASK-9', updated = "'2026-12-19T13:58:00Z'", eol = '\n' } = {}) => [
  '---', `id: ${id}`, "title: 'Export the report'", `status: ${status}`, 'assignee: []', "created_date: '2026-12-19T13:48:00Z'",
  ...(updated ? [`updated_date: ${updated}`] : []), 'labels: []', 'dependencies: []', '---', '', '## Description', '', 'status: To Do is only text here', '',
].join(eol);
const FILE = 'backlog/tasks/task-9 - Export-the-report.md';
const project = (status = 'To Do', config = {}, files = {}) => makeProject({ config, files: { [FILE]: taskText(status), ...files } });
const configOf = (p, more = {}) => ({ stateDir: p.stateDir, backlogDir: path.join(p.root, 'backlog'), repo: p.root, ...more });
const statusIn = (p, file = FILE) => statusOf(fs.readFileSync(path.join(p.root, file), 'utf8'));
const idle = () => false;
const builder = (more = {}) => ({ id: 'x', role: 'executor', recordedBy: 'hook', task: 'TASK-9', note: 'TASK-9 build the export', agentId: 'agent-b1', status: 'working', ...more });

test('only a builder whose description opens with its task moves it', () => {
  assert.equal(builderTaskOf(builder()), 'TASK-9');
  assert.equal(builderTaskOf(builder({ task: 'TASK-09', note: 'task-9: build' })), 'TASK-9');
  assert.equal(builderTaskOf(builder({ role: 'reviewer' })), '', 'a reviewer moves nothing');
  assert.equal(builderTaskOf(builder({ role: 'planner' })), '', 'a planner builds nothing');
  assert.equal(builderTaskOf(builder({ sideOf: 'TASK-9' })), '', "a subagent's own helper moves nothing");
  assert.equal(builderTaskOf(builder({ id: 'job-1', kind: 'job' })), '', 'a background job is no builder');
  assert.equal(builderTaskOf(builder({ recordedBy: 'cli' })), '', 'a row written by hand is not a confirmed launch');
  assert.equal(builderTaskOf(builder({ note: 'build the export (TASK-9)' })), '', 'the id must open the description');
  assert.equal(builderTaskOf(builder({ note: 'TASK-90 build' })), '', 'another task in the description');
  assert.equal(builderTaskOf(builder({ note: 'TASK-9.1 build' })), '', 'a subtask is another task');
  assert.equal(builderTaskOf(null), '');
});

test('the new text changes the status and the date in the front matter only, as the file wrote them', () => {
  const now = Date.parse('2026-12-25T10:20:30.456Z');
  const next = withStatus(taskText('To Do'), 'In Progress', now);
  assert.equal(statusOf(next), 'In Progress');
  assert.match(next, /^updated_date: '2026-12-25T10:20:30Z'$/m);
  assert.match(next, /^status: To Do is only text here$/m, 'the body is left as it is');
  assert.equal(next.replace('In Progress', 'To Do').replace("'2026-12-25T10:20:30Z'", "'2026-12-19T13:58:00Z'"), taskText('To Do'), 'nothing else changed');
  assert.match(withStatus(taskText('To Do', { updated: '2026-12-19 13:58' }), 'In Progress', now), /^updated_date: 2026-12-25 10:20$/m, 'the older date form');
  assert.match(withStatus(taskText('To Do', { updated: '' }), 'In Progress', now), /^created_date: .*\nupdated_date: '2026-12-25T10:20:30Z'$/m, 'added when missing');
  const crlf = withStatus(taskText("'To Do'", { eol: '\r\n' }), 'In Progress', now);
  assert.equal(statusOf(crlf), 'In Progress');
  assert.ok(crlf.includes('status: In Progress\r\n'), 'line ends are kept');
  assert.equal(statusOf(taskText("'To Do'")), 'To Do', 'a quoted status');
  assert.equal(withStatus('no front matter', 'In Progress'), null);
  assert.equal(withStatus('---\nid: TASK-9\n---\n', 'In Progress'), null, 'no status line');
});

test('a backlog command started a moment ago is a write under way; a long-running one is not', () => {
  const ps = [
    '  101     1      00:05 backlog task edit 9 -s Done',
    '  102     1      00:07 /usr/local/bin/node /usr/local/lib/node_modules/backlog.md/cli.js task create x',
    '  103     1   02:10:00 backlog browser',
    '  104     1      00:03 grep backlog',
    '  105     1      00:02 /opt/bin/backlog.exe draft list',
    '  106     1      00:02 node /x/agentdesk.js agent --task TASK-9',
    'garbage',
  ].join('\n');
  assert.deepEqual(busyBacklogPids(ps, ageSeconds), [101, 102, 105]);
  assert.deepEqual(busyBacklogPids('', ageSeconds), []);
});

test('To Do moves to In Progress once, in the main checkout only, and a status set by hand afterwards stays', () => {
  const p = project('To Do', {}, { 'worktrees/TASK-9/backlog/tasks/task-9 - Export-the-report.md': taskText('To Do') });
  const config = configOf(p);
  assert.equal(moveOnLaunch(config, builder(), { writing: idle }), 'moved');
  assert.equal(statusIn(p), 'In Progress');
  assert.equal(statusIn(p, 'worktrees/TASK-9/backlog/tasks/task-9 - Export-the-report.md'), 'To Do', "a worktree's copy is not written");
  assert.equal(readLedger(p.stateDir)['TASK-9'].set, 'In Progress');
  // set back by hand: the next builder of the task leaves it, and the page is told
  fs.writeFileSync(path.join(p.root, FILE), taskText('To Do'));
  assert.equal(moveOnLaunch(config, builder({ agentId: 'agent-b2' }), { writing: idle }), 'moved before');
  assert.equal(tryMove(config, 'TASK-9', { writing: idle }), 'moved before');
  assert.equal(statusIn(p), 'To Do', 'never written over twice');
});

test('any other status is left as it is, Done is never set, and the switch turns it off', () => {
  for (const status of ['In Progress', 'Done', 'Blocked']) {
    const p = project(status);
    assert.equal(moveOnLaunch(configOf(p), builder(), { writing: idle }), `status ${status}`);
    assert.equal(statusIn(p), status);
    assert.deepEqual(readLedger(p.stateDir), {});
  }
  const off = project('To Do');
  assert.equal(moveOnLaunch(configOf(off, { statusFromEvents: false }), builder(), { writing: idle }), 'off');
  assert.equal(statusIn(off), 'To Do');
  const reviewer = project('To Do');
  assert.equal(moveOnLaunch(configOf(reviewer), builder({ role: 'reviewer' }), { writing: idle }), 'not a builder');
  assert.equal(statusIn(reviewer), 'To Do');
});

test('no file, or two files of the task in main, and nothing is written', () => {
  const none = makeProject({ files: { 'worktrees/TASK-9/backlog/tasks/task-9 - x.md': taskText('To Do') } });
  assert.equal(moveOnLaunch(configOf(none), builder(), { writing: idle }), 'no file', 'a task only a worktree has');
  const two = project('To Do', {}, { 'backlog/tasks/task-9 - other.md': taskText('To Do') });
  assert.equal(taskFileOf(path.join(two.root, 'backlog'), 'TASK-9'), '');
  assert.equal(moveOnLaunch(configOf(two), builder(), { writing: idle }), 'no file');
  assert.equal(statusIn(two), 'To Do');
  const other = makeProject({ files: { 'backlog/tasks/task-90 - x.md': taskText('To Do', { id: 'TASK-90' }) } });
  assert.equal(taskFileOf(path.join(other.root, 'backlog'), 'TASK-9'), '', 'task-90 is not task-9');
});

test('while the backlog CLI writes the move waits, and a later event makes it', () => {
  const p = project('To Do');
  const config = configOf(p);
  assert.equal(moveOnLaunch(config, builder(), { writing: () => true }), 'pending');
  assert.equal(statusIn(p), 'To Do');
  assert.equal(readLedger(p.stateDir)['TASK-9'].pending, true);
  assert.deepEqual(retryPending(config, { writing: () => true }), [['TASK-9', 'pending']]);
  assert.deepEqual(retryPending(config, { writing: idle }), [['TASK-9', 'moved']]);
  assert.equal(statusIn(p), 'In Progress');
  assert.deepEqual(retryPending(config, { writing: idle }), [], 'nothing waits any more');
  // a move put off for hours is dropped
  const old = project('To Do');
  moveOnLaunch(configOf(old), builder(), { writing: () => true });
  assert.deepEqual(retryPending(configOf(old), { writing: idle, now: Date.now() + 3 * 3600 * 1000 }), []);
  assert.equal(statusIn(old), 'To Do');
  assert.deepEqual(readLedger(old.stateDir), {});
});

test('a file changed between the look and the write is left alone, and the move waits', () => {
  const p = project('To Do');
  const changed = taskText('To Do').replace('Export the report', 'Export the report, edited');
  const writing = () => { fs.writeFileSync(path.join(p.root, FILE), changed); return false; }; // a writer that comes in between
  assert.equal(tryMove(configOf(p), 'TASK-9', { writing }), 'pending');
  assert.equal(fs.readFileSync(path.join(p.root, FILE), 'utf8'), changed);
});

test('the page is told of a status set by hand and of a build finished and not handed over', () => {
  const ledger = { 'TASK-1': { set: 'In Progress' }, 'TASK-2': { set: 'In Progress' }, 'TASK-3': { set: 'In Progress' }, 'TASK-4': { set: 'In Progress' }, 'TASK-5': { pending: true }, 'TASK-6': { set: 'In Progress' } };
  const statuses = { 'TASK-1': 'To Do', 'TASK-2': 'Done', 'TASK-3': 'In Progress', 'TASK-4': 'In Progress', 'TASK-5': 'To Do', 'TASK-6': 'In Progress' };
  const runs = {
    'TASK-3': [{ role: 'executor', status: 'done', startedAt: '2026-12-25T10:00:00Z' }, { role: 'reviewer', status: 'working', startedAt: '2026-12-25T11:00:00Z' }],
    'TASK-4': [{ role: 'executor', status: 'done', startedAt: '2026-12-25T10:00:00Z' }, { role: 'executor', status: 'working', startedAt: '2026-12-25T11:00:00Z' }],
    'TASK-6': [{ role: 'executor', status: 'done', startedAt: '2026-12-25T10:00:00Z' }, { role: 'executor', status: 'failed', startedAt: '2026-12-25T11:00:00Z' }],
  };
  const notes = statusNotesOf(ledger, (id) => statuses[id], (id) => runs[id]);
  assert.deepEqual(Object.fromEntries(notes), { 'TASK-1': { byHand: 'To Do' }, 'TASK-3': { finished: true } });
});

// The hook as Claude Code runs it.
const fire = (p, event) => assert.equal(runScript(p, HOOK, [], { input: JSON.stringify({ session_id: 's1', cwd: p.root, ...event }), env: { CLAUDE_PROJECT_DIR: p.root }, cwd: p.root }).status, 0);
const launch = (p, description, agentId) => {
  fire(p, { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: `l-${agentId}`, tool_input: { description, subagent_type: 'general-purpose', prompt: 'work' } });
  fire(p, { hook_event_name: 'SubagentStart', agent_id: agentId, agent_type: 'general-purpose' });
  fire(p, { hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: `l-${agentId}`, tool_input: { description, subagent_type: 'general-purpose', prompt: 'work' }, tool_response: { agentId, status: 'async_launched' } });
};
const hookLog = (p) => { try { return fs.readFileSync(path.join(p.stateDir, 'logs', 'hooks.log'), 'utf8'); } catch { return ''; } };

test('the recorder moves the task when a builder starts, and not for a reviewer or with the switch off', () => {
  const p = project('To Do');
  launch(p, 'TASK-9 [review] the diff', 'agent-r00001');
  assert.equal(statusIn(p), 'To Do', 'a reviewer moves nothing');
  launch(p, 'TASK-9 build the export', 'agent-b00001');
  assert.equal(statusIn(p), 'In Progress', hookLog(p));
  assert.equal(readJson(path.join(p.stateDir, 'task-status.json'))['TASK-9'].agentId, 'agent-b00001');
  fire(p, { hook_event_name: 'SubagentStop', agent_id: 'agent-b00001', agent_type: 'general-purpose' });
  assert.equal(statusIn(p), 'In Progress', 'Done is not set when the agent ends');
  assert.equal(hookLog(p), '');
  const off = project('To Do', { statusFromEvents: false });
  launch(off, 'TASK-9 build the export', 'agent-b00002');
  assert.equal(statusIn(off), 'To Do');
});

test('a PostToolUse that comes before SubagentStart (a background launch) moves the task too', () => {
  const p = project('To Do');
  const input = { description: 'TASK-9 build the export', subagent_type: 'general-purpose', prompt: 'work' };
  fire(p, { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'l-1', tool_input: input });
  fire(p, { hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'l-1', tool_input: input, tool_response: { agentId: 'agent-b00003', status: 'async_launched' } });
  assert.equal(statusIn(p), 'To Do', 'no row yet');
  fire(p, { hook_event_name: 'SubagentStart', agent_id: 'agent-b00003', agent_type: 'general-purpose' });
  assert.equal(statusIn(p), 'In Progress', hookLog(p));
  assert.equal(hookLog(p), '');
});

test('a board whose statuses have no In Progress is left alone', () => {
  for (const [name, list] of [['backlog/config.yml', 'statuses: ["To Do", "Doing", "Done"]'], ['backlog/config.yml', 'statuses:\n- To Do\n- Doing\n- Done'], ['backlog.config.yml', "statuses: ['To Do', 'Doing', 'Done']"]]) {
    const p = project('To Do', {}, { [name]: `project_name: x\r\n${list}\n` });
    assert.equal(moveOnLaunch(configOf(p), builder(), { writing: idle }), 'no status In Progress', list);
    assert.equal(statusIn(p), 'To Do');
    assert.deepEqual(readLedger(p.stateDir), {});
  }
  const has = project('To Do', {}, { 'backlog/config.yml': 'statuses: ["To Do", "In Progress", "Done"]\n' });
  assert.equal(moveOnLaunch(configOf(has), builder(), { writing: idle }), 'moved');
});

test("a new task with an archived task's id moves, and gets none of its notes", () => {
  const p = project('To Do');
  const config = configOf(p);
  const reused = taskText('To Do').replace('2026-12-19T13:48:00Z', '2026-12-22T09:00:00Z');
  assert.equal(moveOnLaunch(config, builder(), { writing: idle }), 'moved');
  assert.equal(readLedger(p.stateDir)['TASK-9'].created, '2026-12-19T13:48:00Z');
  const note = (created) => Object.fromEntries(statusNotesOf(readLedger(p.stateDir), () => 'To Do', () => [], () => created));
  assert.deepEqual(note('2026-12-19T13:48:00Z'), { 'TASK-9': { byHand: 'To Do' } });
  assert.deepEqual(note('2026-12-22T09:00:00Z'), {}, 'the new task');
  // the first task is archived (no file): what was done for it is kept
  fs.rmSync(path.join(p.root, FILE));
  assert.equal(tryMove(config, 'TASK-9', { writing: idle }), 'moved before');
  fs.writeFileSync(path.join(p.root, FILE), reused);
  assert.equal(moveOnLaunch(config, builder({ agentId: 'agent-b2' }), { writing: idle }), 'moved');
  assert.equal(statusIn(p), 'In Progress');
  assert.equal(readLedger(p.stateDir)['TASK-9'].created, '2026-12-22T09:00:00Z');
  // a move put off for the earlier task is not made for the new one
  const waiting = project('To Do');
  assert.equal(moveOnLaunch(configOf(waiting), builder(), { writing: () => true }), 'pending');
  fs.writeFileSync(path.join(waiting.root, FILE), reused);
  assert.deepEqual(retryPending(configOf(waiting), { writing: idle }), [['TASK-9', 'another task']]);
  assert.equal(statusIn(waiting), 'To Do');
});

test('a project named through a symlink: a backlog command running in it is seen', (t) => {
  const p = project('To Do');
  const link = path.join(tmpDir('agentdesk-link-'), 'link');
  try { fs.symlinkSync(p.root, link, 'junction'); } catch { return t.skip('no symlinks here'); }
  const platform = { listWithAge: () => '  999999     1      00:02 backlog task edit 9', ageSeconds, workingDirOf: () => p.root };
  assert.equal(backlogWriting(link, platform), true);
  assert.equal(backlogWriting(p.root, platform), true);
  assert.equal(backlogWriting(link, { ...platform, workingDirOf: () => path.dirname(p.root) }), false, 'one that runs elsewhere');
});

test('no list of processes: a ps that did not answer holds the move, a system that never lists them (Windows) does not', () => {
  const p = project('To Do');
  assert.equal(backlogWriting(p.root, { listWithAge: () => null }), true, 'ps did not answer');
  assert.equal(backlogWriting(p.root, { listWithAge: () => null, listsAges: false }), false, 'Windows');
  assert.equal(require('../plugin/monitor/lib/platform/windows').listsAges, false);
});
