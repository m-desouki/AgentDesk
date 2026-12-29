// Agents that ran before the monitor was set up (plugin/monitor/lib/adopt-agents.js): a working row from the first thing heard of them
// while the existing work is not recorded, and nothing of it once it is.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { PLUGIN_DIR, MONITOR_DIR, makeProject, projectEnv, tmpDir, runScript, startScript, waitFor, readJson, freshPort } = require('./helpers');
const { setTakeover } = require(path.join(MONITOR_DIR, 'lib', 'takeover'));
const { statusMismatches } = require(path.join(MONITOR_DIR, 'lib', 'status-reminder'));
const { limitRefusal } = require(path.join(MONITOR_DIR, 'lib', 'agent-limit'));
const { changeWorkSettings } = require(path.join(MONITOR_DIR, 'lib', 'work-settings'));
const { writeBinding } = require(path.join(MONITOR_DIR, 'lib', 'session-binding'));
const { openBeat, fileOf } = require(path.join(MONITOR_DIR, 'lib', 'agent-beat'));

const RECORDER = path.join(PLUGIN_DIR, 'hooks', 'record-agent.js');
const GUARD = path.join(PLUGIN_DIR, 'hooks', 'session-guard.js');

const setUp = ({ pending = true, files } = {}) => {
  const project = makeProject({ files });
  fs.mkdirSync(project.stateDir, { recursive: true });
  if (pending) setTakeover(project, 'pending');
  return project;
};
const env = (project) => ({ CLAUDE_PLUGIN_ROOT: PLUGIN_DIR, CLAUDE_PROJECT_DIR: project.root });
const base = (project, event) => JSON.stringify({ session_id: 's1', cwd: project.root, ...event });
// a tool call of a subagent, through the shell hook as Claude Code runs it
const call = (project, agentId, mark = 'start', session = 's1') => {
  const event = { session_id: session, hook_event_name: mark === 'start' ? 'PreToolUse' : 'PostToolUse', agent_id: agentId, agent_type: 'general-purpose', tool_name: 'Bash', model: 'claude-sonnet-5-6', tool_input: { command: 'ls' } };
  const ran = spawnSync('sh', [path.join(PLUGIN_DIR, 'hooks', 'on-agent-tool.sh'), mark], { cwd: project.root, env: projectEnv(project, env(project)), input: base(project, event), encoding: 'utf8' });
  assert.equal(ran.status, 0, ran.stderr);
};
const fire = (project, script, event) => assert.equal(runScript(project, script, [], { input: base(project, event), env: env(project), cwd: project.root }).status, 0);
const stop = (project, tasks) => fire(project, GUARD, { hook_event_name: 'Stop', background_tasks: tasks, last_assistant_message: 'Fine.' });
const listed = (id, description) => ({ id, type: 'subagent', status: 'running', description, agent_type: 'general-purpose' });
const rows = (project) => { try { return Object.values(readJson(path.join(project.stateDir, 'agents.json'))); } catch { return []; } };

test('AD1: a call of an agent that ran before the setup gives it a working row, once', () => {
  const project = setUp();
  call(project, 'earlier1');
  call(project, 'earlier1', 'end');
  call(project, 'earlier1');
  const all = rows(project);
  assert.equal(all.length, 1);
  assert.deepEqual([all[0].status, all[0].agentId, all[0].recordedBy, all[0].model], ['working', 'earlier1', 'hook', 'sonnet']);
});

test('AD2: the end of the turn names it with its words and task; it ends as done with them', () => {
  const project = setUp();
  call(project, 'earlier2');
  stop(project, [listed('earlier2', 'TASK-3 build the login page'), listed('earlier3', 'fix the order email')]);
  const byId = Object.fromEntries(rows(project).map((row) => [row.agentId, row]));
  assert.deepEqual([byId.earlier2.status, byId.earlier2.note, byId.earlier2.task], ['working', 'TASK-3 build the login page', 'TASK-3']);
  assert.deepEqual([byId.earlier3.status, byId.earlier3.note], ['working', 'fix the order email']);
  assert.equal(rows(project).length, 2);
  fire(project, RECORDER, { hook_event_name: 'SubagentStop', agent_id: 'earlier2', agent_type: 'general-purpose', background_tasks: [] });
  const ended = rows(project).find((row) => row.agentId === 'earlier2');
  assert.deepEqual([ended.status, ended.note], ['done', 'TASK-3 build the login page']);
});

