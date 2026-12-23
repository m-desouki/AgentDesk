#!/usr/bin/env node
// MCP server (stdio, JSON-RPC 2.0, one message per line) for the project's coordinator monitor. No dependencies.
// It serves the project the session was opened in (CLAUDE_PROJECT_DIR, else its own cwd), or the one the user bound the session to
// (monitor/lib/session-binding.js), and nothing else: every tool runs the matching monitor script with that folder as cwd and the
// session's id in its environment, and the script finds .claude/monitor.json from there.
// A project without a monitor config gets a clear error from every tool and no file is touched.
const fs = require('fs');
const path = require('path');
const { isRefused, readStateJson, readStateText } = require('../monitor/lib/state-file');
const readline = require('readline');
const { spawnSync } = require('child_process');
const { loadConfig, bindingHint, MonitorConfigError } = require('../monitor/lib/config');
const { sessionOfServer } = require('../monitor/lib/session-binding');
const { latestRequests, splitOpenRequests } = require('../monitor/lib/open-requests');
// The node binary for child scripts: process.execPath disappears when Homebrew upgrades Node under a long-running process.
const nodeBinary = () => (require('fs').existsSync(process.execPath) ? process.execPath : 'node');

const MONITOR_DIR = path.join(__dirname, '..', 'monitor');
const PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const PROTOCOL_VERSION = '2024-11-05';
// The plugin's own version, from its manifest (one place to bump); 'unknown' if the manifest cannot be read.
const PLUGIN_VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.claude-plugin', 'plugin.json'), 'utf8')).version || 'unknown'; }
  catch { return 'unknown'; }
})();
const SCRIPT_TIMEOUT_MS = 20000;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

class ToolError extends Error {}
const toolErrorOf = (error) => (isRefused(error) ? new ToolError(error.message) : error);

const projectConfig = () => {
  try { return loadConfig({ cwd: PROJECT_DIR, env: process.env, session: sessionOfServer() }); } // asked each time: a binding can change while this runs
  catch (e) { if (e instanceof MonitorConfigError) throw new ToolError(`${e.message}${bindingHint(e)}`); throw e; }
};

const runScript = (script, args) => {
  projectConfig(); // fail early, with the config's own message
  const result = spawnSync(nodeBinary(), [path.join(MONITOR_DIR, script), ...args], { cwd: PROJECT_DIR, encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS, env: { ...process.env, CLAUDE_CODE_SESSION_ID: sessionOfServer() } });
  if (result.error) throw new ToolError(`could not run ${script}: ${result.error.message}`);
  if (result.status !== 0) throw new ToolError((result.stderr || result.stdout || `${script} exited with ${result.status}`).trim());
  return result.stdout.trim();
};

const stateJson = (name, fallback) => {
  try { return readStateJson(path.join(projectConfig().stateDir, name)); }
  catch (e) { if (e.code === 'ENOENT' || e instanceof SyntaxError) return fallback; throw toolErrorOf(e); }
};

const requestLists = () => {
  let text = '';
  try { text = readStateText(path.join(projectConfig().stateDir, 'requests.jsonl')); } catch (e) { if (e.code !== 'ENOENT') throw toolErrorOf(e); }
  return splitOpenRequests(latestRequests(text), { staleAfterHours: projectConfig().requests.staleAfterHours });
};

// The list «Ready now», from the running server (monitor/next.js). A server that is down never fails the status: it says so.
const readyNow = () => {
  try { return JSON.parse(runScript('next.js', [])); }
  catch (e) { return { unavailable: e instanceof ToolError ? e.message : 'the monitor gave no list' }; }
};

// Once a session: this server's code is older than the running monitor (lib/server-version.js). Never fails the status.
const updateNote = () => {
  try { return runScript('version-note.js', []); }
  catch (e) { if (e instanceof ToolError) return ''; throw e; }
};

// The harness names an agent by its agent id; the monitor row has its own readable id. Either one is accepted.
const agentRowId = ({ id, agentId }) => {
  if (id) return id;
  if (!agentId) throw new ToolError('give "id" (the monitor row) or "agentId" (the id the Agent tool returned)');
  const agents = stateJson('agents.json', {});
  const found = Object.keys(agents).find((key) => agents[key] && agents[key].agentId === agentId);
  if (!found) throw new ToolError(`no monitor row for agent ${agentId}; list them with monitor_agents`);
  return found;
};

