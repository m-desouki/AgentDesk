// Which tasks a stopped or failed agent still holds, because work of its own may be lying about. Reads git, writes nothing.
//
// Looked at, for each such record: the branches and worktrees named after a task it names (task-n, task/TASK-n, ...), the worktrees its brief
// or its row names, and its own isolation worktree and branch, which Claude Code names after the agent (agent-<id>, worktree-agent-<id>).
// A commit that is not on the main branch, or a worktree that is not clean, holds every task of the record. So does git when it cannot be read.
const path = require('path');
const { tasksOf, namesTask } = require('../agent-tasks');
const { isBranchName } = require('../branch-name');

const ENDED = ['stopped', 'failed'];
const isEnded = (worker) => ENDED.includes(worker.status);
const tasksOfWorker = (worker) => tasksOf({ task: worker.taskId, alsoTasks: worker.alsoTasks });

// records[...].agentId is missing on a row recorded by hand, which has no isolation worktree
const isolationNames = (agentId) => (agentId ? [`agent-${agentId}`, `worktree-agent-${agentId}`] : []);

const worktreesOf = (porcelain) => porcelain.split(/\n\n+/).map((block) => ({
  path: (/^worktree (.+)$/m.exec(block) || [])[1],
  branch: (/^branch refs\/heads\/(.+)$/m.exec(block) || [])[1] || '',
})).filter((worktree) => worktree.path);

// git(dir, args) -> Promise<{ ok, out }>. records: agents.json by row id, for the worktrees a brief named. ids: only records that name one of
// these are looked at. -> Set of task ids
const unfinishedTasks = async ({ workers, records = {}, ids, git, root, mainBranch }) => {
  const ended = workers.filter((worker) => worker && isEnded(worker) && tasksOfWorker(worker).some((id) => ids.has(id)));
  const held = new Set();
  if (!ended.length) return held;
  const listed = await git(root, ['worktree', 'list', '--porcelain']);
  const refs = await git(root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']);
  if (!listed.ok || !refs.ok) return new Set(ended.flatMap(tasksOfWorker));
  const worktrees = worktreesOf(listed.out);
  const branches = refs.out.split('\n').filter(Boolean);

  const seen = new Map();
  const once = (key, look) => { if (!seen.has(key)) seen.set(key, look()); return seen.get(key); };
  // a main branch that is no branch name never reaches git (it could be read as an option): nothing is then proven to be on it
  const isMerged = async (dir, ref) => { if (!isBranchName(mainBranch)) return false; const count = await git(dir, ['rev-list', '--count', `${mainBranch}..${ref}`]); return count.ok && count.out.trim() === '0'; };
  // --untracked-files: said here, so status.showUntrackedFiles=no hides no new file
  const isClean = async (dir) => { const status = await git(dir, ['status', '--porcelain', '--untracked-files=normal']); return status.ok && !status.out.trim() && isMerged(dir, 'HEAD'); };

  for (const worker of ended) {
    const tasks = tasksOfWorker(worker);
    const record = records[worker.name];
    const named = new Set([...(worker.worktrees || []), ...(record?.worktrees || []), ...isolationNames(record?.agentId)]);
    const isOfRecord = (name) => named.has(name) || tasks.some((id) => namesTask(name, id));
    const checks = [
      ...branches.filter(isOfRecord).map((branch) => once(`branch ${branch}`, () => isMerged(root, `refs/heads/${branch}`))),
      ...worktrees.filter((w) => isOfRecord(path.basename(w.path)) || (w.branch && isOfRecord(w.branch))).map((w) => once(`folder ${w.path}`, () => isClean(w.path))),
    ];
    if ((await Promise.all(checks)).includes(false)) for (const id of tasks) held.add(id);
  }
  return held;
};

module.exports = { unfinishedTasks, isEnded };
