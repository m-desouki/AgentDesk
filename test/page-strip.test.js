// The one alert strip under the header (TASK-665, decision-371 «ابنِ (أ)»): the header's pill is gone, every alert of the page sits in one
// strip with two counts (critical red, info grey), the one most important alert and an «All (N)» toggle. Opened, each row sits under its
// level and each level folds on its own. The health cells stay where they are. Since TASK-685 (decision-445) what asks the owner leaves
// the strip for the «Needs you» box at the top of the Work page; the rows that asked nothing are info.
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
  const order = ['id="as-counts"', 'id="as-top"', 'id="as-toggle"', 'id="alerts"', 'id="alerts-bad"', 'id="alerts-info"', 'id="roleline"', 'id="sched"', 'id="phase0line"'].map((part) => markup.indexOf(part));
  assert.ok(order.every((at, i) => at > 0 && (!i || at > order[i - 1])), `in this order: ${order}`);
  const health = html.slice(html.indexOf('<section class="panel ox health" id="health"'), html.indexOf('</section>', html.indexOf('id="health"')));
  assert.match(health, /id="hcells"/);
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
});

const net = vm.runInNewContext(`${between('/* net:begin */', '/* net:end */')}; ({ netAlertOf })`, { tx: (key) => key, txn: (key) => key });

test('the strip\'s top line is never «Healthy» while the box has lines that stop the work', () => {
  assert.equal(pane.stripState(null, false, 0), 'ok');
  assert.equal(pane.stripState(null, false, 2), 'needs', 'watcher down, internet down or a permission wait: amber «Needs you»');
  assert.equal(pane.stripState({ level: 'bad' }, false, 2), 'bad', 'a critical alert still comes first');
  assert.equal(pane.stripState(null, true, 2), 'lost');
  assert.match(html, /\.as-top\.needs \{ color: var\(--amber\); \}/);
  assert.equal(i18n.plural('ar', 'strip.needsStop', 2), 'يحتاجك: العمل متوقف على أمرين');
  assert.equal(i18n.plural('en', 'strip.needsStop', 3), 'Needs you: the work stops on 3 things');
});