const text = (description) => ({ type: 'string', description });
// The expected time of an agent's run, set by the coordinator: whole minutes, 1 to 360 (agent.js --expect checks the range).
const EXPECTED_MINUTES = { type: 'integer', minimum: 1, maximum: 360, description: 'Expected minutes for this run (1-360), set by the coordinator; the row\'s clock compares with it instead of past runs' };
const expectArgs = (input) => (input.expectedMinutes != null ? ['--expect', String(input.expectedMinutes)] : []);
// The task this one waits on once its own work is finished: TASK-n, or "none" for nothing (agent.js --waiting-on checks the shape).
const WAITING_ON = { type: 'string', description: 'TASK-n this task waits on now that its own work is finished (the row shows an hourglass and "waiting on TASK-n" instead of the pause icon until that task is Done); "none" says it waits on nothing (its backlog dependencies are not shown either). Goes on a finished row too, only the newest row of the task' };
const waitingArgs = (input) => {
  if (input.waitingOn == null) return [];
  const value = String(input.waitingOn).trim();
  if (!/^(TASK-\d+(?:\.\d+)*|none)$/i.test(value)) throw new ToolError('"waitingOn" must be TASK-n, or none');
  return ['--waiting-on', value];
};

// Tool arguments come from the model: check them against the tool's schema before anything reaches a script, so a missing or
// mistyped argument is a clear message instead of an internal error (or the text "undefined" on the feed).
const TYPE_OF = { integer: Number.isInteger, string: (v) => typeof v === 'string', boolean: (v) => typeof v === 'boolean', array: Array.isArray, object: (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v) };
const checkArguments = (tool, input) => {
  if (!TYPE_OF.object(input)) throw new ToolError(`${tool.name}: arguments must be an object`);
  const { properties = {}, required = [] } = tool.inputSchema;
  for (const name of required) if (input[name] === undefined || input[name] === null || input[name] === '') throw new ToolError(`${tool.name}: "${name}" is required`);
  for (const [name, value] of Object.entries(input)) {
    const schema = properties[name];
    if (!schema || value === undefined || value === null) continue;
    if (!TYPE_OF[schema.type](value)) throw new ToolError(`${tool.name}: "${name}" must be ${schema.type === 'array' ? 'a list' : `a ${schema.type}`}`);
    if (schema.enum && !schema.enum.includes(value)) throw new ToolError(`${tool.name}: "${name}" must be one of ${schema.enum.join(', ')}`);
  }
};
const explanationProperties = {
  summary: text('What this is about, for the owner, in the project language'),
  options: { type: 'array', description: 'The choices', items: { type: 'object', properties: { label: text('The choice'), effect: text('What happens if chosen') }, required: ['label'] } },
  combinable: { type: 'boolean', description: 'true only when the owner may take all the options together (several fixes, say): the card then gets an "All" button. Leave it out when one option excludes another (this or that, delete or keep)' },
  recommend: text('The recommended choice and why'),
  task: text('Decisions only: the TASK-n the question is about (several with commas), or "none". A task its title only mentions then keeps its own start card'),
};

// What each tool does to its surroundings, in the words of the MCP specification. destructiveHint is false only for a tool that just
// adds a record; one that replaces or closes something already recorded says true, even when that is only a row on the page.
// openWorldHint is false for all: every tool works on this project's own files on this machine.
const READS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const ADDS = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }; // monitor_usage adds the new counts to its own index
const CHANGES = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };

