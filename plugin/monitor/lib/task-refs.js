// Which branch and which merge a backlog task is about, beyond branches named task/TASK-n. Pure: no I/O. No dependencies.
//
// In order, the first that applies:
//   1. a branch named after the task (task/TASK-12, task-12, TASK-12) that exists;
//   2. what the task itself says: a "branch:" / "commit:" field in its frontmatter, or a "Branch: …" / "Commit: …" line in
//      its body (an implementation note, which the backlog CLI keeps);
//   3. the branch of a worktree that an agent of this task named in its brief (agents.json "worktrees").
// The merge is then the one the task's own commit names, else the one of that branch's tip, else the one whose subject names
// that branch ("Merge pull request #29 from owner/fix/x", "Merge branch 'fix/x'"), else the merge whose subject names the task.
const { timeOf } = require('./backlog-time');
const BRANCH_NAME = /^(?!.*\.\.)(?!\/)[\w.\/-]{1,120}$/;
const COMMIT_SHA = /^[0-9a-f]{7,40}$/i;
const REF_LINE = /^(?:[^\S\r\n\u2028\u2029]|[>*_-])*(branch|commit)[\s*_]*:[\s*_`]*([^\s`*]+)/gim;

const validBranch = (value) => (typeof value === 'string' && BRANCH_NAME.test(value.trim()) ? value.trim() : '');
const validCommit = (value) => (typeof value === 'string' && COMMIT_SHA.test(value.trim()) ? value.trim().toLowerCase() : '');

// { refBranch, refCommit } from a task's frontmatter (already parsed) and its body; '' where it names none.
const taskRefsOf = (text, meta = {}) => {
  const body = String(text || '').replace(/^---\n[\s\S]*?\n---\n?/, '');
  const lines = { branch: '', commit: '' };
  for (const found of body.matchAll(REF_LINE)) {
    const key = found[1].toLowerCase();
    if (!lines[key]) lines[key] = found[2];
  }
  return {
    refBranch: validBranch(meta.branch) || validBranch(lines.branch),
    refCommit: validCommit(meta.commit) || validCommit(lines.commit),
  };
};

