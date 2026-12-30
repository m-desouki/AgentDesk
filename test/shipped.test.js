// What has shipped to main, proven from git (plugin/monitor/lib/shipped.js). Every case builds a small real repository.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, execFile } = require('node:child_process');
const { createShipped, readReleases } = require('../plugin/monitor/lib/shipped');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shipped-'));
test.after(() => { if (!process.env.AGENTDESK_KEEP_TEMP) fs.rmSync(root, { recursive: true, force: true }); });

let clock = Date.parse('2026-01-01T10:00:00Z') / 1000;
const repo = () => {
  const dir = fs.mkdtempSync(path.join(root, 'r-'));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const git = (...args) => {
    clock += 60;
    const date = `@${clock} +0000`;
    return execFileSync('git', args, { cwd: dir, env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, encoding: 'utf8' }).trim();
  };
  git('init', '-q', '-b', 'main');
  const commit = (file, text = file) => { fs.writeFileSync(path.join(dir, file), `${text}\n`); git('add', '-A'); git('commit', '-q', '-m', file); return git('rev-parse', 'HEAD'); };
  const run = (args) => new Promise((resolve) => execFile('git', args, { cwd: dir, env }, (err, out) => resolve(err ? { ok: false, out: '' } : { ok: true, out: String(out).trim() })));
  commit('readme');
  return { dir, git, commit, run };
};
const read = (r, extra = {}) => createShipped({ run: r.run, waitMs: 60000, ...extra }).read();

test('a release made as one squashed commit on a straight main: the branches it joined are in main', async () => {
  const r = repo();
  r.git('checkout', '-q', '-b', 'next');
  r.git('checkout', '-q', '-b', 'task-9-short-words');
  r.commit('nine');
  r.git('checkout', '-q', 'next');
  r.git('merge', '-q', '--no-ff', '-m', 'Merge TASK-9', 'task-9-short-words');
  r.git('checkout', '-q', '-b', 'credit/task-10-more');
  r.commit('ten');
  r.git('checkout', '-q', 'next');
  r.git('merge', '-q', '--ff-only', 'credit/task-10-more');
  r.git('checkout', '-q', 'main');
  r.git('merge', '-q', '--squash', 'next');
  r.git('commit', '-q', '-m', 'Release 1.0.0');
  r.git('tag', 'v1.0.0');
  assert.equal(r.git('branch', '--merged', 'main', '--format=%(refname:short)'), 'main', 'the history alone proves nothing: no branch is an ancestor of main');
  const shipped = await read(r);
  assert.equal(shipped.tasks.get('TASK-9'), 'in');
  assert.equal(shipped.tasks.get('TASK-10'), 'in');
  assert.deepEqual(shipped.releases.map((x) => x.name), ['v1.0.0']);
  assert.ok(shipped.releases[0].time, 'a release has its time');
});

test('a squash of the task branch itself into main: its tip has the tree of a main commit', async () => {
  const r = repo();
  r.git('checkout', '-q', '-b', 'task-14');
  r.commit('fourteen');
  r.git('checkout', '-q', 'main');
  r.git('merge', '-q', '--squash', 'task-14');
  r.git('commit', '-q', '-m', 'TASK-14 squashed');
  assert.equal((await read(r)).tasks.get('TASK-14'), 'in');
});

test('a straight line: a branch fast-forwarded into main is in main', async () => {
  const r = repo();
  r.git('checkout', '-q', '-b', 'task-3');
  r.commit('three');
  r.git('checkout', '-q', 'main');
  r.git('merge', '-q', '--ff-only', 'task-3');
  r.commit('later');
  assert.equal((await read(r)).tasks.get('TASK-3'), 'in');
});

test('merge commits: the merged branch is in; a branch with newer work of its own is out', async () => {
  const r = repo();
  r.git('checkout', '-q', '-b', 'task-4');
  r.commit('four');
  r.git('checkout', '-q', 'main');
  r.git('merge', '-q', '--no-ff', '-m', 'Merge TASK-4', 'task-4');
  r.git('checkout', '-q', '-b', 'task-5');
  r.commit('five');
  r.git('checkout', '-q', 'main');
  const shipped = await read(r);
  assert.equal(shipped.tasks.get('TASK-4'), 'in');
  assert.equal(shipped.tasks.get('TASK-5'), 'out');
});

