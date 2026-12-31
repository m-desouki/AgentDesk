// Faults of the monitor page (TASK-645), each in the built page in headless Chrome. The page's own reads are cut off and the state
// is put in by hand, so no poll draws over what a test looks at.
const test = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, TEST_MS, openPage } = require('./support/browser-page');
const i18n = require('../plugin/monitor/i18n');

const AT = new Date().toISOString();
const STATE = {
  tasks: [{ id: 'TASK-1', title: 'a finished task', status: 'Done', updated_date: AT }],
  decisions: [], userActions: [{ id: 'ask-a', title: 'a question', isQuestion: true, status: 'open', createdAt: AT }],
  workers: [{ name: 'agent-a', role: 'executor', status: 'done', active: false, lastActivity: AT }],
  feed: [{ id: 'f1', at: AT, kind: 'info', text: 'a line' }],
  pipeline: { rows: [{ id: 'TASK-2', title: 'مهمة', step: 1, state: 'wait' }], loose: [] },
};
const DECISION = { id: 'decision-9', title: 'a decision', open: true, status: 'proposed', date: AT, options: ['Yes', 'No'] };
const RUNNING = { id: 'TASK-3', title: 'مهمة جارية', step: 1, state: 'run', since: AT, agent: { id: 'a1', model: 'sonnet', status: 'working', startedAt: AT, step: 'reading the guide and the page', progress: 40, progressAt: AT } };

const open = async (t) => {
  const page = await openPage(t, { language: 'ar', net: false });
  const { run, size, load } = page;
  await load();
  await size(1440, 900);
  await run(`(() => {
    window.posts = []; window.errors = [];
    addEventListener('error', (e) => window.errors.push(e.message));
    const real = window.fetch;
    window.fetch = (url, options) => {
      if (options?.method === 'POST') { window.posts.push(JSON.parse(options.body)); return Promise.resolve(new Response('{}', { status: 200 })); }
      return /api\\/(state|gates|credit)/.test(url) ? new Promise(() => {}) : real(url, options);
    };
    clearTimeout(pollTimer); clearTimeout(gatesTimer); clearTimeout(creditTimer); creditTurn += 1;
    window.base = { ...rawState, ...${JSON.stringify(STATE)} };
    render(window.base);
  })()`);
  return page;
};
const draw = (change) => `render({ ...window.base, ...${JSON.stringify(change)} })`;

