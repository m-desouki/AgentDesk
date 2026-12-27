// What the page says about one item: an answered card keeps its title, an open details drawer follows its file, a damaged task file is
// named, and a sub-task (TASK-1.2) opens, is recorded and is told from its parent.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeProject, runScript, startScript, waitFor, readJson, withCardFp, pageCookie } = require('./helpers');
const i18n = require('../plugin/monitor/i18n');

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const block = (name) => html.slice(html.indexOf(`/* ${name}:begin */`), html.indexOf(`/* ${name}:end */`));
const taskFile = (id, title, extra = '') => `---\nid: ${id}\ntitle: ${title}\nstatus: To Do\ncreated_date: '2026-11-20 10:00'\nlabels: []\ndependencies: []\n---\n\nbody\n${extra}`;
const taskPath = (id) => path.join('backlog', 'tasks', `${id.toLowerCase()} - Work.md`);

const serve = async (t, project) => {
  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${readJson(project.configFile).port}`;
  const get = async (route) => (await fetch(`${base}${route}`)).json();
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  return { base, get, act: async (body) => fetch(`${base}/api/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'X-AgentDesk': '1', Cookie: await pageCookie(base) }, body: JSON.stringify(await withCardFp(base, body)) }) };
};

test('an answered question keeps its title in the requests of the state, and a damaged task file is named', async (t) => {
  const project = makeProject({ config: { language: 'en' }, files: { [taskPath('TASK-1')]: taskFile('TASK-1', 'First') } });
  const added = runScript(project, 'card.js', ['action-open', JSON.stringify({ id: 'which-domain', title: 'Which domain should it use?', detail: 'Name it.', question: true })]);
  const { get, act } = await serve(t, project);
  if (added.status !== 0) assert.fail(added.stderr || added.stdout);
  const open = (await get('/api/state')).userActions[0];
  assert.equal(open.title, 'Which domain should it use?');
  const res = await act({ type: 'user_done', target: open.id, note: 'example.com' });
  assert.equal(res.status, 200, await res.text());
  assert.equal(runScript(project, 'card.js', ['action-done', JSON.stringify({ id: open.id })]).status, 0);
  const state = await waitFor(async () => { const s = await get('/api/state'); return s.userActions.length ? null : s; }, { what: 'the answered card to leave' });
  assert.equal(state.requests.find((r) => r.target === open.id).title, 'Which domain should it use?');

  fs.writeFileSync(path.join(project.root, taskPath('TASK-2')), 'no frontmatter at all\n');
  const warned = await waitFor(async () => (await get('/api/state')).stateWarnings.find((w) => w.kind === 'backlogRead'), { what: 'the warning' });
  assert.deepEqual([warned.files, warned.file], [1, 'task-2 - Work.md']);
});

test('the page names the damaged file and the task that names another one back, in both languages', () => {
  for (const language of i18n.languages) {
    assert.ok(i18n.translate(language, 'alert.backlogFile', { name: 'backlog/tasks', file: 'task-2 - Work.md' }).includes('task-2 - Work.md'));
    assert.ok(i18n.translate(language, 'remaining.cycle', { id: 'TASK-2' }).includes('TASK-2'));
    for (const reason of ['ran', 'runFailed', 'runStopped']) assert.ok(i18n.translate(language, 'remaining.reason')[reason], reason);
  }
  assert.doesNotMatch(html, /id="coord"|state\.coordinator|s\?\.coordinator\?\./, 'the coordinator model was never sent, so nothing shows it');
});

const drawer = ({ answers, selected = false }) => {
  const drawn = [];
  const body = { scrollTop: 120, contains: () => true };
  const ctx = {
    drawerId: 'TASK-1', drawerUrl: '/api/item/TASK-1', drawerHistoric: false, drawerToken: 1, drawerReadAt: Date.now(), drawerAnswer: JSON.stringify({ id: 'TASK-1', title: 'one' }),
    $: () => body, getSelection: () => ({ isCollapsed: !selected, anchorNode: {} }), renderDrawerActions() {},
    renderDrawerBody: (it) => { drawn.push(it.title); body.scrollTop = 0; },
    fetch: async () => { const next = answers.shift(); return { ok: next !== 404, json: async () => next }; }, Date, JSON,
  };
  vm.runInNewContext(`${block('drawer-refresh')}; this.refresh = refreshDrawer;`, ctx);
  return { ctx, drawn, body };
};
test('an open drawer: read again when the state changed, drawn only when its text did, at the same place', async () => {
  const one = drawer({ answers: [{ id: 'TASK-1', title: 'one' }, { id: 'TASK-1', title: 'two' }, 404, { id: 'TASK-1', title: 'three' }] });
  await one.ctx.refresh(false);
  assert.deepEqual(one.drawn, [], 'just read: nothing asked');
  await one.ctx.refresh(true);
  assert.deepEqual(one.drawn, [], 'the same text is not drawn again');
  await one.ctx.refresh(true);
  assert.deepEqual([one.drawn, one.body.scrollTop], [['two'], 120]);
  await one.ctx.refresh(true);
  assert.deepEqual(one.drawn, ['two'], 'gone meanwhile: the last text stays');
  one.ctx.drawerReadAt = Date.now() - 16000;
  await one.ctx.refresh(false);
  assert.deepEqual(one.drawn, ['two', 'three'], 'now and then without a change of the state');

  const reading = drawer({ answers: [{ id: 'TASK-1', title: 'two' }], selected: true });
  await reading.ctx.refresh(true);
  assert.deepEqual(reading.drawn, [], 'text is selected in it');
  const old = drawer({ answers: [{ id: 'TASK-1', title: 'two' }] });
  old.ctx.drawerHistoric = true;
  await old.ctx.refresh(true);
  assert.deepEqual(old.drawn, []);
});

test('a sub-task opens with its own text, and an agent on it is not put on its parent', async (t) => {
  const project = makeProject({ config: { language: 'en' }, files: { [taskPath('TASK-1')]: taskFile('TASK-1', 'Parent'), [taskPath('TASK-1.2')]: taskFile('TASK-1.2', 'Child') } });
  const set = runScript(project, 'agent.js', ['build-child', 'executor', 'working', 'task-1.2', 'work', '--model', 'sonnet']);
  const { get } = await serve(t, project);
  const state = await get('/api/state');
  assert.deepEqual(state.tasks.map((x) => x.id).sort(), ['TASK-1', 'TASK-1.2']);
  assert.equal((await get('/api/item/TASK-1.2')).title, 'Child');
  assert.equal((await get('/api/item/TASK-1')).title, 'Parent');
  assert.equal(set.status, 0, set.stderr);
  assert.equal(readJson(path.join(project.stateDir, 'agents.json'))['build-child'].task, 'TASK-1.2');
  assert.deepEqual(state.remaining.rows.map((r) => r.id), ['TASK-1'], 'the child is under Live operations');
});
