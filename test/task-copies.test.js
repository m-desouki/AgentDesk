// What the page says of a task that main and several worktrees hold a copy of (lib/task-copies.js, lib/task-bases.js, server.js readTasks).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { git, makeProject, quietPort, startScript, waitFor } = require('./helpers');
const { settleTask } = require('../plugin/monitor/lib/task-copies');
const { blobIdOf, taskIdOfFile, parseTree, parseBatch, createTaskBases } = require('../plugin/monitor/lib/task-bases');

const doc = ({ status = 'To Do', title = 'Work', done = [false, false], notes = '', updated = '2026-11-20 10:00', created = '2026-11-19 10:00', ...fields } = {}) => ({
  created, updated, notes, fields: { status, title, ...fields }, lists: { items: done.map((value, i) => ({ text: `criterion ${i + 1}`, done: value })) },
});
const settle = (main, copies, more = {}) => settleTask({ main, copies: copies.map(([copy, base = null], i) => ({ doc: copy, base, inBase: Boolean(base), branch: `branch-${i + 1}` })), ...more });
const ticks = (settled) => settled.doc.lists.items.map((item) => (item.done ? 'x' : '-')).join('');
const LATE = '2026-11-22 10:00';

test('a worktree\'s value counts only where its own branch changed it', () => {
  const base = doc();
  const onlyTicked = settle(doc({ status: 'In Progress', updated: '2026-11-21 10:00' }), [[doc({ done: [true, false], updated: LATE }), base]]);
  assert.deepEqual([onlyTicked.doc.fields.status, ticks(onlyTicked), onlyTicked.branch, onlyTicked.doc.updated], ['In Progress', 'x-', 'branch-1', LATE], 'the newer copy adds its tick and leaves the status');
  const statusInBranch = settle(doc(), [[doc({ status: 'In Progress', updated: LATE }), base]]);
  assert.equal(statusInBranch.doc.fields.status, 'In Progress', 'main left the status alone, the branch set it');
  const labels = settle(doc({ labels: ['later'] }), [[doc({ priority: 'high', updated: LATE }), base]]);
  assert.deepEqual([labels.doc.fields.labels, labels.doc.fields.priority], [['later'], 'high'], 'each side keeps the field it changed');
});

test('what both changed is main\'s; ticks and notes are joined', () => {
  const base = doc({ notes: 'Plan agreed.' });
  const both = settle(doc({ status: 'Done', title: 'Work, renamed', done: [true, false], notes: 'Plan agreed.\n\nLive since noon.' }),
    [[doc({ status: 'In Progress', title: 'Work, other', done: [false, true], notes: 'Plan agreed.\n\nBuilt.', updated: LATE }), base]]);
  assert.deepEqual([both.doc.fields.status, both.doc.fields.title, ticks(both)], ['Done', 'Work, renamed', 'xx']);
  assert.equal(both.doc.notes, 'Plan agreed.\n\nLive since noon.\n\nBuilt.');
  const unticked = settle(doc({ done: [true, true] }), [[doc({ done: [false, true], updated: LATE }), doc({ done: [true, true] })]]);
  assert.equal(ticks(unticked), '-x', 'a tick the branch took back is gone');
});

test('two branches: the one written last gives the status, the ticks of both count', () => {
  const base = doc();
  const settled = settle(doc(), [[doc({ status: 'In Progress', done: [true, false], updated: '2026-11-21 10:00' }), base], [doc({ status: 'Done', done: [false, true], updated: LATE }), base]]);
  assert.deepEqual([settled.doc.fields.status, ticks(settled), settled.branch], ['Done', 'xx', 'branch-2']);
});

test('criteria rewritten in the branch are shown as the branch has them, unless main rewrote them too', () => {
  const rewritten = doc({ updated: LATE });
  rewritten.lists.items = [{ text: 'another', done: true }];
  assert.deepEqual(settle(doc(), [[rewritten, doc()]]).doc.lists.items, [{ text: 'another', done: true }]);
  const mine = doc();
  mine.lists.items = [{ text: 'mine', done: false }];
  assert.deepEqual(settle(mine, [[rewritten, doc()]]).doc.lists.items, [{ text: 'mine', done: false }]);
});