test('the monitor page: faults of TASK-645', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const { run, eventually, session } = await open(t);

  await t.test('a note typed on a card goes with an option clicked in the details', async () => {
    await run(draw({ decisions: [DECISION] }));
    await run("noteDrafts.set('decision-9', 'keep it short'); openDrawer('decision-9')");
    await eventually("!!document.querySelector('#drawer-acts .act[data-choice]')", 'the buttons of the details');
    await run("window.posts = []; document.querySelector('#drawer-acts .act[data-choice]').click()");
    await eventually('window.posts.length === 1', 'the click');
    assert.equal(await run('window.posts[0].comment'), 'keep it short');
    await eventually("!noteDrafts.has('decision-9')", 'the sent note is dropped');
    await run("closeDrawer(); optimistic.clear(); noteDrafts.set('decision-9', 'still typed'); window.posts = []");
    await run("sendAction({ dataset: { type: 'defer_decision', target: 'decision-9' }, closest: () => null })");
    assert.equal(await run("noteDrafts.get('decision-9')"), 'still typed', 'a click that sends no note keeps it');
    await run("optimistic.clear(); noteDrafts.clear()");
  });

  await t.test('an English step on the Arabic page is cut at its end', async () => {
    const [dir, align, title] = await run(`(() => { const box = document.createElement('div'); box.innerHTML = opsRow(${JSON.stringify(RUNNING)}); document.getElementById('now').append(box);
      const line = box.querySelector('.sl'); const out = [getComputedStyle(line).direction, getComputedStyle(line).textAlign, box.querySelector('.ox-bars').title]; box.remove(); return out; })()`);
    assert.equal(dir, 'ltr');
    assert.equal(align, 'right', 'a short one stays where it was');
    assert.match(title, /reading the guide and the page/);
  });

  await t.test('"Try again" after a push guard save that failed', async () => {
    await run(`document.getElementById('gear').click(); const line = document.getElementById('fail-push-guard'); line.hidden = false; line.dataset.type = 'set_push_guard'; window.errors = []; line.querySelector('[data-retry]').click()`);
    assert.deepEqual(await run('[window.errors, document.activeElement.id]'), [[], 'set-push-guard']);
    await run("setGear(false)");
  });

  await t.test('a stopped gate says so', async () => {
    const said = await run("(() => { const box = document.createElement('div'); box.innerHTML = checkTag({ result: 'stopped', commit: 'abc1234' }); return box.textContent; })()");
    assert.equal(said, i18n.translate('ar', 'recent.stopped'));
  });

  await t.test('a redraw with nothing new leaves the rows where they are', async () => {
    await run(draw({}));
    await run("window.held = ['#workers .row, #workers .wgrp', '#done .row', '#feed .feed-item', '#now .ox-tr'].map((q) => document.querySelector(q))");
    await run(draw({}));
    assert.deepEqual(await run('window.held.map((el) => !!el && el.isConnected)'), [true, true, true, true]);
  });

  await t.test('no line of the «Needs you» box moves under the pointer', async () => {
    const order = "[...document.querySelectorAll('#decisions > .ny-it')].map((el) => el.dataset.item)";
    const older = `render({ ...window.base, userActions: [...window.base.userActions, { id: 'ask-b', title: 'an older question', isQuestion: true, status: 'open', createdAt: '${new Date(Date.parse(AT) - 3600000).toISOString()}' }] })`;
    await run(draw({}));
    const at = await run("(() => { const row = document.querySelector('#decisions > .ny-it'); row.scrollIntoView({ block: 'center' }); const r = row.getBoundingClientRect(); return { x: r.x + 20, y: r.y + 10 }; })()");
    await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
    assert.equal(await run("document.getElementById('decisions').matches(':hover')"), true);
    await run(older);
    assert.deepEqual(await run(order), ['ask-a', 'ask-b'], 'the new line comes last while the pointer is over the lines');
    await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
    await run(older);
    assert.deepEqual(await run(order), ['ask-b', 'ask-a'], 'the usual order, the oldest first, once the pointer left');
    await run(draw({}));
  });

  await t.test('the credit is asked for again after a first read that failed', async () => {
    const delays = await run(`(async () => { const delays = []; const realTimeout = window.setTimeout, realFetch = window.fetch;
      window.setTimeout = (fn, ms) => { delays.push(ms); return realTimeout(fn, ms); };
      window.fetch = () => Promise.reject(new Error('down')); credit = null;
      await readCredit(); window.setTimeout = realTimeout; window.fetch = realFetch; clearTimeout(creditTimer); return delays; })()`);
    assert.deepEqual(delays, [20000]);
  });

  await t.test('the focus stays on a health cell and a usage period, and the top line of the strip is written only when it changes', async () => {
    const counts = { input: 1, output: 1, cacheWrite: 1, cacheRead: 1, total: 4, messages: 1 };
    const usage = (n) => ({ activatedAt: AT, models: [{ model: 'claude-sonnet-5', today: counts, week: counts, all: { ...counts, input: n, total: n + 3 } }], totals: { today: counts, week: counts, all: { ...counts, input: n, total: n + 3 } } });
    await run(draw({ usage: usage(1000) }));
    await run(`document.querySelector('#hcells .hc[data-jump="usage-sec"]').focus()`);
    await run(draw({ usage: usage(9000000) }));
    assert.equal(await run('document.activeElement.dataset.jump'), 'usage-sec');
    await run(`setTab('team'); document.getElementById('usage-sec').classList.remove('collapsed'); document.querySelector('[data-usage-period="week"]').focus(); document.querySelector('[data-usage-period="week"]').click()`);
    assert.equal(await run('document.activeElement.dataset.usagePeriod'), 'week');
    const written = await run(`(() => { renderHealth(); const seen = new MutationObserver(() => {}); seen.observe(document.getElementById('as-top'), { childList: true, attributes: true, attributeFilter: ['aria-label'] });
      renderHealth(); renderHealth(); return seen.takeRecords().length; })()`);
    assert.equal(written, 0);
    await run("setTab('now')");
  });

  await t.test('rows that open the details are buttons, and there is no half table or list', async () => {
    await run(draw({ pipeline: { rows: [RUNNING], loose: [] } }));
    assert.deepEqual(await run(`[document.querySelectorAll('#now [role="table"], #now [role="row"], #alerts[role], #alerts [role="listitem"]').length,
      document.querySelector('#now .ox-tr[data-item]').getAttribute('role'), document.querySelector('#done .row').getAttribute('role'), document.querySelector('#decisions .row').getAttribute('role')]`),
    [0, 'button', 'button', null], 'a card with buttons of its own stays as it is');
  });

  await t.test('the gates count says it is the last ones when the list is cut', async () => {
    const count = (n) => run(`(() => { gates = { running: [], lanes: {}, recent: Array.from({ length: ${n} }, (_, i) => ({ id: 'TASK-' + i, lane: 'fast', result: 'passed', finishedAt: ${JSON.stringify(AT)} })) }; renderTests(); return document.getElementById('gates-cnt').textContent; })()`);
    assert.equal(await count(3), '3');
    for (const n of [24, 25]) assert.equal(await count(n), i18n.translate('ar', 'gates.lastN', { n: 24 }), `${n} rows`);
  });

  await t.test('"/" does not open the search under an open window', async () => {
    const slash = "document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }))";
    await run(`openDrawer('TASK-1'); ${slash}`);
    assert.equal(await run("document.getElementById('search-box').open"), false);
    await run(`closeDrawer(); ${slash}`);
    assert.equal(await run("document.getElementById('search-box').open"), true);
  });

  await t.test('a refusal to mark a gone answer as read has words in both languages', async () => {
    for (const language of i18n.languages) assert.ok(i18n.strings[language].errors['no answer to mark as read'], language);
  });
});
