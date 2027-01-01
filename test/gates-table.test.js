// The Gates table at every width of the window: from 1000 px on the page has two columns, and the table is narrower at 1000 px than at
// 999. On a phone it is narrowest, down to 320 px. No cell may leave the panel or run into the next one, with the font of this system and
// with a clearly wider one: the Arabic font of a Linux system draws the same words up to a third wider than a Mac's.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { SKIP, openPage } = require('./support/browser-page');

const WIDTHS = [];
for (let width = 480; width <= 1500; width += 20) WIDTHS.push(width);
WIDTHS.push(320, 340, 360, 366, 400, 481, 899, 999, 1179);
// The cells that are drawn past the edge of the panel, or whose text is wider than their column.
const CUT = `(() => {
  const panel = document.getElementById('tests-sec').getBoundingClientRect(), found = [], range = document.createRange();
  for (const cell of document.querySelectorAll('.ox-gates .ox-th > *, .ox-gates .ox-tr > *')) {
    const box = cell.getBoundingClientRect();
    if (!box.width || cell.querySelector('.sr')) continue;
    range.selectNodeContents(cell); const text = range.getBoundingClientRect();
    if (box.left < panel.left || box.right > panel.right || text.left < box.left - 1 || text.right > box.right + 1) found.push(cell.textContent);
  }
  return found;
})()`;
// The same table in a wider font, equally wide on every system: the header's letters are scaled until its longest label measures WIDE px
// (about 66 px on a Mac, 80 to 89 px in wide Arabic fonts), the rows' words with them.
const WIDE = 92;
const WIDER = `(() => {
  const label = document.querySelector('.ox-gates .ox-th > :nth-child(5)'), range = document.createRange();
  range.selectNodeContents(label);
  const scale = ${WIDE} / range.getBoundingClientRect().width, style = document.createElement('style');
  const px = (selector) => parseFloat(getComputedStyle(document.querySelector(selector)).fontSize) * scale;
  style.textContent = '.ox-gates .ox-th { font-size: ' + px('.ox-gates .ox-th') + 'px !important; } .ox-gates .ox-tr .lane { font-size: ' + px('.ox-gates .ox-tr .lane') + 'px !important; }';
  document.head.append(style);
  return range.getBoundingClientRect().width;
})()`;

for (const language of ['en', 'ar']) {
  test(`the Gates table is whole at every width, time column too (${language})`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const { project, run, size, load, eventually } = await openPage(t, { language });
    const log = path.join(project.stateDir, 'logs', 'TASK-142.log');
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.writeFileSync(log, 'ℹ tests 2404\nℹ pass 2391\nℹ fail 0\nℹ skipped 13\n');
    const at = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
    fs.writeFileSync(path.join(project.stateDir, 'checks.json'), JSON.stringify({ 'TASK-142': { task: 'TASK-142', lane: 'full', result: 'passed', exitCode: 0, commit: 'bc5abe6a', seconds: 1292, startedAt: at(30), finishedAt: at(8), log } }));
    await load();
    await eventually("document.querySelector('.ox-gates .gcounts .p')?.textContent === '2391'", 'the gate with its counts');
    const cutCells = async () => {
      const cut = {};
      for (const width of WIDTHS) { await size(width, 900); const cells = await run(CUT); if (cells.length) cut[width] = cells; }
      return cut;
    };
    assert.deepEqual(await cutCells(), {}, 'the font of this system');
    await size(1000, 900);
    const wide = await run(WIDER);
    assert.ok(Math.abs(wide - WIDE) < 1.5, `the longest label is ${wide} px wide`);
    assert.deepEqual(await cutCells(), {}, 'a wider font');
  });
}

// TASK-712 (f16): a gate on the server has no log here, its record has the counts; a running gate's percent stands with its progress,
// not in the «Time» column.
test('a server gate shows its counts, and the running percent is in the progress column', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { project, run, size, load, eventually } = await openPage(t);
  const at = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'checks.json'), JSON.stringify({ 'TASK-9': { task: 'TASK-9', lane: 'remote', result: 'passed', exitCode: 0, commit: 'abc12345', seconds: 1001, startedAt: at(40), finishedAt: at(23),
    counts: { tests: 3503, pass: 3471, fail: 0, cancelled: 0, skipped: 32, todo: 0 } } }));
  await size(1400, 900);
  await load();
  await eventually("document.querySelector('.ox-gates .gcounts')", 'the counts of the gate');
  assert.deepEqual(await run(`[...document.querySelectorAll('.ox-gates .gcounts .num')].map((n) => n.textContent)`), ['3471', '0', '32']);
  await run(`window.fetch = () => new Promise(() => {}); gates = { ...gates, running: [{ id: 'TASK-12', lane: 'full', server: true, commit: 'abc1', startedAt: new Date(Date.now() - 60000).toISOString(), usualMs: 1200000 }] }; renderTests()`);
  const row = await run(`(() => { const cells = document.querySelector('.ox-gates .ox-tr.run'); return { progress: cells.querySelector('.ox-dur').textContent, time: cells.querySelector('.ox-end').textContent }; })()`);
  assert.match(row.progress, /\d+%$/);
  assert.equal(row.time, '');
});
