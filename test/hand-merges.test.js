// A merge made by hand whose message names no task, on real git repositories. Git cannot tell «the task is merged» from «its first
// part is» (the same commits and refs until the second part is committed), nor always a revert, so such a merge is not matched to a
// task: a missed merge is better than a false one. What does match it is a "Commit:" line in the task.
// A branch named after the task (task-7) is matched by its tip, when the tip was committed on that branch and the merge was not
// reverted (lib/merge-proof.js). What it still gets wrong is in docs/KNOWN-ISSUES.md, 16.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { git, makeProject, runScript, startScript, waitFor, freshPort } = require('./helpers');
const { isPutOnTip, undoneBy } = require('../plugin/monitor/lib/merge-proof');
const { createRevertLookup, RETRY_MS } = require('../plugin/monitor/lib/revert-lookup');

const MERGE_STEP = 4; // from here on the row says that the task is in main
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

const readTasks = async (t, project, env = {}) => {
  const server = startScript(project, 'server.js', [], { env: { GIT_SSH_COMMAND: '/usr/bin/false', ...env } });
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
const newProject = async (files) => { const port = freshPort(); return { ...makeProject({ withGit: true, config: { port }, files }), port }; };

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
  'a new branch at the tip of an older merge': (root, branch) => { work(root, 'elsewhere'); mergeByHand(root, 'elsewhere'); git(root, 'branch', branch, 'elsewhere'); },
  'the branch deleted after the merge': (root, branch) => { work(root, branch); mergeByHand(root, branch); git(root, 'tag', 'tested', branch); git(root, 'branch', '-d', branch); },
  'a squash merge': (root, branch) => { work(root, branch); checkout(root, 'main'); git(root, 'merge', '-q', '--squash', branch); git(root, 'commit', '-q', '-m', 'bring it in'); },
  'a rebase merge': (root, branch) => { work(root, branch); checkout(root, 'main'); commit(root, 'main moves'); checkout(root, branch); git(root, 'rebase', '-q', 'main'); checkout(root, 'main'); git(root, 'merge', '-q', '--ff-only', branch); },
  'a revert': (root, branch) => { work(root, branch); mergeByHand(root, branch); git(root, 'revert', '--no-edit', '-m', '1', 'HEAD'); },
  'a revert with a message of its own': (root, branch) => { work(root, branch); mergeByHand(root, branch); git(root, 'revert', '--no-commit', '-m', '1', 'HEAD'); git(root, 'commit', '-q', '-m', 'back to the old parser'); },
};
const WRONG_WHEN_NAMED = ['a second part under way, nothing of it committed', 'a newer commit on another branch', 'a revert with a message of its own'];
const BY_ITS_TIP = 'the merge names another task'; // the branch is named after the task and its work is in main, whatever the title says
const SILENT_WHEN_NAMED = Object.keys(CASES).filter((name) => ![...WRONG_WHEN_NAMED, BY_ITS_TIP].includes(name));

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

