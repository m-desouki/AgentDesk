// decision-232: the launch hook refuses the start of a build while a task recorded in the `dependencies:` of its task is not Done
// (lib/start-overlap.js, dependencyRefusal). A review, research or plan run, and a fix once a build is on record, are never held.
// An archived or missing dependency holds nothing and is named in a note.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { dependencyRefusal, dependenciesOf, readDependencyRecord } = require('../plugin/monitor/lib/start-overlap');
const { PLUGIN_DIR, makeProject, readJson, runScript, tmpDir } = require('./helpers');

const taskFile = (id, status = 'To Do', dependencies = []) => `---\nid: ${id}\ntitle: Task\nstatus: ${status}\ndependencies: [${dependencies.join(', ')}]\ncreated_date: '2026-11-01 10:00'\n---\n`;
// list: [id, status, dependencies, folder]; folder is 'tasks' unless given
const projectOf = ({ list, agents = [], files = {}, language = 'en' }) => {
  const taskFiles = Object.fromEntries(list.map(([id, status, dependencies, folder = 'tasks']) => [`backlog/${folder}/${id.toLowerCase()} - T.md`, taskFile(id, status, dependencies)]));
  const project = makeProject({ config: { language }, files: { 'backlog/config.yml': 'project_name: "temp"\nstatuses: ["To Do", "In Progress", "Done"]\n', ...taskFiles, ...files } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify(Object.fromEntries(agents.map((row) => [row.id, row]))));
  return { ...project, config: { root: project.root, stateDir: project.stateDir, backlogDir: path.join(project.root, 'backlog'), language } };
};
const rowOf = (task, more = {}) => ({ id: `exec-${task}-${more.role || 'executor'}`, task, role: 'executor', status: 'done', startedAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z', ...more });
const ask = (project, launch = {}, agents) => dependencyRefusal({ config: project.config, launch: { role: 'executor', task: 'TASK-2', ...launch }, agents: agents || readJson(path.join(project.stateDir, 'agents.json')) });

test('a build whose dependency is not Done is refused, naming every unfinished one and how to go on', () => {
  const project = projectOf({ list: [['TASK-1', 'In Progress'], ['TASK-3', 'To Do'], ['TASK-4', 'Done'], ['TASK-2', 'To Do', ['TASK-1', 'TASK-3', 'TASK-4']]] });
  const { refusal, note } = ask(project);
  assert.match(refusal, /do not start the build of TASK-2 now: tasks recorded before it are not Done: TASK-1, TASK-3\./);
  assert.match(refusal, /A review, research or plan run on TASK-2 passes \(tag it \[review\], \[research\] or \[plan\]\), and so does a fix once a build of TASK-2 is on record\..*owner says in their own words.*remove these tasks from the dependencies of TASK-2/);
  assert.doesNotMatch(refusal, /TASK-4/);
  assert.equal(note, '');
  // a further task of the launch is checked too
  assert.match(ask(project, { task: 'TASK-4', alsoTasks: ['TASK-2'] }).refusal, /build of TASK-2/);
});

test('the refusal is in the project language', () => {
  const project = projectOf({ language: 'ar', list: [['TASK-1', 'To Do'], ['TASK-2', 'To Do', ['TASK-1']]] });
  const { refusal } = ask(project);
  assert.match(refusal, /^AgentDesk: \p{Script=Arabic}/u);
  assert.match(refusal, /TASK-2.*TASK-1/);
});

test('allowed: no recorded dependency, every dependency Done (also one moved to backlog/completed), or the task itself Done or unknown', () => {
  const none = { refusal: '', note: '' };
  assert.deepEqual(ask(projectOf({ list: [['TASK-1', 'To Do'], ['TASK-2', 'To Do']] })), none);
  assert.deepEqual(ask(projectOf({ list: [['TASK-1', 'Done'], ['TASK-5', 'Done', [], 'completed'], ['TASK-2', 'To Do', ['TASK-1', 'TASK-5']]] })), none);
  assert.deepEqual(ask(projectOf({ list: [['TASK-1', 'To Do'], ['TASK-2', 'Done', ['TASK-1']]] })), none);
  assert.deepEqual(ask(projectOf({ list: [['TASK-1', 'To Do']] })), none);
  assert.deepEqual(ask(projectOf({ list: [['TASK-1', 'To Do'], ['TASK-2', 'To Do', ['TASK-1']]] }), { task: 'decision-3' }), none);
  assert.deepEqual(ask(projectOf({ list: [['TASK-1', 'To Do'], ['TASK-2', 'To Do', ['TASK-1']]] }), { task: '' }), none);
});

test('an archived or missing dependency holds nothing and is named in a note; with an open one beside it, the refusal names it too', () => {
  const archived = projectOf({ list: [['TASK-1', 'To Do', [], 'archive/tasks'], ['TASK-2', 'To Do', ['TASK-1', 'TASK-9']]] });
  const { refusal, note } = ask(archived);
  assert.equal(refusal, '');
  assert.match(note, /dependencies of TASK-2 name archived tasks: TASK-1\./);
  assert.match(note, /ids with no task in the backlog: TASK-9\./);
  assert.deepEqual(dependenciesOf('TASK-2', readDependencyRecord(archived.config.backlogDir)), { open: [], archived: ['TASK-1'], missing: ['TASK-9'] });
  const both = projectOf({ list: [['TASK-1', 'To Do', [], 'archive/tasks'], ['TASK-3', 'In Progress'], ['TASK-2', 'To Do', ['TASK-1', 'TASK-3']]] });
  const held = ask(both);
  assert.match(held.refusal, /not Done: TASK-3\..*archived tasks: TASK-1\./);
  assert.equal(held.note, '');
});

test('zero-padded ids: the dependency is found however it is written, and printed as its file has it', () => {
  const project = projectOf({ list: [['TASK-001', 'In Progress'], ['TASK-004', 'Done'], ['TASK-002', 'To Do', ['TASK-1', 'task-004']]] });
  assert.match(ask(project, { task: 'TASK-2' }).refusal, /build of TASK-002 now: tasks recorded before it are not Done: TASK-001\./);
  assert.match(ask(project, { task: 'TASK-002' }).refusal, /not Done: TASK-001\./);
  assert.deepEqual(ask(projectOf({ list: [['TASK-001', 'Done'], ['TASK-002', 'To Do', ['TASK-1']]] }), { task: 'TASK-002' }), { refusal: '', note: '' });
  // a task named as its own dependency holds nothing
  assert.equal(ask(projectOf({ list: [['TASK-002', 'To Do', ['TASK-2']]] })).refusal, '');
});

test('a review, research or plan run is never held, and neither is a fix once a build is on record', () => {
  const list = [['TASK-1', 'In Progress'], ['TASK-2', 'In Progress', ['TASK-1']]];
  for (const role of ['reviewer', 'researcher', 'planner']) assert.equal(ask(projectOf({ list }), { role }).refusal, '', role);
  // a build of TASK-2 on record, in any state: the fix, merge or gate goes on
  for (const row of [rowOf('TASK-2'), rowOf('TASK-2', { status: 'working' }), rowOf('TASK-2', { role: undefined }), rowOf('TASK-02'), rowOf('TASK-3', { alsoTasks: ['TASK-2'] }), rowOf('TASK-2', { role: undefined, credit: true, id: 'credit-1' })]) {
    assert.equal(ask(projectOf({ list, agents: [row] })).refusal, '', JSON.stringify(row));
  }
  // one moved to the archive of the agents counts as well
  const archivedRow = projectOf({ list, files: { '.monitor/state/archive/agents-before-20261201.json': JSON.stringify({ a: rowOf('TASK-2') }) } });
  assert.equal(ask(archivedRow).refusal, '');
  // a review, a research run or a background job on the task is no build: the first build is still held
  for (const row of [rowOf('TASK-2', { role: 'reviewer' }), rowOf('TASK-2', { role: 'researcher' }), rowOf('TASK-2', { kind: 'job', id: 'job-1' }), rowOf('TASK-1')]) {
    assert.match(ask(projectOf({ list, agents: [row] })).refusal, /build of TASK-2/, JSON.stringify(row));
  }
  // a broken archive file is passed over
  const broken = projectOf({ list, files: { '.monitor/state/archive/agents-before-20261201.json': '{ broken' } });
  assert.match(ask(broken).refusal, /build of TASK-2/);
});

// ---- through the launch hook ----
const launchHook = (project, id, description, type = 'general-purpose') => JSON.parse(runScript(project, path.join(PLUGIN_DIR, 'hooks', 'record-agent.js'), [], {
  env: { CLAUDE_PROJECT_DIR: project.root, AGENTDESK_HOME: path.join(tmpDir('deps-home-'), 'desk') },
  input: JSON.stringify({ session_id: 's', cwd: project.root, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: id, tool_input: { description, prompt: 'Do it', subagent_type: type } }),
}).stdout || '{}').hookSpecificOutput || {};
const launchesOf = (project) => Object.keys(readJson(path.join(project.stateDir, 'hook-launches.json')) || {});

test('the hook denies the build in the project language and saves no launch; a review, research or plan launch goes through', () => {
  const project = projectOf({ language: 'ar', list: [['TASK-1', 'To Do'], ['TASK-2', 'To Do', ['TASK-1']]] });
  const denied = launchHook(project, 'toolu_build', 'TASK-2 build the page');
  assert.equal(denied.permissionDecision, 'deny');
  assert.match(denied.permissionDecisionReason, /^AgentDesk: \p{Script=Arabic}.*TASK-2.*TASK-1/u);
  assert.deepEqual(launchesOf(project), []);
  for (const [n, [description, type]] of [['TASK-2 review the diff'], ['TASK-2 the diff [review]'], ['TASK-2 work', 'Plan'], ['TASK-2 research the cause'], ['TASK-2 the diff (\u0648\u0643\u064a\u0644: \u0645\u0631\u0627\u062c\u0639\u0629)'], ['TASK-2 the cause (\u0648\u0643\u064a\u0644: \u0628\u062d\u062b)']].entries()) {
    assert.notEqual(launchHook(project, `toolu_${n}`, description, type).permissionDecision, 'deny', description);
  }
  // once TASK-1 is Done the build starts
  fs.writeFileSync(path.join(project.root, 'backlog', 'tasks', 'task-1 - T.md'), taskFile('TASK-1', 'Done'));
  assert.notEqual(launchHook(project, 'toolu_after', 'TASK-2 build the page').permissionDecision, 'deny');
});

test('the hook: a fix after the build goes through, an archived dependency is told in the launch note, a broken record refuses nothing', () => {
  const fix = projectOf({ list: [['TASK-1', 'To Do'], ['TASK-2', 'In Progress', ['TASK-1']]], agents: [rowOf('TASK-2')] });
  assert.notEqual(launchHook(fix, 'toolu_fix', 'TASK-2 fix the review findings').permissionDecision, 'deny');
  const archived = projectOf({ list: [['TASK-1', 'To Do', [], 'archive/tasks'], ['TASK-2', 'To Do', ['TASK-1']]] });
  const out = launchHook(archived, 'toolu_one', 'TASK-2 build');
  assert.notEqual(out.permissionDecision, 'deny');
  assert.match(out.additionalContext, /dependencies of TASK-2 name archived tasks: TASK-1/);
  const broken = projectOf({ list: [['TASK-1', 'To Do'], ['TASK-2', 'To Do', ['TASK-1']]] });
  fs.writeFileSync(path.join(broken.stateDir, 'agents.json'), '{ broken');
  assert.notEqual(launchHook(broken, 'toolu_two', 'TASK-2 build').permissionDecision, 'deny');
});

test('the role reads the coordinator label at the end of a description, in either language', () => {
  const { roleOf } = require('../plugin/monitor/lib/launch-text');
  const label = (words) => `TASK-2 a long title of the task here (\u0648\u0643\u064a\u0644: ${words})`;
  assert.equal(roleOf('general-purpose', label('\u0645\u0631\u0627\u062c\u0639\u0629')), 'reviewer');
  assert.equal(roleOf('general-purpose', label('\u0645\u0631\u0627\u062c\u0639\u0629 \u0623\u0645\u0627\u0646')), 'reviewer');
  assert.equal(roleOf('general-purpose', label('\u0628\u062d\u062b')), 'researcher');
  assert.equal(roleOf('general-purpose', label('\u0628\u062d\u062b \u0648\u0625\u0635\u0644\u0627\u062d')), 'executor', 'research and fix');
  assert.equal(roleOf('general-purpose', label('\u0625\u0635\u0644\u0627\u062d')), 'executor');
  assert.equal(roleOf('general-purpose', label('\u0628\u0646\u0627\u0621')), 'executor');
  assert.equal(roleOf('general-purpose', 'TASK-2 a long title of the task here (agent: review)'), 'reviewer');
});
