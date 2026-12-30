// The expected finish time of everything that runs now (the ETA counter of the health strip). Pure: the scheduler service passes in
// the state, the duration table and the clock; nothing here reads a file or the network.
//
// A chain is one task's way to the live site: the agent that runs now, its review, the fast Gate and the Merge, and then the shared
// tail, ONE MAIN Gate and ONE Deploy for every task of the batch. Chains run in parallel, so the ETA is the longest chain.
// Stages a task has already passed are skipped (the pipeline row's `step`: 0 build, 1 review, 2 fast Gate, 3 Merge, 4 MAIN, 5 Deploy).
// Agents with no task do not count. Minutes everywhere.
const RUNNING_SPREAD = 0.3; // the running stage is the least certain: +-30%
const FIXED_SPREAD = 0.15; // the stages still to come are medians of past runs: +-15%
const REMAINING_FLOOR = 0.15; // a running agent is never expected to finish in less than 15% of its usual time
const FALLBACK_REVIEW_MODEL = 'sonnet';
const DEFAULT_HIGH_LOAD = 8.5;
const SAMPLES_HIGH = 10;
const SAMPLES_MID = 3;
const MS_MIN = 60000;

const FAMILIES = ['fable', 'opus', 'sonnet', 'haiku'];
const familyOf = (model) => FAMILIES.find((f) => String(model || '').toLowerCase().includes(f)) || '';
const num = (v) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : NaN);
const at = (iso) => Date.parse(String(iso || '')) || 0;
const round1 = (x) => Math.round(x * 10) / 10;

// Minutes of one stage. Agent stages come from "build|model" / "review|model"; the rest from the shared names.
const minutesOf = (durations, key, fallbackKey) => {
  for (const k of [key, fallbackKey]) { const v = num(durations && durations[k]); if (v > 0) return v; }
  return 0;
};
// The time the coordinator set for an agent's run (agent.expectedMs: whole minutes, 1 to 360), in minutes; 0 when none.
const setMinutesOf = (agent) => { const ms = agent && agent.expectedMs; return Number.isInteger(ms) && ms >= MS_MIN && ms <= 360 * MS_MIN && ms % MS_MIN === 0 ? ms / MS_MIN : 0; };
const agentKey = (kind, model) => `${kind}|${familyOf(model)}`;

// Past runs behind one agent stage (state.timing.stage: "executor|fable": { n, ms }).
const agentSamples = (timing, role, model) => {
  const entry = timing && timing.stage && timing.stage[`${role}|${familyOf(model)}`];
  return entry && num(entry.n) > 0 ? num(entry.n) : 0;
};

// The stages of one chain from its current step to the Merge: { kind, id, model, expected, remaining, running, over }.
const stageList = (row, durations, now) => {
  const stages = [];
  const step = Number(row.step) || 0;
  const running = row.state === 'run';
  const since = at(row.since || row.startedAt);
  const agent = row.agent || null;

  // A local (monitor-only) task has a build and a review, nothing after: no gate, merge, MAIN gate or deploy (0.2.41).
  for (let s = step; s <= (row.local ? 1 : 3); s += 1) {
    const current = s === step && running;
    const kind = s === 0 ? 'build' : s === 1 ? 'review' : s === 2 ? 'gateFast' : 'merge';
    const isAgentStage = s <= 1;
    // The agent that is on this stage now gives its own model; a stage still to come uses the usual model.
    const agentHere = current && isAgentStage && agent ? agent : null;
    const model = agentHere ? familyOf(agentHere.model) : (s === 1 ? FALLBACK_REVIEW_MODEL : familyOf(agent && agent.model));
    // The running agent's own expected time, when the coordinator set one, wins over the median (it never feeds the medians).
    const set = agentHere ? setMinutesOf(agentHere) : 0;
    const expected = set || (isAgentStage ? minutesOf(durations, agentKey(kind, model), `${kind}|${FALLBACK_REVIEW_MODEL}`) : minutesOf(durations, kind));
    if (!(expected > 0)) continue;
    if (!current) { stages.push({ kind, id: row.id, model: isAgentStage ? model : '', expected, remaining: expected, running: false, over: false }); continue; }
    const startedMs = agentHere ? at(agentHere.startedAt) || since : since;
    const elapsed = startedMs ? Math.max(0, (now - startedMs) / MS_MIN) : 0;
    const reported = agentHere ? num(agentHere.progress) : NaN;
    const done = Number.isFinite(reported) ? Math.min(1, Math.max(0, reported / 100)) : Math.min(1, elapsed / expected);
    const floor = expected * REMAINING_FLOOR;
    // A stage with no report counts down its usual time; one with a report counts the share left.
    const remaining = Math.max(floor, Number.isFinite(reported) ? expected * (1 - done) : expected - elapsed);
    stages.push({ kind, id: row.id, model: isAgentStage ? model : '', expected, remaining, running: true, over: elapsed > expected, progress: Number.isFinite(reported) ? Math.round(done * 100) : null, elapsed });
  }
  return stages;
};

// Rows that are in the pipeline: running now, or between two stages (step 1 or later). A task that has not started does not count.
// A local task at step 2 only waits to be marked Done: nothing is left to time.
const liveRows = (rows) => (rows || []).filter((row) => row && (row.state === 'run' || (row.state === 'wait' && Number(row.step) >= 1)) && Number(row.step) <= (row.local ? 1 : 5));

const spread = (stage) => (stage.running ? RUNNING_SPREAD : FIXED_SPREAD);

