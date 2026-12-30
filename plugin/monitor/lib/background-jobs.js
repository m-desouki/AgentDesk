// Long jobs the coordinator runs in a background shell (deploys, the MAIN gate, production scripts) as rows on the monitor.
// PostToolUse(Bash, run_in_background) and PostToolUse(Monitor, command; 0.2.2) record the row the moment the job starts; the session hooks settle it when the
// task notification for that shell reaches the session (lib/task-notes.js), or the job is no longer among what still runs, and TaskStop
// closes it through the agent recorder (the row's agentId is the shell's task id).
// A job a subagent started reports to that agent only, and no hook sees it. Its row is closed when its shell is gone (sweepJobs, once a minute in
// the server; lib/job-process.js) or when the agent's turn ends without it among what still runs (closeJobsOfAgent), whichever comes first.
// Before this, such a job showed on the monitor only when the coordinator remembered to record it.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { readStateJson } = require('./state-file');
const { updateJson, appendFeedLine } = require('./safe-write');
const { redact } = require('./redact');
const { translate } = require('./i18n-safe');
const { lastActivityMs } = require('./agent-activity');
const { shellOf, lookAtShells } = require('./job-process');
const { matchesAny } = require('./timed-match');
const { startsMainGate, startsDeploy, startsLaneCommand } = require('./gate-command');

const TASK_REF = /\b(TASK-\d+(?:\.\d+)*)\b/i;
const SHA = /\b(?:deploy|release)\s+([0-9a-f]{7,40})\b/i;

// Which kind of long job a command is, or null. The first rule that matches wins. Titles come from the dictionary (jobs.*) in
// the project's language: the owner reads them.
const KINDS = [
  {
    kind: 'deploy',
    // a real start only, like the MAIN gate below: a pgrep wait loop that mentions `npm run deploy` is not a deploy
    test: { test: startsDeploy },
    title: (command, language) => { const sha = (SHA.exec(command) || [])[1]; return sha ? translate(language, 'jobs.title.deploySha', { sha: sha.slice(0, 7) }) : translate(language, 'jobs.title.deploy'); },
  },
  // a real start only: a pgrep, grep or echo that merely mentions the MAIN gate is not one (lib/gate-command.js)
  { kind: 'gate-main', test: { test: startsMainGate }, title: (command, language) => translate(language, 'jobs.title.gateMain') },
  { kind: 'bulk-approve', test: /\bbulk-approve\b/, title: (command, language) => translate(language, 'jobs.title.bulkApprove') },
  {
    kind: 'systemd',
    test: /\bsystemd-run\b/,
    title: (command, language) => translate(language, 'jobs.title.systemd', { unit: (/--unit[= ]([\w@.-]+)/.exec(command) || [])[1] || 'systemd-run' }),
  },
];

// The project's own gate commands (config gate.jobCommands), after the built-in kinds.
const projectGateKind = (patterns, onFailed) => ({ kind: 'gate', test: { test: (text) => matchesAny(patterns, text, onFailed) }, title: (command, language) => translate(language, 'jobs.title.gate') });

// The task a worktree command belongs to: TASK-n in the command, else the worktree folder it runs in (`cd worktrees/TASK-12 && ...`, or the
// session's cwd), whose name holds TASK-12 or task-12 (credit-TASK-12-ab12cd34, fix-task-12 too).
const WORKTREE_TASK = /worktrees\/(?:[^/\s]*?[^a-z0-9/\s])?task[-_/]?(\d+(?:\.\d+)*)(?!\d)/i;
const taskOf = (text, cwd = '') => {
  const named = (TASK_REF.exec(text) || [])[1];
  if (named) return named.toUpperCase();
  const folder = WORKTREE_TASK.exec(text) || WORKTREE_TASK.exec(String(cwd || '').replace(/\\/g, '/'));
  // leading zeros go, per part; through Number() the id would lose digits (12.10 is not 12.1)
  return folder ? `TASK-${folder[1].replace(/(^|\.)0+(?=\d)/g, '$1')}` : '';
};

