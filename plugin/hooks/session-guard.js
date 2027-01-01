#!/usr/bin/env node
// Claude Code hook: things the coordinator used to have to remember, checked by the harness instead: owner
// clicks that sit unseen after the button watcher expired, questions asked in chat with no card on the monitor, and background
// deploys and gates that do not show on the monitor.
//
//   UserPromptSubmit  writes the session's last prompt to the push guard's ledger in ~/.agentdesk (lib/push-guard.js: whether the owner
//                     typed it and which actions and branches it names, never its text);
//                     adds to the coordinator's context: the owner's clicks still pending in requests.jsonl, and a warning
//                     when no button watcher is alive (no heartbeat from the CLI's `watch`, streaming or --once, for 2 minutes,
//                     and no normal --once exit in the last 2 minutes; at every prompt of the coordinator session (TASK-703), at most
//                     once per 30 minutes in any other; not for a monitor that was stopped: no <state>/run/server.json and nothing
//                     listens); at the prompt that brings the watcher's own exit, in the exit grace too: for a task id noted at its
//                     start "read its output file, pick, re-arm it now"; for a background shell job (no agent report) whose description
//                     names "button watcher" or "watch --once", the plain "NOT running, re-arm it now", and
//                     (0.2.43) one line when <state>/logs/hooks.log has error lines this session was not told yet: how many,
//                     and the newest, masked and cut short (lib/hooks-log-health.js; each kind of error once, only new bytes are read).
//                     Two reminders about task statuses, once per task: To Do while an agent builds it, and In Progress with nobody on it
//                     for hours (lib/status-reminder.js).
//                     Tasks that are ready and that nobody started, again every 5 minutes (lib/ready-told.js). Off with "readyReminder": false.
//                     Work on the owner's Console credit that stopped by itself, with the reason: each stop once a session (lib/credit-stop.js).
//                     It also writes the time of the owner's message, never the text (lib/finished-since.js), and when this turn started.
//                     A prompt that Claude Code sends itself, with the result of a background task, closes that job's row.
//                     Before all of it, in the coordinator session only, its role lines (lib/coordinator-role.js); at an owner's prompt,
//                     the record in one short paragraph: tasks in progress, agents at work, the last gate, the credit
//                     (lib/state-claims.js; off with "coordinatorReminders": false); at every prompt of the coordinator the free agent
//                     places and what can start now (lib/places-line.js, TASK-633; same switch); and when the
//                     prompt brings a background agent's result, a reminder to look at it before the owner gets it (off with
//                     "coordinatorReminders": false; a foreground agent's comes from hooks/record-agent.js).
//   PreCompact        prints the same role lines as instructions to the summary, so that the session after a compaction keeps them.
//   PreToolUse        of Edit, Write or NotebookEdit by the coordinator session (through on-edit.sh): refused, except in the session's
//                     Claude memory folder and the plan files; the work goes to an agent with a TASK id. Off with "editGuard": false.
//                     The coordinator session: a started monitor, the project's own checkout, no agent_id (lib/coordinator-role.js).
//   Notification      Claude Code went on by itself after the plan's limit was reset: the limit is over (lib/plan-limit.js; Stop says it too)
//   Stop              blocks the end of the turn, once per thing, when
//                       - a click is still pending (each request id blocks once, ever); a click younger than
//                         FRESH_CLICK_MS is left to the watcher while one is alive or in its exit grace (it picks a
//                         click within seconds, so blocking on it only raced the watcher);
//                       - no button watcher is alive while the monitor server runs: in the coordinator session at every turn end
//                         (TASK-703), also in the exit grace when the heartbeat names this session (another session's just-ended
//                         watcher keeps its grace), unless Claude Code lists a watcher among the session's background tasks; in any
//                         other session at most once per 30 minutes and not in the grace; after a BLOCKED end once for that end, saying
//                         so; not in a turn that is only /agentdesk:status or /agentdesk:stop: the first only reads, the second turns it off);
//                       - the last message asks the owner a question (a line ending in ? or the Arabic question mark, or an
//                         AskUserQuestion call, or an ask in the host app's wrap-up box, mcp__ccd_turn__wrap_up "ask") and no card
//                         covers it (each question once; lib/question-cards.js cardCovers: same title, a quoted phrase in a
//                         card, the card's id, or "card" said next to it while an open card is under 12 hours old, 0.2.36).
//                         A card made in this turn covers it only when it is the turn's one new card and the message leaves one
//                         thing with the owner: a card about another matter does not silence a question.
//                         A question inside «…», "…", “…" or `…` does not count. (From 0.2.1 the wrap-up box did not count; the skill
//                         forbids it, and now the check agrees.)
//                     - the last message tells the owner to do a step by hand (a line starting with an imperative verb such as
//                       open / click / run / review / type or its Arabic equivalents, or a shell code block; lib/owner-steps.js) and
//                       no card was made in this turn or covers it (each step once). A message with the no-step marker, or
//                       "ownerSteps": false in .claude/monitor.json, is never flagged (0.2.32).
//                     - the last message leaves something with the owner in a statement: it waits on them ("TASK-7 needs your decision") or
//                       is offered ("if you'd like …"), and no card covers that one (lib/owner-asks.js, askCovered; each once, 0.2.51).
//                       Off with "ownerSteps": false, and silenced by the no-step marker.
//                     - an agent handed back, its task is still To Do or In Progress, and nothing was recorded since (no newer status, wait,
//                       card, dependency or live agent): one message for all such tasks, each hand-back once (lib/status-reminder.js
//                       staleHandbacks). Off with "coordinatorReminders": false.
//                     - a TASK agent the main session started handed back, and its result has not reached the owner: no feed line or card
//                       names the task since, and no last message of a turn did (lib/result-delivery.js; the page marks the task too).
//                       At most twice per hand-back; settled even at a Stop that goes on because of a Stop hook. Off with "resultGuard": false.
//                     - in the coordinator session, a line of the last message gives a task a state word (done, merged, passed, running,
//                       or the Arabic ones) that the record shows to be false (lib/state-claims.js; each once, any doubt is silence,
//                       TASK-539). Off with "coordinatorReminders": false.
//                     - (TASK-664) a click this session picked (or one picked with no session named, in the coordinator session) whose
//                       work ended: every task of it Done or merged on main after the click (tasks labelled decision-N or named on the
//                       card, or the task it was on); or no task does its work 30 minutes after the click. Asks to close each with a
//                       message; closes nothing. Each click at most twice per state (lib/pending-clicks.js pickedWaits). Off with
//                       "coordinatorReminders": false.
//                     - the last message leaves work for later ("the next step is …") and names no tracked item such as TASK-12 or #12 (each once, 0.2.51).
//                     - the coordinator's last message is not in the monitor's "language": fewer than a fifth (and fewer than 10) of its prose letters, with code, ids,
//                       paths, quotes and core terms taken out, and at least 30 of them (lib/reply-language.js). Asks for the same answer
//                       again in that language. Off with "replyLanguage": false; the same switch drops the language line under the role lines.
//                     - in the coordinator session, a task can start on a free agent place (also while other work runs), or a reviewed branch is
//                       ready for the gate while nothing of this project runs and no wait can still end: names the items, background waits that can never
//                       end (a pgrep -f loop that matches itself or another waiter) and recorded waits in a cycle, and the one next step
//                       (lib/idle-stop.js; the facts from the server's /api/schedule/stop-facts, the list «Ready now»). Never when paused,
//                       load in danger, no agent place, the plan's limit reached, the message leaves something with the owner or a card was
//                       made in this turn, a wake-up of the session's own (session_crons), or a fact cannot be read. The same situation at most twice a session. Off with
//                       "coordinatorReminders": false (TASK-549).
//                     Never when stop_hook_active is set (the turn already continues because of a Stop hook).
//   UserPromptSubmit, Stop, SessionEnd and PostToolUse(Bash, Monitor) of the main session also keep the page's «Now» line: the turn started,
//                     it waits for the owner, the session ended, and each background command as a wait until its notification
//                     (<state>/run/coordinator, lib/coordinator-now.js, TASK-702; the tool calls themselves come from hooks/on-agent-tool.sh).
//   PostToolUse(Bash, Monitor) a background shell (or a Monitor command, 0.2.2) running a long job (deploy, verify.js MAIN, bulk-approve, systemd-run) becomes a
//                     row on the monitor (lib/background-jobs.js); UserPromptSubmit closes it with the result, Stop when it no longer runs.
//                     One started by a subagent is noted in that agent's trail too, whatever it is (lib/agent-beat.js).
//   PostToolUse(monitor_decision_create, monitor_user_action_open) who made the card: another session's or an agent's is not this turn's own.
//   PostToolUse(monitor_request_close) by the coordinator session while no watcher is alive and the monitor runs: "re-arm it now", once
//                     for each time the watcher is gone (keyed on its last heartbeat record), not at every close (TASK-703).
//   PostToolUse(Bash) of `agentdesk.js watch` with run_in_background: its background task id, for the prompt that brings its exit (TASK-703).
//   PostToolUse(AskUserQuestion, wrap_up) the question asked, kept until the end of the turn for the check above (lib/asked-question.js).
//   SessionEnd        drops such a question, and marks the agents that were still at work as ended (lib/ended-agents.js).
//   PostToolUseFailure(Bash) what the failed command wrote is counted on the role line (lib/role-line.js), nothing more.
//   PostToolUse(Bash) a `git stash` by the main session in a repository with more than one worktree: a reminder that they share it, once a
//                     session (lib/shared-stash.js).
//                     "coordinatorReminders": false turns off this one, the task statuses and the hooks.log line.
//   PostToolUse       of Edit, Write or NotebookEdit by the main session (through on-edit.sh): when the file is project work, a
//                     reminder that the main session only coordinates, at most once per 30 minutes a session. Never blocks. Off with
//                     "dispatchReminder": false.
//
// In a session the user bound to another monitor (lib/session-binding.js) all of this is about that monitor, not the folder's.
// Only in projects with .claude/monitor.json, only in the main session. No reminder before the monitor has been started once (its
// server leaves <state>/action-token): there is no page yet to put a card on. AGENTDESK_SESSION_GUARD=0 turns the reminders off
// (job rows are still recorded). Silent when there is nothing to say; every failure goes to <state>/logs/hooks.log and the
// exit code is always 0.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { appendStateText, isRefused, onRefused, readStateJsonOr, readStateTextOr, sayRefused } = require('../monitor/lib/state-file');
const { loadConfigIfPresent, otherMonitors } = require('../monitor/lib/config');
const { isBrokenConfig, brokenConfigText, reportBrokenConfig } = require('../monitor/lib/config-broken');
const { cliCommand, shownPath } = require('../monitor/lib/cli-command');
const { updateJson } = require('../monitor/lib/safe-write');
const { verdictLine } = require('../monitor/lib/watch-verdict');
const { askIssued } = require('../monitor/lib/issued-check');
const { watcherStatus, watcherMissing, lastSeenAt } = require('../monitor/lib/watcher-heartbeat');
const { cardCovers, askCovered, cardsOf, newCardIds, sharesWord } = require('../monitor/lib/question-cards');
const { recordJob, settleJobs, noteGoneJobs, taskIdOf, workingJobs, startsInBackground } = require('../monitor/lib/background-jobs');
const coordinatorNow = require('../monitor/lib/coordinator-now');
const { taskNotifications } = require('../monitor/lib/task-notes');
const { addBeat, has, runningTasks } = require('../monitor/lib/agent-beat');
const { noteAsked, readAsked, dropAsked } = require('../monitor/lib/asked-question');
const { noteRunningAgents, noteMissingAgents, noteSessionEnd } = require('../monitor/lib/ended-agents');
const { adoptListed } = require('../monitor/lib/adopt-agents');
const { redact } = require('../monitor/lib/redact');
const { readCredit } = require('../monitor/lib/credit-spend');
const { stopOf, stopText, stopKey } = require('../monitor/lib/credit-stop');
const { isCreditChange, creditChangeText, foldChanges } = require('../monitor/lib/credit-changes');
const { ownerStepLineOf } = require('../monitor/lib/owner-steps');
const { unrecordedWorkOf } = require('../monitor/lib/owner-asks');
const { EDIT_TOOLS, directEditOf } = require('../monitor/lib/direct-edit');
const { newHookErrors, hookErrorsText } = require('../monitor/lib/hooks-log-health');
const { statusMismatches, staleHandbacks, handbackText, behindText, idleText } = require('../monitor/lib/status-reminder');
const { stashSharers, stashText } = require('../monitor/lib/shared-stash');
const { noteResumed, noteTurnEnd } = require('../monitor/lib/plan-limit');
const { noteOwnerMessage } = require('../monitor/lib/finished-since');
const { settleResults, resultText } = require('../monitor/lib/result-delivery');
const { tellReady, readyText } = require('../monitor/lib/ready-told');
const { olderPluginNote } = require('../monitor/lib/server-version');
const { deadPageNote } = require('../monitor/lib/page-health');
const { compactInstructions, editRefusalOf, isCoordinatorSession, HANDBACK_REMINDER } = require('../monitor/lib/coordinator-role');
const { clearOn } = require('../monitor/lib/permission-wait');
const { roleWithLanguage, compactLanguageNote, isOn: replyLanguageOn, languageOf, offLanguage, offLanguageText } = require('../monitor/lib/reply-language');
const { noteSession, noteOwnWork } = require('../monitor/lib/role-line');
const { SERVER_CHECK_MS, NO_WATCHER_NEEDED, latestRequests, pendingRequests, pickedWaits, pickedText, describePending, leftToWatcher, pendingText, watcherText, watcherStopText, watcherExitText, watcherAfterCloseText, serverListening, monitorExpected } = require('../monitor/lib/pending-clicks');
const { turnFacts, askedText, thingCount, questionText, stepText, asksText, laterText } = require('../monitor/lib/turn-analysis');
const { idleStopOf, idleStopText, keyOf: idleKeyOf, MAX_REFUSALS: MAX_IDLE_REFUSALS } = require('../monitor/lib/idle-stop');
const { askStopFacts, readOrMissing, isPlanReached, modelLimitNote, tasksAtWork, placesLine } = require('../monitor/lib/places-line');
const { isRootOf } = require('../monitor/lib/checkouts');
const { snapshotOf, falseClaims, claimsText } = require('../monitor/lib/state-claims');

