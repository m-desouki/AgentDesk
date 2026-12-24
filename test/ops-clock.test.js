// The clock of a running row under Live operations ("1:01:16 / 1:30:00"): whole at every width, also with hours on both sides, and
// never over the model's icon beside it. With the font of this system and with a clearly wider one, as in gates-table.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { SKIP, openPage } = require('./support/browser-page');

const WIDTHS = [];
for (let width = 480; width <= 1500; width += 20) WIDTHS.push(width);
WIDTHS.push(320, 340, 360, 400, 440, 481, 590, 999);
// The longest clock there is, put into the first row in the same step that measures: a redraw would take it out again.
// Answers what is wrong: the clock over its neighbour or outside the panel, columns that do not line up, a title without room.
const WRONG = (scale) => `(() => {
  const rows = [...document.querySelectorAll('.ox-ops .ox-tr')], wrong = [], range = document.createRange();
  const textOf = (el) => { range.selectNodeContents(el); return range.getBoundingClientRect(); };
  for (const num of document.querySelectorAll('.ox-ops .ox-el .num')) { num.style.fontSize = ''; num.style.fontSize = parseFloat(getComputedStyle(num).fontSize) * ${scale} + 'px'; }
  rows[0].querySelector('.tk').textContent = '12:34:56'; rows[0].querySelector('.u').textContent = '/ 10:00:00';
  const panel = document.getElementById('now-sec').getBoundingClientRect(), isPhone = innerWidth <= 480;
  for (const row of rows) {
    const clock = textOf(row.querySelector('.ox-el')), icon = row.querySelector('.ox-who > *').getBoundingClientRect(), name = row.querySelector('.tk').textContent;
    if (clock.left < icon.right && icon.left < clock.right) wrong.push(name + ' is over the icon');
    if (clock.left < panel.left || clock.right > panel.right) wrong.push(name + ' is outside the panel');
    if (!isPhone && !row.querySelector('.u').getClientRects().length) wrong.push(name + ' has no usual time');
    if (!isPhone && Math.abs(icon.left - rows[0].querySelector('.ox-who > *').getBoundingClientRect().left) > 1) wrong.push(name + ': the icons do not line up');
    if (row.querySelector('.ox-t').getBoundingClientRect().width < 40) wrong.push(name + ': no room for the title');
  }
  return wrong;
})()`;

for (const language of ['en', 'ar']) {
  test(`a clock with hours on both sides is whole and beside the model's icon at every width (${language})`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const { project, run, size, load, eventually } = await openPage(t, { language });
    const agent = (id, minutes, usual) => [id, { id, role: 'researcher', model: 'opus', status: 'working', startedAt: new Date(Date.now() - minutes * 60000).toISOString(), at: new Date().toISOString(), lastActivity: new Date().toISOString(), note: 'Reads how the other pages save their settings', expectedMs: usual * 60000 }];
    fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify(Object.fromEntries([agent('look-1', 61, 90), agent('look-2', 4, 8)])));
    await load();
    await eventually("[...document.querySelectorAll('.ox-ops .ox-tr .ox-el .u')].length === 2", 'the two rows');
    for (const [scale, font] of [[1, 'the font of this system'], [1.39, 'a wider font']]) {
      const wrong = {};
      for (const width of WIDTHS) { await size(width, 900); const found = await run(WRONG(scale)); if (found.length) wrong[width] = found; }
      assert.deepEqual(wrong, {}, font);
    }
  });
}