test('an empty branch proves nothing, though its tip is a commit of main', async () => {
  const r = repo();
  r.git('branch', 'task-11');
  r.commit('main moves on');
  const shipped = await read(r);
  assert.equal(shipped.branches.get('task-11'), 'empty');
  assert.equal(shipped.tasks.has('TASK-11'), false, 'an empty branch is no branch of the task');
});

test('a branch put on work that is not in main proves nothing, and is never out of main', async () => {
  const r = repo();
  r.git('checkout', '-q', '-b', 'next');
  r.commit('unreleased');
  r.git('branch', 'credit/task-15-ab12cd34');
  r.git('checkout', '-q', '--detach');
  r.commit('detached work');
  r.git('branch', 'task-21');
  r.git('checkout', '-q', 'main');
  const shipped = await read(r);
  assert.equal(shipped.branches.get('credit/task-15-ab12cd34'), '');
  assert.equal(shipped.tasks.get('TASK-15'), '', 'not "merged", as a task without a branch would read');
  assert.equal(shipped.tasks.get('TASK-21'), '');
});

test('a task taken up again: a newer unmerged branch of its own wins over the merged one', async () => {
  const r = repo();
  r.git('checkout', '-q', '-b', 'task-16');
  r.commit('sixteen');
  r.git('checkout', '-q', 'main');
  r.git('merge', '-q', '--no-ff', '-m', 'Merge TASK-16', 'task-16');
  r.git('checkout', '-q', '-b', 'credit/task-16-again');
  r.commit('sixteen again');
  r.git('checkout', '-q', 'main');
  const shipped = await read(r);
  assert.equal(shipped.branches.get('task-16'), 'in');
  assert.equal(shipped.branches.get('credit/task-16-again'), 'out');
  assert.equal(shipped.tasks.get('TASK-16'), 'out');
});

test('no false proof: work undone by a revert, an empty commit, a tip on main whose reflog says nothing', async () => {
  const r = repo();
  r.git('checkout', '-q', '-b', 'task-17');
  const work = r.commit('seventeen');
  r.git('revert', '--no-edit', work);
  r.git('checkout', '-q', 'main');
  r.git('checkout', '-q', '-b', 'task-18');
  r.git('commit', '-q', '--allow-empty', '-m', 'nothing');
  r.git('checkout', '-q', 'main');
  const onMain = r.commit('on main');
  r.git('branch', 'task-19', onMain);
  fs.rmSync(path.join(r.dir, '.git', 'logs', 'refs', 'heads', 'task-19'));
  r.commit('later');
  const shipped = await read(r);
  assert.equal(shipped.tasks.get('TASK-17'), '', 'its tree is that of where it started, which is in its own history');
  assert.equal(shipped.tasks.get('TASK-18'), '');
  assert.equal(shipped.tasks.get('TASK-19'), '', 'a commit of main and no reflog: no proof of work of its own');
});

test('a reflog git cannot read keeps the old answer; releases are sorted by time, not by how their dates are written', async () => {
  const r = repo();
  r.git('checkout', '-q', '-b', 'task-20');
  r.commit('twenty');
  r.git('checkout', '-q', 'main');
  r.git('merge', '-q', '--ff-only', 'task-20');
  const tag = (name, date) => execFileSync('git', ['tag', '-a', '-m', name, name], { cwd: r.dir, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_COMMITTER_DATE: date } });
  tag('v1.0.0', '2026-03-01T12:00:00+05:00'); // 07:00 UTC
  tag('v1.0.1', '2026-03-01T09:00:00+00:00'); // later, though its text sorts first
  let failReflog = true;
  const shipped = createShipped({ run: (args) => (failReflog && args[0] === 'reflog' ? Promise.resolve({ ok: false, out: '' }) : r.run(args)) });
  const first = await shipped.read();
  assert.equal(first.key, '', 'nothing answered yet: no answer is made up');
  assert.equal(first.tasks.has('TASK-20'), false);
  failReflog = false;
  const next = await shipped.read();
  assert.equal(next.tasks.get('TASK-20'), 'in');
  assert.deepEqual(next.releases.map((x) => x.name), ['v1.0.1', 'v1.0.0']);
});

