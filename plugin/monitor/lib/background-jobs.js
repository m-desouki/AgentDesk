// Long jobs the coordinator runs in a background shell (deploys, the MAIN gate, production scripts) as rows on the monitor.
// PostToolUse(Bash, run_in_background) and PostToolUse(Monitor, command; 0.2.2) record the row the moment the job starts; the session hooks settle it when the
// task notification for that shell reaches the session (lib/task-notes.js), or the job is no longer among what still runs, and TaskStop
// closes it through the agent recorder (the row's agentId is the shell's task id).
// Before this, such a job showed on the monitor only when the coordinator remembered to record it.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { readStateJson } = require('./state-file');
const { updateJson, appendFeedLine } = require('./safe-write');
const { redact } = require('./redact');
const { translate } = require('./i18n-safe');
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
const projectGateKind = (patterns) => ({ kind: 'gate', test: { test: (text) => patterns.some((source) => new RegExp(source).test(text)) }, title: (command, language) => translate(language, 'jobs.title.gate') });

// The task a worktree command belongs to: TASK-n in the command, else the worktree folder it runs in (`cd worktrees/TASK-12 && ...`, or the
// session's cwd), named TASK-12 or task-12.
const WORKTREE_TASK = /worktrees\/task[-_/]?(\d+)\b/i;
const taskOf = (text, cwd = '') => {
  const named = (TASK_REF.exec(text) || [])[1];
  if (named) return named.toUpperCase();
  const folder = WORKTREE_TASK.exec(text) || WORKTREE_TASK.exec(String(cwd || '').replace(/\\/g, '/'));
  return folder ? `TASK-${Number(folder[1])}` : '';
};

// laneCommands (gate.lanes[*].command) and cwd: a lane run directly in a worktree is a gate job too, after the built-in kinds and jobCommands.
const jobOf = (command, language, gateCommands = [], laneCommands = [], cwd = '') => {
  const text = String(command || '');
  const kinds = gateCommands.length ? [...KINDS, projectGateKind(gateCommands)] : KINDS;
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
  try { appendFeedLine(feedFile(config), { id: crypto.randomBytes(6).toString('hex'), at: new Date().toISOString(), kind, ref, text }); } catch { /* the feed is best effort */ }
};

// The row id. A deploy row is "deploy-…" (the page's pipeline recognises deploy rows by that prefix), and a deploy of a
// named sha uses the id the coordinator's own rule uses (deploy-<sha>), so a row recorded by hand is not doubled.
const rowIdOf = (job, taskId) => {
  const suffix = String(taskId).replace(/[^\w]/g, '').slice(0, 10) || crypto.randomBytes(3).toString('hex');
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

const laneCommandsOf = (config) => Object.values((config.gate && config.gate.lanes) || {}).map((lane) => lane && lane.command).filter(Boolean);

const recordJob = (config, event) => {
  const input = event.tool_input || {};
  if (!startsInBackground(event)) return '';
  const job = jobOf(input.command, config.language, (config.gate && config.gate.jobCommands) || [], laneCommandsOf(config), event.cwd || '');
  if (!job) return '';
  const response = event.tool_response || {};
  const taskId = taskIdOf(response);
  const id = rowIdOf(job, taskId || event.tool_use_id || '');
  const now = new Date().toISOString();
  let created = false;
  updateJson(agentsFile(config), (agents) => {
    const existing = agents[id];
    if (existing && existing.status === 'working') { // recorded by hand a moment ago: only link it to its shell
      if (taskId && !existing.agentId) Object.assign(existing, { agentId: taskId, jobLinked: true, session: existing.session || event.session_id || '' });
      return;
    }
    created = true;
    agents[id] = {
      id, role: 'executor', status: 'working', task: job.task, note: job.title, kind: 'job', jobKind: job.kind,
      step: translate(config.language, 'jobs.step.running'), startedAt: now, updatedAt: now,
      ...(taskId ? { agentId: taskId } : {}), session: event.session_id || '',
      command: redact(String(input.command || '').replace(/\s+/g, ' ')).slice(0, 200),
      recordedBy: 'hook-job',
      ...(event.agent_id ? { startedByAgent: true } : {}),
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

// A row whose shell never reported back (the session ended first) is closed as stopped after STALE_JOB_MS.
const STALE_JOB_MS = 12 * 3600 * 1000;
const settleJobs = (config, notifications = new Map(), nowMs = Date.now()) => {
  const settled = [];
  const now = new Date(nowMs).toISOString();
  const isStale = (row) => row.status === 'working' && nowMs - Date.parse(row.startedAt || 0) > STALE_JOB_MS;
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
        Object.assign(row, { status: 'stopped', step: translate(config.language, 'jobs.step.noNews'), endedAt: now, updatedAt: now });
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
const closeGateJobs = (config, gateId, passed, nowMs = Date.now()) => {
  const main = String(gateId).toUpperCase() === 'MAIN';
  const ofThisGate = (row) => isJobRow(row) && row.status === 'working' && (main ? row.jobKind === 'gate-main' : row.task === String(gateId).toUpperCase() && /^gate/.test(row.jobKind || ''));
  let current = {};
  try { current = readStateJson(agentsFile(config)); } catch { return []; }
  if (!Object.values(current).some(ofThisGate)) return [];
  const closed = [];
  const now = new Date(nowMs).toISOString();
  const status = passed ? 'done' : 'failed';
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
      Object.assign(row, { status: 'stopped', noResult: true, step: translate(config.language, 'jobs.step.noResult'), endedAt: row.goneAt, updatedAt: now });
      closed.push(row);
    }
  });
  for (const row of closed) feed(config, 'warn', translate(config.language, 'jobs.feed.noResult', { title: row.note }), row.task || '');
  return closed.map((row) => row.id);
};

module.exports = { jobOf, recordJob, settleJobs, noteGoneJobs, closeGateJobs, startsInBackground, taskIdOf, workingJobs, rowIdOf, STALE_JOB_MS };