const NUDGE_EVERY_MS = 30 * 60 * 1000;
const KEEP_NUDGES_MS = 14 * 24 * 3600 * 1000;
const KEEP_QUESTIONS = 30;

const readStdin = () => { try { return fs.readFileSync(0).toString('utf8'); } catch { return ''; } };

const ASK_TOOL = /^AskUserQuestion$/;
const WRAP_UP_TOOL = /(?:^|__)wrap_up$/;

// Said once under whatever blocked: the owner has already read the answer.
const mattersText = (said, cards) => `A card of this turn says your message leaves ${said} things with the owner, but ${cards === 1 ? 'only one card stands' : `only ${cards} cards stand`} for them (this turn's own cards, and open cards the message names by id or title). The owner follows the monitor, not the chat: open a card for each thing still missing, or name its open card by id, then end the turn with one line. If the number on the card was wrong, just end the turn.`;
const NO_REPEAT = 'Do not repeat your whole answer after this: one line is enough.';

const dispatchText = (file) => `You edited a project file yourself (${shownPath(file)}). In a project with an AgentDesk monitor the main session coordinates: give code, tests, docs, investigations, mockups, evaluations, comparisons and small pictures to a subagent whose description starts with TASK-n. Only subagents are recorded, so while you do the work the monitor looks idle. Nothing was blocked here (the edit border is off, or this session is not the coordinator); if the owner wants this done here, go on.`;

