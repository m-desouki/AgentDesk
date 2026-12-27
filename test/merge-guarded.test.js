// `merge TASK-n <branch>`: the protected branch moves only to a merge commit that passed the gate (here a stub), and the ledger says so.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { git, makeProject } = require('./helpers');
const { loadConfig } = require('../plugin/monitor/lib/config');
const { LEDGER, mergeGuarded } = require('../plugin/monitor/lib/merge-guarded');

// main and `work` each have a commit of their own, so the merge is a new commit that neither branch has.
const setUp = ({ config = {}, workFile = 'work.txt' } = {}) => {
  const project = makeProject({ withGit: true, config });
  const { root } = project;
  // the merge commit is made by the module, which knows nothing of the helper's names
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'user.email', 't@example.invalid');
  const commitFile = (name, text) => { fs.writeFileSync(path.join(root, name), text); git(root, 'add', '--', name); git(root, 'commit', '-q', '-m', name); };
  git(root, 'checkout', '-q', '-b', 'work');
  commitFile(workFile, 'from work\n');
  git(root, 'checkout', '-q', 'main');
  commitFile('main.txt', 'from main\n');
  const head = () => git(root, 'rev-parse', 'refs/heads/main');
  return {
    root, head, base: head(), tip: git(root, 'rev-parse', 'refs/heads/work'),
    merge: (runGate) => mergeGuarded({ config: loadConfig({ cwd: root, env: {} }), task: 'TASK-7', branch: 'work', runGate }),
    ledger: () => { try { return fs.readFileSync(path.join(project.stateDir, LEDGER), 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line)); } catch (e) { if (e.code === 'ENOENT') return []; throw e; } },
    worktrees: () => git(root, 'worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ')).length,
  };
};
// A gate that notes what it was given and answers `result`.
const gateStub = (result, during = () => {}) => {
  const calls = [];
  const run = async (given) => {
    calls.push({ ...given, head: git(given.dir, 'rev-parse', 'HEAD'), files: fs.readdirSync(given.dir) });
    during(given);
    return result;
  };
  return { calls, run };
};

test('a pass writes one line and moves the branch to the very commit the gate saw', async () => {
  const project = setUp();
  const gate = gateStub('pass', () => assert.equal(project.head(), project.base, 'main stays where it is while the gate runs'));
  const { outcome, commit } = await project.merge(gate.run);
  assert.equal(outcome, 'merged');
  assert.equal(gate.calls.length, 1);
  assert.deepEqual([gate.calls[0].task, gate.calls[0].commit, gate.calls[0].head], ['TASK-7', commit, commit]);
  for (const name of ['main.txt', 'work.txt']) assert.ok(gate.calls[0].files.includes(name), name);
  assert.equal(project.head(), commit);
  assert.equal(git(project.root, 'log', '-1', '--format=%P %s', commit), `${project.base} ${project.tip} Merge TASK-7: branch work`);
  assert.ok(fs.existsSync(path.join(project.root, 'work.txt')), 'the main checkout has the files too');
  const lines = project.ledger();
  assert.equal(lines.length, 1);
  const [{ at, ...line }] = lines;
  assert.deepEqual(line, { commit, tree: git(project.root, 'rev-parse', `${commit}^{tree}`), task: 'TASK-7', result: 'pass' });
  assert.equal(new Date(at).toISOString(), at);
  assert.equal(project.worktrees(), 1, 'the temporary worktree is gone');
  assert.equal(fs.existsSync(gate.calls[0].dir), false);
});

test('a fail writes a fail line and moves nothing', async () => {
  const project = setUp();
  const { outcome, commit } = await project.merge(gateStub('fail').run);
  assert.equal(outcome, 'failed');
  assert.equal(project.head(), project.base);
  assert.deepEqual(project.ledger().map(({ commit: tested, task, result }) => [tested, task, result]), [[commit, 'TASK-7', 'fail']]);
  assert.equal(project.worktrees(), 1);
});

test('a gate that gave no result writes no line and moves nothing', async () => {
  const project = setUp();
  assert.equal((await project.merge(gateStub('none').run)).outcome, 'not-run');
  assert.deepEqual([project.head(), project.ledger(), project.worktrees()], [project.base, [], 1]);
});

test('HEAD that changes during the gate: no line and no move, whatever the gate says', async () => {
  const commitIn = (dir) => git(dir, 'commit', '-q', '--allow-empty', '-m', 'meanwhile');
  const thereAndBack = (dir) => { const head = git(dir, 'rev-parse', 'HEAD'); commitIn(dir); git(dir, 'reset', '-q', '--hard', head); };
  for (const result of ['pass', 'fail']) {
    for (const [what, during] of [['the main checkout', ({ config }) => commitIn(config.repo)], ['the worktree', ({ dir }) => commitIn(dir)], ['the worktree, and back', ({ dir }) => thereAndBack(dir)]]) {
      const project = setUp();
      let after = '';
      const { outcome } = await project.merge(gateStub(result, (given) => { during(given); after = project.head(); }).run);
      assert.equal(outcome, 'moved', `${what}, ${result}`);
      assert.deepEqual([project.head(), project.ledger(), project.worktrees()], [after, [], 1], `${what}, ${result}`);
    }
  }
});

test('a conflict, and a main checkout that is not on a protected branch, stop before the gate', async () => {
  const cases = [[setUp({ workFile: 'main.txt' }), /could not be built/], [setUp({ config: { protectedBranches: ['release'] } }), /not on a protected branch \(release;/]];
  for (const [project, message] of cases) {
    const gate = gateStub('pass');
    await assert.rejects(project.merge(gate.run), message);
    assert.deepEqual([gate.calls.length, project.head(), project.ledger(), project.worktrees()], [0, project.base, [], 1]);
  }
});