test('work rewritten while it was joined: nothing is proven, and older work is never called out of main', async () => {
  const r = repo();
  r.git('checkout', '-q', '-b', 'task-12');
  const own = r.commit('twelve');
  r.git('checkout', '-q', 'main');
  r.git('checkout', '-q', '-b', 'next');
  r.commit('other work');
  r.git('cherry-pick', own);
  r.git('checkout', '-q', 'main');
  r.git('merge', '-q', '--squash', 'next');
  r.git('commit', '-q', '-m', 'Release 1.1.0');
  const shipped = await read(r);
  assert.equal(shipped.tasks.get('TASK-12'), '', 'its tip is in no joined branch, and its commit is older than main');
  assert.equal(shipped.tasks.get('TASK-12') === 'out', false);
});

test('a tag that is not on main is no release', async () => {
  const r = repo();
  r.git('tag', 'v0.1.0');
  r.git('checkout', '-q', '-b', 'task-6');
  r.commit('six');
  r.git('tag', 'v0.2.0');
  r.git('tag', 'not-a-version');
  r.git('checkout', '-q', 'main');
  assert.deepEqual((await read(r)).releases.map((x) => x.name), ['v0.1.0']);
});

test('a release made as one squashed commit off main: its tag counts, lightweight or annotated, for the page and for a wait', async () => {
  const r = repo();
  const base = r.git('rev-parse', 'HEAD');
  r.commit('work');
  // the same content as main's tip, in one commit of its own on the old base: what a public release branch holds
  const squashed = r.git('commit-tree', '-p', base, '-m', 'Release', 'HEAD^{tree}');
  r.git('tag', 'v1.0.0', squashed);
  r.git('tag', '-a', '-m', 'annotated', 'v1.0.1', squashed);
  r.git('checkout', '-q', '-b', 'foreign', base);
  const foreign = r.commit('never-on-main');
  r.git('tag', 'v2.0.0', foreign);
  r.git('tag', '-a', '-m', 'annotated', 'v2.0.1', foreign);
  r.git('tag', 'v3.0.0', 'main^{tree}'); // a tag on a tree, no commit: no release
  r.git('checkout', '-q', 'main');
  r.commit('later'); // main went on: the released tree is in its history, not at its tip
  const names = (releases) => releases.map((x) => x.name).sort();
  assert.deepEqual(names((await read(r)).releases), ['v1.0.0', 'v1.0.1']);
  assert.deepEqual(names(await readReleases({ run: r.run })), ['v1.0.0', 'v1.0.1']);
  await assert.rejects(readReleases({ run: r.run, main: 'nowhere' }), /git failed/);
});

test('kept until a branch or tag moves; a failing or slow git keeps the old answer; git gets no argument it could read as an option', async () => {
  const r = repo();
  r.git('checkout', '-q', '-b', 'task-7');
  r.commit('seven');
  r.git('checkout', '-q', 'main');
  r.git('merge', '-q', '--ff-only', 'task-7');
  const calls = [];
  let mode = 'ok';
  const run = async (args) => {
    calls.push(args);
    if (mode === 'fail') return { ok: false, out: '' };
    if (mode === 'slow') await new Promise((resolve) => setTimeout(resolve, 300));
    return r.run(args);
  };
  const shipped = createShipped({ run, waitMs: 100 });
  const settled = async (done) => { for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 50)); };
  await shipped.read();
  await settled(() => shipped.last().key); // a loaded machine can take longer than waitMs for the first answer
  const first = shipped.last();
  assert.equal(first.tasks.get('TASK-7'), 'in');
  const asked = calls.length;
  assert.equal(await shipped.read(), first, 'nothing moved: the same answer');
  assert.equal(calls.length, asked + 1, 'only the refs were asked');
  const ownOptions = /^--(?:format=|merged=[0-9a-f]{40,64}$|not$|no-merges$)|^-1$|^--$/;
  for (const args of calls) for (const arg of args.slice(1)) assert.ok(!arg.startsWith('-') || ownOptions.test(arg), `an option of our own: ${arg}`);
  r.commit('main moves');
  mode = 'fail';
  assert.equal(await shipped.read(), first, 'git failed: the old answer');
  mode = 'slow';
  assert.equal(await shipped.read(), first, 'git is slow: the old answer at once');
  await settled(() => shipped.last() !== first);
  assert.notEqual(shipped.last(), first, 'the slow answer lands later');
  assert.equal(shipped.last().tasks.get('TASK-7'), 'in');
});

