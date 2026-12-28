// Manual-step (user-action) cards stay honest: the owner's «done» / «skip» closes the card itself at once, a card of a finished
// task is flagged as a hint for the coordinator but still shown and counted, and a card open for 7 days wears a quiet «old» tag.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { makeProject, startScript, waitFor, runScript, withCardFp, pageCookie } = require('./helpers');
const { ownerWaiting } = require('../plugin/monitor/lib/owner-wait');
const i18n = require('../plugin/monitor/i18n');

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const taskFile = (n, status) => `---\nid: TASK-${n}\ntitle: Work ${n}\nstatus: ${status}\ncreated_date: '2026-12-01 10:00'\nlabels: []\n---\n\nbody\n`;
const DAY = 24 * 3600 * 1000;
const card = (id, extra = {}) => ({ id, title: `Step ${id}`, detail: 'do it', status: 'open', createdAt: new Date(Date.now() - 60000).toISOString(), ...extra });

const boot = async (t, actions, files = {}, requests = []) => {
  const port = await freePort();
  const project = makeProject({ withGit: true, config: { port }, files });
  fs.mkdirSync(project.stateDir, { recursive: true });
  const file = path.join(project.stateDir, 'user-actions.json');
  fs.writeFileSync(file, JSON.stringify(Object.fromEntries(actions.map((a) => [a.id, a]))));
  if (requests.length) fs.writeFileSync(path.join(project.stateDir, 'requests.jsonl'), requests.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  const state = async () => (await fetch(`${base}/api/state`)).json();
  const click = async (body) => fetch(`${base}/api/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}`, 'X-AgentDesk': '1', Cookie: await pageCookie(base) }, body: JSON.stringify(await withCardFp(base, body)) });
  const close = (status) => {
    const lines = fs.readFileSync(path.join(project.stateDir, 'requests.jsonl'), 'utf8').trim().split('\n');
    const { id } = JSON.parse(lines[lines.length - 1]);
    const res = runScript(project, 'card.js', ['request-close', JSON.stringify({ id, status, message: 'cannot reach the router' })]);
    assert.equal(res.status, 0, res.stderr);
  };
  return { state, click, close, stored: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
};

test('«done» closes the card itself at once, and «skip» closes it as skipped', async (t) => {
  const { state, click, stored } = await boot(t, [card('step-a'), card('step-b'), card('step-c')]);
  assert.equal((await state()).userActions.length, 3);
  assert.equal((await click({ type: 'user_done', target: 'step-a' })).status, 200);
  assert.equal((await click({ type: 'skip_step', target: 'step-b' })).status, 200);
  const cards = stored();
  assert.equal(cards['step-a'].status, 'done');
  assert.equal(cards['step-b'].status, 'skipped');
  assert.equal(cards['step-a'].closedBy, 'owner');
  assert.ok(cards['step-a'].doneAt);
  assert.equal(cards['step-c'].status, 'open', 'other cards are untouched');
  const s = await state();
  assert.deepEqual(s.userActions.map((u) => u.id), ['step-c'], 'the closed cards are gone from the next state');
  assert.equal(s.ownerWaiting.steps, 1);
  // a second click on a closed card is refused
  assert.equal((await click({ type: 'user_done', target: 'step-a' })).status, 400);
});

test('«delegate» leaves the card open: the coordinator still has to do the step', async (t) => {
  const { click, stored } = await boot(t, [card('step-a')]);
  assert.equal((await click({ type: 'delegate_step', target: 'step-a' })).status, 200);
  assert.equal(stored()['step-a'].status, 'open');
});

test('a handed-over step the coordinator closes as done is closed itself, so it stays away without the click', async (t) => {
  const { state, click, close, stored } = await boot(t, [card('step-a')]);
  await click({ type: 'delegate_step', target: 'step-a' });
  close('done');
  assert.equal(stored()['step-a'].status, 'done');
  assert.equal(stored()['step-a'].closedBy, 'coordinator');
  await waitFor(async () => (await state()).userActions.length === 0, { what: 'the card to leave' });
});

