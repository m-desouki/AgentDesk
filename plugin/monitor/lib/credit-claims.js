// Who works on a task: a run on Console credit or an agent of the coordinator, never both. The run's row in agents.json is the claim, so the
// page, the list "Ready now" and monitor_status see it like any other work on the task.
//
// INTERFACE
//   takeTask(stateDir, { id, task, model, title, expectedMs })   true when the task is this run's now. expectedMs: the time its description gives it, or 0
//   dropTask(stateDir, id)                           it did not start after all: the row goes
//   endTask(stateDir, id, status, { model, step, notStarted })  'done' | 'failed' | 'stopped'; the row names the model that did the work again.
//                                                    notStarted: why the run never began, a code of credit.refusals
//   touchTask(stateDir, id, isWaiting)               it still works, said every minute: a row that is quiet for long holds nothing. isWaiting: between two
//                                                    runs, for as long as that takes, so the longest time of a run does not end it
//   closeLost(stateDir, isMine) -> Promise           the rows no run is behind: their server is gone, or it is this one and isMine(id) says no
//   stepTask(stateDir, id, { model, step, kind, isFree })   the next run on the same task has begun: a review, or a fix after one (kind; step is its
//                                                    word). Or it waits: kind 'wait', 'owner' or 'turn' (a place), and isFree when nothing of it was done yet. Then the row
//                                                    goes with its server, for any row of an ended worker keeps the task from beginning by itself
//                                                    (scheduler/credit-fit.js). A row that waited keeps hasWaited: its time is no usual time
//   isPastLife(at, now, lifeMs)                      a run that began then is over, whatever a file says
//   creditRunOn(agents, tasks)                       the row of a run that is on one of these tasks now, or null (hooks/record-agent.js)
//
// Each side writes its own claim under the lock of its file and only then looks at the other's: this one its row, the coordinator's hook its
// launch (hook-launches.json). So whichever comes second sees the first. When both come at the same moment both may step back; neither goes on.
const path = require('path');
const { updateJson } = require('./safe-write');
const { readStateJsonOr } = require('./state-file');
const { tasksOf } = require('./agent-tasks');
const { pidAlive } = require('./pid-alive');
const { oneProcess, oneProcessAsync, ageSeconds } = require('./platform');
const { LONGEST_RUN_MINUTES } = require('./credit-models');

const LAUNCH_COUNTS_MS = 10 * 60 * 1000; // a launch that brought no agent by then was refused
// A run ends after its model's time, and lib/credit-watch.sh ends it 15 seconds later; its server touches the row every minute.
const lifeOf = (minutes) => (minutes + 5) * 60 * 1000;
const RUN_LIVES_MS = lifeOf(LONGEST_RUN_MINUTES);
const QUIET_MS = 5 * 60 * 1000;
const NEVER_MS = 24 * 60 * 60 * 1000;
const isWithin = (at, ms, now) => Math.abs(now - Date.parse(at)) <= ms; // no for a time that is none, and for one far ahead
const isPastLife = (at, now = Date.now(), lifeMs = RUN_LIVES_MS) => !isWithin(at, lifeMs, now);
// The server that wrote the row still runs: its number is in use, and by a program that was there before the row. After a power cut the
// number soon belongs to something else, which began later.
const START_SLACK_MS = 2000; // ps counts whole seconds
// line: what `ps` printed about it. askedAt: a time before `ps` was asked, so that a slow answer makes no server younger than it is.
const isServerThere = (row, askedAt, line) => {
  const [pid, , age] = String(line || '').trim().split(/\s+/);
  const seconds = Number(pid) === row.serverPid ? ageSeconds(age) : NaN;
  // `ps` says nothing (refused, or it hangs): an unknown is no reason to take the task from a run that can still be on
  if (Number.isNaN(seconds)) return !isPastLife(row.waitedAt || row.stepAt || row.startedAt, askedAt);
  return askedAt - seconds * 1000 <= Date.parse(row.startedAt) + START_SLACK_MS;
};
// Does this row still hold its task? A row that is touched does. A quiet one can belong to a computer that slept, whose run goes on: only
// then the system is asked. Nothing holds a task for more than a day.
const isTouched = (row, now) => isWithin(row.updatedAt, QUIET_MS, now) && !isPastLife(row.waitedAt || row.stepAt || row.startedAt, now);
const canBeThere = (row, now) => isWithin(row.startedAt, NEVER_MS, now) && Number.isInteger(row.serverPid) && pidAlive(row.serverPid);
// For the hook alone. Claude Code ends it after 10 seconds, and a hook that was ended refuses no launch: so all its questions to `ps` share
// one short time, and each server is asked about once. What there was no time for is unknown.
const HOOK_LOOK_MS = 3000;
const oneLook = () => {
  const askedAt = Date.now();
  const lines = new Map();
  const lineOf = (pid) => {
    const left = askedAt + HOOK_LOOK_MS - Date.now();
    if (!lines.has(pid)) lines.set(pid, left > 0 ? oneProcess(pid, left) : '');
    return lines.get(pid);
  };
  return (row) => isTouched(row, askedAt) || (canBeThere(row, askedAt) && isServerThere(row, askedAt, lineOf(row.serverPid)));
};
// For the server, which waits for no `ps` in place: a quiet row holds until closeLost has found that its server is gone.
const mayHold = (row, now = Date.now()) => isTouched(row, now) || canBeThere(row, now);
const agentsFile = (stateDir) => path.join(stateDir, 'agents.json');
const rowIdOf = (id) => `credit-${id}`;
const isAt = (row, task, holds) => Boolean(row) && typeof row === 'object' && row.status === 'working' && tasksOf(row).includes(task) && (row.credit !== true || holds(row));

