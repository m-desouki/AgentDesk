// What ended since the owner's last message, for the "Finished since your last message" line of the Work tab.
// The prompt hook (hooks/session-guard.js) writes the TIME of each message the owner sends to <state>/owner-seen.json, never its
// text. Prompts the harness or another session sends are not the owner's. No dependencies.
const path = require('path');
const { updateJson } = require('./safe-write');
const { deployRecords } = require('./today');
const { resultGoesTo } = require('./background-jobs');

const SEEN_FILE = 'owner-seen.json';
const MAX_ITEMS = 100;
const CLOCK_SLACK_MS = 60 * 1000;

const REMINDER = /^\s*<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>/;
const NOT_OWNER = /^\s*(?:<(?:task-notification|agent-message|cross-session-message|side-sessions-event|ci-monitor-event|system-reminder)\b|\[SYSTEM NOTIFICATION|\[Request interrupted|Another Claude session sent a message|This session is being continued from|The app was quit while you were working)/;
const isOwnerPrompt = (prompt) => {
  let text = String(prompt || '');
  while (REMINDER.test(text)) text = text.replace(REMINDER, '');
  return !!text.trim() && !NOT_OWNER.test(text);
};

const noteOwnerMessage = (config, prompt, now = Date.now()) => {
  if (!isOwnerPrompt(prompt)) return false;
  updateJson(path.join(config.stateDir, SEEN_FILE), () => ({ at: new Date(now).toISOString() }), {}, { onCorrupt: 'reset' });
  return true;
};

const timeOf = (value) => { const ms = Date.parse(value || ''); return Number.isFinite(ms) ? ms : NaN; };
const ENDED = new Set(['done', 'merged', 'failed', 'stopped']);
// A gate's own job row says the same as its entry in checks.json, but only when that entry is from this run: a job that died
// before the gate wrote its result stays.
const isGateRowOf = (row, id, gate, check) => {
  const own = gate === 'MAIN' ? row.jobKind === 'gate-main' : /^gate/.test(row.jobKind || '') && String(row.task || '').toUpperCase() === gate.toUpperCase();
  return (own || id.startsWith(`job-gate-${gate.toLowerCase()}-`)) && !(timeOf(check.finishedAt) < timeOf(row.startedAt));
};
// A deploy the hook saw is recorded in deploy.json too; a failed one is not.
const isDeployRowOf = (row, id, record) => (/^deploy-/.test(id) || row.jobKind === 'deploy') && row.status === 'done'
  && timeOf(record.deployedAt) >= timeOf(row.startedAt)
  && (/^deploy-[0-9a-f]{7,}$/.test(id) && String(record.commit).startsWith(id.slice(7)) || timeOf(record.deployedAt) <= timeOf(row.endedAt || row.updatedAt) + CLOCK_SLACK_MS);
// When the monitor learned of the end. The sweep and the job notifications date the end itself back, so a row can end before
// the owner's message and still have looked alive then.
const learnedAt = (row, end) => (/^(?:monitor|transcript)-/.test(row.endedBy || '') || row.kind === 'job') ? Math.max(end, timeOf(row.updatedAt) || 0) : end;
const isWaitRow = (id) => /-wait$/.test(id);

// { since, items: [{ kind, id, task, role, note, result, at, endedAt, ms }] }, the newest first; `at` is when the monitor learned
// of it (what the message and "Read" are compared with), `endedAt` when it ended. At most MAX_ITEMS, the failed ones kept first. null when no message was seen yet.
//   agent   an agent or a background job that ended (agents.json); result: done | failed | stopped; noResult when a job ended by itself
//           and its result is not known here (it is then neither stopped nor failed for the page)
//   gate    the latest run of a gate (checks.json); its own job row is left out
//   deploy  a recorded deploy (deploy.json)
const finishedSince = ({ seen, agents = {}, checks = {}, deploy = {}, now = Date.now() } = {}) => {
  const since = timeOf(seen && seen.at);
  if (!(since <= now + CLOCK_SLACK_MS)) return null;
  const items = [];
  const add = (item, end, start, known = end) => { if (known > since) items.push({ ...item, at: new Date(known).toISOString(), endedAt: new Date(end).toISOString(), ms: start <= end ? end - start : null }); };
  const gates = Object.entries(checks).filter(([, check]) => check && check.finishedAt);
  const deploys = deployRecords(deploy);
  for (const [key, agent] of Object.entries(agents)) {
    if (!agent || !ENDED.has(agent.status)) continue;
    const id = String(agent.id || key);
    if (isWaitRow(id) || gates.some(([gate, check]) => isGateRowOf(agent, id, gate, check)) || deploys.some((record) => isDeployRowOf(agent, id, record))) continue;
    const end = timeOf(agent.endedAt || agent.updatedAt);
    add({ kind: 'agent', id, task: String(agent.task || ''), role: agent.kind === 'job' ? 'job' : String(agent.role || ''), note: String(agent.note || ''), result: agent.status === 'merged' ? 'done' : agent.status, ...(resultGoesTo(agent) ? { noResult: resultGoesTo(agent) } : {}) },
      end, timeOf(agent.startedAt), learnedAt(agent, end));
  }
  for (const [id, check] of gates) {
    const end = timeOf(check.finishedAt);
    add({ kind: 'gate', id, task: /^TASK-/i.test(id) ? id : '', role: 'gate', note: '', result: check.result === 'passed' ? 'done' : check.result === 'stopped' ? 'stopped' : 'failed' },
      end, Number(check.seconds) > 0 ? end - Number(check.seconds) * 1000 : NaN);
  }
  for (const record of deploys) add({ kind: 'deploy', id: String(record.release || record.commit), task: '', role: 'deploy', note: String(record.release || ''), result: 'done' }, timeOf(record.deployedAt), NaN);
  const newestFirst = (a, b) => b.at.localeCompare(a.at);
  const kept = items.sort((a, b) => (b.result === 'failed') - (a.result === 'failed') || newestFirst(a, b)).slice(0, MAX_ITEMS);
  return { since: new Date(since).toISOString(), items: kept.sort(newestFirst) };
};

module.exports = { isOwnerPrompt, noteOwnerMessage, finishedSince, SEEN_FILE };