test('a click closed as done is closed, whatever happens to the card of its step', () => {
  const closeWith = (cards) => {
    const project = makeProject();
    fs.mkdirSync(project.stateDir, { recursive: true });
    fs.writeFileSync(path.join(project.stateDir, 'user-actions.json'), cards);
    const file = path.join(project.stateDir, 'requests.jsonl');
    fs.writeFileSync(file, `${JSON.stringify({ id: 'aaaaaaaaaaaaaaaa', type: 'delegate_step', target: 'step-a', status: 'picked', createdAt: new Date().toISOString() })}\n`);
    const { status, stdout, stderr } = runScript(project, 'card.js', ['request-close', JSON.stringify({ id: 'aaaaaaaaaaaaaaaa', status: 'done', message: 'x' })]);
    return { status, stdout, stderr, last: JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\n').at(-1)).status };
  };
  const empty = closeWith('null');
  assert.deepEqual([empty.status, empty.last, /NOTE/.test(empty.stdout)], [0, 'done', false], empty.stderr);
  const broken = closeWith('{ "step-a": ');
  assert.deepEqual([broken.status, broken.last], [0, 'done'], broken.stderr);
});

test('a handed-over step the coordinator rejects comes back, with its message', async (t) => {
  const { state, click, close, stored } = await boot(t, [card('step-a')]);
  await click({ type: 'delegate_step', target: 'step-a' });
  close('rejected');
  assert.equal(stored()['step-a'].status, 'open');
  await waitFor(async () => (await state()).userActions[0].ownerSettled === false, { what: 'the card to come back' });
  const s = await state();
  assert.equal(s.ownerWaiting.steps, 1);
  assert.equal(s.requests.find((r) => r.target === 'step-a').message, 'cannot reach the router');
  assert.equal((await click({ type: 'delegate_step', target: 'step-a' })).status, 200, 'and it can be handed over again');
});

test('a step whose handover was closed as done before is closed before that click leaves the file', async (t) => {
  const old = new Date(Date.now() - 20 * DAY).toISOString();
  const { state, stored } = await boot(t, [card('step-a', { createdAt: new Date(Date.now() - 30 * DAY).toISOString() }), card('step-b')], {}, [
    { id: 'aaaaaaaaaaaaaaaa', type: 'delegate_step', target: 'step-a', status: 'done', createdAt: old, at: old },
    { id: 'bbbbbbbbbbbbbbbb', type: 'delegate_step', target: 'step-b', status: 'done', createdAt: old, at: old }, // step-b was opened again since
  ]);
  await waitFor(() => stored()['step-a'].status === 'done', { what: 'the sweep', timeoutMs: 80000 });
  assert.equal(stored()['step-b'].status, 'open');
  assert.deepEqual((await state()).userActions.map((u) => u.id), ['step-b']);
});

test('a card of a Done task, or of an archived one, is flagged taskDone and STILL counted', async (t) => {
  const { state } = await boot(t, [card('s-done', { task: 'TASK-7' }), card('s-live', { task: 'TASK-8' }), card('s-gone', { task: 'TASK-9' }), card('s-put-away', { task: 'TASK-6' }), card('s-plain')], {
    'backlog/tasks/task-7 - Work-7.md': taskFile(7, 'Done'),
    'backlog/tasks/task-8 - Work-8.md': taskFile(8, 'In Progress'),
    'backlog/archive/tasks/task-9 - Work-9.md': taskFile(9, 'To Do'),
    'backlog/completed/task-6 - Work-6.md': taskFile(6, 'Done'),
  });
  const s = await state();
  const byId = Object.fromEntries(s.userActions.map((u) => [u.id, u]));
  assert.equal(byId['s-done'].taskDone, true);
  assert.equal(byId['s-gone'].taskDone, true);
  assert.equal(byId['s-put-away'].taskDone, true, 'moved to completed/');
  assert.equal(byId['s-live'].taskDone, undefined);
  assert.equal(byId['s-plain'].taskDone, undefined);
  assert.equal(s.ownerWaiting.steps, 5, 'Done comes before merge, deploy and the live check: the card still counts');
  assert.deepEqual(s.ownerWaiting.ids.sort(), ['s-done', 's-gone', 's-live', 's-plain', 's-put-away']);
});

test('ownerWaiting: a step flagged taskDone, and a question card of a finished task, are still counted', () => {
  const requestsByTarget = new Map();
  const count = ownerWaiting({ userActions: [{ id: 'a' }, { id: 'b', taskDone: true }, { id: 'q', taskDone: true, isQuestion: true }], requestsByTarget, staleAfterMs: 6 * 3600 * 1000 });
  assert.equal(count.steps, 3);
  assert.deepEqual(count.ids, ['a', 'b', 'q']);
});

test('a question card whose task is Done stays in the state and is counted', async (t) => {
  const { state } = await boot(t, [card('q-1', { task: 'TASK-7', kind: 'question' })], { 'backlog/tasks/task-7 - Work-7.md': taskFile(7, 'Done') });
  const s = await state();
  assert.deepEqual(s.userActions.map((u) => [u.id, u.isQuestion, u.taskDone]), [['q-1', true, true]]);
  assert.equal(s.ownerWaiting.steps, 1);
});

test('card.js action-done after an owner skip keeps «skipped»', () => {
  const project = makeProject({ withGit: true });
  fs.mkdirSync(project.stateDir, { recursive: true });
  const file = path.join(project.stateDir, 'user-actions.json');
  fs.writeFileSync(file, JSON.stringify({ 's1': card('s1', { status: 'skipped', closedBy: 'owner' }), 's2': card('s2') }));
  assert.match(runScript(project, 'card.js', ['action-done', JSON.stringify({ id: 's1' })]).stdout, /closed/);
  assert.match(runScript(project, 'card.js', ['action-done', JSON.stringify({ id: 's2' })]).stdout, /closed/);
  const cards = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(cards.s1.status, 'skipped');
  assert.equal(cards.s2.status, 'done');
});

test('archiving: old done and skipped cards move to the archive, open and recent ones stay', () => {
  const { archiveDoneUserActions } = require('../plugin/monitor/lib/archive-state');
  const project = makeProject({ withGit: true });
  fs.mkdirSync(project.stateDir, { recursive: true });
  const old = new Date(Date.now() - 60 * DAY).toISOString();
  const file = path.join(project.stateDir, 'user-actions.json');
  fs.writeFileSync(file, JSON.stringify({ d: card('d', { status: 'done', doneAt: old }), k: card('k', { status: 'skipped', doneAt: old }), r: card('r', { status: 'skipped', doneAt: new Date().toISOString() }), o: card('o', { createdAt: old }) }));
  archiveDoneUserActions(project.stateDir, path.join(project.stateDir, 'archive'));
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))).sort(), ['o', 'r']);
});