// ---- loop guard: what was already said -----------------------------------------------------------------------------------
const nudgesFile = (config) => path.join(config.stateDir, 'hook-nudges.json');
const hashOf = (text) => crypto.createHash('sha1').update(String(text)).digest('hex').slice(0, 16);

const takeNudges = (config, sessionId, wanted) => {
  const given = { requests: [], watcher: false, questions: [], step: false, asks: [], claims: [], later: false, missing: false };
  const nowMs = Date.now();
  updateJson(nudgesFile(config), (nudges) => {
    nudges.requests = nudges.requests || {};
    nudges.sessions = nudges.sessions || {};
    for (const [id, at] of Object.entries(nudges.requests)) if (nowMs - Date.parse(at) > KEEP_NUDGES_MS) delete nudges.requests[id];
    for (const [sid, record] of Object.entries(nudges.sessions)) if (nowMs - Date.parse(record.at || 0) > KEEP_NUDGES_MS) delete nudges.sessions[sid];
    const session = nudges.sessions[sessionId] || { questions: [] };
    const at = new Date(nowMs).toISOString();
    for (const id of wanted.requests) if (!nudges.requests[id]) { nudges.requests[id] = at; given.requests.push(id); }
    // TASK-703: the coordinator's every turn end (no 30 minutes, whose ever the last watcher was); a BLOCKED end once per end; any other
    // session at most every 30 minutes
    if (wanted.watcher && wanted.watcher.blockedKey) { if (session.watcherBlocked !== wanted.watcher.blockedKey) { session.watcherBlocked = wanted.watcher.blockedKey; given.watcher = true; } }
    else if (wanted.watcher && (wanted.watcher.everyTurn || nowMs - Date.parse(session.watcherAt || 0) > NUDGE_EVERY_MS)) { session.watcherAt = at; given.watcher = true; }
    for (const question of wanted.questions) {
      const key = hashOf(question);
      if (!session.questions.includes(key)) { session.questions = [...session.questions, key].slice(-KEEP_QUESTIONS); given.questions.push(question); }
    }
    if (wanted.step) { // shares the per-session list of already-nudged texts with questions; the "step:" prefix keeps the hashes apart
      const key = hashOf(`step:${wanted.step}`);
      if (!session.questions.includes(key)) { session.questions = [...session.questions, key].slice(-KEEP_QUESTIONS); given.step = true; }
    }
    for (const ask of wanted.asks) {
      const key = hashOf(`ask:${ask.text}`);
      if (!session.questions.includes(key)) { session.questions = [...session.questions, key].slice(-KEEP_QUESTIONS); given.asks.push(ask); }
    }
    for (const claim of wanted.claims) {
      const key = hashOf(`claim:${claim.id} ${claim.state} ${claim.record}`);
      if (!session.questions.includes(key)) { session.questions = [...session.questions, key].slice(-KEEP_QUESTIONS); given.claims.push(claim); }
    }
    if (wanted.later) {
      const key = hashOf(`later:${wanted.later}`);
      if (!session.questions.includes(key)) { session.questions = [...session.questions, key].slice(-KEEP_QUESTIONS); given.later = true; }
    }
    if (wanted.missing) {
      const key = hashOf(`missing:${wanted.missing}`);
      if (!session.questions.includes(key)) { session.questions = [...session.questions, key].slice(-KEEP_QUESTIONS); given.missing = true; }
    }
    nudges.sessions[sessionId] = { ...session, at };
  }, {}, { onCorrupt: 'reset' });
  return given;
};

// Once per 30 minutes a session, for the time kept in the given field: watcherPromptAt (the prompt path's watcher warning; the Stop
// path has its own in takeNudges) or dispatchAt (the reminder to dispatch).
const takeTimedNudge = (config, sessionId, field) => {
  let given = false;
  const nowMs = Date.now();
  const last = ((readStateJsonOr(nudgesFile(config), {}).sessions || {})[sessionId] || {})[field];
  if (nowMs - Date.parse(last || 0) <= NUDGE_EVERY_MS) return false; // said recently: no lock, no write
  updateJson(nudgesFile(config), (nudges) => {
    nudges.sessions = nudges.sessions || {};
    const session = nudges.sessions[sessionId] || { questions: [] };
    if (nowMs - Date.parse(session[field] || 0) > NUDGE_EVERY_MS) { session[field] = new Date(nowMs).toISOString(); given = true; }
    nudges.sessions[sessionId] = { ...session, at: new Date(nowMs).toISOString() };
  }, {}, { onCorrupt: 'reset' });
  return given;
};

// Once per task, whatever the session: the ones not said yet. A task that left the status starts afresh.
const takeStatusNudges = (config, { behind, idle, tasks }) => {
  const wanted = [...behind.map((id) => `behind:${id}`), ...idle.map((id) => `idle:${id}`)];
  const isOver = (key) => { const [kind, id] = key.split(':'); return tasks.get(id)?.status !== (kind === 'behind' ? 'To Do' : 'In Progress'); };
  const said = Object.keys(readStateJsonOr(nudgesFile(config), {}).statuses || {});
  if (!said.some(isOver) && wanted.every((key) => said.includes(key))) return { behind: [], idle: [] }; // nothing to change: no lock, no write
  const given = new Set();
  updateJson(nudgesFile(config), (nudges) => {
    nudges.statuses = nudges.statuses || {};
    for (const key of Object.keys(nudges.statuses)) if (isOver(key)) delete nudges.statuses[key];
    for (const key of wanted) if (!nudges.statuses[key]) { nudges.statuses[key] = new Date().toISOString(); given.add(key); }
  }, {}, { onCorrupt: 'reset' });
  return { behind: behind.filter((id) => given.has(`behind:${id}`)), idle: idle.filter((id) => given.has(`idle:${id}`)) };
};
const statusTexts = (config, sessionId) => {
  const { behind, idle } = takeStatusNudges(config, statusMismatches(config, sessionId));
  return [...(behind.length ? [behindText(behind)] : []), ...(idle.length ? [idleText(idle)] : [])];
};

// A background shell the session still waits on (`gh run watch`), recorded as a job or not. The button watcher always runs: not one.
const { BUTTON_WATCHER } = coordinatorNow;
const stillWaits = (event) => (runningTasks(event) || []).some((task) => !BUTTON_WATCHER.test(String(task.command || '')));
// TASK-703: a button watcher this session runs in the background, as Claude Code lists it at a Stop: alive even before its first heartbeat.
const watcherListed = (event) => (runningTasks(event) || []).some((task) => BUTTON_WATCHER.test(String(task.command || '')));

// TASK-703: the background task ids of the watchers this session started (PostToolUse of Bash run_in_background), so that the prompt that
// brings one's exit can be told. The last KEEP_WATCHER_TASKS are kept.
const KEEP_WATCHER_TASKS = 10;
const noteWatcherTask = (config, event) => {
  const command = String((event.tool_input || {}).command || '');
  const taskId = taskIdOf(event.tool_response);
  if (event.agent_id || event.tool_name !== 'Bash' || !startsInBackground(event) || !BUTTON_WATCHER.test(command) || !taskId) return;
  updateJson(nudgesFile(config), (nudges) => {
    nudges.sessions = nudges.sessions || {};
    const session = nudges.sessions[event.session_id || 'session'] || { questions: [] };
    const watcherTasks = [...(Array.isArray(session.watcherTasks) ? session.watcherTasks : []).filter((id) => id !== taskId), taskId].slice(-KEEP_WATCHER_TASKS);
    nudges.sessions[event.session_id || 'session'] = { ...session, watcherTasks, at: new Date().toISOString() };
  }, {}, { onCorrupt: 'reset' });
};
// The prompt brings the exit of a watcher: 'noted' for one whose task id was noted above (its output file holds the batch), 'named' for a
// background shell job (never an agent's report) whose own description names it (in English: the plugin holds no Arabic outside its
// dictionary), '' otherwise.
const WATCHER_WORDS = /\bbutton watcher\b|\bwatch --once\b/i;
const watcherExitOf = (config, sessionId, prompt) => {
  const notes = [...taskNotifications(prompt).values()];
  if (!notes.length) return '';
  const noted = ((readStateJsonOr(nudgesFile(config), {}).sessions || {})[sessionId] || {}).watcherTasks;
  const known = new Set(Array.isArray(noted) ? noted : []);
  if (notes.some((note) => known.has(note.taskId))) return 'noted';
  return !agentResultIn(prompt) && notes.some((note) => note.shell && WATCHER_WORDS.test(note.description || '')) ? 'named' : '';
};