test('a named branch merged by hand is on the merge step, however its commits got there', async (t) => {
  const onBranch = {
    1: (root, branch) => work(root, branch),
    2: (root, branch) => { checkout(root, '-b', branch); commit(root, 'two'); git(root, 'commit', '-q', '--amend', '-m', 'two again'); },
    3: (root, branch) => { git(root, 'branch', branch); commit(root, 'main moves'); checkout(root, branch); commit(root, 'three'); git(root, 'rebase', '-q', 'main'); },
    4: (root, branch) => { checkout(root, '-b', 'spare'); commit(root, 'four'); checkout(root, '-b', branch, 'main'); commit(root, 'four b'); git(root, 'cherry-pick', 'spare'); },
    5: (root, branch) => { checkout(root, '-b', 'draft'); commit(root, 'five'); git(root, 'branch', '-m', 'draft', branch); },
    6: (root, branch) => { git(root, 'worktree', 'add', '-q', '-b', branch, 'worktrees/six'); commit(path.join(root, 'worktrees', 'six'), 'six'); },
    7: (root, branch) => { checkout(root, '-b', branch); commit(root, 'seven'); git(root, 'reflog', 'expire', '--expire=now', '--all'); },
    8: (root, branch) => { git(root, 'config', 'core.logAllRefUpdates', 'false'); checkout(root, '-b', branch); commit(root, 'eight'); git(root, 'config', '--unset', 'core.logAllRefUpdates'); },
    9: (root, branch) => { git(root, 'push', '-q', 'origin', `main:refs/heads/${branch}`); const other = `${root}-colleague`; git(other, 'fetch', '-q'); checkout(other, branch); commit(other, 'nine'); git(other, 'push', '-q', 'origin', branch); git(root, 'fetch', '-q'); checkout(root, branch); },
  };
  const ids = Object.keys(onBranch).map(Number);
  const project = await newProject({ ...Object.fromEntries([...ids, 10, 11].map((n) => [fileOf(n), taskFile(n, 'In Progress')])) });
  const { root } = project;
  fs.appendFileSync(path.join(root, '.gitignore'), 'worktrees/\n'); git(root, 'commit', '-q', '-am', 'ignore');
  colleaguePushes(root); checkout(root, 'main');
  for (const n of ids) { checkout(root, 'main'); onBranch[n](root, `task-${n}`); mergeByHand(root, `task-${n}`); }
  // reverted, and the revert reverted; and once more reverted
  const undo = (...what) => git(root, 'revert', '--no-edit', ...what);
  for (const n of [10, 11]) { checkout(root, '-b', `task-${n}`); commit(root, `work ${n}`); mergeByHand(root, `task-${n}`); undo('-m', '1', 'HEAD'); undo('HEAD'); }
  undo('HEAD');
  const of = await readTasks(t, project);
  assert.deepEqual([...ids, 10, 11].map((n) => [n, of(`TASK-${n}`).step === MERGE_STEP]), [...ids, 10, 11].map((n) => [n, n !== 11]));
  const { contradictions } = JSON.parse(runScript(project, 'survey.js', ['--json']).stdout);
  assert.deepEqual(contradictions.map((row) => Number(row.id.slice(5))).sort((a, b) => a - b), [...ids, 10], 'the survey says the same');
});

test('the agent of a new branch is not called finished because a merge brought in the commit it started from', async (t) => {
  const project = await newProject({ [fileOf(7)]: taskFile(7, 'In Progress') });
  CASES['main merged into another branch, then fast-forwarded; the task\'s branch is new'](project.root, 'task-7');
  const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60000).toISOString();
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({ a: { id: 'a', role: 'executor', status: 'working', task: 'TASK-7', startedAt: at(20), updatedAt: at(10), recordedBy: 'hook' } })); // quiet past MERGE_QUIET_MS, so only merge detection decides; a hook row is never unconfirmed
  await readTasks(t, project);
  const state = await (await fetch(`http://127.0.0.1:${project.port}/api/state`)).json();
  assert.equal(state.workers.find((w) => w.name === 'a').status, 'working');
  assert.equal(state.pipeline.rows.find((r) => r.id === 'TASK-7').step, 0);
});

// steps: what happens after the merge; the page tells what the last recorded deploy holds.
const AFTER_MERGE = {
  'reverted, then deployed': [['revert', 'deploy'], '', [], []],
  'deployed, then reverted': [['deploy', 'revert'], 'deployed', ['TASK-7'], []],
  'deployed, reverted, deployed again': [['deploy', 'revert', 'deploy'], '', [], []],
  'reverted, the revert reverted, then deployed': [['revert', 'reapply', 'deploy'], 'deployed', ['TASK-7'], []],
  'reverted, deployed, then the revert reverted': [['revert', 'deploy', 'reapply'], 'pending', [], ['TASK-7']],
};
for (const [name, [steps, deployState, today, waiting]] of Object.entries(AFTER_MERGE)) {
  test(`a merge that names its task, ${name}`, async (t) => {
    const project = await newProject({ [fileOf(7)]: taskFile(7, 'Done') });
    const { root } = project;
    checkout(root, '-b', 'my-work'); commit(root, 'the work');
    mergeByHand(root, 'my-work', 'Merge TASK-7: a page');
    fs.mkdirSync(project.stateDir, { recursive: true });
    const run = {
      revert: () => git(root, 'revert', '--no-edit', '-m', '1', 'HEAD'),
      reapply: () => git(root, 'revert', '--no-edit', 'HEAD'),
      deploy: () => assert.equal(runScript(project, 'record-deploy.js', ['r1', git(root, 'rev-parse', 'HEAD')]).status, 0),
    };
    for (const step of steps) run[step]();
    await readTasks(t, project);
    const state = await (await fetch(`http://127.0.0.1:${project.port}/api/state`)).json();
    assert.equal(state.tasks.find((task) => task.id === 'TASK-7').deployState, deployState);
    assert.deepEqual(state.today.deployedTasks, today);
    assert.deepEqual(state.deploy.pending.map((merge) => merge.id), waiting);
  });
}

