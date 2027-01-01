// The icons of the operations table have no key row above it (TASK-726): each says its own meaning, in a tooltip and to a screen reader,
// and the rows stand newest first.
const test = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, TEST_MS, openPage } = require('./support/browser-page');
const i18n = require('../plugin/monitor/i18n');

const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
const agent = (id, model, extra = {}) => ({ id, model, startedAt: ago(5), ...extra });
const row = (n, over) => ({ id: `TASK-${n}`, title: `Task ${n}`, state: 'wait', step: 1, local: true, since: ago(n), ...over });
const ROWS = [
  row(1, { state: 'run', agent: agent('a1', 'claude-fable-5', { credit: true }) }),
  row(2, { state: 'run', agent: agent('a2', 'claude-opus-5') }),
  row(3, { state: 'run', agent: agent('a3', 'claude-sonnet-5') }),
  row(4, { state: 'run', agent: agent('a4', 'claude-haiku-5') }),
  row(5, { state: 'run', step: 2, gate: true, lane: 'full' }),
  row(6, { state: 'run', step: 2, gate: true, lane: 'fast' }),
  row(7, { recordedWait: { on: 'review' } }),
  row(8, { waitingOn: 'TASK-9' }),
  row(9, { step: 2 }),
  row(10, { stopped: true }),
  row(11, { handedAt: ago(3) }),
  { ...row(12, { state: 'done', step: 2 }), credit: { id: 'r1', outcome: 'done', review: 'waits', at: ago(80), endedAt: ago(40), spentUsd: 1.2, model: 'claude-sonnet-5' } },
];
const SIGNS = { 'TASK-7': 'eye', 'TASK-8': 'hourglass', 'TASK-9': 'checkCheck', 'TASK-10': 'pause', 'TASK-11': 'send' };

for (const language of ['ar', 'en']) {
  test(`every icon of the operations table says its meaning on hover and to a screen reader, with no key row above it (${language})`, { skip: SKIP, timeout: TEST_MS }, async (t) => {
    const page = await openPage(t, { language, net: false });
    await page.load();
    await page.size(708, 866);
    const { run } = page;
    await run(`(() => { const real = window.fetch; window.fetch = (url, options) => (/api\\/(state|gates|credit)/.test(url) ? new Promise(() => {}) : real(url, options));
      clearTimeout(pollTimer); clearTimeout(gatesTimer); clearTimeout(creditTimer); creditTurn += 1;
      render({ ...rawState, pipeline: { rows: ${JSON.stringify(ROWS)}, loose: [{ id: 'side1', status: 'stopped', note: 'side work', startedAt: '${ago(9)}', endedAt: '${ago(1)}', keepMs: 600000 }] } }); })()`);
    const icons = await run(`[...document.querySelectorAll('#now .ox-st, #now .mdot, #now .cr-mark, #now .lane.only')].map((el) => ({ of: el.closest('[data-item]')?.dataset.item || 'side', cls: el.className, title: el.title, label: el.getAttribute('aria-label'), role: el.getAttribute('role') }))`);
    assert.ok(icons.length > ROWS.length, JSON.stringify(icons));
    for (const icon of icons) {
      assert.ok(icon.title && icon.label && icon.role === 'img', JSON.stringify(icon));
    }
    assert.deepEqual(icons.filter((icon) => icon.cls.startsWith('mdot')).map((icon) => icon.title).sort(), ['Fable', 'Haiku', 'Opus', 'Sonnet']);
    assert.equal(icons.filter((icon) => icon.cls.startsWith('lane')).length, 2, 'full and fast');
    assert.ok(icons.some((icon) => icon.of === 'TASK-1' && icon.cls === 'cr-mark'), 'the key');
    const drawn = await run(`Object.fromEntries(Object.entries(${JSON.stringify(SIGNS)}).map(([id, name]) => [id, document.querySelector('#now [data-item="' + id + '"] > .ox-st').innerHTML === Object.assign(document.createElement('span'), { innerHTML: ico(name) }).innerHTML]))`);
    assert.deepEqual(drawn, Object.fromEntries(Object.keys(SIGNS).map((id) => [id, true])));
    assert.equal(icons.find((icon) => icon.of === 'TASK-10' && icon.cls.startsWith('ox-st')).title, i18n.translate(language, 'pipe.stopped'));
    // a finished run's row has a name of its own, so the key's words are in it
    assert.ok((await run(`document.querySelector('#now [data-item="TASK-12"]').getAttribute('aria-label')`)).includes(i18n.translate(language, 'credit.markEnded')));
    assert.equal(await run("getComputedStyle(document.querySelector('#now .mdot')).width"), '11px');
    assert.equal(await run("document.querySelectorAll('#icon-legend, .ilegend, #now-sec > .ph .mdot').length"), 0);
    const order = await run("[...document.querySelectorAll('#now .ox-ops > .ox-tr[data-item]')].map((el) => el.dataset.item)");
    assert.deepEqual(order, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => `TASK-${n}`), 'newest first, running before waiting before ended');
  });
}
