// The one-row header in a real browser: how fitHeader makes room, step by step, and where the keyboard goes once it takes two lines.
const test = require('node:test');
const assert = require('node:assert/strict');
const { git } = require('./helpers');
const { SKIP, openPage } = require('./support/browser-page');

// fitHeader runs at once on a change of the row (MutationObserver) and in the next frame after a change of width (ResizeObserver, then
// requestAnimationFrame): three frames see both done, without a fixed wait per width.
const SETTLED = 'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))))';
const STEPS = ['', 'tight', 'tight snug', 'tight snug icons', 'wrap', 'wrap tight', 'wrap tight snug', 'wrap tight snug icons'];
// Big counts, an alert chip of the given words and an open tab, all set and read in one go, so that no answer from the server comes in between.
const fit = (tab, alert) => `(async () => {
  const row = document.querySelector('.topbar .hrow'), mark = document.getElementById('verdict');
  document.querySelector('#tabs [data-go="${tab}"]').click();
  document.getElementById('all-tasks-count').textContent = '477';
  mark.querySelector('span').textContent = ${JSON.stringify(alert)};
  await ${SETTLED};
  const open = document.querySelector('#tabs .on');
  return { high: row.getBoundingClientRect().height, step: [...row.classList].filter((name) => ['tight', 'snug', 'icons', 'wrap'].includes(name)).join(' '), past: row.scrollWidth - row.clientWidth,
    named: !!open.getAttribute('aria-label') && (open.querySelector('span').getClientRects().length > 0 || !!(open.title || open.dataset.tip)) };
})()`;
const KEYS = `(() => [...document.querySelectorAll('.topbar .hrow button, .topbar .hrow summary')].filter((el) => el.getClientRects().length && !el.closest('.gearm, .pop'))
  .map((el) => { const box = el.getBoundingClientRect(); return { line: box.top + box.height / 2 > document.querySelector('.topbar .hrow .brand').getBoundingClientRect().bottom ? 2 : 1, x: box.left }; }))()`;

for (const language of ['ar', 'en']) {
  test(`the header makes room step by step and keeps one row from 560px, whichever tab is open (${language})`, { skip: SKIP, timeout: 180000 }, async (t) => {
    const { run, size, load } = await openPage(t, { language });
    await load();
    const alert = language === 'ar' ? 'تنبيهان' : '12 alerts';
    for (const tab of ['now', 'feed', 'team']) {
      let last = 0;
      for (const width of [1280, 900, 700, 660, 643, 628, 600, 560, 540, 520, 519, 375, 320]) {
        await size(width, 700);
        await run(SETTLED);
        const { high, step, past, named } = await run(fit(tab, alert));
        const at = `${tab} at ${width}px: ${step}`;
        assert.ok(past <= 0, `${at}, ${past}px past the edge`);
        assert.ok(high < 100, `${at}: never a third line, ${high}px high`);
        assert.ok(named, `${at}: the open tab keeps its name`);
        assert.ok(STEPS.indexOf(step) >= 0, at);
        if (width >= 560) assert.ok(!step.includes('wrap'), at);
        if (width < 520) assert.ok(step.startsWith('wrap'), at);
        else { assert.ok(STEPS.indexOf(step) >= last, `${at}: a narrower window never takes an earlier step`); last = STEPS.indexOf(step); }
      }
    }
  });
}

test('in two lines the keyboard reaches line 1 first, in one row the order of the markup is back', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, size, load } = await openPage(t);
  await load();
  const inOrder = async (width) => {
    await size(width, 700);
    await run('new Promise((resolve) => setTimeout(resolve, 200))');
    const keys = await run(KEYS);
    assert.deepEqual(keys, [...keys].sort((a, b) => a.line - b.line || a.x - b.x), `${width}px`);
    return new Set(keys.map((key) => key.line)).size;
  };
  assert.equal(await inOrder(900), 1);
  await run("document.getElementById('gear').focus()");
  assert.equal(await inOrder(375), 2);
  assert.equal(await run('document.activeElement.id'), 'gear', 'the focus moves with the group');
  assert.equal(await inOrder(900), 1);
});

test('the list button counts the open tasks only and the archive button shows its icon alone', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, load } = await openPage(t);
  await load();
  await run(`lastState = { ...lastState, tasks: ['To Do', 'In Progress', 'Done', 'Done'].map((status, i) => ({ id: 'TASK-' + (i + 1), title: 'Work', status })), archivedTasks: [{ id: 'TASK-9', title: 'Old', status: 'Done' }] }; render(lastState)`);
  assert.equal(await run("document.getElementById('all-tasks-count').textContent"), '2');
  assert.equal(await run("pops['all-tasks']().split('data-item=').length - 1"), 4, 'the list still holds every task');
  assert.equal(await run("document.querySelector('#archive-box > summary').textContent.trim()"), '');
});

// The page's own error listener puts what it hears into the problem report, so a resize must raise nothing.
test('a window resize raises no page error', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, size, load } = await openPage(t);
  await load();
  await run("window.heard = []; addEventListener('error', (event) => heard.push(event.message))");
  for (const width of [900, 643, 560, 375, 643, 1280, 320, 900]) {
    await size(width, 700);
    await run('new Promise((resolve) => setTimeout(resolve, 200))');
  }
  assert.deepEqual(await run('heard'), []);
});

test("the deploy cell keeps last year's release tag whole, and the day beside it gives way", { skip: SKIP, timeout: 120000 }, async (t) => {
  const { project, run, size, load, eventually } = await openPage(t);
  process.env.GIT_COMMITTER_DATE = '2025-11-24T12:00:00Z';
  try { git(project.root, 'tag', '-a', 'v1.8.0', '-m', 'v1.8.0'); } finally { delete process.env.GIT_COMMITTER_DATE; }
  await size(1200, 700);
  await load();
  const TAG = "document.querySelector('.hc .v > .en')";
  await eventually(`${TAG}?.textContent === 'v1.8.0'`, 'the release in the cell');
  for (const width of [481, 1200, 1440]) {
    await size(width, 700);
    await run(SETTLED);
    const cell = await run(`(() => { const tag = ${TAG}, day = tag.nextElementSibling, box = tag.parentElement.getBoundingClientRect(), own = tag.getBoundingClientRect();
      return { cut: tag.scrollWidth - tag.clientWidth, out: own.left < box.left - 0.5 || own.right > box.right + 0.5, day: day.textContent, tail: getComputedStyle(day).textOverflow, title: tag.closest('.hc').title }; })()`);
    assert.equal(cell.cut, 0, `${width}px: the tag is whole`);
    assert.equal(cell.out, false, `${width}px: the tag is inside the cell`);
    assert.match(cell.day, /24 November 2025/);
    assert.equal(cell.tail, 'ellipsis', `${width}px`);
    assert.match(cell.title, /v1\.8\.0.*24\/11\/2025/);
  }
});