// The question after hand-backs (lib/status-reminder.js): each hand-back once. A task asked about here is not said again as idle.
const handbackAsk = (config, sessionId, turnAt) => {
  const stale = staleHandbacks(config, sessionId, { turnAt: Date.parse(turnAt || '') || 0, asked: readStateJsonOr(nudgesFile(config), {}).handbacks });
  if (!stale.length) return '';
  const given = [];
  updateJson(nudgesFile(config), (nudges) => {
    const nowMs = Date.now();
    const at = new Date(nowMs).toISOString();
    nudges.handbacks = nudges.handbacks || {};
    for (const [key, saidAt] of Object.entries(nudges.handbacks)) if (nowMs - Date.parse(saidAt) > KEEP_NUDGES_MS) delete nudges.handbacks[key];
    for (const one of stale) {
      if (nudges.handbacks[one.key]) continue;
      nudges.handbacks[one.key] = at;
      if (one.status === 'In Progress') nudges.statuses = { ...nudges.statuses, [`idle:${one.id}`]: at };
      given.push(one);
    }
  }, {}, { onCorrupt: 'reset' });
  return given.length ? handbackText(given, cliCommand('wait TASK-n --on task:TASK-m|release|checks|review|time:<ISO>|owner|other --why "..."')) : '';
};

// Results of TASK agents that have not reached the owner (lib/result-delivery.js). Settled at every Stop of the main session, also one
// that goes on because of a Stop hook (its message may be the one that names the task); asked about only when this Stop may block,
// at most MAX_ASKS times per hand-back. Kept apart from the other Stop checks, so that others can sit beside it.
const resultAsk = (config, sessionId, event, mayAsk) => {
  if (!config.resultGuard.enabled) return '';
  const message = typeof event.last_assistant_message === 'string' ? event.last_assistant_message : '';
  const asked = settleResults(config, sessionId, { message, ask: mayAsk });
  return asked.length ? resultText(asked) : '';
};

// Clicks this session picked whose work ended, or that no task does after 30 minutes (lib/pending-clicks.js, TASK-664): named so the
// coordinator closes each with a message. Each click at most MAX_PICKED_ASKS times in each of the two states, whatever the session.
// Closes nothing. Off with "coordinatorReminders": false, and not in a quiet turn.
const MAX_PICKED_ASKS = 2;
const takePickedNudges = (config, waits) => {
  if (!waits.length) return [];
  const given = [];
  updateJson(nudgesFile(config), (nudges) => {
    const nowMs = Date.now();
    nudges.picked = nudges.picked && typeof nudges.picked === 'object' ? nudges.picked : {};
    for (const [key, record] of Object.entries(nudges.picked)) if (nowMs - Date.parse((record && record.at) || 0) > KEEP_NUDGES_MS) delete nudges.picked[key];
    for (const wait of waits) {
      const key = `${wait.request.id}:${wait.state}`;
      const count = Number((nudges.picked[key] || {}).count) || 0;
      if (count >= MAX_PICKED_ASKS) continue;
      nudges.picked[key] = { count: count + 1, at: new Date(nowMs).toISOString() };
      given.push(wait);
    }
  }, {}, { onCorrupt: 'reset' });
  return given;
};
const pickedAsk = (config, event, turn) => {
  if (!config.coordinatorReminders.enabled || turn.quiet) return '';
  const waits = pickedWaits(config, event.session_id || 'session', { isCoordinator: isCoordinatorSession(config, event) });
  const given = takePickedNudges(config, waits);
  return given.length ? pickedText(given) : '';
};

// Work ready at the end of a turn (lib/idle-stop.js, TASK-549, TASK-633): the server's list «Ready now» as fields, from this project's
// monitor only. Whatever cannot be read (no server, another project's, an old server, a broken file) never blocks.
// The same situation (the same items, waits and cycles) is refused at most MAX_IDLE_REFUSALS times a session; another one starts afresh.
const KEEP_IDLE_KEYS = 30;
const takeIdleNudge = (config, sessionId, key) => {
  let given = false;
  updateJson(nudgesFile(config), (nudges) => {
    nudges.sessions = nudges.sessions || {};
    const session = nudges.sessions[sessionId] || { questions: [] };
    // one count for each situation, so that two that take turns do not start each other afresh; the last KEEP_IDLE_KEYS are kept
    const counts = session.idleStop && session.idleStop.counts && typeof session.idleStop.counts === 'object' ? { ...session.idleStop.counts } : {};
    const before = Number(counts[key]) || 0;
    given = before < MAX_IDLE_REFUSALS;
    delete counts[key];
    counts[key] = before + (given ? 1 : 0);
    const kept = Object.fromEntries(Object.entries(counts).slice(-KEEP_IDLE_KEYS));
    nudges.sessions[sessionId] = { ...session, idleStop: { counts: kept }, at: new Date().toISOString() };
  }, {}, { onCorrupt: 'reset' });
  return given;
};
const idleAsk = async (config, event, ownerPending) => {
  const background = runningTasks(event);
  if (!background || ownerPending) return ''; // an older Claude Code does not say what still runs
  // a wake-up the session set itself (ScheduleWakeup, CronCreate, /loop) brings the coordinator back: a wait that can still end
  if (Array.isArray(event.session_crons) && event.session_crons.length) return '';
  const running = background.filter((task) => !BUTTON_WATCHER.test(String(task.command || '')));
  if (isPlanReached(config.stateDir)) return '';
  const rows = readOrMissing(path.join(config.stateDir, 'agents.json'), {});
  if (!rows || typeof rows !== 'object') return '';
  const facts = await askStopFacts(config.port);
  if (!facts || !isRootOf(facts.root, config.root)) return '';
  const byName = new Map(Object.entries(rows).map(([key, row]) => [String((row && row.id) || key), row || {}]));
  const result = idleStopOf({
    facts, background: running,
    agentIdOf: (name) => (byName.get(String(name)) || {}).agentId || '', jobs: workingJobs(rows), onIt: tasksAtWork(rows), autoGate: Boolean(config.autoGate && config.autoGate.enabled),
  });
  if (!result || !takeIdleNudge(config, event.session_id || 'session', idleKeyOf(result))) return '';
  return [idleStopText(result, cliCommand), modelLimitNote(config.stateDir)].filter(Boolean).join('\n');
};

// The current turn of a session, in its record: { at: when its prompt came, quiet: only /agentdesk:status or stop }. The prompt opens it.
const updateTurn = (config, sessionId, turn) => updateJson(nudgesFile(config), (nudges) => {
  nudges.sessions = nudges.sessions || {};
  const session = nudges.sessions[sessionId] || { questions: [] };
  nudges.sessions[sessionId] = { ...session, turn, at: new Date().toISOString() };
}, {}, { onCorrupt: 'reset' });
const turnOf = (config, sessionId) => ((readStateJsonOr(nudgesFile(config), {}).sessions || {})[sessionId] || {}).turn || {};
// A question asked with a tool: masked and cut short, in a file of its own.
const MAX_ASKED = 500;
const keepAsked = (config, event) => {
  const said = redact(askedText(event.tool_input || {}), { prose: true }).trim().slice(0, MAX_ASKED);
  noteAsked(config.stateDir, event.session_id, WRAP_UP_TOOL.test(event.tool_name) ? { wrapUp: said } : { asked: said || 'a question to the owner' });
};

