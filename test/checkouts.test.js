// The page shows what is in the backlog whatever git says about the folder, and says so when it cannot (lib/checkouts.js, server.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { execFileSync } = require('child_process');
const { git, makeProject, runScript, startScript, tmpDir, waitFor, cpuMs } = require('./helpers');
const { ownCheckouts, parseWorktreeList, gitTrouble, otherBacklog, isRootOf } = require('../plugin/monitor/lib/checkouts');

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const item = (id, title, extra = '') => `---\nid: ${id}\ntitle: ${title}\nstatus: To Do\ncreated_date: '2026-11-19 10:00'\n${extra}---\n\nbody\n`;
const BACKLOG = {
  'tasks/task-1 - One.md': item('TASK-1', 'One'),
  'tasks/task-2 - Two.md': item('TASK-2', 'Two'),
  'decisions/decision-1 - Pick.md': '---\nid: decision-1\ntitle: Pick\ndate: \'2026-11-19\'\nstatus: proposed\n---\n\nbody\n',
  'drafts/draft-1 - Idea.md': item('DRAFT-1', 'Idea', 'labels:\n  - suggestion\n'),
  'archive/tasks/task-9 - Old.md': item('TASK-9', 'Old'),
};
const backlogIn = (folder) => Object.fromEntries(Object.entries(BACKLOG).map(([name, text]) => [path.join(folder, name), text]));
const write = (root, name, text) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); };
const commitAll = (dir) => { git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'first'); };

