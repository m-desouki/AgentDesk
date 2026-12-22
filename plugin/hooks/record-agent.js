#!/usr/bin/env node
// Claude Code hook: keeps the project's monitor in step with the session's subagents, so the coordinator no longer
// records every agent by hand. One script for every event; the event name comes in the JSON on stdin.
//
// Guard: the project is the one the session was opened in (CLAUDE_PROJECT_DIR, else the event's cwd; .claude/monitor.json in
// it or a parent). No config = not a monitored project = do nothing. Two projects can never mix: each one writes only to its
// own state directory, and a MONITOR_CONFIG left in the shell's environment is ignored here (lib/config.js, forHook).
//
// A hook must never break or slow the session: every failure is written to <state>/logs/hooks.log and the exit code is 0.
//
// What the harness tells us, and when:
//   PreToolUse(Agent)   the launch: description, subagent_type, model, prompt, tool_use_id   (no agent id yet)
//                       model is often left out: the agent then runs on the session's own model, read from the transcript
//   SubagentStart       agent_id + agent_type                                                 (no description)
//   PostToolUse(Agent)  tool_use_id + tool_response.agentId: the one reliable link between the two above
//   SubagentStop        agent_id + agent_type + last_assistant_message: the agent finished (foreground or background);
//                       agent_transcript_path: its own transcript, which names the model it really ran on
//   PostToolUse(SendMessage)  tool_response.resumedAgentId: a finished agent was woken up again with a new message
//   SubagentStart, again        the same agent_id as before: that resumed agent is running again (it stops with SubagentStop)
//   PostToolUse(TaskStop)       tool_input.task_id: a background agent the coordinator stopped. No SubagentStop follows a stop,
//                               so without this the row stayed "working" for hours.
// So a start is matched to the oldest waiting launch of the same type, and PostToolUse corrects the match when two
// agents of one type started together. While background work runs, the harness also sends SubagentStop "ticks" with an
// empty agent_type and a fresh agent_id; those are not agents and are ignored.
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { loadConfigIfPresent } = require('../monitor/lib/config');
const { isBrokenConfig, brokenConfigText, reportBrokenConfig } = require('../monitor/lib/config-broken');
const { updateJson } = require('../monitor/lib/safe-write');
const { redact } = require('../monitor/lib/redact');
const { findLaunchEntry, monitorUrl } = require('../monitor/lib/launch-config');
const { pendingBackgroundTasks, HANDBACK_TOOL } = require('../monitor/lib/agent-background');
const WORDS = require('../monitor/lib/i18n-safe').match; // role words, in either language

const AGENT_TOOLS = ['Agent', 'Task'];
const MESSAGE_TOOL = 'SendMessage';
const STOP_TOOL = 'TaskStop';
const KNOWN_MODELS = ['fable', 'opus', 'sonnet', 'haiku'];
const LAUNCH_KEEP_MS = 24 * 60 * 60 * 1000;
const MAX_NOTE = 160;
const MAX_LAST_MESSAGE = 300;
const TASK_REF = /\b(TASK-\d+|DRAFT-\d+|decision-\d+)\b/i;
const SERVER_PROBE_MS = 400;

const readStdin = () => { try { return fs.readFileSync(0, 'utf8'); } catch { return ''; } };
const firstLine = (text) => String(text || '').split('\n').find((line) => line.trim()) || '';
const clip = (text, max) => { const chars = [...String(text || '').trim()]; return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join(''); };

