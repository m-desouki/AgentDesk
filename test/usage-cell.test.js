// The one usage cell of the health strip: what this project has used in all, the subscription's tokens and, with a Console key, its
// dollars. Whole at every width, the strip's rows filled, nothing taken from the other cells, and a click opens the usage panel.
const test = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, openPage } = require('./support/browser-page');
const i18n = require('../plugin/monitor/i18n');
const fs = require('fs');
const path = require('path');
const spend = require('../plugin/monitor/lib/credit-spend');
const { tmpDir } = require('./helpers');

const CELL = `document.querySelector('#hcells .hc[data-jump="usage-sec"]')`;
const counts = (n) => ({ input: n, output: 2 * n, cacheWrite: 3 * n, cacheRead: 100 * n, total: 106 * n, messages: 1 });
// n: the tokens (null: no usage file); usd: what the key has spent (undefined: no key and nothing spent); halves: work on credit is on.
const DRAW = ({ n, usd, ends = false, halves = false }) => `(() => {
  lastState.usage = ${n === null ? 'null' : `{ activatedAt: new Date(2026, 10, 19, 12).toISOString(), models: [{ model: 'claude-sonnet-5', today: ${JSON.stringify(counts(1))}, week: ${JSON.stringify(counts(2))}, all: ${JSON.stringify(counts(n || 0))} }], totals: { today: ${JSON.stringify(counts(1))}, week: ${JSON.stringify(counts(2))}, all: ${JSON.stringify(counts(n || 0))} } }`};
  credit = ${usd === undefined && !halves ? 'null' : `{ enabled: ${halves}, isReady: ${halves}, atOnce: 3, key: { saved: ${usd !== undefined}, mode: 'keychain' }, runs: [], spentUsd: ${usd ?? 0}, since: new Date(2026, 11, 3, 12).toISOString() }`};
  schedData = ${ends ? "{ eta: { minutes: 48, at: new Date(Date.now() + 2880000).toISOString(), confidence: { level: 2, samples: 4 }, stages: [], lo: 30, hi: 60 } }" : 'null'};
  renderHealth(); renderUsage();
})()`;
const FIGURES = `[...${CELL}.querySelectorAll('.fig')].map((f) => [f.classList.contains('fig-key') ? 'key' : 'bot', f.querySelector('.num, .ox-dash').textContent])`;
// The page's own reads of the state, the schedule and the credit would put the server's answer back between a drawing and a measuring, so
// what is measured goes in the same evaluation.
const drawn = (run, state, then) => run(`[${DRAW(state)}, ${then}][1]`);
const read = `[${CELL}.title, ${CELL}.getAttribute('aria-label')]`;
const CHECK = `(() => {
  const strip = document.getElementById('hcells').getBoundingClientRect(), cell = ${CELL}, outer = cell.getBoundingClientRect();
  const label = cell.querySelector('.kt'), value = cell.querySelector('.v'), cells = [...document.querySelectorAll('#hcells .hc')].map((c) => c.getBoundingClientRect());
  const rows = new Map(); for (const r of cells) rows.set(Math.round(r.top), (rows.get(Math.round(r.top)) || 0) + r.width);
  const out = [...value.querySelectorAll('.fig > *')].map((el) => el.getBoundingClientRect()).filter((r) => !r.width || r.left < outer.left || r.right > outer.right).length;
  return { cells: cells.length, cut: [label, value].filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.className), out,
    holes: [...rows.values()].filter((w) => Math.abs(w - strip.width) > 3).length };
})()`;
// How far each of the other cells is cut, values and labels.
const OTHERS = `[...document.querySelectorAll('#hcells .hc:not([data-jump="usage-sec"]) .v, #hcells .hc:not([data-jump="usage-sec"]) .kt')].map((el) => Math.max(0, el.scrollWidth - el.clientWidth))`;
const NARROWEST = `Math.min(...[...document.querySelectorAll('#hcells .hc:not([data-jump="usage-sec"])')].map((c) => c.getBoundingClientRect().width))`;
const STRIP = "document.getElementById('hcells').getBoundingClientRect().width";
// The labels as a wider Arabic font draws them (the Linux font of the test machines is about a tenth wider than a Mac's; this is a quarter).
const WIDEN = `(() => { const style = document.head.appendChild(document.createElement('style')); style.id = 'wide-labels';
  style.textContent = '.hc .k { font-size: ' + 1.25 * parseFloat(getComputedStyle(document.querySelector('#hcells .hc .k')).fontSize) + 'px !important; }'; })()`;
const WIDTHS = [320, 340, 360, 390, 440, 441, 480, 520, 570, 700, 701, 768, 999, 1000, 1400];

