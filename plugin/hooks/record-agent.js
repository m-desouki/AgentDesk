#!/usr/bin/env node
// Claude Code hook: keeps the project's monitor in step with the session's subagents, so the coordinator no longer
// records every agent by hand. One script for every event; the event name comes in the JSON on stdin.
//
// Guard: the project is the one the session was opened in (CLAUDE_PROJECT_DIR, else the event's cwd; .claude/monitor.json in
// it or a parent). No config = not a monitored project = do nothing. Two projects can never mix: each one writes only to its
// own state directory, and an AGENTDESK_CONFIG left in the shell's environment is ignored here (lib/config.js, forHook).
// A session the user bound to another project's monitor (lib/session-binding.js) records there; other sessions are not touched by that.
//
// A hook must never break or slow the session: every failure is written to <state>/logs/hooks.log and the exit code is 0.
//
// What the harness tells us, and when:
//   PreToolUse(Agent)   the launch: description, subagent_type, model, prompt, tool_use_id   (no agent id yet)
//                       tool_input.model is often left out, and the event's own `model` is the caller's, not the agent's
//                       agent_id: the agent that made the call, when a subagent starts another one (absent for the main session)
//   SubagentStart       agent_id + agent_type                                (no description, no tool_use_id, no parent)
//   PostToolUse(Agent)  tool_use_id + tool_response.agentId: the one reliable link between the two above; resolvedModel: what it runs on
//   PreToolUse, PostToolUse of any tool inside an agent: agent_id, and model, the agent's own (Claude Code 2.1.345). They come through
//                       hooks/on-agent-tool.sh, which writes the agent's trail (lib/agent-beat.js) and starts this script ("seen") only when
//                       the recorder asked for it
//   SubagentStop        agent_id + agent_type: the agent finished (foreground or background); model; background_tasks: what the session
//                       still runs, the agent's own jobs included
//   Interrupt           the main session's turn was interrupted (Claude Code 2.1.335). Nothing follows for the foreground agents it ended
//   PostToolUse(SendMessage)  tool_response.resumedAgentId: a finished agent was woken up again with a new message; tool_input.summary and
//                       .message: the words of it, the only sign of the task it is for (SubagentStart has none)
//   StopFailure         an API error ended the turn. agent_id names the agent, in the background or not; without one it is the main
//                       session's. No SubagentStop follows it (checked with Claude Code 2.1.354 and a scripted model)
//   SubagentStart, again        the same agent_id as before: that resumed agent is running again (it stops with SubagentStop)
//   PostToolUse(TaskStop)       tool_input.task_id: a background agent the coordinator stopped. No SubagentStop follows a stop,
//                               so without this the row stayed "working" for hours.
// So a start is matched to the oldest waiting launch of the same type, and PostToolUse corrects the match when two
// agents of one type started together. While background work runs, the harness also sends SubagentStop "ticks" with an
// empty agent_type and a fresh agent_id; those are not agents and are ignored.
const fs = require('fs');
const path = require('path');
const { loadConfigIfPresent, otherMonitors } = require('../monitor/lib/config');
const { noteFolder } = require('../monitor/lib/session-binding');
const { isBrokenConfig, brokenConfigText, reportBrokenConfig } = require('../monitor/lib/config-broken');
const { appendStateText, isRefused, onRefused, readStateJson, readStateJsonOr, sayRefused } = require('../monitor/lib/state-file');
const { updateJson } = require('../monitor/lib/safe-write');
const { waitForLocksUntil, BUSY_WAIT_MS } = require('../monitor/lib/file-lock');
const { redact } = require('../monitor/lib/redact');
const { isCoordinatorSession, HANDBACK_REMINDER } = require('../monitor/lib/coordinator-role');
const { clearOn } = require('../monitor/lib/permission-wait');
const { noteHandedOut } = require('../monitor/lib/role-line');
const { placesLine } = require('../monitor/lib/places-line');
const { resultMarkOf } = require('../monitor/lib/result-delivery');
const { HANDBACK_TOOL, AGENT_TOOLS, addBeat, ask, closeBeat, has, openBeat, readBeat, runningTasks, unask } = require('../monitor/lib/agent-beat');
const { closedByMonitor, noteSeen, reopened } = require('../monitor/lib/agent-activity');
const { adoptByCall } = require('../monitor/lib/adopt-agents');
const { dropAsked } = require('../monitor/lib/asked-question');
const { closedRow, markClosed } = require('../monitor/lib/ended-agents');
const { creditRunOn } = require('../monitor/lib/credit-claims');
const { limitRefusal, briefOf, isAhead } = require('../monitor/lib/agent-limit');
const { subTagOf, isReasonGiven, isExempt, askCredit, creditFirstRefusal, isHeldForCredit } = require('../monitor/lib/credit-first');
const { readCredit } = require('../monitor/lib/credit-spend');
const { hasLabel, LABEL } = require('../monitor/lib/scheduler/rules');
const { dependencyRefusal, overlapRefusal, readDependencyRecord, hasBuild, plainId } = require('../monitor/lib/start-overlap');
const { closeJobsOfAgent, stoppedFields } = require('../monitor/lib/background-jobs');
const { modelNameOf } = require('../monitor/lib/model-name');
const { launchModel } = require('../monitor/lib/task-model');
const { tasksOf, alsoTasksOf, alsoTasksIn, taskGivenIn, rowOfAgent, worksOn } = require('../monitor/lib/agent-tasks');
const { rowKeyOf, agentKeyOf } = require('../monitor/lib/row-key');
const { restoreArchived } = require('../monitor/lib/archived-row');
const { expectedTagOf, isExpectedMs } = require('../monitor/lib/expected-time');
const { noteFailure, noteTurnEnd } = require('../monitor/lib/plan-limit');
const { moveOnLaunch, retryPending } = require('../monitor/lib/task-status-events');
const { carriedOf } = require('../monitor/lib/run-legs');
const {
  firstLine,
  clip,
  refIn,
  taskRefOf,
  roleOf,
  KNOWN_ROLES,
  roleTagOf,
  FORK_TYPE,
  askedModelOf,
  worktreesNamedIn,
  recordIdOf,
  rowKeyIn,
  rowKeyLine,
  withRowKey,
} = require('../monitor/lib/launch-text');
const { leftBinding, sessionStartText } = require('../monitor/lib/session-start-text');

const MESSAGE_TOOL = 'SendMessage';
const STOP_TOOL = 'TaskStop';
const LAUNCH_KEEP_MS = 24 * 60 * 60 * 1000;
const LAUNCH_WAIT_MS = 2 * 60 * 60 * 1000; // a launch no agent came from: refused, or cancelled (no event says so)
const LAUNCH_GUESS_MS = 10 * 60 * 1000; // from the launch to its agent's start, with a permission check between the two
const MAX_NOTE = 160;

const readStdin = () => { try { return fs.readFileSync(0).toString('utf8'); } catch { return ''; } };
const launchesFile = (config) => path.join(config.stateDir, 'hook-launches.json');
// scratch data (launches waiting for their agent): a broken file simply starts again. Only its owner can read it.
const updateLaunches = (config, mutate) => updateJson(launchesFile(config), mutate, {}, { onCorrupt: 'reset', mode: 0o600 });
const agentsFile = (config) => path.join(config.stateDir, 'agents.json');