const normalRef = (ref) => (/^decision/i.test(ref) ? ref.toLowerCase() : ref.toUpperCase());
const refIn = (text) => { const found = TASK_REF.exec(String(text || '')); return found ? normalRef(found[1]) : ''; };
// A brief names its task on a line that starts with "Task:" ("Task: TASK-12", any case, optionally bulleted or bold). An id
// mentioned anywhere else in the prompt, as context ("TASK-1 is Done, so…"), binds nothing.
const EXPLICIT_TASK_LINE = /^[\s>*_-]*task[\s*_]*:[\s*_`]*(TASK-\d+|DRAFT-\d+|decision-\d+)\b/im;
const explicitTaskOf = (prompt) => { const found = EXPLICIT_TASK_LINE.exec(String(prompt || '')); return found ? normalRef(found[1]) : ''; };
// The task an agent works on: the id in its description, else an explicit "Task: TASK-n" line at the top of its prompt.
// (Before 0.2.1 the first id anywhere in the prompt counted, and an agent briefed with "TASK-1 is Done" took over TASK-1's row.)
const taskRefOf = (description, prompt) => refIn(description) || explicitTaskOf(prompt);

// The role of a run. (0.2.42) A role word anywhere in the description used to decide it: "TASK-12 fix the review findings" became a
// reviewer and "build the plan page" a planner. Now, in this order: the coordinator's tag ([review], [plan], [exec], [research];
// saveLaunch takes it out of the note), else a role word that opens the description once its task id is set aside ("TASK-12
// review the diff", "Review TASK-12"; an Arabic article or "re-" before it is allowed), else the agent type ("code-reviewer",
// "Plan", "Explore"), else executor.
const ROLE_ORDER = ['reviewer', 'planner', 'researcher'];
const LEADING_TASK = /^\s*(?:(?:TASK|DRAFT)-\d+|decision-\d+)\b[\s:.,;\u2014\u2013-]*/i;
const LEAD_PREFIX = /^(?:\u0627\u0644|re-?)?/i; // the Arabic article, written escaped: no Arabic outside the dictionary
const opensWith = (pattern, text) => {
  const found = pattern.exec(text);
  return Boolean(found) && (found.index === 0 || found.index === LEAD_PREFIX.exec(text)[0].length);
};
// A role word as a noun near the start also counts ("TASK-5 code review", "Security review of TASK-3", "second review pass"),
// unless a word that does work comes before it: "fix the review findings" stays an executor (0.2.42).
const DOING_WORDS = /^(?:fix|fixes|fixing|address|apply|handle|implement|build|write|update|resolve|act|do|make|add|merge)$/i;
const nearStart = (pattern, lead) => {
  const words = lead.split(/\s+/);
  for (let i = 0; i < Math.min(words.length, 3); i += 1) {
    if (DOING_WORDS.test(words[i].replace(/[^\w-]/g, ''))) return false;
    if (opensWith(pattern, words.slice(i).join(' '))) return true; // the rest from this word, so the role words' own exceptions hold
  }
  return false;
};
const roleOf = (agentType, description) => {
  const lead = String(description || '').replace(LEADING_TASK, '').trim();
  return ROLE_ORDER.find((role) => opensWith(WORDS[role], lead))
    || ROLE_ORDER.find((role) => nearStart(WORDS[role], lead))
    || ROLE_ORDER.find((role) => WORDS[role].test(String(agentType || '')))
    || 'executor';
};

// "[review]" (or [reviewer], [plan], [exec], [research], any case) in the description: the role the coordinator gives the run.
const ROLE_TAG = /\s*\[(review(?:er)?|plan(?:ner)?|exec(?:utor)?|research(?:er)?)\]/i;
const TAGGED_ROLES = { review: 'reviewer', plan: 'planner', exec: 'executor', research: 'researcher' };
const KNOWN_ROLES = ['executor', ...ROLE_ORDER];
const roleTagOf = (description) => {
  const text = String(description || '');
  const found = text.match(ROLE_TAG);
  if (!found) return { description: text, role: '' };
  const word = found[1].toLowerCase().replace(/(?:er|ner|utor)$/, '');
  return { description: text.replace(ROLE_TAG, ' ').replace(/\s+/g, ' ').trim(), role: TAGGED_ROLES[word] };
};

const modelOf = (model) => KNOWN_MODELS.find((known) => String(model || '').toLowerCase().includes(known)) || '';

// The model of the newest assistant turn in a transcript (.jsonl), '' when it cannot be told. Only the end of the file is
// read (a session transcript grows to tens of MB), line by line from the last: a line cut by the read simply fails to parse.
const TRANSCRIPT_TAIL_BYTES = 512 * 1024;
const lastModelIn = (transcriptPath, { ownTurnsOnly = false } = {}) => {
  if (!transcriptPath) return '';
  let tail = '';
  try {
    const fd = fs.openSync(transcriptPath, 'r');
    try {
      const { size } = fs.fstatSync(fd);
      const length = Math.min(size, TRANSCRIPT_TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      fs.readSync(fd, buffer, 0, length, size - length);
      tail = buffer.toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch { return ''; }
  const lines = tail.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"assistant"')) continue;
    let entry = null;
    try { entry = JSON.parse(lines[i]); } catch { continue; }
    if (!entry || entry.type !== 'assistant' || !entry.message || (ownTurnsOnly && entry.isSidechain)) continue;
    const model = modelOf(entry.message.model); // "<synthetic>" and unknown ids: keep looking
    if (model) return model;
  }
  return '';
};

// Agent types that run on the launching session's model when the call names none. Other types may set their own model in
// their definition, which the hook cannot see: those stay without a model until their stop names the real one.
const INHERITING_TYPES = ['', 'general-purpose', 'fork', 'claude'];
const FORK_TYPE = 'fork'; // a fork always runs on its parent's model; a model given in the call is ignored
const launchModelOf = (event) => {
  const input = event.tool_input || {};
  const agentType = String(input.subagent_type || '');
  const asked = agentType === FORK_TYPE ? '' : modelOf(input.model);
  if (asked) return asked;
  // a launch made by a subagent inherits that subagent's model, which the session transcript does not tell
  if (event.agent_id || !INHERITING_TYPES.includes(agentType)) return '';
  return lastModelIn(event.transcript_path, { ownTurnsOnly: true });
};

// The worktrees a brief names: paths that sit in the project's worktrees folder ("worktrees/changelog", or the same as a
// full path, or a file inside it). The folder need not exist yet: a brief often tells the agent to create it. Only folder
// names are kept. The server uses them to fold such a worktree into its agent's row; without them a worktree whose name
// holds no task id showed as a second, model-less "working" row next to the agent that was editing it.
const PATH_IN_TEXT = /[\w.~@+\/-]*\/[\w.~@+\/-]+/g;
const MAX_WORKTREES = 8;
const worktreesNamedIn = (config, event, ...texts) => {
  const names = new Set();
  const bases = [...new Set([config.root, config.repo, event.cwd].filter(Boolean))];
  for (const text of texts) {
    for (const found of String(text || '').match(PATH_IN_TEXT) || []) {
      const token = found.replace(/[.\/]+$/, '');
      for (const base of bases) {
        const inside = path.relative(config.worktreesDir, path.resolve(base, token));
        if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) continue;
        names.add(inside.split(path.sep)[0]);
      }
    }
  }
  return [...names].slice(0, MAX_WORKTREES);
};

// Key in agents.json: readable, stable for the agent's whole life, unique through the harness id.
// The suffix is the start of the harness id: 6 characters, or as many more as it takes when another agent's row already has
// that key (two ids that begin alike once overwrote each other's row).
const ID_SUFFIX_LENGTH = 6;
const recordIdOf = (role, task, agentType, agentId, agents = {}) => {
  const subject = (task || agentType || 'agent').toLowerCase().replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'agent';
  const prefix = { executor: 'exec', reviewer: 'review', planner: 'plan', researcher: 'research' }[role];
  const harnessId = String(agentId).replace(/[^\w]/g, '');
  const stem = `${prefix}-${subject}`.slice(0, 40);
  const takenByAnother = (id) => Boolean(agents[id]) && agents[id].agentId !== agentId;
  for (let length = ID_SUFFIX_LENGTH; length <= harnessId.length; length++) {
    const id = `${stem}-${harnessId.slice(0, length)}`;
    if (!takenByAnother(id)) return id;
  }
  let id = `${stem}-${harnessId}`;
  for (let n = 2; takenByAnother(id); n++) id = `${stem}-${harnessId}-${n}`;
  return id;
};

const launchesFile = (config) => path.join(config.stateDir, 'hook-launches.json');
// scratch data (launches waiting for their agent): a broken file simply starts again
const updateLaunches = (config, mutate) => updateJson(launchesFile(config), mutate, {}, { onCorrupt: 'reset' });
const agentsFile = (config) => path.join(config.stateDir, 'agents.json');

// The expected time the coordinator gives a run in its description: "TASK-9 [~60m] merge the branches". Whole minutes, 1 to 360.
// A tag it can read is taken out of the note and kept as expectedMs; a malformed one ("[~0m]", "[~2h]") is ignored and stays in the note.
const EXPECTED_TAG = /\s*\[~(\d+)\s*m\]/i;
const MAX_EXPECTED_MIN = 360;
const isExpectedMs = (ms) => Number.isInteger(ms) && ms >= 60000 && ms <= MAX_EXPECTED_MIN * 60000 && ms % 60000 === 0;
const expectedTagOf = (description) => {
  const text = String(description || '');
  const found = text.match(EXPECTED_TAG);
  const minutes = found ? Number(found[1]) : 0;
  if (!(Number.isInteger(minutes) && minutes >= 1 && minutes <= MAX_EXPECTED_MIN)) return { description: text, expectedMs: 0 };
  return { description: text.replace(EXPECTED_TAG, ' ').replace(/\s+/g, ' ').trim(), expectedMs: minutes * 60000 };
};

// (0.2.43) The row key: a short, stable name for one launch, made from its tool_use_id at PreToolUse and kept on the agent's row
// (rowKey). The agent is told it in one line added to the end of its prompt, and gives it back with its progress
// (monitor_progress row, agent.js --row): it finds exactly that row, where a task id or words of the note can find another
// agent's row when two agents work on one task. The harness id is not known yet when the prompt is sent, so it cannot be used.
const ROW_KEY_LINE = /\n*AgentDesk row key: \S+[^\n]*$/;
const rowKeyOf = (toolUseId) => `r-${crypto.createHash('sha1').update(String(toolUseId)).digest('hex').slice(0, 8)}`;
const rowKeyLine = (key) => `AgentDesk row key: ${key} (report progress with monitor_progress row: "${key}", or agentdesk agent --row ${key} --progress N --step "...")`;
// The launch's input with that line at the end of the prompt (a line left by an earlier launch of the same brief is replaced).
// updatedInput replaces the whole input, so every other field is kept as it came.
const withRowKey = (input, key) => ({ ...input, prompt: `${String(input.prompt || '').replace(ROW_KEY_LINE, '')}\n\n${rowKeyLine(key)}` });

const describeLaunch = (launch, agentType) => {
  const description = launch?.description || agentType || 'agent';
  const task = launch ? launch.task || taskRefOf(launch.description, launch.prompt) : ''; // .prompt: launches saved by an older version
  const expectedMs = launch && isExpectedMs(launch.expectedMs) ? launch.expectedMs : 0;
  const role = launch && KNOWN_ROLES.includes(launch.role) ? launch.role : roleOf(agentType, description);
  const rowKey = launch && typeof launch.rowKey === 'string' ? launch.rowKey : '';
  return { description, task, role, model: launch ? launch.model : '', worktrees: launch && Array.isArray(launch.worktrees) ? launch.worktrees : [], expectedMs, rowKey };
};

const saveLaunch = (config, event) => {
  const input = event.tool_input || {};
  const now = Date.now();
  // the [~Nm] and role tags are read before the note is clipped and masked, so a long description cannot cut them in half
  const timed = input.description ? expectedTagOf(input.description) : { description: '', expectedMs: 0 };
  const roleTag = roleTagOf(timed.description);
  const tagged = { ...timed, description: roleTag.description };
  updateLaunches(config, (launches) => {
    for (const [id, launch] of Object.entries(launches)) if (!launch || now - Date.parse(launch.at) > LAUNCH_KEEP_MS) delete launches[id];
    launches[event.tool_use_id] = {
      session: event.session_id || '',
      agentType: String(input.subagent_type || ''),
      description: redact(clip(tagged.description || firstLine(input.prompt), MAX_NOTE)),
      ...(tagged.expectedMs ? { expectedMs: tagged.expectedMs } : {}),
      ...(roleTag.role ? { role: roleTag.role } : {}),
      // the prompt itself is not kept: only the task id and the worktree names found in it (a brief can hold things that do not belong in a state file)
      task: taskRefOf(input.description, input.prompt),
      worktrees: worktreesNamedIn(config, event, input.description, input.prompt),
      model: launchModelOf(event),
      rowKey: rowKeyOf(event.tool_use_id),
      at: new Date(now).toISOString(),
      claimedBy: '',
    };
  });
};

// The launch this agent came from: the one PostToolUse already confirmed for it, else the oldest launch of this session
// that no agent has claimed yet (same type first).
// confirmedOnly: take nothing on a guess (used for a stop whose start was never seen).
const claimLaunch = (config, event, { confirmedOnly = false } = {}) => {
  let claimed = null;
  updateLaunches(config, (launches) => {
    const confirmedKey = Object.keys(launches).find((key) => launches[key].confirmed && launches[key].claimedBy === event.agent_id);
    if (confirmedKey) { claimed = launches[confirmedKey]; delete launches[confirmedKey]; return; }
    if (confirmedOnly) return;
    const waiting = Object.values(launches).filter((launch) => !launch.claimedBy && launch.session === (event.session_id || '')).sort((x, y) => x.at.localeCompare(y.at));
    claimed = waiting.find((launch) => launch.agentType === event.agent_type) || waiting.find((launch) => !launch.agentType) || null;
    if (claimed) claimed.claimedBy = event.agent_id;
  });
  return claimed;
};

const readAgents = (config) => { try { return JSON.parse(fs.readFileSync(agentsFile(config), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } };

const findRecordId = (agents, agentId) => Object.keys(agents).find((id) => agents[id] && agents[id].agentId === agentId) || '';

// A finished agent that runs again (the coordinator continued it with SendMessage): the same row goes back to working,
// with its name, task, role, model and note. As with `agentdesk agent`, the new run's clock starts now.
// A row that is already working is left as it is, so the two signals of one resume (PostToolUse(SendMessage) and the
// second SubagentStart) count once. Returns whether the agent has a row at all.
const resume = (config, agentId) => {
  let known = false;
  const now = new Date().toISOString();
  updateJson(agentsFile(config), (agents) => {
    const id = findRecordId(agents, agentId);
    if (!id) return;
    known = true;
    if (agents[id].status === 'working') { delete agents[id].waitingBackground; return; } // woken by its job's notification: it works again
    const { endedAt: _endedAt, lastMessage: _lastMessage, lastActivity: _lastActivity, inTool: _inTool, expectedMs: _expectedMs, waitingOn: _waitingOn, waitingAt: _waitingAt, ...kept } = agents[id];
    agents[id] = { ...kept, status: 'working', startedAt: now, updatedAt: now, resumedAt: now, resumes: (Number(kept.resumes) || 0) + 1 };
  });
  return known;
};

// A subagent's own transcript: <session transcript dir>/<session id>/subagents/agent-<agent id>.jsonl (the stop event names it too).
const agentTranscriptOf = (event) => {
  if (event.agent_transcript_path) return String(event.agent_transcript_path);
  if (!event.transcript_path || !event.session_id || !/^[\w-]+$/.test(String(event.agent_id || ''))) return '';
  return path.join(path.dirname(String(event.transcript_path)), String(event.session_id), 'subagents', `agent-${event.agent_id}.jsonl`);
};

const recordStart = (config, event, claimOptions) => {
  const launch = claimLaunch(config, event, claimOptions);
  const { description, task, role, model, worktrees, expectedMs, rowKey } = describeLaunch(launch, event.agent_type);
  const now = new Date().toISOString();
  updateJson(agentsFile(config), (agents) => {
    if (findRecordId(agents, event.agent_id)) return;
    const id = recordIdOf(role, task, event.agent_type, event.agent_id, agents);
    const transcript = agentTranscriptOf(event);
    agents[id] = { id, role, status: 'working', task, note: description, ...(model ? { model } : {}), ...(worktrees.length ? { worktrees } : {}), ...(expectedMs ? { expectedMs } : {}), ...(rowKey ? { rowKey } : {}), startedAt: now, updatedAt: now, agentId: event.agent_id, agentType: event.agent_type, session: event.session_id || '', ...(transcript ? { transcript } : {}), recordedBy: 'hook' };
  });
  // PostToolUse may have confirmed another launch for this agent while this start was guessing
  applyConfirmedLaunch(config, event.agent_id);
};

const finish = (config, agentId, status, extra = {}) => {
  const now = new Date().toISOString();
  updateJson(agentsFile(config), (agents) => {
    const id = findRecordId(agents, agentId);
    if (!id) return;
    const current = agents[id];
    // The coordinator may already have closed it by hand (failed / stopped with its own note): that verdict stays.
    if (current.status !== 'working') return;
    const { waitingBackground: _waiting, ...kept } = current;
    agents[id] = { ...kept, status, ...extra, endedAt: now, updatedAt: now };
  });
};

// The agent's turn ended but its own background job still runs: the platform's interim stop is not a finish. The row
// stays working and says so; the job's notification wakes the agent, and its real final stop (nothing pending) finishes it.
const keepWaiting = (config, agentId, pending) => {
  let kept = false;
  const now = new Date().toISOString();
  updateJson(agentsFile(config), (agents) => {
    const id = findRecordId(agents, agentId);
    if (!id || agents[id].status !== 'working') return;
    kept = true;
    agents[id] = { ...agents[id], waitingBackground: pending, updatedAt: now };
  });
  return kept;
};

const recordStop = (config, event) => {
  // A stop for an agent whose start was never seen (the plugin was enabled mid-session) still gets its row, but a bare one:
  // it must not take the oldest waiting launch, which belongs to an agent that is about to start (that once marked another
  // task's agent as done). Only a launch PostToolUse already confirmed for this very agent is used.
  if (!findRecordId(readAgents(config), event.agent_id)) recordStart(config, event, { confirmedOnly: true });
  // The agent's own transcript names the model it really ran on: that settles a launch that named none, whatever its type.
  const pending = pendingBackgroundTasks(agentTranscriptOf(event));
  if (pending > 0 && keepWaiting(config, event.agent_id, pending)) return;
  const ranOn = lastModelIn(event.agent_transcript_path);
  finish(config, event.agent_id, 'done', { ...(ranOn ? { model: ranOn } : {}), ...(event.last_assistant_message ? { lastMessage: redact(clip(firstLine(event.last_assistant_message), MAX_LAST_MESSAGE)) } : {}) });
};

// PostToolUse knows for certain which agent a launch became (tool_response.agentId). The launch is marked confirmed for
// that agent first; then, under the agents lock, the agent's row (if its SubagentStart came first) gets that launch's
// description, task and model. With no row yet (a background launch answers before its SubagentStart) the confirmed launch
// waits, and the start takes it. The row is looked at only under the lock: a start that wrote its row between a read and the
// write used to keep a wrongly guessed description for good.
const confirmLaunch = (config, event) => {
  const agentId = event.tool_response && (event.tool_response.agentId || event.tool_response.agent_id);
  let known = false;
  updateLaunches(config, (launches) => {
    const launch = launches[event.tool_use_id];
    if (!launch) return;
    known = true;
    if (!agentId) { delete launches[event.tool_use_id]; return; }
    launch.claimedBy = agentId; launch.confirmed = true;
    // a wrong guess: another launch that this agent had claimed is free again for the agent it really belongs to
    for (const other of Object.values(launches)) if (other !== launch && !other.confirmed && other.claimedBy === agentId) other.claimedBy = '';
  });
  if (!known || !agentId) return;
  const hasRow = applyConfirmedLaunch(config, agentId);
  // A foreground agent is finished when its tool call returns; a background one ("async_launched") finishes at SubagentStop.
  if (hasRow && event.tool_response.status === 'completed') {
    // "completed" is also what the platform reports when the agent's turn ended with its own background job still running
    let row = null;
    try { row = Object.values(readAgents(config)).find((a) => a && a.agentId === agentId) || null; } catch { /* no file: finish as before */ }
    const pending = row && row.transcript ? pendingBackgroundTasks(row.transcript) : 0;
    if (!(pending > 0 && keepWaiting(config, agentId, pending))) finish(config, agentId, 'done');
  }
};

const LAUNCH_FIELDS = ['role', 'task', 'note', 'model', 'worktrees', 'expectedMs', 'rowKey'];
const sameLaunchFields = (row, corrected) => LAUNCH_FIELDS.every((field) => JSON.stringify(row[field] ?? null) === JSON.stringify(corrected[field] ?? null));

// The launch PostToolUse confirmed for this agent, applied to its row when the row exists (then the launch is used up).
// Returns whether the agent has a row. Called by PostToolUse and again right after a start wrote its row, so whichever of the
// two comes last settles it.
const applyConfirmedLaunch = (config, agentId) => {
  let launch = null;
  updateLaunches(config, (launches) => { launch = Object.values(launches).find((entry) => entry.confirmed && entry.claimedBy === agentId) || null; });
  let hasRow = false;
  updateJson(agentsFile(config), (agents) => {
    const id = findRecordId(agents, agentId);
    if (!id) return;
    hasRow = true;
    if (!launch) return;
    const { description, task, role, model, worktrees, expectedMs, rowKey } = describeLaunch(launch, launch.agentType);
    if (agents[id].recordedBy !== 'hook') return;
    // the wrongly guessed launch's model, worktrees and expected time go with it
    const { model: _model, worktrees: _worktrees, expectedMs: _expectedMs, rowKey: _rowKey, ...own } = agents[id];
    const corrected = { ...own, role, task, note: description, ...(model ? { model } : {}), ...(worktrees.length ? { worktrees } : {}), ...(expectedMs ? { expectedMs } : {}), ...(rowKey ? { rowKey } : {}) };
    // (0.2.42) not the note alone: two launches with the same description ("TASK-5 review") can differ in model, task or worktrees
    if (sameLaunchFields(agents[id], corrected)) return;
    const correctedId = recordIdOf(role, task, corrected.agentType, agentId, agents);
    delete agents[id];
    agents[correctedId] = { ...corrected, id: correctedId };
  });
  if (hasRow && launch) updateLaunches(config, (launches) => { for (const [key, entry] of Object.entries(launches)) if (entry.confirmed && entry.claimedBy === agentId) delete launches[key]; });
  return hasRow;
};

// SendMessage answers in one of two ways: "queued for delivery" (the agent is still running: nothing to record), or
// "Resuming agent" with resumedAgentId (it had finished and was started again). The answer is read as an object, as JSON
// text, or as text blocks holding that JSON.
const resumedAgentOf = (response) => {
  if (!response) return '';
  if (typeof response === 'string') { try { return resumedAgentOf(JSON.parse(response)); } catch { return ''; } }
  if (Array.isArray(response)) return response.map((block) => resumedAgentOf(block && block.text)).find(Boolean) || '';
  if (typeof response !== 'object') return '';
  return String(response.resumedAgentId || response.revivedAgentId || '');
};

const recordResume = (config, event) => {
  const agentId = resumedAgentOf(event.tool_response);
  if (agentId) resume(config, agentId);
};

// A subagent's own call of SubagentHandback delivers its final report: the agent is finished, even with background work of its
// own still open (such rows stayed "working" and the stall watcher kept flagging them). Only a subagent's event counts.
// How the main session is told apart: Claude Code adds agent_id (and agent_type) to the events a subagent causes and leaves them out
// of the main session's own. So a handback event without agent_id is the coordinator's and is ignored. A finished agent that is
// resumed (SendMessage with resumedAgentId, a SubagentStart of a known agent, or the job notification waking it) is reopened by
// resume(); a handback therefore never closes a later run for good.
const recordHandback = (config, event) => {
  if (!event.agent_id) return;
  const message = event.tool_input && event.tool_input.message;
  finish(config, event.agent_id, 'done', message ? { lastMessage: redact(clip(firstLine(message), MAX_LAST_MESSAGE)) } : {});
};

const recordTaskStop = (config, event) => {
  const taskId = String((event.tool_input && event.tool_input.task_id) || '');
  if (taskId) finish(config, taskId, 'stopped'); // a shell task's id matches no agent row: nothing happens
};

// A launch whose Agent call failed. (0.2.42) Only an agent PostToolUse confirmed for it is failed: a claim made by a start's guess
// belongs, most likely, to another launch of the same type (two parallel launches, one failing), and that agent is still
// running. Dropping the launch clears the guess; the agent's own PostToolUse then corrects its row.
const dropFailedLaunch = (config, event) => {
  let launch = null;
  updateLaunches(config, (launches) => { launch = launches[event.tool_use_id] || null; delete launches[event.tool_use_id]; });
  if (launch && launch.claimedBy && launch.confirmed) finish(config, launch.claimedBy, 'failed');
};

// Does anything listen on the project's port? Resolves true / false within SERVER_PROBE_MS (a hook must stay fast).
const serverListening = (port) => new Promise((resolve) => {
  const socket = net.connect({ host: '127.0.0.1', port });
  const answer = (up) => { socket.destroy(); resolve(up); };
  socket.setTimeout(SERVER_PROBE_MS, () => answer(false));
  socket.once('connect', () => answer(true));
  socket.once('error', () => answer(false));
});

// The project name goes into the session's context: keep it one plain phrase, whatever the config file says.
const plainName = (name) => String(name).replace(/[\u0000-\u001f\u007f"'`\\<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

// The owner follows the page: in the desktop app it can sit beside the chat. A hook cannot open the pane, so the session is asked to.
const browserPaneNote = (config) => {
  const entry = findLaunchEntry(config);
  const how = entry ? `preview_start with name "${entry}" (an entry in .claude/launch.json that attaches to the running server), or with url ${monitorUrl(config.port)}` : `preview_start with url ${monitorUrl(config.port)}`;
  return `Once the server is running: if this session runs in the Claude desktop app (the built-in Browser pane tool preview_start is available), open the monitor in that pane now so the owner sees it beside the chat: ${how}. Do it once per session, and do not start a server through the pane. In a terminal session there is no pane: just tell the owner the URL.`;
};

// Told to the coordinator at session start (and again after a compaction, when the watcher is gone).
const sessionContext = (config, serverUp) => [
  `This project has a coordinator monitor: "${plainName(config.name)}" on http://127.0.0.1:${config.port} (state: ${config.stateDir}).`,
  ...(serverUp ? [] : [`Its server is NOT running right now (nothing listens on port ${config.port}): start it with /agentdesk:start before relying on the page.`]),
  'Subagents are recorded on it automatically by the AgentDesk plugin; do not record them by hand.',
  'You are the coordinator: give code, tests, docs, investigations and mockups to subagents (description starting with TASK-n, with a model) instead of doing them yourself, because direct work is not recorded and the monitor looks idle; the project\'s CLAUDE.md wins.',
  'If it is not running, start it with /agentdesk:start. Arm the button watcher now: run `agentdesk watch --once` with Bash run_in_background: true (not the Monitor tool, which stops it after 30 minutes). It exits after each batch of clicks, which notifies you: pick the requests, then run it in the background again. It does not survive a new session or a compaction. The plugin checks this for you: when no watcher is alive, or a click is still pending, or you ask the owner a question with no card, it says so at your next prompt or at the end of your turn.',
  ...(config.openInBrowser ? [browserPaneNote(config)] : []),
  'Use the AgentDesk MCP tools (or the `agentdesk` command) for feed lines, cards, closing requests and deploy records. A question to the owner goes on a card only: in chat name the card in one line, do not repeat the question. An optional offer ("if you like, I can …") is a card too, and work left for later is a backlog task in the same turn: what stays only in the chat is forgotten. Coordinator procedure: the agentdesk:coordinator skill.',
].join(' ');

const isAgentTool = (event) => AGENT_TOOLS.includes(event.tool_name);

const HANDLERS = {
  SessionStart: async (config, event) => {
    if (event.agent_id) return; // only the main session coordinates
    const serverUp = await serverListening(config.port);
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: sessionContext(config, serverUp) } }));
  },
  // (0.2.43) The launch is saved first: the prompt changes only when its row key is on record. No permissionDecision is given,
  // so the call goes through the session's own permission rules as before; only the input changes.
  PreToolUse: (config, event) => {
    if (!isAgentTool(event) || !event.tool_use_id) return;
    saveLaunch(config, event);
    const input = event.tool_input;
    if (!input || typeof input !== 'object' || typeof input.prompt !== 'string') return;
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: withRowKey(input, rowKeyOf(event.tool_use_id)) } }));
  },
  PostToolUse: (config, event) => {
    if (isAgentTool(event) && event.tool_use_id) confirmLaunch(config, event);
    else if (event.tool_name === MESSAGE_TOOL) recordResume(config, event);
    else if (event.tool_name === STOP_TOOL) recordTaskStop(config, event);
    else if (event.tool_name === HANDBACK_TOOL) recordHandback(config, event);
  },
  PostToolUseFailure: (config, event) => { if (isAgentTool(event) && event.tool_use_id) dropFailedLaunch(config, event); },
  // A start for an agent that already has a row is that agent resumed: it must not take a waiting launch (that belongs to
  // an agent about to start) and must not get a second row.
  SubagentStart: (config, event) => { if (event.agent_id && event.agent_type && !resume(config, event.agent_id)) recordStart(config, event); },
  SubagentStop: (config, event) => { if (event.agent_id && event.agent_type) recordStop(config, event); },
};

const logFailure = (config, eventName, error) => {
  if (!config) return;
  try {
    const logsDir = path.join(config.stateDir, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    fs.appendFileSync(path.join(logsDir, 'hooks.log'), `${new Date().toISOString()} ${eventName}: ${error && error.message}\n`);
  } catch { /* nowhere left to report; the session must go on */ }
};

const main = async () => {
  let config = null;
  let eventName = '';
  try {
    const event = JSON.parse(readStdin() || '{}');
    eventName = String(event.hook_event_name || '');
    const handler = HANDLERS[eventName];
    if (!handler) return;
    try { config = loadConfigIfPresent({ cwd: event.cwd || process.cwd(), env: process.env, forHook: true }); }
    catch (error) {
      if (!isBrokenConfig(error)) throw error;
      // (0.2.42) the file names the state folder, so hooks.log cannot be found: say it on stderr, and tell the session as it starts
      reportBrokenConfig('record-agent', eventName, error);
      if (eventName === 'SessionStart' && !event.agent_id) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: brokenConfigText(error) } }));
      return;
    }
    if (!config) return; // not a monitored project
    await handler(config, event);
  } catch (error) { logFailure(config, eventName, error); }
};

main().finally(() => { process.exitCode = 0; });
