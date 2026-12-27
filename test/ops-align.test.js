// The running operations and the health cards at the widths between a phone and a wide page: up to 560 px the table takes the phone form
// (the title on a line of its own), where every row's number slot and title start on the same side, also for a note in the other language;
// and up to 760 px the gate card keeps its task's id whole on one line, with the percentage as a bar under it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { SKIP, openPage } = require('./support/browser-page');

// Per row of side work: where its number slot and the first line of its words start and end, counted from the page's start side.
const ROWS = `(() => [...document.querySelectorAll('#now .ox-ops > .ox-tr')].map((row) => {
  const title = row.querySelector('.ox-t'), slot = title.querySelector('.ox-id'), rtl = document.documentElement.dir === 'rtl';
  const range = document.createRange(); range.selectNodeContents(title.querySelector(':scope > bdi'));
  const words = range.getClientRects()[0], box = slot.getClientRects().length ? slot.getBoundingClientRect() : null;
  const start = (r) => Math.round(rtl ? innerWidth - r.right : r.left), end = (r) => Math.round(rtl ? innerWidth - r.left : r.right);
  return { words: [start(words), end(words)], slot: box && [start(box), end(box)], row: start(title.getBoundingClientRect()), lines: [...range.getClientRects()].every((r) => start(r) >= start(words) - 1) };
}))()`;

for (const [language, own, other] of [['ar', 'يقرأ كيف تحفظ الصفحات إعداداتها', 'Compare every settings page with the old screenshots and list each difference found on a narrow phone, page by page'], ['en', 'Check the gate log', 'يقارن كل صفحة إعدادات بالصور القديمة ويسجل كل فرق يظهر على الهاتف الضيق صفحة بعد صفحة حتى آخرها']]) {
  test(`up to 560px a title has its own line and starts after the number slot, in either language (${language})`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const { project, run, size, load, eventually } = await openPage(t, { language });
    const agent = (id, note) => [id, { id, role: 'researcher', model: 'opus', status: 'working', startedAt: new Date(Date.now() - 60000).toISOString(), at: new Date().toISOString(), lastActivity: new Date().toISOString(), note }];
    fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify(Object.fromEntries([agent('look-1', own), agent('look-2', other)])));
    await load();
    await eventually("document.querySelectorAll('#now .ox-ops > .ox-tr').length === 2", 'the two rows');
    const form = "getComputedStyle(document.querySelector('#now .ox-ops')).display";
    for (const width of [375, 481, 500, 560]) {
      await size(width, 900);
      assert.equal(await run(form), 'block', `${width}px`);
      const [mine, theirs] = await run(ROWS);
      assert.deepEqual(theirs.slot, mine.slot, `${width}px: the number slot stays on the page's side`);
      assert.equal(mine.slot[0], mine.row, `${width}px`);
      // the words in the page's language start right after the slot; in the other one the line ends where it would start
      assert.ok(Math.abs(mine.words[0] - mine.slot[1] - 6) <= 2, `${width}px: ${JSON.stringify(mine)}`);
      assert.ok(Math.abs(theirs.words[0] - theirs.slot[1] - 6) <= 2, `${width}px: ${JSON.stringify(theirs)}`);
      assert.ok(theirs.lines, `${width}px: no line of it runs into the number slot`);
    }
    for (const width of [561, 700, 1280]) {
      await size(width, 900);
      assert.equal(await run(form), 'grid', `${width}px`);
      const [mine, theirs] = await run(ROWS);
      assert.deepEqual([theirs.slot, mine.slot, theirs.row], [null, null, mine.row], `${width}px`);
    }
  });
}

test('from 544 to 760px the gate card keeps a long id whole on one line, with a bar for its percentage', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, size, load } = await openPage(t, { language: 'ar' });
  await load();
  await run("window.fetch = () => new Promise(() => {}); gates = { ...(gates || {}), running: [{ id: 'TASK-1234.12', startedAt: new Date(Date.now() - 60000).toISOString(), usualMs: 100000 }] }; renderHealth()");
  const card = `(() => { const card = document.querySelector('#hcells .hc:nth-child(2)'), id = card.querySelector('.gid'), shown = (s) => card.querySelector(s).getClientRects().length > 0; const range = document.createRange(); range.selectNodeContents(id);
    return { whole: id.scrollWidth <= id.clientWidth && range.getClientRects().length === 1 && range.getBoundingClientRect().right <= card.getBoundingClientRect().right && range.getBoundingClientRect().left >= card.getBoundingClientRect().left, word: shown('.kst'), pct: shown('.pct'), bar: shown('.gbar') }; })()`;
  for (const [width, narrow] of [[576, true], [643, true], [760, true], [1280, false]]) {
    await size(width, 900);
    const found = await run(card);
    assert.deepEqual(found, { whole: true, word: !narrow, pct: !narrow, bar: narrow }, `${width}px`);
  }
});