// The key of this launch. A launch that was refused and sent again carries the refused one's line, and the harness may start the
// agent with that prompt as it is, whatever the hook answers: so the key in the prompt is kept, and the refused launch forgotten.
// Not when another agent has that key (a brief copied from it), or another waiting launch already took it over.
const launchKeyOf = (config, launches, event) => {
  const own = rowKeyOf(event.tool_use_id);
  if (launches[event.tool_use_id]?.rowKey) return launches[event.tool_use_id].rowKey; // the hook ran twice for one call
  const held = rowKeyIn(event.tool_input && event.tool_input.prompt);
  if (!held) return own;
  try { if (Object.values(readAgents(config)).some((row) => row && row.rowKey === held)) return own; } catch { return own; }
  const holders = Object.keys(launches).filter((id) => launches[id].rowKey === held);
  if (holders.some((id) => launches[id].claimedBy || rowKeyOf(id) !== held)) return own;
  for (const id of holders) delete launches[id];
  return held;
};

const describeLaunch = (launch, agentType) => {
  const description = launch?.description || agentType || 'agent';
  const task = launch ? launch.task || taskRefOf(launch.description, launch.prompt) : ''; // .prompt: launches saved by an older version
  const expectedMs = launch && isExpectedMs(launch.expectedMs) ? launch.expectedMs : 0;
  const role = launch && KNOWN_ROLES.includes(launch.role) ? launch.role : roleOf(agentType, description);
  const rowKey = launch && typeof launch.rowKey === 'string' ? launch.rowKey : '';
  return { description, task, role, model: launch ? launch.model : '', worktrees: launch && Array.isArray(launch.worktrees) ? launch.worktrees : [], expectedMs, rowKey, creditReason: launch && typeof launch.creditReason === 'string' ? launch.creditReason : '', alsoTasks: alsoTasksOf({ task, alsoTasks: launch?.alsoTasks }), parent: String(launch?.parent || '') };
};

const launchOf = (config, event, rowKey, keyAtStart = false) => {
  // the [sub: reason] tag first (lib/credit-first.js): an id or a role word in the reason binds nothing
  const sub = subTagOf(event.tool_input?.description);
  const input = event.tool_input?.description ? { ...event.tool_input, description: sub.description } : event.tool_input || {};
  // the [~Nm] and role tags are read before the note is clipped and masked, so a long description cannot cut them in half
  const timed = input.description ? expectedTagOf(input.description) : { description: '', expectedMs: 0 };
  const roleTag = roleTagOf(timed.description);
  const tagged = { ...timed, description: roleTag.description };
  const alsoTasks = alsoTasksIn(input.description);
  return {
    session: event.session_id || '',
    agentType: String(input.subagent_type || ''),
    description: clip(redact(tagged.description || firstLine(input.prompt)), MAX_NOTE), // masked before it is cut: half a secret is not recognised
    ...(tagged.expectedMs ? { expectedMs: tagged.expectedMs } : {}),
    ...(roleTag.role ? { role: roleTag.role } : {}),
    // the prompt itself is not kept: only the task id and the worktree names found in it (a brief can hold things that do not belong in a state file)
    task: taskRefOf(input.description, input.prompt),
    ...(alsoTasks.length ? { alsoTasks } : {}),
    ...(event.agent_id ? { parent: String(event.agent_id) } : {}),
    worktrees: worktreesNamedIn(config, event, input.description, input.prompt),
    model: askedModelOf(input),
    ...(input.run_in_background === true ? { background: true } : {}),
    rowKey,
    brief: briefOf(event.tool_input || {}), // as sent: lib/agent-limit.js compares it with the call as it comes
    ...(keyAtStart ? { keyAtStart } : {}),
    at: new Date().toISOString(),
    claimedBy: '',
  };
};

// Why the owner's limit on agents refuses this launch, or ''. A record that cannot be read refuses nothing.
const overLimit = (config, event, launches) => {
  try { return limitRefusal({ config, event, launches, agents: readAgents(config) }); }
  catch (error) { logFailure(config, 'PreToolUse', error); return ''; }
};

// Why this launch must not start because its task is behind a running one (lib/start-overlap.js), or ''. A record that cannot be
// read refuses nothing.
const behindRunning = (config, event, launches) => {
  try {
    const launch = describeLaunch(launchOf(config, event, ''), event.tool_input?.subagent_type);
    const onRecord = Object.fromEntries(Object.entries(launches).map(([id, one]) => [id, { ...one, role: describeLaunch(one, one.agentType).role }]));
    return overlapRefusal({ config, event, launch, launches: onRecord, agents: readAgents(config) });
  } catch (error) { logFailure(config, 'PreToolUse', error); return ''; }
};

// What the owner's choice "credit first" says of this launch (lib/credit-first.js), as { refusal, creditReason }: why it is refused, or '';
// the [sub: …] reason to keep on its row, only when the reason is taken and the launch would have been refused without it (TASK-716: a
// launch the credit could not take is no bypass). credit: what the server said before the lock was taken, null when it was not asked or
// gave no sure answer. A record that cannot be read refuses nothing.
const pastCredit = (config, event, credit) => {
  const none = { refusal: '', creditReason: '' };
  if (!credit) return none;
  try {
    const launch = launchOf(config, event, '');
    const input = event.tool_input || {};
    const text = `${input.description || ''}\n${input.prompt || ''}`;
    const agents = readAgents(config);
    const record = readDependencyRecord(config.backlogDir);
    const sub = subTagOf(input.description);
    const asked = {
      credit, agents,
      launch: { role: describeLaunch(launch, launch.agentType).role, tasks: tasksOf(launch), text },
      isBuilt: (id) => hasBuild(config, agents, plainId(id)),
      taskOf: (id) => record.tasks.get(plainId(id)),
      isCompleted: (id) => Boolean(plainId(id)) && record.completed.has(plainId(id)),
    };
    if (!isHeldForCredit(asked)) return none;
    if (sub.creditReason) return { refusal: '', creditReason: redact(sub.creditReason) };
    return { refusal: creditFirstRefusal({ ...asked, sub }), creditReason: '' };
  } catch (error) { logFailure(config, 'PreToolUse', error); return none; }
};

// Whether this launch is the start of a build whose recorded dependencies are not Done (lib/start-overlap.js, decision-232), as
// { refusal, note }: note names dependencies that are archived or missing, which hold nothing. A record that cannot be read refuses nothing.
const behindDependencies = (config, event) => {
  try {
    const launch = describeLaunch(launchOf(config, event, ''), event.tool_input?.subagent_type);
    return dependencyRefusal({ config, launch, agents: readAgents(config) });
  } catch (error) { logFailure(config, 'PreToolUse', error); return { refusal: '', note: '' }; }
};

// The task's own model for this launch (lib/task-model.js), as { write, note }. Only a build or fix the main session starts: a review,
// research or plan run takes its model by its role, and an agent picks its helpers' models itself. A record that cannot be read changes
// nothing. The note is off with "coordinatorReminders": false; the model is written all the same.
const taskModel = (config, event) => {
  const nothing = { write: '', note: '' };
  try {
    const input = event.tool_input;
    if (event.agent_id || !input || typeof input !== 'object') return nothing;
    const launch = describeLaunch(launchOf(config, event, ''), input.subagent_type);
    const id = plainId(launch.task);
    if (launch.role !== 'executor' || !id) return nothing;
    const task = readDependencyRecord(config.backlogDir).tasks.get(id);
    const said = launchModel({ id, task, asked: input.model, isFork: String(input.subagent_type || '') === FORK_TYPE, isAuto: event.permission_mode === 'auto' });
    return config.coordinatorReminders.enabled ? said : { ...said, note: '' };
  } catch (error) { logFailure(config, 'PreToolUse', error); return nothing; }
};

