// The Gates table at every width of the window: from 1000 px on the page has two columns, and the table is narrower at 1000 px than at
// 999. No cell may leave the panel or run into the next one.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { SKIP, openPage } = require('./support/browser-page');

const WIDTHS = [];
for (let width = 480; width <= 1500; width += 20) WIDTHS.push(width);
WIDTHS.push(481, 899, 999, 1179);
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
    const cut = {};
    for (const width of WIDTHS) { await size(width, 900); const cells = await run(CUT); if (cells.length) cut[width] = cells; }
    assert.deepEqual(cut, {});
  });
}