// The branch a merge subject names: GitHub's "Merge pull request #n from <owner>/<branch>", git's "Merge branch '<branch>'".
const mergedBranchOf = (subject) => {
  const text = String(subject || '');
  const pull = /^Merge pull request #\d+ from [^/\s]+\/(\S+)/.exec(text);
  if (pull) return validBranch(pull[1]);
  const plain = /^Merge (?:remote-tracking )?branch '([^']+)'/.exec(text);
  return plain ? validBranch(plain[1].replace(/^origin\//, '')) : '';
};

// The task's branch, or ''. names = the task-named spellings (task/TASK-12, …); tips = Map of local branch -> sha.
const taskBranchOf = ({ id, names = [], task = {}, tips = new Map(), agents = [], worktrees = [], mainBranch = 'main' }) => {
  const named = names.find((name) => tips.has(name));
  if (named) return named;
  if (task.refBranch && task.refBranch !== mainBranch) return task.refBranch;
  const declared = new Set(agents.filter((agent) => agent && String(agent.task || '').toUpperCase() === id && Array.isArray(agent.worktrees)).flatMap((agent) => agent.worktrees));
  if (!declared.size) return '';
  const own = worktrees.find((wt) => declared.has(baseName(wt.path)) && wt.branch && wt.branch !== 'detached' && wt.branch !== mainBranch);
  return own ? own.branch : '';
};
// The task a branch is named for: task-12, task-12-short-words, credit/task-12-short-words, task/TASK-12 and TASK-12 count for
// TASK-12. The words after the number hold a letter (task-12-2fa counts), so task-12-3 is no task. '' when the name names no task.
const BRANCH_TASK = /^(?:(?:credit\/)?task-(\d+(?:\.\d+)*)(?:-(?=[\w.-]*[a-z])[\w.-]+)?|(?:task\/)?task-(\d+(?:\.\d+)*))$/i;
const taskIdOfBranch = (name) => {
  const found = BRANCH_TASK.exec(String(name || ''));
  return found ? `TASK-${found[1] || found[2]}` : '';
};
const baseName = (dir) => String(dir || '').split(/[\\/]/).filter(Boolean).pop() || '';

// The merge of a task on main, or null. merges = mainMerges() rows ({ sha, tip, subject, backlogId }).
// The commit a task names wins. A branch that still exists counts only by its current tip (a reopened task is not "merged" by
// an older merge); a branch that is gone (deleted after a pull request) by the merge subject that names it.
// putOnTip: the branch has no commit of its own at its tip (lib/merge-proof.js), so only a merge that names the task counts.
// A merge that was reverted (merge.undone) holds nothing.
const taskMergeOf = ({ id, branch = '', tip = '', refCommit = '', merges: all = [], task = null, putOnTip = false, tipMerged = false }) => {
  const merges = all.filter((m) => !m.undone);
  const named = refCommit ? merges.find((m) => m.sha.startsWith(refCommit) || (m.tip || '').startsWith(refCommit)) : null;
  if (named) return named;
  // a task a batch merge carried (carriedTasksOf) has no tip of its own on main: its row of that merge holds it
  const carried = () => merges.find((m) => m.carried && m.backlogId === id && mergeFitsTask(m, task)) || null;
  if (tip) return merges.find((m) => m.tip === tip && (!putOnTip || m.backlogId === id)) || (tipMerged ? carried() : null); // a tip that is not in main is new work: not merged
  const byName = branch ? merges.find((m) => mergedBranchOf(m.subject) === branch && mergeFitsTask(m, task)) : null;
  return byName || merges.find((m) => m.backlogId === id && mergeFitsTask(m, task)) || null;
};

// A merge cannot hold a task created after it: it is refused when it happened before the task's creation minute (created_date is
// the start of that minute). An explicit "(backlog id TASK-n)" marker (merge.annotated) is the exception. Unknown dates never block.
const mergeFitsTask = (merge, task) => {
  if (!merge || merge.annotated || !task) return true;
  const created = timeOf(task.created_date);
  const merged = Date.parse(merge.date || '');
  if (!Number.isFinite(created) || !Number.isFinite(merged)) return true;
  return !(merged < created);
};

// Which task each merge holds. A task's own `commit:` claims the merge it names (its sha or its branch tip), whatever the subject
// says; that merge then belongs to that task alone, and a task that names a commit gets no other merge by id. Any other merge keeps
// the backlog id it was given, cleared when that task was created after the merge (the branch number ran ahead of the backlog).
// Rows stay, so a merge still shows as a commit; it just names no task. tasks: iterable of backlog rows ({ id, created_date, refCommit }).
// The tasks a batch merge brought in along with its own (lib/merge-batch.js: a stacked branch has no merge commit of its own).
const CARRIED = /^Merge TASK-\d+(?:\.\d+)*: branch \S+ \(with (TASK-\d+(?:\.\d+)*(?:, TASK-\d+(?:\.\d+)*)*)\)$/i;
const carriedTasksOf = (subject) => ((CARRIED.exec(String(subject || '')) || [])[1] || '').toUpperCase().split(', ').filter(Boolean);

const claimMerges = (merges, tasks) => {
  const all = [...tasks];
  const byId = new Map(all.map((t) => [String(t.id || '').toUpperCase(), t]));
  const named = all.filter((t) => t.refCommit);
  const rows = merges.flatMap((m) => [m, ...carriedTasksOf(m.subject).map((id) => ({ ...m, branchId: id, backlogId: id, annotated: false, carried: true }))]);
  return rows.map((m) => {
    if (m.undone) return { ...m, backlogId: '' };
    const owner = !m.carried && named.find((t) => m.sha.startsWith(t.refCommit) || (m.tip || '').startsWith(t.refCommit));
    if (owner) return { ...m, backlogId: String(owner.id).toUpperCase(), claimed: true };
    const task = m.backlogId ? byId.get(m.backlogId) : null;
    return task && (task.refCommit || !mergeFitsTask(m, task)) ? { ...m, backlogId: '' } : m;
  });
};

module.exports = { taskIdOfBranch, mergeFitsTask, claimMerges, carriedTasksOf, taskRefsOf, mergedBranchOf, taskBranchOf, taskMergeOf, validBranch, validCommit };
