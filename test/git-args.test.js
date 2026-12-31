// Values from a file never reach git as an option: the config's main branch, a repository's own branch names, and every git call in
// the plugin that takes one.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { CLI_FILE, PLUGIN_DIR, aloneDir, git, makeProject, quietPort, runScript, tmpDir } = require('./helpers');
const { isBranchName } = require('../plugin/monitor/lib/branch-name');
const { loadConfig } = require('../plugin/monitor/lib/config');

test('a branch name is what git accepts as one', () => {
  const gitAccepts = (name) => { try { execFileSync('git', ['check-ref-format', `refs/heads/${name}`], { stdio: 'ignore' }); return !name.startsWith('-'); } catch { return false; } };
  const names = ['main', 'master', 'release/1.0', 'a-b_c', 'x@y', 'v1.2', '-x', '--output=/tmp/f', 'a..b', 'a b', 'a~1', 'a^', 'a:b', 'a?', 'a*', 'a[', 'a\\b', 'a//b', '/a', 'a/', 'a.', '.a', 'a/.b', 'a.lock', 'a.lock/b', 'a@{1}', 'a\tb', 'locked', 'a.locks'];
  for (const name of names) assert.equal(isBranchName(name), gitAccepts(name), JSON.stringify(name));
  for (const name of ['', '@', null, 3]) assert.equal(isBranchName(name), false, String(name));
});

test('a config whose mainBranch is a git option is refused, and no command writes the file it names', () => {
  const target = path.join(tmpDir(), 'written');
  const project = makeProject({ withGit: true, config: { mainBranch: `--output=${target}`, language: 'en' } });
  assert.throws(() => loadConfig({ cwd: project.root, env: {} }), /"mainBranch" must be the name of a git branch/);
  for (const [script, args] of [['control.js', ['start']], ['control.js', ['status']], ['janitor.js', []], ['survey.js', []]]) {
    const result = runScript(project, script, args);
    assert.notEqual(result.status, 0, script);
  }
  assert.ok(!fs.existsSync(target));
});