// Returns { rowKey, refusal, note }. rowKey: the key to put in the prompt, '' when the prompt stays as it is. A refused launch is
// not saved. The look and the save are under one lock, so of two launches made at once the second sees the first.
const saveLaunch = (config, event, { credit = null, model = '' } = {}) => {
  const now = Date.now();
  const isOver = ({ at, claimedBy }) => isAhead(Date.parse(at), now) || !(now - Date.parse(at) <= (claimedBy ? LAUNCH_KEEP_MS : LAUNCH_WAIT_MS)); // a date that cannot be read is over too
  let rowKey = '';
  let keyAtStart = false;
  let refusal = '';
  let note = '';
  updateLaunches(config, (launches) => {
    for (const [id, launch] of Object.entries(launches)) if (!launch || isOver(launch)) delete launches[id];
    const dependencies = behindDependencies(config, event);
    refusal = behindRunning(config, event, launches) || dependencies.refusal || overLimit(config, event, launches);
    const past = refusal ? { refusal: '', creditReason: '' } : pastCredit(config, event, credit);
    refusal = refusal || past.refusal;
    note = dependencies.note;
    if (refusal) return;
    rowKey = launchKeyOf(config, launches, event);
    // a prompt that holds a key already: this launch's own needs no change, and another agent's (a copied brief) is replaced in any mode
    const held = rowKeyIn(event.tool_input && event.tool_input.prompt);
    keyAtStart = event.permission_mode === 'auto' && (!held || held === rowKey);
    launches[event.tool_use_id] = { ...launchOf(config, event, rowKey, keyAtStart), ...(past.creditReason ? { creditReason: past.creditReason } : {}), ...(model ? { model } : {}) };
  });
  return { rowKey: keyAtStart ? '' : rowKey, refusal, note };
};

// The task of this launch that a run on Console credit works on now, or ''.
const creditRunFor = (config, event) => {
  const launch = readLaunches(config)[event.tool_use_id];
  const tasks = launch ? tasksOf(launch) : [];
  const run = creditRunOn(readAgents(config), tasks);
  return run ? tasksOf(run).find((task) => tasks.includes(task)) : ''; // the launch's own id: the row's text is not printed
};

// Whether an agent that starts now may come from a launch whose prompt was left as it was. A wrong yes costs one line: the key is the agent's own.
const mayNeedKey = (config, event) => Object.values(readLaunches(config)).some((launch) => launch && launch.keyAtStart && launch.session === (event.session_id || '')
  && (launch.confirmed ? launch.claimedBy === event.agent_id : Date.now() - Date.parse(launch.at) <= LAUNCH_GUESS_MS));
const startKeyNote = (agentId) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: rowKeyLine(agentKeyOf(agentId)) } }));

// What is known of the launch this agent came from. The one PostToolUse already confirmed for it is certain. Else the start names only a
// type, so the launch is taken when a single one fits: same session, same type, unclaimed, minutes old. When several fit (parallel
// launches, or a refused one sent again) none is taken: the row gets what they all agree on, and settleByReport() or the call's answer finds the right one.
// (Before, the oldest one was taken whatever its age: a refused launch gave its name and task to a later agent.)
// confirmedOnly: take nothing on a guess (used for a stop whose start was never seen).
const claimLaunch = (config, event, { confirmedOnly = false } = {}) => {
  const unknown = describeLaunch(null, event.agent_type);
  let known = unknown;
  updateLaunches(config, (launches) => {
    const confirmedKey = Object.keys(launches).find((key) => launches[key].confirmed && launches[key].claimedBy === event.agent_id);
    if (confirmedKey) { known = { ...describeLaunch(launches[confirmedKey], event.agent_type), certain: true }; delete launches[confirmedKey]; return; }
    if (confirmedOnly) return;
    const waiting = Object.values(launches).filter((launch) => !launch.claimedBy && launch.session === (event.session_id || '') && Date.now() - Date.parse(launch.at) <= LAUNCH_GUESS_MS);
    const sameType = waiting.filter((launch) => launch.agentType === event.agent_type);
    const fitting = sameType.length ? sameType : waiting.filter((launch) => !launch.agentType);
    if (!fitting.length) return;
    if (fitting.length === 1) fitting[0].claimedBy = event.agent_id;
    const [first, ...others] = fitting.map((launch) => describeLaunch(launch, event.agent_type));
    known = Object.fromEntries(Object.entries(first).map(([field, value]) => [field, others.every((other) => JSON.stringify(other[field]) === JSON.stringify(value)) ? value : unknown[field]]));
  });
  return known;
};

// Where a row stands: its own task, or its parent's when another subagent started it and it names none (sideOf, lib/agent-tasks.js).
const placeOf = (agents, { task, alsoTasks, parent }) => {
  const above = tasksOf(rowOfAgent(agents, parent));
  const under = above.length && (!task || above.includes(task)) ? task || above[0] : '';
  return { task: task || under, ...(alsoTasks.length ? { alsoTasks } : {}), ...(parent ? { parentAgentId: parent } : {}), ...(under ? { sideOf: under } : {}) };
};

const readAgents = (config) => { try { return readStateJson(agentsFile(config), { waitMs: BUSY_WAIT_MS }); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } };

const findRecordId = (agents, agentId) => Object.keys(agents).find((id) => agents[id] && agents[id].agentId === agentId) || '';