const serve = async (t, { config = {}, files = backlogIn('backlog'), prepare = () => {}, env = () => ({}) } = {}) => {
  const port = await freePort();
  const project = makeProject({ config: { port, net: false, ...config }, files });
  prepare(project.root);
  const server = startScript(project, 'server.js', [], { env: env(project) });
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; fs.rmSync(project.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const get = async (route) => (await fetch(`http://127.0.0.1:${port}${route}`)).json();
  const state = () => get('/api/state');
  await waitFor(async () => { try { return Boolean((await state()).tasks); } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  return { project, root: project.root, get, state };
};
const ids = (list) => list.map((entry) => entry.id).sort();

test('a folder that is not a git repository: everything in the backlog is on the page, changes are seen, and `git init` doubles nothing', async (t) => {
  const { project, root, get, state } = await serve(t);
  const first = await state();
  assert.deepEqual([ids(first.tasks), ids(first.decisions), ids(first.suggestions), ids(first.archivedTasks)], [['TASK-1', 'TASK-2'], ['decision-1'], ['DRAFT-1'], ['TASK-9']]);
  assert.deepEqual(first.stateWarnings, [], 'no repository is a normal way to work');
  assert.equal(first.remaining.count, 2);
  assert.equal((await get('/api/item/TASK-1')).title, 'One');
  const schedule = await get('/api/schedule');
  assert.deepEqual([...schedule.ready, ...schedule.idle].map((line) => line.item).sort(), ['TASK-1', 'TASK-2']);
  assert.equal(JSON.parse(runScript(project, 'survey.js', ['--json']).stdout).backlog.open.length, 2);
  assert.match((await get('/api/diagnostics')).text, /Tasks: .*todo 2/);

  write(root, 'backlog/tasks/task-3 - Three.md', item('TASK-3', 'Three'));
  await waitFor(async () => (await state()).tasks.length === 3, { what: 'the new task' });

  git(root, 'init', '-q', '-b', 'main');
  commitAll(root);
  write(root, 'backlog/tasks/task-3 - Three.md', item('TASK-3', 'Three again'));
  const later = await waitFor(async () => { const now = await state(); return now.tasks.some((task) => task.checkout === 'main') ? now : null; }, { what: 'the new repository' });
  assert.deepEqual(ids(later.tasks), ['TASK-1', 'TASK-2', 'TASK-3']);
  assert.deepEqual(later.workers, []);
});

const worktreeWith = (repo, dir, name, text) => { git(repo, 'worktree', 'add', '-q', '-b', path.basename(dir), dir); write(dir, name, text); };
const NEWER = item('TASK-2', 'Two, newer', "updated_date: '2026-11-20 10:00'\n");

test('a project kept in a subfolder of a repository: its tasks and its worktrees\' copies are read', async (t) => {
  const repo = tmpDir('agentdesk-repo-');
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const port = await freePort();
  for (const [name, text] of Object.entries(backlogIn('app/backlog'))) write(repo, name, text);
  write(repo, 'app/.claude/monitor.json', JSON.stringify({ name: 'sub', port, net: false }));
  write(repo, '.gitignore', '.monitor/\nworktrees/\n');
  git(repo, 'init', '-q', '-b', 'main');
  commitAll(repo);
  worktreeWith(repo, path.join(repo, 'app/worktrees/task-2'), 'app/backlog/tasks/task-2 - Two.md', NEWER);
  const server = startScript({ root: path.join(repo, 'app') }, 'server.js');
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const state = await waitFor(async () => { try { return await (await fetch(`http://127.0.0.1:${port}/api/state`)).json(); } catch { return null; } }, { what: 'the server' });
  assert.deepEqual(state.tasks.map((task) => `${task.id} ${task.title} ${task.checkout}`).sort(), ['TASK-1 One main', 'TASK-2 Two, newer task-2']);
});

test('a project folder without git around a repository named by "repo", with the worktrees beside it', async (t) => {
  const { state } = await serve(t, {
    config: { repo: 'site' },
    files: backlogIn('site/backlog'),
    prepare: (root) => {
      git(path.join(root, 'site'), 'init', '-q', '-b', 'main');
      commitAll(path.join(root, 'site'));
      worktreeWith(path.join(root, 'site'), path.join(root, 'worktrees/task-2'), 'backlog/tasks/task-2 - Two.md', NEWER);
    },
  });
  const now = await state();
  assert.deepEqual(now.tasks.map((task) => `${task.id} ${task.title}`).sort(), ['TASK-1 One', 'TASK-2 Two, newer']);
  assert.deepEqual(now.stateWarnings, []);
});

test('a backlog that sits elsewhere in the project is named, not passed over', async (t) => {
  const { state } = await serve(t, { config: { repo: 'site' }, prepare: (root) => { fs.mkdirSync(path.join(root, 'site')); git(path.join(root, 'site'), 'init', '-q', '-b', 'main'); } });
  const now = await state();
  assert.deepEqual(now.tasks, []);
  assert.deepEqual(now.stateWarnings, [{ kind: 'backlogElsewhere', name: 'backlog', expected: path.join('site', 'backlog') }]);
});

test('git refuses the folder, or is not installed: the tasks are shown, with a warning', async (t) => {
  const initGit = (root) => { git(root, 'init', '-q', '-b', 'main'); commitAll(root); };
  const refused = await serve(t, { prepare: initGit, env: () => ({ GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' }) });
  const now = await refused.state();
  assert.deepEqual([ids(now.tasks), now.stateWarnings], [['TASK-1', 'TASK-2'], [{ kind: 'git', name: 'owner' }]]);
  assert.match((await refused.get('/api/diagnostics')).text, /unreadable files 0, git owner/);

  const noGit = await serve(t, { prepare: initGit, env: (project) => ({ PATH: path.join(project.root, 'no-tools') }) });
  const without = await noGit.state();
  assert.deepEqual([ids(without.tasks), without.stateWarnings], [['TASK-1', 'TASK-2'], [{ kind: 'git', name: 'missing' }]]);
});

test('a backlog folder or file that cannot be read is a warning, until it can', { skip: !process.getuid || process.getuid() === 0 }, async (t) => {
  const locked = [];
  t.after(() => { for (const file of locked) try { fs.chmodSync(file, 0o755); } catch { /* gone */ } });
  const lock = (file) => { locked.push(file); fs.chmodSync(file, 0o000); };
  const { root, state } = await serve(t, { prepare: (dir) => lock(path.join(dir, 'backlog/tasks')) });
  const tasksDir = path.join(root, 'backlog/tasks');
  assert.deepEqual((await state()).stateWarnings, [{ kind: 'backlogRead', name: path.join('backlog', 'tasks'), files: 0 }]);
  fs.chmodSync(tasksDir, 0o755);
  await waitFor(async () => { const now = await state(); return now.tasks.length === 2 && !now.stateWarnings.length; }, { what: 'the tasks once the folder can be read' });
  lock(path.join(tasksDir, 'task-1 - One.md'));
  write(root, 'backlog/tasks/task-4 - Four.md', 'cut short by a full disk');
  await waitFor(async () => (await state()).stateWarnings.some((warning) => warning.kind === 'backlogRead' && warning.files === 2), { what: 'the unreadable and the damaged file' });
});

const ignoresCase = (dir) => { try { return fs.statSync(dir.toUpperCase()).ino === fs.statSync(dir).ino; } catch { return false; } };

test('only a commit id is taken as the head of a worktree', () => {
  const head = (value) => parseWorktreeList(`worktree /x\nHEAD ${value}\nbranch refs/heads/main\n`)[0].head;
  for (const id of ['a'.repeat(40), '0f'.repeat(32)]) assert.equal(head(id), id);
  for (const bad of ['', '0'.repeat(40), '0'.repeat(64), '--output=x', 'HEAD', 'a'.repeat(39), 'A'.repeat(40), `${'a'.repeat(40)}..main`]) assert.equal(head(bad), '', bad);
});

test('a project reached through a link, or written in another letter case, is one checkout', (t) => {
  const repo = tmpDir('agentdesk-one-');
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  write(repo, 'a.txt', 'a');
  git(repo, 'init', '-q', '-b', 'main');
  commitAll(repo);
  git(repo, 'worktree', 'add', '-q', '-b', 'task-5', path.join(repo, 'worktrees/task-5'));
  const listing = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo, encoding: 'utf8' });
  const branches = (named) => ownCheckouts(listing, { repo: named, worktreesDir: path.join(named, 'worktrees') }).map((tree) => tree.branch);
  assert.deepEqual(branches(repo), ['main', 'task-5']);
  const link = `${repo}-link`;
  fs.symlinkSync(repo, link);
  t.after(() => fs.rmSync(link, { force: true }));
  assert.deepEqual(branches(link), ['main', 'task-5']);
  if (ignoresCase(repo)) assert.deepEqual(branches(repo.toUpperCase()), ['main', 'task-5']);
  // a worktree kept inside the main checkout that is itself the project
  assert.deepEqual(ownCheckouts(listing, { repo: path.join(repo, 'worktrees/task-5'), worktreesDir: path.join(repo, 'elsewhere') }).map((tree) => tree.branch), ['task-5']);
});

test('gitTrouble and otherBacklog: what is a normal way to work and what is not', (t) => {
  assert.equal(gitTrouble({ ok: true }), '');
  assert.equal(gitTrouble({ ok: false, code: 128, stderr: 'fatal: not a git repository (or any of the parent directories): .git' }), '');
  assert.equal(gitTrouble({ ok: false, code: 128, stderr: 'fatal: something else' }), 'failed');
  const { root } = makeProject({ files: { 'backlog.config.yml': 'project_name: "x"\nbacklog_directory: "work/items"\n', 'work/items/tasks/task-1 - One.md': item('TASK-1', 'One') } });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.equal(otherBacklog({ root, repo: root, backlogDir: path.join(root, 'backlog') }), path.join(root, 'work/items'));
  assert.equal(otherBacklog({ root, repo: root, backlogDir: path.join(root, 'work/items') }), '');
});

test('the name of the backlog folder is read fast from a hostile settings file, and never from what is not a plain file', () => {
  const root = tmpDir();
  const look = () => otherBacklog({ root, repo: root, backlogDir: path.join(root, 'none') });
  write(root, 'work/tasks/task-1 - One.md', item('TASK-1', 'One'));
  for (const line of ['work', ' "work" ', "\t'work'\r"]) { write(root, 'backlog.config.yml', `a: b\nbacklog_directory:${line}\n`); assert.equal(look(), path.join(root, 'work'), JSON.stringify(line)); }
  write(root, 'backlog.config.yml', `backlog_directory: x${' '.repeat(500000)}y\n`);
  const ms = cpuMs(() => {
    assert.equal(look(), '');
    write(root, 'backlog.config.yml', `backlog_directory:${' \t'.repeat(250000)}`);
    assert.equal(look(), '');
  });
  assert.ok(ms < 1000, `${ms} ms`);
  fs.rmSync(path.join(root, 'backlog.config.yml'));
  execFileSync('mkfifo', [path.join(root, 'backlog.config.yml')]);
  assert.equal(look(), ''); // a read of it would never come back
  fs.rmSync(root, { recursive: true, force: true });
});

test('a server is this project\'s when it names the config\'s root, as written or by its real path; its own word is not followed through a link', () => {
  const dir = fs.realpathSync(tmpDir());
  const [shop, other, link] = ['shop', 'other', 'link'].map((name) => path.join(dir, name));
  fs.mkdirSync(shop); fs.mkdirSync(other); fs.symlinkSync(shop, link);
  for (const [answered, root] of [[shop, shop], [`${shop}/`, shop], [shop, link], [link, link]]) assert.equal(isRootOf(answered, root), true, `${answered} ${root}`);
  // a server started through the link, which leads to another project by now, is not that other project's
  fs.rmSync(link); fs.symlinkSync(other, link);
  for (const [answered, root] of [[link, other], [shop, link], [shop, other], [path.join(shop, 'inner'), shop], [dir, shop]]) assert.equal(isRootOf(answered, root), false, `${answered} ${root}`);
  for (const answered of ['', '.', path.basename(shop), undefined, null, 7]) assert.equal(isRootOf(answered, process.cwd()), false, String(answered));
});