test('AD3: with the existing work recorded, or never asked for, neither a call nor the list makes a row', () => {
  for (const status of ['done', null]) {
    const project = setUp({ pending: false });
    if (status) setTakeover(project, status);
    call(project, 'other1');
    stop(project, [listed('other1', 'fix it')]);
    assert.deepEqual(rows(project), []);
  }
});

test('AD4: old In Progress tasks are asked about only after the existing work is recorded', () => {
  const files = { 'backlog/tasks/task-1 - old.md': "---\nid: TASK-1\ntitle: Old\nstatus: In Progress\ncreated_date: '2026-01-01 10:00'\nupdated_date: '2026-01-01 10:00'\nlabels: []\n---\n" };
  const project = setUp({ files });
  const config = { ...project, backlogDir: path.join(project.root, 'backlog'), repo: project.root };
  assert.deepEqual(statusMismatches(config, 's1').idle, []);
  setTakeover(project, 'done');
  assert.deepEqual(statusMismatches(config, 's1').idle, ['TASK-1']);
});

test('AD5: the page is told while the work is not recorded, and no more after `survey --done`', async (t) => {
  const port = freshPort();
  const project = makeProject({ config: { port } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  setTakeover(project, 'pending');
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const state = async () => (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
  await waitFor(async () => { try { return (await state()).takeoverPending === true; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  assert.equal(runScript(project, path.join(MONITOR_DIR, 'survey.js'), ['--done'], { cwd: project.root }).status, 0);
  await waitFor(async () => (await state()).takeoverPending === false, { what: 'the line to go', timeoutMs: 15000 });
});

test('AD6: a pending marker in the session\'s folder does not hide the trail of an agent on the bound monitor', () => {
  const folder = setUp();
  const bound = setUp({ pending: false });
  openBeat(bound.stateDir, 'bound1');
  const config = { file: path.join(bound.root, '.claude', 'monitor.json'), root: bound.root, name: 'temp' };
  writeBinding('s6', config, projectEnv(folder)); // a session of its own: the other tests share this account's records
  call(folder, 'bound1', 'start', 's6');
  assert.match(fs.readFileSync(fileOf(bound.stateDir, 'bound1'), 'utf8'), /^\+ Bash claude-sonnet-5-6$/m);
  assert.deepEqual(rows(folder), []);
  assert.ok(!fs.existsSync(path.join(folder.stateDir, 'logs', 'hooks.log')));
});

test('AD7: a call with an empty agent type makes no row', () => {
  const project = setUp();
  fire(project, RECORDER, { hook_event_name: 'PreToolUse', agent_id: 'tick1', agent_type: '', tool_name: 'Bash' });
  assert.equal(runScript(project, RECORDER, ['seen'], { input: base(project, { hook_event_name: 'PreToolUse', agent_id: 'tick1', agent_type: '', tool_name: 'Bash' }), env: env(project), cwd: project.root }).status, 0);
  assert.deepEqual(rows(project), []);
});

test('AD8: with parallel work off, the agents from before the setup do not refuse the run that records the work, and only that one', () => {
  const project = setUp();
  call(project, 'earlier8');
  const config = { ...project, backlogDir: path.join(project.root, 'backlog') };
  const agents = readJson(path.join(project.stateDir, 'agents.json'));
  const desk = { AGENTDESK_HOME: path.join(tmpDir('adopt-home-'), 'desk') };
  const ask = (description) => limitRefusal({ config, agents, launches: {}, env: desk, event: { session_id: 's1', tool_use_id: 't1', tool_input: { description, prompt: 'go' } } });
  for (const parallel of [true, false]) changeWorkSettings(project.root, { parallel }, desk);
  assert.match(ask('TASK-9 build it'), /limit is 1/);
  assert.match(ask('[research] TASK-9 compare'), /limit is 1/);
  assert.equal(ask('[research] record the work under way'), '');
  setTakeover(project, 'done');
  assert.match(ask('[research] record the work under way'), /limit is 1/);
});