// On every monitor of the session: it may have been bound to another one since it asked.
const dropAskedOf = (config, event) => { for (const monitor of [config, ...othersOf(config, event)]) dropAsked(monitor.stateDir, event.session_id); };

// True the first time in a session, for a thing that is said only once in it; with a key, once for each.
const takeSessionNudge = (config, sessionId, field, key = '') => {
  let given = false;
  updateJson(nudgesFile(config), (nudges) => {
    nudges.sessions = nudges.sessions || {};
    const session = nudges.sessions[sessionId] || { questions: [] };
    given = key ? session[field] !== key : !session[field];
    const at = new Date().toISOString();
    nudges.sessions[sessionId] = { ...session, [field]: key || session[field] || at, at };
  }, {}, { onCorrupt: 'reset' });
  return given;
};

// Who made a card with the monitor's tools: a session's main thread ("s1") or one of its agents ("s1/a1"). A card made by
// another one is not this turn's own; one made some other way has no record and counts as before.
const CARD_TOOL = /(?:^|__)monitor_(?:decision_create|user_action_open)$/;
const cardIdOf = (event) => (/decision_create$/.test(event.tool_name)
  ? (/decision-\d+/.exec(JSON.stringify(event.tool_response || '')) || [])[0]
  : String((event.tool_input || {}).id || ''));
// TASK-523: "matters" is the coordinator's own count of the things its final message leaves with the owner, this card included.
// Kept only from a session's main thread, and only a whole number from 1 to 20; anything else is as if it were left out.
const MAX_MATTERS = 20;
const mattersOf = (event) => {
  const matters = (event.tool_input || {}).matters;
  return !event.agent_id && Number.isInteger(matters) && matters >= 1 && matters <= MAX_MATTERS ? matters : 0;
};
const noteCardMaker = (config, event) => {
  const id = cardIdOf(event);
  if (!id) return;
  const by = [event.session_id || 'session', event.agent_id].filter(Boolean).join('/');
  const matters = mattersOf(event);
  updateJson(nudgesFile(config), (nudges) => {
    const nowMs = Date.now();
    nudges.cards = nudges.cards || {};
    for (const [key, record] of Object.entries(nudges.cards)) if (nowMs - Date.parse(record.at || 0) > KEEP_NUDGES_MS) delete nudges.cards[key];
    const record = { by: [...new Set([...((nudges.cards[id] || {}).by || []), by])], at: new Date(nowMs).toISOString() };
    nudges.cards[id] = matters ? { ...record, matters, mattersBy: event.session_id || 'session', mattersAt: record.at } : record;
  }, {}, { onCorrupt: 'reset' });
};
// The cards made by another session or by an agent only: none of them is this turn's own.
const othersCards = (config, sessionId) => new Set(Object.entries(readStateJsonOr(nudgesFile(config), {}).cards || {})
  .filter(([, record]) => !record.by.includes(sessionId)).map(([id]) => id));
// TASK-523: the most things a card of this turn, made by this session's main thread, said the message leaves with the owner (0: none
// said), against the cards that stand for them: this turn's own new cards, and any other card the message names by id or title (one
// an agent or another session opened in this turn included). Only a number given on a card call of this turn counts: a card opened
// again some other way keeps no number from an earlier turn. No word of the message is weighed, so a line misjudged can only stay silent.
const statedMatters = (config, sessionId, newIds, sinceMs) => {
  const records = readStateJsonOr(nudgesFile(config), {}).cards || {};
  return Math.max(0, ...newIds.map((id) => records[id])
    .filter((record) => record && record.mattersBy === sessionId && Number.isInteger(record.matters) && Date.parse(record.mattersAt || '') >= sinceMs)
    .map((record) => record.matters));
};
const tokenIn = (message, token) => new RegExp(`(?:^|[^\\p{L}\\p{N}_-])${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_-])`, 'iu').test(message);
// A card named by its id, by the number of a decision-N alone ("see 230"), or by its whole title.
const namesCard = (message, card) => tokenIn(message, card.id)
  || (/^decision-\d+$/i.test(card.id) && tokenIn(message, card.id.replace(/^decision-/i, '')))
  || (card.title.length >= 3 && message.includes(card.title));
const missingCards = (config, sessionId, { cards, newIds, notOwn, message, sinceMs }) => {
  const said = statedMatters(config, sessionId, newIds, sinceMs);
  if (said < 2) return '';
  const isMade = (card) => newIds.includes(card.id) && !notOwn.has(card.id);
  const made = cards.filter(isMade).length;
  const named = cards.filter((card) => !isMade(card) && card.id && namesCard(message, card)).length;
  return made + named < said ? `${said}:${made + named}:${newIds.join(',')}` : '';
};

// The new cards that may stand for the one thing of this turn: its own, or, when it made none, another's that shares a word with it.
const standingCards = (cards, notOwn, things) => {
  const own = cards.filter((card) => !notOwn.has(card.id));
  return own.length ? own : cards.filter((card) => sharesWord(things, card.title));
};
// The host's box often rewords the question of the message. With one new card of its own, the box is a second question only when
// it shares no meaningful word with that question or with the card's title.
const withoutReworded = (questions, card) => {
  const [first, box] = questions;
  return card && box && sharesWord(box.text, `${first.text}\n${card.title}`) ? [first] : questions;
};

// Work on the owner's Console credit that stopped by itself: each stop once a session.
const creditStopNote = (config, sessionId) => {
  const record = readCredit(config.root);
  const reason = stopOf(record);
  if (!reason || !takeSessionNudge(config, sessionId, 'creditStop', stopKey(record, reason))) return '';
  return `AgentDesk: ${stopText(reason)}.`;
};

// The owner's changes of the credit's settings that no watcher printed: once a session, and only what the server says it wrote itself.
const CHANGES_WITHIN_MS = 24 * 60 * 60 * 1000; // where no watcher ever ran
const MAX_CHANGES_ASKED = 100;
const creditChangesNote = async (config, sessionId, watcher) => {
  if (!watcherMissing(watcher)) return '';
  const toldMs = Date.parse(readStateJsonOr(nudgesFile(config), {}).sessions?.[sessionId]?.creditChanges || '') || 0;
  const since = Math.max(lastSeenAt(config.stateDir) ?? Date.now() - CHANGES_WITHIN_MS, toldMs);
  const rows = latestRequests(config).filter((row) => isCreditChange(row.type) && row.status === 'done' && !row.reopened && Date.parse(row.createdAt) > since).slice(-MAX_CHANGES_ASKED);
  if (!rows.length) return '';
  const check = await askIssued(config.port, rows.map((row) => row.id).filter((id) => /^[0-9a-f]{8,32}$/.test(id)), SERVER_CHECK_MS);
  if (check.unreachable) return ''; // the next prompt asks again
  const issued = rows.filter((row) => verdictLine('DONE', row, check).startsWith('DONE ')).map((row) => ({ ...row, ...check.requests[row.id] }));
  const lines = foldChanges(issued).map(creditChangeText).filter(Boolean);
  if (!lines.length || !takeSessionNudge(config, sessionId, 'creditChanges', issued.at(-1).createdAt)) return '';
  return `AgentDesk: the owner changed the settings of Console credit on the page (done already, nothing to close):\n${lines.map((line) => `  ${line}`).join('\n')}`;
};

const whereOf = (event) => ({ cwd: event.cwd || process.cwd(), env: process.env, forHook: true, session: event.session_id });
const othersOf = (config, event) => otherMonitors(config, whereOf(event));

// ---- events --------------------------------------------------------------------------------------------------------------
const started = (config) => fs.existsSync(path.join(config.stateDir, 'action-token'));
const guardOn = (config) => process.env.AGENTDESK_SESSION_GUARD !== '0' && started(config);
const say = (output) => process.stdout.write(JSON.stringify(output));

