// The results of work on Console credit for the page's list of live work (lib/credit-rows.js), the oldest first: those that wait (closedAt ''), and
// for a while the others. Pure: whoever knows which tasks are Done works it out, from what the work itself knows (lib/credit-service.js parts).
//   listResults({ folders, ended }, { closed, isClosed, now })
//     folders     the ended runs whose worktree is still there. ended: every ended run, `review` as in the service's state()
//     closed      a Map that the caller keeps: id -> when it was seen that it waits no more, '' while it waits
//     isClosed(task)   the task is Done, so nobody waits for its result, also while its folder is there
//     -> runs with wasWaiting: it was taken or dropped since `closed` was made
const CLOSED_SHOWN_MS = 30 * 60 * 1000; // as every finished task under Live operations, and every failed one
const FAILED_SHOWN_MS = 24 * 60 * 60 * 1000;

const listResults = ({ folders, ended }, { closed, isClosed = () => false, now = Date.now() }) => {
  // one that was over before it was first seen here was not closed just now
  for (const run of folders) if (!closed.has(run.id)) closed.set(run.id, isClosed(run.task) ? run.endedAt || run.at || new Date(0).toISOString() : '');
  const left = folders.filter(({ task }) => !isClosed(task)).map((run) => ({ ...run, review: 'waits', closedAt: '' }));
  for (const { id } of left) closed.set(id, '');
  const over = ended.filter((run) => !left.some(({ id }) => id === run.id)).map((run) => {
    const wasWaiting = closed.has(run.id);
    if (closed.get(run.id) === '') closed.set(run.id, new Date(now).toISOString());
    return { ...run, wasWaiting, closedAt: closed.get(run.id) || run.endedAt || run.at };
  }).filter((run) => now - Date.parse(run.closedAt) < (run.outcome === 'done' || run.wasWaiting ? CLOSED_SHOWN_MS : FAILED_SHOWN_MS));
  return [...left, ...over].sort((a, b) => a.at.localeCompare(b.at));
};

module.exports = { listResults };
