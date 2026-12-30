// The one alert strip under the header (TASK-665, decision-371 «ابنِ (أ)»): the header's pill is gone, every alert of the page sits in one
// strip with three counts (critical red, needs you amber, info grey), the one most important alert and an «All (N)» toggle. Opened, each row
// sits under its level and each level folds on its own. The health cells stay where they are.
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
  const order = ['id="as-counts"', 'id="as-top"', 'id="as-toggle"', 'id="alerts"', 'id="alerts-bad"', 'id="alerts-warn"', 'id="alerts-info"', 'id="roleline"', 'id="sched"', 'id="phase0line"'].map((part) => markup.indexOf(part));
  assert.ok(order.every((at, i) => at > 0 && (!i || at > order[i - 1])), `in this order: ${order}`);
  const health = html.slice(html.indexOf('<section class="panel ox health" id="health"'), html.indexOf('</section>', html.indexOf('id="health"')));
  assert.match(health, /id="hcells"/);
  assert.match(health, /id="creditbar"/);
  assert.match(health, /id="pausebar"/);
  assert.doesNotMatch(health, /id="alerts"|id="roleline"|id="phase0line"|id="sched"|id="coordline"/, 'the rows under the cells moved into the strip');
});

const pane = vm.runInNewContext(`${between('/* pane-logic:begin */', '/* pane-logic:end */')}; ({ stripCounts, stripTop, STRIP_LEVELS })`);

test('the counts are the rows under each level, and the closed strip shows the first critical alert, else the first that needs you', () => {
  const rows = [{ level: 'bad', kind: 'lost' }, { level: 'bad', kind: 'stepFailed', id: 'TASK-1' }, { level: 'warn', kind: 'late', id: 'TASK-2' }, { level: 'warn', kind: 'net', id: 'slow' }, { level: 'info', kind: 'guardOff', id: 'loadGuard' }];
  assert.deepEqual(plain(pane.STRIP_LEVELS), ['bad', 'warn', 'info']);
  assert.deepEqual(plain(pane.stripCounts(rows, 3)), { bad: 2, warn: 2, info: 4, all: 8 }, 'the role, ready-now and last-gate rows are info');
  assert.deepEqual(plain(pane.stripCounts([], 0)), { bad: 0, warn: 0, info: 0, all: 0 });
  assert.equal(pane.stripTop(rows).kind, 'lost');
  assert.equal(pane.stripTop(rows.slice(2)).kind, 'late');
  assert.equal(pane.stripTop(rows.slice(4)), null, 'info alone is no top alert');
});

const net = vm.runInNewContext(`${between('/* net:begin */', '/* net:end */')}; ({ netAlertOf })`, { tx: (key) => key, txn: (key) => key });

test('a slow or lost internet connection is a «needs you» row as well as the amber or red icon', () => {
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
  assert.deepEqual(i18n.translate('ar', 'strip.level'), { bad: 'حرج', warn: 'يحتاجك', info: 'معلومة' });
  assert.deepEqual(i18n.translate('en', 'strip.level'), { bad: 'Critical', warn: 'Needs you', info: 'Info' });
  assert.equal(i18n.translate('ar', 'strip.all', { n: 9 }), 'الكل (9)');
  assert.equal(i18n.translate('en', 'strip.all', { n: 9 }), 'All (9)');
  assert.equal(i18n.translate('ar', 'strip.hide'), 'إخفاء');
  assert.equal(i18n.translate('ar', 'alert.net.slow', { ms: 204, loss: 10 }), 'الاتصال بالإنترنت بطيء: 204ms، والحزم المفقودة 10%');
  assert.equal(i18n.translate('ar', 'sched.ui.go'), 'فتح');
  assert.equal(i18n.translate('ar', 'strip.note'), 'الترتيب: الحرج أولا ثم ما يحتاجك ثم المعلومات · كل درجة تطوى وحدها');
});

