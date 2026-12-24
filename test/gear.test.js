// The gear's menu: its rules as plain functions, and the built page in a real browser against a real server (headless Chrome over the
// DevTools protocol; skipped where no Chrome is installed, and on Node 20, which has no WebSocket).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const { waitFor } = require('./helpers');
const { SKIP, openPage } = require('./support/browser-page');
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

// The row of numbers as the page shows it: the numbers, the chosen one, which can be clicked, whether it is faded, and whether the line about usage shows.
const NUMBERS = "(() => { const all = [...document.querySelectorAll('[data-agents]')]; const box = document.getElementById('set-agents-box'); return [all.map((b) => b.dataset.agents).join(), all.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent).join(), all.filter((b) => !b.disabled).length, Number(getComputedStyle(box).opacity) < 1 && box.getClientRects().length === 1, document.getElementById('set-agents-cost').getClientRects().length > 0]; })()";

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

const click = (id) => `document.getElementById('${id}').click()`;
const text = (id) => `document.getElementById('${id}').textContent`;
const checked = (id) => `document.getElementById('${id}').getAttribute('aria-checked')`;

test('the last line of the menu is the version that runs, hidden while there is none', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, load, eventually } = await openPage(t);
  await load();
  await run(click('gear'));
  await eventually("!document.getElementById('gear-version').hidden", 'the version');
  const { version } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'plugin', '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.deepEqual(await run("(() => { const line = document.getElementById('gear-version'); return [document.getElementById('gear-main').lastElementChild === line, line.innerText.trim().split(/\\s+/).join(' '), line.lastElementChild.dir]; })()"), [true, `Version ${version}`, 'ltr']);
  // in one step, so that no state from the server comes in between
  assert.equal(await run("(() => { render({ ...rawState, about: {} }); return document.getElementById('gear-version').getClientRects().length; })()"), 0);
});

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
  assert.deepEqual(await run(NUMBERS), ['2,3,4,5,6,8', '2', 0, true, false], 'off by default: the number is there, faded, and cannot be clicked');
  await run("document.querySelector('[data-agents=\"6\"]').click()");
  assert.deepEqual([await run(NUMBERS), saved().isSet], [['2,3,4,5,6,8', '2', 0, true, false], undefined]);
  await key('Tab', 9);
  assert.equal(await run('document.activeElement.id'), 'set-parallel');
  await key(' ', 32, { text: ' ' });
  await waitFor(() => saved().parallel === true, { what: 'the switch to be saved' });
  assert.equal(await run('document.activeElement.id'), 'set-parallel', 'a redraw keeps the focus');
  assert.deepEqual(await run(NUMBERS), ['2,3,4,5,6,8', '2', 6, false, true]);
  await run("document.querySelector('[data-agents=\"8\"]').click()");
  await waitFor(() => saved().agents === 8, { what: 'the largest number' });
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
  await run(`${click('gear')}; ${click('set-parallel')}; document.querySelector('[data-agents="4"]').click(); ${click('set-pause')}`);
  await eventually("!document.getElementById('fail-work').hidden && !document.getElementById('fail-pause').hidden", 'both lines');
  assert.deepEqual(await run(`[${checked('set-parallel')}, document.querySelector('[data-agents="2"]').getAttribute('aria-pressed'), document.querySelector('#fail-work span').textContent, ${checked('set-pause')}, document.querySelector('#fail-pause span').textContent, document.getElementById('pausebar').hidden]`), ['false', 'true', 'Not saved; still 2', 'false', 'Not saved; still off', true]);
  assert.match(await run(text('toast')), /cannot write/);
  fs.chmodSync(env.AGENTDESK_HOME, 0o700);
  await run("document.querySelector('[data-retry=\"work\"]').click()");
  await waitFor(() => readWorkSettings(project.root, env).agents === 4, { what: 'the second try' });
  await eventually("document.querySelector('#fail-work span').textContent === 'Not saved; still off'", 'the line about the switch');
  await run("document.querySelector('[data-retry=\"work\"]').click()");
  await waitFor(() => readWorkSettings(project.root, env).parallel, { what: 'the second try of the switch' });
  await eventually("document.getElementById('fail-work').hidden", 'the line to go');
  assert.equal(await run("document.getElementById('fail-pause').hidden"), false, 'the other one stays until it is tried again');
});