// laneCommands (gate.lanes[*].command) and cwd: a lane run directly in a worktree is a gate job too, after the built-in kinds and jobCommands.
// onFailed(position, why): a pattern of gateCommands that was stopped or could not be run.
const jobOf = (command, language, gateCommands = [], laneCommands = [], cwd = '', onFailed = undefined) => {
  const text = String(command || '');
  const kinds = gateCommands.length ? [...KINDS, projectGateKind(gateCommands, onFailed)] : KINDS;
  let found = kinds.find((rule) => rule.test.test(text));
  if (!found && startsLaneCommand(text, laneCommands)) found = { kind: 'gate', title: (_command, lang) => translate(lang, 'jobs.title.gate') };
  if (!found) return null;
  const task = found.kind === 'gate' ? taskOf(text, cwd) : ((TASK_REF.exec(text) || [])[1] || '').toUpperCase();
  const sha = found.kind === 'deploy' ? ((SHA.exec(text) || [])[1] || '').slice(0, 7).toLowerCase() : '';
  return { kind: found.kind, title: found.title(text, language), task, sha };
};

// a row this module recorded, or a hand-made row it linked to its shell
const isJobRow = (row) => Boolean(row) && (row.recordedBy === 'hook-job' || row.jobLinked === true);

const agentsFile = (config) => path.join(config.stateDir, 'agents.json');
const feedFile = (config) => path.join(config.stateDir, 'feed.jsonl');

const feed = (config, kind, text, ref = '') => {
  // (0.2.42) under the feed lock: the archive's rewrite of feed.jsonl would drop a line appended meanwhile
  try { appendFeedLine(feedFile(config), { id: crypto.randomBytes(6).toString('hex'), at: new Date().toISOString(), kind, ref, text, auto: true, ...(kind === 'info' ? { routine: true } : {}) }); } catch { /* the feed is best effort */ } // auto: lib/result-delivery.js
};

// The row id. A deploy row is "deploy-…" (the page's pipeline recognises deploy rows by that prefix), and a deploy of a
// named sha uses the id the coordinator's own rule uses (deploy-<sha>), so a row recorded by hand is not doubled.
const rowIdOf = (job, taskId) => {
  const suffix = String(taskId).replace(/[^\w]/g, '').slice(-10) || crypto.randomBytes(3).toString('hex');
  if (job.kind === 'deploy') return job.sha ? `deploy-${job.sha}` : `deploy-${suffix}`;
  return `job-${job.kind}-${suffix}`;
};

// PostToolUse(Bash) with run_in_background: a row for a long job. Returns the row id, or '' when the command is not one.
// A Monitor call runs its command in the background by itself (no run_in_background flag); a ws source has no command.
// Claude Code does not document the Monitor tool_response, so the task id is looked for under every name a task id has here.
const TASK_ID_KEYS = ['backgroundTaskId', 'background_task_id', 'taskId', 'task_id', 'monitorId', 'monitor_id'];
const taskIdOf = (response) => {
  const data = response && typeof response === 'object' ? response : {};
  const key = TASK_ID_KEYS.find((name) => typeof data[name] === 'string' || typeof data[name] === 'number');
  return key ? String(data[key]) : '';
};
const startsInBackground = (event) => {
  const input = event.tool_input || {};
  return event.tool_name === 'Monitor' ? typeof input.command === 'string' : input.run_in_background === true;
};

// the shells of the jobs that are open already: of two jobs with one command each has its own
const shellsIn = (agents) => Object.values(agents).filter((row) => row && row.status === 'working' && row.shell).map((row) => row.shell.pid);
const shellsOf = (config) => { try { return shellsIn(readStateJson(agentsFile(config))); } catch { return []; } };

const laneCommandsOf = (config) => Object.values((config.gate && config.gate.lanes) || {}).map((lane) => lane && lane.command).filter(Boolean);

