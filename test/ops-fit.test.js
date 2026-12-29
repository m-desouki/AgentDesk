// «Live operations» takes the height its rows need; «Remaining» folds to its header when the two do not fit the column (TASK-616).
const test = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, TEST_MS, openPage } = require('./support/browser-page');

// Rows of a given height in place of the real ones, and a long «Remaining» block.
const fill = (rowsHeight) => `$('now').innerHTML = '<div style="height:${rowsHeight}px"></div>';
  renderRemaining({ count: 30, owner: 0, rows: Array.from({ length: 30 }, (_, i) => ({ id: 'TASK-' + i, title: 'task', status: 'To Do', group: 'notStarted', reason: 'notStarted', cards: {} })) })`;
const STATE = `({ open: !$('rem-list').hidden, expanded: $('rem-toggle').getAttribute('aria-expanded'), stored: localStorage.getItem('monitor-remaining-open'),
  clipped: $('now-sec').querySelector('.list').scrollHeight - $('now-sec').querySelector('.list').clientHeight > 1 })`;

test('rows that do not fit take the column and «Remaining» folds; a click opens it without changing the remembered fold', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const { run, size, load, eventually } = await openPage(t);
  await size(1440, 800);
  await load();
  await run(fill(40));
  await eventually(`!$('rem-list').hidden`, 'open beside short rows');
  await run(fill(900));
  await eventually(`$('rem-list').hidden`, 'folded');
  assert.deepEqual(await run(STATE), { open: false, expanded: 'false', stored: null, clipped: false });
  await run(`$('rem-toggle').click()`);
  assert.deepEqual(await run(STATE), { open: true, expanded: 'true', stored: null, clipped: false });
  await run(`$('rem-chev').click()`);
  assert.deepEqual(await run(STATE), { open: false, expanded: 'false', stored: null, clipped: false });
  // the «ready» alert's jump opens the folded block, and the remembered fold stays as it was
  await run(`jumpTo('remaining-sec')`);
  assert.deepEqual(await run(STATE), { open: true, expanded: 'true', stored: null, clipped: false });
  assert.equal(await run(`document.activeElement.id`), 'remaining-sec');
  await run(fill(40));
  await eventually(`!$('rem-list').hidden`, 'open again once the rows are short');
});
