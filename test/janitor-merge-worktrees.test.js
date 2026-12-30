// TASK-644 (audit A4-3): a `merge` killed outside its gate leaves its temporary worktree locked. git never prunes a locked worktree,
// so the auto gate waited for it for ever. The lock reason names the merge's process (lib/merge-owner.js); the janitor unlocks and
// removes the worktree of one that is gone, and leaves the others alone.
process.env.MONITOR_CONFIG = process.env.MONITOR_CONFIG || require('path').join(__dirname, 'fixture-project', '.claude', 'monitor.json');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { git, makeProject, runScript } = require('./helpers');
const { inspectPids } = require('../plugin/monitor/lib/file-lock');
const { ownedReason, mergeWorktrees, ownerState, deadMerges, holdingMerges, isMergeFolder, plainStart } = require('../plugin/monitor/lib/merge-owner');

const psWorks = inspectPids([process.pid]).size > 0;

test('the lock reason keeps the words an older reader looks for and adds the owner', () => {
  assert.equal(ownedReason('a merge is tested here', { pid: 12, start: 'Tue Dec 29 14:27:03 2026', space: '' }), 'a merge (pid 12, started Tue Dec 29 14:27:03 2026) is tested here');
  assert.equal(ownedReason('a batch of merges is built here', { pid: 12, start: '', space: '' }), 'a batch of merges (pid 12) is built here');
  assert.match(ownedReason('a merge of a batch is tested here', { pid: 12, start: 'x', space: '' }), /^locked .*\bmerges?\b.*\b(?:tested|built) here$/.source ? /\bmerge\b.*\btested here$/ : /x/);
  assert.equal(plainStart('Di. 29 (Dez.) "2026"\n'), 'Di. 29 Dez. 2026', 'only what git prints as it is');
  const porcelain = `worktree /r\nHEAD 1\nbranch refs/heads/main\n\nworktree /tmp/agentdesk-merge-ab/tree\nHEAD 2\ndetached\nlocked ${ownedReason('a merge is tested here', { pid: 12, start: 'Tue Dec 29 14:27:03 2026', space: '' })}\n`;
  assert.deepEqual(mergeWorktrees(porcelain), [{ path: '/tmp/agentdesk-merge-ab/tree', reason: 'a merge (pid 12, started Tue Dec 29 14:27:03 2026) is tested here', pid: 12, start: 'Tue Dec 29 14:27:03 2026', space: '', prunable: false }]);
  const probes = (alive) => ({ exists: () => true, alive: () => alive });
  assert.equal(ownerState(mergeWorktrees(porcelain)[0], probes(true)), 'live');
  assert.equal(ownerState(mergeWorktrees(porcelain)[0], probes(false)), 'dead');
  assert.equal(deadMerges(porcelain, probes(false)).length, 1);
  assert.equal(holdingMerges(porcelain, probes(false)).length, 0);
  assert.ok(isMergeFolder('/tmp/agentdesk-merge-ab/tree'));
  assert.ok(!isMergeFolder('/tmp/agentdesk-merge-ab/other') && !isMergeFolder('/repo/worktrees/tree'));
});

// TASK-672 (audit P4-F8): merge-batch locks its short runs with reasons that end in "run(s) here"; ownedReason appends the owner there.
test('the worktrees of a merge\'s quick checks, test files and macOS lane are merge worktrees too', () => {
  const block = (reason) => `worktree /tmp/agentdesk-merge-q/tree\nHEAD 2\ndetached\nlocked ${reason}\n`;
  const probes = (alive) => ({ exists: () => true, alive: () => alive, space: 'darwin' });
  for (const words of ['the quick checks of a merge run here', 'test files of a merge run here', 'the macOS lane of a merge runs here']) {
    for (const space of ['', 'darwin']) {
      const porcelain = block(ownedReason(words, { pid: 77, start: 'Tue Dec 29 14:27:03 2026', space }));
      assert.equal(mergeWorktrees(porcelain).length, 1, words);
      assert.equal(mergeWorktrees(porcelain)[0].pid, 77);
      assert.equal(mergeWorktrees(porcelain)[0].start, 'Tue Dec 29 14:27:03 2026');
      assert.equal(deadMerges(porcelain, probes(false)).length, 1, `${words}: a dead owner is found`);
      assert.equal(holdingMerges(porcelain, probes(true)).length, 1, `${words}: a live owner holds`);
    }
    assert.equal(mergeWorktrees(block(words)).length, 0, `${words} with no owner is not taken for a merge's`);
  }
  assert.equal(mergeWorktrees(block('the merge bot of the team runs here')).length, 0);
  assert.equal(mergeWorktrees(block('a task on Console credit runs here')).length, 0);
});