test('«deployed today» counts a merge made before the earlier deploy was recorded, when only today\'s deploy holds it', async (t) => {
  const project = await newProject({ [fileOf(5)]: taskFile(5, 'Done') });
  const { root } = project;
  const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
  const yesterdayAt = (hour) => new Date(midnight.getTime() - (24 - hour) * 3600000).toISOString();
  const before = git(root, 'rev-parse', 'HEAD');
  checkout(root, '-b', 'my-work'); commit(root, 'the work');
  process.env.GIT_COMMITTER_DATE = yesterdayAt(10);
  try { mergeByHand(root, 'my-work', 'Merge TASK-5: a page'); } finally { delete process.env.GIT_COMMITTER_DATE; }
  fs.mkdirSync(project.stateDir, { recursive: true });
  // yesterday 11:00 an older commit (from before the merge) went live; today the merge did
  const deploy = { deployedAt: new Date().toISOString(), commit: git(root, 'rev-parse', 'HEAD'), history: [{ deployedAt: yesterdayAt(11), commit: before }] };
  fs.writeFileSync(path.join(project.stateDir, 'deploy.json'), JSON.stringify(deploy));
  await readTasks(t, project);
  const state = await (await fetch(`http://127.0.0.1:${project.port}/api/state`)).json();
  assert.deepEqual(state.today.deployedTasks, ['TASK-5']);
});

test('work that was reverted and came back with a new merge counts when the task names that merge, not when it names the old one', async (t) => {
  const project = await newProject({ [fileOf(5)]: taskFile(5, 'To Do'), [fileOf(6)]: taskFile(6, 'To Do') });
  const { root } = project;
  work(root, 'my-work'); mergeByHand(root, 'my-work');
  const old = git(root, 'rev-parse', '--short', 'HEAD');
  git(root, 'revert', '--no-edit', '-m', '1', 'HEAD');
  checkout(root, '-b', 'again'); git(root, 'cherry-pick', 'my-work'); mergeByHand(root, 'again');
  fs.writeFileSync(path.join(root, fileOf(5)), taskFile(5, 'To Do', `Commit: ${git(root, 'rev-parse', '--short', 'HEAD')}`));
  fs.writeFileSync(path.join(root, fileOf(6)), taskFile(6, 'To Do', `Commit: ${old}`));
  const of = await readTasks(t, project);
  assert.deepEqual(['TASK-5', 'TASK-6'].map((id) => of(id).reason === 'merged'), [true, false]);
});

test('a history made of reverts does not hold the server up', () => {
  // in a process of its own, which is ended when it takes too long
  const script = `const { undoneBy } = require(process.argv[1]);
    const sha = (i) => require('crypto').createHash('sha1').update(String(i)).digest('hex');
    const timed = (log, asked) => { const start = process.cpuUsage(); const isUndone = undoneBy(log); const found = asked.filter(isUndone).length; const { user, system } = process.cpuUsage(start); return [found, Math.round((user + system) / 1000)]; };
    const reverts = Array.from({ length: 60000 }, (_, i) => sha('r' + i) + '\\x1fThis reverts commit ' + sha(i) + '.\\n').join('\\x1e');
    const merges = Array.from({ length: 5000 }, (_, i) => sha(i));
    const lines = Array.from({ length: 300000 }, (_, i) => 'This reverts commit ' + sha(i) + '.').join('\\n');
    const alike = Array.from({ length: 60000 }, (_, i) => sha('s' + i) + '\\x1fThis reverts commit abcdef1' + sha(i).slice(0, 7 + i % 26) + '.\\n').join('\\x1e');
    const same = Array.from({ length: 5000 }, (_, i) => 'abcdef1' + sha('m' + i).slice(7));
    console.log(JSON.stringify([timed(reverts, []), timed(reverts, merges), timed(sha('one') + '\\x1f' + lines, merges), timed(alike, same)]));`;
  const run = spawnSync(process.execPath, ['-e', script, require.resolve('../plugin/monitor/lib/merge-proof')], { encoding: 'utf8', timeout: 15000 });
  assert.equal(run.signal, null, 'still running after 15 seconds');
  const results = JSON.parse(run.stdout);
  if (process.env.SHOW_TIMES) console.log(run.stdout);
  assert.deepEqual(results.map(([found]) => found), [0, 5000, 100, 0]);
  for (const [, ms] of results) assert.ok(ms < 2000, `${ms} ms`);
});