// A finished agent that runs again (the coordinator continued it with SendMessage): the same row goes back to working,
// with its name, task, role, model and note. As with the CLI's `agent`, the new run's clock starts now and its progress is unknown.
// A row that is already working is left as it is, so the two signals of one resume (PostToolUse(SendMessage) and the
// second SubagentStart) count once. Returns whether the agent has a row at all.
// given: { task, note, worktrees } when the message that woke it names another task (taskGivenIn, lib/agent-tasks.js). The finished row then
// stays with its own task as it ended, without the agent's id and row key, and the new run gets a row of its own that has them. The start
// can come before the message's answer, which alone holds the message: until then the row keeps what it was (beforeResume).
const ANSWER_WAIT_MS = 60 * 1000;
const startOther = (agents, past, given, agentId, now) => {
  const { agentId: _agentId, rowKey, beforeResume: _before, ...ended } = past;
  delete agents[past.id];
  const id = recordIdOf(past.role, given.task, past.agentType, agentId, { ...agents, [past.id]: ended });
  agents[past.id] = { ...ended, continuedAs: id };
  const own = Object.fromEntries(['role', 'model', 'worktrees', 'keyAtStart', 'parentAgentId', 'agentType', 'session', 'recordedBy'].filter((field) => past[field] !== undefined).map((field) => [field, past[field]]));
  agents[id] = { id, ...own, status: 'working', task: given.task, note: given.note, ...(given.worktrees.length ? { worktrees: given.worktrees } : {}), ...(rowKey ? { rowKey } : {}), startedAt: now, updatedAt: now, resumedAt: now, resumes: (Number(past.resumes) || 0) + 1, agentId };
};
const resume = (config, agentId, { given = null, isAnswer = false } = {}) => {
  let known = false;
  if (!rowOfAgent(readAgents(config), agentId)) restoreArchived(config.stateDir, agentId, (row, agents) => recordIdOf(row.role, row.task, row.agentType, agentId, agents));
  const now = new Date().toISOString();
  updateJson(agentsFile(config), (agents) => {
    const id = findRecordId(agents, agentId);
    if (!id) return;
    known = true;
    const isOther = (row) => Boolean(given && given.task) && !worksOn(row, given.task);
    if (agents[id].status === 'working') { // woken by its job's notification: it works again
      if (isAnswer) addBeat(config.stateDir, agentId, '>'); // a message: new work, which an earlier report does not cover
      delete agents[id].waitingBackground;
      const { beforeResume, resumedAt } = agents[id];
      if (!isAnswer || !beforeResume) return;
      delete agents[id].beforeResume;
      if (isOther(beforeResume) && Date.now() - Date.parse(resumedAt) <= ANSWER_WAIT_MS) startOther(agents, beforeResume, given, agentId, resumedAt);
      return;
    }
    openBeat(config.stateDir, agentId);
    if (isOther(agents[id])) { startOther(agents, agents[id], given, agentId, now); return; }
    const { beforeResume: _before, ...past } = agents[id];
    const { endedAt: _endedAt, endedBy: _endedBy, endReason: _endReason, lastActivity: _lastActivity, inTool: _inTool, expectedMs: _expectedMs, waitingOn: _waitingOn, waitingAt: _waitingAt, returned: _returned, progress: _progress, step: _step, progressAt: _progressAt, ...kept } = past;
    // startedAt is the clock the page shows; the run that ended stays on the row for the usual times (lib/run-legs.js)
    agents[id] = { ...kept, ...carriedOf(past), status: 'working', startedAt: now, updatedAt: now, resumedAt: now, resumes: (Number(kept.resumes) || 0) + 1, ...(isAnswer ? {} : { beforeResume: past }) };
  });
  return known;
};

const recordStart = (config, event, claimOptions) => {
  const keyAtStart = event.hook_event_name === 'SubagentStart' && mayNeedKey(config, event); // read before the launch is used up
  const known = claimLaunch(config, event, claimOptions);
  const { description, task, role, model, worktrees, expectedMs, rowKey, creditReason } = known;
  const now = new Date().toISOString();
  updateJson(agentsFile(config), (agents) => {
    if (findRecordId(agents, event.agent_id)) return;
    const id = recordIdOf(role, task, event.agent_type, event.agent_id, agents);
    openBeat(config.stateDir, event.agent_id);
    if (!known.certain) ask(config.stateDir, event.agent_id, 'unsure'); // until PostToolUse, or a report with its row key, says which launch this is
    agents[id] = { id, role, status: 'working', ...placeOf(agents, known), note: description, ...(model ? { model } : {}), ...(worktrees.length ? { worktrees } : {}), ...(expectedMs ? { expectedMs } : {}), ...(rowKey ? { rowKey } : {}), ...(creditReason ? { creditReason } : {}), ...(keyAtStart ? { keyAtStart } : {}), startedAt: now, updatedAt: now, agentId: event.agent_id, agentType: event.agent_type, session: event.session_id || '', recordedBy: 'hook' };
  });
  if (keyAtStart) startKeyNote(event.agent_id);
  // PostToolUse came first (a background launch): the launch is used up here, so the task is moved here
  if (known.certain) moveTaskOf(config, event.agent_id);
  // PostToolUse may have confirmed another launch for this agent while this start was guessing
  applyConfirmedLaunch(config, event.agent_id);
};

// Once this run's final report was delivered (lib/agent-beat.js, `reported`), whatever ends the row afterwards, it is done.
const isReported = (config, agentId) => Boolean(readBeat(config.stateDir, agentId)?.reported);

// handedBack: the agent's report reached the coordinator (SubagentHandback, else SubagentStop): a TASK run's result is marked
// "not delivered" until the owner hears of it (lib/result-delivery.js). Off with "resultGuard": false.
const finish = (config, agentId, ending, extra = {}, { handedBack = false } = {}) => {
  const status = isReported(config, agentId) ? 'done' : ending;
  const marks = handedBack && status === 'done' && config.resultGuard?.enabled !== false;
  const now = new Date().toISOString();
  updateJson(agentsFile(config), (agents) => {
    const id = findRecordId(agents, agentId);
    if (!id) return;
    const current = agents[id];
    // The coordinator may already have closed it by hand (failed / stopped with its own note): that verdict stays. What the monitor
    // concluded by itself does not: this event knows better.
    if (current.status !== 'working' && !closedByMonitor(current)) return;
    const { waitingBackground: _waiting, beforeResume: _before, inTool: _inTool, endedBy: _endedBy, endReason: _endReason, ...kept } = current;
    agents[id] = { ...kept, status, ...extra, ...(marks ? resultMarkOf(current, now) : {}), endedAt: now, updatedAt: now };
  });
  closeBeat(config.stateDir, agentId);
};

// The agent's turn ended but its own background job still runs: the platform's interim stop is not a finish. The row
// stays working and says so; the job's notification wakes the agent, and its real final stop (nothing pending) finishes it.
const keepWaiting = (config, agentId, pending, extra = {}) => {
  const now = new Date().toISOString();
  updateJson(agentsFile(config), (agents) => {
    const id = findRecordId(agents, agentId);
    if (!id) return;
    const row = closedByMonitor(agents[id]) ? reopened(agents[id]) : agents[id];
    if (row.status === 'working') agents[id] = { ...row, ...extra, waitingBackground: pending, updatedAt: now };
  });
};

// How many of the agent's own background jobs still run: the ones its trail names that the event lists. An event with no list (Claude
// Code before 2.1.145) cannot tell, and then the stop counts as the finish; an agent that is woken again is working again (resume).
const ownJobsRunning = (config, event) => {
  const running = new Set((runningTasks(event) || []).map((task) => String(task.id)));
  return (readBeat(config.stateDir, event.agent_id)?.jobs || []).filter((id) => running.has(id)).length;
};

const recordStop = (config, event) => {
  // A stop for an agent whose start was never seen (the plugin was enabled mid-session) still gets its row, but a bare one:
  // it must not take the oldest waiting launch, which belongs to an agent that is about to start (that once marked another
  // task's agent as done). Only a launch PostToolUse already confirmed for this very agent is used.
  if (!findRecordId(readAgents(config), event.agent_id)) recordStart(config, event, { confirmedOnly: true });
  addBeat(config.stateDir, event.agent_id, '=');
  const model = modelNameOf(event.model); // what it really ran on
  const extra = model ? { model } : {};
  const pending = ownJobsRunning(config, event);
  if (pending) keepWaiting(config, event.agent_id, pending, extra);
  else finish(config, event.agent_id, 'done', extra, { handedBack: true });
  const running = runningTasks(event);
  if (running) closeJobsOfAgent(config, event.agent_id, new Set(running.map((task) => String(task.id))));
};

