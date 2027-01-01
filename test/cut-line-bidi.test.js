// TASK-712 (f05): a line of mixed Arabic and English that is cut to one row shows its beginning, in reading order, and says that it is
// cut. The browser's own "…" clips in visual order (an English run showed its end) and is painted over the glyphs that are there.
// So the line is wrapped by words, only its first row shows, and the mark has a place of its own.
const test = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, openPage } = require('./support/browser-page');

const LINES = [
  'دمج TASK-9 بعد إصلاح الخطأ في (search filter and every other saved choice of the shop page) ثم ظهرت الصفحة الجديدة إلى المستخدمين',
  'Merged the branch of TASK-9 after the fix: المراجع وافق على كل الإصلاحات الثلاثة ثم نجح فحص الدمج كله على الخادم البعيد',
  'المنظف (janitor): worktrees متوقفة منذ أكثر من 24 ساعة وتحتاج إلى قرار (إزالتها أو إكمالها): ../my-app/worktrees/demo',
  'مراجعة رسائل CSV: CSV export review of the three new columns in the orders and the reports before the release',
  'aVeryLongUnbrokenIdentifierWithoutAnyPlaceToBreakItAtAllNotEvenOneAndThenSomeMoreOfItToFillTheWholeRowOfTheWidestPage',
  'قصير ok',
];
const CELLS = ['#changes .ox-t', '#now .ox-ops > .ox-tr .ox-t > bdi'];
// The "…" marks are pseudo-elements: their boxes come from the DevTools protocol, one per cell, in document order.
const markBoxes = async (session, selector) => {
  const { result } = await session.send('DOM.getDocument', { depth: -1 });
  const found = await session.send('DOM.querySelectorAll', { nodeId: result.root.nodeId, selector });
  const boxes = [];
  for (const nodeId of found.result.nodeIds) {
    const inside = await session.send('DOM.describeNode', { nodeId, depth: -1 });
    const pseudo = (node) => (node.pseudoElements || []).find((one) => one.pseudoType === 'after') || (node.children || []).map(pseudo).find(Boolean);
    const mark = pseudo(inside.result.node);
    const quads = mark && (await session.send('DOM.getContentQuads', { backendNodeId: mark.backendNodeId })).result?.quads;
    const xs = quads?.[0]?.filter((_v, i) => i % 2 === 0), ys = quads?.[0]?.filter((_v, i) => i % 2 === 1);
    boxes.push(xs ? { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) } : null);
  }
  return boxes;
};
// Per cell: whether some of its text is not shown, whether what shows is the beginning, and whether the mark stands clear of it.
const LOOK = (selector, marks) => `[...document.querySelectorAll('${selector}')].map((cell, n) => {
  const box = cell.getBoundingClientRect(), mark = ${JSON.stringify(marks)}[n], range = document.createRange();
  const node = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT).nextNode();
  const shown = mark && mark.top < box.bottom - 3 && mark.right > mark.left;
  let last = -1, hidden = node.length, covered = '';
  for (let i = 0; i < node.length; i++) {
    if (!node.data[i].trim()) continue;
    range.setStart(node, i); range.setEnd(node, i + 1);
    const r = range.getClientRects()[0];
    if (!(r && r.left >= box.left - 1 && r.right <= box.right + 1 && r.top < box.bottom - 3)) { hidden = Math.min(hidden, i); continue; }
    last = i;
    if (shown && r.left < mark.right - 0.5 && r.right > mark.left + 0.5) covered += node.data[i];
  }
  return { cut: hidden < node.length, mark: !!shown, markInside: !shown || (mark.left >= box.left - 1 && mark.right <= box.right + 1), covered, inOrder: last < hidden, tall: box.height > 30, text: node.data.slice(0, 20) };
})`;

for (const language of ['ar', 'en']) {
  test(`a cut mixed line shows its beginning and a mark that covers nothing: the latest changes and the titles of live operations (${language})`, { skip: SKIP, timeout: 180000 }, async (t) => {
    const { run, size, load, session } = await openPage(t, { language });
    await load();
    await run(`window.fetch = () => new Promise(() => {}); const at = new Date().toISOString(), lines = ${JSON.stringify(LINES)};
      const row = (title, i) => ({ id: 'TASK-' + (700 + i), title, status: 'In Progress', step: 0, state: 'wait', local: true, agent: null, lastNote: '', since: at, times: [] });
      lastState = { ...lastState, workers: [], feed: lines.map((text, i) => ({ id: 'f' + i, at, kind: 'info', ref: 'TASK-9', text })), pipeline: { loose: [], rows: lines.map(row) } };
      renderNow(lastState)`);
    for (const width of [1000, 1040, 1080, 1120, 1200, 1280, 1360, 1400]) {
      await size(width, 900);
      for (const selector of CELLS) {
        const found = await run(LOOK(selector, await markBoxes(session, selector)));
        assert.equal(found.length, LINES.length, `${width}px ${selector}`);
        assert.ok(found.some((one) => one.cut) && found.some((one) => !one.cut), `${width}px ${selector}: some are cut, some are not ${JSON.stringify(found)}`);
        for (const one of found) {
          assert.deepEqual([one.mark, one.markInside, one.covered, one.inOrder, one.tall], [one.cut, true, '', true, false], `${width}px ${selector}: ${JSON.stringify(one)}`);
        }
      }
    }
    // an opened change shows the whole line, with no mark
    // the layout read makes Chrome take the mark away now: the protocol would else list it as it stood before the click
    await run(`document.querySelector('#changes .ox-tr').click(); document.body.offsetHeight`);
    const open = '#changes .ox-tr.open .ox-t';
    const [opened] = await run(LOOK(open, await markBoxes(session, open)));
    assert.deepEqual([opened.cut, opened.mark, opened.tall], [false, false, true]);
  });
}
