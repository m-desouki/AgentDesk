// The gear's menu: its rules as plain functions, and the built page in a real browser against a real server (headless Chrome over the
// DevTools protocol; skipped where no Chrome is installed, and on Node 20, which has no WebSocket).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const vm = require('node:vm');
const { makeProject, startScript, waitFor, tmpDir } = require('./helpers');
const { CHROME, startChrome } = require('./support/chrome');
const { readWorkSettings } = require('../plugin/monitor/lib/work-settings');

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const logic = vm.runInNewContext(`${html.slice(html.indexOf('/* gear-logic:begin */'), html.indexOf('/* gear-logic:end */'))}; ({ gearMark, nextWish, withWishes, isSaved, agentLimit })`);

test('the mark on the gear: blocked notifications win over a muted sound; notifications simply off have none', () => {
  const mark = (over) => logic.gearMark({ wish: true, permission: 'granted', shown: true, sound: true, ...over });
  assert.deepEqual([mark({}), mark({ permission: 'denied' }), mark({ permission: 'denied', sound: false }), mark({ sound: false })], ['', 'blocked', 'blocked', 'muted']);
  assert.deepEqual([mark({ wish: false }), mark({ wish: false, permission: 'denied' }), mark({ shown: false, permission: 'denied' }), mark({ permission: 'default' })], ['', '', '', '']);
});

test('the notifications switch keeps the wish: a click while the browser blocks is remembered, a second one takes it back', () => {
  assert.equal(logic.nextWish(false, 'denied'), true);
  assert.equal(logic.nextWish(true, 'denied'), false);
  assert.equal(logic.nextWish(true, 'granted'), false);
  assert.equal(logic.nextWish(false, 'default'), true);
  assert.equal(logic.nextWish(true, 'default'), true, 'the browser is asked again');
});

test('a click shows before the server has it, and one task after another counts as a limit of 1', () => {
  const saved = { parallel: true, agents: 3, paused: false };
  const wishes = new Map([['set_agents', { target: '2' }], ['set_pause', { target: 'on' }]]);
  assert.deepEqual({ ...logic.withWishes(saved, wishes) }, { parallel: true, agents: 2, paused: true });
  assert.deepEqual([logic.isSaved(saved, 'set_agents', '3'), logic.isSaved(saved, 'set_pause', 'on')], [true, false]);
  assert.deepEqual([logic.agentLimit(saved), logic.agentLimit({ ...saved, parallel: false })], [3, 1]);
});

test('the header has the gear and the language only; the report is a row of the menu', () => {
  const icons = html.slice(html.indexOf('<span class="rowicons">'), html.indexOf('<div class="hrow meta">'));
  const menu = icons.slice(icons.indexOf('id="gear-menu"'), icons.indexOf('id="langsw"'));
  assert.deepEqual([...icons.matchAll(/class="ibtn"/g)].length, 1);
  for (const id of ['set-parallel', 'set-pause', 'notify', 'sound', 'report-open']) assert.ok(menu.includes(`id="${id}"`), id);
  assert.match(html, /<\/div><div class="pausebar" id="pausebar" role="status" hidden>.*<\/div><div id="sched" hidden>/, 'the pause is said over "Ready now", in its own line');
});