// Background jobs that have ended: closed on the monitor. A session bound to another monitor also closes what it had started on the one before.
const settleReportedJobs = (config, event) => {
  const results = taskNotifications(event.prompt);
  for (const monitor of [config, ...othersOf(config, event)]) settleJobs(monitor, results);
};
// At the end of a turn: what no longer runs. Claude Code before 2.1.145 names no running tasks: then a job without a result closes after 12 hours.
const settleGoneJobs = (config, event) => {
  const running = runningTasks(event);
  const listed = new Set((running || []).map((task) => String(task.id)));
  for (const monitor of [config, ...othersOf(config, event)]) {
    const jobs = workingJobs(readStateJsonOr(path.join(monitor.stateDir, 'agents.json'), {}), event.session_id);
    if (!jobs.length) continue;
    settleJobs(monitor);
    if (running) noteGoneJobs(monitor, jobs.map((row) => row.agentId).filter((id) => id && !listed.has(id)));
  }
};

// The «Now» line of the page (lib/coordinator-now.js, TASK-702): the main session's turns and background waits. Never costs the hook more.
// The coordinator session's only: no other session of the project (a worktree's, a second window) takes over the line.
const nowNote = (config, event, note) => { if (started(config) && isCoordinatorSession(config, event)) roleNote(config, event.hook_event_name, note); };

// A prompt that brings a background agent's result: a <task-notification> block with the agent's report in <result> (a shell job's has none).
const agentResultIn = (prompt) => taskNotifications(prompt).size > 0 && String(prompt || '').includes('<result>');

const onUserPromptSubmit = async (config, event) => {
  const sessionId = event.session_id || 'session';
  const command = String(event.prompt || '').trim().split(/\s/)[0];
  dropAskedOf(config, event); // left by a turn that was cut off
  settleReportedJobs(config, event);
  nowNote(config, event, () => { coordinatorNow.noteTurnStart(config, sessionId); coordinatorNow.settleWaits(config, sessionId, taskNotifications(event.prompt).keys()); });
  // Its own failure must not take the reminders below with it.
  try { updateTurn(config, sessionId, { at: new Date().toISOString(), ...(NO_WATCHER_NEEDED.test(command) ? { quiet: true } : {}) }); } catch (error) { logFailure(config, 'UserPromptSubmit', error); }
  // Its own failure must not take the reminders below with it.
  try { noteOwnerMessage(config, event.prompt); } catch (error) { logFailure(config, 'UserPromptSubmit', error); }
  roleNote(config, 'UserPromptSubmit', () => noteSession(config, event));
  const parts = isCoordinatorSession(config, event) ? [roleWithLanguage(config)] : [];
  if (!guardOn(config)) return;
  // The owner's prompts only, not the ones that bring a background result. Its own failure must not take the reminders with it.
  let snapshot = '';
  try { if (parts.length && config.coordinatorReminders.enabled && !taskNotifications(event.prompt).size) { snapshot = snapshotOf(config); if (snapshot) parts.push(snapshot); } } catch (error) { logFailure(config, 'UserPromptSubmit', error); }
  // Free places, with every prompt of the coordinator, a hand-back's too. The credit's places are left out when the record above gives them.
  try { if (parts.length && config.coordinatorReminders.enabled && !NO_WATCHER_NEEDED.test(command)) { const places = await placesLine(config, { isCreditSaid: /places free/.test(snapshot) }); if (places) parts.push(places); } } catch (error) { logFailure(config, 'UserPromptSubmit', error); }
  // Its own failure must not take the reminders with it.
  try { const pending = pendingRequests(config); if (pending.length) parts.push(pendingText(await describePending(config, pending), pending.length)); } catch (error) { logFailure(config, 'UserPromptSubmit', error); }
  let watcher = null;
  // Its own failure must not take the reminders with it.
  try {
    watcher = watcherStatus(config.stateDir);
    // TASK-703: the coordinator is told at every prompt past the exit grace (no 30 minutes), and at the prompt that brings the watcher's
    // own exit, in its grace too; any other session at most every 30 minutes, as before.
    const exit = watcher.alive ? '' : watcherExitOf(config, sessionId, event.prompt);
    const coordinator = isCoordinatorSession(config, event);
    if ((exit || watcherMissing(watcher)) && !NO_WATCHER_NEEDED.test(command) && await monitorExpected(config) && (coordinator || takeTimedNudge(config, sessionId, 'watcherPromptAt'))) parts.push(exit === 'noted' ? watcherExitText(watcher) : watcherText(watcher));
  } catch (error) { logFailure(config, 'UserPromptSubmit', error); }
  // Its own failure must not take the reminders with it.
  try { const older = await olderPluginNote(config, event.session_id || 'session'); if (older) parts.push(older); } catch (error) { logFailure(config, 'UserPromptSubmit', error); }
  // Its own failure must not take the reminders with it.
  try { const dead = await deadPageNote(config, event.session_id || 'session'); if (dead) parts.push(dead); } catch (error) { logFailure(config, 'UserPromptSubmit', error); }
  // Its own failure must not take the reminders with it.
  try { const stop = creditStopNote(config, sessionId); if (stop) parts.push(stop); } catch (error) { logFailure(config, 'UserPromptSubmit', error); }
  // Its own failure must not take the reminders with it.
  try { const changes = watcher ? await creditChangesNote(config, sessionId, watcher) : ''; if (changes) parts.push(changes); } catch (error) { logFailure(config, 'UserPromptSubmit', error); }
  // Its own failure must not take the reminders with it.
  try { if (config.readyReminder.enabled && !NO_WATCHER_NEEDED.test(command) && isCoordinatorSession(config, event)) { const ready = await tellReady(config.stateDir, config.port); if (ready.length) parts.push(`AgentDesk: ${readyText(ready)}`); } } catch (error) { logFailure(config, 'UserPromptSubmit', error); }
  if (config.coordinatorReminders.enabled) {
    // Its own failure must not take the reminders below with it.
    try { if (isCoordinatorSession(config, event) && agentResultIn(event.prompt)) parts.push(HANDBACK_REMINDER); } catch (error) { logFailure(config, 'UserPromptSubmit', error); }
    // Its own failure must not take the reminders above with it.
    try { const hookErrors = newHookErrors(config, event.session_id || 'session', { nudgesFile: nudgesFile(config) }); if (hookErrors.count) parts.push(hookErrorsText(config, hookErrors)); } catch (error) { logFailure(config, 'UserPromptSubmit', error); }
    // Its own failure must not take the reminders above with it.
    try { parts.push(...statusTexts(config, event.session_id || 'session')); } catch (error) { logFailure(config, 'UserPromptSubmit', error); }
  }
  if (parts.length) say({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: parts.join('\n\n') } });
};

// The last message in another language than the monitor's (lib/reply-language.js): asked once to be written again. Only in the coordinator
// session, which is told the language; only at a Stop that may block, so never twice in a turn, and not in a quiet turn (only
// /agentdesk:status or stop). Kept apart from the other Stop checks.
const languageAsk = (config, event) => {
  if (!replyLanguageOn(config) || !isCoordinatorSession(config, event)) return '';
  const language = languageOf(config);
  return offLanguage(event.last_assistant_message, language) ? offLanguageText(language) : '';
};

