// The task's own model (its label "model-<name>"), written into a build's Agent call by the launch hook (lib/task-model.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { PLUGIN_DIR, makeProject, projectEnv, readJson } = require('./helpers');
const { modelLabelOf } = require('../plugin/monitor/lib/task-model');

const HOOK = path.join(PLUGIN_DIR, 'hooks', 'record-agent.js');
const fire = (project, event) => {
  const run = spawnSync('node', [HOOK], { input: JSON.stringify({ session_id: 'session-1', cwd: project.root, ...event }), encoding: 'utf8', env: projectEnv(project), timeout: 30000 });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout ? JSON.parse(run.stdout).hookSpecificOutput : {};
};
const tasksDir = (project) => path.join(project.root, 'backlog', 'tasks');
const addTask = (project, number, labels) => {
  fs.mkdirSync(tasksDir(project), { recursive: true });
  fs.writeFileSync(path.join(tasksDir(project), `task-${number} - job.md`), `---\nid: TASK-${number}\ntitle: job\nstatus: To Do\nlabels: [${labels.join(', ')}]\ndependencies: []\n---\n`);
};
const call = (input = {}, extra = {}) => ({
  hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'tool-m1', ...extra,
  tool_input: { description: 'TASK-7 build the filter', prompt: 'do it', subagent_type: 'general-purpose', run_in_background: true, ...input },
});
const project7 = (labels = ['model-opus'], config = {}) => { const project = makeProject({ config }); addTask(project, 7, labels); return project; };
const launchesOf = (project) => Object.values(readJson(path.join(project.stateDir, 'hook-launches.json')));

test('one label gives the model; none, two or an unknown one give none', () => {
  assert.deepEqual(modelLabelOf({ labels: ['feature', 'Model-Opus'] }), { model: 'opus', problem: '' });
  assert.deepEqual(modelLabelOf({ labels: ['credit-fable'] }), { model: '', problem: '' });
  assert.deepEqual(modelLabelOf({ labels: ['model-opus', 'model-haiku'] }), { model: '', problem: 'two' });
  assert.deepEqual(modelLabelOf({ labels: ['model-gpt'] }), { model: '', problem: 'unknown' });
  assert.deepEqual(modelLabelOf(undefined), { model: '', problem: '' });
});

test('a build with no model gets the task\'s, with every other field and the row key kept', () => {
  const project = project7();
  const said = fire(project, call());
  const { prompt, ...rest } = said.updatedInput;
  assert.deepEqual(rest, { description: 'TASK-7 build the filter', subagent_type: 'general-purpose', run_in_background: true, model: 'opus' });
  assert.match(prompt, /^do it\n\nAgentDesk row key: r-/);
  assert.equal(said.permissionDecision, undefined);
  assert.doesNotMatch(said.additionalContext || '', /passes no model/);
  assert.equal(launchesOf(project)[0].model, 'opus');
});

test('a task named by the prompt\'s "Task:" line counts too', () => {
  assert.equal(fire(project7(), call({ description: 'build the filter', prompt: 'Task: TASK-7\ndo it' })).updatedInput.model, 'opus');
});

test('a task with no model label, or no file, starts as before: the call\'s model is not touched', () => {
  for (const [project, input] of [[project7(['feature']), {}], [makeProject(), {}], [project7(), { description: 'TASK-99 build' }]]) {
    const said = fire(project, call(input));
    assert.equal(said.updatedInput.model, undefined);
    assert.equal(said.permissionDecision, undefined);
    assert.doesNotMatch(said.additionalContext || '', /labelled|model label/);
  }
});

test('two labels or an unknown one: nothing is written, and it is said', () => {
  for (const [labels, words] of [[['model-opus', 'model-haiku'], /two model labels/], [['model-best'], /unknown model label/]]) {
    const said = fire(project7(labels), call());
    assert.equal(said.updatedInput.model, undefined);
    assert.equal(said.permissionDecision, undefined);
    assert.match(said.additionalContext, words);
  }
});

test('the call\'s own model wins, and a different one is said', () => {
  const other = fire(project7(), call({ model: 'haiku' }));
  assert.equal(other.updatedInput.model, 'haiku');
  assert.match(other.additionalContext, /labelled model-opus, and this launch passes another model/);
  const same = fire(project7(), call({ model: 'opus' }));
  assert.equal(same.updatedInput.model, 'opus');
  assert.doesNotMatch(same.additionalContext || '', /labelled/);
});

test('a review, research or plan run keeps its own model', () => {
  for (const description of ['TASK-7 review the filter', 'TASK-7 research the filter', 'TASK-7 plan the filter']) {
    assert.equal(fire(project7(), call({ description })).updatedInput.model, undefined, description);
  }
});

test('a launch by an agent is left alone', () => {
  const said = fire(project7(), call({}, { agent_id: 'agent-parent1' }));
  assert.equal(said.updatedInput.model, undefined);
  assert.doesNotMatch(said.additionalContext || '', /labelled/);
});

test('a fork is not refused and gets no model; it is said', () => {
  const said = fire(project7(), call({ subagent_type: 'fork' }));
  assert.equal(said.updatedInput.model, undefined);
  assert.equal(said.permissionDecision, undefined);
  assert.match(said.additionalContext, /a fork runs on your own model/);
});

test('in auto mode the call is not changed: the model is only said', () => {
  const project = project7();
  const said = fire(project, call({}, { permission_mode: 'auto' }));
  assert.equal(said.updatedInput, undefined);
  assert.equal(said.permissionDecision, undefined);
  assert.match(said.additionalContext, /pass model "opus" yourself/);
  assert.equal(launchesOf(project)[0].model, '');
});

test('"coordinatorReminders": false keeps the model and drops the words', () => {
  const project = project7(['model-opus'], { coordinatorReminders: false });
  assert.equal(fire(project, call()).updatedInput.model, 'opus');
  assert.equal(fire(project, call({ model: 'haiku' })).additionalContext, undefined);
});

test('a task record that cannot be read lets the launch start as before', () => {
  const asFile = makeProject();
  fs.mkdirSync(path.join(asFile.root, 'backlog'), { recursive: true });
  fs.writeFileSync(tasksDir(asFile), 'not a folder');
  const asFolder = makeProject();
  fs.mkdirSync(path.join(tasksDir(asFolder), 'task-7 - job.md'), { recursive: true });
  for (const project of [asFile, asFolder]) {
    const said = fire(project, call());
    assert.equal(said.updatedInput.model, undefined);
    assert.equal(said.permissionDecision, undefined);
    assert.match(said.updatedInput.prompt, /AgentDesk row key/);
  }
});

test('a resume by message is not a launch: nothing is written into it, and the row keeps its model', () => {
  const project = project7();
  const agentId = 'agent-model001';
  fire(project, call());
  fire(project, { hook_event_name: 'SubagentStart', agent_id: agentId, agent_type: 'general-purpose' });
  fire(project, { hook_event_name: 'SubagentStop', agent_id: agentId, agent_type: 'general-purpose' });
  const message = { tool_name: 'SendMessage', tool_use_id: 'tool-msg', tool_input: { to: agentId, message: 'TASK-7: fix it' } };
  assert.deepEqual(fire(project, { hook_event_name: 'PreToolUse', ...message }), {});
  fire(project, { hook_event_name: 'PostToolUse', ...message, tool_response: { success: true, resumedAgentId: agentId } });
  const row = Object.values(readJson(path.join(project.stateDir, 'agents.json'))).find((one) => one.agentId === agentId);
  assert.deepEqual([row.status, row.model], ['working', 'opus']);
});
