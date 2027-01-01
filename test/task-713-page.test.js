// TASK-713: the page fixes the owner approved one card at a time, in a real browser (headless Chrome; skipped where none is installed).
// f12 (decision-500): in the Feed tab each task chip follows the end of its line, not the far edge.
// f13 (decision-501): from 1000 to 1279 px every live operations row is one line, and the wait chip is «⌛ TASK-43».
// f01 (decision-494): the blue mark on the line of a decision the coordinator holds is never cut, down to the app's side pane (570 px).
// The rest of f01 and f06 (decision-496) are checked in page.test.js, page-strip.test.js, needs-box.test.js and with-coordinator.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const i18n = require('../plugin/monitor/i18n');
const { SKIP, TEST_MS, openPage } = require('./support/browser-page');

for (const language of ['ar', 'en']) {
  test(`the Feed tab at 1400 px: each task chip sits right after the end of its line (${language})`, { skip: SKIP, timeout: TEST_MS }, async (t) => {
    const { run, size, load } = await openPage(t, { language });
    await load();
    await size(1400, 900);
    await run(`window.fetch = () => new Promise(() => {}); setTab('feed'); const at = new Date().toISOString();
      renderFeed([{ id: 'f1', kind: 'info', text: ${JSON.stringify(language === 'ar' ? 'بدأ العمل على المهمة' : 'Work on the task began')}, ref: 'TASK-5', at },
        { id: 'f2', kind: 'done', text: ${JSON.stringify(language === 'ar' ? 'دمجت المهمة بعد مراجعة واحدة ونجح الاختبار الكامل على الخادم' : 'The task was merged after one review and the full gate passed on the server')}, ref: 'TASK-6', at }])`);
    const gaps = await run(`[...document.querySelectorAll('#feed .feed-item')].map((item) => {
      const range = document.createRange(); range.selectNodeContents(item.querySelector('.feed-text'));
      const lines = [...range.getClientRects()], text = lines[lines.length - 1], chip = item.querySelector('.feed-ref').getBoundingClientRect();
      return Math.round(document.documentElement.dir === 'rtl' ? text.left - chip.right : chip.left - text.right);
    })`);
    assert.equal(gaps.length, 2);
    for (const gap of gaps) assert.ok(gap >= 0 && gap <= 24, `the chip follows its line: ${JSON.stringify(gaps)}`);
  });

  test(`live operations at 1000 px: every row is one line and the wait chip is the hourglass and the id (${language})`, { skip: SKIP, timeout: TEST_MS }, async (t) => {
    const { run, size, load } = await openPage(t, { language });
    await load();
    await run(`window.fetch = () => new Promise(() => {}); const at = new Date().toISOString();
      const row = (id, title, change) => ({ id, title, status: 'In Progress', step: 1, state: 'wait', local: true, agent: null, lastNote: '', since: at, times: [], ...change });
      lastState = { ...lastState, workers: [], pipeline: { loose: [], rows: [
        row('TASK-47', ${JSON.stringify(language === 'ar' ? 'الفواتير: التنزيل بصيغة PDF' : 'Invoices: download as PDF')}, { waitingOn: 'TASK-43' }),
        row('TASK-50', ${JSON.stringify(language === 'ar' ? 'قائمة الأمنيات: المشاركة برابط' : 'Wish list: share by link')}),
        row('TASK-51', ${JSON.stringify(language === 'ar' ? 'السلة: الاحتفاظ بالعناصر بعد تسجيل الخروج' : 'Cart: keep the items after signing out of the shop')}, { waitingOn: 'TASK-44' })] } };
      renderNow(lastState)`);
    const look = `[...document.querySelectorAll('#now .ox-ops > .ox-tr')].map((row) => {
      const cell = row.querySelector('.ox-t'), parts = [...cell.children].filter((el) => el.getClientRects().length);
      const tops = parts.map((el) => Math.round(el.getBoundingClientRect().top)), chip = cell.querySelector('.ox-wo');
      return { id: row.dataset.item, height: Math.round(row.getBoundingClientRect().height), spread: Math.max(...tops) - Math.min(...tops), chip: chip ? chip.innerText.trim() : null, words: chip ? getComputedStyle(chip.querySelector('.wo-l')).display !== 'none' : null, tip: chip ? chip.title : null };
    })`;
    await size(1000, 900);
    const narrow = await run(look);
    assert.equal(narrow.length, 3);
    const byId = Object.fromEntries(narrow.map((row) => [row.id, row]));
    for (const row of narrow) assert.ok(row.spread <= 4 && row.height <= byId['TASK-50'].height + 1, `one line: ${JSON.stringify(narrow)}`);
    assert.deepEqual(['TASK-47', 'TASK-50', 'TASK-51'].map((id) => [byId[id].chip, byId[id].words]), [['TASK-43', false], [null, null], ['TASK-44', false]], 'the id alone beside the hourglass');
    assert.ok(byId['TASK-47'].tip.includes('TASK-43'), 'the tooltip keeps the words');
    await size(1279, 900);
    for (const row of await run(look)) assert.ok(row.spread <= 4, '1279 px too');
    await size(1280, 900);
    assert.deepEqual((await run(look)).filter((row) => row.chip).map((row) => row.words), [true, true], 'from 1280 px the chip says its words again');
  });

  test(`a held decision's line: its mark is never cut and the title stays readable (${language})`, { skip: SKIP, timeout: TEST_MS }, async (t) => {
    const { run, size, load } = await openPage(t, { language });
    await load();
    const words = i18n.translate(language, 'decision.noteWithCoordinator');
    const short = language === 'ar' ? 'هل ننشر مسار التسجيل الجديد للجميع؟' : 'Ship the new sign-up flow to everyone?';
    const draw = (title) => run(`window.fetch = () => new Promise(() => {}); clearTimeout(pollTimer);
      render({ ...rawState, decisions: [{ id: 'decision-5', title: ${JSON.stringify(title)}, status: 'proposed', options: [], createdAt: new Date().toISOString(), fp: 'fp-5', withCoordinator: true }] })`);
    const look = `(() => {
      const line = document.querySelector('#decisions .ny-it[data-item="decision-5"] .ny-tt'), mark = line.querySelector('.ny-coord'), sub = line.querySelector('.ny-s');
      const box = line.getBoundingClientRect(), chip = mark.getBoundingClientRect(), title = line.querySelector('.ny-t').getBoundingClientRect(), text = mark.querySelector('span');
      return { whole: chip.left >= box.left - 0.5 && chip.right <= box.right + 0.5 && mark.scrollWidth <= mark.clientWidth && !mark.closest('.ny-s'),
        words: text.getClientRects().length > 0, icon: mark.querySelector('svg').getClientRects().length > 0, names: [mark.title, mark.getAttribute('aria-label'), text.textContent],
        title: Math.round(title.width), sub: sub.getClientRects().length > 0 };
    })()`;
    for (const title of [short, `${short} ${short} ${short} ${short}`]) {
      await draw(title);
      for (const width of [490, 570, 700, 1000, 1100, 1400]) {
        await size(width, 900);
        const seen = await run(look), where = `${width} px: ${JSON.stringify(seen)}`;
        assert.ok(seen.whole && seen.icon, `the whole mark, ${where}`);
        assert.deepEqual(seen.names, [words, words, words], where);
        assert.ok(seen.title >= 100, `a readable title, ${where}`);
        // at 570 px the Arabic words fit beside the title; the English ones would leave it about 70 px, so the icon stands alone
        if (width >= 570) assert.equal(seen.words, width > 570 || language === 'ar', where);
        assert.equal(seen.sub, width >= 1000, `the coordinator's words, ${where}`);
      }
    }
  });
}
