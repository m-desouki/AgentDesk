// The ops wall with the "finished since your last message" list open: the small panels of the first column take the whole window, and
// the last agents under them must keep their header and be reachable (they were squeezed to nothing).
const test = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, openPage } = require('./support/browser-page');

// A full column: a long finished list (opened), many live operations and finished agents. Drawn and measured in one evaluation, so the
// page's own reads cannot put the server's state back between the two.
const BUSY = `(() => {
  const at = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
  const items = Array.from({ length: 14 }, (_, i) => ({ kind: 'agent', id: 'done-' + i, role: 'executor', result: 'done', note: 'build ' + i, at: at(i), endedAt: at(i), ms: 60000 }));
  const workers = Array.from({ length: 24 }, (_, i) => ({ name: 'exec-' + i, active: i < 20, status: i < 20 ? 'working' : 'done', role: 'executor', model: 'sonnet', note: 'row ' + i, startedAt: at(30), lastActivity: at(1) }));
  render({ ...rawState, finished: { since: at(60), items }, workers });
  if (!sinceOpen) toggleSince();
})()`;
const MEASURE = `(() => {
  const sec = $('recent-sec'), head = sec.querySelector('.ph'), col = $('dc1');
  sec.scrollIntoView({ block: 'nearest' });
  const box = head.getBoundingClientRect(), hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  const found = { section: sec.getBoundingClientRect().height, head: box.height, reached: head.contains(hit), open: !$('since-list').hidden, rows: $('recent').children.length, tests: $('tests-sec').hidden ? 28 : $('tests-sec').getBoundingClientRect().height };
  col.scrollTop = 0; document.querySelector('.page').scrollTop = 0;
  return found;
})()`;

for (const language of ['ar', 'en']) {
  test(`the last agents keep their header and can be reached with the finished list open (${language}, 1400x1400)`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const { run, size, load } = await openPage(t, { language });
    await size(1400, 1400);
    await load();
    const found = await run(`[${BUSY}, ${MEASURE}][1]`);
    assert.ok(found.open && found.rows, 'the finished list is open and the section has rows');
    assert.ok(found.head > 0 && found.section >= found.head, `header ${found.head}px inside a section of ${found.section}px`);
    assert.ok(found.reached, 'the header can be scrolled into view');
    assert.ok(found.tests >= found.head, `the gates keep their header: ${found.tests}px`);
  });
}

test('with room to spare, and on a narrow window, the first column is as it was', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, size, load } = await openPage(t);
  const CALM = BUSY.replace('length: 14', 'length: 3').replace('length: 24', 'length: 4').replace('if (!sinceOpen) toggleSince();', '');
  const COLUMN = `[getComputedStyle($('dc1')).display, $('dc1').scrollHeight - $('dc1').clientHeight, $('recent-sec').getBoundingClientRect().height]`;
  await size(1600, 1400);
  await load();
  const [, hidden, recent] = await run(`[${CALM}, ${COLUMN}][1]`);
  assert.ok(hidden <= 0 && recent > 30, `1600: ${hidden}px to scroll, the last agents ${recent}px tall`);
  await size(570, 900);
  assert.equal((await run(`[${CALM}, ${COLUMN}][1]`))[0], 'contents', '570: no column box, so no scroll box');
});