// onProblem(text): a pattern of the config that did not work, for the hooks log.
const recordJob = (config, event, onProblem = () => {}) => {
  const input = event.tool_input || {};
  if (!startsInBackground(event)) return '';
  const job = jobOf(input.command, config.language, (config.gate && config.gate.jobCommands) || [], laneCommandsOf(config), event.cwd || '',
    (at, why) => onProblem(`gate.jobCommands in .claude/monitor.json: pattern ${at} ${why}, so it counts as no match; make it simpler`));
  if (!job) return '';
  const response = event.tool_response || {};
  const taskId = taskIdOf(response);
  const id = rowIdOf(job, taskId || event.tool_use_id || '');
  const now = new Date().toISOString();
  const shell = taskId ? shellOf(input.command, shellsOf(config)) : null;
  const origin = { ...(shell ? { shell } : {}), ...(event.agent_id ? { startedByAgent: true, startedByAgentId: String(event.agent_id) } : {}) };
  let created = false;
  updateJson(agentsFile(config), (agents) => {
    const existing = agents[id];
    if (existing && existing.status === 'working') { // recorded by hand a moment ago: only link it to its shell
      if (taskId && !existing.agentId) Object.assign(existing, { agentId: taskId, jobLinked: true, session: existing.session || event.session_id || '', ...origin });
      return;
    }
    created = true;
    agents[id] = {
      id, role: 'executor', status: 'working', task: job.task, note: job.title, kind: 'job', jobKind: job.kind,
      step: translate(config.language, 'jobs.step.running'), startedAt: now, updatedAt: now,
      ...(taskId ? { agentId: taskId } : {}), session: event.session_id || '',
      command: redact(String(input.command || '').replace(/\s+/g, ' ')).slice(0, 200),
      recordedBy: 'hook-job',
      ...origin,
    };
  });
  if (created) feed(config, 'info', translate(config.language, 'jobs.feed.started', { title: job.title }), job.task);
  return id;
};

// The working job rows of this session whose shell has reported back: done, failed or stopped.
const stepOf = (language, status, exitCode) => {
  if (status === 'done') return translate(language, 'jobs.step.done');
  if (status === 'stopped') return translate(language, 'jobs.step.stopped');
  return exitCode !== null ? translate(language, 'jobs.step.failedCode', { code: exitCode }) : translate(language, 'jobs.step.failed');
};
const feedTextOf = (language, status, title) => {
  if (status === 'done') return translate(language, 'jobs.feed.done', { title });
  if (status === 'stopped') return translate(language, 'jobs.feed.stopped', { title });
  return translate(language, 'jobs.feed.failed', { title });
};

// A row whose shell never reported back (the session ended first) is closed as stopped once it has given no sign of life for
// STALE_JOB_MS; a result that comes after all still replaces that.
const STALE_JOB_MS = 12 * 3600 * 1000;
const settleJobs = (config, notifications = new Map(), nowMs = Date.now()) => {
  const settled = [];
  const now = new Date(nowMs).toISOString();
  const isStale = (row) => row.status === 'working' && nowMs - Math.max(Date.parse(row.startedAt || '') || 0, lastActivityMs(row)) > STALE_JOB_MS;
  // a result names its job by an id of its own, so it counts whatever the session is called now (/clear gives it a new id), and it
  // replaces "its result did not arrive"
  const isReported = (row) => (row.status === 'working' || Boolean(row.noResult)) && Boolean(row.agentId) && notifications.has(row.agentId);
  const due = (row) => isJobRow(row) && (isReported(row) || isStale(row));
  let current = {};
  try { current = readStateJson(agentsFile(config)); } catch { return settled; }
  if (!Object.values(current).some(due)) return settled; // nothing to close: no lock, no write
  updateJson(agentsFile(config), (agents) => {
    for (const row of Object.values(agents)) {
      if (!isJobRow(row)) continue;
      if (!isReported(row)) {
        if (!isStale(row)) continue;
        Object.assign(row, { status: 'stopped', noResult: true, step: translate(config.language, 'jobs.step.noNews'), endedAt: now, updatedAt: now });
        settled.push({ id: row.id, status: 'stopped', title: row.note, task: row.task || '' });
        continue;
      }
      const note = notifications.get(row.agentId);
      const failed = note.status === 'failed' || (note.exitCode !== null && note.exitCode !== 0);
      const status = note.status === 'killed' || note.status === 'stopped' ? 'stopped' : failed ? 'failed' : 'done';
      const step = stepOf(config.language, status, note.exitCode);
      delete row.noResult;
      Object.assign(row, { status, step, endedAt: row.goneAt || now, updatedAt: now }); // goneAt: the end of a turn had shown before that it no longer ran
      settled.push({ id: row.id, status, title: row.note, task: row.task || '' });
    }
  });
  for (const row of settled) {
    feed(config, row.status === 'done' ? 'done' : 'warn', feedTextOf(config.language, row.status, row.title), row.task);
  }
  return settled;
};

