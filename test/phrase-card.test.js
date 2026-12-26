// A card that asks the owner to type words in the chat: the `phrase` field is checked and served, and the page shows the words whole
// with a Copy button, in the waiting row and in the details, with no reply box and no hand-over button (neither is the owner's yes).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { makeProject, runScript, startScript, waitFor, readJson, tmpDir, pageCookie, withCardFp } = require('./helpers');
const { CHROME, startChrome } = require('./support/chrome');

const PHRASE = 'موافق على تغيير اسم المجلدات القديمة كلها إلى الاسم الجديد بعد أخذ نسخة احتياطية منها';
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const open = (project, input) => runScript(project, 'card.js', ['action-open', JSON.stringify({ id: 'say-yes', title: 'Approve the rename?', ...input })]);
const serve = async (t, project) => {
  const { port } = readJson(path.join(project.root, '.claude', 'monitor.json'));
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  return base;
};

test('phrase is one line of at most 200 characters, and nothing is opened otherwise', () => {
  const project = makeProject();
  for (const [phrase, why] of [[7, /must be a string/], [['yes'], /must be a string/], ['yes\nplease', /one line/], ['x'.repeat(201), /over 200/]]) {
    const res = open(project, { phrase });
    assert.notEqual(res.status, 0, JSON.stringify(phrase).slice(0, 40));
    assert.match(res.stderr, why);
  }
  const file = path.join(project.stateDir, 'user-actions.json');
  assert.equal(fs.existsSync(file), false);
  const res = open(project, { phrase: '  yes, rename\u200b them \n' });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(readJson(file)['say-yes'].phrase, 'yes, rename them', 'as it will be pasted');
});

test('a phrase card is served with its words, waits like a step, and cannot be handed over', async (t) => {
  const project = makeProject({ config: { port: await freePort() } });
  assert.equal(open(project, { phrase: PHRASE }).status, 0);
  const base = await serve(t, project);
  const state = await (await fetch(`${base}/api/state`)).json();
  const [card] = state.userActions;
  assert.deepEqual([card.phrase, card.isQuestion, state.ownerWaiting.count], [PHRASE, false, 1]);
  assert.equal((await (await fetch(`${base}/api/item/say-yes`)).json()).phrase, PHRASE);
  const res = await fetch(`${base}/api/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'X-AgentDesk': '1', Cookie: await pageCookie(base) }, body: JSON.stringify(await withCardFp(base, { type: 'delegate_step', target: 'say-yes' })) });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /cannot be delegated/);
});

const cdp = (url) => new Promise((resolve, reject) => {
  const ws = new WebSocket(url);
  let next = 0; const waiting = new Map();
  ws.onmessage = (event) => { const msg = JSON.parse(event.data); if (waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); } };
  ws.onerror = reject;
  ws.onopen = () => resolve({
    send: (method, params = {}) => new Promise((done) => { const id = ++next; waiting.set(id, done); ws.send(JSON.stringify({ id, method, params })); }),
    close: () => ws.close(),
  });
});

test('the page shows the phrase whole with Copy, in the row and in the details, without a reply box or a hand-over', { skip: (!CHROME && 'no Chrome here') || (typeof WebSocket !== 'function' && 'this Node has no WebSocket (22 and later do)'), timeout: 60000 }, async (t) => {
  const project = makeProject({ config: { port: await freePort(), language: 'ar' } });
  assert.equal(open(project, { phrase: PHRASE, detail: 'للموافقة اكتب العبارة التالية في المحادثة.' }).status, 0);
  const base = await serve(t, project);
  const dir = tmpDir('agentdesk-chrome-');
  const profile = path.join(dir, 'profile');
  const chrome = startChrome(profile);
  t.after(async () => { const exited = new Promise((resolve) => chrome.once('exit', resolve)); chrome.kill('SIGKILL'); await exited; fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const portFile = path.join(profile, 'DevToolsActivePort');
  const port = await waitFor(() => { try { return fs.readFileSync(portFile, 'utf8').split('\n')[0].trim() || null; } catch { return null; } }, { what: 'Chrome to start', timeoutMs: 30000 });
  const target = await waitFor(async () => { try { return (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === 'page'); } catch { return null; } }, { what: 'a page target' });
  const session = await cdp(target.webSocketDebuggerUrl);
  t.after(() => session.close());
  const evaluate = async (expression) => (await session.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
  await session.send('Page.navigate', { url: base });
  await waitFor(async () => (await evaluate('!!document.querySelector("#steps .phrase")')) === true, { what: 'the phrase row' });
  await evaluate('document.getElementById("inbox-btn").click()');
  const seen = (box) => evaluate(`(() => { const el = document.querySelector('${box}'); const words = el.querySelector('.phrase-t'); return {
    words: words.textContent, cut: words.scrollWidth > words.clientWidth + 1 || words.scrollHeight > words.clientHeight + 1,
    button: el.querySelector('.phrase .copy').textContent.trim(), reply: !!el.querySelector('textarea.answer'),
    acts: [...el.querySelectorAll('[data-type]')].map((b) => b.dataset.type) }; })()`);
  const row = await seen('#steps .row');
  assert.deepEqual(row, { words: PHRASE, cut: false, button: 'نسخ', reply: false, acts: ['user_done', 'skip_step', 'defer_user_action'] });

  await evaluate('window.copied = []; navigator.clipboard.writeText = async (text) => { window.copied.push(text); }');
  await evaluate('document.querySelector("#steps .phrase .copy").click()');
  assert.deepEqual(await evaluate('window.copied'), [PHRASE]);
  assert.equal(await evaluate('document.querySelector("#steps .phrase .copy").textContent'), 'تم النسخ');
  assert.equal(await evaluate('document.getElementById("drawer").classList.contains("open")'), false, 'copying does not open the details');
  await waitFor(async () => (await evaluate('document.querySelector("#steps .phrase .copy").textContent.trim()')) === 'نسخ', { what: 'the button to come back' });
  await evaluate('navigator.clipboard.writeText = async () => { throw new Error("no"); }');
  await evaluate('document.querySelector("#steps .phrase .copy").click()');
  assert.equal(await evaluate('document.querySelector("#steps .phrase .copy").textContent'), 'تعذر النسخ');

  await evaluate('document.querySelector("#steps .row .title").click()');
  await waitFor(async () => (await evaluate('!!document.querySelector("#drawer-body .phrase") && !!document.querySelector("#drawer-acts [data-type]")')) === true, { what: 'the details' });
  const drawer = await seen('#drawer');
  assert.deepEqual(drawer, { words: PHRASE, cut: false, button: 'نسخ', reply: false, acts: ['user_done', 'skip_step', 'defer_user_action'] });
});
