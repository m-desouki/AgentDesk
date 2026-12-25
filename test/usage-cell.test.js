// The line at the top of the page: what this project has used in all, the subscription's tokens and, with a Console key, its dollars, and
// beside them the stop while work runs on the credit. Whole at every width, and a click opens the usage panel.
const test = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, openPage } = require('./support/browser-page');
const i18n = require('../plugin/monitor/i18n');
const fs = require('fs');
const path = require('path');
const spend = require('../plugin/monitor/lib/credit-spend');
const { tmpDir } = require('./helpers');

const LINE = `document.getElementById('usage-line')`;
const counts = (n) => ({ input: n, output: 2 * n, cacheWrite: 3 * n, cacheRead: 100 * n, total: 106 * n, messages: 1 });
// n: the tokens (null: no usage file); usd: what the key has spent (undefined: no key and nothing spent); isRunning: a task is on the credit.
const DRAW = ({ n, usd, isRunning = false }) => `(() => {
  window.serverCredit ||= credit;
  lastState.usage = ${n === null ? 'null' : `{ activatedAt: new Date(2026, 10, 19, 12).toISOString(), models: [{ model: 'claude-sonnet-5', today: ${JSON.stringify(counts(1))}, week: ${JSON.stringify(counts(2))}, all: ${JSON.stringify(counts(n || 0))} }], totals: { today: ${JSON.stringify(counts(1))}, week: ${JSON.stringify(counts(2))}, all: ${JSON.stringify(counts(n || 0))} } }`};
  credit = ${usd === undefined ? 'null' : `{ ...window.serverCredit, enabled: ${isRunning}, isReady: ${isRunning}, atOnce: 3, key: { saved: true, mode: 'keychain' }, runs: ${isRunning ? "[{ id: 'r1', task: 'TASK-1', title: 'x', model: 'sonnet', phase: 'working', at: new Date().toISOString() }]" : '[]'}, spentUsd: ${usd}, since: new Date(2026, 11, 3, 12).toISOString() }`};
  if (credit) renderCredit();
  renderHealth(); renderUsage();
})()`;
const FIGURES = `[...${LINE}.querySelectorAll('.fig')].map((f) => [f.classList.contains('fig-key') ? 'key' : 'bot', f.querySelector('.num, .ox-dash').textContent])`;
// The page's own reads of the state and the credit would put the server's answer back between a drawing and a measuring, so what is
// measured goes in the same evaluation.
const drawn = (run, state, then) => run(`[${DRAW(state)}, ${then}][1]`);
const read = `[${LINE}.title, ${LINE}.getAttribute('aria-label')]`;
// What is wrong with the line: a part cut or over another, more than one row, or the stop where it should not be.
const CHECK = (isRunning) => `(() => {
  const box = document.querySelector('.q-line').getBoundingClientRect(), stop = document.getElementById('credit-stop-all'), wrong = [];
  const parts = [...${LINE}.children, stop].map((el) => [el.className || el.id || 'label', el.getBoundingClientRect()]).filter(([, r]) => r.width);
  if (Boolean(stop.getClientRects().length) !== ${isRunning}) wrong.push('the stop button');
  for (const [name, r] of parts) if (r.left < box.left || r.right > box.right) wrong.push('outside: ' + name);
  const byPlace = parts.map(([, r]) => r).sort((a, b) => a.left - b.left);
  byPlace.slice(1).forEach((r, i) => { if (r.left < byPlace[i].right) wrong.push('overlap'); });
  if (box.height > 34) wrong.push('height ' + box.height);
  if (!${LINE}.querySelector('.fig-key').getClientRects().length) wrong.push('no dollars');
  return wrong;
})()`;
// The words a quarter larger, for a system whose font is wider than this one's (Tahoma draws the Arabic stop button that much wider than a
// Mac's own font). The figures keep their size: fixed-width fonts are alike.
const WIDEN = `(() => { const style = document.head.appendChild(document.createElement('style')); style.id = 'wide-words';
  style.textContent = ['.q-line', '.q-line .act'].map((name) => name + ' { font-size: ' + 1.25 * parseFloat(getComputedStyle(document.querySelector(name)).fontSize) + 'px !important; }').join(' '); })()`;
const WIDTHS = [320, 340, 360, 390, 440, 441, 480, 570, 610, 640, 1000, 1400];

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
  test(`the line of what was used: its figures, their words, every width, the stop beside it, and the panel (${language})`, { skip: SKIP, timeout: 120000 }, async (t) => {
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
      if (font === 'wide') await run(WIDEN);
      for (const isRunning of [false, true]) {
        for (const width of WIDTHS) {
          await size(width, 900);
          assert.deepEqual(await drawn(run, { n: 987654321, usd: 99.99, isRunning }, CHECK(isRunning)), [], `${font} font, ${isRunning ? 'running' : 'quiet'}, ${width}px`);
        }
      }
    }
    await run("document.getElementById('wide-words').remove()");
    assert.equal(await run("document.getElementById('credit-stop-all').textContent"), tx('credit.stopAll'));
    await size(570, 900);
    const [, opened] = await drawn(run, { n: 5, usd: 0.96 }, `[${LINE}.click(), [document.body.dataset.tab, document.getElementById('usage-sec').classList.contains('collapsed'), !!document.querySelector('.usage-table'), document.querySelectorAll('[data-usage-period]').length]]`);
    assert.deepEqual(opened, ['team', false, true, 3], 'the usage panel, open, with today, the week and all time');
  });
}
