// «Recent changes»: lines the program wrote by itself fold into one row (TASK-613). The page's own code runs here, with a small stand-in page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const i18n = require('../plugin/monitor/i18n');

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const between = (from, to) => { const at = html.indexOf(from); const end = html.indexOf(to, at); assert.ok(at >= 0 && end > at, `${from} is in the page`); return html.slice(at, end); };
const code = between('const CHANGES_SHOWN = 6', '// ---- Gates: /api/gates');

const line = (id, extra = {}) => ({ id, at: '2026-12-29T10:00:00.000Z', kind: 'info', ref: '', text: `text-${id}`, ...extra });
const auto = (id, extra = {}) => line(id, { routine: true, ...extra });

const pageWith = (state, saved = {}) => {
  const elements = {};
  const listeners = {};
  const context = {
    lastState: state, saved,
    store: { get: (k) => saved[k] ?? null, set: (k, v) => { saved[k] = v; } },
    $: (id) => (elements[id] ||= { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } }),
    setHtml: (id, value) => { context.$(id).html = value; },
    drawnHtml: new Map(),
    keepingFocus: (box, draw) => draw(),
    document: { addEventListener: (type, fn) => { listeners[type] = fn; } },
    WIDE_WALL: () => false,
    esc: (v) => String(v), num: (v) => `<b>${v}</b>`, ico: (name) => `<i-${name}>`, clock24: () => '10:00', lineDir: () => '', cutLine: (v) => v,
    plainFeedText: (v) => v, feedRefLabel: (v) => v, tx: (key, vars) => i18n.translate('ar', key, vars), txn: (key, count) => i18n.plural('ar', key, count),
  };
  vm.createContext(context);
  vm.runInContext(`${code}; this.foldChanges = foldChanges; this.renderChanges = renderChanges;`, context);
  context.renderChanges(state);
  const on = (selector, dataset = {}) => ({ closest: (s) => (s === selector ? { dataset } : null), matches: (s) => s === selector, dataset });
  return {
    context, saved,
    html: () => elements.changes.html,
    pressed: () => elements['changes-important'].attrs['aria-pressed'],
    shown: () => [...elements.changes.html.matchAll(/text-(\w+)/g)].map((m) => m[1]),
    click: (selector, dataset) => listeners.click({ target: on(selector, dataset) }),
    key: (key, selector, dataset) => listeners.keydown({ key, target: on(selector, dataset), preventDefault: () => {} }),
  };
};

const feed = [line('top'), auto('a1'), auto('a2'), auto('done', { kind: 'done' }), auto('b1'), line('mine'), auto('warn', { kind: 'warn' }), auto('c1'), auto('c2'), auto('c3'), line('need', { kind: 'need' })];

test('runs of two or more automatic news lines fold; results, warnings, questions, the coordinator\u2019s lines and a lone line stay', () => {
  const rows = JSON.parse(JSON.stringify(pageWith({ feed }).context.foldChanges(feed, true)));
  assert.deepEqual(rows.map((r) => (r.line ? r.line.id : r.lines.map((f) => f.id))), ['top', ['a1', 'a2'], 'done', 'b1', 'mine', 'warn', ['c1', 'c2', 'c3'], 'need']);
});

test('the panel shows one grey row per run, counts rows after folding, and a click or a key opens and closes it', () => {
  const page = pageWith({ feed });
  assert.equal(page.pressed(), 'true', 'on unless turned off');
  assert.deepEqual(page.shown(), ['top', 'done', 'b1', 'mine', 'warn'], 'six rows: five lines and one folded run');
  assert.match(page.html(), /data-fold="a2"[^>]*aria-expanded="false"/);
  assert.ok(page.html().includes('سطران آليان (فحوص في الخلفية ومتابعة)'));
  page.click('[data-fold]', { fold: 'a2' });
  assert.deepEqual(page.shown().slice(0, 4), ['top', 'a1', 'a2', 'done']);
  assert.match(page.html(), /data-fold="a2"[^>]*aria-expanded="true"/);
  // a new automatic line joins the run at its top: it stays open
  page.context.renderChanges({ feed: [feed[0], auto('a0'), ...feed.slice(1)] });
  assert.deepEqual(page.shown().slice(0, 4), ['top', 'a0', 'a1', 'a2']);
  page.key('Enter', '[data-fold]', { fold: 'a2' });
  assert.deepEqual(page.shown(), ['top', 'done', 'b1', 'mine', 'warn']);
});

test('«Important only» off lists every line as it is, and the choice is remembered', () => {
  const page = pageWith({ feed });
  page.click('#changes-important');
  assert.equal(page.pressed(), 'false');
  assert.deepEqual(page.shown(), ['top', 'a1', 'a2', 'done', 'b1', 'mine']);
  assert.doesNotMatch(page.html(), /data-fold/);
  assert.equal(page.saved['monitor-changes-important'], 'off');
  assert.equal(pageWith({ feed }, page.saved).pressed(), 'false', 'after a reload');
  page.click('#changes-important');
  assert.equal(page.saved['monitor-changes-important'], 'on');
  assert.match(page.html(), /data-fold="a2"/);
});

test('the count in Arabic and English', () => {
  assert.equal(i18n.plural('ar', 'ops.autoLines', 6), '6 أسطر آلية (فحوص في الخلفية ومتابعة)');
  assert.equal(i18n.plural('en', 'ops.autoLines', 2), '2 automatic lines (background checks and follow-up)');
});

test('the server marks a line for folding only when its writer called it routine; an older line that only says «auto» is never folded', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'server.js'), 'utf8');
  const at = server.indexOf('const shapeFeed = ');
  const shape = vm.runInNewContext(`${server.slice(at, server.indexOf('const readFeed = ', at))}; shapeFeed`, { FEED_KINDS: new Set(['info', 'done', 'warn', 'need']) });
  const read = (extra) => shape(line('x', extra)).routine;
  assert.equal(read({ auto: true, routine: true }), true);
  assert.equal(read({ auto: true }), undefined, 'a health alert written before the flag');
  assert.equal(read({}), undefined);
});
