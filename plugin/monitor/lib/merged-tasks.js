// Which backlog tasks a deploy closes, from the merge commits it carries (used by a project's record-deploy shim).
// Only subjects that start with "Merge TASK-n" or "Merge task/TASK-n" count (not any TASK-n mentioned in a message).
// "(backlog id TASK-m)" in the subject names the real backlog task when the branch number differs. A merge never closes a task
// created after it (the branch number ran ahead of the backlog) unless that marker names the task explicitly.
// commits: [{ subject, date }]; createdOf(id) -> ISO/"YYYY-MM-DD HH:mm" string or ''; the date rule is mergeFitsTask (lib/task-refs.js). Returns { ids, skipped: [{ id, reason }] }.
const MERGE_SUBJECT = /^Merge (?:task\/)?TASK-(\d+(?:\.\d+)*)/i;
const MARKER = /backlog id TASK-(\d+(?:\.\d+)*)/i;
const { mergeFitsTask, carriedTasksOf } = require('./task-refs');

// refCommits: Map(id -> sha prefix) of tasks whose own `commit:` names a commit. That commit closes that task, whatever its subject
// says, and a task that names a commit is not closed by another merge's subject. commits may carry sha and tip (second parent).
const closableTaskIds = (commits, createdOf = () => '', refCommits = new Map()) => {
  const ids = [];
  const skipped = [];
  const add = (id) => { if (!ids.includes(id)) ids.push(id); };
  for (const { subject = '', date = '', sha = '', tip = '' } of commits) {
    for (const id of carriedTasksOf(subject).map((task) => task.slice('TASK-'.length))) {
      if (refCommits.get(id)) skipped.push({ id, reason: 'names another commit' });
      else if (!mergeFitsTask({ date, annotated: false }, { created_date: createdOf(id) })) skipped.push({ id, reason: 'created after the merge' });
      else add(id);
    }
    const owner = [...refCommits].find(([, ref]) => ref && ((sha && sha.startsWith(ref)) || (tip && tip.startsWith(ref))));
    if (owner) { add(owner[0]); continue; }
    const m = subject.match(MERGE_SUBJECT);
    if (!m) continue;
    const marked = subject.match(MARKER);
    const id = marked ? marked[1] : m[1];
    if (refCommits.get(id)) { skipped.push({ id, reason: 'names another commit' }); continue; }
    if (ids.includes(id)) continue;
    if (!mergeFitsTask({ date, annotated: !!marked }, { created_date: createdOf(id) })) {
      skipped.push({ id, reason: 'created after the merge' });
      continue;
    }
    add(id);
  }
  return { ids, skipped };
};

module.exports = { closableTaskIds };