test('a branch on disk with such a name is neither written into a new config nor handed to git', async () => {
  const root = aloneDir('agentdesk-args-');
  // git takes no \ or : in a name, so on Windows it names a file in the folder git runs in
  const target = path.join(process.platform === 'win32' ? root : tmpDir(), 'written');
  const name = `--output=${process.platform === 'win32' ? 'written' : target}`;
  git(root, 'init', '-q', '-b', 'main', '.');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'first');
  git(root, 'update-ref', `refs/heads/${name}`, 'HEAD');
  git(root, 'update-ref', `refs/remotes/origin/${name}`, 'HEAD');
  git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${name}`);
  git(root, 'symbolic-ref', 'HEAD', `refs/heads/${name}`);
  git(root, 'update-ref', '-d', 'refs/heads/main');
  const port = String(await quietPort());
  const env = { PATH: process.env.PATH, HOME: path.dirname(root), AGENTDESK_HOME: path.join(path.dirname(root), '.agentdesk') };
  execFileSync(process.execPath, [CLI_FILE, 'init', '--name', 'trial', '--port', port], { cwd: root, env, stdio: 'ignore' });
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, '.claude', 'monitor.json'), 'utf8')).mainBranch, undefined);
  execFileSync(process.execPath, [path.join(PLUGIN_DIR, 'monitor', 'survey.js')], { cwd: root, env, stdio: 'ignore' });
  assert.ok(!fs.existsSync(target));
});

// The values git calls take today, each one looked at: a hash from git, a path git listed, a literal built here, or a branch name
// checked with isBranchName (MAIN_BRANCH, main, mainBranch come from the checked config). A new one fails here.
const LOOKED_AT = {
  'monitor/janitor.js': [
    "'rev-list', '--count', `${rules.MAIN_BRANCH}..HEAD`",
    "'rev-parse', `refs/heads/${w.branch}`",
    "'worktree', 'remove', '--', w.dir",
    "'branch', '-d', '--', w.branch",
    // the path of a dead merge's worktree as git listed it, after -- (lib/merge-owner.js isMergeFolder)
    "'worktree', 'unlock', '--', w.path",
    "'worktree', 'remove', '--force', '--force', '--', w.path",
  ],
  // the branch of a Work tab row, written after refs/heads/ and checked with isBranchName first
  'monitor/lib/auto-gate.js': [
    "'reflog', 'show', '--format=%H', '-n', '1', `refs/heads/${branch}`",
    "'show', '--no-show-signature', '--no-notes', '--remerge-diff', '--format=%H', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=none', ...format, merge, '--'",
    "'rev-list', '--parents', '-n', '1', at, '--'",
    "'merge-base', second, `refs/heads/${main}`",
  ],
  // a branch is always written after refs/heads/, and the main branch comes after --end-of-options
  'monitor/lib/credit-fate.js': [
    "'log', '-g', '-n', '200', '--no-show-signature', '--no-patch', '--format=%H%x1f%gs', `refs/heads/${branch}`, '--'",
    "'for-each-ref', '--format=%(refname) %(objectname)', '--', ...asked.map(({ branch }) => `refs/heads/${branch}`)",
    "'rev-parse', '--verify', '--quiet', '--end-of-options', `${base}^{commit}`",
  ],
  // a commit from git, a folder with a full path, and a branch name built here from TASK-n and hex digits; base is the checked main branch
  'monitor/lib/credit-run.js': [
    "'rev-parse', '--verify', '--end-of-options', `${base || 'HEAD'}^{commit}`",
    "'worktree', 'add', '-q', '--lock', '--reason', 'a task on Console credit runs here', '-b', branch, '--', worktree, commit",
    "...AS_US, 'commit', '-q', '--no-verify', '--no-gpg-sign', '-m', `${task}: ${kind === 'fix' ? 'what a review asked for' : 'work'}, by a run on Console credit`",
    "'rev-parse', '--verify', '--end-of-options', `${tip}^{tree}`", // the commit made just before, after --end-of-options
    "'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--ignore-submodules=all', tree.commit, tree.tip, '--'", // both from rev-parse
    "'worktree', 'unlock', '--', worktree",
    "'worktree', 'lock', '--reason', 'a task on Console credit runs here', '--', worktree",
    "'worktree', 'remove', '--', tree.worktree",
    "'branch', '-d', '--', tree.branch",
  ],
  // refs/heads/ before a checked branch name or the word HEAD, commits from rev-parse, a full path made here, and a message after its -m
  'monitor/lib/remote-gate.js': [
    "'bundle', 'create', '-q', bundle, 'HEAD'",
    "'worktree', 'add', '-q', '--lock', '--reason', reason, '--detach', '--', dir, commit", // commit: what rev-parse said of HEAD; reason as in merge-guarded.js
    "'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`",
    "'worktree', 'remove', '--force', '--', dir",
    "'worktree', 'add', '-q', '--detach', '--', dir, commit",
  ],
  // the main branch is the checked one, written after refs/heads/; ref is that or a full refname git listed
  'monitor/lib/state-claims.js': [
    "'log', ref, '--format=%s', '-i', '--grep=task', '--max-count=5000'",
    "'cherry', main, ref",
  ],
  'monitor/lib/merge-guarded.js': [
    "'rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`",
    "'worktree', 'remove', '--force', '--force', '--', dir",
    "'merge', '-q', '--ff-only', commit",
    "'worktree', 'add', '-q', '--lock', '--reason', reason, '--detach', '--', dir, base", // reason: a literal with this process's pid (lib/merge-owner.js)
    "'merge', '-q', '--no-ff', '--no-edit', '-m', message, tip",
  ],
  // branch names checked with lib/branch-name.js only after refs/heads/ or in a message after its -m; commits from rev-parse; paths made here
  'monitor/lib/janitor-runs.js': [
    "cardScript, 'details', JSON.stringify({ id: card, ...text })", // card: a decision id read from the backlog; one JSON argument (TASK-667)
    "cardScript, 'decision', JSON.stringify(input)", // input: cardFor(due, …), one JSON argument after 'decision' (TASK-667)
    "script, '--apply', '--report'"
  ],
  'monitor/lib/merge-batch.js': [
    "'merge-base', '--is-ancestor', commit, of",
    "'merge', '-q', '--no-ff', '--no-edit', '-m', message, tip",
    "'reset', '-q', '--hard', before",
    "'worktree', 'add', '-q', '--lock', '--reason', owned, '--detach', '--', dir, commit",
  ],
  // the gated commit is checked to be hex before "..", then refs/heads/<branch>
  'monitor/lib/scheduler/service.js': [
    "'merge-base', deps.mainBranch, 'HEAD'",
    "'diff', '--name-only', base",
    "'rev-list', '--max-count=1', `${commit}..refs/heads/${task.branch}`, '--'",
  ],
  // the checked main branch before "..", then refs/heads/<branch> or the word HEAD
  'monitor/lib/scheduler/unfinished.js': [
    "'rev-list', '--count', `${mainBranch}..${ref}`",
  ],
  // constants only: the format, "refs/heads/" and "refs/tags/v*"
  'monitor/lib/shipped.js': [
    "'for-each-ref', REF_FORMAT, HEADS, `${TAGS}v*`",
  ],
  'monitor/lib/survey.js': [
    "'rev-parse', '--verify', '--quiet', `${name}^{commit}`",
    "'diff', '--name-only', '-z', `${main}...${tip}`",
    "'--literal-pathspecs', 'diff', '--quiet', main, tip, '--', ...files",
    "'for-each-ref', '--sort=-committerdate', `--no-merged=${main}`, `--format=${BRANCH_FORMAT}`, 'refs/heads', 'refs/remotes'",
    "'rev-list', '--count', `${main}..${row.tip}`",
    "'--literal-pathspecs', 'log', '-1', '--format=%cs', '--', file",
    "'log', '--first-parent', '--merges', '-n', String(MAX_MERGES), '--format=%H%x09%P%x09%cI%x09%s', main, '--'",
    "'log', '--all', '-i', '--grep=TASK-', '-n', String(MAX_MERGES), '--format=%B', '--', ...paths", // paths built here, after --
    "'log', main, '--topo-order', '-E', '--grep=^This reverts commit ', '--format=%H%x1f%B%x1e', '--'",
    "'cat-file', '-e', `${task.refCommit}^{commit}`", // refCommit is hex digits only (lib/task-refs.js)
    "'reflog', 'show', '--format=%H%x1f%gs', `refs/heads/${branch}`, '--'",
    "'for-each-ref', '--format=%(upstream:short)', `refs/heads/${branch}`",
    "'rev-list', '--count', main",
  ],
  'monitor/lib/task-bases.js': [
    "'merge-base', mainHead, head",
    "'ls-tree', '-z', base, '--', `${tasksPath}/`",
  ],
  'monitor/server.js': [
    "'branch', '--merged', MAIN_BRANCH, '--format=%(refname:short)'",
    "'log', sha, '--topo-order', '-E', '--grep=^This reverts commit ', '--format=%H%x1f%B%x1e', '--'",
    "'rev-parse', MAIN_BRANCH",
    "'log', MAIN_BRANCH, '--first-parent', '--merges', '--format=%H%x1f%s%x1f%P%x1f%cI'",
    "'log', '--no-walk=unsorted', '--format=%H%x1f%s', ...tips.slice(i, i + 200)",
    "'rev-parse', '--verify', '--quiet', `${name}^{commit}`",
    "'reflog', 'show', '--format=%H%x1f%gs', `refs/heads/${branch}`, '--'",
    "'for-each-ref', '--format=%(upstream:short)', `refs/heads/${branch}`",
    "'log', `${MAIN_BRANCH}..${tip}`, '--no-merges', '--format=%s'",
    "'rev-parse', MAIN_BRANCH",
    "'rev-list', '--first-parent', `${deployed}..${MAIN_BRANCH}`",
    "'rev-list', deployed",
    "'rev-parse', '--short', MAIN_BRANCH",
    "'rev-list', '--merges', range",
    "'merge-base', '--is-ancestor', a, b",
  ],
};
const gitCallValues = () => {
  const found = {};
  const files = fs.readdirSync(PLUGIN_DIR, { recursive: true }).map(String).filter((file) => file.endsWith('.js'));
  for (const file of files.sort()) {
    for (const line of fs.readFileSync(path.join(PLUGIN_DIR, file), 'utf8').split('\n')) {
      if (/^\s*\/\//.test(line)) continue;
      for (const [, list] of line.matchAll(/\b(?:git|gitOk|gitRun|gitRunIn|gitIn|gitAbout|gitSays|run)\((?:[\w.]+,\s*){0,2}\[([^\]]*)\]/g)) {
        if (/[A-Za-z_`]/.test(list.replace(/'[^']*'/g, ''))) (found[file.split(path.sep).join('/')] ||= []).push(list);
      }
    }
  }
  return found;
};

// what `values` holds more often than `others`
const beyond = (values = [], others = []) => {
  const left = [...others];
  return values.filter((value) => { const at = left.indexOf(value); if (at < 0) return true; left.splice(at, 1); return false; });
};
const editsOfList = (found) => Object.keys({ ...found, ...LOOKED_AT }).flatMap((file) => [
  ...beyond(found[file], LOOKED_AT[file]).map((list) => `add "${list}" under LOOKED_AT['${file}'] in test/git-args.test.js, once no value in it can start with "-" (lib/branch-name.js)`),
  ...beyond(LOOKED_AT[file], found[file]).map((list) => `remove "${list}" from LOOKED_AT['${file}'] in test/git-args.test.js (no such call any more)`),
]);

test('every git or helper call that takes a value is one that was looked at', () => {
  const found = gitCallValues();
  assert.deepEqual(found, LOOKED_AT, editsOfList(found).join('\n') || 'LOOKED_AT in test/git-args.test.js: list the calls of each file in the order the file has them');
});
