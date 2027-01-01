// The one alert strip under the header (TASK-665, decision-371 «ابنِ (أ)»): the header's pill is gone, every alert of the page sits in one
// strip. Since TASK-714 (decision-499) it is one 36 px status bar: the coordinator's state, «Healthy» or the first critical alert with a
// «1 critical» pill only when there is one, and «Details n». Opened, one list: the critical rows first, then the info rows, with no level
// heads and no order line; closed on every page load. Since TASK-685 (decision-445) what asks the owner leaves the strip for the «Needs
// you» box at the top of the Work page; the rows that asked nothing are info.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const i18n = require('../plugin/monitor/i18n');
const { SKIP, TEST_MS, openPage } = require('./support/browser-page');

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const between = (begin, end) => { const from = html.indexOf(begin); const to = html.indexOf(end, from); assert.ok(from > 0 && to > from, `${begin} … ${end} is in the page`); return html.slice(from + begin.length, to); };
const plain = (value) => JSON.parse(JSON.stringify(value));

test('the header has no alert pill; the strip sits under the header, before every tab, and the health cells keep their place', () => {
  const header = html.slice(html.indexOf('<header class="topbar">'), html.indexOf('</header>'));
  assert.doesNotMatch(header, /id="verdict"|class="verdict/, 'the pill «N alerts» is gone');
  assert.match(header, /id="w-net"/, 'the network icon stays');
  const strip = html.indexOf('<section class="astrip" id="astrip"');
  assert.ok(strip > html.indexOf('</header>') && strip < html.indexOf('<div class="view" data-view="now">'), 'under the header, before the tabs');
  const markup = html.slice(strip, html.indexOf('</section>', strip));
  assert.doesNotMatch(markup, /id="alerts-warn"|data-level="warn"/, 'no «needs you» level');
  for (const gone of ['id="as-counts"', 'class="as-gh"', 'class="as-grp"', 'strip.note', 'as-note', 'id="nowline"', 'nl-go', 'nl-sum']) assert.equal(html.includes(gone), false, `${gone} is gone`);
  const order = ['id="as-coord"', 'id="as-crit"', 'id="as-top"', 'id="as-calm"', 'id="as-toggle"', 'id="alerts"', 'id="alerts-bad"', 'id="alerts-info"', 'id="roleline"', 'id="sched"', 'id="phase0line"'].map((part) => markup.indexOf(part));
  assert.ok(order.every((at, i) => at > 0 && (!i || at > order[i - 1])), `in this order: ${order}`);
  const health = html.slice(html.indexOf('<section class="panel ox health" id="health"'), html.indexOf('</section>', html.indexOf('id="health"')));
  assert.doesNotMatch(health, /id="hcells"/, 'the tiles left #health for #tiles (TASK-706)');
  assert.match(health, /id="creditbar"/);
  assert.match(health, /id="pausebar"/);
  assert.doesNotMatch(health, /id="alerts"|id="roleline"|id="phase0line"|id="sched"|id="coordline"/, 'the rows under the cells moved into the strip');
});

const pane = vm.runInNewContext(`${between('/* pane-logic:begin */', '/* pane-logic:end */')}; ({ stripCounts, stripTop, STRIP_LEVELS, splitNeeds, orderNeeds, shownNeeds, stripState, NEEDS_SHOWN })`);

test('the counts are the rows under each level, and the closed strip shows the first critical alert', () => {
  const rows = [{ level: 'bad', kind: 'lost' }, { level: 'bad', kind: 'stepFailed', id: 'TASK-1' }, { level: 'info', kind: 'late', id: 'TASK-2' }, { level: 'info', kind: 'guardOff', id: 'loadGuard' }];
  assert.deepEqual(plain(pane.STRIP_LEVELS), ['bad', 'info']);
  assert.deepEqual(plain(pane.stripCounts(rows, 3)), { bad: 2, info: 5, all: 7 }, 'the role, ready-now and last-gate rows are info');
  assert.deepEqual(plain(pane.stripCounts([], 0)), { bad: 0, info: 0, all: 0 });
  assert.equal(pane.stripTop(rows).kind, 'lost');
  assert.equal(pane.stripTop(rows.slice(2)), null, 'info alone is no top alert');
});

test('what asks the owner leaves the strip for the box, in its group; a row that asked nothing is info; a failed gate or build stays critical', () => {
  const rows = [
    { level: 'bad', kind: 'stepFailed', id: 'TASK-1' }, { level: 'bad', kind: 'gateFailed', id: 'MAIN' }, { level: 'bad', kind: 'sideFailed', id: 'a' }, { level: 'bad', kind: 'undelivered', id: 'TASK-3' },
    { level: 'bad', kind: 'watcher' }, { level: 'bad', kind: 'codeGone' }, { level: 'bad', kind: 'key', id: 'TASK-4' }, { level: 'bad', kind: 'stateFile', id: 'x', from: 'none' },
    { level: 'warn', kind: 'permission', id: 'w1' }, { level: 'warn', kind: 'net', id: 'down', down: true }, { level: 'warn', kind: 'net', id: 'slow' },
    { level: 'warn', kind: 'creditStopped' }, { level: 'warn', kind: 'creditLost' }, { level: 'warn', kind: 'problem', id: 'p' }, { level: 'warn', kind: 'guardStale' },
    { level: 'warn', kind: 'sandbox' }, { level: 'warn', kind: 'janitorLate' }, { level: 'warn', kind: 'git', id: 'git:failed' }, { level: 'warn', kind: 'stateFile', id: 'y', from: 'last' },
    { level: 'warn', kind: 'late', id: 'TASK-5' }, { level: 'warn', kind: 'lateSum' }, { level: 'warn', kind: 'ready', id: 'TASK-6' }, { level: 'warn', kind: 'load' }, { level: 'warn', kind: 'run', id: 'TASK-7' },
    { level: 'bad', kind: 'load' }, { level: 'info', kind: 'guardOff' },
  ];
  const { needs, strip } = plain(pane.splitNeeds(rows));
  assert.deepEqual(needs.map((row) => `${row.group}:${row.kind}:${row.id || ''}`), ['stop:watcher:', 'stop:codeGone:', 'stop:key:TASK-4', 'stop:permission:w1', 'stop:net:down', 'free:net:slow', 'stop:creditStopped:', 'stop:creditLost:',
    'free:problem:p', 'free:guardStale:', 'free:sandbox:', 'free:janitorLate:', 'free:git:git:failed', 'free:stateFile:y']);
  assert.deepEqual(strip.map((row) => `${row.level}:${row.kind}`), ['bad:stepFailed', 'bad:gateFailed', 'bad:sideFailed', 'bad:undelivered', 'bad:stateFile', 'info:late', 'info:lateSum', 'info:ready', 'info:load', 'info:run', 'bad:load', 'info:guardOff']);
});

test('the box: the groups in order, the oldest first in each, an item with no time last in its group; the first 5 then «All»', () => {
  const item = (key, group, at) => ({ key, group, at });
  const items = [item('a', 'free', '2026-12-30T08:00:00Z'), item('b', 'reply', '2026-12-30T09:00:00Z'), item('c', 'stop', ''), item('d', 'reply', '2026-12-30T07:00:00Z'), item('e', 'stop', '2026-12-30T09:30:00Z'), item('f', 'reply', 'not a time')];
  assert.deepEqual(plain(pane.orderNeeds(items).map((x) => x.key)), ['e', 'c', 'd', 'b', 'f', 'a']);
  assert.deepEqual(plain(pane.orderNeeds([item('card', 'reply', '2026-12-30 20:13'), item('run', 'reply', '2026-12-30T20:10:00Z')]).map((x) => x.key)), ['run', 'card'], 'a card\'s bare date is UTC');
  assert.equal(pane.NEEDS_SHOWN, 5);
  // a card with an answer not read yet: first in its group, and never behind «All»
  const many = [...Array.from({ length: 6 }, (_, i) => item(`s${i}`, 'stop', `2026-12-30T0${i}:00:00Z`)), item('d1', 'reply', '2026-12-30T01:00:00Z'), { ...item('d2', 'reply', '2026-12-30T09:00:00Z'), unread: true }];
  const ordered = pane.orderNeeds(many);
  assert.deepEqual(plain(ordered.slice(6).map((x) => x.key)), ['d2', 'd1'], 'the unread answer first in its group');
  assert.deepEqual(plain(pane.shownNeeds(ordered, false).map((x) => x.key)), ['s0', 's1', 's2', 's3', 's4', 'd2'], 'the first 5, and the unread answer as well');
  assert.equal(pane.shownNeeds(ordered, true).length, 8);
  assert.deepEqual(plain(pane.orderNeeds([])), []);
  // decision-494: a decision whose note the coordinator holds keeps its place but takes no room in the cap of 5
  const withHeld = pane.orderNeeds([...Array.from({ length: 6 }, (_, i) => item(`r${i}`, 'reply', `2026-12-30T0${i + 1}:00:00Z`)), { ...item('held', 'reply', '2026-12-30T02:30:00Z'), coord: true }]);
  assert.deepEqual(plain(withHeld.map((x) => x.key)), ['r0', 'r1', 'held', 'r2', 'r3', 'r4', 'r5'], 'in its usual order');
  assert.deepEqual(plain(pane.shownNeeds(withHeld, false).map((x) => x.key)), ['r0', 'r1', 'held', 'r2', 'r3', 'r4'], 'five counted lines, and the held one in its place');
});

const net = vm.runInNewContext(`${between('/* net:begin */', '/* net:end */')}; ({ netAlertOf })`, { tx: (key) => key, txn: (key) => key });

test('off the Work page the strip\'s top line is never «Healthy» while the box has lines that stop the work; on it the box right under the bar says so', () => {
  assert.equal(pane.stripState(null, false, 0), 'ok');
  assert.equal(pane.stripState(null, false, 2), 'needs', 'watcher down, internet down or a permission wait: amber «Needs you»');
  assert.equal(pane.stripState({ level: 'bad' }, false, 2), 'bad', 'a critical alert still comes first');
  assert.equal(pane.stripState(null, true, 2), 'lost');
  assert.match(html, /\.as-top\.needs \{ color: var\(--amber\); \}/);
  assert.match(html, /const state = stripState\(top, lost, onWork && !boxShut\(\) \? 0 : needStopN\);/, 'on the Work page the bar does not say «Needs you: the work stops…» (TASK-714), except while the «Needs you» box is folded');
  assert.equal(i18n.plural('ar', 'strip.needsStop', 2), 'يحتاجك: العمل متوقف على أمرين');
  assert.equal(i18n.plural('en', 'strip.needsStop', 3), 'Needs you: the work stops on 3 things');
});

test('a slow or lost internet connection is an alert row; since TASK-706 only the lost one reaches the «Needs you» box, the slow one is only the amber icon', () => {
  const NOW = Date.parse('2026-12-30T10:00:00Z');
  assert.equal(net.netAlertOf(null, NOW), null, 'no check: no row');
  assert.equal(net.netAlertOf({ ms: 40, lossPct: 0 }, NOW), null, 'fine: no row');
  assert.deepEqual(plain(net.netAlertOf({ ms: 204, lossPct: 10 }, NOW)), { level: 'warn', kind: 'net', id: 'slow', ms: 204, loss: 10 });
  assert.deepEqual(plain(net.netAlertOf({ ms: 160, lossPct: 0 }, NOW)), { level: 'warn', kind: 'net', id: 'slow', ms: 160, loss: 0 });
  assert.deepEqual(plain(net.netAlertOf({ downSince: '2026-12-30T09:35:00Z' }, NOW)), { level: 'warn', kind: 'net', id: 'down', down: true, minutes: 25, since: '2026-12-30T09:35:00Z' });
});

test('the coordinator role row is grey info, never red, and its button says «Show files»', () => {
  const code = between('let roleOpen = false;', 'const renderRoleLine = ');
  for (const language of ['ar', 'en']) {
    const draw = vm.runInNewContext(`let roleOpen = false;${code}; roleLineHtml`, { tx: (key, vars) => i18n.translate(language, key, vars), esc: String, num: String, ico: () => '', schedClock: () => '10:00' });
    const line = draw({ handed: 57, own: 1, list: [{ at: '2026-12-30T10:00:00Z', tool: 'Bash', file: 'backlog/docs/mockups/a.png' }] });
    assert.doesNotMatch(line, /class="rl bad"|rl bad/, language);
    assert.match(line, new RegExp(`id="rl-show"[^>]*>${i18n.translate(language, 'role.show')}`), language);
  }
  assert.equal(i18n.translate('ar', 'role.show'), 'عرض الملفات');
  assert.equal(i18n.translate('en', 'role.show'), 'Show files');
  assert.doesNotMatch(html, /\.rl\.bad \{/, 'no red style is left for it');
});

test('the words of the strip, in Arabic and in English', () => {
  assert.equal(i18n.translate('ar', 'strip.details'), 'التفاصيل');
  assert.equal(i18n.translate('en', 'strip.details'), 'Details');
  assert.equal(i18n.translate('ar', 'strip.crit', { n: 1 }), '1 حرج');
  assert.equal(i18n.translate('en', 'strip.crit', { n: 2 }), '2 critical');
  assert.equal(i18n.translate('ar', 'strip.hide'), 'إخفاء');
  for (const language of ['ar', 'en']) {
    for (const key of ['strip.note', 'strip.all', 'strip.level', 'todo.fold']) assert.equal(key in i18n.strings[language], false, `${language}: ${key} is gone`);
  }
  assert.equal(i18n.translate('ar', 'alert.net.slow', { ms: 204, loss: 10 }), 'الاتصال بالإنترنت بطيء: 204ms، والحزم المفقودة 10%');
  assert.equal(i18n.translate('ar', 'sched.ui.go'), 'فتح');
});

test('the strip and the folds of «Needs you» are closed on every load: nothing of them is kept in localStorage (TASK-714)', () => {
  assert.match(html, /let stripOpen = false;/);
  assert.match(html, /const needFoldOpen = \{ working: false, later: false, todo: false \};/);
  for (const key of ['monitor-strip', 'monitor-wait-later', 'monitor-wait-working', 'STRIP_OPEN_KEY', 'WAIT_LATER_KEY']) assert.equal(html.includes(key), false, `${key} is not read or written`);
});

// TASK-706 (decision-492): the «Needs you» box in the page's own style. The order line and the bottom hint are removed, not hidden; a slow
// connection is only the header icon, never a line in the box; the tiles row sits first in <main>, before the alert strip.
test('the box has no order line and no hint, a slow reading stays out of the box, and the tiles come before the strip', () => {
  for (const gone of ['ny-order', 'ny-hint', 'needs.order', 'needs.hint']) assert.equal(html.includes(gone), false, `${gone} is gone from the page`);
  for (const language of ['ar', 'en']) {
    for (const key of ['needs.order', 'needs.hint']) assert.equal(key in i18n.strings[language], false, `${language}: ${key} is gone`);
  }
  assert.match(html, /\.\.\.\[netAlertOf\(s\.net, now\)\]\.filter\(\(alert\) => alert && alert\.down\)\]\);/, 'only the lost connection reaches splitNeeds');
  const main = html.slice(html.indexOf('<main class="page">'), html.indexOf('</main>'));
  const tiles = main.indexOf('<section class="panel ox health tiles" id="tiles"');
  assert.ok(tiles > 0 && tiles < main.indexOf('id="astrip"'), 'the tiles before #astrip');
  assert.equal(main.slice(0, tiles).includes('<section'), false, 'the tiles are the first section in <main>');
  assert.equal((html.match(/id="hcells"/g) || []).length, 1);
  assert.ok(main.indexOf('id="hcells"') > tiles && main.indexOf('id="hcells"') < main.indexOf('</section>', tiles), 'the cells live in #tiles');
  assert.match(html, /body:not\(\[data-tab="now"\]\) #tiles \{ display: none; \}/, 'the tiles only on the Work tab');
  assert.doesNotMatch(html, /\.needs \{[^}]*amber-bg/, 'no amber tint behind the box');
  assert.match(html, /<section class="panel ox health tiles" id="tiles" tabindex="-1" data-i18n-aria-label="tiles\.aria">/, 'the tiles can take the focus of a jump');
  assert.match(html, /id="health" tabindex="-1" data-i18n-aria-label="health\.aria"/, '#tiles and #health are named apart');
  assert.match(html, /cell\('tiles', 'cpu', OPS\.load/, 'the Load tile jumps to the tiles, not to the empty #health');
  assert.doesNotMatch(html, /data-jump="health"|cell\('health'/);
  for (const language of ['ar', 'en']) assert.notEqual(i18n.translate(language, 'tiles.aria'), i18n.translate(language, 'health.aria'));
});

// ---- In a real browser ----
const AT = new Date(Date.now() - 6 * 60000).toISOString();
const STATE = {
  pipeline: { rows: [{ id: 'TASK-7', title: 'a task', step: 0, state: 'fail', since: AT }], loose: [] },
  stateWarnings: [{ kind: 'git', name: 'missing' }],
  health: { items: [{ kind: 'guardOff', level: 'info', name: 'loadGuard', since: AT }] },
  roleLine: { handed: 57, own: 1, list: [{ at: AT, tool: 'Bash', file: 'backlog/docs/mockups/a.png' }] },
  phase0: { gate: { commit: 'a'.repeat(40), at: AT }, open: 8, cap: null },
  net: { ms: 204, lossPct: 10 },
  machine: { one: 1.5, five: 1, fifteen: 1, cores: 10, level: 'safe', limits: { high: 10, danger: 30 } },
};
const SCHEDULE = { ready: [{ item: 'MAIN', action: 'start-build', readyAt: AT, priority: 'high' }], idle: [], waiting: [], room: null };
const open = async (t, language) => {
  const page = await openPage(t, { language, net: false });
  // The page's own schedule reads never answer, from before its first script: one still on its way when the test puts its schedule in would
  // put the server's empty one back over it, and «Ready now» would be gone (seen once in a run of many files).
  await page.session.send('Page.enable');
  await page.session.send('Page.addScriptToEvaluateOnNewDocument', { source: "{ const real = window.fetch; window.fetch = (url, options) => (/api\\/schedule/.test(String(url)) && options?.method !== 'POST' ? new Promise(() => {}) : real(url, options)); }" });
  await page.load();
  await page.size(1440, 900);
  await page.run(`(() => {
    window.errors = []; addEventListener('error', (e) => window.errors.push(e.message));
    const real = window.fetch;
    window.fetch = (url, options) => (/api\\/(state|gates|credit|schedule)/.test(url) && options?.method !== 'POST' ? new Promise(() => {}) : real(url, options));
    clearTimeout(pollTimer); clearTimeout(gatesTimer); clearTimeout(creditTimer); creditTurn += 1;
    window.base = { ...rawState, ...${JSON.stringify(STATE)} };
    render(window.base);
    schedData = ${JSON.stringify(SCHEDULE)}; renderSchedRow();
  })()`);
  return page;
};
const READ = `(() => {
  const shown = (el) => !!el && el.getClientRects().length > 0;
  const rows = (sel) => [...document.querySelectorAll(sel)].filter(shown);
  return {
    pills: rows('#astrip .as-n, #astrip #as-counts').length,
    crit: shown(document.getElementById('as-crit')) ? document.getElementById('as-crit').innerText.trim() : '',
    top: document.getElementById('as-top').innerText.trim(),
    toggle: document.getElementById('as-toggle').innerText.replace(/\\s+/g, ' ').trim(),
    expanded: document.getElementById('as-toggle').getAttribute('aria-expanded'),
    body: shown(document.getElementById('alerts')),
    heads: rows('#alerts .as-gh, #alerts .as-note').length,
    bad: rows('#alerts-bad .al').map((row) => row.className.split(' ')[0]),
    info: rows('#alerts-info .al, #roleline .rl, #sched .sg, #phase0line .rl').map((row) => row.className.split(' ')[0]),
    order: rows('#alerts .al, #alerts .rl, #alerts .sg').map((row) => (row.closest('#alerts-bad') ? 'bad' : 'info')),
    heights: rows('#alerts .al, #alerts .rl, #alerts .sg').map((row) => Math.round(row.getBoundingClientRect().height)),
    buttons: rows('#alerts .al .go, #alerts .rl-show, #alerts .sg-go').map((b) => Math.round(b.getBoundingClientRect().height)),
    bar: Math.round(document.querySelector('#astrip .as-bar').getBoundingClientRect().height),
    needs: shown(document.getElementById('waitbox')) ? [...document.querySelectorAll('#decisions .ny-gh, #decisions .ny-it')].map((el) => (el.matches('.ny-gh') ? el.dataset.group : el.dataset.ny)) : [],
    infoText: rows('#alerts-info .al, #roleline .rl, #sched .sg, #phase0line .rl').map((row) => row.innerText.replace(/\\s+/g, ' ').trim()),
    pill: !!document.getElementById('verdict'),
    errors: window.errors,
  };
})()`;

for (const language of ['en', 'ar']) {
  test(`the strip, closed and open, one list and the × (${language})`, { skip: SKIP, timeout: TEST_MS }, async (t) => {
    const { run, eventually, load } = await open(t, language);
    const tr = (key, vars) => i18n.translate(language, key, vars);
    const closed = await run(READ);
    assert.equal(closed.pill, false);
    assert.equal(closed.pills, 0, 'no «0 critical» / «n info» pills (TASK-714)');
    assert.equal(closed.crit, tr('strip.crit', { n: 1 }), 'one critical alert: its count before it');
    assert.match(closed.top, /TASK-7/, 'the critical alert');
    assert.equal(closed.toggle, `${tr('strip.details')} 5`);
    assert.deepEqual([closed.expanded, closed.body], ['false', false], 'closed on load');
    assert.equal(closed.bar, 36, 'one 36 px bar');
    assert.deepEqual(closed.needs, ['free', 'alert:git:git:missing'], 'git asks the owner: the box has it; the slow internet is only the header icon (TASK-706)');
    await run("render({ ...window.base, net: { downSince: new Date(Date.now() - 25 * 60000).toISOString() } })");
    assert.ok((await run(READ)).needs.includes('alert:net:down'), 'a lost connection still asks the owner');
    await run('render(window.base)');
    // one gap between the box and the columns, whatever #health shows (TASK-706)
    const gaps = () => run(`(() => { const view = document.querySelector('.view[data-view="now"]'), box = document.getElementById('waitbox'), health = document.getElementById('health');
      const above = box.hidden ? view.getBoundingClientRect().top : box.getBoundingClientRect().bottom, dc1 = document.getElementById('dc1'), cols = dc1.getBoundingClientRect().top - parseFloat(getComputedStyle(dc1).marginTop); // the edge of its grid area (#dc1 has margin -1px)
      const hb = health.getBoundingClientRect();
      return { gap: parseFloat(getComputedStyle(view).rowGap), between: cols - above, unfilled: Math.round(view.getBoundingClientRect().bottom - dc1.getBoundingClientRect().bottom - parseFloat(getComputedStyle(dc1).marginBottom)), health: hb.height ? [hb.top - above, cols - hb.bottom] : null }; })()`);
    const plainGap = await gaps();
    assert.equal(plainGap.health, null, 'no bar: #health takes no room');
    assert.equal(plainGap.between, plainGap.gap, 'no bar: one gap');
    assert.equal(plainGap.unfilled, 0, 'no bar: the columns still fill the window (no empty grid row left for #health)');
    await run("document.getElementById('pausebar').hidden = false");
    const paused = await gaps();
    assert.deepEqual(paused.health, [paused.gap, paused.gap], 'with the pause bar: one gap above it and one below');
    await run("document.getElementById('pausebar').hidden = true; document.getElementById('waitbox').hidden = true");
    const alone = await gaps();
    assert.deepEqual([alone.between, alone.unfilled], [0, 0], 'no box and no bar: the columns start at the top of the view and fill it');
    await run('render(window.base)');

    await run("document.getElementById('as-toggle').click()");
    const opened = await run(READ);
    assert.deepEqual([opened.expanded, opened.body, opened.toggle], ['true', true, tr('strip.hide')]);
    assert.equal(opened.heads, 0, 'no level heads and no order line');
    assert.deepEqual(opened.bad, ['al']);
    assert.deepEqual(opened.info, ['al', 'rl', 'sg', 'rl'], 'the guard, the coordinator role, ready now, the last full gate');
    assert.deepEqual(opened.order, ['bad', 'info', 'info', 'info', 'info'], 'one list: the critical rows first');
    assert.ok(opened.heights.every((height) => height === 30), `every row 30 px: ${opened.heights}`);
    assert.ok(opened.buttons.length >= 3 && opened.buttons.every((height) => height === 22), `every button the box's 22 px button: ${opened.buttons}`);
    assert.match(opened.infoText[1], new RegExp(tr('role.show')));
    assert.match(opened.infoText[2], new RegExp(`${tr('sched.ui.title')}.*MAIN.*${tr('sched.ui.go')}`));
    assert.equal(await run("localStorage.getItem('monitor-strip')"), null, 'nothing kept in this browser');
    // it stays open across the redraws of the visit
    await run('render(window.base)');
    assert.equal((await run(READ)).expanded, 'true', 'open across a redraw');

    // the × hides the failure as before: nothing critical is left, so the pill goes and the top line says healthy
    await run("document.querySelector('#alerts-bad .al-x').click()");
    const hidden = await run(READ);
    assert.equal(hidden.crit, '', 'no critical: no pill');
    assert.equal(hidden.top, tr('verdict.ok'));

    // high load alone is info (its cell turns amber); in danger it is critical
    const loadOnly = (level, one) => `(() => { window.base = { ...window.base, pipeline: { rows: [], loose: [] }, stateWarnings: [], health: { items: [] }, net: null, machine: { ...window.base.machine, one: ${one}, level: '${level}' } }; render(window.base); const crit = document.getElementById('as-crit'); return [crit.hidden ? '' : crit.textContent, document.getElementById('as-top').className, document.getElementById('waitbox').hidden]; })()`;
    assert.deepEqual(await run(loadOnly('high', 12.5)), ['', 'as-top ok', true]);
    assert.deepEqual((await run(loadOnly('danger', 41.2))).slice(0, 2), [tr('strip.crit', { n: 1 }), 'as-top bad']);
    // above the danger line and not yet long enough for the guard: critical at once, and the words say what happens next (TASK-697)
    const limits = await run('window.base.machine.limits');
    const over = limits.danger + 1.1;
    assert.deepEqual((await run(loadOnly('high', over))).slice(0, 2), [tr('strip.crit', { n: 1 }), 'as-top bad']);
    const strip = () => run("document.getElementById('as-top').textContent + document.getElementById('alerts-bad').textContent");
    const tile = () => run("document.getElementById('hcells').innerHTML");
    const says = async (key, load) => assert.ok((await strip()).includes(tr(key, { load, danger: limits.danger })), `${key}: ${await strip()}`);
    await says('alert.loadOverGuard', over);
    assert.ok((await tile()).includes(tr('load.overGuard', { danger: limits.danger })));
    // the guard entered the danger: the line says that it acts now
    const withGuard = (isActive, items) => run(`window.base = { ...window.base, health: { items: ${JSON.stringify(items)} }, machine: { ...window.base.machine, one: ${over}, level: 'danger', guard: { active: ${isActive}, step: ${isActive ? 1 : 0}, since: ${isActive ? `'${AT}'` : "''"} } } }; render(window.base)`);
    await withGuard(true, []);
    await says('alert.loadDanger', over);
    assert.ok((await tile()).includes(tr('load.danger', { danger: limits.danger })));
    // the load has fallen and the guard waits out its hold: nothing critical, and the time starting opens is said
    const opens = new Date(2027, 0, 1, 14, 5);
    await run(`window.base = { ...window.base, machine: { ...window.base.machine, one: 8.5, guard: { ...window.base.machine.guard, releasesAt: '${opens.toISOString()}' } } }; render(window.base)`);
    const time = '\u2068' + '14:05' + '\u2069';
    const info = await run("document.getElementById('alerts-info').textContent");
    assert.ok(info.includes(tr('alert.loadFallen', { load: 8.5, time })), info);
    assert.deepEqual(await run("[document.getElementById('as-crit').hidden, document.getElementById('alerts-bad').textContent.trim(), document.getElementById('as-top').className, document.querySelectorAll('#hcells .bad').length]"), [true, '', 'as-top ok', 0], 'no count, no red row, no red tile');
    assert.ok((await tile()).includes(tr('load.releases', { time })));
    // with the guard turned off the server says danger from one reading: no 20 s and no action is promised
    await withGuard(false, [{ key: 'guard:loadGuard', kind: 'guardOff', level: 'info', name: 'loadGuard', since: '' }]);
    await says('alert.loadOver', over);
    assert.ok((await tile()).includes(tr('load.over', { danger: limits.danger })));
    assert.ok(!(await tile()).includes(tr('load.danger', { danger: limits.danger })));
    // the one over-time line is an info row, grey like the others
    assert.equal(await run(`(() => { const row = document.createElement('div'); row.innerHTML = alertLineHtml({ level: 'info', kind: 'lateSum', items: [{ id: 'TASK-1', name: 'TASK-1', ratio: 2.4 }, { id: 'TASK-2', name: 'TASK-2', ratio: 3 }], go: 'now-sec' }); document.getElementById('alerts-info').append(row); const line = row.firstElementChild; const same = line.classList.contains('info') && getComputedStyle(line).borderInlineStartColor !== getComputedStyle(document.documentElement).getPropertyValue('--amber').trim(); row.remove(); return same; })()`), true);

    // a reload: closed again, whatever an older page kept in this browser
    await run("localStorage.setItem('monitor-strip', 'open')");
    await load();
    await eventually("!!document.getElementById('as-toggle')", 'the page again');
    assert.equal(await run("document.getElementById('as-toggle').getAttribute('aria-expanded')"), 'false', 'closed after a reload');
    assert.equal(await run("document.getElementById('alerts').hidden"), true);
    assert.deepEqual(closed.errors, []);
  });
}

test('healthy: one bar with the coordinator\'s state, «Healthy» and no pill; nothing needs the owner, so no box and «Nothing needs you» in the bar', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  for (const language of ['ar', 'en']) {
    const { run } = await open(t, language);
    const tr = (key, vars) => i18n.translate(language, key, vars);
    const at = new Date(Date.now() - 29000).toISOString();
    const seen = await run(`(() => { schedData = null; renderSchedRow();
      render({ ...window.base, pipeline: { rows: [], loose: [] }, stateWarnings: [], health: { items: [] }, net: null, coordNow: { at: '${at}', turn: { open: false, since: '${at}' }, waits: [], trail: [] } });
      const shown = (el) => !!el && el.getClientRects().length > 0, box = (id) => document.getElementById(id).getBoundingClientRect();
      return { bars: [...document.querySelectorAll('main > section')].filter((el) => shown(el) && el.id !== 'tiles').map((el) => el.id), coord: document.getElementById('as-coord').innerText.replace(/\\s+/g, ' ').trim(),
        crit: shown(document.getElementById('as-crit')), pills: document.querySelectorAll('#astrip .as-n').length, top: document.getElementById('as-top').innerText.trim(), calm: shown(document.getElementById('as-calm')) ? document.getElementById('as-calm').textContent : '',
        box: document.getElementById('waitbox').hidden, bar: Math.round(box('astrip').height), coordFirst: ${language === 'ar' ? "box('as-coord').right > box('as-top').right && box('as-top').right > box('as-toggle').right" : "box('as-coord').left < box('as-top').left && box('as-top').left < box('as-toggle').left"} }; })()`);
    assert.deepEqual(seen.bars, ['astrip'], `${language}: one bar under the tiles, no «Now» panel`);
    assert.ok(seen.coord.startsWith(tr('now.label')) && seen.coord.includes(tr('now.ownerFor', { d: '' }).trim()), `the «Now» words at the start of the bar: ${seen.coord}`);
    assert.deepEqual([seen.crit, seen.pills, seen.top, seen.calm, seen.box, seen.bar], [false, 0, tr('verdict.ok'), `· ${tr('needs.empty')}`, true, 36], language);
    assert.equal(seen.coordFirst, true, `${language}: the coordinator first, then the health, the toggle at the end`);
  }
});

// The coordinator's step at the start of the bar: the free room is its own, and what does not fit is cut at a word.
test('the coordinator\'s step takes the bar\'s free room, keeps the thing waited for and its time, and is cut at a word', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  for (const language of ['en', 'ar']) {
    const { run, size, load } = await openPage(t, { language, net: false });
    await load();
    const draw = (extra = '') => run(`(() => {
      const realFetch = window.realFetch || (window.realFetch = window.fetch);
      window.fetch = (url, options) => (/api\\/(state|gates|credit|schedule)/.test(url) ? new Promise(() => {}) : realFetch(url, options));
      clearTimeout(pollTimer);
      const ago = (s) => new Date(Date.now() - s * 1000).toISOString();
      render({ ...rawState, tasks: [], decisions: [], userActions: [], requests: [], health: { items: [] }, stateWarnings: [], pipeline: { rows: [], loose: [] }, net: null, ${extra}
        coordNow: { at: ago(1), turn: { open: true, since: ago(600) }, call: null, waits: [{ kind: 'checks', args: { pr: '42' }, at: ago(48) }],
          trail: [{ kind: 'prCreate', args: {} }, { kind: 'push', args: { branch: 'release-2.0.0-with-a-long-branch-name' } }, { kind: 'prMerge', args: { pr: '41' } }] } });
    })()`);
    const read = () => run(`(() => { const line = document.getElementById('as-coord'); return { bar: Math.round(line.parentElement.getBoundingClientRect().height), shown: line.innerText.replace(/\\s+/g, ' ').trim(),
      over: line.scrollWidth - line.clientWidth, dur: line.querySelector('.nl-dur').getClientRects().length, title: line.title,
      full: document.getElementById('coordfull').hidden ? '' : document.getElementById('coordfull').textContent,
      alertCut: (() => { const words = document.querySelector('#as-top span'); return words.scrollWidth > words.clientWidth; })() }; })()`);
    const waited = /PR 42/;
    await size(708, 866); await draw();
    let got = await read();
    assert.equal(got.bar, 36, `${language}: one line`);
    assert.ok(got.over <= 0, `${language}: nothing clipped: ${JSON.stringify(got)}`);
    assert.match(got.shown, waited, `${language}: the thing waited for`);
    assert.ok(got.dur >= 1, `${language}: and its time`);
    assert.match(got.full, /release-2\.0\.0-with-a-long-branch-name.*41/, `${language}: the words in full are the first line of Details`);
    assert.ok(got.title.startsWith(got.full), `${language}: and the tooltip`);
    await run("document.getElementById('as-toggle').click()");
    assert.equal(await run("document.querySelector('#alerts .as-rows').firstElementChild.getClientRects().length && document.querySelector('#alerts .as-rows').firstElementChild.id"), 'coordfull');
    await run("document.getElementById('as-toggle').click()");
    // a little wider: the steps before are cut at a word, with «…»
    await size(880, 866); await draw();
    await run('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
    got = await read();
    assert.match(got.shown, /…$/, `${language}: ${got.shown}`);
    const whole = got.full.split(/\s+/);
    for (const word of got.shown.replace(/…$/, '').split(/\s+/)) assert.ok(whole.includes(word), `${language}: a whole word: ${word}`);
    // wide: all of it, and no extra line
    await size(1440, 866); await draw();
    await run('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
    got = await read();
    assert.deepEqual([got.full, /…/.test(got.shown), got.over <= 0], ['', false, true], `${language}: ${got.shown}`);
    // a critical alert keeps its room
    await size(708, 866); await draw("stateWarnings: [{ file: 'agents.json', from: 'none' }],");
    await run('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
    got = await read();
    assert.equal(got.bar, 36);
    const alert = await run("Math.round(document.getElementById('as-top').getBoundingClientRect().width)");
    assert.ok(alert >= 180, `${language}: the alert can be read: ${alert} px`);
    assert.ok(got.dur >= 1, `${language}: the time stays`);
  }
});

// The words in full tick with the line, «Details» keeps the keyboard through a refit, and one long name is cut inside it.
test('the cut step\'s tooltip and full line show the line\'s time, «Details» keeps the keyboard, and a long name is cut inside', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const { run, size, load, eventually } = await openPage(t, { language: 'en', net: false });
  await load();
  await size(708, 866);
  const name = 'mcp__plugin_agentdesk_monitor__monitor_decision_create';
  await run(`(() => {
    const realFetch = window.fetch;
    window.fetch = (url, options) => (/api\\/(state|gates|credit|schedule)/.test(url) ? new Promise(() => {}) : realFetch(url, options));
    clearTimeout(pollTimer);
    const ago = (s) => new Date(Date.now() - s * 1000).toISOString();
    window.draw = (step) => render({ ...rawState, tasks: [], decisions: [], userActions: [], requests: [], health: { items: [] }, stateWarnings: [{ file: 'agents.json', from: 'none' }], pipeline: { rows: [], loose: [] }, net: null,
      coordNow: { at: ago(1), turn: { open: true, since: ago(600) }, waits: [], trail: [{ kind: 'prMerge', args: { pr: '41' } }], ...step } });
    window.draw({ call: { kind: 'other', args: { tool: '${name}' }, at: ago(12) } });
  })()`);
  const read = () => run(`(() => { const line = document.getElementById('as-coord'), dur = line.querySelector('.nl-dur'), box = line.getBoundingClientRect(), at = dur.getBoundingClientRect();
    return { shown: line.innerText.replace(/\\s+/g, ' '), dur: dur.textContent, inside: at.left >= box.left - 0.5 && at.right <= box.right + 0.5, over: line.scrollWidth - line.clientWidth,
      title: line.title, full: document.getElementById('coordfull').textContent }; })()`);
  await eventually("document.getElementById('as-coord').dataset.cut === '1'", 'the cut line');
  const first = await read();
  assert.ok(first.inside && first.over <= 0, `the time stays: ${JSON.stringify(first)}`);
  assert.match(first.shown, /mcp__[a-z_]*…/, first.shown);
  assert.ok(first.full.includes(name) && first.title.startsWith(first.full), first.full);
  // the clock moves, the same length: the tooltip and the full line say the same time as the line
  await eventually(`document.querySelector('#as-coord .nl-dur').textContent !== '${first.dur}' && document.getElementById('coordfull').textContent.includes(document.querySelector('#as-coord .nl-dur').textContent) && document.getElementById('as-coord').title.includes(document.querySelector('#as-coord .nl-dur').textContent)`, 'the full words tick');
  // «Details» is there for the words alone (no alert): a refit keeps the keyboard on it
  await run("window.blurs = 0; document.getElementById('as-toggle').addEventListener('blur', () => { window.blurs += 1; })");
  await run("stripRows = []; stripAll = 0; for (const id of STRIP_INFO_ROWS) $(id).hidden = true; $('as-toggle').focus(); nowFitted = ''; fitNowLine()");
  assert.deepEqual(await run("[document.activeElement.id, window.blurs, document.getElementById('as-toggle').hidden]"), ['as-toggle', 0, false]);
});