const onStop = async (config, event) => {
  const sessionId = event.session_id || 'session';
  const turn = { ...turnOf(config, sessionId), ...readAsked(config.stateDir, event.session_id) };
  dropAskedOf(config, event);
  // Its own failure must not take the reminders below with it.
  try { noteTurnEnd(config, { beganAt: turn.at, model: event.model }); } catch (error) { logFailure(config, 'Stop', error); }
  // Its own failure must not take the marks and reminders below with it.
  try { settleGoneJobs(config, event); } catch (error) { logFailure(config, 'Stop', error); }
  nowNote(config, event, () => coordinatorNow.noteTurnEnd(config, sessionId, runningTasks(event)));
  // Its own failure must not take the marks below with it.
  try { adoptListed(config, event); } catch (error) { logFailure(config, 'Stop', error); }
  for (const monitor of [config, ...othersOf(config, event)]) {
    try { noteRunningAgents(monitor, event); noteMissingAgents(monitor, event); } catch (error) { logFailure(monitor, 'Stop', error); }
  }
  const mayBlock = guardOn(config) && !event.stop_hook_active;
  let undelivered = '';
  // Its own failure must not take the reminders below with it.
  try { undelivered = resultAsk(config, sessionId, event, mayBlock && !turn.quiet); } catch (error) { logFailure(config, 'Stop', error); }
  if (!mayBlock) return; // the turn already goes on because of a Stop hook: never block again
  let wrongLanguage = '';
  // Its own failure must not take the reminders below with it.
  try { if (!turn.quiet) wrongLanguage = languageAsk(config, event); } catch (error) { logFailure(config, 'Stop', error); }
  // A step that fails is logged and leaves its default: what the other steps found is still said.
  const step_ = (read, fallback) => { try { return read(); } catch (error) { logFailure(config, 'Stop', error); return fallback; } };
  const watcher = step_(() => watcherStatus(config.stateDir), null);
  const pending = step_(() => { const fresh = leftToWatcher(watcher, Date.now()); return pendingRequests(config).filter((row) => !fresh(row)); }, []);
  let watcherWanted = false;
  // TASK-703: the coordinator's turn ends with no watcher alive are held every time, also in the grace after an exit (the turn end right
  // after the exit is the one that matters), unless Claude Code lists a watcher running in the background; a BLOCKED end once. The grace
  // is skipped only for this session's own watcher (the heartbeat names it): another session's just-ended watcher keeps its grace. Any
  // other session than the coordinator keeps the grace and the 30 minutes.
  const everyTurn = step_(() => isCoordinatorSession(config, event), false);
  try {
    const missing = Boolean(watcher) && (everyTurn ? !watcher.alive && !watcherListed(event) && (watcher.session === sessionId || !(watcher.graceLeftMs > 0)) : watcherMissing(watcher));
    if (missing && !turn.quiet && await serverListening(config.port)) watcherWanted = watcher.blocked && watcher.exitedAt ? { blockedKey: `${watcher.pid}:${watcher.exitedAt}` } : { everyTurn };
  } catch (error) { logFailure(config, 'Stop', error); }
  const { questions: found, asks, lastText } = step_(() => turnFacts(event, turn), { questions: [], asks: [], lastText: '' });
  // a card made in an earlier turn, or closed in this one, covers the line too (0.2.36)
  const dirs = { backlogDir: config.backlogDir, stateDir: config.stateDir };
  const about = { message: lastText, sinceMs: Date.parse(turn.at || '') || 0 };
  // A card made in this turn covers a line only when it is the one new card and the message leaves one thing with the owner;
  // otherwise the card must cover the line itself: a card about Y does not silence a question about X.
  const rawStep = step_(() => (config.ownerSteps.enabled ? ownerStepLineOf(lastText, config.ownerSteps) : ''), '');
  const notOwn = step_(() => othersCards(config, sessionId), []);
  const readIds = step_(() => newCardIds(dirs, about.sinceMs), null);
  const readCards = step_(() => cardsOf(dirs, about.sinceMs), null);
  const cardsUnknown = readIds === null || readCards === null; // then no card is called missing
  const newIds = readIds || [];
  const turnCards = readCards || [];
  const newCards = turnCards.filter((card) => newIds.includes(card.id));
  const own = step_(() => standingCards(newCards, notOwn, [...found.map((question) => question.text), rawStep, ...asks.map((ask) => ask.text)].join('\n')), []);
  const questions = step_(() => withoutReworded(found, own.length === 1 ? own[0] : null), found);
  const lone = step_(() => own.length === 1 && thingCount(questions.map((question) => question.line), rawStep, config.ownerSteps.enabled ? asks.map((ask) => ask.text) : []) === 1, false);
  const covers = (line) => lone || cardCovers(dirs, line, about);
  const unanswered = step_(() => questions.filter((question) => !covers(question.text)).map((question) => question.line), []);
  const stepLine = unanswered.length ? '' : rawStep;
  const step = step_(() => (stepLine && !covers(stepLine) ? stepLine : ''), '');
  const wanted = { requests: pending.map((row) => row.id), watcher: watcherWanted, questions: unanswered, step, asks: [], claims: [], later: '', missing: '' };
  // Its own failure must not take the reminders below with it.
  try { if (config.coordinatorReminders.enabled && !turn.quiet && isCoordinatorSession(config, event)) wanted.claims = falseClaims(config, lastText, { background: runningTasks(event) }); } catch (error) { logFailure(config, 'Stop', error); }
  // Its own failure must not take the reminders below with it.
  try { if (!cardsUnknown) wanted.missing = missingCards(config, sessionId, { cards: turnCards, newIds, notOwn, message: lastText, sinceMs: about.sinceMs }); } catch (error) { logFailure(config, 'Stop', error); }
  if (config.ownerSteps.enabled) wanted.later = step_(() => unrecordedWorkOf(lastText), '');
  if (config.ownerSteps.enabled) wanted.asks = step_(() => asks.filter((ask) => ![...unanswered, step].some((line) => line.includes(ask.text)) && !askCovered(dirs, ask, { ...about, notOwn })), []);
  let stale = '';
  // Its own failure must not take the reminders below with it.
  try { if (config.coordinatorReminders.enabled && !turn.quiet && !stillWaits(event)) stale = handbackAsk(config, sessionId, turn.at); } catch (error) { logFailure(config, 'Stop', error); }
  let openPicked = '';
  // Its own failure must not take the reminders below with it.
  try { openPicked = pickedAsk(config, event, turn); } catch (error) { logFailure(config, 'Stop', error); }
  let idle = '';
  // Its own failure must not take the reminders below with it. A question, a step or an offer to the owner, or a card made in this turn, ends it rightly.
  try {
    const ownerPending = found.length > 0 || asks.length > 0 || Boolean(rawStep) || newCards.length > 0 || wanted.requests.length > 0 || Boolean(wanted.missing);
    if (config.coordinatorReminders.enabled && !turn.quiet && isCoordinatorSession(config, event)) idle = await idleAsk(config, event, ownerPending);
  } catch (error) { logFailure(config, 'Stop', error); }
  if (!idle && !stale && !openPicked && !undelivered && !wrongLanguage && !wanted.requests.length && !wanted.watcher && !wanted.questions.length && !wanted.step && !wanted.asks.length && !wanted.claims.length && !wanted.later && !wanted.missing) return;
  // nothing to take back from the counts when they cannot be written: these wait for the next turn, the rest below is still said
  const given = step_(() => takeNudges(config, event.session_id || 'session', wanted), { requests: [], watcher: false, questions: [], step: false, asks: [], claims: [], later: false, missing: false });
  const reasons = [];
  if (given.requests.length) {
    const fresh = pending.filter((row) => given.requests.includes(row.id));
    try { reasons.push(pendingText(await describePending(config, fresh), fresh.length)); } catch (error) { logFailure(config, 'Stop', error); }
  }
  if (given.watcher) reasons.push(watcherStopText(watcher));
  reasons.push(...given.questions.map(questionText));
  if (given.step) reasons.push(stepText(wanted.step));
  if (given.asks.length) reasons.push(asksText(given.asks));
  if (given.claims.length) reasons.push(claimsText(given.claims));
  if (given.later) reasons.push(laterText(wanted.later, config.taskCap.open !== null));
  if (given.missing) reasons.push(mattersText(...wanted.missing.split(':').slice(0, 2).map(Number)));
  if (stale) reasons.push(stale);
  if (openPicked) reasons.push(openPicked);
  if (undelivered) reasons.push(undelivered);
  if (idle) reasons.push(idle);
  // The rewrite in the monitor's language takes the place of "do not repeat": it is the one thing to write again.
  if (reasons.length || wrongLanguage) say({ decision: 'block', reason: [...reasons, wrongLanguage || NO_REPEAT].join('\n\n') });
};

