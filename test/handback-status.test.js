// The question at the end of a turn after an agent handed back (hooks/session-guard.js, lib/status-reminder.js): make the page true.
// Once for each hand-back, and silent whenever something already explains the task's status.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { PLUGIN_DIR, makeStartedProject: makeProject, projectEnv, readJson } = require('./helpers');

const { hooks } = readJson(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'));
const STOP = hooks.Stop[0].hooks[0].command;
const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const stamp = (ms) => ago(ms).slice(0, 16).replace('T', ' '); // as Backlog.md writes it

const writeState = (project, name, value) => { fs.mkdirSync(path.dirname(path.join(project.stateDir, name)), { recursive: true }); fs.writeFileSync(path.join(project.stateDir, name), JSON.stringify(value)); };
// A project with a live button watcher and a turn that began a minute ago, so the end of a turn says nothing else.
const quietProject = ({ turn = { at: ago(MINUTE) }, ...options } = {}) => {
  const project = makeProject(options);
  writeState(project, path.join('run', 'button-watcher.json'), { pid: 1, at: new Date().toISOString() });
  writeState(project, 'hook-nudges.json', { sessions: { s1: { questions: [], turn, at: ago(0) } } });
  return project;
};
const writeTask = (folder, id, status, { updated = stamp(HOUR), labels = [], dependencies = [] } = {}) => {
  const dir = path.join(folder, 'backlog', 'tasks');
  fs.mkdirSync(dir, { recursive: true });
  const list = (key, values) => (values.length ? `${key}:\n${values.map((value) => `  - ${value}`).join('\n')}` : `${key}: []`);
  fs.writeFileSync(path.join(dir, `${id.toLowerCase()} - Sample.md`), `---\nid: ${id}\ntitle: Sample\nstatus: ${status}\ncreated_date: '${stamp(40 * HOUR)}'\nupdated_date: '${updated}'\n${list('labels', labels)}\n${list('dependencies', dependencies)}\n---\n\ntext\n`);
};
// An agent that handed back five minutes ago, before the turn that is ending.
const row = (task, extra = {}) => ({ id: 'exec-1', role: 'executor', status: 'done', task, note: `${task} build it`, startedAt: ago(30 * MINUTE), updatedAt: ago(5 * MINUTE), endedAt: ago(5 * MINUTE), agentId: 'a1', session: 's1', recordedBy: 'hook', ...extra });
const withAgents = (project, ...rows) => writeState(project, 'agents.json', Object.fromEntries(rows.map((one) => [one.id, one])));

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
const ASKED = /make the page true/;

const check = ({ status = 'In Progress', task = {}, agent = {}, project: options, prepare, event } = {}, expected = false) => {
  const project = quietProject(options);
  writeTask(project.root, 'TASK-12', status, task);
  withAgents(project, row('TASK-12', agent));
  if (prepare) prepare(project);
  const said = stop(project, event);
  if (expected) assert.match(said, ASKED, JSON.stringify([status, task, agent]));
  else assert.equal(said, '', JSON.stringify([status, task, agent, String(prepare)]));
  return project;
};

test('a stale task after a hand-back: asked once, however often the turn ends', () => {
  const project = check({}, true);
  assert.equal(stop(project), '');
  assert.equal(stop(project), '');
  // the same agent again, after it was continued: a new hand-back
  withAgents(project, row('TASK-12', { resumes: 1, endedAt: ago(2 * MINUTE) }));
  assert.match(stop(project), ASKED);
  assert.equal(stop(project), '');
});

test('one message for several tasks, with the three answers', () => {
  const project = quietProject();
  writeTask(project.root, 'TASK-12', 'In Progress');
  writeTask(project.root, 'TASK-13', 'To Do');
  withAgents(project, row('TASK-12'), row('TASK-13', { id: 'exec-2', agentId: 'a2' }));
  const said = stop(project);
  assert.match(said, /TASK-12 \("In Progress"\), TASK-13 \("To Do"\)/);
  assert.match(said, /next step/);
  assert.match(said, /wait TASK-n --on/);
  assert.match(said, /Done/);
  assert.equal(said.match(/make the page true/g).length, 1);
  assert.equal(stop(project), '');
});

test('silent when the status was already updated or says it all', () => {
  check({ status: 'Done' });
  check({ status: 'Blocked' });
  check({ task: { updated: stamp(2 * MINUTE) } });
  check({ status: 'To Do', task: { updated: stamp(2 * MINUTE) } });
  check({ prepare: (p) => { fs.rmSync(path.join(p.root, 'backlog'), { recursive: true }); } });
});

test('silent for a review, research or plan hand-back, also after a build', () => {
  for (const role of ['reviewer', 'researcher', 'planner']) {
    check({ agent: { role } });
    check({ status: 'To Do', agent: { role } });
    check({ prepare: (p) => withAgents(p, row('TASK-12', { startedAt: ago(HOUR), endedAt: ago(40 * MINUTE) }), row('TASK-12', { id: 'r-1', agentId: 'a2', role })) });
  }
});

test('silent when it is not a hand-back: failed, stopped, a job, a helper, a row by hand, another session, an old one', () => {
  for (const agent of [{ status: 'failed' }, { status: 'stopped' }, { kind: 'job', id: 'job-x' }, { sideOf: 'TASK-12' }, { recordedBy: undefined }, { session: 's9' }, { startedAt: ago(15 * HOUR), endedAt: ago(13 * HOUR) }]) check({ agent });
});

test('silent while the session is not quiet, or the coordinator has not had the result yet', () => {
  check({ prepare: (p) => withAgents(p, row('TASK-12'), row('TASK-99', { id: 'exec-2', agentId: 'a2', status: 'working', endedAt: undefined })) });
  check({ prepare: (p) => withAgents(p, row('TASK-12'), row('TASK-12', { id: 'exec-2', agentId: 'a2', session: 's9', status: 'working', endedAt: undefined })) });
  check({ agent: { endedAt: ago(30000) } }); // ended during this turn: its notification may still wait
  check({ agent: { endedAt: ago(30000), returned: true } }, true); // a foreground agent: its result is in this turn
  check({ project: { turn: {} } });
  check({ project: { turn: { at: ago(MINUTE), quiet: true } } });
  check({ event: { stop_hook_active: true } });
  check({ project: { config: { coordinatorReminders: false } } });
});

test('silent when something explains the status', () => {
  for (const labels of [['later'], ['needs-decision'], ['mockup'], ['visual']]) check({ task: { labels } });
  check({ prepare: (p) => writeState(p, 'deferred-tasks.json', ['TASK-12']) });
  check({ task: { dependencies: ['TASK-13'] }, prepare: (p) => writeTask(p.root, 'TASK-13', 'To Do') });
  check({ prepare: (p) => writeTask(p.root, 'TASK-12.1', 'To Do') });
  check({ agent: { waitingOn: 'TASK-13' }, prepare: (p) => writeTask(p.root, 'TASK-13', 'To Do') });
  check({ prepare: (p) => writeState(p, 'user-actions.json', [{ id: 'ua-1', title: 'Look at TASK-12', status: 'open', steps: [] }]) });
  const wait = (at) => ({ 'TASK-12': { on: 'release', target: null, why: 'next release', at, until: null, status: 'In Progress' } });
  check({ prepare: (p) => writeState(p, 'task-waits.json', wait(ago(MINUTE))) });
  check({ prepare: (p) => writeState(p, 'task-waits.json', wait(ago(10 * MINUTE))) }); // set while its build ran
  check({ prepare: (p) => writeState(p, 'task-waits.json', wait(ago(2 * HOUR))) }, true); // a build started after it ended it
});

test('asked: the idle reminder does not say the same task again', () => {
  const project = check({}, true);
  assert.ok(readJson(path.join(project.stateDir, 'hook-nudges.json')).statuses['idle:TASK-12']);
});

test('a zero-padded task asked about after a hand-back of TASK-3 is named as its file has it, so the idle reminder stays off', () => {
  const project = quietProject();
  writeTask(project.root, 'TASK-003', 'In Progress');
  withAgents(project, row('TASK-3'));
  assert.match(stop(project), /TASK-003/);
  assert.ok(readJson(path.join(project.stateDir, 'hook-nudges.json')).statuses['idle:TASK-003']);
});

test('the agent continued on another task: the hand-back asked about is not asked about again', () => {
  const project = check({}, true);
  writeTask(project.root, 'TASK-13', 'In Progress');
  // as hooks/record-agent.js startOther leaves them: the finished row loses the agent's id, the new run has it
  const { agentId, ...ended } = readJson(path.join(project.stateDir, 'agents.json'))['exec-1'];
  withAgents(project, { ...ended, continuedAs: 'exec-2' }, row('TASK-13', { id: 'exec-2', agentId, resumes: 1, startedAt: ago(4 * MINUTE), endedAt: ago(2 * MINUTE) }));
  const said = stop(project);
  assert.match(said, /TASK-13/);
  assert.doesNotMatch(said, /TASK-12/);
  assert.equal(stop(project), '');
});

test('silent while a background shell of the session runs, recorded or not; the button watcher does not count', () => {
  const shell = (command) => ({ id: 'b1', type: 'shell', status: 'running', description: 'x', command });
  const project = check({ event: { background_tasks: [shell('gh run watch 123 --exit-status')] } });
  assert.match(stop(project), ASKED, 'asked once the shell is over');
  check({ event: { background_tasks: [shell('node "/p/plugin/cli/agentdesk.js" watch --once')] } }, true);
  check({ event: { background_tasks: [shell('node "/p/plugin/cli/agentdesk.js" watch --once'), shell('sleep 600')] } });
  check({ event: { background_tasks: [{ ...shell('sleep 1'), status: 'completed' }] } }, true);
});
