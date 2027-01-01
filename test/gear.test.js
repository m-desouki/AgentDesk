// The gear's menu: its rules as plain functions, and the built page in a real browser against a real server (headless Chrome over the
// DevTools protocol; skipped where no Chrome is installed).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const { waitFor } = require('./helpers');
const { SKIP, openPage, CUT_OFF_CREDIT_READS } = require('./support/browser-page');
const { isAtOnce } = require('../plugin/monitor/lib/credit-spend');
const { readWorkSettings, changeWorkSettings, changeOf } = require('../plugin/monitor/lib/work-settings');

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const logic = vm.runInNewContext(`${html.slice(html.indexOf('/* gear-logic:begin */'), html.indexOf('/* gear-logic:end */'))}; ({ gearMark, nextWish, withWishes, isSaved, agentLimit, stepIn, AGENT_NUMBERS, AT_ONCE_NUMBERS })`);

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

// The row of the number as the page shows it: the number, which of its two buttons can be clicked, whether it is faded, and the line under it.
const NUMBER = "[$('set-agents').textContent, ['set-agents-less', 'set-agents-more'].map((id) => ($(id).disabled ? '-' : 'x')).join(''), Number(getComputedStyle($('set-agents-row')).opacity) < 1, $('set-agents-sub').textContent]";
const RAISED = 'More agents use up the limit and computer faster.';
const COUNTS = 'This many agents can work at the same time.';
const TURN_ON = 'Turn on “Work in parallel” above to change this number.'; // under the greyed number

test('plus and minus go through the numbers the server takes, and stop at both ends', () => {
  const walk = (numbers, from, by) => { const seen = [from]; for (let next = logic.stepIn(numbers, from, by); next !== seen.at(-1); next = logic.stepIn(numbers, next, by)) seen.push(next); return seen; };
  assert.deepEqual([walk(logic.AGENT_NUMBERS, 2, 1), walk(logic.AGENT_NUMBERS, 10, -1), walk(logic.AT_ONCE_NUMBERS, 1, 1)], [[2, 3, 4, 5, 6, 7, 8, 9, 10], [10, 9, 8, 7, 6, 5, 4, 3, 2], [1, 2, 3, 4, 5]]);
  for (let n = 0; n < 12; n++) assert.deepEqual([Boolean(changeOf('set_agents', String(n))), isAtOnce(n)], [logic.AGENT_NUMBERS.includes(n), logic.AT_ONCE_NUMBERS.includes(n)], String(n));
});

test('a click shows before the server has it, and one task after another counts as a limit of 1', () => {
  const saved = { parallel: true, agents: 3, paused: false };
  const wishes = new Map([['set_agents', { target: '2' }], ['set_pause', { target: 'on' }]]);
  assert.deepEqual({ ...logic.withWishes(saved, wishes) }, { parallel: true, agents: 2, paused: true });
  assert.deepEqual([logic.isSaved(saved, 'set_agents', '3'), logic.isSaved(saved, 'set_pause', 'on')], [true, false]);
  assert.deepEqual([logic.agentLimit(saved), logic.agentLimit({ ...saved, parallel: false })], [3, 1]);
});