const computeEta = ({ rows, durations, timing, now = Date.now(), load, highLoad = DEFAULT_HIGH_LOAD } = {}) => {
  // a planner or a researcher shown on a row (`aside`) runs no step: the task is timed as waiting at it
  // a task on Console credit that waits between two runs (stepKind) runs nothing, and nobody knows when it goes on
  const live = liveRows((rows || []).filter((row) => !(row && row.agent && row.agent.credit && ['wait', 'owner', 'turn'].includes(row.agent.stepKind))).map((row) => (row && row.aside ? { ...row, state: 'wait', agent: null, since: '' } : row)));
  if (!live.length) return { idle: true };
  const chains = live.map((row) => ({ id: row.id, step: Number(row.step) || 0, local: !!row.local, stages: stageList(row, durations, now) }));
  const shipped = chains.filter((c) => !c.local); // only these go through the MAIN gate and the deploy

  const needsMain = shipped.some((c) => c.step <= 4);
  const mainRunning = needsMain && !shipped.some((c) => c.step < 4) ? live.find((r) => Number(r.step) === 4 && r.state === 'run') : null;
  const gateFull = minutesOf(durations, 'gateFull');
  const deploy = minutesOf(durations, 'deploy');
  const tail = [];
  if (needsMain && gateFull > 0) {
    const elapsed = mainRunning ? Math.max(0, (now - (at(mainRunning.since) || now)) / MS_MIN) : 0;
    tail.push({ kind: 'main', expected: gateFull, remaining: mainRunning ? Math.max(gateFull * REMAINING_FLOOR, gateFull - elapsed) : gateFull, running: false, over: false });
  }
  // the one deploy, once every shipped chain has reached it, counts down like the full gate
  const deployRunning = !shipped.some((c) => c.step < 5) ? live.find((r) => Number(r.step) === 5 && r.state === 'run') : null;
  if (deploy > 0 && shipped.length) {
    const elapsed = deployRunning ? Math.max(0, (now - (at(deployRunning.since) || now)) / MS_MIN) : 0;
    tail.push({ kind: 'deploy', expected: deploy, remaining: deployRunning ? Math.max(deploy * REMAINING_FLOOR, deploy - elapsed) : deploy, running: false, over: elapsed > deploy, covers: shipped.map((c) => c.id) });
  }
  // a project with no MAIN gate or deploy may have nothing left to time: no finish of "now"
  if (!tail.length && chains.every((c) => !c.stages.length)) return { idle: true };

  const sum = (stages, pick) => stages.reduce((total, s) => total + pick(s), 0);
  const nominal = (s) => s.remaining;
  const low = (s) => s.remaining * (1 - spread(s));
  const high = (s) => s.remaining * (1 + spread(s));
  // (0.2.42) A local chain ends at its review: the MAIN gate and the deploy tail come only after the shipped chains. Adding the tail
  // to the longest chain, local or not, put a local task's build+review in front of a MAIN gate it never waits for.
  const tailOf = (chain) => (chain.local ? [] : tail);
  const total = (chain, pick) => sum(chain.stages, pick) + sum(tailOf(chain), pick);
  let critical = null;
  for (const chain of chains) {
    const mid = total(chain, nominal);
    if (!critical || mid > critical.mid) critical = { chain, mid };
  }
  const lo = Math.max(...chains.map((c) => total(c, low)));
  const hi = Math.max(...chains.map((c) => total(c, high)));
  const minutes = critical.mid;
  const criticalStages = [...critical.chain.stages, ...tailOf(critical.chain)];

  const running = critical.chain.stages.find((s) => s.running) || null;
  const overdue = chains.some((c) => c.stages.some((s) => s.running && s.over)) || tail.some((s) => s.over);
  // Nothing runs at all (every live row waits between two stages): a finish time would only move forward and read as a promise.
  // waiting names the stage that has to start first (the critical chain's next stage, else the full gate or the deploy after it).
  const nextStage = criticalStages[0] || null;
  const waiting = live.some((row) => row.state === 'run') || !nextStage ? '' : nextStage.kind;

  // Confidence 1..3: the past runs behind the agent stage of the critical chain, less one for a stage that has barely begun and one
  // for a loaded machine; an agent past its usual time is the lowest.
  const agentStage = critical.chain.stages.find((s) => s.kind === 'build' || s.kind === 'review');
  const criticalRow = live.find((r) => r.id === critical.chain.id);
  const n = agentStage
    ? agentSamples(timing, agentStage.kind === 'build' ? 'executor' : 'reviewer', (criticalRow && criticalRow.agent && criticalRow.agent.model) || agentStage.model)
    : num(timing && timing.gate && timing.gate.n) || 0;
  let level = n >= SAMPLES_HIGH ? 3 : n >= SAMPLES_MID ? 2 : 1;
  const progress = running ? (running.progress != null ? running.progress : Math.round(Math.min(1, running.elapsed / running.expected) * 100)) : null;
  if (progress != null && progress < 10) level -= 1;
  const five = num(load && load.five);
  if (Number.isFinite(five) && five >= highLoad) level -= 1;
  if (overdue) level = 1;
  level = Math.min(3, Math.max(1, level));

  return {
    idle: false,
    at: new Date(now + minutes * MS_MIN).toISOString(),
    minutes: round1(minutes), lo: round1(lo), hi: round1(hi),
    overdue, waiting,
    confidence: { level, samples: n, progress, load: Number.isFinite(five) ? five : null },
    chain: critical.chain.id,
    stages: criticalStages.map((s) => ({ kind: s.kind, id: s.id || '', model: s.model || '', minutes: round1(s.remaining), running: !!s.running, over: !!s.over, ...(s.covers ? { covers: s.covers } : {}) })),
    chains: chains.map((c) => ({ id: c.id, minutes: round1(total(c, nominal)) })),
  };
};

module.exports = { computeEta, liveRows, familyOf };