test('the page tags: «old» after 7 days, «task finished» for a finished task, each after a « · » separator, and the cards still render', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
  const code = html.slice(html.indexOf('const STEP_OLD_MS'), html.indexOf('const userRow'));
  const tx = (key) => ({ 'ua.old': 'قديم — راجعه', 'ua.taskDone': 'المهمة انتهت' }[key]);
  const stepTags = new Function('tx', `${code}; return stepTags;`)(tx);
  const fresh = new Date(Date.now() - DAY).toISOString(), old = new Date(Date.now() - 8 * DAY).toISOString();
  assert.equal(stepTags({ createdAt: fresh }), '');
  assert.match(stepTags({ createdAt: old }), /^ · <span class="req stale">قديم — راجعه<\/span>$/);
  assert.match(stepTags({ createdAt: fresh, taskDone: true }), /^ · <span class="req stale">المهمة انتهت<\/span>$/);
  const both = stepTags({ createdAt: old, taskDone: true });
  assert.ok(both.includes('المهمة انتهت') && both.includes('قديم — راجعه'));
  assert.equal((html.match(/\$\{stepTags\(u\)\}/g) || []).length, 2, 'on the question/step row and on the grouped step row');
  assert.doesNotMatch(html, /!u\.taskDone/, 'a finished task never hides its card');
  const source = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'i18n.js'), 'utf8');
  for (const text of ['قديم — راجعه', 'المهمة انتهت', 'Old — review it', 'Task finished']) assert.ok(source.includes(text), text);
  assert.ok(i18n);
});

test('card.js refuses a field it does not know and names the ones it has, before anything is written', () => {
  const project = makeProject();
  const card = (verb, input) => runScript(project, 'card.js', [verb, JSON.stringify(input)]);
  const wrong = card('details', { id: 'TASK-1', summary: 's', choices: [{ label: 'a' }] });
  assert.equal(wrong.status, 2);
  assert.match(wrong.stderr, /card details has no field "choices"; it has id, title, summary, options/);
  assert.match(card('details', { id: 'TASK-1', summary: 's', options: [{ label: 'a', detail: 'x' }] }).stderr, /an option has no field "detail"; it has label, effect/);
  assert.match(card('request-close', { id: 'aaaaaaaa11', status: 'done', note: 'x' }).stderr, /has no field "note"; it has id, status, message, by/);
  assert.equal(fs.existsSync(path.join(project.stateDir, 'details.json')), false);
  assert.equal(card('details', { id: 'TASK-1', summary: 's', options: [{ label: 'a', effect: 'x' }], recommend: 'a' }).status, 0);
  const help = runScript(project, 'card.js', ['--help']).stderr;
  assert.match(help, /decision: title, summary, options, combinable, recommend/);
  assert.match(help, /options is a list of/);
});

test('every field an MCP card tool offers is one card.js reads', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'card.js'), 'utf8');
  const fields = new Function(`${/const FIELDS = \{[\s\S]*?\n\};/.exec(source)[0]} return FIELDS;`)();
  const server = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'mcp', 'server.js'), 'utf8');
  const shared = [...(/const explanationProperties = \{([\s\S]*?)\n\};/.exec(server)[1]).matchAll(/^  (\w+):/gm)].map((found) => found[1]);
  assert.deepEqual(shared.filter((name) => !fields.decision.includes(name) || !fields.details.includes(name)), []);
  assert.ok(shared.length >= 4);
});

test('(TASK-523) card.js takes "matters" on a decision and a step card, refuses anything but 1 to 20, and keeps it nowhere', () => {
  const project = makeProject();
  const run = (verb, input) => runScript(project, 'card.js', [verb, JSON.stringify(input)]);
  for (const matters of [0, 21, 1.5, '2']) assert.match(run('action-open', { id: 'm1', title: 'Step', matters }).stderr, /"matters" must be a whole number from 1 to 20/);
  assert.equal(run('action-open', { id: 'm1', title: 'Step', matters: 2 }).status, 0);
  assert.equal(JSON.stringify(JSON.parse(fs.readFileSync(path.join(project.stateDir, 'user-actions.json'), 'utf8'))).includes('matters'), false);
  assert.match(run('details', { id: 'TASK-1', summary: 's', matters: 2 }).stderr, /has no field "matters"/);
});