// The gate says itself that it has finished (verify.js): the row of that gate is closed even when the shell or the Monitor's
// notification cannot be matched to it (a Monitor task's notifications carry no exit code). Done or failed, like settleJobs.
// interrupted: the machine slept during it, so the row ends as stopped, not failed.
const closeGateJobs = (config, gateId, passed, nowMs = Date.now(), interrupted = false) => {
  const main = String(gateId).toUpperCase() === 'MAIN';
  const ofThisGate = (row) => isJobRow(row) && row.status === 'working' && (main ? row.jobKind === 'gate-main' : row.task === String(gateId).toUpperCase() && /^gate/.test(row.jobKind || ''));
  let current = {};
  try { current = readStateJson(agentsFile(config)); } catch { return []; }
  if (!Object.values(current).some(ofThisGate)) return [];
  const closed = [];
  const now = new Date(nowMs).toISOString();
  const status = passed ? 'done' : interrupted ? 'stopped' : 'failed';
  updateJson(agentsFile(config), (agents) => {
    for (const row of Object.values(agents)) {
      if (!ofThisGate(row)) continue;
      Object.assign(row, { status, step: stepOf(config.language, status, null), endedAt: now, updatedAt: now });
      closed.push({ id: row.id, title: row.note, task: row.task || '' });
    }
  });
  for (const row of closed) feed(config, passed ? 'done' : 'warn', feedTextOf(config.language, status, row.title), row.task);
  return closed;
};

const workingJobs = (agents, sessionId) => Object.values(agents || {}).filter((row) => isJobRow(row) && row.status === 'working' && (!sessionId || !row.session || row.session === sessionId));

// Jobs that no longer run and whose result has not come. The result may still be on its way as the next prompt, so the first time only
// notes when that was; at a later end of a turn the row is closed as ended with no known result, never as done.
// Not told this way: a gate (it closes its own row, with its result) and a job an agent started (the session's
// list may leave it out, and its result goes to the agent).
const isResultExpected = (row) => !row.startedByAgent && !/^gate/.test(row.jobKind || '');
const RESULT_WAIT_MS = 60 * 1000;
const noteGoneJobs = (config, taskIds, nowMs = Date.now()) => {
  const isGone = (row) => isJobRow(row) && row.status === 'working' && taskIds.includes(row.agentId) && isResultExpected(row)
    && !(nowMs - Date.parse(row.goneAt || '') < RESULT_WAIT_MS);
  let current = {};
  try { current = readStateJson(agentsFile(config)); } catch { return []; }
  if (!Object.values(current).some(isGone)) return [];
  const closed = [];
  const now = new Date(nowMs).toISOString();
  updateJson(agentsFile(config), (agents) => {
    for (const row of Object.values(agents)) {
      if (!isGone(row)) continue;
      if (!row.goneAt) { row.goneAt = now; continue; }
      closed.push(endWithoutResult(config, row, row.goneAt, now));
    }
  });
  feedEnded(config, closed);
  return closed.map((row) => row.id);
};

// The row of a job that is over while its result is not known here: ended, never "done". `noResult` lets a result that comes after all replace it.
const endWithoutResult = (config, row, endedAt, now) => Object.assign(row, { status: 'stopped', noResult: true, endedAt, updatedAt: now,
  step: row.startedByAgent ? translate(config.language, 'jobs.step.agentResult') : translate(config.language, 'jobs.step.noResult') });
