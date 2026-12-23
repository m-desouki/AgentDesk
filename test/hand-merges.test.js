// A merge made by hand whose message names no task, on real git repositories. Git cannot tell «the task is merged» from «its first
// part is» (the same commits and refs until the second part is committed), nor always a revert, so such a merge is not matched to a
// task: a missed merge is better than a false one. What does match it is a "Commit:" line in the task.
// A branch named after the task (task-7) is matched by its tip, also in some of these cases; only those that stay silent are here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { git, makeProject, startScript, waitFor } = require('./helpers');

const MERGE_STEP = 4; // from here on the row says that the task is in main
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const taskFile = (n, status, notes = '') => `---\nid: TASK-${n}\ntitle: Work ${n}\nstatus: ${status}\ncreated_date: '2026-11-19T10:00:00Z'\nlabels: []\n---\n\n## Implementation Notes\n\n${notes}\n`;
const fileOf = (n) => `backlog/tasks/task-${n} - Work-${n}.md`;

const checkout = (root, ...args) => git(root, 'checkout', '-q', ...args);
const commit = (root, message) => { fs.writeFileSync(path.join(root, `${message.replace(/\W+/g, '-')}.txt`), message); git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', message); };
const mergeInto = (root, target, branch, message) => { checkout(root, target); git(root, 'merge', '-q', '--no-ff', '-m', message, branch); };
const work = (root, branch) => { checkout(root, '-b', branch); commit(root, 'the work'); };
const mergeByHand = (root, branch, message = 'bring it in') => mergeInto(root, 'main', branch, message);
const mainThroughOther = (root) => { mergeInto(root, 'other', 'main', "Merge branch 'main' into other"); checkout(root, 'main'); git(root, 'merge', '-q', '--ff-only', 'other'); };
const otherBranch = (root) => { checkout(root, '-b', 'other'); commit(root, 'other work'); checkout(root, 'main'); };
const colleaguePushes = (root) => {
  git(root, 'clone', '-q', '--bare', root, `${root}-origin`);
  git(root, 'remote', 'add', 'origin', `${root}-origin`);
  git(root, 'clone', '-q', `${root}-origin`, `${root}-colleague`);
  commit(`${root}-colleague`, 'from a colleague');
  git(`${root}-colleague`, 'push', '-q', 'origin', 'main');
  git(root, 'fetch', '-q', 'origin');
};
const pullWithMerge = (root) => { checkout(root, 'main'); commit(root, 'local commit'); git(root, 'pull', '-q', '--no-rebase', '--no-edit', 'origin', 'main'); };

const readTasks = async (t, project) => {
  const server = startScript(project, 'server.js', [], { env: { GIT_SSH_COMMAND: '/usr/bin/false' } });
  t.after(async () => {
    server.child.kill('SIGTERM');
    await server.exited;
    for (const suffix of ['', '-origin', '-colleague']) fs.rmSync(`${project.root}${suffix}`, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${project.port}/api/state`;
  await waitFor(async () => { try { return (await fetch(url)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  const state = await (await fetch(url)).json();
  return (id) => ({ step: state.pipeline.rows.find((r) => r.id === id)?.step ?? -1, reason: state.remaining.rows.find((r) => r.id === id)?.reason || '' });
};
const newProject = async (files) => { const port = await freePort(); return { ...makeProject({ withGit: true, config: { port }, files }), port }; };

// Each: the git work around the task's branch. The gate record then carries that branch's commit, as after a real gate.
const CASES = {
  'main merged into another branch, then fast-forwarded; the task\'s branch is new': (root, branch) => { otherBranch(root); commit(root, 'main moves'); git(root, 'branch', branch); mainThroughOther(root); },
  'main merged into another branch, then fast-forwarded; the task has work of its own': (root, branch) => { otherBranch(root); work(root, branch); checkout(root, 'main'); commit(root, 'main moves'); mainThroughOther(root); },
  'git pull with a merge commit; the task\'s branch is new from origin/main': (root, branch) => { colleaguePushes(root); git(root, 'branch', '--no-track', branch, 'origin/main'); pullWithMerge(root); },
  'git pull with a merge commit; the task has work of its own': (root, branch) => { work(root, branch); checkout(root, 'main'); colleaguePushes(root); pullWithMerge(root); },
  'a second part committed after the first was merged': (root, branch) => { work(root, branch); mergeByHand(root, branch); checkout(root, branch); commit(root, 'part two'); checkout(root, 'main'); },
  'a second part under way, nothing of it committed': (root, branch) => { work(root, branch); mergeByHand(root, branch); checkout(root, branch); fs.writeFileSync(path.join(root, 'part-two.txt'), 'x'); },
  'a newer commit on another branch': (root, branch) => { work(root, branch); mergeByHand(root, branch); checkout(root, '-b', 'more', branch); commit(root, 'more work'); checkout(root, 'main'); },
  'the merge names another task': (root, branch) => { work(root, branch); mergeByHand(root, branch, 'Merge TASK-9: a page'); },
  'a new branch without commits': (root, branch) => git(root, 'branch', branch),
  'the branch deleted after the merge': (root, branch) => { work(root, branch); mergeByHand(root, branch); git(root, 'tag', 'tested', branch); git(root, 'branch', '-d', branch); },
  'a squash merge': (root, branch) => { work(root, branch); checkout(root, 'main'); git(root, 'merge', '-q', '--squash', branch); git(root, 'commit', '-q', '-m', 'bring it in'); },
  'a rebase merge': (root, branch) => { work(root, branch); checkout(root, 'main'); commit(root, 'main moves'); checkout(root, branch); git(root, 'rebase', '-q', 'main'); checkout(root, 'main'); git(root, 'merge', '-q', '--ff-only', branch); },
  'a revert': (root, branch) => { work(root, branch); mergeByHand(root, branch); git(root, 'revert', '--no-edit', '-m', '1', 'HEAD'); },
  'a revert with a message of its own': (root, branch) => { work(root, branch); mergeByHand(root, branch); git(root, 'revert', '--no-commit', '-m', '1', 'HEAD'); git(root, 'commit', '-q', '-m', 'back to the old parser'); },
};
const SILENT_WHEN_NAMED = ['main merged into another branch, then fast-forwarded; the task has work of its own', 'git pull with a merge commit; the task has work of its own',
  'a second part committed after the first was merged', 'a new branch without commits', 'the branch deleted after the merge', 'a squash merge', 'a rebase merge'];

for (const [branch, names] of [['my-work', Object.keys(CASES)], ['task-7', SILENT_WHEN_NAMED]]) {
  for (const name of names) {
    test(`not called merged (branch ${branch}): ${name}`, async (t) => {
      const project = await newProject({ [fileOf(7)]: taskFile(7, 'In Progress'), [fileOf(9)]: taskFile(9, 'Done') });
      CASES[name](project.root, branch);
      const tested = git(project.root, 'for-each-ref', '--format=%(objectname:short)', `refs/heads/${branch}`, 'refs/tags/tested');
      const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60000).toISOString();
      fs.mkdirSync(project.stateDir, { recursive: true });
      fs.writeFileSync(path.join(project.stateDir, 'checks.json'), JSON.stringify({ 'TASK-7': { task: 'TASK-7', result: 'passed', commit: tested, startedAt: at(30), finishedAt: at(20) } }));
      const { step, reason } = (await readTasks(t, project))('TASK-7');
      assert.ok(step >= 0 || reason, 'the task is on the page');
      assert.ok(step < MERGE_STEP && reason !== 'merged', `step ${step}, reason "${reason}"`);
    });
  }
}

test('a "Commit:" line in the task says which merge holds it: the merge commit or the merged one, also after the branch is deleted', async (t) => {
  const project = await newProject({ [fileOf(5)]: taskFile(5, 'To Do'), [fileOf(6)]: taskFile(6, 'In Progress'), [fileOf(7)]: taskFile(7, 'To Do') });
  const { root } = project;
  const shas = ['first', 'second'].map((branch) => {
    checkout(root, '-b', branch, 'main'); commit(root, branch); mergeByHand(root, branch); git(root, 'branch', '-d', branch);
    return { merge: git(root, 'rev-parse', '--short', 'HEAD'), merged: git(root, 'rev-parse', '--short', 'HEAD^2') };
  });
  fs.writeFileSync(path.join(root, fileOf(5)), taskFile(5, 'To Do', `Commit: ${shas[0].merge}`));
  fs.writeFileSync(path.join(root, fileOf(6)), taskFile(6, 'In Progress', `Commit: ${shas[1].merged}`));
  const of = await readTasks(t, project);
  assert.deepEqual(['TASK-5', 'TASK-6', 'TASK-7'].map((id) => of(id).reason === 'merged'), [true, true, false]);
});