test('put away in main means no live copy; a task that got the number again is a new one', () => {
  const away = doc({ updated: '2026-11-21 10:00' });
  assert.equal(settle(null, [[doc({ status: 'In Progress', updated: LATE }), doc()]], { away }), null);
  assert.equal(settle(null, [[doc({ updated: LATE })]], { away }), null, 'a copy git knows nothing about');
  assert.equal(settle(doc(), [], { away }), null, 'the live file came back with a merge');
  assert.equal(settle(null, [[doc({ created: '2026-11-22 09:00', updated: LATE, title: 'New' })]], { away }).doc.fields.title, 'New');
  assert.equal(settle(null, [[doc({ updated: LATE, status: 'Done' }), doc()]]), null, 'main removed the file');
  assert.equal(settle(null, [[doc({ updated: LATE }), doc()]], { mainUnread: true }).branch, 'branch-1', 'main has it and it cannot be read');
  assert.equal(settle(null, [[doc()]]).branch, 'branch-1', 'only the branch has it');
});

test('git knows no older version: main\'s values stand, a later copy adds its ticks', () => {
  const main = doc({ status: 'In Progress' });
  const later = settle(main, [[doc({ status: 'To Do', done: [true, false], notes: 'Built.', updated: LATE })]]);
  assert.deepEqual([later.doc.fields.status, ticks(later), later.doc.notes], ['In Progress', 'x-', 'Built.']);
  assert.equal(settle(main, [[doc({ done: [true, true], updated: '2026-11-19 11:00' })]]).doc, main, 'an old copy says nothing');
  assert.equal(settle(main, [[doc({ created: '2026-11-22 09:00', done: [true, true], updated: LATE })]]).doc, main, 'another task with the same number');
});

test('git\'s answers: file names, trees, old files', () => {
  assert.deepEqual(['task-12 - A.md', 'task-1.2 - B.md', 'TASK-3 - C.md', 'readme.md'].map(taskIdOfFile), ['TASK-12', 'TASK-1.2', 'TASK-3', '']);
  assert.deepEqual([...parseTree('100644 blob aa\tbacklog/tasks/task-1 - Ä b.md\x00100644 blob bb\tbacklog/tasks/x.md\0')], [['TASK-1', ['aa']]]);
  assert.deepEqual([...parseBatch(Buffer.from('aa blob 3\né\n\nbb missing\ncc blob 0\n\n'))], [['aa', 'é\n'], ['cc', '']]);
  assert.equal(blobIdOf('hello\n'), 'ce013625030ba8dba906f756967f9e9ca394464a', 'the id `git hash-object` gives');
});

test('git is asked again only when a commit moved, and not on every build when it fails', async () => {
  const calls = [];
  let now = 1000;
  let broken = false;
  const bases = createTaskBases({ tasksPath: 'backlog/tasks', read: (text) => text, now: () => now, run: async (args) => {
    calls.push(args[0]);
    if (broken) return { ok: false, out: '', code: 128 };
    return { ok: true, out: { 'merge-base': 'base', 'ls-tree': '100644 blob aa\tbacklog/tasks/task-1 - A.md\0', 'cat-file': Buffer.from('aa blob 2\nhi\n') }[args[0]] };
  } });
  const ask = async (main, heads) => { calls.length = 0; const files = await bases.filesAt(main, heads, { forget: true }); return [files.get(heads[0])?.get('TASK-1'), calls.join(' ')]; };
  assert.deepEqual(await ask('m1', ['w1', 'w2', 'w1']), [['aa'], 'merge-base merge-base ls-tree']);
  assert.deepEqual(await ask('m1', ['w1', 'w2']), [['aa'], '']);
  assert.deepEqual(await ask('m2', ['w1']), [['aa'], 'merge-base']);
  assert.deepEqual([...await bases.readBlobs(['aa'])], [['aa', 'hi']]);
  calls.length = 0;
  await bases.readBlobs(['aa'], { forget: true });
  assert.deepEqual(calls, []);
  broken = true;
  assert.deepEqual(await ask('m3', ['w1']), [undefined, 'merge-base']);
  assert.deepEqual(await ask('m3', ['w1']), [undefined, '']);
  now += 61000;
  assert.deepEqual(await ask('m3', ['w1']), [undefined, 'merge-base']);
});