const feedEnded = (config, rows) => {
  for (const row of rows) {
    if (row.startedByAgent) feed(config, 'info', translate(config.language, 'jobs.feed.agentResult', { title: row.note }), row.task || '');
    else feed(config, 'warn', translate(config.language, 'jobs.feed.noResult', { title: row.note }), row.task || '');
  }
};

// A subagent's turn ended: its jobs that are not among what still runs are over. Whatever became of them, the agent was told.
const closeJobsOfAgent = (config, agentId, runningIds, nowMs = Date.now()) => {
  const isOver = (row) => isJobRow(row) && row.status === 'working' && row.startedByAgentId === agentId && Boolean(row.agentId) && !runningIds.has(row.agentId);
  let current = {};
  try { current = readStateJson(agentsFile(config)); } catch { return []; }
  if (!Object.values(current).some(isOver)) return [];
  const closed = [];
  const now = new Date(nowMs).toISOString();
  updateJson(agentsFile(config), (agents) => {
    for (const row of Object.values(agents)) if (isOver(row)) closed.push(endWithoutResult(config, row, row.goneAt || now, now));
  });
  feedEnded(config, closed);
  return closed.map((row) => row.id);
};

// The server's look at the shells of the open jobs. One that is gone: the row is closed at once when an agent started the job; the session's
// own job has RESULT_LATE_MS for its result, which waits while the session is inside a long call. One that runs has given a sign of life,
// however quiet it is, so no silence limit applies to it. Nothing is written for a job of which neither can be told.
const RESULT_LATE_MS = 5 * 60 * 1000;
const SIGN_EVERY_MS = 5 * 60 * 1000;
const sweepJobs = async (config, { now: nowMs = Date.now(), look = lookAtShells } = {}) => {
  const isOpen = (row) => isJobRow(row) && row.status === 'working' && Boolean(row.shell);
  let current = {};
  try { current = readStateJson(agentsFile(config)); } catch { return []; }
  const open = Object.values(current).filter(isOpen);
  if (!open.length) return [];
  const looked = await look(open, shellsIn(current));
  const isDue = (row) => (looked.get(row.id) ? nowMs - lastActivityMs(row) >= SIGN_EVERY_MS : !row.goneAt || row.startedByAgent || nowMs - Date.parse(row.goneAt) >= RESULT_LATE_MS);
  const due = open.filter((row) => looked.has(row.id) && isDue(row));
  if (!due.length) return [];
  const closed = [];
  const now = new Date(nowMs).toISOString();
  updateJson(agentsFile(config), (agents) => {
    for (const { id, agentId } of due) {
      const row = agents[id];
      if (!isOpen(row) || row.agentId !== agentId) continue; // closed meanwhile: that verdict stays
      if (looked.get(id)) { row.lastActivity = now; continue; }
      if (!row.startedByAgent && !row.goneAt) { row.goneAt = now; continue; }
      closed.push(endWithoutResult(config, row, row.goneAt || now, now));
    }
  });
  feedEnded(config, closed);
  return closed.map((row) => row.id);
};

// What finish() in hooks/record-agent.js changes besides the status when TaskStop ends this row: a job no longer says that it runs.
// Who gets the result of a job that ended while it is not known here ('agent' or 'session'), for the page's own words; '' for any other row.
const resultGoesTo = (row) => (row.noResult === true && row.status === 'stopped' ? (row.startedByAgent ? 'agent' : 'session') : '');
const stoppedFields = (config, row) => (isJobRow(row) ? { step: stepOf(config.language, 'stopped', null) } : {});

module.exports = { jobOf, stoppedFields, resultGoesTo, recordJob, settleJobs, noteGoneJobs, closeJobsOfAgent, sweepJobs, closeGateJobs, startsInBackground, taskIdOf, workingJobs, rowIdOf, STALE_JOB_MS };