test('the header has the gear and the language only; the report is in the menu', () => {
  const icons = html.slice(html.indexOf('<span class="rowicons">'), html.indexOf('</header>'));
  const menu = icons.slice(icons.indexOf('id="gear-menu"'), icons.indexOf('id="langsw"'));
  assert.deepEqual([...icons.matchAll(/class="ibtn"/g)].length, 1);
  for (const id of ['set-parallel', 'set-pause', 'notify', 'sound', 'report-open']) assert.ok(menu.includes(`id="${id}"`), id);
  assert.match(html, /<\/div><div class="pausebar" id="pausebar" role="status" hidden>.*?<\/div><\/div><\/section>/, 'the pause is said in its own line under the health cells («Ready now» moved to the alert strip, TASK-665)');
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

test('the menu in a browser: saved by the server, the pause line, the keyboard, a small window, the report and the marks', { skip: SKIP, timeout: 120000 }, async (t) => {
  const checksWidths = process.platform === 'darwin'; // the fonts of macOS
  if (!checksWidths) t.diagnostic('text widths depend on macOS fonts');
  const { project, env, run, size, permission, key, load, eventually } = await openPage(t);
  const saved = () => readWorkSettings(project.root, env);
  await permission('denied');
  await load();
  assert.deepEqual(await run("[document.getElementById('gear-menu').hidden, document.getElementById('pausebar').hidden, document.getElementById('gear-mark').hidden, document.getElementById('gear').getAttribute('aria-label')]"), [true, true, true, 'Settings'], 'blocked but never wanted: no mark');

  // the keyboard: Enter opens, Tab goes to the first switch, Space changes it, Escape gives the focus back
  await run("document.getElementById('gear').focus()");
  await key('Enter', 13, { text: '\r' });
  assert.deepEqual(await run("[document.activeElement.id, document.getElementById('gear').getAttribute('aria-expanded')]"), ['gear-menu', 'true']);
  assert.deepEqual(await run(NUMBER), ['2', '--', true, TURN_ON], 'off by default: the number is there, faded, and cannot be changed');
  await run(click('set-agents-more')); await run("$('set-agents').focus()"); await key('ArrowUp', 38);
  assert.deepEqual([await run(NUMBER), saved().isSet], [['2', '--', true, TURN_ON], undefined]);
  await run("$('set-pause').focus()");
  await key('Tab', 9);
  assert.equal(await run('document.activeElement.id'), 'set-parallel');
  await key(' ', 32, { text: ' ' });
  await waitFor(() => saved().parallel === true, { what: 'the switch to be saved' });
  assert.equal(await run('document.activeElement.id'), 'set-parallel', 'a redraw keeps the focus');
  assert.deepEqual(await run(NUMBER), ['2', '-x', false, COUNTS], 'the end below');
  await key('Tab', 9);
  assert.equal(await run('document.activeElement.id'), 'set-agents', 'the number is one stop of the keyboard');
  for (let i = 0; i < 9; i++) await key('ArrowUp', 38); // one more than there are steps
  await waitFor(() => saved().agents === 10, { what: 'the newest of quick keys: the largest number' });
  assert.deepEqual(await run(NUMBER), ['10', 'x-', false, RAISED], 'a larger number: what it costs is said');
  assert.deepEqual(await run("['valuenow', 'valuemin', 'valuemax', 'disabled'].map((name) => $('set-agents').getAttribute(`aria-${name}`))"), ['10', '2', '10', 'false']);
  await run(click('set-agents-less'));
  await waitFor(() => saved().agents === 9, { what: 'one step down' });
  assert.deepEqual([await run(NUMBER), await run('document.activeElement.id')], [['9', 'xx', false, COUNTS], 'set-agents']);
  await run(CUT_OFF_CREDIT_READS);
  for (const [enabled, words] of [[true, 'Subscription agents only, beside credit tasks.'], [false, COUNTS]]) { await run(`credit = { ...credit, enabled: ${enabled}, isReady: ${enabled} }; renderCredit()`); assert.equal(await run(text('set-agents-sub')), words, 'the credit is named only while it is on'); if (checksWidths) assert.ok(await run("$('set-agents-sub').offsetHeight < 1.5 * parseFloat(getComputedStyle($('set-agents-sub')).lineHeight)"), 'one line'); }
  await key('ArrowDown', 40); await key('ArrowLeft', 37); await key('ArrowRight', 39);
  await waitFor(() => saved().agents === 8, { what: 'the arrows' });
  // what a row does is not on the screen, but in its tooltip and in the description of its control
  assert.deepEqual(await run("['set-pause', 'set-parallel', 'notify', 'sound'].map((id) => { const line = $(`${id}-sub`); return line.hidden && line.textContent.length > 10 && $(`${id}-row`).title === line.textContent && $(id).getAttribute('aria-describedby') === line.id; })"), [true, true, true, true]);
  assert.match(await run(text('set-parallel-sub')), /up to 8 agents/);
  await key('Escape', 27);
  assert.deepEqual(await run("[document.activeElement.id, document.getElementById('gear-menu').hidden]"), ['gear', true]);

  // the pause: amber line on the page, still healthy, Resume ends it
  await run(`${click('gear')}; ${click('set-pause')}`);
  await waitFor(() => saved().paused === true, { what: 'the pause' });
  assert.deepEqual(await run("[document.getElementById('pausebar').hidden, document.getElementById('pausebar').innerText.trim().split(/\\s*\\n\\s*/).join('|'), document.getElementById('as-top').textContent, document.getElementById('as-top').dataset.tip.replace(/\\d\\d:\\d\\d:\\d\\d$/, 'TIME'), document.getElementById('set-parallel-sub').textContent]"), [false, 'New tasks are paused|Resume', 'Healthy', 'Nothing needs attention · Last update from the monitor: TIME', 'Applies again when new tasks resume.']);
  assert.deepEqual(await run("[$('set-pause-sub').getClientRects().length > 0, $('set-pause-sub').textContent, $('set-pause-row').title]"), [true, 'Paused now. Agents only finish what they started.', ''], 'what the pause does is on the screen while it is on');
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
  assert.equal(await run("$('notify-sub').hidden"), false);
  await permission('granted');
  await eventually(`${checked('notify')} === 'true'`, 'the switch to follow the browser');
  assert.equal(await run("document.getElementById('gear-mark').dataset.mark"), 'muted');
});

test('a change that is not saved goes back, says so and can be tried again; "notifications": false hides the row', { skip: SKIP || (process.getuid?.() === 0 && 'root writes everywhere'), timeout: 120000 }, async (t) => {
  const { project, env, run, load, eventually } = await openPage(t, { notifications: false });
  await load();
  assert.equal(await run("document.getElementById('notify-row').hidden"), true);
  fs.mkdirSync(env.AGENTDESK_HOME, { recursive: true }); fs.chmodSync(env.AGENTDESK_HOME, 0o500);
  await run(`${click('gear')}; ${click('set-parallel')}; ${click('set-agents-more')}; ${click('set-pause')}`);
  await eventually("['fail-parallel', 'fail-agents', 'fail-pause'].every((id) => $(id).getClientRects().length > 0)", 'a line in each row');
  assert.deepEqual(await run(`[${checked('set-parallel')}, ${text('set-agents')}, document.querySelector('#fail-agents span').textContent, document.querySelector('#fail-parallel span').textContent, ${checked('set-pause')}, document.querySelector('#fail-pause span').textContent, document.getElementById('pausebar').hidden]`), ['false', '2', 'Not saved; still 2', 'Not saved; still off', 'false', 'Not saved; still off', true]);
  assert.match(await run(text('toast')), /cannot write/);
  fs.chmodSync(env.AGENTDESK_HOME, 0o700);
  await run("document.querySelector('#fail-agents button').click()");
  await waitFor(() => readWorkSettings(project.root, env).agents === 3, { what: 'the second try' });
  await run("document.querySelector('#fail-parallel button').click()");
  await waitFor(() => readWorkSettings(project.root, env).parallel, { what: 'the second try of the switch' });
  await eventually("$('fail-agents').hidden && $('fail-parallel').hidden", 'the lines to go');
  assert.equal(await run("document.getElementById('fail-pause').hidden"), false, 'the other one stays until it is tried again');
});

// decision-273: block, set with agentdesk push-guard in the owner's own terminal, is not lowered from the page.
test('the push guard on block: shown on, the switch disabled, a line with the command; a click from an older page is refused; warn and off as before', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { project, env, run, load, eventually } = await openPage(t);
  const saved = () => readWorkSettings(project.root, env).pushGuard;
  const row = `[${checked('set-push-guard')}, $('set-push-guard').disabled, $('set-push-guard-held').getClientRects().length > 0]`;
  await load();
  await run(click('gear'));
  assert.deepEqual(await run(row), ['true', false, false], 'warn: on, and the switch works');
  changeWorkSettings(project.root, { pushGuard: 'block' }, env); // what agentdesk push-guard block writes; the page still shows warn
  await run(click('set-push-guard'));
  await eventually("$('fail-push-guard').getClientRects().length > 0", 'the line under the row');
  assert.deepEqual(await run(`[${text('toast')}, document.querySelector('#fail-push-guard span').textContent]`), ['Not saved: The push guard is set to block, which the page cannot lower: run agentdesk push-guard warn (or off) in your own terminal', 'Not saved; still on']);
  await eventually("$('set-push-guard').disabled", 'the page to show block');
  assert.deepEqual(await run(row), ['true', true, true]);
  assert.deepEqual(await run("[$('set-push-guard-held').innerText.trim(), $('set-push-guard-sub').textContent, $('set-push-guard').getAttribute('aria-describedby')]"), ['Block cannot be lowered here, only in your own terminal: agentdesk push-guard warn (or off).','Refuses each push, merge or publish that Claude runs without your typed word in that same message.', 'set-push-guard-sub set-push-guard-held']);
  await run(click('set-push-guard'));
  await run("document.querySelector('label[for=\"set-push-guard\"]').click()");
  assert.equal(saved(), 'block', 'a disabled switch sends nothing');

  await run("document.querySelector('#langsw [data-lang=\"ar\"]').click()");
  await eventually("document.documentElement.lang === 'ar' && typeof lastState !== 'undefined' && !!lastState", 'the page in Arabic');
  if (await run("$('gear-menu').hidden")) await run(click('gear'));
  assert.equal(await run("$('set-push-guard-held').innerText.trim()"), 'وضع المنع لا يخفف من هنا، بل بأمر تكتبه في الطرفية (terminal) عندك: agentdesk push-guard warn (أو off).');
  await run("document.querySelector('#langsw [data-lang=\"en\"]').click()");
  await eventually("document.documentElement.lang === 'en' && typeof lastState !== 'undefined' && !!lastState", 'the page in English');

  changeWorkSettings(project.root, { pushGuard: 'warn' }, env, { byOwner: true }); // agentdesk push-guard warn
  await run("saveWork('set_parallel', 'on')"); // any saved click builds the state again
  await eventually("lastState.work.pushGuard === 'warn'", 'the page to see warn');
  if (await run("$('gear-menu').hidden")) await run(click('gear'));
  assert.deepEqual(await run(row), ['true', false, false]);
  await run(click('set-push-guard'));
  await waitFor(() => saved() === 'off', { what: 'warn -> off from the page' });
  await eventually(`${checked('set-push-guard')} === 'false'`, 'the switch off');
  await run(click('set-push-guard'));
  await waitFor(() => saved() === 'warn', { what: 'off -> warn from the page' });
});

test('the foot of the menu: the report, and the version that runs, hidden while there is none', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, load, eventually } = await openPage(t);
  await load();
  await run(click('gear'));
  await eventually("!$('gear-version').hidden", 'the version');
  const { version } = require('../plugin/.claude-plugin/plugin.json');
  assert.deepEqual(await run("[$('gear-main').lastElementChild.contains($('report-open')), $('gear-version').innerText.trim(), $('gear-version').lastElementChild.dir]"), [true, `Version ${version}`, 'ltr']);
  assert.deepEqual(await run("render({ ...rawState, about: {} }), [$('gear-version').hidden, $('gear-version').getClientRects().length]"), [true, 0]);
});