// An API error ended the agent: its row is failed. Continued with SendMessage it works again (resume).
const recordFailure = (config, event) => {
  if (!findRecordId(readAgents(config), event.agent_id)) recordStart(config, event, { confirmedOnly: true });
  finish(config, event.agent_id, 'failed');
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
    // the launch expired while the call waited for its approval: made again from the same input, unless the row already has its own
    if (!launches[event.tool_use_id] && agentId && event.tool_input && !rowOfAgent(readAgents(config), agentId)?.rowKey) {
      launches[event.tool_use_id] = launchOf(config, event, rowKeyIn(event.tool_input.prompt) || rowKeyOf(event.tool_use_id));
    }
    const launch = launches[event.tool_use_id];
    if (!launch) return;
    known = true;
    if (!agentId) { delete launches[event.tool_use_id]; return; }
    launch.claimedBy = agentId; launch.confirmed = true;
    launch.model = modelNameOf(event.tool_response.resolvedModel) || launch.model;
    delete launch.settled;
    // a wrong guess: another launch that this agent had claimed is free again for the agent it really belongs to
    for (const other of Object.values(launches)) if (other !== launch && other.claimedBy === agentId) freeLaunch(other);
  });
  if (!known || !agentId) return;
  const hasRow = applyConfirmedLaunch(config, agentId);
  settleLeftOver(config, event.session_id);
  // It ran and ended with no start or stop event (some agent types): nothing will take this launch.
  if (!hasRow && event.tool_response.status === 'completed') updateLaunches(config, (launches) => { delete launches[event.tool_use_id]; });
  // A foreground agent is finished when its tool call returns; a background one ("async_launched") finishes at SubagentStop.
  // It is so with a background job of its own still open too: its report is delivered. Should the job's end wake it after all, its next event
  // brings the row back.
  if (hasRow && event.tool_response.status === 'completed') {
    if (rowOfAgent(readAgents(config), agentId)?.waitingBackground) closeAnswered(config, agentId);
    else finish(config, agentId, 'done');
    markReturned(config, agentId); // the session has the result in this turn
  }
  // Closed on an interrupt while this answer was on its way: it runs in the background.
  if (hasRow && event.tool_response.status === 'async_launched') reopen(config, agentId);
};

const markReturned = (config, agentId) => {
  updateJson(agentsFile(config), (agents) => { const id = findRecordId(agents, agentId); if (id) agents[id].returned = true; });
};

const closeAnswered = (config, agentId) => {
  updateJson(agentsFile(config), (agents) => {
    const id = findRecordId(agents, agentId);
    const now = Date.now();
    if (id && agents[id].status === 'working') agents[id] = closedRow(agents[id], 'answered', now, now);
  });
  markClosed(config.stateDir, agentId);
};

const reopen = (config, agentId) => {
  if (!closedByMonitor(rowOfAgent(readAgents(config), agentId))) return;
  updateJson(agentsFile(config), (agents) => { const id = findRecordId(agents, agentId); if (id && closedByMonitor(agents[id])) agents[id] = reopened(agents[id]); });
};

const LAUNCH_FIELDS = ['role', 'task', 'note', 'model', 'worktrees', 'expectedMs', 'rowKey', 'creditReason', 'parentAgentId'];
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
    const known = describeLaunch(launch, launch.agentType);
    const { description, task, role, worktrees, expectedMs, rowKey, creditReason } = known;
    const model = modelNameOf(readBeat(config.stateDir, agentId)?.model) || known.model; // what its own events name comes first
    if (agents[id].recordedBy !== 'hook') return;
    // the wrongly guessed launch's model, worktrees, expected time, further tasks and parent go with it; on a row that had no launch, the
    // further tasks were given by hand (agent.js --add-task) and stay
    const { model: _model, worktrees: _worktrees, expectedMs: _expectedMs, rowKey: guessed, creditReason: _creditReason, alsoTasks: _alsoTasks, parentAgentId: _parent, sideOf: _sideOf, ...own } = agents[id];
    const alsoTasks = alsoTasksOf({ task, alsoTasks: [...known.alsoTasks, ...(guessed ? [] : alsoTasksOf(agents[id]))] });
    const corrected = { ...own, role, ...placeOf(agents, { ...known, alsoTasks }), note: description, ...(model ? { model } : {}), ...(worktrees.length ? { worktrees } : {}), ...(expectedMs ? { expectedMs } : {}), ...(rowKey ? { rowKey } : {}), ...(creditReason ? { creditReason } : {}) };
    // (0.2.42) not the note alone: two launches with the same description ("TASK-5 review") can differ in model, task or worktrees
    if (sameLaunchFields(agents[id], corrected)) return;
    const correctedId = recordIdOf(role, task, corrected.agentType, agentId, agents);
    delete agents[id];
    agents[correctedId] = { ...corrected, id: correctedId };
  });
  if (hasRow && launch) unask(config.stateDir, agentId, 'unsure');
  if (hasRow && launch) updateLaunches(config, (launches) => { for (const [key, entry] of Object.entries(launches)) if (entry.confirmed && !entry.settled && entry.claimedBy === agentId) delete launches[key]; });
  if (hasRow && launch) moveTaskOf(config, agentId);
  return hasRow;
};

// A builder's confirmed launch moves its task from To Do to In Progress (lib/task-status-events.js). Its own failure is logged, and the
// row stays as it is.
const moveTaskOf = (config, agentId) => {
  try { moveOnLaunch(config, rowOfAgent(readAgents(config), agentId)); } catch (error) { logFailure(config, 'task status', error); }
};
// A move that waited for the backlog CLI is tried again at a later event.
const retryTaskMoves = (config) => {
  try { retryPending(config); } catch (error) { logFailure(config, 'task status', error); }
};

