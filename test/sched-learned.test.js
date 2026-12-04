// The scheduler drawer tab «what it learned» (scheduler learning, phase 3): the view the server builds
// (lib/scheduler/learn/view.js) and the page builders between the sched-logic markers in index.html, run without a browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const i18n = require('../plugin/monitor/i18n');
const view = require('../plugin/monitor/lib/scheduler/learn/view');
const { CLASS_MODELS, FABLE_CLASSES } = require('../plugin/monitor/lib/scheduler/rules');

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const between = (begin, end) => { const from = html.indexOf(begin); const to = html.indexOf(end, from); assert.ok(from > 0 && to > from, `${begin} … ${end}`); return html.slice(from + begin.length, to); };
const escHtml = (text) => String(text ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const builders = (language = 'ar') => vm.runInNewContext(
  `const MODEL_NAME =${between('const MODEL_NAME =', 'const modelBadge')}\n${between('/* sched-logic:begin */', '/* sched-logic:end */')}; ({ schedLearnedHtml, schedLearnedMeta })`,
  { esc: escHtml, ico: (name) => `<svg data-icon="${name}"></svg>`, num: (value) => `<span class="num">${value}</span>`, tx: (key, vars) => i18n.translate(language, key, vars), RTL: language === 'ar' },
);
const ARABIC_LETTER = /[؀-ۿ]/;
const NOW = Date.parse('2026-11-28T16:00:00Z');

const STORE = {
  learnedAt: '2026-11-28T15:19:15.150Z',
  shadowStartedAt: '2026-11-20T19:44:38.348Z',
  durations: {
    gateFull: { value: 13, prior: 9.6, n: 45, trusted: true, confidence: 'high', applied: 13 },
    'build|sonnet': { value: 5.1, prior: 2.8, n: 305, trusted: true, confidence: 'high', applied: null, clamped: 'cap', drift: ['prior'] },
    'build|opus|big': { value: 9.1, prior: 14.7, n: 92, trusted: true, confidence: 'high', applied: 10.3 },
    'build|haiku|design': { value: 1.5, prior: 1.5, n: 1, trusted: false, confidence: 'low', applied: null },
    'review|haiku': { value: 1.5, prior: 1.5, n: 0, trusted: false, confidence: 'low', applied: null },
  },
  impact: {
    'agent|opus': { mean: 1.9, sd: 0.13, upper: 2.07, prior: 1, n: 869, trusted: true, confidence: 'high', applied: 1.3, clamped: 'bound' },
    gateFast: { mean: 9.4, sd: 0.4, upper: 9.8, prior: 2, n: 143, trusted: true, confidence: 'medium', applied: 2.6 },
    'agent|haiku': { mean: 1, sd: 0.7, upper: 1.7, prior: 1, n: 0, trusted: false, confidence: 'low', applied: null },
  },
  success: {
    opus: { mean: 0.51, n: 77, trusted: true, confidence: 'high', applied: null, drift: ['week'] },
    'opus|big': { mean: 0.53, n: 58, trusted: true, confidence: 'high', applied: 0.53 },
    'sonnet|design': { mean: 0.67, n: 25, trusted: true, confidence: 'high', applied: 0.67 },
    'fable|design': { mean: 0.26, n: 35, trusted: true, confidence: 'high', applied: 0.5 },
  },
  control: {},
  meta: { load: { b0: 1.33, samples: 7549, days: 7.9 } },
};
const CFG = { loadStart: 8.5, loadHard: 10, maxGates: 4, batchMax: 3, maxHeavy: 3 };
const COMPARED = {
  mode: 'shadow', applied: false, differs: true,
  fixed: [{ rank: 1, action: 'start-build', item: 'TASK-651', model: 'opus' }, { rank: 2, action: 'start-build', item: 'TASK-653', model: 'sonnet' }, { rank: 3, action: 'merge', item: 'TASK-9', model: null }],
  learned: [{ rank: 1, action: 'start-build', item: 'TASK-653', model: 'sonnet' }, { rank: 2, action: 'start-build', item: 'TASK-651', model: 'sonnet' }, { rank: 3, action: 'main-gate', item: 'MAIN', model: null }],
};
const build = (extra = {}) => view.learnedView({ store: STORE, status: { mode: 'shadow', effectiveMode: 'shadow', hours: 188, shadowHours: 24, ready: true }, compared: COMPARED, cfg: CFG, now: NOW, ...extra });

test('the view: durations with data only, model level before classes, gates last; drift and clamps carried; counts add up', () => {
  const v = build();
  assert.deepEqual(v.durations.map((r) => r.key), ['build|haiku|design', 'build|sonnet', 'build|opus|big', 'gateFull'], 'builds by model, a model before its classes');
  assert.equal(v.durations.at(-1).key, 'gateFull', 'gates last');
  assert.equal(v.durations.some((r) => r.key === 'review|haiku'), false, 'no row without data');
  const sonnet = v.durations.find((r) => r.key === 'build|sonnet');
  assert.deepEqual([sonnet.applied, sonnet.drift, sonnet.clamped, sonnet.kind, sonnet.model, sonnet.cls], [null, ['prior'], 'cap', 'build', 'sonnet', null]);
  assert.deepEqual(v.impact.map((r) => r.key), ['gateFast', 'agent|opus'], 'no activity row without samples');
  assert.deepEqual(v.drift.map((d) => d.param).sort(), ['durations.build|sonnet', 'success.opus']);
  assert.equal(v.totals.drift, 2);
  assert.equal(v.totals.params, 10, 'every value with data (the n = 0 one is left out)');
  assert.equal(v.totals.applied, 7);
  assert.equal(v.loadBase, 1.33);
});

test('the view: success grid locks every model a class does not allow, so Fable never shows outside its classes', () => {
  const v = build();
  for (const row of v.success.rows) for (const c of row.cells) assert.equal(c.allowed, CLASS_MODELS[row.cls].includes(c.model), `${row.cls} ${c.model}`);
  for (const row of v.success.rows) if (!FABLE_CLASSES.includes(row.cls)) assert.equal(row.cells.find((c) => c.model === 'fable').allowed, false, row.cls);
  const design = v.success.rows.find((r) => r.cls === 'design');
  assert.deepEqual([design.cells.find((c) => c.model === 'sonnet').allowed, design.cells.find((c) => c.model === 'fable').n], [false, 35], 'data outside the allowed models is kept but locked');
  assert.equal(v.success.byModel.opus.mean, 0.51);
});

test('the view: the effect on the current suggestion names model changes, rank moves, added and dropped items, at most three', () => {
  const effect = view.effectOf(COMPARED);
  assert.equal(effect.length, 3);
  assert.deepEqual(effect[0], { kind: 'rank', action: 'start-build', item: 'TASK-653', from: 2, to: 1 });
  assert.deepEqual(effect[1], { kind: 'model', action: 'start-build', item: 'TASK-651', from: 'opus', to: 'sonnet' });
  assert.deepEqual(effect[2], { kind: 'added', action: 'main-gate', item: 'MAIN', model: null, rank: 3 });
  assert.deepEqual(view.effectOf({ fixed: [{ rank: 1, action: 'merge', item: 'TASK-9' }], learned: [] }), [{ kind: 'dropped', action: 'merge', item: 'TASK-9', model: null }]);
  assert.deepEqual(view.effectOf(null), []);
  assert.deepEqual(view.effectOf({ fixed: COMPARED.fixed, learned: COMPARED.fixed }), [], 'the same plan: no effect');
});

test('the view: shadow summary, weights on their ranges at the prior, load through the day only after seven days, fixed rules from the config', () => {
  assert.deepEqual(view.shadowSummary([{ learned: { differs: true, violations: 0 } }, { learned: { differs: false, violations: 1 } }, {}]), { cycles: 2, differs: 1, violations: 1 });
  for (const w of build().weights) assert.ok(w.lo <= w.prior && w.prior <= w.hi && w.value === w.prior && !w.learned, w.key);
  const day = (d, h, one) => ({ at: `2026-11-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00Z`, one });
  const short = view.timeOfDay([day(20, 10, 2), day(20, 10, 4), day(21, 11, 6)]);
  assert.deepEqual([short.days, short.ready, short.hours[10], short.hours[11], short.hours[0]], [2, false, 3, 6, null]);
  assert.equal(view.timeOfDay([1, 2, 3, 4, 5, 6, 7].map((d) => day(20 + d, 3, 1))).ready, true);
  assert.equal(view.timeOfDay([day(20, 23, 5)], { tzOffsetMin: -120 }).hours[1], 5, 'hours are local: 23:00Z is 01:00 in Cairo');
  const rules = build().rules;
  assert.deepEqual(rules.filter((r) => r.value !== null).map((r) => `${r.key}=${r.value}`), ['loadStart=8.5', 'loadHard=10', 'maxGates=4', 'batchMax=3', 'maxHeavy=3']);
  assert.equal(rules.length, 9);
});

test('the view: an empty store (nothing learned, after a reset) still gives a complete, empty view', () => {
  const v = view.learnedView({ store: { durations: {}, impact: {}, success: {}, control: { resetAt: '2026-11-28T10:00:00Z' } }, cfg: CFG, now: NOW });
  assert.deepEqual([v.durations.length, v.impact.length, v.drift.length, v.totals.params, v.effect.length, v.resetAt], [0, 0, 0, 0, 0, '2026-11-28T10:00:00Z']);
  const page = builders();
  const markup = page.schedLearnedHtml(JSON.parse(JSON.stringify(v)));
  assert.match(markup, /data-learn-act="freeze"/);
  assert.equal(page.schedLearnedMeta(v), i18n.translate('ar', 'sched.lrn.never'));
});

test('the page: status chip, drift line, effect lines, the sections in the mockup order, the thin cells and fixed rules in closed folds', () => {
  const page = builders();
  const v = JSON.parse(JSON.stringify(build()));
  const markup = page.schedLearnedHtml(v);
  assert.match(markup, /class="sl-pill sh"/, 'shadow chip');
  assert.match(markup, new RegExp(i18n.translate('ar', 'sched.lrn.mode').shadow));
  assert.match(markup, /class="sl-drift" role="note"/);
  assert.equal(markup.split('class="sl-eff"').length - 1, 3);
  const order = ['sl-pill', 'sl-drift', 'sched.lrn.effect', 'sl-dur', 'sl-ld', 'sl-grid', 'sl-wt', 'sl-tod', 'sl-fold', 'data-learn-act'].map((piece) => markup.indexOf(piece === 'sched.lrn.effect' ? i18n.translate('ar', 'sched.lrn.effect') : piece));
  assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), `sections in order: ${order}`);
  assert.equal(/<details[^>]*\sopen/.test(markup), false, 'every fold is closed');
  const thin = markup.slice(markup.indexOf('<details class="sd-more">'), markup.indexOf('</details>'));
  assert.match(thin, /Haiku/, 'the class rows sit in the fold');
  assert.match(thin, new RegExp(i18n.translate('ar', 'sched.lrn.cls').big), 'trusted class rows too');
  const table = markup.slice(markup.indexOf('sl-dur'), markup.indexOf('<details class="sd-more">'));
  assert.equal(table.includes(i18n.translate('ar', 'sched.lrn.cls').big), false, 'the main table holds model-level rows and the gates only');
  const sonnetRow = table.slice(table.indexOf('class="sl-tr drift"'), table.indexOf('</div>', table.indexOf('class="sl-tr drift"')));
  assert.match(sonnetRow, /<span class="sl-v num"><svg data-icon="alert"><\/svg>2\.8<\/span>/, 'a drifted row shows the prior in use');
  assert.match(sonnetRow, /title="[^"]*5\.1/, 'the learned value is only in the tooltip');
  assert.equal(markup.includes('<span class="sl-d num">0</span>'), false, 'no weekly change before the weights are learned');
  assert.equal(markup.split('class="sl-sc lk"').length - 1 > 0, true, 'locked cells');
  assert.match(markup, /data-learn-act="freeze"/);
  assert.match(markup, /data-learn-act="reset"/);
  assert.equal(page.schedLearnedHtml({ ...v, frozen: { at: v.at, reason: 'x' } }).includes('data-learn-act="unfreeze"'), true, 'a frozen store offers unfreeze');
  assert.match(page.schedLearnedHtml({ ...v, frozen: { at: v.at } }), /class="sl-pill fz"/);
  assert.equal(page.schedLearnedHtml({ ...v, drift: [], totals: { ...v.totals, drift: 0 } }).includes('sl-drift'), false, 'no drift: no line');
});

test('the page: nothing shown twice, Western digits only, both languages, text escaped', () => {
  const v = JSON.parse(JSON.stringify(build()));
  const ar = builders('ar').schedLearnedHtml(v);
  const en = builders('en').schedLearnedHtml(v);
  assert.equal(/[٠-٩۰-۹]/.test(ar), false);
  assert.equal(ARABIC_LETTER.test(en), false, 'no Arabic in the English page');
  assert.equal(ar.split(i18n.translate('ar', 'sched.lrn.mode').shadow).length - 1, 1, 'the mode once');
  assert.equal(ar.includes(i18n.translate('ar', 'sched.lrn.meta', { time: '' }).slice(0, 8)), false, 'the last update lives in the drawer head only');
  assert.match(ar, />7,976</, 'thousands with a Western separator');
  const evil = builders().schedLearnedHtml({ ...v, effect: [{ kind: 'added', action: 'start-build', item: '<img src=x>', model: null }] });
  assert.equal(evil.includes('<img src=x>'), false);
});