test('the search for reverts: once per commit; a failed one is no answer, and is made again after a pause only', async () => {
  const sha = (c) => c.repeat(40);
  const asked = [];
  let clock = 0;
  let ok = true;
  const lookup = createRevertLookup({ now: () => clock, readLog: async (commit) => { asked.push(commit[0]); return { ok, out: ok ? `${sha('9')}\x1fThis reverts commit ${sha('a')}.\n\x1e` : '' }; } });
  const isUndone = async (commit) => (await lookup.of(commit))(sha('a'));
  assert.deepEqual([await isUndone(sha('1')), await isUndone(sha('2')), await isUndone(sha('1'))], [true, true, true]);
  assert.deepEqual([asked.join(''), lookup.generation()], ['12', 0], 'another commit does not put the first one out');
  ok = false;
  assert.deepEqual(await Promise.all([isUndone(sha('3')), isUndone(sha('3'))]), [false, false]);
  clock = RETRY_MS - 1;
  assert.equal(await isUndone(sha('3')), false);
  assert.equal(asked.join(''), '123', 'one search for all who ask, and none during the pause');
  clock = RETRY_MS;
  await isUndone(sha('3'));
  await isUndone(sha('3'));
  assert.equal(asked.join(''), '1233', 'it failed again: a new pause');
  ok = true;
  clock = 2 * RETRY_MS;
  assert.deepEqual([await isUndone(sha('3')), lookup.generation(), asked.join('')], [true, 1, '12333']);
  clock = 9 * RETRY_MS;
  await isUndone(sha('3'));
  assert.equal(asked.join(''), '12333', 'an answer is kept');
  await lookup.of(sha('4')); await lookup.of(sha('5')); await lookup.of(sha('6')); await lookup.of(sha('7'));
  await isUndone(sha('3'));
  assert.equal(asked.join(''), '1233345673', 'only the last few commits are kept');
});

// A git first in the PATH that notes the calls holding `text` (`what` of each) and hands everything on.
const notingGit = (project, text, what) => {
  const bin = path.join(project.stateDir, 'bin');
  const log = path.join(project.stateDir, 'calls.txt');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(log, '');
  const real = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase "$*" in *"${text}"*) echo "${what}" >> "${log}";; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
  return { env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` }, noted: () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) };
};

test('a deployed commit that git does not know is not asked for at every state build', async (t) => {
  const project = await newProject({ [fileOf(7)]: taskFile(7, 'To Do') });
  const { root } = project;
  work(root, 'my-work'); mergeByHand(root, 'my-work');
  const { env, noted } = notingGit(project, 'abcdef1234567^{commit}', '$*');
  fs.writeFileSync(path.join(project.stateDir, 'deploy.json'), JSON.stringify({ release: 'r1', commit: 'abcdef1234567', deployedAt: new Date().toISOString(), history: [] }));
  const started = Date.now();
  await readTasks(t, project, env);
  for (const status of ['In Progress', 'Done', 'To Do']) { // each change is a new build
    fs.writeFileSync(path.join(root, fileOf(7)), taskFile(7, status));
    await waitFor(async () => (await (await fetch(`http://127.0.0.1:${project.port}/api/state`)).json()).tasks.find((task) => task.id === 'TASK-7')?.status === status, { what: `a build with ${status}`, timeoutMs: 15000 });
  }
  const minutes = Math.floor((Date.now() - started) / 60000); // on a machine this slow it may be asked again
  assert.ok(noted().length >= 1 && noted().length <= 1 + minutes, `${noted().length} calls`);
});

test('the server searches a deployed commit once, however its hash is written and wherever main goes', async (t) => {
  const project = await newProject({ [fileOf(7)]: taskFile(7, 'Done') });
  const { root } = project;
  checkout(root, '-b', 'my-work'); commit(root, 'the work');
  mergeByHand(root, 'my-work', 'Merge TASK-7: a page');
  const deployed = git(root, 'rev-parse', 'HEAD');
  git(root, 'revert', '--no-edit', '-m', '1', 'HEAD');
  const { env, noted } = notingGit(project, 'This reverts commit', '$2');
  const deployAs = (commit) => fs.writeFileSync(path.join(project.stateDir, 'deploy.json'), JSON.stringify({ release: 'r1', commit, deployedAt: new Date().toISOString(), history: [] }));
  deployAs(deployed);
  await readTasks(t, project, env);
  const read = async () => (await fetch(`http://127.0.0.1:${project.port}/api/state`)).json();
  const isDeployed = (state) => state.tasks.find((task) => task.id === 'TASK-7').deployState === 'deployed';
  assert.ok(isDeployed(await read()));
  for (const written of [deployed.slice(0, 7), deployed.toUpperCase()]) {
    deployAs(written);
    await waitFor(async () => { const state = await read(); return state.deploy.commit === written && isDeployed(state); }, { what: `the deploy written as ${written}`, timeoutMs: 20000 });
  }
  commit(root, 'main moves');
  const head = git(root, 'rev-parse', '--short', 'HEAD');
  await waitFor(async () => { const state = await read(); return state.deploy.mainHead === head && isDeployed(state); }, { what: 'the new head', timeoutMs: 40000 });
  const searched = noted();
  assert.equal(searched.filter((commit) => commit === deployed).length, 1);
  assert.equal(searched.length, 3, 'and main once per head');
});

