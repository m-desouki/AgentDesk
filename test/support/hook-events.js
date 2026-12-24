// The events Claude Code 2.1.355 sends its hooks, with the field names seen in a recorded session, and a small stand-in for its dispatcher:
// an event runs every command that the plugin's hook files have for it, through a shell, as Claude Code does.
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { PLUGIN_DIR, projectEnv, readJson } = require('../helpers');

// the two files Claude Code merges: the standard one, and the one plugin.json names
const HOOKS = Object.assign({}, ...['hooks.json', 'interrupt.json'].map((name) => JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'hooks', name), 'utf8')).hooks));
const commandsFor = (event) => (HOOKS[event.hook_event_name] || [])
  .filter(({ matcher }) => !matcher || new RegExp(`^(?:${matcher})$`).test(event.tool_name || event.notification_type || ''))
  .flatMap((entry) => entry.hooks.map((hook) => hook.command));

const MAIN_MODEL = 'claude-opus-5-6';
// A session of `project`. Every method sends one event and returns what the hooks printed. older: the fields of Claude Code before 2.1.145
// (no model, no background_tasks). mode: the permission mode of the session.
const session = (project, { id = 's1', older = false, mode = 'default', env = {}, root = PLUGIN_DIR, cwd = project.root } = {}) => {
  const common = { session_id: id, transcript_path: path.join(project.root, 'no-such-folder', `${id}.jsonl`), cwd, prompt_id: 'p1' };
  const turn = (model) => ({ permission_mode: mode, effort: { level: 'medium' }, ...(older ? {} : { model, context_window: { context_window_size: 200000 } }) });
  const by = (agent) => (agent ? { agent_id: agent.id, agent_type: agent.type || 'general-purpose' } : {});
  const modelOf = (agent) => (agent ? agent.model || 'claude-sonnet-5-6' : MAIN_MODEL);
  const send = (event) => {
    const input = JSON.stringify(event);
    return commandsFor(event).map((command) => {
      const result = spawnSync('sh', ['-c', command], { cwd, encoding: 'utf8', timeout: 30000, input, env: projectEnv(project, { CLAUDE_PLUGIN_ROOT: root, CLAUDE_PROJECT_DIR: project.root, ...env }) });
      assert.deepEqual([result.status, result.stderr], [0, ''], command);
      return result.stdout ? JSON.parse(result.stdout) : null;
    }).filter(Boolean);
  };
  const tool = (hook_event_name, agent, tool_name, rest) => send({ ...common, ...turn(modelOf(agent)), ...by(agent), hook_event_name, tool_name, ...rest });
  const running = (tasks) => (older ? {} : { background_tasks: tasks, session_crons: [] });
  return {
    send,
    common,
    prompt: (prompt) => send({ ...common, permission_mode: 'default', hook_event_name: 'UserPromptSubmit', prompt }),
    before: (agent, name, input = {}) => tool('PreToolUse', agent, name, { tool_input: input, tool_use_id: 'toolu_1' }),
    after: (agent, name, input = {}, response = {}) => tool('PostToolUse', agent, name, { tool_input: input, tool_response: response, tool_use_id: 'toolu_1', duration_ms: 5 }),
    failed: (agent, name, input = {}) => tool('PostToolUseFailure', agent, name, { tool_input: input, tool_use_id: 'toolu_1', error: 'x', is_interrupt: false }),
    launch: (call, input, parent) => tool('PreToolUse', parent, 'Agent', { tool_input: { prompt: 'Do it.', subagent_type: 'general-purpose', run_in_background: false, ...input }, tool_use_id: call }),
    start: (agent) => send({ ...common, ...by(agent), hook_event_name: 'SubagentStart' }),
    answer: (call, agent, status, parent) => tool('PostToolUse', parent, 'Agent', { tool_input: { prompt: 'Do it.', subagent_type: agent.type || 'general-purpose' }, tool_use_id: call,
      tool_response: { status, prompt: 'Do it.', agentId: agent.id, agentType: agent.type || 'general-purpose', ...(older ? {} : { resolvedModel: modelOf(agent) }), ...(status === 'async_launched' ? { isAsync: true, description: 'x', outputFile: '/x' } : { content: [{ type: 'text', text: 'ok' }], totalTokens: 1 }) } }),
    // a background Bash call, as its answer names the task. ends: the field Claude Code adds in an agent in the foreground, whose job ends with it;
    // it is absent in an agent in the background and in the main session
    background: (agent, command, taskId, { ends = false } = {}) => tool('PostToolUse', agent, 'Bash', { tool_input: { command, description: 'x', run_in_background: true }, tool_use_id: 'toolu_2', duration_ms: 5,
      tool_response: { stdout: '', stderr: '', interrupted: false, isImage: false, noOutputExpected: false, backgroundTaskId: taskId, backgroundOutputPath: '/x', ...(ends ? { backgroundEndsWithFinalResponse: true } : {}) } }),
    agentStop: (agent, tasks = []) => send({ ...common, ...turn(modelOf(agent)), ...by(agent), hook_event_name: 'SubagentStop', stop_hook_active: false, agent_transcript_path: '/no/such/file.jsonl', last_assistant_message: 'All done.', ...running(tasks) }),
    stop: (tasks = [], last_assistant_message = 'Done.', extra = {}) => send({ ...common, ...turn(MAIN_MODEL), hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message, ...running(tasks), ...extra }),
    interrupt: () => send({ ...common, ...turn(MAIN_MODEL), hook_event_name: 'Interrupt', source: 'user', reason: 'stop', via: 'client' }),
    notify: (notification_type) => send({ ...common, hook_event_name: 'Notification', message: 'x', notification_type }),
    stopFailure: (agent, last_assistant_message) => send({ ...common, hook_event_name: 'StopFailure', error: 'rate_limit', ...(last_assistant_message ? { last_assistant_message } : {}), ...(agent ? { agent_id: agent.id, agent_type: agent.type || 'general-purpose' } : {}) }),
    end: (reason = 'other') => send({ ...common, hook_event_name: 'SessionEnd', reason }),
  };
};
const shellTask = (id, command = 'x') => ({ id, type: 'shell', status: 'running', description: 'x', command });
const agentTask = (agent) => ({ id: agent.id, type: 'subagent', status: 'running', description: 'x', agent_type: agent.type || 'general-purpose' });
// the prompt Claude Code sends itself with the result of a background task
const resultPrompt = (id, status, exitCode) => `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>toolu_2</tool-use-id>\n<status>${status}</status>\n<summary>Background command "x" ${status}${exitCode === undefined ? '' : ` (exit code ${exitCode})`}</summary>\n</task-notification>`;

const agentsOf = (project) => readJson(path.join(project.stateDir, 'agents.json'));
const rowOf = (project, agent) => Object.values(agentsOf(project)).find((row) => row.agentId === agent.id);
const trailOf = (project, agent, kind = 'log') => path.join(project.stateDir, 'run', 'agents', `${agent.id}.${kind}`);
// The trail as if nothing had been written for so many minutes (and the row's own times with it).
const age = (project, agent, minutes) => {
  const at = Date.now() - minutes * 60000;
  if (fs.existsSync(trailOf(project, agent))) fs.utimesSync(trailOf(project, agent), at / 1000, at / 1000);
  const agents = agentsOf(project);
  for (const row of Object.values(agents)) if (row.agentId === agent.id) Object.assign(row, { startedAt: new Date(at - 60000).toISOString(), updatedAt: new Date(at).toISOString(), ...(row.lastActivity ? { lastActivity: new Date(at).toISOString() } : {}) });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify(agents));
};

module.exports = { HOOKS, session, shellTask, agentTask, resultPrompt, agentsOf, rowOf, trailOf, age };
