// The tasks a live gate holds besides the one its record is filed under (TASK-698). A batch writes ONE checks.json record, under its
// last task, with `batch` naming every merge it tests (lib/merge-batch.js, verify.js); the others only get a copy after a pass. Without
// this a batch member read as stalled while its gate ran.
//   1. a live record's `batch`: each task in it is in that gate (a stacked branch rides in the batch of the merge that brought it in);
//   2. the server's own running batch (auto-gate.json `running`), for its quick checks, its reruns and its bisect, when no record of a
//      gate holds the task: each of its tasks that the batch has not put out. A branch it left out (a conflict, a tip that moved; the
//      merge prints `merge: out of this run: TASK-n` at once, lib/merge-batch.js), one it blamed (its own record failed since the batch
//      began) and one already merged (the caller's isMerged) are out.
// -> Map TASK id -> { check } (the live record) or { since, gate } (the running batch, between two gates).
const upper = (id) => String(id || '').toUpperCase();
const ms = (iso) => Date.parse(iso || '') || 0;
const OUT_LINE = /^merge: out of this run: (TASK-\d+(?:\.\d+)*)\s*$/gim;

// The tasks a batch's log says are out of it so far.
const outOfRun = (log) => new Set([...String(log || '').matchAll(OUT_LINE)].map(([, id]) => upper(id)));

const gateMembers = ({ checks = {}, gateRunning, batchRun = null, outOfBatch = new Set(), isMerged = () => false }) => {
  const held = new Map();
  const live = Object.values(checks).filter((c) => c && typeof c === 'object' && gateRunning(c));
  // a gate that runs now beats one that waits for the machine
  live.sort((a, b) => Number(a.phase === 'queued') - Number(b.phase === 'queued'));
  for (const c of live) {
    if (!Array.isArray(c.batch)) continue;
    for (const id of c.batch.map(upper)) if (id !== upper(c.task) && !held.has(id)) held.set(id, { check: c });
  }
  if (!batchRun || !Array.isArray(batchRun.tasks) || !batchRun.tasks.length) return held;
  const tasks = batchRun.tasks.map(upper);
  const startedAt = ms(batchRun.startedAt);
  // a gate of this batch that runs now (a bisect step on a prefix): the members after the prefix are still in the batch
  const ownGate = live.find((c) => tasks.includes(upper(c.task)) && ms(c.startedAt || c.queuedAt) >= startedAt);
  const blamed = (id) => checks[id] && checks[id].result === 'failed' && ms(checks[id].finishedAt) >= startedAt;
  const still = tasks.filter((id) => !outOfBatch.has(id) && !isMerged(id) && !blamed(id));
  // between two gates the row names the last task still in the batch: the next gate is filed under it
  const gate = still[still.length - 1];
  for (const id of still) {
    if (held.has(id)) continue;
    const own = checks[id];
    if (own && gateRunning(own)) continue; // its own record says it
    held.set(id, ownGate ? { check: ownGate } : { since: batchRun.startedAt || '', gate });
  }
  return held;
};

// Does a gate or batch hold or queue this task now, so that «Remaining» may say it «waits for the merge»? The rule of lib/work-events.js
// holdsOf, made tighter: a gate holds only the tasks of its own record (its task and its `batch`), the server's batch only the tasks still
// in it (gateMembers: not put out, blamed or merged), and the next batch only a task «Ready now» lists for the gate while autoGate is on
// and the batch has not tried its branch already. A gate of other tasks, or a batch whose process is gone, holds nothing.
// members: gateMembers' map; facts: the work watch's last stopFacts; triedAlready(id): the auto gate said it tried this branch.
const GATE_ACTIONS = new Set(['task-gate', 'merge']);
const holdsForMerge = (id, { checks = {}, gateRunning, members = new Map(), facts = null, autoGateOn = false, triedAlready = () => false }) => {
  const key = upper(id);
  if (members.has(key)) return true;
  if (checks[key] && gateRunning(checks[key])) return true;
  const ready = facts ? [...(facts.ready || []), ...(facts.idle || [])].some((line) => GATE_ACTIONS.has(line.action) && upper(line.item) === key) : false;
  return Boolean(autoGateOn && ready && !triedAlready(key));
};

// A recorded wait (lib/task-waits.js) that may have stopped being true: set before the task's latest step, for a review the task is
// past, or while a gate that holds the task runs. One rule for the pipeline row and «Remaining» (server.js).
const isOutdatedWait = (wait, { stepAt = 0, step = 0, inRunningGate = false } = {}) => !wait || ms(wait.at) < stepAt || (wait.on === 'review' && step > 1) || inRunningGate;

module.exports = { gateMembers, holdsForMerge, outOfRun, isOutdatedWait, OUT_LINE };
