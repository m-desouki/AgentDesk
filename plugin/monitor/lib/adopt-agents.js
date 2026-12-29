// Agents that were already running when the monitor was set up: no start of theirs was seen, so they had no row until they ended. While the
// existing work is not recorded (lib/takeover.js), each gets a working row at the first thing heard of it: a tool call of its own
// (hooks/on-agent-tool.sh), or its name in `background_tasks` at the end of the main session's turn. Once recorded, nothing here does anything.
const path = require('path');
const { isTakeoverPending } = require('./takeover');
const { readStateJson } = require('./state-file');
const { updateJson } = require('./safe-write');
const { redact } = require('./redact');
const { addBeat, openBeat, runningTasks } = require('./agent-beat');
const { clip, firstLine, taskRefOf, roleOf, recordIdOf } = require('./launch-text');
const { rowOfAgent } = require('./agent-tasks');
const { modelNameOf } = require('./model-name');

const MAX_NOTE = 160;
const agentsFile = (config) => path.join(config.stateDir, 'agents.json');
const readAgents = (config) => { try { return readStateJson(agentsFile(config)); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } };

// What a list entry says about an agent: its role, task and words.
const wordsOf = (agentType, description) => {
  const note = clip(redact(firstLine(description)), MAX_NOTE);
  return { role: roleOf(agentType, note), task: taskRefOf(description), note: note || agentType || 'agent' };
};

// A new working row for an agent that has none. `adopted` marks it (lib/agent-limit.js); `unnamed` marks one with no words yet, so that a later list can give them.
const addRow = (config, { agentId, agentType, session, description, model }) => {
  const now = new Date().toISOString();
  let added = false;
  updateJson(agentsFile(config), (agents) => {
    if (rowOfAgent(agents, agentId)) return;
    const { role, task, note } = wordsOf(agentType, description);
    const id = recordIdOf(role, task, agentType, agentId, agents);
    openBeat(config.stateDir, agentId);
    agents[id] = { id, role, status: 'working', task, note, ...(description ? {} : { unnamed: true }), ...(model ? { model } : {}), startedAt: now, updatedAt: now, agentId, agentType, session, recordedBy: 'hook', adopted: true };
    added = true;
  });
  return added;
};

// A call of an agent that has no row yet. One with an empty agent type is no agent (hooks/record-agent.js, SubagentStart and Stop).
const adoptByCall = (config, event) => {
  const agentId = String(event.agent_id || '');
  if (!agentId || !event.agent_type || !isTakeoverPending(config) || rowOfAgent(readAgents(config), agentId)) return;
  const added = addRow(config, { agentId, agentType: String(event.agent_type), session: event.session_id || '', model: modelNameOf(event.model) });
  if (added) addBeat(config.stateDir, agentId, `+ ${String(event.tool_name || '').replace(/\s/g, '')} ${String(event.model || '').replace(/\s/g, '')}`);
};

// The subagents the end of the main session's turn names as still running.
const adoptListed = (config, event) => {
  if (!isTakeoverPending(config)) return;
  for (const task of (runningTasks(event) || []).filter((one) => one.type === 'subagent')) {
    const agentId = String(task.id);
    const description = String(task.description || '');
    if (addRow(config, { agentId, agentType: String(task.agent_type || ''), session: event.session_id || '', description })) continue;
    if (!description || !rowOfAgent(readAgents(config), agentId)?.unnamed) continue;
    updateJson(agentsFile(config), (agents) => {
      const row = rowOfAgent(agents, agentId);
      if (!row?.unnamed) return;
      const { unnamed: _unnamed, ...kept } = row;
      agents[row.id] = { ...kept, ...wordsOf(row.agentType, description) };
    });
  }
};

module.exports = { adoptByCall, adoptListed };
