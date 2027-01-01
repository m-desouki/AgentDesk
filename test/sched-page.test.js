// The scheduler on the page: the line «Ready now» that closes the health panel, and its drawer (ready, waiting, room), in both
// languages. The builders sit between two markers in index.html and need no browser; they run here on what the real scheduler returns.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const i18n = require('../plugin/monitor/i18n');
const { readyList } = require('../plugin/monitor/lib/scheduler/ready');

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const between = (begin, end) => { const from = html.indexOf(begin); const to = html.indexOf(end, from); assert.ok(from > 0 && to > from, `${begin} … ${end} is in the page`); return html.slice(from, to); };
const escHtml = (text) => String(text ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const usedIcons = new Set();
const pageIn = (language) => vm.runInNewContext(
  `${between('/* sched-logic:begin */', '/* sched-logic:end */')}; ({ schedRowHtml, schedBodyHtml, schedMetaText, schedStartable })`,
  { isolated: (text) => `\u2068${text}\u2069`, clockOf: (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`, esc: escHtml, lineDir: () => '', textDir: () => 'auto', ico: (name) => { usedIcons.add(name); return `<svg data-icon="${name}"></svg>`; }, num: (value) => `<span class="num">${value}</span>`, tx: (key, vars) => i18n.translate(language, key, vars), txn: (key, n, vars) => i18n.plural(language, key, n, vars) },
);
const PAGES = { ar: pageIn('ar'), en: pageIn('en') };
const count = (markup, piece) => markup.split(piece).length - 1;
const textOf = (markup) => markup.replace(/<svg[^>]*><\/svg>/g, '').replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
const ARABIC_LETTER = /[؀-ۿ]/;

const NOW = Date.parse('2026-11-20T12:00:00Z');
const MIN = 60000;
const HOUR = 60 * MIN;
const STEP = { 'start-build': 0, 'start-review': 1, 'task-gate': 2, merge: 3, 'main-gate': 4, deploy: 5 };
const item = (id, action, extra = {}) => { const readyAt = extra.readyAt ?? NOW - 6 * MIN; return { id, action, title: `title of ${id}`, step: STEP[action] ?? 0, priority: 'medium', areas: [], openDeps: [], dependents: 0, readyAt, movedAt: readyAt, ...extra }; };
const scheduleOf = (items, extra = {}) => ({ at: '2026-11-20T12:00:00Z', ...readyList({ now: NOW, load: { one: 3.3, cores: 10 }, gatesRunning: [], running: [{ item: 'a', model: 'opus' }, { item: 'b', model: 'fable' }], items, ...extra }) });
const busy = scheduleOf([
  item('TASK-31', 'start-review', { priority: 'high', dependents: 3 }),
  item('TASK-33', 'start-review', { dependents: 2, rereview: true }),
  item('TASK-35', 'start-review', { dependents: 1 }),
  item('TASK-41', 'start-build'),
  item('TASK-8', 'start-build', { readyAt: NOW - 9 * HOUR }),
  item('TASK-29', 'start-build', { blocked: { code: 'deps', on: ['TASK-31', 'TASK-33'] } }),
]);

test('the line: up to three marks with the first one lit, the count, and no model', () => {
  for (const [language, page] of Object.entries(PAGES)) {
    const line = page.schedRowHtml(busy, NOW);
    assert.match(line, /^<button type="button" class="sg" id="sched-open" aria-haspopup="dialog" aria-label="[^"]+" title="[^"]+">/);
    assert.deepEqual([count(line, 'class="sg-chip'), count(line, 'class="sg-chip first"')], [3, 1]);
    assert.equal(textOf(line), `|${i18n.translate(language, 'sched.ui.title')}|TASK-31|TASK-33|TASK-35|4|${i18n.translate(language, 'sched.ui.go')}|`, 'the count, then «Open» as on the other rows of the alert strip');
    assert.equal(/mdot|Sonnet|sg-warn/.test(line), false);
  }
  assert.match(PAGES.en.schedRowHtml(busy, NOW), /title="TASK-31 · title of TASK-31 · Review: the build finished 6m ago · 3 tasks wait on it"/);
});

test('the line is calm when nothing is fresh and free, hidden when there is no open work or the scheduler is off', () => {
  const calm = scheduleOf([item('TASK-1', 'start-build', { blocked: { code: 'owner' } }), item('TASK-2', 'start-build', { readyAt: NOW - 9 * HOUR })]);
  assert.match(PAGES.en.schedRowHtml(calm, NOW), /class="sg calm"/);
  assert.equal(textOf(PAGES.en.schedRowHtml(calm, NOW)), '|Ready now|Nothing is ready now · 1 waiting on other work · 1 not moving|Open|');
  assert.equal(PAGES.en.schedRowHtml(scheduleOf([]), NOW), '');
  assert.equal(PAGES.en.schedRowHtml({ status: 'off', ready: [], idle: [], waiting: [] }, NOW), '');
  assert.match(html, /const markup = schedData \? schedRowHtml\(shownSched\(schedData\), Date\.now\(\), state\) : '';\s+box\.hidden = !markup;/, 'no gap or border when it is empty');
});

test('the drawer in Arabic and in English: ready in order, the fold, what waits and for what, the room', () => {
  const said = Object.fromEntries(Object.entries(PAGES).map(([language, page]) => [language, textOf(page.schedBodyHtml(busy, NOW))]));
  assert.match(said.ar, /^\|يمكن بدؤه الآن\|4\|1\|TASK-31\|title of TASK-31\|أولوية عالية\|المراجعة: اكتمل البناء منذ 6 د · تنتظرها 3 مهام\|2\|TASK-33\|title of TASK-33\|أولوية متوسطة\|المراجعة: اكتمل الإصلاح بعد المراجعة السابقة منذ 6 د · تنتظرها مهمتان\|/);
  assert.match(said.ar, /البناء: لا شيء يمنع البدء\|بلا حركة منذ أكثر من 6 ساعات \|1\|TASK-8\|/);
  assert.match(said.ar, /\|ينتظر غيره\|1\|TASK-29\|title of TASK-29\|ينتظر اكتمال \|TASK-31\|، \|TASK-33\|المتسع\|مساعدو Opus وFable\|2\|\/ 3\|حمل الجهاز\|3\.3\|\/ 10 أنوية\|$/);
  assert.match(said.en, /^\|Can start now\|4\|1\|TASK-31\|title of TASK-31\|high priority\|Review: the build finished 6m ago · 3 tasks wait on it\|/);
  assert.match(said.en, /Build: nothing holds it back\|Not moved for over 6 hours \|1\|/);
  assert.match(said.en, /\|Waits for \|TASK-31\|, \|TASK-33\|Room\|Opus and Fable agents\|2\|\/ 3\|Machine load\|3\.3\|\/ 10 cores\|$/);
  assert.equal(ARABIC_LETTER.test(said.en), false);
  assert.match(PAGES.ar.schedMetaText(busy), /^آخر تحديث \d\d:\d\d · 4 جاهزة · واحدة تنتظر غيرها$/);
  assert.match(PAGES.en.schedMetaText(busy), /^Updated \d\d:\d\d · 4 ready · 1 waiting on other work$/);
  assert.match(PAGES.en.schedBodyHtml(busy, NOW), /<i class="on"><\/i><i class="on"><\/i><i class=""><\/i>/);
  assert.match(textOf(PAGES.en.schedBodyHtml({ status: 'off', ready: [], idle: [], waiting: [] }, NOW)), /turned off/);
});

// TASK-684: «Open» was reported to show nothing while the line said DEPLOY. The builder must give that line its own row.
test('a DEPLOY that is the only ready line is a row in the drawer, with the tasks it covers', () => {
  const only = scheduleOf([item('DEPLOY', 'deploy', { title: '', covers: ['TASK-22'], commit: 'abc1234567' })]);
  for (const page of Object.values(PAGES)) {
    assert.match(textOf(page.schedRowHtml(only, NOW)), /\|DEPLOY\|1\|/);
    const drawer = page.schedBodyHtml(only, NOW);
    assert.equal(count(drawer, 'class="sd-pick'), 1);
    assert.match(textOf(drawer), /\|1\|DEPLOY\|[^|]*TASK-22\|/);
  }
});

test('every step and every hold has its own words in both languages, and its icon is in the page', () => {
  const ready = [
    ...['build', 'review', 'gate', 'merge', 'main', 'deploy'].map((failedStage, i) => item(`TASK-${i + 1}`, 'start-fix', { failedStage })),
    item('TASK-10', 'start-build'), item('TASK-11', 'task-gate'), item('TASK-12', 'merge'), item('TASK-13', 'merge', { noGate: true }),
    item('MAIN', 'main-gate', { covers: ['TASK-20', 'TASK-21'] }), item('DEPLOY', 'deploy', { covers: ['TASK-22'], commit: 'abc1234567' }),
  ];
  const held = [{ code: 'deps', on: ['TASK-1'] }, { code: 'owner' }, { code: 'deferred' }, { code: 'held' }, { code: 'main', on: ['MAIN'] }, { code: 'area', on: ['TASK-2'], area: 'search' }, { code: 'noGatePassed' }, { code: 'mockup' }, { code: 'cycle', on: ['TASK-3'] }]
    .map((hold, i) => ({ item: `TASK-${40 + i}`, title: 't', action: 'start-build', priority: 'low', dependents: 0, readyAt: '2026-11-20T11:00:00Z', hold }));
  for (const page of Object.values(PAGES)) {
    const markup = page.schedBodyHtml({ ...scheduleOf(ready), waiting: held }, NOW);
    assert.equal(/undefined|\{\w+\}|sched\./.test(markup), false, markup.match(/.{40}(?:undefined|\{\w+\}|sched\.).{20}/)?.[0]);
    const reasons = [...markup.matchAll(/class="rs" title="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(new Set(reasons).size, 21, 'no two reasons are the same');
  }
  assert.match(PAGES.en.schedBodyHtml(scheduleOf(ready), NOW), /Merged tasks: TASK-20, TASK-21/);
  const icons = between('const ICON = {', '\n};');
  for (const name of usedIcons) assert.ok(new RegExp(`\\b${name}: '`).test(icons), `icon ${name}`);
});

test('a load that is not known (Windows) is a dash, never 0 and never high', () => {
  const unknown = scheduleOf([item('TASK-1', 'start-build')], { load: { one: null, cores: 8 } });
  for (const [language, words] of [['ar', 'غير معروف'], ['en', 'not known on this system']]) {
    const markup = PAGES[language].schedBodyHtml(unknown, NOW);
    assert.match(textOf(markup), /\|—\|/);
    assert.ok(markup.includes(words), language);
    assert.equal(markup.includes('sd-hot'), false);
  }
});

test('a high load is a warning on the line and in the room; the list stays, and text is escaped', () => {
  const high = scheduleOf([item('TASK-1', 'start-build', { title: '<b>"x"</b>' })], { load: { one: 12.4, cores: 10 } });
  const line = PAGES.en.schedRowHtml(high, NOW);
  assert.match(line, /class="sg-chip first"/);
  assert.match(line, /<span class="sg-warn" title="The load, 12\.4, is high \(limit 10\)\. Work can still start, and may slow what is running">/);
  const drawer = PAGES.en.schedBodyHtml(high, NOW);
  assert.match(drawer, /class="sd-con hot"/);
  assert.match(drawer, /<p class="sd-hot">The load, 12\.4, is high/);
  assert.match(drawer, /&lt;b&gt;&quot;x&quot;&lt;\/b&gt;/);
  assert.equal(drawer.includes('<b>"x"'), false);
  assert.match(textOf(PAGES.en.schedBodyHtml({ ...high, room: { ...high.room, load: { one: 1, limit: 4, cores: 10, high: false } } }, NOW)), /\|1\|\/ 4\|$/, 'a set limit is not called cores');
  // the load guard waits out its hold: the level is still danger, the reading is not high
  const fallen = scheduleOf([item('TASK-1', 'start-build')], { load: { one: 8.5, cores: 10, level: 'danger' } });
  assert.equal(fallen.room.load.high, true);
  assert.equal(PAGES.en.schedRowHtml(fallen, NOW).includes('sg-warn'), false);
  assert.equal(/sd-hot|sd-con hot/.test(PAGES.en.schedBodyHtml(fallen, NOW)), false);
});

test('a free place and a ready task that nobody started: the line says why in one short sentence', () => {
  const list = scheduleOf([item('TASK-1', 'start-build', { readyAt: NOW - 25 * MIN }), item('TASK-2', 'start-review'), item('TASK-3', 'merge')]);
  const work = { paused: false, parallel: true, agents: 3, running: 1 };
  const toDo = (id, extra = {}) => ({ id, status: 'To Do', labels: [], ...extra });
  const tasks = [toDo('TASK-1'), toDo('TASK-2', { status: 'In Progress' })];
  const stateOf = (changed = {}, level = 'safe', extra = {}) => ({ work: { ...work, ...changed }, machine: { level }, tasks, taskWaits: {}, ...extra });
  const why = (language, changed, level, d = list, extra = {}) => PAGES[language].schedRowHtml(d, NOW, stateOf(changed, level, extra)).match(/<span class="sg-why" title="([^"]*)">/)?.[1] || '';
  assert.equal(why('ar'), 'الأماكن الفارغة: 2 من 3 · اثنتان تنتظران مساعدا · أقدمها منذ 25 د · لم يبدأها المنسق بعد', 'a merge needs no agent and is not counted');
  assert.equal(why('en'), 'Free places: 2 of 3 · 2 need an agent · the oldest ready 25m ago · the coordinator has not started them yet');
  assert.equal(why('en', {}, 'high'), why('en'), 'a high load holds no start');
  assert.match(why('en', {}, 'danger'), /load is very high/);
  assert.match(why('en', { running: 3 }, 'danger'), /limit is reached: 3 of 3/);
  assert.match(why('en', { parallel: false }), /Parallel work is off/);
  assert.match(why('en', { parallel: false, running: 0 }), /^Free places: 1 of 1 /);
  assert.match(why('en', { paused: true }), /^New tasks are paused · .*· 1 needs an agent · ready 6m ago ·/, 'a pause holds only the tasks not yet begun');
  const build = scheduleOf([item('TASK-1', 'start-build')]);
  assert.equal(why('en', { paused: true }, 'safe', build), 'New tasks are paused');
  assert.equal(why('en', {}, 'safe', scheduleOf([item('TASK-3', 'merge')])), '', 'nothing that needs an agent');
  assert.equal(why('en', {}, 'safe', scheduleOf([item('TASK-1', 'start-build', { blocked: { code: 'owner' } })])), '');
  assert.match(why('en', {}, 'safe', list, { taskWaits: { 'TASK-001': { on: 'owner' } } }), /· 1 needs an agent ·/, 'a task with a recorded wait is not blamed');
  assert.equal(why('en', {}, 'safe', build, { taskWaits: { 'TASK-1': { on: 'owner' } } }), '');
  for (const held of [{ labels: ['hold'] }, { labels: ['draft'] }, { deferred: true }, { labels: ['visual'] }, { status: 'In Progress' }]) assert.equal(why('en', {}, 'safe', build, { tasks: [toDo('TASK-1', held)] }), '', JSON.stringify(held));
  assert.match(why('en', {}, 'safe', build, { tasks: [toDo('TASK-1', { labels: ['visual', 'mockup-ok'] })] }), /1 needs an agent/);
  assert.doesNotMatch(why('en', {}, 'safe', scheduleOf([item('TASK-1', 'start-build', { readyAt: NOW })])), /ago|now ·/);
  assert.equal(PAGES.en.schedRowHtml(list, NOW).includes('sg-why'), false, 'no state yet: no reason');
  assert.match(PAGES.en.schedRowHtml(list, NOW, stateOf()), /aria-label="[^"]*Free places: 2 of 3/);
});