// TASK-672 (audit P6-M2): a merge in a dev container on the same repository has a pid and a folder the host cannot see.
test('a merge worktree locked in another pid space is in use until it is a day old, folder or pid unseen', () => {
  const start = 'Tue Dec 29 14:27:03 2026';
  const reason = ownedReason('a merge is tested here', { pid: 12, start, space: 'linux-0123abcd' });
  assert.equal(reason, `a merge (pid 12, started ${start}, space linux-0123abcd) is tested here`);
  const porcelain = `worktree /tmp/agentdesk-merge-c/tree\nHEAD 2\ndetached\nlocked ${reason}\n`;
  const [entry] = mergeWorktrees(porcelain);
  assert.equal(entry.space, 'linux-0123abcd');
  assert.equal(entry.start, start);
  const began = Date.parse('2026-12-29T14:27:03Z');
  const here = { exists: () => false, alive: () => false, space: 'darwin' };
  assert.equal(ownerState(entry, { ...here, now: began + 60 * 60 * 1000 }), 'elsewhere');
  assert.equal(deadMerges(porcelain, { ...here, now: began + 60 * 60 * 1000 }).length, 0, 'never unlocked while it may run');
  assert.equal(holdingMerges(porcelain, { ...here, now: began + 60 * 60 * 1000 }).length, 1, 'it holds the next merge');
  assert.equal(ownerState(entry, { ...here, now: began + 25 * 60 * 60 * 1000 }), 'dead', 'a day later it is left behind');
  const noStart = mergeWorktrees(porcelain.replace(`, started ${start}`, ''))[0];
  assert.equal(ownerState(noStart, { ...here, now: began + 1e12 }), 'elsewhere', 'no start and no lock time: never judged by age');
  assert.equal(ownerState(noStart, { ...here, now: began + 60 * 60 * 1000, lockedAt: () => began }), 'elsewhere', 'no start: by the time of its lock');
  assert.equal(ownerState(noStart, { ...here, now: began + 25 * 60 * 60 * 1000, lockedAt: () => began }), 'dead', 'a lock a day old is left behind');
  assert.equal(ownerState(entry, { ...here, space: 'linux-0123abcd' }), 'dead', 'in its own space it is judged as before');
  assert.equal(ownerState(entry, { exists: () => true, alive: () => true, space: 'linux-0123abcd' }), 'live');
});

// Review of TASK-672: one from another pid space with no start read was in use for ever, and the auto gate waited without end. Its age
// is read from the lock file git wrote in the admin folder.
test('a merge worktree of another pid space with no start is judged by the time git wrote its lock', () => {
  const project = makeProject({ withGit: true, config: { language: 'en' } });
  const dir = path.join(fs.mkdtempSync(path.join(path.dirname(project.root), 'agentdesk-merge-')), 'tree');
  git(project.root, 'worktree', 'add', '-q', '--lock', '--reason', 'a merge (pid 12, space linux-0123abcd) is tested here', '--detach', '--', dir, 'main');
  const porcelain = git(project.root, 'worktree', 'list', '--porcelain');
  assert.equal(holdingMerges(porcelain).length, 1, 'a fresh lock: in use');
  const admin = path.join(project.root, '.git', 'worktrees');
  const name = fs.readdirSync(admin).find((one) => fs.existsSync(path.join(admin, one, 'locked')));
  const old = (Date.now() - 25 * 60 * 60 * 1000) / 1000;
  fs.utimesSync(path.join(admin, name, 'locked'), old, old);
  assert.equal(holdingMerges(porcelain).length, 0, 'a lock a day old holds nothing');
  assert.equal(deadMerges(porcelain).length, 1);
  git(project.root, 'worktree', 'unlock', '--', dir);
  git(project.root, 'worktree', 'remove', '--force', '--', dir);
});

test('the janitor unlocks and removes the worktree of a merge that is gone, and keeps a live one and one with no owner', { skip: !psWorks && 'ps is not allowed here' }, () => {
  const project = makeProject({ withGit: true, config: { language: 'en' } });
  const left = (reason) => {
    const dir = path.join(fs.mkdtempSync(path.join(path.dirname(project.root), 'agentdesk-merge-')), 'tree');
    git(project.root, 'worktree', 'add', '-q', '--lock', '--reason', reason, '--detach', '--', dir, 'main');
    fs.writeFileSync(path.join(dir, 'left-by-a-test.txt'), 'x\n');
    return dir;
  };
  const dead = left('a merge (pid 999999, started Thu Jan  1 00:00:00 1970) is tested here');
  const live = left(`a merge of a batch (pid ${process.pid}) is tested here`);
  const unknown = left('a merge is tested here');
  const listed = () => git(project.root, 'worktree', 'list', '--porcelain');

  const dry = runScript(project, 'janitor.js', []);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /merge worktrees whose merge is gone, to unlock and remove: .*agentdesk-merge-/);
  assert.ok(listed().includes(dead), 'the dry run touches nothing');

  const run = runScript(project, 'janitor.js', ['--apply']);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.ok(!listed().includes(dead), run.stdout);
  assert.ok(!fs.existsSync(path.dirname(dead)));
  for (const dir of [live, unknown]) {
    assert.ok(listed().includes(dir), dir);
    assert.ok(fs.existsSync(dir), dir);
  }
  for (const dir of [live, unknown]) {
    git(project.root, 'worktree', 'unlock', '--', dir);
    git(project.root, 'worktree', 'remove', '--force', '--', dir);
  }
});