test('open or closed and each level folded are kept in localStorage, like the other toggles of the page', () => {
  assert.match(html, /const STRIP_OPEN_KEY = 'monitor-strip';/);
  assert.match(html, /store\.set\(STRIP_OPEN_KEY, stripOpen \? 'open' : 'closed'\)/);
  assert.match(html, /store\.set\(`monitor-strip-fold:\$\{level\}`/);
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
  const rows = (level) => [...document.querySelectorAll('#as-rows-' + level + ' .al, #as-rows-' + level + ' .rl, #as-rows-' + level + ' .sg')].filter(shown);
  return {
    counts: [...document.querySelectorAll('#as-counts .as-n')].map((chip) => chip.innerText.replace(/\\s+/g, ' ').trim()),
    top: document.getElementById('as-top').innerText.trim(),
    toggle: document.getElementById('as-toggle').innerText.trim(),
    expanded: document.getElementById('as-toggle').getAttribute('aria-expanded'),
    body: shown(document.getElementById('alerts')),
    heads: [...document.querySelectorAll('#alerts .as-gh')].filter(shown).map((head) => head.innerText.replace(/\\s+/g, ' ').trim()),
    bad: rows('bad').map((row) => row.className.split(' ')[0]), warn: rows('warn').map((row) => row.className.split(' ')[0]), info: rows('info').map((row) => row.className.split(' ')[0]),
    infoText: rows('info').map((row) => row.innerText.replace(/\\s+/g, ' ').trim()),
    pill: !!document.getElementById('verdict'),
    errors: window.errors,
  };
})()`;

for (const language of ['en', 'ar']) {
  test(`the strip, closed and open, folds and the × (${language})`, { skip: SKIP, timeout: TEST_MS }, async (t) => {
    const { run, eventually, load } = await open(t, language);
    const tr = (key, vars) => i18n.translate(language, key, vars);
    const level = tr('strip.level');
    await run("store.set('monitor-strip', 'closed'); stripOpen = false; paintStrip()");
    const closed = await run(READ);
    assert.equal(closed.pill, false);
    assert.deepEqual(closed.counts, [`1 ${level.bad}`, `2 ${level.warn}`, `4 ${level.info}`]);
    assert.match(closed.top, /TASK-7/, 'the critical alert');
    assert.equal(closed.toggle, tr('strip.all', { n: 7 }));
    assert.deepEqual([closed.expanded, closed.body], ['false', false]);

    await run("document.getElementById('as-toggle').click()");
    const opened = await run(READ);
    assert.deepEqual([opened.expanded, opened.body, opened.toggle], ['true', true, tr('strip.hide')]);
    assert.deepEqual(opened.heads, [`${level.bad} 1`, `${level.warn} 2`, `${level.info} 4`]);
    assert.deepEqual(opened.bad, ['al']);
    assert.deepEqual(opened.warn, ['al', 'al'], 'git and the slow internet');
    assert.deepEqual(opened.info, ['al', 'rl', 'sg', 'rl'], 'the guard, the coordinator role, ready now, the last full gate');
    assert.match(opened.infoText[1], new RegExp(tr('role.show')));
    assert.match(opened.infoText[2], new RegExp(`${tr('sched.ui.title')}.*MAIN.*${tr('sched.ui.go')}`));
    assert.equal(await run("store.get('monitor-strip')"), 'open');

    // one level folds on its own, and stays folded after a reload
    await run("document.querySelector('.as-grp[data-level=\"warn\"] .as-gh').click()");
    const folded = await run(READ);
    assert.deepEqual([folded.bad.length, folded.warn.length, folded.info.length], [1, 0, 4]);
    assert.equal(await run("document.querySelector('.as-grp[data-level=\"warn\"] .as-gh').getAttribute('aria-expanded')"), 'false');

    // the × hides the failure as before, and the counts follow
    await run("document.querySelector('#alerts-bad .al-x').click()");
    const hidden = await run(READ);
    assert.deepEqual(hidden.counts, [`0 ${level.bad}`, `2 ${level.warn}`, `4 ${level.info}`]);
    assert.equal(hidden.top, tr('alert.git.missing'), 'the next most important alert');

    // high load alone: the strip says it, amber when high and red in danger, never «Healthy»
    const loadOnly = (level, one) => `(() => { window.base = { ...window.base, pipeline: { rows: [], loose: [] }, stateWarnings: [], health: { items: [] }, net: null, machine: { ...window.base.machine, one: ${one}, level: '${level}' } }; render(window.base); return [...document.querySelectorAll('#as-counts .as-n')].map((chip) => chip.innerText.replace(/\\s+/g, ' ').trim()).concat(document.getElementById('as-top').className, document.getElementById('as-top').innerText.trim()); })()`;
    assert.deepEqual(await run(loadOnly('high', 12.5)), [`0 ${level.bad}`, `1 ${level.warn}`, `3 ${level.info}`, 'as-top warn', tr('where.highLoad', { load: 12.5 })]);
    assert.deepEqual((await run(loadOnly('danger', 41.2))).slice(0, 4), [`1 ${level.bad}`, `0 ${level.warn}`, `3 ${level.info}`, 'as-top bad']);
    // the one over-time line keeps the text colour inside «needs you», like the other rows
    assert.equal(await run(`(() => { const row = document.createElement('div'); row.innerHTML = alertLineHtml({ level: 'warn', kind: 'lateSum', items: [{ id: 'TASK-1', name: 'TASK-1', ratio: 2.4 }, { id: 'TASK-2', name: 'TASK-2', ratio: 3 }], go: 'now-sec' }); document.getElementById('alerts-warn').append(row); const line = row.firstElementChild; const same = getComputedStyle(line).color === getComputedStyle(document.querySelector('#alerts-bad, #astrip')).color && getComputedStyle(line).borderInlineStartColor !== 'rgba(0, 0, 0, 0)'; row.remove(); return same; })()`), true);

    await load();
    await eventually("!!document.getElementById('as-toggle')", 'the page again');
    assert.equal(await run("document.getElementById('as-toggle').getAttribute('aria-expanded')"), 'true', 'still open after a reload');
    assert.equal(await run("document.querySelector('.as-grp[data-level=\"warn\"] .as-gh').getAttribute('aria-expanded')"), 'false', 'still folded');
    await run("document.querySelector('.as-grp[data-level=\"warn\"] .as-gh').click(); document.getElementById('as-toggle').click()");
    assert.equal(await run("store.get('monitor-strip')"), 'closed');
    assert.deepEqual(closed.errors, []);
  });
}

test('in Arabic the counts start on the right and the toggle ends on the left; in English the other way round', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  for (const language of ['ar', 'en']) {
    const { run } = await open(t, language);
    const [counts, toggle] = await run("['as-counts', 'as-toggle'].map((id) => document.getElementById(id).getBoundingClientRect().left)");
    if (language === 'ar') assert.ok(counts > toggle, `${language}: ${counts} > ${toggle}`); else assert.ok(counts < toggle, `${language}: ${counts} < ${toggle}`);
  }
});

test('a count clicked while there is nothing to show does not keep the strip open', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const { run } = await open(t, 'en');
  const stored = await run(`(() => { store.set('monitor-strip', 'closed'); stripOpen = false; schedData = null; renderSchedRow();
    render({ ...window.base, pipeline: { rows: [], loose: [] }, stateWarnings: [], health: { items: [] }, net: null, roleLine: null, phase0: null });
    document.querySelector('#as-counts [data-strip-level="bad"]').click(); return [store.get('monitor-strip'), document.getElementById('as-toggle').getAttribute('aria-expanded')]; })()`);
  assert.deepEqual(stored, ['closed', 'false']);
});