// A row that started with no certain launch (several fitted, or one was taken as the only one that did) gets the right one from the agent's
// first progress report: the report holds the row key of its launch, and the event says which agent makes it. Without a report,
// PostToolUse settles the row when the call answers: at once for a background agent, at the end of a foreground one.
const REPORTED_ROW = /--row[= ]\s*["']?(r-[0-9a-f]{8})\b/;
const reportedKeyIn = (input) => {
  if (!input || typeof input !== 'object') return '';
  if (typeof input.row === 'string') return /^r-[0-9a-f]{8}$/.test(input.row) ? input.row : '';
  return (REPORTED_ROW.exec(typeof input.command === 'string' ? input.command : '') || [])[1] || '';
};
const freeLaunch = (launch) => { launch.claimedBy = ''; delete launch.confirmed; delete launch.settled; };
// settled: confirmed, but kept until its PostToolUse, which still has to say whether the call failed
const settleLaunch = (config, agentId, id) => {
  let done = false;
  updateLaunches(config, (launches) => {
    if (!launches[id] || launches[id].confirmed) return;
    for (const other of Object.values(launches)) if (other.claimedBy === agentId) freeLaunch(other);
    Object.assign(launches[id], { claimedBy: agentId, confirmed: true, settled: true });
    done = true;
  });
  return done && applyConfirmedLaunch(config, agentId);
};
const readLaunches = (config) => readStateJsonOr(launchesFile(config), null) || {};
const fitsAgent = (launch, row) => launch.session === row.session && (!launch.agentType || launch.agentType === row.agentType);
const isUncertain = (row, launches) => {
  const own = Object.values(launches).filter((launch) => launch.claimedBy === row.agentId);
  return row.recordedBy === 'hook' && row.status === 'working' && !own.some((launch) => launch.confirmed) && !(row.rowKey && !own.length);
};

const settleByReport = (config, event) => {
  const key = reportedKeyIn(event.tool_input);
  const row = key && rowOfAgent(readAgents(config), event.agent_id);
  const launches = readLaunches(config);
  if (!row || !isUncertain(row, launches)) return;
  const id = Object.keys(launches).find((launchId) => launches[launchId].rowKey === key && fitsAgent(launches[launchId], row));
  if (id && settleLaunch(config, row.agentId, id)) settleLeftOver(config, event.session_id);
};
// Of agents that started together, the last one without a launch gets the last launch without an agent.
const settleLeftOver = (config, session) => {
  const launches = readLaunches(config);
  const nameless = Object.values(readAgents(config)).filter((row) => row && row.session === (session || '') && !row.rowKey && isUncertain(row, launches));
  for (const row of nameless) {
    const startedAt = Date.parse(row.startedAt);
    const fitting = Object.keys(launches).filter((id) => { const waited = startedAt - Date.parse(launches[id].at); return !launches[id].claimedBy && fitsAgent(launches[id], row) && waited >= 0 && waited <= LAUNCH_GUESS_MS; });
    const rivals = nameless.filter((other) => other !== row && other.agentType === row.agentType);
    if (fitting.length === 1 && !rivals.length) settleLaunch(config, row.agentId, fitting[0]);
  }
};

// An event of an agent the recorder waits for (hooks/on-agent-tool.sh).
const recordSeen = (config, event) => {
  if (event.hook_event_name === 'PreToolUse') adoptByCall(config, event); // one that ran before the monitor was set up
  noteSeen(config.stateDir, event.agent_id);
  if (event.hook_event_name === 'PreToolUse') settleByReport(config, event);
};

// The main session's turn was interrupted. Its foreground agents end with it, and no other event says so. An agent is in the foreground while
// the call that started it has not answered; one in the background answered at once ("async_launched"), and it is left alone: it may
// well go on. So is one started by an agent that goes on, and every agent of another session.
// One that delivered its report is done (isReported).
const recordInterrupt = (config, event) => {
  if (event.agent_id || !event.session_id) return;
  dropAsked(config.stateDir, event.session_id);
  if (!fs.existsSync(agentsFile(config))) return;
  const launches = Object.values(readLaunches(config));
  const isOpenCall = (launch) => !launch.background && (!launch.confirmed || launch.settled);
  const mayBeForeground = (row) => {
    const own = launches.find((launch) => launch.claimedBy === row.agentId);
    if (own) return isOpenCall(own);
    return !row.rowKey && launches.some((launch) => !launch.claimedBy && fitsAgent(launch, row) && isOpenCall(launch)); // its launch is not certain yet
  };
  const closed = [];
  updateJson(agentsFile(config), (agents) => {
    const working = Object.values(agents).filter((row) => row && row.status === 'working' && row.recordedBy === 'hook' && row.session === event.session_id);
    const isInterrupted = (row) => {
      const parent = working.find((other) => other !== row && other.agentId === row.parentAgentId);
      return mayBeForeground(row) && (!row.parentAgentId || (Boolean(parent) && isInterrupted(parent)));
    };
    const now = Date.now();
    for (const row of working.filter(isInterrupted)) { agents[row.id] = closedRow(row, isReported(config, row.agentId) ? 'finished' : 'interrupted', now, now); closed.push(row.agentId); }
  });
  for (const agentId of closed) markClosed(config.stateDir, agentId); // it comes back with the agent's next event
};

// SendMessage answers in one of two ways: "queued for delivery" (the agent is still running: nothing to record), or
// "Resuming agent" with resumedAgentId (it had finished and was started again). The answer is read as an object, as JSON
// text, or as text blocks holding that JSON.
// The answer's objects, however it arrives: an object, JSON text, or content blocks that hold it.
const answersOf = (response) => {
  if (!response) return [];
  if (typeof response === 'string') { try { return answersOf(JSON.parse(response)); } catch { return []; } }
  if (Array.isArray(response)) return response.flatMap((block) => answersOf(block && block.text));
  return typeof response === 'object' ? [response] : [];
};
const resumedAgentOf = (response) => answersOf(response).map((answer) => String(answer.resumedAgentId || answer.revivedAgentId || '')).find(Boolean) || '';

// Whether a message may move a row to this task: false only when the backlog's task files can be listed and none of them is it. Names
// only are read. TASK-007 and task-7 are one task.
const plainTaskId = (id) => String(id).toLowerCase().replace(/(^|[-.])0+(?=\d)/g, '$1');
const inBacklog = (config, task) => {
  const names = ['tasks', 'completed'].flatMap((folder) => { try { return fs.readdirSync(path.join(config.backlogDir, folder)); } catch { return []; } });
  const ids = names.map((name) => (/^(task-\d+(?:\.\d+)*)\b/i.exec(name) || [])[1]).filter(Boolean);
  return !ids.length || ids.map(plainTaskId).includes(plainTaskId(task));
};

// A message "queued for delivery" reaches a running agent at its next tool round and names no resumed agent: `to` says whose it is, or, when
// the agent was addressed by its name, the answer's `pin.id`. It is new work, which a report delivered before it does not cover; a report
// that comes after it does.
const noteQueued = (config, { tool_input: input, tool_response: response }) => {
  const answers = answersOf(response);
  if (answers.some((answer) => answer.success === false)) return;
  const agents = readAgents(config);
  const id = [input?.to, ...answers.map((answer) => answer.pin?.id)].find((one) => typeof one === 'string' && rowOfAgent(agents, one)?.status === 'working');
  if (id) addBeat(config.stateDir, id, '>');
};

const recordResume = (config, event) => {
  const agentId = resumedAgentOf(event.tool_response);
  if (!agentId) { noteQueued(config, event); return; }
  const { summary, message } = event.tool_input || {};
  const given = taskGivenIn({ summary, message });
  const task = given && inBacklog(config, given) ? given : '';
  const note = clip(redact(firstLine(summary) || firstLine(typeof message === 'string' ? message : '')), MAX_NOTE);
  resume(config, agentId, { given: task ? { task, note, worktrees: worktreesNamedIn(config, event, summary, message) } : null, isAnswer: true });
};

// A subagent's own call of SubagentHandback delivers its final report: the agent is finished, even with background work of its
// own still open (such rows stayed "working" and the stall watcher kept flagging them). Only a subagent's event counts.
// How the main session is told apart: Claude Code adds agent_id (and agent_type) to the events a subagent causes and leaves them out
// of the main session's own. So a handback event without agent_id is the coordinator's and is ignored. A finished agent that is
// resumed (SendMessage with resumedAgentId, a SubagentStart of a known agent, or the job notification waking it) is reopened by
// resume(); a handback therefore never closes a later run for good.
const recordHandback = (config, event) => {
  if (!event.agent_id) return;
  // A background job of its own that goes on after the report wakes the agent again: whether one still runs is in its SubagentStop.
  if (readBeat(config.stateDir, event.agent_id)?.jobs.length) return;
  finish(config, event.agent_id, 'done', {}, { handedBack: true });
};

const recordTaskStop = (config, event) => {
  const taskId = String((event.tool_input && event.tool_input.task_id) || '');
  if (!taskId) return;
  const agents = readAgents(config);
  finish(config, taskId, 'stopped', stoppedFields(config, agents[findRecordId(agents, taskId)])); // an id no row has: nothing happens
};

// A launch whose Agent call failed. (0.2.42) Only an agent PostToolUse confirmed for it is failed: a claim made by a start's guess
// belongs, most likely, to another launch of the same type (two parallel launches, one failing), and that agent is still
// running. Dropping the launch clears the guess; the agent's own PostToolUse then corrects its row.
const dropFailedLaunch = (config, event) => {
  let launch = null;
  updateLaunches(config, (launches) => { launch = launches[event.tool_use_id] || null; delete launches[event.tool_use_id]; });
  if (launch && launch.claimedBy && launch.confirmed) finish(config, launch.claimedBy, 'failed');
};

// Where an event is recorded. An agent or a launch this session started before it was bound to another monitor, or before that was undone,
// has its row on the monitor of that time: its end must close that row, not make a second one here.
const agentIdOf = (event) => { // the agent the event is about, not the one that made the call (agent_id of a tool event)
  const response = event.tool_response || {};
  if (event.tool_name === MESSAGE_TOOL) return resumedAgentOf(event.tool_response);
  if (event.tool_name === STOP_TOOL) return String((event.tool_input && event.tool_input.task_id) || '');
  return String((AGENT_TOOLS.includes(event.tool_name) ? response.agentId || response.agent_id : event.agent_id) || '');
};
const knows = (config, event) => {
  const read = (file) => readStateJsonOr(file, null) || {};
  const agentId = agentIdOf(event);
  if (agentId && findRecordId(read(agentsFile(config)), agentId)) return true;
  const launches = read(launchesFile(config));
  return Boolean(event.tool_use_id && launches[event.tool_use_id]);
};
const monitorOf = (config, event, options) => {
  if (['SessionStart', 'PreToolUse'].includes(event.hook_event_name)) return config;
  const others = otherMonitors(config, options);
  return others.length && !knows(config, event) ? others.find((other) => knows(other, event)) || config : config;
};

// The monitor that has this agent's trail: the session's own, or one it was bound to when the agent started.
const trailMonitor = (config, event, options) => [config, ...otherMonitors(config, options)].find((monitor) => has(monitor.stateDir, event.agent_id));

const isAgentTool = (event) => AGENT_TOOLS.includes(event.tool_name);

// The refusal while the monitor's load guard holds this project (its file is fresh only while the server runs), or ''.
const loadDanger = (config) => {
  let guard;
  try { guard = require('../monitor/lib/load-guard').readGuard(config.stateDir); } catch { return ''; }
  if (!guard.active) return '';
  const release = new Date(guard.releasesAt || '');
  if (!Number.isNaN(release.getTime())) {
    const time = [release.getHours(), release.getMinutes()].map((part) => String(part).padStart(2, '0')).join(':');
    return `AgentDesk: the machine load has fallen to ${Number(guard.one).toFixed(1)}, and the load guard lets go at about ${time} if it stays low. Until then no new agent starts in this project. Launch again after that (monitor_status shows the level).`;
  }
  const load = Number.isFinite(Number(guard.one)) ? ` (1-minute load ${Number(guard.one).toFixed(1)}, above ${guard.danger || '3 x the cores'})` : '';
  return `AgentDesk: the machine load is in danger${load}, so no new agent starts in this project now; the monitor is easing this project's tests. Wait until the load falls (monitor_status shows the level), then launch again.`;
};

// A launch by the coordinator session with no TASK id in its description, or no model: said, never refused (the skill, "Agents" and
// "Models"). Off with "coordinatorReminders": false. Not in auto mode, where the hook leaves its answer to a launch empty (see withRowKey).
const launchNote = (config, event) => {
  const input = event.tool_input;
  if (event.agent_id || event.permission_mode === 'auto' || !input || typeof input !== 'object' || !config.coordinatorReminders.enabled || !isCoordinatorSession(config, event)) return '';
  const notes = [];
  if (!refIn(input.description)) notes.push('AgentDesk: this launch names no TASK id, so its row is linked to no task. Start the description with the id, or create the task first.');
  if (String(input.subagent_type || '') !== FORK_TYPE && !input.model) notes.push('AgentDesk: this launch passes no model. Pass `model` on every launch, chosen by the kind of task (the coordinator skill, "Models").');
  return notes.join('\n');
};

// A first build of a task without the credit-ok label while work on Console credit is on: said, never refused, on the terms of launchNote.
// Silent for a launch "credit first" never asks about (a [sub: reason] among them) and for a task that ran on the credit, where a label
// starts nothing. Asked before the launch is saved: its own row would count as a build on record.
const creditLabelNote = (config, event) => {
  const input = event.tool_input;
  if (!input || typeof input !== 'object' || event.permission_mode === 'auto' || !config.coordinatorReminders.enabled || isExempt(event) || isReasonGiven(input.description) || !isCoordinatorSession(config, event)) return '';
  const { enabled, stopped, problem, tried } = readCredit(config.root);
  if (problem || enabled !== true || stopped) return '';
  const launch = launchOf(config, event, '');
  if (describeLaunch(launch, launch.agentType).role !== 'executor') return '';
  const agents = readAgents(config);
  const record = readDependencyRecord(config.backlogDir);
  const unlabelled = tasksOf(launch).filter((id) => {
    const task = record.tasks.get(plainId(id));
    return task && !hasLabel(task, LABEL.creditOk) && !tried.some((other) => worksOn({ task: other }, id)) && !hasBuild(config, agents, plainId(id));
  });
  return unlabelled.length ? `AgentDesk: Console credit is on, and ${unlabelled.join(', ')} has no ${LABEL.creditOk} label. If reading and editing files is all it needs, add the label and leave it to the monitor.` : '';
};

const handbackReminder = (config, event) => {
  const response = event.tool_response;
  if (event.agent_id || !response || typeof response !== 'object' || response.status !== 'completed') return;
  if (!config.coordinatorReminders.enabled || !isCoordinatorSession(config, event)) return;
  // the free places with it (lib/places-line.js): the caller waits for the answer
  return placesLine(config).then((places) => { process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: [HANDBACK_REMINDER, places].filter(Boolean).join('\n\n') } })); });
};