// ---- the server, on real repositories ----
const file = (id, { status = 'To Do', ticked = 0, updated = '2026-11-20 10:00', title = `Work ${id}`, notes = '' } = {}) => `---\nid: ${id}\ntitle: ${title}\nstatus: ${status}\ncreated_date: '2026-11-19 10:00'\nupdated_date: '${updated}'\nlabels: []\ndependencies: []\n---\n\n## Acceptance Criteria\n<!-- AC:BEGIN -->\n${[1, 2].map((n) => `- [${n <= ticked ? 'x' : ' '}] #${n} criterion ${n}`).join('\n')}\n<!-- AC:END -->\n${notes ? `\n## Implementation Notes\n\n<!-- SECTION:NOTES:BEGIN -->\n${notes}\n<!-- SECTION:NOTES:END -->\n` : ''}`;
const nameOf = (id) => `backlog/tasks/${id.toLowerCase()} - Work.md`;
const put = (root, name, text) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); };
const serve = async (t, prepare, { withGit = true, files, env } = {}) => {
  const port = quietPort();
  const project = makeProject({ config: { port, net: false }, withGit, files });
  const worktree = (name) => { const dir = path.join(project.root, 'worktrees', name); git(project.root, 'worktree', 'add', '-q', '-b', name, dir); return dir; };
  const commit = (dir, message = 'change') => { git(dir, 'add', '-A', '--', 'backlog'); git(dir, 'commit', '-q', '-m', message); };
  prepare({ root: project.root, worktree, commit });
  const server = startScript(project, 'server.js', [], { env });
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; fs.rmSync(project.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const get = async (route) => (await fetch(`http://127.0.0.1:${port}${route}`)).json();
  const state = await waitFor(async () => { try { const now = await get('/api/state'); return now.tasks ? now : null; } catch { return null; } }, { what: 'the server', timeoutMs: 15000 });
  return { root: project.root, get, state, task: (id) => state.tasks.find((entry) => entry.id === id) };
};

test('server: status, archive and hand edits of main hold against newer worktree copies; the branch\'s ticks show', async (t) => {
  const ids = ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4', 'TASK-5'];
  const { get, state, task } = await serve(t, ({ root, worktree, commit }) => {
    const wt = worktree('task-1');
    put(wt, nameOf('TASK-1'), file('TASK-1', { ticked: 1, updated: LATE, notes: 'Built.' })); // a tick and a note, not committed
    put(wt, nameOf('TASK-2'), file('TASK-2', { ticked: 2, updated: LATE }));
    put(wt, nameOf('TASK-3'), file('TASK-3', { status: 'Done', updated: LATE }));
    put(wt, nameOf('TASK-6'), file('TASK-6'));
    commit(wt);
    put(root, nameOf('TASK-1'), file('TASK-1', { status: 'In Progress', updated: '2026-11-21 10:00' }));
    fs.mkdirSync(path.join(root, 'backlog/archive/tasks'), { recursive: true });
    fs.renameSync(path.join(root, nameOf('TASK-2')), path.join(root, 'backlog/archive/tasks/task-2 - Work.md'));
    fs.mkdirSync(path.join(root, 'backlog/completed'), { recursive: true });
    fs.renameSync(path.join(root, nameOf('TASK-4')), path.join(root, 'backlog/completed/task-4 - Work.md'));
    put(wt, nameOf('TASK-4'), file('TASK-4', { status: 'In Progress', updated: LATE }));
    put(root, nameOf('TASK-5'), file('TASK-5', { title: 'Edited by hand' })); // no new date
    put(wt, nameOf('TASK-5'), file('TASK-5', { ticked: 1, updated: LATE }));
  }, { files: Object.fromEntries(ids.map((id) => [nameOf(id), file(id)])) });
  assert.deepEqual(state.tasks.map((entry) => `${entry.id} ${entry.status} ${entry.acDone}/${entry.acTotal}`).sort(), ['TASK-1 In Progress 1/2', 'TASK-3 Done 0/2', 'TASK-5 To Do 1/2', 'TASK-6 To Do 0/2']);
  assert.equal(task('TASK-5').title, 'Edited by hand');
  assert.deepEqual(state.archivedTasks.map((entry) => entry.id).sort(), ['TASK-2', 'TASK-4']);
  const one = await get('/api/item/TASK-1');
  assert.deepEqual([one.status, one.notes, one.acceptanceCriteria.map((item) => item.done)], ['In Progress', 'Built.', [true, false]], 'the drawer says what the list says');
  assert.deepEqual([(await get('/api/item/TASK-2')).archived, (await get('/api/item/TASK-4')).archived], [true, false]);
});

test('server: finished tasks that Backlog.md 2 keeps in completed/ are in the archived list, each task once and newest first', async (t) => {
  const { state } = await serve(t, ({ root }) => {
    const at = (folder, id, options) => put(root, `backlog/${folder}/${id.toLowerCase()} - Work.md`, file(id, options));
    at('archive/tasks', 'TASK-1', { updated: '2026-11-21 10:00' });
    at('completed', 'TASK-2', { status: 'Done', updated: '2026-11-21T09:00:00Z' }); // version 2 writes the time this way
    at('archive/tasks', 'TASK-3', { title: 'Before the upgrade' });
    at('completed', 'TASK-3', { status: 'Done', title: 'After the upgrade' });
    at('completed', 'TASK-4', { status: 'Done' }); // its number was given to a later task, which is on the board
  }, { withGit: false, files: { [nameOf('TASK-4')]: file('TASK-4', { updated: LATE }) } });
  assert.deepEqual(state.archivedTasks.map(({ id, title }) => `${id} ${title}`), ['TASK-1 Work TASK-1', 'TASK-2 Work TASK-2', 'TASK-3 After the upgrade']);
  assert.deepEqual(state.tasks.map(({ id }) => id), ['TASK-4']);
});

test('server: a backlog that git ignores, with an old copy and a later one in the worktrees', async (t) => {
  const { state } = await serve(t, ({ root, worktree }) => {
    git(root, 'rm', '-r', '-q', '--cached', 'backlog');
    fs.appendFileSync(path.join(root, '.gitignore'), 'backlog/\n');
    git(root, 'commit', '-q', '-am', 'ignore the backlog');
    const wt = worktree('task-1');
    put(wt, nameOf('TASK-1'), file('TASK-1', { ticked: 1, updated: LATE }));
    put(wt, nameOf('TASK-2'), file('TASK-2', { status: 'To Do', ticked: 2, updated: '2026-11-19 12:00' }));
    worktree('task-9');
    put(root, nameOf('TASK-1'), file('TASK-1', { status: 'In Progress' }));
    put(root, nameOf('TASK-2'), file('TASK-2', { status: 'Done' }));
  }, { files: { [nameOf('TASK-1')]: file('TASK-1'), [nameOf('TASK-2')]: file('TASK-2') } });
  assert.deepEqual(state.tasks.map((entry) => `${entry.id} ${entry.status} ${entry.acDone}`).sort(), ['TASK-1 In Progress 1', 'TASK-2 Done 0']);
});

test('server: main removed a task, or cannot read its file, while a worktree still has the untouched copy: the page goes on', async (t) => {
  const names = { [nameOf('TASK-1')]: file('TASK-1'), [nameOf('TASK-2')]: file('TASK-2'), [nameOf('TASK-3')]: file('TASK-3') };
  const { root, get, state } = await serve(t, ({ worktree }) => { worktree('task-1'); }, { files: names });
  assert.equal(state.tasks.length, 3);
  fs.rmSync(path.join(root, nameOf('TASK-1')));
  put(root, nameOf('TASK-2'), 'damaged');
  put(root, nameOf('TASK-3'), file('TASK-3', { status: 'In Progress', updated: LATE }));
  const now = await waitFor(async () => { const s = await get('/api/state'); return s.tasks.some((entry) => entry.status === 'In Progress') ? s : null; }, { what: 'the change in main', timeoutMs: 15000 });
  assert.deepEqual(now.tasks.map((entry) => `${entry.id} ${entry.status}`).sort(), ['TASK-2 To Do', 'TASK-3 In Progress']);
  assert.equal(now.stateWarnings[0].file, 'task-2 - Work.md');
  assert.equal((await get('/api/whoami')).buildError, undefined);
  assert.equal((await get('/api/item/TASK-2')).title, 'Work TASK-2', 'the drawer opens what the list shows');
});

test('server: a change made only in a worktree shows by itself, without waiting for the next build that something else causes', async (t) => {
  let folder = '';
  const { get } = await serve(t, ({ worktree }) => { folder = worktree('task-1'); }, { files: { [nameOf('TASK-1')]: file('TASK-1') }, env: { MONITOR_COPIES_TTL_MS: '1000' } });
  await new Promise((resolve) => setTimeout(resolve, 2500)); // the builds of the start are over; the next one is 30 s away
  put(folder, nameOf('TASK-1'), file('TASK-1', { status: 'In Progress', updated: LATE }));
  await waitFor(async () => (await get('/api/state')).tasks[0].status === 'In Progress', { what: 'the status from the worktree', timeoutMs: 12000 });
});
