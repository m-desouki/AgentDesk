// The scheduler on the page: the «next suggestion» row that closes the health panel, and its drawer (reasons, comparison).
// The builders sit between two markers in index.html and need no browser; they are run here on what the real solver returns.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const i18n = require('../plugin/monitor/i18n');
const { plan } = require('../plugin/monitor/lib/scheduler/solve');
const { scoreOption, EPSILON } = require('../plugin/monitor/lib/scheduler/score');
const { TARGETS } = require('../plugin/monitor/lib/scheduler/log');

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const between = (begin, end) => { const from = html.indexOf(begin); const to = html.indexOf(end, from); assert.ok(from > 0 && to > from, `${begin} … ${end} is in the page`); return html.slice(from + begin.length, to); };
const escHtml = (text) => String(text ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const NAMES = 'schedEntries, schedStepMinutes, schedCalc, schedDays, schedSignature, schedRowHtml, schedWhyHtml, schedWhyMeta, schedCompareHtml, schedCompareMeta';
const builders = (language = 'ar') => vm.runInNewContext(
  `${between('const MODEL_NAME =', 'const modelBadge')}\n${between('/* sched-logic:begin */', '/* sched-logic:end */')}; ({ ${NAMES} })`.replace(/^/, 'const MODEL_NAME ='),
  { esc: escHtml, ico: (name) => `<svg data-icon="${name}"></svg>`, num: (value) => `<span class="num">${value}</span>`, tx: (key, vars) => i18n.translate(language, key, vars), RTL: language === 'ar' },
);
const page = builders();
const count = (markup, piece) => markup.split(piece).length - 1;
const ARABIC_LETTER = /[؀-ۿ]/;

const NOW = Date.parse('2026-11-20T12:00:00Z');
const MIN = 60000;
const item = (id, action, extra = {}) => ({ id, action, title: `title of ${id}`, priority: 'medium', cls: 'normal', areas: [], files: [], readyAt: NOW - 5 * MIN, dependents: 0, ...extra });
const snap = (items, extra = {}) => ({ now: NOW, load: { one: 2, five: 2 }, gatesRunning: [], running: [], items, ...extra });
const DURATIONS = { 'build|sonnet': 3, 'build|fable': 7.5, 'review|sonnet': 1.8, gateFast: 1, gateFull: 9.7, deploy: 3, merge: 0.5 };
// what GET /api/schedule sends for a snapshot: the solver's plan plus the usual times the service adds
const scheduleOf = (snapshot) => ({ ...plan({ ...snapshot, durations: DURATIONS }), inputs: { durations: DURATIONS } });
const busy = scheduleOf(snap([
  item('TASK-1', 'start-build', { priority: 'high', readyAt: NOW - 38 * MIN, dependents: 2 }),
  item('TASK-2', 'task-gate'),
  item('TASK-3', 'merge'),
  item('TASK-4', 'merge'),
  item('TASK-5', 'merge', { held: true }),
]));

test('a batch of merges and the MAIN gate after it are one entry; everything else keeps its place and its own score', () => {
  assert.equal(busy.status, 'ok');
  assert.deepEqual(busy.suggestions.map((s) => s.action).sort(), ['main-gate', 'merge', 'merge', 'start-build', 'task-gate']);
  const entries = page.schedEntries(busy.suggestions);
  assert.equal(entries.length, 3);
  const batch = entries.find((entry) => entry.kind === 'batch');
  assert.deepEqual([batch.action, batch.item, Array.from(batch.merges).sort().join()], ['merge', 'MAIN', 'TASK-3,TASK-4']);
  const parts = busy.suggestions.filter((s) => s.action === 'merge' || s.action === 'main-gate');
  assert.ok(Math.abs(batch.score - parts.reduce((sum, s) => sum + s.score, 0)) < 1e-9, 'the batch carries the value the solver gave it: its merges plus its MAIN gate');
  assert.deepEqual(Array.from(entries).filter((entry) => entry.kind === 'one').map((entry) => `${entry.action}:${entry.item}:${entry.model}`).sort(), ['start-build:TASK-1:sonnet', 'task-gate:TASK-2:null']);
  // a MAIN gate with nothing to merge first is still one entry, drawn as the gate itself
  const alone = page.schedEntries([{ action: 'main-gate', item: 'MAIN', title: 'MAIN Gate', score: 0.2, reason: 'r' }]);
  assert.deepEqual([alone.length, alone[0].action, alone[0].merges.length], [1, 'main-gate', 0]);
  assert.deepEqual(Array.from(page.schedEntries(undefined)), []);
});

test('the usual time shown is the step\'s own (the build, the gate, the batch), not the time left until deploy', () => {
  const minutes = (entry) => page.schedStepMinutes(entry, DURATIONS);
  assert.equal(minutes({ action: 'start-build', model: 'sonnet' }), 3);
  assert.equal(minutes({ action: 'start-fix', model: 'fable' }), 7.5);
  assert.equal(minutes({ action: 'start-review', model: 'sonnet' }), 1.8);
  assert.equal(minutes({ action: 'task-gate' }), 1);
  assert.equal(minutes({ kind: 'batch', action: 'merge', merges: ['TASK-3', 'TASK-4'] }), 0.5 * 2 + 9.7);
  assert.equal(minutes({ kind: 'batch', action: 'main-gate', merges: [] }), 9.7);
  assert.equal(minutes({ action: 'deploy' }), 3);
  assert.equal(minutes({ action: 'start-build', model: 'opus' }), 0, 'no record: no number');
});

test('the row: ONE line: up to three marks with the first one lit, the model as its cloud mark; the reason is the tooltip', () => {
  const row = page.schedRowHtml(busy, '2026-11-20T11:59:00.000Z');
  assert.match(row, /^<button type="button" class="sg ok" id="sched-open" aria-haspopup="dialog" aria-label="[^"]+" title="[^"]+">/);
  assert.equal(count(row, 'class="sg-chip'), 3);
  assert.equal(count(row, 'class="sg-chip first"'), 1);
  assert.ok(row.indexOf('class="sg-chip first"') < row.indexOf('class="sg-chip"'), 'the first suggestion is the lit one');
  assert.match(row, /<bdi class="en" dir="ltr">TASK-1<\/bdi><i class="mdot m-sonnet" role="img" title="Sonnet" aria-label="Sonnet"><\/i>/, 'the existing cloud mark, in the model\'s colour');
  assert.match(row, /<svg data-icon="merge"><\/svg><span class="num">2<\/span><span class="sg-to" aria-hidden="true">←<\/span><bdi class="en" dir="ltr">MAIN<\/bdi>/, 'two merges into one MAIN gate');
  assert.match(row, /<span class="sg-open"><span class="num">3<\/span><svg data-icon="chev">/);
  const first = page.schedEntries(busy.suggestions)[0];
  assert.ok(row.includes(`title="${escHtml(`${first.reason} · ${i18n.translate('ar', 'sched.ui.loadAfter', { after: busy.constraints.load.after, limit: 8.5 })}\n${i18n.strings.ar['sched.ui.modeSuggest']}`)}"`), 'the reason of the first suggestion and the load after the starts are the tooltip');
  assert.equal(busy.constraints.load.startLimit, 8.5, 'the strip compares the load with the limit a start must stay under (loadStart), not with loadHard');
  assert.equal(/class="sg-why"|class="sg-mode"|data-since=/.test(row), false, 'no second line: no reason line, no eye and no age under the row');
  assert.match(row, /<span class="sg-open"><span class="num">3<\/span><svg data-icon="chev"><\/svg><\/span><\/button>$/);
  assert.match(html, /#sched \.sg \{ display: grid; grid-template-columns: auto minmax\(0, 1fr\) auto; align-items: center; gap: 2px 8px; width: 100%; min-height: 32px;/, 'one line high');
  // every mark says the whole thing in its tooltip: what, why, and the usual time
  assert.ok(row.includes(`title="${escHtml(`TASK-1 · title of TASK-1 · ${busy.suggestions.find((s) => s.item === 'TASK-1').reason} · ${i18n.translate('ar', 'sched.ui.usual', { n: 3 })}`)}"`));
  // more than three suggestions: three marks, and the number says how many there are
  const many = scheduleOf(snap(['a', 'b', 'c', 'd'].map((name, i) => item(`TASK-${i + 1}`, 'start-review'))));
  const manyRow = page.schedRowHtml(many, many.at);
  assert.deepEqual([many.suggestions.length, count(manyRow, 'class="sg-chip')], [4, 3]);
  assert.match(manyRow, /<span class="sg-open"><span class="num">4<\/span>/);
  assert.match(html, /@media \(max-width: 480px\) \{ \.sg-chip:not\(\.first\) \{ display: none; \} \}/, 'a narrow pane keeps one mark and the number');
});

test('the row\'s other states: nothing starts (calm, no load words: the load cell says it), no work waiting (quiet), the scheduler off; text is escaped', () => {
  const high = scheduleOf(snap([item('TASK-1', 'start-build')], { load: { one: 11.2, five: 9 } }));
  const hold = page.schedRowHtml(high, high.at);
  assert.match(hold, /class="sg hold"/);
  assert.ok(hold.includes(`<span class="sg-say">${i18n.strings.ar['sched.ui.holdShort']}</span>`), '«لا بدء الآن», without the load');
  assert.equal(hold.includes(`<span class="t">`), false, 'no second line');
  assert.ok(hold.includes(escHtml(high.deferred[0].reason)), 'the load against the hard limit stays in the tooltip and the accessible name');
  assert.match(html, /#sched \.sg\.hold, #sched \.sg\.idle, #sched \.sg\.off \{ background: transparent; \}/, 'no amber row');
  const blocked = scheduleOf(snap([item('TASK-1', 'start-build', { blocked: { code: 'owner', detail: 'waits' } })]));
  assert.ok(page.schedRowHtml(blocked, blocked.at).includes(`<span class="sg-say">${escHtml(blocked.headline)}</span>`), 'other held states keep their headline');
  assert.equal(count(hold, 'sg-chip'), 0);
  assert.match(hold, /<span class="sg-open"><svg data-icon="chev">/, 'no count when nothing is suggested');
  const idle = scheduleOf(snap([]));
  const hostile = page.schedRowHtml({ ...high, headline: '<b>"x"</b>' }, high.at);
  assert.ok(!hostile.includes('<b>') && hostile.includes('&lt;b&gt;&quot;x&quot;&lt;/b&gt;'));
  assert.equal(idle.status, 'idle');
});

test('the row is hidden completely for idle, off and an empty list; shown for suggestions and for waiting work that cannot start', () => {
  const idle = scheduleOf(snap([]));
  assert.equal(page.schedRowHtml(idle, idle.at), '');
  assert.equal(page.schedRowHtml({ mode: 'off', status: 'off', headline: i18n.strings.ar['sched.head.off'], suggestions: [], deferred: [] }, ''), '');
  assert.equal(page.schedRowHtml({ status: 'ok', suggestions: [], deferred: [] }, ''), '', 'ok with nothing to suggest');
  assert.equal(page.schedRowHtml({ status: 'blocked', suggestions: [], deferred: [], ready: 0 }, ''), '', 'blocked with no waiting work');
  assert.match(page.schedRowHtml(busy, busy.at), /class="sg ok"/);
  const high = scheduleOf(snap([item('TASK-1', 'start-build')], { load: { one: 11.2, five: 9 } }));
  assert.equal(high.status, 'load-high');
  assert.match(page.schedRowHtml(high, high.at), /class="sg hold"/);
  const blocked = scheduleOf(snap([item('TASK-1', 'start-build', { blocked: { code: 'owner', detail: 'waits' } })]));
  assert.equal(blocked.status, 'blocked');
  assert.match(page.schedRowHtml(blocked, blocked.at), /class="sg hold"/);
  // the box itself is hidden when the row is empty: no gap, border or space
  assert.match(html, /const markup = schedData \? schedRowHtml\(schedData, schedSince\) : '';\s+box\.hidden = !markup;/);
});

test('suggest-only: the row opens the drawer and nothing else; the scheduler code sends only the confirmed learning controls', () => {
  const code = between('// ---- The scheduler («next suggestion»)', '// The sound');
  assert.deepEqual(code.match(/fetch\([^)]*\)/g), ["fetch('/api/schedule', { cache: 'no-store' })", "fetch('/api/schedule/compare?days=7', { cache: 'no-store' })", "fetch(`/api/schedule/learned${fresh ? '?fresh=1' : ''}`, { cache: 'no-store' })"], 'three GETs');
  // the one thing it sends: freeze / unfreeze / reset of the learned values, and only after the owner confirmed in a dialog
  assert.equal(code.split('postAction(').length - 1, 1, 'one POST');
  const send = code.slice(code.indexOf('const runLearnAction'), code.indexOf('const setSchedTab'));
  assert.ok(send.indexOf('await askReason(') > 0 && send.indexOf('await askReason(') < send.indexOf('postAction('), 'the dialog comes before the POST');
  assert.match(send, /if \(reason === null\) return;/, 'cancel sends nothing');
  assert.match(send, /type: `learn_\$\{act\}`, target: 'learning'/);
  assert.equal(/sendAction|actButton|method:|class="act\b|data-type=/.test(code), false);
  assert.match(code, /if \(e\.target\.closest\('#sched-open'\)\) \{ openSched\(\); return; \}/);
  for (const markup of [page.schedRowHtml(busy, busy.at), page.schedWhyHtml(busy)]) assert.equal(/class="act\b|data-type=|data-target=/.test(markup), false);
  assert.equal(count(page.schedWhyHtml(busy), '<button'), 0, 'the reasons only show');
  // the row is the last line of the health panel, not a new zone on the page; the drawer is its own dialog
  assert.match(html, /<section class="panel ox health" id="health"[^>]*><div class="hcells" id="hcells"><\/div><div class="alerts" id="alerts" role="list"><\/div><div id="sched" hidden><\/div><\/section>/);
  assert.match(html, /<aside class="drawer sched-drawer" id="sched-drawer" role="dialog" aria-modal="true" aria-labelledby="sched-title" aria-hidden="true">/);
  assert.match(html, /<button type="button" class="sd-tab" role="tab" data-sched-tab="why" aria-controls="sched-body">/);
  assert.match(html, /<button type="button" class="sd-tab" role="tab" data-sched-tab="compare" aria-controls="sched-body">/);
  // the page never reloads itself under an open drawer, and the marks use the page's own tooltip
  assert.match(html, /page !== pageVersion && !drawerId && !schedOpen && !dockOpen/);
  assert.match(html, /\.topbar button, #sched \.sg-chip, #sched \.sg-mode'\)/);
});

test('reasons: the suggestions in order with their score, the six limits (now, after the start, the limit), and what was left out with its reason', () => {
  const why = page.schedWhyHtml(busy);
  const entries = page.schedEntries(busy.suggestions);
  assert.equal(count(why, 'class="sd-pick'), 3);
  assert.deepEqual([...why.matchAll(/<span class="rk">(\d)<\/span>/g)].map((m) => m[1]), ['1', '2', '3']);
  for (const entry of entries) assert.ok(why.includes(`</span>${entry.score.toFixed(2)}</span>`), `${entry.item}: its score`);
  assert.match(why, /<span class="mdl"><i class="mdot m-sonnet"[^>]*><\/i>Sonnet<\/span>/);
  assert.ok(why.includes(escHtml(i18n.translate('ar', 'sched.ui.batch', { list: Array.from(entries.find((entry) => entry.kind === 'batch').merges).join(i18n.strings.ar['list.sep']) }))), 'the batch names its tasks');
  // limits: load, gate slots, MAIN gate, heavy work, the merge batch, the budget (not set here)
  assert.equal(count(why, '<div class="sd-con"'), 6);
  const load = busy.constraints.load;
  assert.ok(why.includes(`<span class="v"><span class="num">${load.predicted}</span><span class="to" aria-hidden="true">←</span><span class="num">${load.after}</span><small>/ 10</small></span>`), 'the expected load now, then after the starts, of the hard limit');
  assert.match(why, /<em style="inset-inline-start:[\d.]+%;width:[\d.]+%"><\/em><u style="inset-inline-start:85\.0%"><\/u>/, 'the added part is hatched, and the start limit is a mark, not only a colour');
  assert.ok(why.includes(`<span class="pips" aria-hidden="true"><i class="nx"></i><i class="nx"></i><i class=""></i><i class=""></i></span>`), 'gate slots: the task gate and the MAIN gate are the two to come');
  assert.ok(why.includes(`<span class="st ok">${i18n.strings.ar['sched.ui.mainFree']}</span>`));
  assert.ok(why.includes(`<span class="st na">${i18n.strings.ar['sched.ui.budgetNone']}</span>`));
  // left out: the held merge, with the server's reason
  const held = busy.deferred.find((d) => d.item === 'TASK-5');
  assert.equal(held.code, 'held');
  assert.ok(why.includes(`<svg data-icon="hand"></svg><bdi class="en" dir="ltr">TASK-5</bdi><span class="t">${held.reason}</span>`));
  assert.ok(why.includes(`<span class="cnt">${busy.deferred.length}</span>`));
  // a running MAIN gate and a weekly budget
  const cons = page.schedWhyHtml({ ...busy, constraints: { ...busy.constraints, main: { running: true }, budget: { fable: { limit: 300, remaining: 30 }, opus: { limit: 200, remaining: 104 } } } });
  assert.ok(cons.includes(`<span class="st busy">${i18n.strings.ar['sched.ui.mainBusy']}</span>`));
  assert.equal(count(cons, '<div class="sd-con"') + count(cons, '<div class="sd-con hot"'), 7, 'one cell per model that has a budget');
  assert.ok(cons.includes('<span class="num">90%</span>') && cons.includes('<span class="num">48%</span>'));
  assert.equal(count(cons, 'class="sd-con hot"'), 2, 'the running MAIN gate and the budget past 85%');
  // a solver that broke a limit is said in red at the top (it must never happen)
  assert.equal(count(why, 'sd-bad'), 0);
  assert.match(page.schedWhyHtml({ ...busy, violations: [{ constraint: 'C5', item: 'TASK-3', detail: 'x' }] }), /^<div class="sd-bad" role="alert">/);
  assert.equal(page.schedWhyMeta({ at: '2026-11-20T12:00:05Z', ready: 5, elapsedMs: 0.123 }).includes('0.1'), true);
});

test('reasons: a long list keeps its tail under a closed fold; nothing waiting is said in words', () => {
  const high = scheduleOf(snap(Array.from({ length: 9 }, (_item, i) => item(`TASK-${i + 1}`, 'start-build')), { load: { one: 11, five: 9 } }));
  const why = page.schedWhyHtml(high);
  assert.equal(count(why, 'class="sd-skip"'), 9);
  assert.match(why, /<details class="sd-more"><summary><svg data-icon="chev"><\/svg><span class="num">\+3<\/span><\/summary>/, 'six rows, then the rest behind +3, closed');
  assert.equal(count(why.slice(0, why.indexOf('<details')), 'class="sd-skip"'), 6);
  assert.ok(why.includes(`<div class="sd-none">${high.headline}</div>`));
  assert.equal(count(why, 'sd-calc'), 0, 'no score to explain');
});

test('the score\'s parts multiply to the score the solver sent', () => {
  const ctx = { now: NOW, durations: DURATIONS, budget: { fable: { limit: 300, remaining: 60 } }, costPerRun: null };
  const cases = [
    [item('TASK-1', 'start-build', { priority: 'high', readyAt: NOW - 38 * MIN, dependents: 2 }), 'sonnet', 0],
    [item('TASK-2', 'start-build', { priority: 'low', ownerWait: true, readyAt: NOW - 200 * MIN }), 'fable', 0],
    [item('TASK-3', 'start-fix', { dependents: 1 }), 'fable', 1],
    [item('TASK-4', 'task-gate'), null, 0],
  ];
  for (const [it, model, rank] of cases) {
    const scored = scoreOption(it, model, rank, ctx);
    const calc = page.schedCalc({ item: it.id, score: scored.value, reasoning: { factors: scored.parts } });
    // ageMin is rounded to the minute in what the server sends
    assert.ok(Math.abs(calc.product - (scored.value - EPSILON)) < Math.max(0.0005, Math.abs(scored.value) * 0.01), `${it.id}: ${calc.product} against ${scored.value}`);
    const keys = Array.from(calc.parts).filter((part) => part.key).map((part) => part.key);
    assert.deepEqual(keys, ['weight', 'wait', 'chain', 'duration', ...(rank ? ['fallback'] : []), ...(scored.parts.costPenalty > 0 ? ['cost'] : [])]);
  }
  assert.equal(page.schedCalc({ reasoning: { factors: { durationMin: 10, covered: 2 } } }), null, 'a MAIN gate has no weight of its own');
  const why = page.schedWhyHtml(busy);
  const first = busy.suggestions.find((s) => s.action !== 'merge' && s.action !== 'main-gate');
  assert.ok(why.includes(`<h4>${i18n.strings.ar['sched.ui.calc']}<bdi class="en" dir="ltr">${first.item}</bdi></h4>`));
  assert.ok(why.includes(`<span class="f res"><b>${first.score.toFixed(2)}</b></span>`));
  assert.ok(why.includes(`<p class="sd-formula">${busy.formula}</p>`), 'the formula itself, in the server\'s words');
});

const day = (date, decided, matched) => ({ day: date, episodes: decided + 2, decided, matched, rate: decided ? matched / decided : null });
const at = (hour, minute) => new Date(2026, 10, 20, hour, minute).toISOString();
const compare = {
  days: 7, mode: 'suggest', generatedAt: '2026-11-25T18:00:00.000Z', since: '2026-11-21T08:00:00.000Z', cycles: 480, episodes: 164,
  outcomes: { match: 120, modelDiffers: 20, missed: 14, pending: 10 }, matchRate: 0.78,
  violations: { suggestions: 0, actual: 1, list: [{ at: at(18, 22), constraint: 'C2', item: 'TASK-646', detail: 'started at load 10.8', side: 'actual' }] },
  idle: { actualMinutes: 100, suggestedMinutes: 69, reduction: 0.31 }, loadOverHardMinutes: 12, unsuggestedActions: 4,
  daily: [day('2026-11-21', 25, 16), day('2026-11-22', 28, 20), day('2026-11-23', 30, 24), day('2026-11-24', 30, 23), day('2026-11-25', 31, 26)],
  recent: [
    { at: at(19, 31), lastAt: at(19, 34), action: 'start-build', item: 'TASK-652', model: 'sonnet', outcome: 'match', actual: { at: at(19, 31), model: 'sonnet', source: 'agents' }, reason: 'r1' },
    { at: at(18, 55), lastAt: at(18, 58), action: 'start-build', item: 'TASK-649', model: 'opus', outcome: 'modelDiffers', actual: { at: at(18, 59), model: 'fable', source: 'agents' }, reason: 'r2' },
    { at: at(18, 40), lastAt: at(18, 41), action: 'merge', item: 'TASK-648', model: null, outcome: 'missed', actual: null, reason: 'r3' },
    { at: at(18, 22), lastAt: at(18, 25), action: 'task-gate', item: 'TASK-646', model: null, outcome: 'pending', actual: null, reason: 'r4' },
  ],
  targets: { ...TARGETS }, activation: { days: 4.3, ready: false, checks: { days: false, episodes: true, matchRate: true, violations: true } },
};

test('comparison: four numbers against their targets, the daily match with the target line, the days still to come as outlines', () => {
  const view = page.schedCompareHtml(compare);
  assert.equal(count(view, 'class="sd-kpi"'), 4);
  assert.ok(view.includes('<span class="v good"><bdi dir="ltr">78%</bdi><small><bdi dir="ltr">≥70</bdi></small></span>'));
  assert.ok(view.includes('<span class="v good">0</span>'), 'no limit broken by a suggestion');
  assert.ok(view.includes('<span class="v good"><bdi dir="ltr">−31%</bdi></span>'), 'less idle time is a minus');
  assert.ok(view.includes(`<span class="v">12<small>${i18n.strings.ar['sched.cmp.minutes']}</small></span>`));
  assert.ok(view.includes(escHtml(i18n.translate('ar', 'sched.cmp.tipViolations', { n: 1 }))), 'what really ran over a limit is in the tooltip');
  // seven columns: five days on record, two to come
  assert.equal(count(view, '<div class="sd-day"') + count(view, '<div class="sd-day low"') + count(view, '<div class="sd-day todo"'), 7);
  assert.equal(count(view, 'class="sd-day todo"'), 2);
  assert.deepEqual([...view.matchAll(/<span class="l">([\d-]+)<\/span>/g)].map((m) => m[1]), ['11-21', '11-22', '11-23', '11-24', '11-25', '11-26', '11-27']);
  assert.match(view, /<div class="sd-day low" title="[^"]+"><div class="sd-col" style="height:24px"><span>64%<\/span>/, 'a day under the target is amber, and says its number');
  assert.match(view, /<div class="sd-day" title="[^"]+"><div class="sd-col" style="height:32px"><span>84%<\/span>/);
  assert.match(view, /<div class="sd-days" style="--at:0\.7"><div class="tg" aria-hidden="true"><span>70%<\/span><\/div>/);
  assert.equal(page.schedCompareMeta(compare), i18n.translate('ar', 'sched.cmp.period', { day: 5, days: 7 }));
  // a low match and more idle time are not painted green
  const poor = page.schedCompareHtml({ ...compare, matchRate: 0.5, idle: { reduction: -0.05 }, violations: { suggestions: 2, actual: 0, list: [] } });
  assert.ok(poor.includes('<span class="v low"><bdi dir="ltr">50%</bdi>') && poor.includes('<span class="v low"><bdi dir="ltr">+5%</bdi></span>') && poor.includes('<span class="v bad">2</span>'));
});

test('comparison: each suggestion beside what really ran, with the outcome as an icon and in words for a screen reader', () => {
  const view = page.schedCompareHtml(compare);
  const outcomes = i18n.strings.ar['sched.cmp.outcome'];
  assert.equal(count(view, 'class="sd-cmp"'), 4);
  assert.ok(view.includes(`<span class="r ok" role="img" aria-label="${outcomes.match}"><svg data-icon="check"></svg></span>`));
  assert.ok(view.includes(`<span class="r df" role="img" aria-label="${outcomes.modelDiffers}"><svg data-icon="swap"></svg></span>`));
  assert.ok(view.includes(`<span class="r no" role="img" aria-label="${outcomes.missed}"><svg data-icon="x"></svg></span>`));
  assert.ok(view.includes(`<span class="r no" role="img" aria-label="${outcomes.pending}"><svg data-icon="hourglass"></svg></span>`));
  // another model: both marks, the carried-out side in amber, and the delay
  assert.match(view, /<span class="a"><svg data-icon="play"><\/svg><bdi class="en" dir="ltr">TASK-649<\/bdi><i class="mdot m-opus"[^>]*><\/i><\/span><span class="a diff"><svg data-icon="play"><\/svg><bdi class="en" dir="ltr">TASK-649<\/bdi><i class="mdot m-fable"[^>]*><\/i><span class="n">[^<]*4[^<]*<\/span><\/span>/);
  assert.ok(view.includes(`<span class="a"><span class="n">${outcomes.missed}</span></span>`), 'nothing ran: said in words');
  assert.ok(view.includes('<span class="cnt">164</span>'));
  // what broke a limit, and on which side
  assert.ok(view.includes(`<bdi class="en" dir="ltr">C2</bdi><span class="t">TASK-646 · ${i18n.strings.ar['sched.cmp.side'].actual} · `));
  // activation: the server's four checks and the owner's approval, which the page never ticks
  assert.equal(count(view, 'class="sd-gt ok"'), 3);
  assert.equal(count(view, 'class="sd-gt wait"'), 2);
  assert.ok(view.includes('<span class="v">4.3 / 7</span>') && view.includes('<span class="v">164 / 150</span>'));
  assert.match(view, new RegExp(`<div class="sd-gt wait" title="[^"]+"><svg data-icon="circle"></svg><span>${i18n.strings.ar['sched.cmp.gOwner']}</span></div>`));
  assert.equal(count(view, '<button'), 0, 'nothing to press: activation is the owner\'s decision elsewhere');
});

test('comparison: an empty record draws dashes, seven outlines and a line saying so; long lists fold', () => {
  const empty = page.schedCompareHtml({ days: 7, generatedAt: '2026-11-20T18:31:27.241Z', since: null, cycles: 0, episodes: 0, outcomes: {}, matchRate: null, violations: { suggestions: 0, actual: 0, list: [] }, idle: { reduction: null }, loadOverHardMinutes: 0, daily: [], recent: [], targets: { ...TARGETS }, activation: { days: 0, ready: false, checks: { days: false, episodes: false, matchRate: false, violations: true } } });
  assert.equal(count(empty, '<span class="v na">'), 2, 'match and idle time have no number yet');
  assert.equal(count(empty, 'class="sd-day todo"'), 7);
  assert.match(empty, /<span class="l">11-20<\/span>/);
  assert.ok(empty.includes(`<div class="sd-none">${i18n.strings.ar['sched.cmp.empty']}</div>`));
  assert.equal(count(empty, 'class="sd-gt ok"'), 1);
  const days = page.schedDays([day('2026-11-28', 4, 3), day('2026-11-29', 0, 0)], 7, '');
  assert.deepEqual(Array.from(days, (d) => `${d.day}${d.todo ? '?' : ''}`), ['2026-11-28', '2026-11-29', '2026-11-30?', '2026-12-01?', '2026-12-02?', '2026-12-03?', '2026-12-04?']);
  assert.match(page.schedCompareHtml({ ...compare, daily: [day('2026-11-29', 0, 0)] }), /<div class="sd-col" style="height:2px"><span>—<\/span>/, 'a day with nothing decided has no rate');
  const long = page.schedCompareHtml({ ...compare, recent: Array.from({ length: 20 }, (_row, i) => ({ ...compare.recent[0], item: `TASK-${i}` })) });
  assert.match(long, /<details class="sd-more"><summary><svg data-icon="chev"><\/svg><span class="num">\+14<\/span><\/summary>/);
});

test('the scheduler\'s words come from the dictionary in both languages; a suggestion stays "the same" until its content changes', () => {
  const english = builders('en');
  const plain = { ...busy, headline: 'h', formula: 'f', suggestions: busy.suggestions.map((s) => ({ ...s, reason: 'because' })), deferred: busy.deferred.map((d) => ({ ...d, reason: 'later' })) };
  const markup = english.schedRowHtml(plain, plain.at) + english.schedWhyHtml(plain) + english.schedWhyMeta(plain) + english.schedCompareHtml(compare) + english.schedCompareMeta(compare);
  assert.equal(ARABIC_LETTER.test(markup), false, 'no Arabic in the English page');
  assert.match(english.schedRowHtml(plain, plain.at), /<span class="sg-to" aria-hidden="true">→<\/span>/, 'the arrow follows the reading direction');
  assert.equal(/[٠-٩۰-۹]/.test(page.schedRowHtml(busy, busy.at) + page.schedWhyHtml(busy) + page.schedCompareHtml(compare)), false, 'Western digits only');
  assert.equal(page.schedSignature(busy), page.schedSignature({ ...busy, at: 'later', constraints: {} }));
  assert.notEqual(page.schedSignature(busy), page.schedSignature({ ...busy, suggestions: busy.suggestions.slice(1) }));
  assert.match(html, /if \(seen !== schedSeen \|\| !schedSince\) \{ schedSeen = seen; schedSince = body\.at; \}/, 'the age on the row restarts only when the suggestion changes');
});