test('the server: a Done task shipped in a squashed release reads as merged, an unproven one says nothing, releases are in /api/state', async (t) => {
  const { git, makeStartedProject, startScript, waitFor, freshPort } = require('./helpers');
  const port = freshPort();
  const taskFile = (n) => `---\nid: TASK-${n}\ntitle: Task ${n}\nstatus: Done\nlabels: []\ncreated_date: '2026-11-01T00:00:00Z'\nupdated_date: '2026-11-01T00:00:00Z'\n---\n`;
  const project = makeStartedProject({ withGit: true, config: { port }, files: { 'backlog/tasks/task-9 - A.md': taskFile(9), 'backlog/tasks/task-10 - B.md': taskFile(10), 'backlog/tasks/task-11 - C.md': taskFile(11), 'backlog/tasks/task-12 - D.md': taskFile(12).replace(/created_date: '[^']*'/, "created_date: '2099-01-01T00:00:00Z'") } });
  const work = (file) => { fs.writeFileSync(path.join(project.root, file), 'x\n'); git(project.root, 'add', '-A'); git(project.root, 'commit', '-q', '-m', file); };
  git(project.root, 'checkout', '-q', '-b', 'task-10');
  work('ten.txt');
  git(project.root, 'checkout', '-q', 'main');
  git(project.root, 'checkout', '-q', '-b', 'task-11');
  work('eleven-old.txt');
  git(project.root, 'checkout', '-q', 'main');
  git(project.root, 'checkout', '-q', '-b', 'other-name');
  work('eleven.txt');
  git(project.root, 'checkout', '-q', 'main');
  git(project.root, 'merge', '-q', '--no-ff', '-m', 'Merge TASK-11', 'other-name');
  git(project.root, 'checkout', '-q', '-b', 'task-12');
  work('twelve-old.txt');
  git(project.root, 'checkout', '-q', 'main');
  git(project.root, 'checkout', '-q', '-b', 'twelve-elsewhere');
  work('twelve.txt');
  git(project.root, 'checkout', '-q', 'main');
  git(project.root, 'merge', '-q', '--no-ff', '-m', 'Merge TASK-12', 'twelve-elsewhere');
  git(project.root, 'checkout', '-q', '-b', 'next');
  git(project.root, 'checkout', '-q', '-b', 'task-9-words');
  work('nine.txt');
  git(project.root, 'checkout', '-q', 'next');
  git(project.root, 'merge', '-q', '--no-ff', '-m', 'Merge TASK-9', 'task-9-words');
  git(project.root, 'checkout', '-q', 'main');
  git(project.root, 'merge', '-q', '--squash', 'next');
  git(project.root, 'commit', '-q', '-m', 'Release 1.0.0');
  git(project.root, 'tag', 'v1.0.0');
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  const state = await (await fetch(`${base}/api/state`)).json();
  const merged = (id) => state.tasks.find((task) => task.id === id).merged;
  assert.equal(merged('TASK-9'), true, 'shipped in the squashed release');
  assert.equal(merged('TASK-10'), null, 'not proven and older than main: nothing is said, never "not merged"');
  assert.equal(merged('TASK-11'), true, 'its branch proves nothing, but a merge on main names it');
  assert.equal(merged('TASK-12'), null, 'a merge older than the task holds nothing of it');
  const details = await (await fetch(`${base}/api/item/TASK-12`)).json();
  assert.equal((details.item || details).merged, null, 'the details say what the list says');
  assert.deepEqual(state.releases.map((r) => r.name), ['v1.0.0']);
});