const HANDLERS = {
  SessionStart: async (config, event, left) => {
    if (event.agent_id) return; // only the main session coordinates
    const additionalContext = await sessionStartText(config, event, left, logFailure);
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } }));
  },
  // (0.2.43) The launch is saved first: the prompt changes only when its row key is on record, and in auto mode it is left alone. No permissionDecision is given,
  // so the call goes through the session's own permission rules as before; only the input changes. The five exceptions, where the
  // launch is refused: an executor on a task behind a running one (lib/start-overlap.js), the start of a build whose recorded dependencies are not Done (the same file, decision-232), one over the owner's limit on agents at once (lib/agent-limit.js), one that passes by the owner's choice "credit first" (lib/credit-first.js), and a task that a run on the owner's Console credit
  // has (lib/credit-claims.js says why the launch is saved before the look).
  PreToolUse: async (config, event) => {
    if (!isAgentTool(event) || !event.tool_use_id) return;
    // The machine load is in danger (lib/load-guard.js, step 1): no new agent starts in this project until it ends. Asked first, so the
    // refused launch leaves no row behind.
    const danger = loadDanger(config);
    if (danger) {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: danger } }));
      return;
    }
    const own = taskModel(config, event);
    let labelNote = '';
    try { labelNote = creditLabelNote(config, event); } catch (error) { logFailure(config, 'PreToolUse', error); }
    const { rowKey, refusal, note: dependencyNote } = saveLaunch(config, event, { credit: await askCredit(config, event), model: own.write });
    if (refusal) {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: refusal } }));
      return;
    }
    const taken = creditRunFor(config, event);
    if (taken) {
      dropFailedLaunch(config, event);
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `AgentDesk: ${taken} runs on the owner's Console credit now, so no agent starts on it. When that run has ended, review its work (monitor_status, consoleCredit). Go on with another task.` } }));
      return;
    }
    const input = own.write ? { ...event.tool_input, model: own.write } : event.tool_input;
    let note = '';
    try { note = launchNote(config, { ...event, tool_input: input }); } catch (error) { logFailure(config, 'PreToolUse', error); }
    note = [note, own.note, dependencyNote, labelNote].filter(Boolean).join('\n');
    const keyed = Boolean(rowKey && input && typeof input === 'object' && typeof input.prompt === 'string');
    const changed = keyed || Boolean(own.write);
    if (!changed && !note) return;
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...(changed ? { updatedInput: keyed ? withRowKey(input, rowKey) : input } : {}), ...(note ? { additionalContext: note } : {}) } }));
  },
  PostToolUse: async (config, event) => {
    if (isAgentTool(event) && event.tool_use_id) {
      confirmLaunch(config, event);
      retryTaskMoves(config);
      // Counted as handed out here, not at PreToolUse: a launch that was refused or that failed never gets this far. A background
      // launch does at once, a foreground one when its agent ends.
      try { noteHandedOut(config, event); } catch (error) { logFailure(config, 'PostToolUse', error); }
      // A foreground agent's result is in this answer: the coordinator looks at it before the owner gets it (rule 13 of the skill).
      // A background one's comes with a later prompt (hooks/session-guard.js).
      try { await handbackReminder(config, event); } catch (error) { logFailure(config, 'PostToolUse', error); }
    }
    else if (event.tool_name === MESSAGE_TOOL) recordResume(config, event);
    else if (event.tool_name === STOP_TOOL) recordTaskStop(config, event);
    else if (event.tool_name === HANDBACK_TOOL) recordHandback(config, event);
  },
  PostToolUseFailure: (config, event) => { if (isAgentTool(event) && event.tool_use_id) dropFailedLaunch(config, event); },
  // A start for an agent that already has a row is that agent resumed: it must not take a waiting launch (that belongs to
  // an agent about to start) and must not get a second row.
  // One that was told its key at its start is told it again: Claude Code adds the line only when the agent no longer has it (a compaction).
  SubagentStart: (config, event) => {
    if (!event.agent_id || !event.agent_type) return;
    if (!resume(config, event.agent_id)) recordStart(config, event);
    else if (rowOfAgent(readAgents(config), event.agent_id)?.keyAtStart) startKeyNote(event.agent_id);
  },
  SubagentStop: (config, event) => {
    if (!event.agent_id || !event.agent_type) return;
    // read before the row is closed: one this stop makes by itself would say that the agent began now. Its own failure must not leave the row open.
    try { noteTurnEnd(config, { beganAt: rowOfAgent(readAgents(config), event.agent_id)?.startedAt, model: event.model }); } catch (error) { logFailure(config, 'SubagentStop', error); }
    recordStop(config, event);
    retryTaskMoves(config);
  },
  StopFailure: (config, event) => {
    try { noteFailure(config, event); } catch (error) { logFailure(config, 'StopFailure', error); }
    if (event.agent_id && event.agent_type) recordFailure(config, event);
    else if (!event.agent_id && event.session_id) dropAsked(config.stateDir, event.session_id); // the main turn is over, with no Stop
  },
  Interrupt: recordInterrupt, // on every monitor this session has rows on (main)
};