const creditRunOn = (agents, tasks) => {
  const isHolding = oneLook();
  return Object.values(agents || {}).find((row) => row && row.credit === true && tasks.some((task) => isAt(row, task, isHolding))) || null;
};

const changeRow = (stateDir, id, change) => updateJson(agentsFile(stateDir), (agents) => {
  const row = agents[rowIdOf(id)];
  if (row?.status === 'working') agents[rowIdOf(id)] = { ...row, ...change, updatedAt: new Date().toISOString() };
});
const isLaunching = (stateDir, task, now) => Object.values(readStateJsonOr(path.join(stateDir, 'hook-launches.json'), {}))
  .some((launch) => launch && !launch.claimedBy && now - Date.parse(launch.at) <= LAUNCH_COUNTS_MS && tasksOf(launch).includes(task));

const takeTask = (stateDir, { id, task, model, title = '', expectedMs = 0 }) => {
  const now = Date.now();
  let isTaken = false;
  updateJson(agentsFile(stateDir), (agents) => {
    if (Object.values(agents).some((row) => isAt(row, task, mayHold))) return;
    const at = new Date(now).toISOString();
    agents[rowIdOf(id)] = { id: rowIdOf(id), role: 'executor', status: 'working', task, model, note: String(title).slice(0, 160), ...(expectedMs ? { expectedMs } : {}), credit: true, stepKind: 'build', serverPid: process.pid, startedAt: at, updatedAt: at };
    isTaken = true;
  });
  if (!isTaken) return false;
  if (!isLaunching(stateDir, task, now)) return true;
  updateJson(agentsFile(stateDir), (agents) => { delete agents[rowIdOf(id)]; });
  return false;
};
const dropTask = (stateDir, id) => updateJson(agentsFile(stateDir), (agents) => { delete agents[rowIdOf(id)]; });
const endTask = (stateDir, id, status, row = {}) => changeRow(stateDir, id, { ...row, status, endedBy: 'credit', endedAt: new Date().toISOString() });
const HOLDS = ['wait', 'owner', 'turn'];
const stepTask = (stateDir, id, { model, step, kind, isFree = false }) => changeRow(stateDir, id, { model, step, stepKind: kind, ...(HOLDS.includes(kind) ? { hasWaited: true } : {}), isFree: isFree || undefined, waitedAt: undefined, stepAt: new Date().toISOString() });
const touchTask = (stateDir, id, isWaiting = false) => changeRow(stateDir, id, isWaiting ? { waitedAt: new Date().toISOString() } : {});

// `ps` is asked first, without waiting in place and without the lock. Then the rows are read again, for they may have changed meanwhile;
// a quiet one whose server was not asked about stays until the next look.
const closeLost = async (stateDir, isMine = () => false) => {
  const isAtWork = (row) => row && row.credit === true && row.status === 'working';
  const rowsAtWork = () => Object.values(readStateJsonOr(agentsFile(stateDir), {})).filter(isAtWork);
  const isQuiet = (row, now) => row.serverPid !== process.pid && !isTouched(row, now) && canBeThere(row, now);
  const askedAt = Date.now();
  const pids = [...new Set(rowsAtWork().filter((row) => isQuiet(row, askedAt)).map((row) => row.serverPid))];
  const lines = new Map(await Promise.all(pids.map(async (pid) => [pid, await oneProcessAsync(pid)])));
  const hasRun = (row, now = Date.now()) => {
    if (row.serverPid === process.pid) return isMine(String(row.id).slice('credit-'.length));
    if (isQuiet(row, now)) return !lines.has(row.serverPid) || isServerThere(row, askedAt, lines.get(row.serverPid));
    return isTouched(row, now) && Number.isInteger(row.serverPid) && pidAlive(row.serverPid);
  };
  const isLost = (row) => isAtWork(row) && !hasRun(row);
  if (!rowsAtWork().some(isLost)) return;
  const at = new Date().toISOString();
  updateJson(agentsFile(stateDir), (agents) => { for (const [id, row] of Object.entries(agents)) if (isLost(row)) { if (row.isFree === true) delete agents[id]; else agents[id] = { ...row, status: 'stopped', endedBy: 'credit', endedAt: at, updatedAt: at }; } });
};

module.exports = { takeTask, dropTask, endTask, stepTask, touchTask, closeLost, creditRunOn, isPastLife, lifeOf, RUN_LIVES_MS };
