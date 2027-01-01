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
  return { key: row.dataset.key, words: [start(words), end(words)], slot: box && [start(box), end(box)], row: start(title.getBoundingClientRect()), lines: [...range.getClientRects()].every((r) => start(r) >= start(words) - 1) };
}))()`;

// by agent, not by place: which of two agents started a millisecond later is chance
const byAgent = (rows) => ['look-1', 'look-2'].map((id) => rows.find((row) => row.key.endsWith(`:${id}`)));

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
      const [mine, theirs] = byAgent(await run(ROWS));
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
      const [mine, theirs] = byAgent(await run(ROWS));
      assert.deepEqual([theirs.slot, mine.slot, theirs.row], [null, null, mine.row], `${width}px`);
    }
  });
}

// A waiting row's mark never takes the title's room, and a long title in the other language is cut after its last words that show.
test('a waiting mark leaves the title its width, and a long English title on an Arabic phone runs in a box of its own', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, size, load } = await openPage(t, { language: 'ar' });
  await load();
  await run(`window.fetch = () => new Promise(() => {}); const at = new Date().toISOString();
    const row = (id, title, change) => ({ id, title, status: 'In Progress', step: 0, state: 'wait', local: true, agent: null, lastNote: '', since: at, times: [], ...change });
    lastState = { ...lastState, workers: [], pipeline: { loose: [], rows: [row('TASK-47', 'الفواتير: التنزيل بصيغة PDF', { waitingOn: 'TASK-43' }),
      row('TASK-1234.12', 'Settings page: a very long English title that has to wrap over more than two lines of a narrow phone screen', { waitingOn: 'TASK-43' })] } };
    renderNow(lastState)`);
  const rows = `[...document.querySelectorAll('#now .ox-ops > .ox-tr')].map((row) => { const cell = row.querySelector('.ox-t').getBoundingClientRect(), words = row.querySelector('.ox-t > bdi'), mark = row.querySelector('.ox-t > .ox-wo').getBoundingClientRect(), box = words.getBoundingClientRect();
    return { title: box.width, mark: mark.width > 0 && mark.left >= cell.left - 1 && mark.right <= cell.right + 1, over: box.left < mark.right - 1 && mark.left < box.right - 1 && box.top < mark.bottom - 1 && mark.top < box.bottom - 1, own: getComputedStyle(words).display }; })`;
  for (const width of [375, 560, 561, 600, 700, 1280]) {
    await size(width, 900);
    const found = await run(rows);
    assert.equal(found.length, 2);
    for (const one of found) assert.ok(one.title >= 90 && one.mark, `${width}px: ${JSON.stringify(found)}`);
    if (width > 560) assert.ok(found.every((one) => !one.over), `${width}px: ${JSON.stringify(found)}`);
  }
  await size(375, 900);
  const english = (await run(rows)).find((one) => one.own !== 'inline');
  assert.ok(english, 'the English title is a box of its own, so its cut falls at its end');
  assert.equal(english.over, false);
});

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

// A result that has not reached the owner is marked on the running row: the mark stays in sight, whole, beside a title of any length.
for (const [language, title] of [['ar', 'صفحة الإعدادات: عنوان عربي طويل جدا يحتاج إلى أكثر من سطرين على شاشة هاتف ضيقة حتى يظهر القص في آخره'], ['en', 'Settings page: a very long English title that has to wrap over more than two lines of a narrow phone screen for sure'], ['ar', 'Settings page: a very long English title that has to wrap over more than two lines of a narrow phone screen for sure']]) {
  test(`the "not delivered" mark is whole and in sight beside a long title (${language}, ${title.slice(0, 4)})`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const { run, size, load } = await openPage(t, { language });
    await load();
    await run(`window.fetch = () => new Promise(() => {}); const at = new Date().toISOString();
      lastState = { ...lastState, workers: [], tasks: [{ id: 'TASK-1234.12', resultUndelivered: { at } }], pipeline: { loose: [], rows: [
        { id: 'TASK-1234.12', title: ${JSON.stringify(title)}, status: 'In Progress', step: 0, state: 'wait', local: true, agent: null, lastNote: '', since: at, times: [] },
        { id: 'TASK-1234.13', title: ${JSON.stringify(title)}, status: 'In Progress', step: 0, state: 'wait', local: true, agent: null, lastNote: '', since: at, times: [], waitingOn: 'TASK-43' }] } };
      lastState.tasks.push({ id: 'TASK-1234.13', resultUndelivered: { at } });
      renderNow(lastState)`);
    for (const width of [375, 561, 643]) {
      await size(width, 900);
      const rows = await run(`[...document.querySelectorAll('#now .ox-ops > .ox-tr .ox-t')].map((cell) => { const mark = cell.querySelector('.result-undelivered'), words = cell.querySelector(':scope > bdi');
        const c = cell.getBoundingClientRect(), m = mark.getBoundingClientRect();
        return { inside: m.width > 0 && m.left >= c.left - 1 && m.right <= c.right + 1 && m.top >= c.top - 1 && m.bottom <= c.bottom + 1, uncut: mark.scrollWidth <= mark.clientWidth + 1,
          clear: [...words.getClientRects()].every((w) => w.right < m.left + 1 || w.left > m.right - 1 || w.bottom < m.top + 2 || w.top > m.bottom - 2 || w.top >= c.bottom) }; })`);
      assert.equal(rows.length, 2);
      for (const found of rows) {
        assert.equal(found.inside && found.uncut, true, `${width}px: ${JSON.stringify(rows)}`);
        if (width > 560) assert.equal(found.clear, true, `${width}px: ${JSON.stringify(rows)}`);
      }
    }
  });
}

test('from 544 to 760px only a running gate drops its state word: passed, failed and stopped keep it', { skip: SKIP, timeout: 120000 }, async (t) => {
  for (const language of ['ar', 'en']) {
    const { run, size, load } = await openPage(t, { language });
    await load();
    await run("window.fetch = () => new Promise(() => {})");
    const shown = "document.querySelector('#hcells .hc[data-jump=tests-sec] .kst').getClientRects().length > 0";
    for (const [result, word] of [[null, false], ['passed', true], ['failed', true], ['stopped', true]]) {
      await run(result
        ? `gates = { running: [], recent: [{ id: 'TASK-7', result: '${result}', finishedAt: new Date().toISOString() }] }; renderHealth()`
        : "gates = { running: [{ id: 'TASK-7', startedAt: new Date().toISOString(), usualMs: 100000 }] }; renderHealth()");
      for (const width of [561, 643, 760]) {
        await size(width, 900);
        assert.equal(await run(shown), word, `${language} ${width}px ${result || 'running'}`);
      }
    }
  }
});

// The stall badge of a running row stays whole and in sight in the side pane and in a window, also beside the "not delivered" mark.
for (const [language, title] of [['ar', 'صفحة الإعدادات: عنوان عربي طويل جدا يحتاج إلى أكثر من سطرين في اللوحة الجانبية الضيقة حتى يظهر القص في آخره'], ['en', 'Settings page: a very long English title that has to wrap over more than two lines of a narrow side pane for sure']]) {
  test(`the stall badge is whole and in sight beside a long title (${language})`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const { run, size, load } = await openPage(t, { language });
    await load();
    await run(`window.fetch = () => new Promise(() => {}); const at = new Date().toISOString();
      const row = (id) => ({ id, title: ${JSON.stringify(title)}, status: 'In Progress', step: 1, state: 'run', local: true, lastNote: '', since: at, times: [],
        agent: { id, role: 'executor', model: 'opus', status: 'working', note: '', stall: { level: 'bad', quietMin: 40, limitMin: 30 } } });
      lastState = { ...lastState, workers: [], tasks: [{ id: 'TASK-1234.13', resultUndelivered: { at } }], pipeline: { loose: [], rows: [row('TASK-1234.12'), row('TASK-1234.13')] } };
      lastState.pipeline.rows[1].agent.credit = { key: 'x' }; // and the Console credit mark: three marks on one row
      renderNow(lastState)`);
    for (const width of [500, 561, 643]) {
      await size(width, 900);
      const marks = await run(`[...document.querySelectorAll('#now .ox-ops > .ox-tr .ox-t > :is(.stall, .result-undelivered)')].map((mark) => { const c = mark.parentElement.getBoundingClientRect(), m = mark.getBoundingClientRect();
        return m.width > 0 && m.left >= c.left - 1 && m.right <= c.right + 1 && m.top >= c.top - 1 && m.bottom <= c.bottom + 1 && mark.scrollWidth <= mark.clientWidth + 1; })`);
      assert.deepEqual(marks, [true, true, true], `${width}px`);
    }
  });
}