test('a slow or lost internet connection is an alert for the «Needs you» box as well as the amber or red icon', () => {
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
  assert.deepEqual(i18n.translate('ar', 'strip.level'), { bad: 'حرج', info: 'معلومة' });
  assert.deepEqual(i18n.translate('en', 'strip.level'), { bad: 'Critical', info: 'Info' });
  assert.equal(i18n.translate('ar', 'strip.all', { n: 9 }), 'الكل (9)');
  assert.equal(i18n.translate('en', 'strip.all', { n: 9 }), 'All (9)');
  assert.equal(i18n.translate('ar', 'strip.hide'), 'إخفاء');
  assert.equal(i18n.translate('ar', 'alert.net.slow', { ms: 204, loss: 10 }), 'الاتصال بالإنترنت بطيء: 204ms، والحزم المفقودة 10%');
  assert.equal(i18n.translate('ar', 'sched.ui.go'), 'فتح');
  assert.equal(i18n.translate('ar', 'strip.note'), 'الترتيب: الحرج أولا ثم المعلومات · ما يطلب منك شيئا في صندوق «يحتاجك» · كل درجة تطوى وحدها');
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
    bad: rows('bad').map((row) => row.className.split(' ')[0]), info: rows('info').map((row) => row.className.split(' ')[0]),
    needs: shown(document.getElementById('waitbox')) ? [...document.querySelectorAll('#decisions .ny-gh, #decisions .ny-it')].map((el) => (el.matches('.ny-gh') ? el.dataset.group : el.dataset.ny)) : [],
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
    assert.deepEqual(closed.counts, [`1 ${level.bad}`, `4 ${level.info}`]);
    assert.match(closed.top, /TASK-7/, 'the critical alert');
    assert.equal(closed.toggle, tr('strip.all', { n: 5 }));
    assert.deepEqual([closed.expanded, closed.body], ['false', false]);
    assert.deepEqual(closed.needs, ['free', 'alert:git:git:missing', 'alert:net:slow'], 'git and the slow internet ask the owner: the box has them');

    await run("document.getElementById('as-toggle').click()");
    const opened = await run(READ);
    assert.deepEqual([opened.expanded, opened.body, opened.toggle], ['true', true, tr('strip.hide')]);
    assert.deepEqual(opened.heads, [`${level.bad} 1`, `${level.info} 4`]);
    assert.deepEqual(opened.bad, ['al']);
    assert.deepEqual(opened.info, ['al', 'rl', 'sg', 'rl'], 'the guard, the coordinator role, ready now, the last full gate');
    assert.match(opened.infoText[1], new RegExp(tr('role.show')));
    assert.match(opened.infoText[2], new RegExp(`${tr('sched.ui.title')}.*MAIN.*${tr('sched.ui.go')}`));
    assert.equal(await run("store.get('monitor-strip')"), 'open');

    // one level folds on its own, and stays folded after a reload
    await run("document.querySelector('.as-grp[data-level=\"info\"] .as-gh').click()");
    const folded = await run(READ);
    assert.deepEqual([folded.bad.length, folded.info.length], [1, 0]);
    assert.equal(await run("document.querySelector('.as-grp[data-level=\"info\"] .as-gh').getAttribute('aria-expanded')"), 'false');

    // the × hides the failure as before, and the counts follow: nothing critical is left, so the top line says healthy
    await run("document.querySelector('#alerts-bad .al-x').click()");
    const hidden = await run(READ);
    assert.deepEqual(hidden.counts, [`0 ${level.bad}`, `4 ${level.info}`]);
    assert.equal(hidden.top, tr('verdict.ok'));

    // high load alone is info (its cell turns amber); in danger it is critical
    const loadOnly = (level, one) => `(() => { window.base = { ...window.base, pipeline: { rows: [], loose: [] }, stateWarnings: [], health: { items: [] }, net: null, machine: { ...window.base.machine, one: ${one}, level: '${level}' } }; render(window.base); return [...document.querySelectorAll('#as-counts .as-n')].map((chip) => chip.innerText.replace(/\\s+/g, ' ').trim()).concat(document.getElementById('as-top').className, document.getElementById('waitbox').hidden); })()`;
    assert.deepEqual(await run(loadOnly('high', 12.5)), [`0 ${level.bad}`, `4 ${level.info}`, 'as-top ok', true]);
    assert.deepEqual((await run(loadOnly('danger', 41.2))).slice(0, 3), [`1 ${level.bad}`, `3 ${level.info}`, 'as-top bad']);
    // above the danger line and not yet long enough for the guard: critical at once, and the words say what happens next (TASK-697)
    const limits = await run('window.base.machine.limits');
    const over = limits.danger + 1.1;
    assert.deepEqual((await run(loadOnly('high', over))).slice(0, 3), [`1 ${level.bad}`, `3 ${level.info}`, 'as-top bad']);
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
    // with the guard turned off the server says danger from one reading: no 20 s and no action is promised
    await withGuard(false, [{ key: 'guard:loadGuard', kind: 'guardOff', level: 'info', name: 'loadGuard', since: '' }]);
    await says('alert.loadOver', over);
    assert.ok((await tile()).includes(tr('load.over', { danger: limits.danger })));
    assert.ok(!(await tile()).includes(tr('load.danger', { danger: limits.danger })));
    // the one over-time line is an info row, grey like the others
    assert.equal(await run(`(() => { const row = document.createElement('div'); row.innerHTML = alertLineHtml({ level: 'info', kind: 'lateSum', items: [{ id: 'TASK-1', name: 'TASK-1', ratio: 2.4 }, { id: 'TASK-2', name: 'TASK-2', ratio: 3 }], go: 'now-sec' }); document.getElementById('alerts-info').append(row); const line = row.firstElementChild; const same = line.classList.contains('info') && getComputedStyle(line).borderInlineStartColor !== getComputedStyle(document.documentElement).getPropertyValue('--amber').trim(); row.remove(); return same; })()`), true);

    await load();
    await eventually("!!document.getElementById('as-toggle')", 'the page again');
    assert.equal(await run("document.getElementById('as-toggle').getAttribute('aria-expanded')"), 'true', 'still open after a reload');
    assert.equal(await run("document.querySelector('.as-grp[data-level=\"info\"] .as-gh').getAttribute('aria-expanded')"), 'false', 'still folded');
    await run("document.querySelector('.as-grp[data-level=\"info\"] .as-gh').click(); document.getElementById('as-toggle').click()");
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