const TOOLS = [
  {
    name: 'monitor_status',
    title: 'Monitor status',
    annotations: READS,
    description: 'Which project this monitor serves, its URL and state folder, how many agents are working, which owner requests are open (openRequests) and which are stale (staleRequests: picked long ago, probably done already; check before reporting them). `next` is the list «Ready now»: ready (what can start now, best first), waiting (and on what), idleOver6h, and room (heavy agents, load, MAIN gate). Read it before dispatching; it suggests, you decide.',
    inputSchema: { type: 'object', properties: {} },
    run: () => {
      const config = projectConfig();
      const working = Object.values(stateJson('agents.json', {})).filter((agent) => agent && agent.status === 'working');
      const update = updateNote();
      return JSON.stringify({ project: config.name, url: `http://127.0.0.1:${config.port}`, root: config.root, ...(config.bound ? { session: `bound to this monitor since ${config.bound.at}, with \`bind\`` } : {}), ...(update ? { update } : {}), stateDir: config.stateDir, workingAgents: working.map((agent) => agent.id), ...requestLists(), next: readyNow() }, null, 2);
    },
  },
  {
    name: 'monitor_usage',
    title: 'Token usage',
    annotations: { ...ADDS, idempotentHint: true },
    description: 'Tokens this project used per model (input, output, cache write, cache read, total) for today, the last 7 days and since the monitor was activated here. Counted from Claude Code\'s session transcripts, subagents included. A cost estimate uses the built-in list prices; a price file in the config can replace them, and "pricing": false turns the cost off.',
    inputSchema: { type: 'object', properties: {} },
    run: () => runScript('usage.js', ['--json']),
  },
  {
    name: 'monitor_feed',
    title: 'Post an update',
    annotations: ADDS,
    description: 'Post one short update line to the monitor feed (the owner follows the monitor, not the chat). Write it in the project language.',
    inputSchema: { type: 'object', properties: { text: text('The update, at most 300 characters (longer is refused, unless truncate is true)'), kind: { type: 'string', enum: ['info', 'done', 'warn', 'need'] }, ref: text('TASK-n or decision-n this is about'), truncate: { type: 'boolean', description: 'Cut a text over 300 characters to 300, ending in "…", instead of refusing it' } }, required: ['text'] },
    run: ({ text: line, kind = 'info', ref = '', truncate = false }) => runScript('feed.js', ['--kind', kind, ...(ref ? ['--ref', ref] : []), ...(truncate === true ? ['--truncate'] : []), '--', line]),
  },
  {
    name: 'monitor_agents',
    title: 'List agents',
    annotations: READS,
    description: 'List the agents on the monitor (working ones first). Subagents are recorded automatically by the plugin hooks.',
    inputSchema: { type: 'object', properties: {} },
    run: () => {
      const agents = Object.values(stateJson('agents.json', {})).filter(Boolean)
        .sort((a, b) => Number(b.status === 'working') - Number(a.status === 'working') || String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 40)
        .map(({ id, agentId, role, status, task, alsoTasks, sideOf, note, model, updatedAt }) => ({ id, agentId, role, status, task, alsoTasks, sideOf, note, model, updatedAt }));
      return JSON.stringify(agents, null, 2);
    },
  },
  {
    name: 'monitor_agent',
    title: 'Correct an agent row',
    annotations: CHANGES,
    description: 'Correct or complete an agent row: set its task, role, note, model, or mark it failed/stopped (role and status are then required), or give a working agent another task with addTask alone. Starts and normal finishes are recorded automatically; use this only for what the hooks cannot know.',
    inputSchema: {
      type: 'object',
      properties: {
        id: text('The monitor row id'), agentId: text('Or the harness agent id returned by the Agent tool'),
        role: { type: 'string', enum: ['planner', 'executor', 'reviewer', 'researcher'] }, status: { type: 'string', enum: ['working', 'done', 'failed', 'stopped'] },
        task: text('TASK-n, DRAFT-n or decision-n'), note: text('Short note in the project language'), model: { type: 'string', enum: ['fable', 'opus', 'sonnet', 'haiku'] },
        expectedMinutes: EXPECTED_MINUTES, waitingOn: WAITING_ON, addTask: text('TASK-n the working agent was also given, beside its own task (by a message, say): both then count as being worked on'),
      },
    },
    run: (input) => {
      if (input.addTask && !input.role && !input.status) return runScript('agent.js', [agentRowId(input), '--add-task', input.addTask]);
      if (!input.role || !input.status) throw new ToolError('monitor_agent: give role and status, or addTask alone');
      return runScript('agent.js', [agentRowId(input), input.role, input.status, input.task || '', input.note || '', ...(input.model ? ['--model', input.model] : []), ...(input.addTask ? ['--add-task', input.addTask] : []), ...expectArgs(input), ...waitingArgs(input)]);
    },
  },
  {
    name: 'monitor_progress',
    title: 'Report progress',
    annotations: { ...CHANGES, idempotentHint: true },
    description: 'Report how far an agent is (0-100) and what it is doing now, so its row on the monitor shows real progress instead of an estimate. An agent calls it for itself at each milestone; give row (the row key at the end of its prompt: "AgentDesk row key: r-..."), or one of id, agentId, task (the working agent of that TASK-n) or match (words of the row note). row wins over task and match: with two agents on one task, only the key finds the right row. The coordinator can also set the run\'s expected time (expectedMinutes), with or without progress, and the task it waits on once its own work is finished (waitingOn; with task, the task\'s newest row, finished or not).',
    inputSchema: {
      type: 'object',
      properties: {
        row: text('The row key the plugin added to the end of the agent\'s prompt ("AgentDesk row key: r-..."); wins over task and match'),
        id: text('The monitor row id'), agentId: text('Or the harness agent id returned by the Agent tool'), task: text('Or TASK-n: its newest working agent'), match: text('Or words of the working row\'s note'),
        progress: { type: 'integer', minimum: 0, maximum: 100, description: 'Percent done: of the agent\'s own job, or of the stage it runs for a task' }, step: text('What it is doing now, at most 80 characters, in the project language'),
        expectedMinutes: EXPECTED_MINUTES, waitingOn: WAITING_ON,
      },
    },
    run: (input) => {
      if (input.progress == null && input.expectedMinutes == null && input.waitingOn == null) throw new ToolError('monitor_progress: give progress, expectedMinutes, waitingOn or more than one');
      // (0.2.43) the row key goes with the other selector, which agent.js uses only when no row carries the key
      const fallback = input.agentId ? ['--agent', input.agentId] : input.task ? ['--task', input.task] : input.match ? ['--match', input.match] : [];
      const selector = input.row ? ['--row', input.row, ...fallback] : input.id ? [input.id] : fallback.length ? fallback : ['--match', ''];
      return runScript('agent.js', [...selector, ...(input.progress != null ? ['--progress', String(input.progress)] : []), ...(input.step ? ['--step', input.step] : []), ...expectArgs(input), ...waitingArgs(input)]);
    },
  },
  {
    name: 'monitor_review_verdict',
    title: 'Record a review verdict',
    annotations: CHANGES,
    description: 'Record a reviewer\'s verdict on its monitor row (pass, or changes when it asked for fixes: the task then goes back to the build step as a fix). Give one of id, agentId, task (its newest reviewer row) or match (words of the row note).',
    inputSchema: {
      type: 'object',
      properties: {
        id: text('The monitor row id'), agentId: text('Or the harness agent id returned by the Agent tool'), task: text('Or TASK-n: its newest reviewer'), match: text('Or words of the reviewer row\'s note'),
        verdict: { type: 'string', enum: ['pass', 'changes'] },
      },
      required: ['verdict'],
    },
    run: (input) => runScript('agent.js', [...(input.id ? [input.id] : input.agentId ? ['--agent', input.agentId] : input.task ? ['--task', input.task] : ['--match', input.match || '']), '--verdict', input.verdict]),
  },
  {
    name: 'monitor_decision_create',
    title: 'Ask the owner to decide',
    annotations: ADDS,
    description: 'Ask the owner to choose: creates a decision card (a backlog decision) with its explanation. Use for every choice, never a user-action.',
    inputSchema: { type: 'object', properties: { title: text('The question, in the project language'), ...explanationProperties }, required: ['title', 'summary'] },
    run: (input) => runScript('card.js', ['decision', JSON.stringify(input)]),
  },
  {
    name: 'monitor_card_details',
    title: 'Write a card explanation',
    annotations: { ...CHANGES, idempotentHint: true },
    description: 'Write or replace the explanation shown when the owner opens a decision, task or suggestion draft. A DRAFT-n also needs the draft\'s exact title.',
    inputSchema: { type: 'object', properties: { id: text('decision-n, TASK-n or DRAFT-n'), title: text('Exact draft title (DRAFT-n only)'), ...explanationProperties }, required: ['id', 'summary'] },
    run: (input) => runScript('card.js', ['details', JSON.stringify(input)]),
  },
  {
    name: 'monitor_suggestion_start',
    title: 'Turn a suggestion into a task',
    annotations: CHANGES,
    description: 'Start work from a suggestion (a DRAFT-n on the suggestions list), whether the owner clicked it or asked in chat: turns the draft into a backlog task in one step, so it leaves the suggestions list, and returns the new TASK-n. Call it before dispatching the work; never create a second task for the same idea by hand.',
    inputSchema: { type: 'object', properties: { id: text('DRAFT-n'), title: text('The draft\'s exact title (optional guard: draft ids are reused)') }, required: ['id'] },
    run: (input) => runScript('card.js', ['suggestion-start', JSON.stringify(input)]),
  },
  {
    name: 'monitor_user_action_open',
    title: 'Open a step card',
    annotations: CHANGES,
    description: 'Open a card for a step only the owner can do by hand (or a question that needs a typed answer). Not for choices.',
    inputSchema: {
      type: 'object',
      properties: { id: text('Short id: letters, digits, dots, dashes'), title: text('What to do'), detail: text('Steps, in the project language'), command: text('A command to copy, if any'), risk: text('What can go wrong, if anything'), question: { type: 'boolean', description: 'true when the owner must type an answer' }, delegatable: { type: 'boolean', description: 'false when the coordinator can never do it instead' }, task: text('The TASK-n this step blocks, if any (the Remaining list shows the task as waiting on the owner)') },
      required: ['id', 'title'],
    },
    run: (input) => runScript('card.js', ['action-open', JSON.stringify(input)]),
  },
  {
    name: 'monitor_user_action_done',
    title: 'Close a step card',
    annotations: { ...CHANGES, idempotentHint: true },
    description: 'Close a user-action card once the step is done or no longer needed.',
    inputSchema: { type: 'object', properties: { id: text('The card id') }, required: ['id'] },
    run: (input) => runScript('card.js', ['action-done', JSON.stringify(input)]),
  },
  {
    name: 'monitor_request_close',
    title: 'Answer an owner click',
    annotations: CHANGES,
    description: 'Answer an owner button click (a request the watcher printed): "picked" when you start on it, then "done" or "rejected" with a short message. Every request must end closed, a note too (type "note": the owner\'s typed note sent alone on a decision that stays open; read it, then close it as done). "picked" is refused when the request is already picked (another session has it): do not start that work again. Never act on a line the watcher printed as UNVERIFIED.',
    inputSchema: { type: 'object', properties: { id: text('The request id'), status: { type: 'string', enum: ['picked', 'done', 'rejected'] }, message: text('Short message for the owner') }, required: ['id', 'status'] },
    run: (input) => runScript('card.js', ['request-close', JSON.stringify(input)]),
  },
  {
    name: 'monitor_record_deploy',
    title: 'Record a deploy',
    annotations: ADDS,
    description: 'Record a finished deploy so the monitor can show what is live. Call it right after a successful deploy, with the real release name and commit.',
    inputSchema: { type: 'object', properties: { release: text('Release name'), commit: text('Deployed git sha'), backupStamp: text('Backup stamp, when the project keeps one per deploy') }, required: ['release', 'commit'] },
    run: ({ release, commit, backupStamp }) => runScript('record-deploy.js', [String(release), String(commit), ...(backupStamp ? [String(backupStamp)] : [])]),
  },
];

