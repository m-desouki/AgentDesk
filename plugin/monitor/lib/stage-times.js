// How long each step of a task's pipeline took, in milliseconds, from records that already exist. A step with no record gets
// null: the page then shows nothing for it. Nothing here is estimated. Pure: no I/O, no clock. No dependencies.
//
//   0 build        the run time of the task's finished agents that are not reviewers (started → ended), added up
//   1 review       the same for its reviewers
//   2 task gate    the seconds the task's last gate recorded
//   3 merge        from the end of that gate to the merge commit (how long the task waited to be merged)
//   4 full gate    the seconds of the full gate, when that gate's commit contains the merge
//   5 deploy       the run time of the task's finished deploy agents (ids that start with "deploy-")
//   6 live check   no record of its own: always null
// A local task (no branch, nothing to merge) has only the first two.
const STEP_COUNT = 7;
const LOCAL_STEP_COUNT = 3;

const at = (value) => { const ms = Date.parse(value || ''); return Number.isFinite(ms) ? ms : null; };
const isDeployAgent = (agent) => /^deploy-/.test(agent.id || '');
const finished = (agent) => agent && agent.status && agent.status !== 'working';

// The run time of finished agents, added up; null when none of them has both a start and an end.
const runTime = (agents) => {
  let total = 0; let counted = 0;
  for (const agent of agents.filter(finished)) {
    const start = at(agent.startedAt); const end = at(agent.endedAt || agent.updatedAt);
    if (start === null || end === null || end < start) continue;
    total += end - start; counted += 1;
  }
  return counted ? total : null;
};
const gateTime = (check) => (check && (check.result === 'passed' || check.result === 'failed') && typeof check.seconds === 'number' && check.seconds >= 0 ? Math.round(check.seconds * 1000) : null);

// agents: the task's agent rows; check: its gate record; merge: { date } of its merge commit; fullGate: the MAIN gate record, only
// when its commit contains the merge; local: a task with nothing to gate, merge or deploy.
const stageTimes = ({ agents = [], check = null, merge = null, fullGate = null, local = false } = {}) => {
  const work = agents.filter((agent) => agent && !isDeployAgent(agent) && !agent.sideOf); // a helper ran inside its parent's time
  const times = new Array(local ? LOCAL_STEP_COUNT : STEP_COUNT).fill(null);
  times[0] = runTime(work.filter((agent) => agent.role !== 'reviewer'));
  times[1] = runTime(work.filter((agent) => agent.role === 'reviewer'));
  if (local) return times;
  times[2] = gateTime(check);
  const gateEnd = check && check.result === 'passed' ? at(check.finishedAt) : null;
  const merged = merge ? at(merge.date) : null;
  if (gateEnd !== null && merged !== null && merged >= gateEnd) times[3] = merged - gateEnd;
  times[4] = gateTime(fullGate);
  times[5] = runTime(agents.filter((agent) => agent && isDeployAgent(agent)));
  return times;
};

module.exports = { stageTimes, runTime, gateTime };
