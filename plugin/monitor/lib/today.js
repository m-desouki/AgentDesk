// The numbers of the "Today" card: what happened since local midnight, counted from records that already exist.
// Pure: every input is handed in, the clock too. No dependencies.
//   agents            subagents that started today (agents.json); job-gate-*, deploy-* and *-wait rows are jobs, not agents
//   gatesPassed       gate runs that passed today (gate-runs.json keeps the last 20 passed runs per lane; a cached pass is not a run)
//   gatesFailed       failed gate RUNS today: failed job-gate-* rows of agents.json, plus a gate whose latest record (checks.json) failed today and has no such row
//   decisionsClosed   closed decisions closed today: when the owner's decide click was made, else when the decision's file last changed
//                     (the server reads backlog/decisions and backlog/archive/decisions; decisionClosedAt)
//   deploys           deploys recorded today (deploy.json and its history)
//   deployedTasks     ids of the tasks those deploys put live, worked out by the server from git
//   costUsd           today's estimated cost from the usage summary, when there is one
const { readChecks } = require('./gate-result');
const startOfLocalDay = (now) => { const day = new Date(now); day.setHours(0, 0, 0, 0); return day.getTime(); };
const since = (start, value) => { const ms = Date.parse(value || ''); return Number.isFinite(ms) && ms >= start; };

const isJobRow = (id) => /^(job-|deploy-)/.test(id) || /-wait$/.test(id);
const failedGateRuns = (start, agents, rawChecks) => {
  const checks = readChecks(rawChecks); // a stopped gate is not a failed one
  const rows = Object.entries(agents || {}).filter(([id, a]) => a && /^job-gate-/.test(a.id || id) && a.status === 'failed' && (since(start, a.startedAt) || since(start, a.updatedAt)));
  const covered = (key) => rows.some(([id, a]) => String(a.id || id).startsWith(`job-gate-${String(key).toLowerCase()}-`));
  const fromChecks = Object.entries(checks || {}).filter(([key, check]) => check && check.result === 'failed' && since(start, check.finishedAt) && !covered(key)).length;
  return rows.length + fromChecks;
};

// When a closed decision was closed: the time of the owner's decide click (accepted / rejected) when there is one. The file's own
// time also moves when the file is only touched later (a checkout, a rewritten explanation), so it is the fallback only, for a
// decision closed without a click (in chat).
const DECIDED = new Set(['accepted', 'rejected']);
const decisionClosedAt = (click, fileMs) => {
  const clicked = click && DECIDED.has(click.choice) ? Date.parse(click.createdAt || '') : NaN;
  return Number.isFinite(clicked) ? clicked : fileMs;
};

const todaySummary = ({ now = Date.now(), agents = {}, checks = {}, gateRuns = {}, decisions = [], deploys = [], deployedTasks = [], usage = null } = {}) => {
  const start = startOfLocalDay(now);
  const todayUsage = usage && usage.totals ? usage.totals.today : null;
  return {
    since: new Date(start).toISOString(),
    agents: Object.entries(agents || {}).filter(([id, agent]) => agent && !isJobRow(String(agent.id || id)) && since(start, agent.startedAt)).length,
    gatesPassed: Object.values(gateRuns || {}).flat().filter((run) => run && since(start, run.at)).length,
    gatesFailed: failedGateRuns(start, agents, checks),
    decisionsClosed: decisions.filter((decision) => decision && decision.closed && Number.isFinite(decision.changedMs) && decision.changedMs >= start).length,
    deploys: deploys.filter((record) => record && since(start, record.deployedAt)).length,
    deployedTasks: [...new Set(deployedTasks)],
    ...(todayUsage && typeof todayUsage.costUsd === 'number' ? { costUsd: todayUsage.costUsd, ...(todayUsage.costPartial ? { costPartial: true } : {}) } : {}),
  };
};

// The deploy records of deploy.json, newest first: the last one and its history.
const deployRecords = (file) => {
  const { history = [], ...last } = file && typeof file === 'object' ? file : {};
  return [last, ...(Array.isArray(history) ? history : [])].filter((record) => record && record.deployedAt && record.commit);
};

module.exports = { todaySummary, startOfLocalDay, deployRecords, decisionClosedAt, isJobRow };
