// How the server reads what others wrote: a backlog file saved with CRLF, a task file named only "task-12.md", a draft or decision
// whose id is spelled in another case, an agent row whose task is a number. And what one failing step does not take with it:
// a click whose request line is written, the page when its dictionary is gone for a moment, the 30-second safety rebuild.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, startScript, waitFor, readJson, withCardFp, pageCookie, freshPort, tmpDir, PLUGIN_DIR } = require('./helpers');
const { repeatTick } = require('../plugin/monitor/lib/repeat-tick');

const crlf = (text) => text.replace(/\n/g, '\r\n');
const taskFile = (id, title, body = '') => `---\nid: ${id}\ntitle: ${title}\nstatus: To Do\ncreated_date: '2026-11-20 10:00'\nlabels: []\ndependencies: []\n---\n\n${body}`;
const CHECKLISTS = '## Acceptance Criteria\n<!-- AC:BEGIN -->\n- [ ] #1 first\n- [x] #2 second\n<!-- AC:END -->\n\n## Definition of Done\n<!-- DOD:BEGIN -->\n- [ ] #1 tested\n<!-- DOD:END -->\n';

const serve = async (t, project, script = 'server.js') => {
  const server = startScript(project, script);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${readJson(project.configFile).port}`;
  const get = async (route) => (await fetch(`${base}${route}`)).json();
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  const act = async (body) => fetch(`${base}/api/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'X-AgentDesk': '1', Cookie: await pageCookie(base) }, body: JSON.stringify(await withCardFp(base, body)) });
  return { base, get, act, server };
};

test('a task and a decision saved with CRLF line ends keep their checklists, and the decision its body without front matter', async (t) => {
  const project = makeProject({ config: { language: 'en', port: freshPort() }, files: {
    'backlog/tasks/task-1 - Work.md': crlf(taskFile('TASK-1', 'Work', CHECKLISTS)),
    'backlog/decisions/decision-1 - Pick.md': crlf('---\nid: decision-1\ntitle: Pick\ndate: 2026-11-20\nstatus: proposed\n---\n\n## Context\n\nWhy.\n'),
  } });
  const { get } = await serve(t, project);
  const task = await get('/api/item/TASK-1');
  assert.deepEqual(task.acceptanceCriteria.map((c) => [c.text, c.done]), [['first', false], ['second', true]]);
  assert.deepEqual(task.definitionOfDone.map((c) => c.text), ['tested']);
  const decision = await get('/api/item/decision-1');
  assert.doesNotMatch(decision.body, /^---|status: proposed/);
  assert.match(decision.body, /Why\./);
});

test('a task file named only "task-12.md" opens in the drawer', async (t) => {
  const project = makeProject({ config: { language: 'en', port: freshPort() }, files: { 'backlog/tasks/task-12.md': taskFile('TASK-12', 'Bare name') } });
  const { get } = await serve(t, project);
  assert.equal((await get('/api/item/TASK-12')).title, 'Bare name');
});

test('a draft and a decision whose ids are written in another case are listed in the one spelling the page sends back', async (t) => {
  const project = makeProject({ config: { language: 'en', port: freshPort() }, files: {
    'backlog/drafts/draft-7 - Idea.md': taskFile('draft-7', 'An idea').replace('status: To Do', 'status: Draft'),
    'backlog/decisions/decision-3 - Pick.md': '---\nid: DECISION-3\ntitle: Pick\ndate: 2026-11-20\nstatus: proposed\n---\n\n## Context\n\nWhy.\n',
  } });
  const { get } = await serve(t, project);
  const state = await get('/api/state');
  assert.deepEqual(state.suggestions.map((s) => s.id), ['DRAFT-7']);
  assert.deepEqual(state.decisions.map((d) => d.id), ['decision-3']);
  assert.equal((await get('/api/item/DRAFT-7')).title, 'An idea');
  assert.equal((await get('/api/item/decision-3')).title, 'Pick');
});

test('an agent row whose task is a number or a list does not stop the state build', async (t) => {
  const project = makeProject({ config: { language: 'en', port: freshPort() }, files: { 'backlog/tasks/task-1 - Work.md': taskFile('TASK-1', 'Work') } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  const now = new Date().toISOString();
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({
    x: { id: 'x', role: 'executor', status: 'done', task: 5, startedAt: now, updatedAt: now },
    y: { id: 'y', role: 'executor', status: 'done', task: ['TASK-1', 'TASK-2'], startedAt: now, updatedAt: now },
  }));
  const { get } = await serve(t, project);
  const state = await get('/api/state');
  assert.deepEqual(state.tasks.map((task) => task.id), ['TASK-1']);
});

test('a «Later» whose request line is written but whose list cannot be is answered as not applied, and the next click applies it', async (t) => {
  const project = makeProject({ config: { language: 'en', port: freshPort() }, files: { 'backlog/tasks/task-1 - Work.md': taskFile('TASK-1', 'Work') } });
  const { act } = await serve(t, project);
  // the list of deferred tasks cannot be written: a folder with something in it stands where the file goes
  const inTheWay = path.join(project.stateDir, 'deferred-tasks.json');
  fs.mkdirSync(path.join(inTheWay, 'in-the-way'), { recursive: true });
  const res = await act({ type: 'defer_task', target: 'TASK-1' });
  assert.deepEqual([res.status, (await res.json()).error], [500, 'recorded, not applied: click again']);
  const lines = () => fs.readFileSync(path.join(project.stateDir, 'requests.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.type);
  assert.deepEqual(lines().map((r) => [r.type, r.target]), [['defer_task', 'TASK-1']], 'the line stays');
  fs.rmSync(inTheWay, { recursive: true });
  const again = await act({ type: 'defer_task', target: 'TASK-1' });
  assert.equal(again.status, 200, await again.text());
  assert.deepEqual(readJson(inTheWay), ['TASK-1']);
});

test('a page asked for while i18n.js is missing is a 500, and the server keeps answering', async (t) => {
  const holder = tmpDir('agentdesk-plugin-copy-');
  fs.cpSync(PLUGIN_DIR, path.join(holder, 'plugin'), { recursive: true });
  const monitor = path.join(holder, 'plugin', 'monitor');
  const project = makeProject({ config: { language: 'en', port: freshPort(), pages: { map: 'map.html' } }, files: { 'map.html': '<!doctype html><title>map</title>' } });
  const { base } = await serve(t, project, path.join(monitor, 'server.js'));
  fs.renameSync(path.join(monitor, 'i18n.js'), path.join(monitor, 'i18n.js.away'));
  assert.equal((await fetch(`${base}/map`)).status, 500);
  assert.equal((await fetch(`${base}/api/state`)).status, 200, 'the server is still up');
});

test('a tick that throws is reported and the next tick still comes', async () => {
  const timers = [];
  const reported = [];
  let runs = 0;
  repeatTick(async () => { runs += 1; if (runs === 1) throw new Error('git folder unreadable'); }, 30000, { onError: (e) => reported.push(e.message), setTimer: (fn, ms) => { timers.push([fn, ms]); return {}; } });
  await timers.shift()[0]();
  await timers.shift()[0]();
  assert.deepEqual([runs, reported, timers.length, timers[0][1]], [2, ['git folder unreadable'], 1, 30000]);
});
