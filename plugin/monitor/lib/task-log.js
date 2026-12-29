// The record of one task for its details drawer: when each build, review, plan, research and deploy run started and ended, the gates
// that ran on it, its merge and the news lines written about it. From records that already exist; nothing is estimated, and a
// record that is not there gives no line. Pure: no I/O, no clock.
//   agents   agents.json rows, live and archived
//   checks   checks.json (a batch is filed under one of its tasks)
//   ledger   gate-ledger.jsonl lines, parsed
//   merge    { date } of the task's merge commit, or null
//   feed     feed.jsonl rows; the lines marked routine are left out
const { isJob } = require('./job-host');
const { tasksOf } = require('./agent-tasks');
const { keyOf } = require('./task-id');

const ENDED = ['done', 'failed', 'stopped'];
const GATE_RESULTS = { passed: 'passed', pass: 'passed', failed: 'failed', fail: 'failed', stopped: 'stopped', running: 'running' };
const at = (value) => { const ms = Date.parse(value || ''); return Number.isFinite(ms) ? ms : null; };

const runLines = (row) => {
  const role = /^deploy-/.test(row.id || '') ? 'deploy' : row.role;
  if (!['executor', 'reviewer', 'planner', 'researcher', 'deploy'].includes(role)) return [];
  // a resumed row starts again at the resume (hooks/record-agent.js): its times are the last run's alone, and it is said as such
  const about = { role, ...(row.model ? { model: String(row.model) } : {}), ...(row.resumedAt ? { resumed: true } : {}) };
  const start = at(row.startedAt);
  const end = ENDED.includes(row.status) ? at(row.endedAt || row.updatedAt) : null;
  // a verdict from before the resume belongs to the previous round (agent.js hasVerdict)
  const isOldVerdict = Boolean(row.resumedAt) && String(row.verdictAt || '') < String(row.resumedAt);
  const verdict = role === 'reviewer' && row.status === 'done' && !isOldVerdict && ['pass', 'changes'].includes(row.verdict) ? { verdict: row.verdict } : {};
  return [
    ...(start === null ? [] : [{ at: row.startedAt, kind: 'start', ...about }]),
    ...(end === null ? [] : [{ at: new Date(end).toISOString(), kind: 'end', ...about, status: row.status, ...verdict, ...(start !== null && end >= start ? { ms: end - start } : {}) }]),
  ];
};

// The last gate of a task has its lane and length (checks.json); the ledger keeps the earlier ones, without a length.
const gateLines = (id, checks, ledger) => {
  const names = (one) => [one.task, ...(Array.isArray(one.batch) ? one.batch : [])].some((task) => keyOf(task) === keyOf(id));
  const line = (one, result, when) => ({
    at: when, kind: 'gate', result, ...(one.lane ? { lane: String(one.lane) } : {}),
  });
  const known = Object.values(checks || {}).filter((check) => check && check.task !== 'MAIN' && names(check) && GATE_RESULTS[check.result]);
  // a batch gate is copied under each of its tasks (lib/merge-batch.js): one run, one line
  const gates = [...new Map(known.map((check) => [`${check.commit} ${check.result} ${check.finishedAt || check.startedAt}`, check])).values()];
  const current = gates.flatMap((check) => {
    const running = check.result === 'running';
    const when = running ? check.startedAt : check.finishedAt;
    return at(when) === null ? [] : [{ ...line(check, GATE_RESULTS[check.result], when), ...(!running && check.seconds >= 0 && typeof check.seconds === 'number' ? { ms: Math.round(check.seconds * 1000) } : {}) }];
  });
  const commits = new Set(known.map((check) => String(check.commit || '')));
  const earlier = (ledger || []).filter((one) => one && names(one) && GATE_RESULTS[one.result] && at(one.at) !== null && !commits.has(String(one.commit || '')))
    .map((one) => line(one, GATE_RESULTS[one.result], one.at));
  return [...earlier, ...current];
};

const taskLog = ({ id, agents = [], checks = {}, ledger = [], merge = null, feed = [] }) => {
  const runs = agents.filter((row) => row && !row.sideOf && (/^deploy-/.test(row.id || '') || !isJob(row)) && tasksOf(row).some((task) => keyOf(task) === keyOf(id)));
  const unique = [...new Map(runs.map((row) => [`${row.id} ${row.startedAt}`, row])).values()];
  return [
    ...unique.flatMap(runLines),
    ...gateLines(id, checks, ledger),
    ...(merge && at(merge.date) !== null ? [{ at: merge.date, kind: 'merge' }] : []),
    ...feed.filter((entry) => entry && !entry.routine && keyOf(entry.ref) === keyOf(id) && at(entry.at) !== null).map((entry) => ({ at: entry.at, kind: 'news', text: entry.text })),
  ].sort((a, b) => at(a.at) - at(b.at));
};

module.exports = { taskLog };