test('the menu closes when the page goes to the background, so it does not hold back a newer page', () => {
  const line = html.match(/^document\.addEventListener\('visibilitychange', .*setGear\(.*$/m)[0];
  const calls = [];
  const menu = { contains: (element) => element === 'a switch' };
  const document = { visibilityState: 'visible', activeElement: 'a switch', addEventListener(name, listener) { this[name] = listener; } };
  vm.runInNewContext(line, { document, $: () => menu, setGear: (...args) => calls.push(args.join()) });
  document.visibilitychange();
  assert.deepEqual(calls, []);
  document.visibilityState = 'hidden'; document.visibilitychange();
  document.activeElement = 'elsewhere'; document.visibilitychange();
  assert.deepEqual(calls, ['false,true', 'false,false'], 'the focus goes to the gear only when it was in the menu');
});

const SKIP = (!CHROME && 'no Chrome here') || (typeof WebSocket !== 'function' && 'this Node has no WebSocket (22 and later do)');
const connect = (url) => new Promise((resolve, reject) => {
  const ws = new WebSocket(url);
  let next = 0; const waiting = new Map();
  ws.onmessage = (event) => { const msg = JSON.parse(event.data); const done = waiting.get(msg.id); if (typeof done === 'function') done(msg); waiting.delete(msg.id); };
  ws.onerror = reject;
  ws.onopen = () => resolve({ send: (method, params = {}) => new Promise((done) => { const id = ++next; waiting.set(id, done); ws.send(JSON.stringify({ id, method, params })); }), close: () => ws.close() });
});
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

const openPage = async (t, config = {}) => {
  const port = await freePort();
  const project = makeProject({ withGit: true, config: { port, language: 'en', ...config } });
  const dir = tmpDir('agentdesk-gear-');
  const env = { AGENTDESK_HOME: path.join(dir, 'desk'), NODE_OPTIONS: `--require ${path.join(__dirname, 'support', 'calm-load.js')}` };
  const server = startScript(project, 'server.js', [], { env });
  const profile = path.join(dir, 'profile');
  const chrome = startChrome(profile);
  let session;
  t.after(async () => {
    session?.close();
    const exited = new Promise((resolve) => chrome.once('exit', resolve));
    chrome.kill('SIGKILL'); await exited;
    server.child.kill('SIGTERM'); await server.exited;
    try { fs.chmodSync(env.AGENTDESK_HOME, 0o700); } catch { /* not made */ }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server', timeoutMs: 20000 });
  const devtools = await waitFor(() => { try { return fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim() || null; } catch { return null; } }, { what: 'Chrome to start', timeoutMs: 30000 });
  const target = await waitFor(async () => { try { return (await (await fetch(`http://127.0.0.1:${devtools}/json/list`)).json()).find((x) => x.type === 'page'); } catch { return null; } }, { what: 'a page target' });
  session = await connect(target.webSocketDebuggerUrl);
  const run = async (expression) => { const { result } = await session.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (result?.exceptionDetails) throw new Error(`${expression}: ${result.exceptionDetails.exception?.description}`); return result?.result?.value; };
  const size = (width, height) => session.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const permission = (setting) => session.send('Browser.setPermission', { permission: { name: 'notifications' }, setting, origin: base });
  const key = async (name, code, extra = {}) => { for (const type of ['keyDown', 'keyUp']) await session.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, ...extra }); };
  const load = async () => {
    await session.send('Page.navigate', { url: base });
    await waitFor(() => run("typeof lastState !== 'undefined' && !!lastState && !document.getElementById('gear-project').hidden").catch(() => false), { what: 'the page', timeoutMs: 20000 });
  };
  await size(570, 900);
  return { project, env, run, size, permission, key, load, eventually: (expression, what) => waitFor(() => run(expression), { what, timeoutMs: 15000 }) };
};
const click = (id) => `document.getElementById('${id}').click()`;
const text = (id) => `document.getElementById('${id}').textContent`;
const checked = (id) => `document.getElementById('${id}').getAttribute('aria-checked')`;

test('the menu in a browser: saved by the server, the pause line, the keyboard, a small window, the report and the marks', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { project, env, run, size, permission, key, load, eventually } = await openPage(t);
  const saved = () => readWorkSettings(project.root, env);
  await permission('denied');
  await load();
  assert.deepEqual(await run("[document.getElementById('gear-menu').hidden, document.getElementById('pausebar').hidden, document.getElementById('gear-mark').hidden, document.getElementById('gear').getAttribute('aria-label')]"), [true, true, true, 'Settings'], 'blocked but never wanted: no mark');

  // the keyboard: Enter opens, Tab goes to the first switch, Space changes it, Escape gives the focus back
  await run("document.getElementById('gear').focus()");
  await key('Enter', 13, { text: '\r' });
  assert.deepEqual(await run("[document.activeElement.id, document.getElementById('gear').getAttribute('aria-expanded')]"), ['gear-menu', 'true']);
  await key('Tab', 9);
  assert.equal(await run('document.activeElement.id'), 'set-parallel');
  await key(' ', 32, { text: ' ' });
  await waitFor(() => saved().parallel === false, { what: 'the switch to be saved' });
  assert.deepEqual(await run("[document.getElementById('set-agents-box').hidden, document.activeElement.id]"), [true, 'set-parallel'], 'a redraw keeps the focus');
  await run(click('set-parallel'));
  await run("document.querySelector('[data-agents=\"4\"]').click(); document.querySelector('[data-agents=\"2\"]').click()");
  await waitFor(() => saved().parallel && saved().agents === 2, { what: 'the newest of two quick clicks' });
  assert.match(await run(text('set-parallel-sub')), /up to 2 agents/);
  await key('Escape', 27);
  assert.deepEqual(await run("[document.activeElement.id, document.getElementById('gear-menu').hidden]"), ['gear', true]);

  // the pause: amber line on the page, still healthy, Resume ends it
  await run(`${click('gear')}; ${click('set-pause')}`);
  await waitFor(() => saved().paused === true, { what: 'the pause' });
  assert.deepEqual(await run("[document.getElementById('pausebar').hidden, document.getElementById('pausebar').innerText.trim().split(/\\s*\\n\\s*/).join('|'), document.getElementById('verdict').textContent, document.getElementById('verdict').dataset.tip, document.getElementById('set-parallel-sub').textContent]"), [false, 'New tasks are paused|Resume', 'Healthy', 'Nothing needs attention', 'Applies again when new tasks resume.']);
  await run("document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }))");
  assert.equal(await run("document.getElementById('gear-menu').hidden"), true, 'a click outside closes the menu');
  await run(click('pause-resume'));
  await waitFor(() => saved().paused === false, { what: 'the end of the pause' });
  await eventually("document.getElementById('pausebar').hidden", 'the line to go');

  // a small window: the whole menu is inside it, and its last row is reached by scrolling
  for (const [width, height] of [[570, 600], [360, 640], [320, 480], [420, 300], [1400, 900]]) {
    await size(width, height);
    await run(click('gear'));
    const box = await run("(() => { const m = document.getElementById('gear-menu'); m.scrollTop = 9999; const r = m.getBoundingClientRect(), last = document.getElementById('report-open').getBoundingClientRect(); return { inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, last: last.bottom <= r.bottom + 1 && last.top >= r.top, wide: m.scrollWidth <= m.clientWidth }; })()");
    assert.deepEqual(box, { inside: true, last: true, wide: true }, `${width}x${height}`);
    await run(click('gear'));
  }
  await size(570, 900);

  // the report: the menu closes, and Escape in the report gives the focus back to the gear
  await run(`${click('gear')}; ${click('report-open')}`);
  assert.deepEqual(await run("[document.getElementById('gear-menu').hidden, document.getElementById('report-drawer').classList.contains('open')]"), [true, true]);
  await key('Escape', 27);
  assert.deepEqual(await run("[document.activeElement.id, document.getElementById('report-drawer').classList.contains('open')]"), ['gear', false]);

  // the wish while the browser blocks: remembered, marked, and in force once the browser allows
  await run(click('sound'));
  assert.deepEqual(await run("[document.getElementById('gear-mark').dataset.mark, document.getElementById('gear').title]"), ['muted', 'Settings · sound is muted']);
  await run(click('notify'));
  assert.deepEqual(await run(`[localStorage.getItem('monitor-notify'), ${checked('notify')}, document.getElementById('gear-mark').dataset.mark, document.getElementById('gear').title]`), ['on', 'false', 'blocked', 'Settings · the browser blocks notifications · sound is muted']);
  assert.match(await run(text('notify-sub')), /The browser blocks notifications/);
  await permission('granted');
  await eventually(`${checked('notify')} === 'true'`, 'the switch to follow the browser');
  assert.equal(await run("document.getElementById('gear-mark').dataset.mark"), 'muted');
});

test('a change that is not saved goes back, says so and can be tried again; "notifications": false hides the row', { skip: SKIP || (process.getuid?.() === 0 && 'root writes everywhere'), timeout: 120000 }, async (t) => {
  const { project, env, run, load, eventually } = await openPage(t, { notifications: false });
  await load();
  assert.equal(await run("document.getElementById('notify-row').hidden"), true);
  fs.mkdirSync(env.AGENTDESK_HOME, { recursive: true }); fs.chmodSync(env.AGENTDESK_HOME, 0o500);
  await run(`${click('gear')}; document.querySelector('[data-agents="4"]').click(); ${click('set-pause')}`);
  await eventually("!document.getElementById('fail-work').hidden && !document.getElementById('fail-pause').hidden", 'both lines');
  assert.deepEqual(await run(`[document.querySelector('[data-agents="3"]').getAttribute('aria-pressed'), document.querySelector('#fail-work span').textContent, ${checked('set-pause')}, document.querySelector('#fail-pause span').textContent, document.getElementById('pausebar').hidden]`), ['true', 'Not saved; still 3', 'false', 'Not saved; still off', true]);
  assert.match(await run(text('toast')), /cannot write/);
  fs.chmodSync(env.AGENTDESK_HOME, 0o700);
  await run("document.querySelector('[data-retry=\"work\"]').click()");
  await waitFor(() => readWorkSettings(project.root, env).agents === 4, { what: 'the second try' });
  await eventually("document.getElementById('fail-work').hidden", 'the line to go');
  assert.equal(await run("document.getElementById('fail-pause').hidden"), false, 'the other one stays until it is tried again');
});