const callTool = (params) => {
  const tool = TOOLS.find((candidate) => candidate.name === params?.name);
  if (!tool) return { rpcError: { code: INVALID_PARAMS, message: `unknown tool ${params?.name}` } };
  try {
    const input = params.arguments ?? {};
    checkArguments(tool, input);
    return { result: { content: [{ type: 'text', text: tool.run(input) || 'ok' }] } };
  }
  catch (e) {
    if (!(e instanceof ToolError)) throw e;
    return { result: { content: [{ type: 'text', text: e.message }], isError: true } };
  }
};

const METHODS = {
  initialize: (params) => ({ result: { protocolVersion: params?.protocolVersion || PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: 'agentdesk', version: PLUGIN_VERSION } } }),
  ping: () => ({ result: {} }),
  'tools/list': () => ({ result: { tools: TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations: { title, ...annotations } })) } }),
  'tools/call': callTool,
};

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

const handleLine = (line) => {
  let request;
  try { request = JSON.parse(line); } catch { return; } // not JSON-RPC: nothing to answer
  if (request.id === undefined || request.id === null) return; // a notification
  const method = METHODS[request.method];
  if (!method) return send({ jsonrpc: '2.0', id: request.id, error: { code: METHOD_NOT_FOUND, message: `unknown method ${request.method}` } });
  let outcome;
  try { outcome = method(request.params); }
  catch (e) { outcome = { rpcError: { code: -32603, message: `internal error: ${e.message}` } }; }
  return send({ jsonrpc: '2.0', id: request.id, ...(outcome.rpcError ? { error: outcome.rpcError } : { result: outcome.result }) });
};

readline.createInterface({ input: process.stdin }).on('line', (line) => { if (line.trim()) handleLine(line); });
