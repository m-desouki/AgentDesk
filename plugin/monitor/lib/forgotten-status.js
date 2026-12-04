// Tasks whose code is on main while their backlog status still says the work is open. On one day five tasks were
// merged and deployed, and the board kept them under "ready to start" for two hours because nobody set them to Done. The
// board shows a warning on such a task instead of being silently wrong; the backlog file itself is never changed here.
// No dependencies.
const OPEN_STATUSES = new Set(['To Do', 'In Progress']);

// merges: newest first, each { sha, date, backlogId } (server.js mainMerges). Returns Map(TASK-n -> { commit, date }) holding,
// for every task with an open status, the newest merge on main that carried it.
const mergedButOpen = (tasks, merges) => {
  const newestMerge = new Map();
  for (const merge of merges) {
    if (merge.backlogId && !newestMerge.has(merge.backlogId)) newestMerge.set(merge.backlogId, { commit: String(merge.sha || '').slice(0, 7), date: merge.date || '' });
  }
  const flagged = new Map();
  for (const task of tasks) {
    const id = String(task.id || '').toUpperCase();
    if (OPEN_STATUSES.has(task.status) && newestMerge.has(id)) flagged.set(id, newestMerge.get(id));
  }
  return flagged;
};

module.exports = { mergedButOpen, OPEN_STATUSES };
