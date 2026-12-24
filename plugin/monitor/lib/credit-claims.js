// Who works on a task: a run on Console credit or an agent of the coordinator, never both. The run's row in agents.json is the claim, so the
// page, the list "Ready now" and monitor_status see it like any other work on the task.
//
// INTERFACE
//   takeTask(stateDir, { id, task, model, title })   true when the task is this run's now
//   dropTask(stateDir, id)                           it did not start after all: the row goes
//   endTask(stateDir, id, status)                    'done' | 'failed' | 'stopped'
//   touchTask(stateDir, id)                          it still works, said every minute: a row that is quiet for long holds nothing
//   closeLost(stateDir, isMine)                      the rows no run is behind: their server is gone, or it is this one and isMine(id) says no
//   isPastLife(at, now)                              a run that began then is over, whatever a file says
//   creditRunOn(agents, tasks)                       the row of a run that is on one of these tasks now, or null (hooks/record-agent.js)
//
// Each side writes its own claim under the lock of its file and only then looks at the other's: this one its row, the coordinator's hook its
// launch (hook-launches.json). So whichever comes second sees the first. When both come at the same moment both may step back; neither goes on.
const path = require('path');
const { updateJson } = require('./safe-write');
const { readStateJsonOr } = require('./state-file');
const { tasksOf } = require('./agent-tasks');
const { pidAlive } = require('./pid-alive');
const { oneProcess, ageSeconds } = require('./platform');

const LAUNCH_COUNTS_MS = 10 * 60 * 1000; // a launch that brought no agent by then was refused
// A run ends after 30 minutes, and lib/credit-watch.sh ends it 15 seconds later; its server touches the row every minute.
const RUN_LIVES_MS = 35 * 60 * 1000;
const QUIET_MS = 5 * 60 * 1000;
const NEVER_MS = 24 * 60 * 60 * 1000;
const isWithin = (at, ms, now) => Math.abs(now - Date.parse(at)) <= ms; // no for a time that is none, and for one far ahead
const isPastLife = (at, now = Date.now()) => !isWithin(at, RUN_LIVES_MS, now);
// The server that wrote the row still runs: its number is in use, and by a program that was there before the row. After a power cut the
// number soon belongs to something else, which began later.
const START_SLACK_MS = 2000; // ps counts whole seconds
const isServerThere = (row, now) => {
  if (!Number.isInteger(row.serverPid) || !pidAlive(row.serverPid)) return false;
  const [, , age] = String(oneProcess(row.serverPid) || '').trim().split(/\s+/);
  return now - ageSeconds(age || '') * 1000 <= Date.parse(row.startedAt) + START_SLACK_MS;
};
// Does this row still hold its task? A row that is touched does. A quiet one can belong to a computer that slept, whose run goes on: only
// then the system is asked. Nothing holds a task for more than a day.
const isHolding = (row, now = Date.now()) => (isWithin(row.updatedAt, QUIET_MS, now) && !isPastLife(row.startedAt, now)) || (isWithin(row.startedAt, NEVER_MS, now) && isServerThere(row, now));
const agentsFile = (stateDir) => path.join(stateDir, 'agents.json');
const rowIdOf = (id) => `credit-${id}`;
const isAt = (row, task) => Boolean(row) && typeof row === 'object' && row.status === 'working' && tasksOf(row).includes(task) && (row.credit !== true || isHolding(row));

const creditRunOn = (agents, tasks) => Object.values(agents || {}).find((row) => row && row.credit === true && tasks.some((task) => isAt(row, task))) || null;

const changeRow = (stateDir, id, change) => updateJson(agentsFile(stateDir), (agents) => {
  const row = agents[rowIdOf(id)];
  if (row?.status === 'working') agents[rowIdOf(id)] = { ...row, ...change, updatedAt: new Date().toISOString() };
});
const isLaunching = (stateDir, task, now) => Object.values(readStateJsonOr(path.join(stateDir, 'hook-launches.json'), {}))
  .some((launch) => launch && !launch.claimedBy && now - Date.parse(launch.at) <= LAUNCH_COUNTS_MS && tasksOf(launch).includes(task));

const takeTask = (stateDir, { id, task, model, title = '' }) => {
  const now = Date.now();
  let isTaken = false;
  updateJson(agentsFile(stateDir), (agents) => {
    if (Object.values(agents).some((row) => isAt(row, task))) return;
    const at = new Date(now).toISOString();
    agents[rowIdOf(id)] = { id: rowIdOf(id), role: 'executor', status: 'working', task, model, note: String(title).slice(0, 160), credit: true, serverPid: process.pid, startedAt: at, updatedAt: at };
    isTaken = true;
  });
  if (!isTaken) return false;
  if (!isLaunching(stateDir, task, now)) return true;
  updateJson(agentsFile(stateDir), (agents) => { delete agents[rowIdOf(id)]; });
  return false;
};
const dropTask = (stateDir, id) => updateJson(agentsFile(stateDir), (agents) => { delete agents[rowIdOf(id)]; });
const endTask = (stateDir, id, status) => changeRow(stateDir, id, { status, endedBy: 'credit', endedAt: new Date().toISOString() });
const touchTask = (stateDir, id) => changeRow(stateDir, id, {});

const closeLost = (stateDir, isMine = () => false) => {
  const hasRun = (row) => (row.serverPid === process.pid ? isMine(String(row.id).slice('credit-'.length)) : Number.isInteger(row.serverPid) && pidAlive(row.serverPid) && isHolding(row));
  const isLost = (row) => row && row.credit === true && row.status === 'working' && !hasRun(row);
  if (!Object.values(readStateJsonOr(agentsFile(stateDir), {})).some(isLost)) return;
  const at = new Date().toISOString();
  updateJson(agentsFile(stateDir), (agents) => { for (const [id, row] of Object.entries(agents)) if (isLost(row)) agents[id] = { ...row, status: 'stopped', endedBy: 'credit', endedAt: at, updatedAt: at }; });
};

module.exports = { takeTask, dropTask, endTask, touchTask, closeLost, creditRunOn, isPastLife, RUN_LIVES_MS };