test('one sentence about the load: while the guard holds, the drawer, the tooltip and the label say the row\'s; only a plain high load says that work can start', () => {
  const opens = new Date(2026, 10, 20, 14, 5).toISOString();
  const at = (one, level, releasesAt = '') => ({
    list: scheduleOf([item('TASK-1', 'start-build')], { load: { one, cores: 10, level } }),
    state: { work: { paused: false, parallel: true, agents: 3, running: 1 }, tasks: [{ id: 'TASK-1', status: 'To Do', labels: [] }], taskWaits: {}, machine: { one, level, guard: { active: level === 'danger', releasesAt } } },
  });
  for (const [language, page] of Object.entries(PAGES)) {
    const tr = (key, vars) => i18n.translate(language, key, vars);
    const fallen = tr('sched.idle.loadFallen', { time: '\u206814:05\u2069' });
    const cases = [['8.5 held', at(8.5, 'danger', opens), fallen, false], ['22.3 held', at(22.3, 'danger', opens), fallen, true], ['41.2', at(41.2, 'danger'), tr('sched.idle.load'), true], ['plain high', at(12.4, 'high'), tr('sched.ui.loadHigh', { one: 12.4, limit: 10 }), true]];
    for (const [name, { list, state }, sentence, hasIcon] of cases) {
      const say = `${language} ${name}`;
      const row = page.schedRowHtml(list, NOW, state);
      const drawer = page.schedBodyHtml(list, NOW, state);
      const isPlain = name === 'plain high';
      assert.deepEqual([...drawer.matchAll(/<p class="sd-hot">([^<]*)<\/p>/g)].map((m) => m[1]), [sentence], `${say}: one line in the drawer`);
      assert.equal(drawer.includes(`</h4><p class="sd-hot">`), !isPlain, `${say}: a hold is said above what could start`);
      assert.equal(row.match(/class="sg-warn" title="([^"]*)"/)?.[1], hasIcon ? sentence : undefined, `${say}: the icon's tooltip`);
      assert.equal(count(row.match(/aria-label="([^"]*)"/)[1], sentence), 1, `${say}: once in the label`);
      if (!isPlain) assert.equal(row.match(/class="sg-why" title="([^"]*)"/)[1], sentence, `${say}: the row`);
      if (!isPlain) assert.equal((row + drawer).includes(tr('sched.ui.loadHigh', { one: state.machine.one, limit: 10 })), false, `${say}: not «work can still start»`);
      // every agent place is taken: the row gives that reason, the label still says the hold
      const full = page.schedRowHtml(list, NOW, { ...state, work: { ...state.work, running: 3 } });
      assert.equal(count(full.match(/aria-label="([^"]*)"/)[1], sentence), 1, `${say}: no place free`);
    }
  }
});

test('ids in a hold are marked whole: TASK-3 beside TASK-31', () => {
  const list = scheduleOf([item('TASK-9', 'start-build', { blocked: { code: 'deps', on: ['TASK-31', 'TASK-3'] } })]);
  assert.match(PAGES.en.schedBodyHtml(list, NOW), />Waits for <bdi class="en" dir="ltr">TASK-31<\/bdi>, <bdi class="en" dir="ltr">TASK-3<\/bdi><\/span>/);
});

test('the reasons follow the language of the page, whatever language the project has', () => {
  const list = scheduleOf([item('TASK-1', 'start-review'), item('TASK-2', 'start-build', { blocked: { code: 'mockup' } })]);
  assert.equal(ARABIC_LETTER.test(JSON.stringify(list)), false, 'the server sends codes, never sentences');
  assert.equal(ARABIC_LETTER.test(PAGES.en.schedRowHtml(list, NOW) + PAGES.en.schedBodyHtml(list, NOW) + PAGES.en.schedMetaText(list)), false);
  assert.ok(ARABIC_LETTER.test(PAGES.ar.schedBodyHtml(list, NOW)));
});

test('the ranks from 10 up stay on one line', () => {
  const list = scheduleOf(Array.from({ length: 12 }, (_x, i) => item(`TASK-${i + 1}`, 'start-review')));
  assert.match(PAGES.en.schedBodyHtml(list, NOW), /<span class="rk">12<\/span>/);
  assert.match(html, /\.sd-pick \{ grid-template-columns: 14px /);
  assert.match(html, /\.sd-pick \.rk \{[^}]*white-space: nowrap/);
});

test('"Tasks ready to start" in the waiting panel is the same list: the builds of «Ready now»; with no list, what «Remaining» gives no reason to hold', () => {
  const ids = (d, remaining) => [...PAGES.en.schedStartable(d, remaining)];
  assert.deepEqual(ids(busy, null), ['TASK-41']);
  const remaining = { rows: [{ id: 'TASK-1', group: 'notStarted', reason: 'notStarted' }, { id: 'TASK-2', group: 'notStarted', reason: 'mockup' }, { id: 'TASK-3', group: 'owner', reason: 'owner' }] };
  assert.deepEqual([ids(null, remaining), ids({ status: 'off', ready: [] }, remaining), ids(null, undefined)], [['TASK-1'], ['TASK-1'], []]);
  assert.match(html, /const todo = todoAll\.filter\(\(t\) => startable\.has\(t\.id\)/);
});

test('a long waiting list keeps its tail under a closed fold', () => {
  const list = scheduleOf(Array.from({ length: 9 }, (_x, i) => item(`TASK-${i + 1}`, 'start-build', { blocked: { code: 'owner' } })));
  const drawer = PAGES.en.schedBodyHtml(list, NOW);
  assert.match(drawer, /<details class="sd-more" data-fold="waiting"><summary>.*?\+3<\/span><\/summary>/);
  assert.match(textOf(drawer), /^\|Can start now\|0\|Nothing is ready now\|Waiting on other work\|9\|/);
});

test('view only: the line opens the drawer and nothing else; one GET, no POST, no tabs', () => {
  const code = between('// ---- The scheduler («Ready now»)', '// ---- The report drawer');
  assert.deepEqual(code.match(/(?:fetch|timedRead)\([^)]*\)/g), ["timedRead('/api/schedule')"]); // a GET with a time limit (timedRead)
  assert.equal(/postAction|sendAction|actButton|method:|class="act\b|data-type=/.test(code), false);
  assert.equal(count(PAGES.en.schedBodyHtml(busy, NOW), '<button'), 0);
  assert.match(code, /if \(e\.target\.closest\('#sched-open'\)\) openSched\(\);/);
  // an info row of the alert strip under the header (TASK-665): after the coordinator role, before the last full gate
  assert.match(html, /<div class="as-rows"><div class="as-full" id="coordfull" hidden><\/div><div id="alerts-bad"><\/div><div id="alerts-info"><\/div><div id="roleline" hidden><\/div><div id="sched" hidden><\/div><div id="phase0line" hidden><\/div><\/div>/);
  const drawer = between('<aside class="drawer sched-drawer" id="sched-drawer" role="dialog"', '</aside>');
  assert.equal(/role="tab/.test(drawer), false);
  assert.match(drawer, /class="sd-foot">.*data-i18n="sched\.ui\.foot"/);
  assert.match(html, /page !== pageVersion && !holdsReload\(\)/, 'the page never reloads itself under an open drawer');
  assert.match(html, /const holdsReload = \(\) => Boolean\(drawerId \|\| schedOpen \|\| dockOpen \|\| gearOpen/);
});