const onEdit = (config, event) => {
  if (event.agent_id || !guardOn(config) || !config.dispatchReminder.enabled) return;
  const file = [config, ...othersOf(config, event)].map((monitor) => directEditOf(monitor, event)).find(Boolean);
  if (!file || !takeTimedNudge(config, event.session_id || 'session', 'dispatchAt')) return;
  say({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: dispatchText(file) } });
};

const stashReminder = (config, event) => {
  const command = event.tool_name === 'Bash' && !event.agent_id ? (event.tool_input || {}).command : '';
  if (typeof command !== 'string' || !command.includes('stash') || !guardOn(config) || !config.coordinatorReminders.enabled) return '';
  const sharers = stashSharers(config, command, event.cwd || process.cwd());
  return sharers && takeSessionNudge(config, event.session_id || 'session', 'stashAt') ? stashText(sharers) : '';
};

// TASK-703: a request closed (picked, done or rejected) while no watcher runs: the next click would sit unseen. The coordinator only, and
// once for each time the watcher is gone (its last heartbeat record), not at every close.
const CLOSE_TOOL = /(?:^|__)monitor_request_close$/;
const afterClose = async (config, event) => {
  if (!guardOn(config) || !isCoordinatorSession(config, event)) return;
  const watcher = watcherStatus(config.stateDir);
  if (watcher.alive || !(await monitorExpected(config))) return;
  if (!takeSessionNudge(config, event.session_id || 'session', 'closeWatcherGone', `${watcher.pid || ''}:${watcher.exitedAt || watcher.at || 'none'}`)) return;
  say({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: watcherAfterCloseText(watcher) } });
};

const onPostToolUse = (config, event) => {
  if (event.tool_name === 'Bash') roleNote(config, 'PostToolUse', () => noteOwnWork(config, event));
  if (CARD_TOOL.test(event.tool_name)) { if (guardOn(config)) noteCardMaker(config, event); return; }
  if (CLOSE_TOOL.test(event.tool_name)) return afterClose(config, event);
  if (EDIT_TOOLS.includes(event.tool_name)) { onEdit(config, event); return; }
  if (ASK_TOOL.test(event.tool_name) || WRAP_UP_TOOL.test(event.tool_name)) { if (!event.agent_id && guardOn(config)) keepAsked(config, event); return; }
  if (event.tool_name !== 'Bash' && event.tool_name !== 'Monitor') return;
  const taskId = event.agent_id ? taskIdOf(event.tool_response) : '';
  if (taskId) { const monitor = [config, ...othersOf(config, event)].find(({ stateDir }) => has(stateDir, event.agent_id)); if (monitor) addBeat(monitor.stateDir, event.agent_id, `j ${taskId}${event.tool_response.backgroundEndsWithFinalResponse === true ? ' ends' : ''}`); }
  // Its own failure must not take the job row with it.
  try { noteWatcherTask(config, event); } catch (error) { logFailure(config, 'PostToolUse', error); }
  if (!event.agent_id && startsInBackground(event)) nowNote(config, event, () => coordinatorNow.noteWait(config, { session: event.session_id, taskId: taskIdOf(event.tool_response), tool: event.tool_name, input: event.tool_input }));
  const id = recordJob(config, event, (message) => writeFailure(config, 'PostToolUse', { message }));
  const parts = [];
  if (id) parts.push(`AgentDesk recorded this background job on the monitor as row "${id}" (status working). It is closed automatically when the job ends; do not record it again by hand. Update its step with: ${cliCommand(`agent ${id} --progress <0-100> --step "<step>"`)}`);
  const stash = stashReminder(config, event);
  if (stash) parts.push(stash);
  if (parts.length) say({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: parts.join('\n\n') } });
};

const onSessionEnd = (config, event) => {
  dropAskedOf(config, event);
  nowNote(config, event, () => coordinatorNow.noteSessionEnd(config, event.session_id));
  for (const monitor of [config, ...othersOf(config, event)]) noteSessionEnd(monitor, event);
};

// Claude Code went on by itself after the plan's limit was reset (lib/plan-limit.js).
const onNotification = (config, event) => { if (event.notification_type === 'quota_auto_resume_fired') noteResumed(config); };

// The role line's counts (lib/role-line.js). Its own failure never costs the rest of the hook.
const roleNote = (config, eventName, note) => { try { note(); } catch (error) { logFailure(config, eventName, error); } };

// The main session's own edits: refused, with the reason (lib/coordinator-role.js).
const onPreToolUse = (config, event) => {
  const refusal = editRefusalOf(config, event);
  if (refusal) say({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: refusal } });
  roleNote(config, 'PreToolUse', () => noteOwnWork(config, event, { refused: Boolean(refusal) }));
};

// What PreCompact prints is added to the instructions of the summary.
const onPreCompact = (config, event) => { if (isCoordinatorSession(config, event)) process.stdout.write(`${compactInstructions()}${compactLanguageNote(config)}`); };

// A command that failed may have written before it did: counted on the role line, and nothing else.
const onPostToolUseFailure = (config, event) => { if (event.tool_name === 'Bash') roleNote(config, 'PostToolUseFailure', () => noteOwnWork(config, event)); };

const HANDLERS = { PostToolUseFailure: onPostToolUseFailure, PreToolUse: onPreToolUse, PreCompact: onPreCompact, Notification: onNotification, UserPromptSubmit: onUserPromptSubmit, Stop: onStop, PostToolUse: onPostToolUse, SessionEnd: onSessionEnd };

// A refused state file is written once per run, however many steps met it.
const logFailure = (config, eventName, error) => (isRefused(error) ? sayRefused(error) : writeFailure(config, eventName, error));
const writeFailure = (config, eventName, error) => {
  if (!config) return;
  try {
    const logsDir = path.join(config.stateDir, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    appendStateText(path.join(logsDir, 'hooks.log'), `${new Date().toISOString()} session-guard ${eventName}: ${error && error.message}\n`);
  } catch { /* nowhere left to report; the session must go on */ }
};

const main = async () => {
  let config = null;
  let eventName = '';
  onRefused((error) => writeFailure(config, eventName, error));
  try {
    const event = JSON.parse(readStdin() || '{}');
    eventName = String(event.hook_event_name || '');
    const handler = HANDLERS[eventName];
    // the wait for a permission that this event ends (lib/permission-wait.js), before anything that can stop the hook
    try { clearOn(event); } catch { /* the page drops it in time */ }
    // Only the main session, except PostToolUse: a gate or deploy a subagent starts in the background needs its job row too.
    if (!handler || (event.agent_id && eventName !== 'PostToolUse')) return;
    // the push guard's ledger (TASK-532): this prompt replaces the one before, whoever sent it. First, and apart from the config and the
    // steps of the handler, so that nothing that fails there leaves an older go-ahead standing (TASK-642).
    let ledgerFailure = null;
    if (eventName === 'UserPromptSubmit') { try { require('../monitor/lib/push-guard').notePromptWhereGuarded(event); } catch (error) { ledgerFailure = error; } }
    try { config = loadConfigIfPresent(whereOf(event)); }
    catch (error) {
      if (!isBrokenConfig(error)) throw error;
      // (0.2.42) a broken file used to turn every reminder off in silence: each prompt now says so (Stop never blocks on it)
      reportBrokenConfig('session-guard', eventName, error);
      if (eventName === 'UserPromptSubmit') say({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: brokenConfigText(error) } });
      return;
    }
    if (!config) return; // not a monitored project
    if (ledgerFailure) logFailure(config, eventName, ledgerFailure);
    await handler(config, event);
  } catch (error) { logFailure(config, eventName, error); }
};

main().finally(() => { process.exitCode = 0; });