// A refused state file is written once per run, however many steps met it.
const logFailure = (config, eventName, error) => (isRefused(error) ? sayRefused(error) : writeFailure(config, eventName, error));
const writeFailure = (config, eventName, error) => {
  if (!config) return;
  try {
    const logsDir = path.join(config.stateDir, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    appendStateText(path.join(logsDir, 'hooks.log'), `${new Date().toISOString()} ${eventName}: ${error && error.message}${subject}\n`, { waitMs: BUSY_WAIT_MS });
  } catch (e) {
    // on Windows a log held open by another program is common enough to say so; elsewhere, as before, nowhere left to report
    if (process.platform === 'win32') console.error(`AgentDesk: ${eventName} was not recorded${subject}, and its log cannot be written (${e.code || 'no code'})`);
  }
};

// 7 of the 10 s that hooks.json gives, counted from the start of this process: the rest is for the shell before it and for the log.
const LOCKS_MS = 7000;
let subject = ''; // whose event it is: a row that is missing is then found in the log
const main = async () => {
  waitForLocksUntil(Date.now() - Math.round(process.uptime() * 1000) + LOCKS_MS);
  let config = null;
  let eventName = '';
  onRefused((error) => writeFailure(config, eventName, error));
  try {
    const event = JSON.parse(readStdin() || '{}');
    // both are printed in the log: only as the plain words that Claude Code uses
    eventName = /^[A-Za-z]{1,40}$/.test(event.hook_event_name || '') ? String(event.hook_event_name) : 'unknown event';
    if (/^[\w-]{1,80}$/.test(event.agent_id || '')) subject = ` [agent ${event.agent_id}]`;
    const seen = process.argv[2] === 'seen';
    // whatever else fails: the wait this event ends is taken off the page (its own failure costs nothing more)
    if (!seen) { try { clearOn(event); } catch { /* the page drops it in time */ } }
    const handler = seen ? recordSeen : HANDLERS[eventName];
    if (!handler || (seen && !event.agent_id)) return;
    const left = eventName === 'SessionStart' && !event.agent_id ? leftBinding(event) : '';
    const options = { cwd: event.cwd || process.cwd(), env: process.env, forHook: true, session: event.session_id };
    try { config = loadConfigIfPresent(options); }
    catch (error) {
      if (!isBrokenConfig(error)) throw error;
      // (0.2.42) the file names the state folder, so hooks.log cannot be found: say it on stderr, and tell the session as it starts
      reportBrokenConfig('record-agent', eventName, error);
      if (eventName === 'SessionStart' && !event.agent_id) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: brokenConfigText(error) } }));
      return;
    }
    if (!config) { // not a monitored project
      if (left) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: left } }));
      return;
    }
    if (seen) { config = trailMonitor(config, event, options) || config; recordSeen(config, event); return; }
    if (eventName === 'Interrupt') { for (const monitor of [config, ...otherMonitors(config, options)]) recordInterrupt(monitor, event); return; }
    if (config.bound && eventName === 'PreToolUse') { // an agent is about to start: the janitor of the session's folder must know of it
      const folder = loadConfigIfPresent({ ...options, ignoreBinding: true });
      if (folder) noteFolder(event.session_id, folder.file);
    }
    config = monitorOf(config, event, options);
    await handler(config, event, left);
  } catch (error) { logFailure(config, eventName, error); }
};

if (require.main === module) main().finally(() => { process.exitCode = 0; });