test('what a reflog says of a branch\'s tip', () => {
  const tip = 'a'.repeat(40);
  const says = (actions, upstream = '') => isPutOnTip({ reflog: actions.map((action) => `${tip}\x1f${action}`).join('\n'), branch: 'task-7', tip, main: 'main', upstreamOf: () => upstream });
  const put = ['branch: Created from HEAD', 'branch: Created from main', 'branch: Created from origin/main', 'branch: Reset to origin/main', 'reset: moving to main', 'merge main: Fast-forward', 'merge origin/main: Fast-forward',
    'pull origin main: Fast-forward', `rebase (finish): refs/heads/task-7 onto ${tip}`, `pull --rebase (finish): refs/heads/task-7 onto ${tip}`];
  const counts = ['commit: x', 'commit (amend): x', 'commit (merge): x', 'commit (initial): x', 'cherry-pick: x', "merge main: Merge made by the 'ort' strategy.", `rebase (finish): refs/heads/task-7 onto ${'b'.repeat(40)}`,
    'branch: Created from refs/remotes/origin/task-7', 'branch: Created from origin/task-7', 'branch: Created from FETCH_HEAD', 'reset: moving to origin/task-7', 'fetch -q origin task-7:task-7: storing head', 'pull origin task-7: Fast-forward', 'merge my-work: Fast-forward', 'something new'];
  for (const action of put) assert.equal(says([action]), true, action);
  for (const action of counts) assert.equal(says([action]), false, action);
  assert.equal(says([]), false, 'no reflog');
  assert.equal(says(['pull: Fast-forward'], 'origin/main'), true);
  assert.equal(says(['pull -q: Fast-forward'], 'origin/task-7'), false);
  assert.equal(says(['reset: moving to HEAD~1', 'commit: x']), false, 'back on a commit of its own');
  assert.equal(isPutOnTip({ reflog: `${'c'.repeat(40)}\x1fbranch: Created from main`, branch: 'task-7', tip, main: 'main' }), false, 'the entry of the tip has expired');
});

test('a revert undoes a commit until it is itself reverted; a short hash counts, a mention does not', () => {
  const sha = (c) => c.repeat(40);
  const entry = (c, message) => `${sha(c)}\x1f${message}\n\x1e`;
  const reverts = (c) => `Revert "x"\n\nThis reverts commit ${sha(c)}, reversing\nchanges made to ${sha('0')}.`;
  assert.equal(undoneBy(entry('b', reverts('a')))(sha('a')), true);
  assert.equal(undoneBy([entry('c', reverts('b')), entry('b', reverts('a'))].join('\n'))(sha('a')), false);
  assert.equal(undoneBy([entry('d', reverts('c')), entry('c', reverts('b')), entry('b', reverts('a'))].join('\n'))(sha('a')), true);
  assert.equal(undoneBy(entry('b', `x\n\nThis reverts commit ${'a'.repeat(7)} (x, 2026-11-20).`))(sha('a')), true);
  assert.equal(undoneBy(entry('b', `x\n\nBefore this, "This reverts commit ${sha('a')}" was wrong`))(sha('a')), false);
  assert.equal(undoneBy('')(sha('a')), false);
});

// TASK-676 (audit P4-F16): a local branch whose name ends in /main is a branch like any other
test('only main and a remote\'s main count as main in a fast-forward', () => {
  const tip = 'a'.repeat(40);
  const put = (source) => isPutOnTip({ reflog: `${tip}\x1fmerge ${source}: Fast-forward`, branch: 'task-1', tip, main: 'main' });
  for (const source of ['main', 'refs/heads/main', 'origin/main', 'upstream/main', 'refs/remotes/origin/main']) assert.equal(put(source), true, source);
  assert.equal(put('team/main'), false);
});