test('what the project has spent from its key in all: every month and every run, and since when', { skip: process.platform === 'win32' && 'no credit on Windows: its record needs file owners' }, () => {
  const root = tmpDir(); const env = { AGENTDESK_HOME: tmpDir() };
  const file = spend.creditFile(root, env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const read = (now) => { const { spentUsd, since, monthUsd } = spend.readCredit(root, env, now); return [spentUsd, since, monthUsd]; };
  assert.deepEqual(read(Date.parse('2026-12-24T10:00:00Z')), [0, '', 0], 'no record');
  spend.changeCredit(root, { enabled: true, capUsd: 20 }, env, Date.parse('2026-11-02T10:00:00Z'));
  const run = (id, at, usd) => { spend.reserve(root, { id, task: `TASK-${id}`, model: 'sonnet', reserveUsd: 1.08, agreedUsd: 20 }, env, Date.parse(at)); spend.settle(root, id, { spentUsd: usd, basis: 'reported', outcome: 'done' }, env, Date.parse(at)); };
  run('1', '2026-11-03T10:00:00Z', 0.5);
  run('2', '2026-12-05T10:00:00Z', 0.25);
  assert.deepEqual(read(Date.parse('2026-12-24T10:00:00Z')), [0.75, '2026-11-03T10:00:00.000Z', 0.25], 'the month is not the whole');
  // a record from before `since`, its old runs already sums of months
  const old = JSON.parse(fs.readFileSync(file, 'utf8')); delete old.since; old.months = { '2026-08': 2 };
  fs.writeFileSync(file, JSON.stringify(old));
  assert.deepEqual(read(Date.parse('2026-12-24T10:00:00Z')), [2.75, '2026-08-01T00:00:00.000Z', 0.25]);
});

for (const language of ['ar', 'en']) {
  test(`the usage cell: its figures, their words, every width, nothing taken from the others, and the panel (${language})`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const { run, size, load, eventually } = await openPage(t, { language });
    await load();
    await eventually('!!credit', 'the first answer about the credit, which the drawings build on');
    const words = i18n.translate(language, 'ops');
    assert.equal(words.usage, { ar: 'الاستهلاك', en: 'Usage' }[language]);
    const tx = (name, vars) => i18n.translate(language, name, vars);
    assert.deepEqual(await drawn(run, { n: null }, FIGURES), [['bot', '—']], 'no usage yet, no key');
    const [figures, [none]] = await drawn(run, { n: 0, usd: 0 }, `[${FIGURES}, ${read}]`);
    assert.deepEqual(figures, [['bot', '—'], ['key', '$0.00']], 'a key, nothing spent');
    assert.ok(none.includes(tx('ops.usageKeyNone')));
    assert.deepEqual(await drawn(run, { n: 1234567 }, FIGURES), [['bot', '7.4M']], 'no empty half without a key');
    const [both, [tip, spoken]] = await drawn(run, { n: 1234567, usd: 0.96 }, `[${FIGURES}, ${read}]`);
    assert.deepEqual(both, [['bot', '7.4M'], ['key', '$0.96']]);
    const lines = [tx('ops.usageTip', { n: '7,407,402', date: '\u206819/11/2026\u2069' }), tx('ops.usageKeyTip', { usd: '\u2068$0.96\u2069', date: '\u206803/12/2026\u2069' })];
    assert.equal(tip, lines.join('\n'));
    assert.match(tip, { ar: /هذا المشروع/, en: /this project/i }[language], 'whose numbers they are');
    assert.equal(spoken, `${words.usage}: ${lines.join(' · ')}`);
    assert.deepEqual(await run('[shortUsd(99.99), shortUsd(123.45), shortUsd(1234)]'), ['$99.99', '$123', '$1.2K']);
    for (const font of ['system', 'wide']) {
      for (const halves of [false, true]) {
        for (const ends of [false, true]) {
          for (const width of WIDTHS) {
            const at = `${font} labels, halves ${halves}, ends ${ends}, ${width}px`;
            await size(width, 900);
            // without the key first: the key may cut no other cell any further
            const before = await drawn(run, { n: 987654321, ends, halves }, `[${font === 'wide' ? WIDEN : 0}, ${OTHERS}][1]`);
            const [found, others, narrowest, strip] = await drawn(run, { n: 987654321, usd: 99.99, ends, halves }, `[${CHECK}, ${OTHERS}, ${NARROWEST}, ${STRIP}]`);
            assert.deepEqual([found.cells, found.cut, found.out, found.holes], [ends ? 6 : 5, [], 0, 0], at);
            // In one row the others keep at least the column they had beside the two token cells this one replaced: a seventh of the strip,
            // a sixth with nothing running. Below that the rows are laid out anew, and nothing there may be cut that was not.
            if (width > 440) assert.ok(narrowest >= strip / (ends ? 7 : 6) - 1, at);
            else if (font === 'system') assert.deepEqual(others.filter((by, i) => by > before[i]), [], `${at}: ${before} then ${others}`);
            if (font === 'wide') await run("$('wide-labels').remove()");
          }
        }
      }
    }
    await size(570, 900);
    const [, opened] = await drawn(run, { n: 5, usd: 0.96 }, `[${CELL}.click(), [document.body.dataset.tab, document.getElementById('usage-sec').classList.contains('collapsed'), !!document.querySelector('.usage-table'), document.querySelectorAll('[data-usage-period]').length]]`);
    assert.deepEqual(opened, ['team', false, true, 3], 'the usage panel, open, with today, the week and all time');
  });
}