test('the two links at the foot of the menu keep their icons when the language changes', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, load, eventually } = await openPage(t);
  await load();
  const foot = "['report-open', 'help-open'].map((id) => { const icon = $(id).querySelector('svg').getBoundingClientRect(); return [$(id).textContent, icon.width, icon.height]; })";
  await run(click('gear'));
  assert.deepEqual(await run(foot), [['Report a problem', 13, 13], ['Help', 13, 13]]);
  await run("document.querySelector('#langsw [data-lang=\"ar\"]').click()");
  await eventually("document.documentElement.lang === 'ar' && typeof lastState !== 'undefined' && !!lastState", 'the page in Arabic');
  await run(click('gear'));
  assert.deepEqual(await run(foot), [['الإبلاغ عن مشكلة', 13, 13], ['شرح الصفحة', 13, 13]]);
});

for (const [language, words] of [['ar', 'شرح الصفحة'], ['en', 'Help']]) {
  test(`the help link at the foot of the menu (${language}): the foot fits, the menu closes, Escape and the X give the focus back to the gear`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const { run, size, key, load, eventually } = await openPage(t, { language });
    await load();
    const state = "[$('gear-menu').hidden, $('help').classList.contains('open'), document.activeElement.id]";
    for (const width of [390, 570]) {
      await size(width, 800);
      await run(click('gear'));
      await eventually("!$('gear-version').hidden", 'the version');
      // one line: the middles of the three are level; nothing sticks out of the menu
      assert.deepEqual(await run("(() => { const all = ['report-open', 'help-open', 'gear-version'].map((id) => $(id).getBoundingClientRect()), middle = (r) => (r.top + r.bottom) / 2; return [all.every((r) => Math.abs(middle(r) - middle(all[0])) < 3), $('gear-menu').scrollWidth <= $('gear-menu').clientWidth]; })()"), [true, true], `${width}`);
      await run(click('gear'));
    }
    await run(click('gear'));
    assert.deepEqual(await run("[$('help-open').textContent, getComputedStyle($('help-open')).color === getComputedStyle($('report-open')).color, getComputedStyle($('help-open')).fontSize === getComputedStyle($('report-open')).fontSize]"), [words, true, true]);
    await run(click('help-open'));
    assert.deepEqual(await run(state), [true, true, 'help-close']);
    await key('Escape', 27);
    assert.deepEqual(await run(state), [true, false, 'gear']);
    await run(`${click('gear')}; ${click('help-open')}; ${click('help-close')}`);
    assert.deepEqual(await run(state), [true, false, 'gear']);
  });
}

test('a wait that lets its check throw goes on to the next try, and the timeout tells what was thrown last', async () => {
  let tries = 0;
  const reloading = () => { if (++tries < 3) throw new TypeError('no document yet'); return tries; };
  assert.equal(await waitFor(reloading, { everyMs: 1, retryThrows: true }), 3);
  const broken = () => { throw new TypeError('no document'); };
  await assert.rejects(waitFor(broken, { everyMs: 1, timeoutMs: 20, what: 'the page', retryThrows: true }), { message: 'timed out waiting for the page: no document' });
  await assert.rejects(waitFor(broken), { message: 'no document' });
});
