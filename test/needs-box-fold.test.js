// The arrow that folds the whole «Needs you» box to its heading (TASK-728, decision-519), in the built page in headless Chrome. The page's
// own reads are cut off and the state is put in by hand, so no poll draws over what a test looks at.
const test = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, TEST_MS, openPage } = require('./support/browser-page');
const i18n = require('../plugin/monitor/i18n');

const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
const card = (n, minutes, over = {}) => ({ id: `decision-${n}`, title: `Choice ${n}`, open: true, status: 'proposed', date: ago(minutes), ...over });
const STATE = { tasks: [], decisions: [], userActions: [], requests: [], notes: [], permissionWaits: [], health: { items: [] }, stateWarnings: [], orphanTests: [],
  pipeline: { rows: [], loose: [] }, net: null };
const LATER = { id: 'later-1', title: 'Step for later', status: 'open', deferred: true, createdAt: ago(20) };

const prepare = (run) => run(`(() => {
  window.errors = [];
  addEventListener('error', (e) => window.errors.push(e.message));
  const real = window.fetch;
  window.fetch = (url, options) => (options?.method === 'POST' ? Promise.resolve(new Response('{}', { status: 200 })) : /api\\/(state|gates|credit|schedule)/.test(url) ? new Promise(() => {}) : real(url, options));
  clearTimeout(pollTimer); clearTimeout(gatesTimer); clearTimeout(creditTimer); creditTurn += 1;
  window.base = { ...rawState, ...${JSON.stringify(STATE)} };
  render(window.base);
})()`);
const open = async (t, language = 'en', before = null) => {
  const page = await openPage(t, { language, net: false });
  if (before) await page.session.send('Page.addScriptToEvaluateOnNewDocument', { source: before });
  await page.load();
  await page.size(1440, 900);
  await prepare(page.run);
  return page;
};
const draw = (change) => `render({ ...window.base, ...${JSON.stringify(change)} })`;
const click = (selector) => `document.querySelector('${selector}').click()`;
const toggle = (name) => click(`[data-ny-fold="${name}"]`);
// what the box shows under and in its heading
const BOX = `(() => {
  const box = document.getElementById('waitbox'), arrow = document.getElementById('ny-box');
  const seen = (el) => el.getClientRects().length > 0 && el.offsetHeight > 0;
  return { height: Math.round(box.getBoundingClientRect().height), under: [...box.children].filter((el) => !el.classList.contains('ny-h') && seen(el)).map((el) => el.id),
    arrow: seen(arrow) ? arrow.getAttribute('aria-expanded') : null, toggles: [...box.querySelectorAll('[data-ny-fold]')].map((b) => b.getAttribute('aria-expanded')),
    count: document.getElementById('dec-cnt').textContent };
})()`;

test('the arrow folds the box to its heading and opens it as it was: last in the heading, named in both languages, a real button', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  for (const language of ['en', 'ar']) {
    const { run, size, key } = await open(t, language);
    const tr = (name) => i18n.translate(language, name);
    await run(draw({ decisions: [card(1, 30), card(2, 20)], userActions: [LATER] }));
    await size(708, 866);
    await run(toggle('later'));
    const before = await run(BOX);
    assert.deepEqual([before.under, before.arrow, before.toggles, before.count], [['decisions', 'ny-fold-later'], 'true', ['true'], '2']);

    const name = "(() => { const a = document.getElementById('ny-box'); return [a.tagName, a.type, a.getAttribute('aria-label'), a.title, getComputedStyle(a.querySelector('svg')).transform !== 'none']; })()";
    await new Promise((done) => setTimeout(done, 250)); // the chevron turns
    assert.deepEqual(await run(name), ['BUTTON', 'button', tr('needs.boxClose'), tr('needs.boxClose'), true], 'up while open');
    // the far end of the heading, after the toggles
    const [arrow, fold, head] = await run("['ny-box', 'ny-folds', 'waitbox'].map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return [r.left, r.right]; })");
    if (language === 'ar') assert.ok(arrow[1] <= fold[0] && arrow[0] - head[0] < 16, `${arrow} ${fold} ${head}`);
    else assert.ok(arrow[0] >= fold[1] && head[1] - arrow[1] < 16, `${arrow} ${fold} ${head}`);

    await run("document.getElementById('ny-box').focus()");
    await key('Enter', 13, { text: '\r' });
    assert.deepEqual(await run(BOX), { height: 28, under: [], arrow: 'false', toggles: ['false'], count: '2' }, 'folded: the heading alone');
    await new Promise((done) => setTimeout(done, 250));
    assert.deepEqual(await run(name), ['BUTTON', 'button', tr('needs.boxOpen'), tr('needs.boxOpen'), false], 'down while folded');
    // a redraw leaves the keyboard on the arrow
    await run(draw({ decisions: [card(1, 90), card(2, 80), card(3, 1)], userActions: [LATER, { ...LATER, id: 'later-2' }] }));
    assert.equal(await run('document.activeElement.id'), 'ny-box');
    await key(' ', 32, { text: ' ' });
    const again = await run(BOX);
    assert.deepEqual([again.under, again.arrow, again.toggles, again.count], [['decisions', 'ny-fold-later'], 'true', ['true'], '3'], 'the lists as they were');
    assert.equal(await run('document.activeElement.id'), 'ny-box');
    assert.deepEqual(await run('window.errors'), []);
  }
});

test('in the narrowest pane the arrow stays inside the heading beside all three toggles', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  for (const language of ['en', 'ar']) {
    const { run, size } = await open(t, language);
    const pending = [{ id: 'r1', type: 'stop_test', target: '4242', status: 'pending', createdAt: ago(1) }];
    await run('schedData = null');
    await run(draw({ decisions: [card(1, 30)], userActions: [LATER], requests: pending, orphanTests: [{ pid: 4242, startedAt: ago(90), folder: 'worktrees/task-1', task: 'TASK-1' }],
      tasks: [{ id: 'TASK-9', title: 'ready one', status: 'To Do', updated_date: ago(30) }], remaining: { rows: [{ id: 'TASK-9', group: 'notStarted', reason: 'notStarted' }] } }));
    await size(481, 800);
    assert.equal((await run(BOX)).toggles.length, 3);
    const [over, head, parts] = await run(`(() => { const h = document.querySelector('.ny-h'), r = (el) => { const b = el.getBoundingClientRect(); return [b.left, b.right]; };
      return [h.scrollWidth - h.clientWidth, r(h), [document.getElementById('ny-box'), ...h.querySelectorAll('.ny-fl .num, .ny-fl svg')].map(r)]; })()`);
    assert.equal(over, 0, language);
    for (const [left, right] of parts) assert.ok(left >= head[0] && right <= head[1], `${language}: ${left} ${right} in ${head}`);
  }
});

test('a folded box stays folded when something new comes: only the count and the «new answers» mark change', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const { run } = await open(t);
  await run(draw({ decisions: [card(1, 30)] }));
  await run(click('#ny-box'));
  const notes = [{ id: 'n1', type: 'note', target: 'decision-2', comment: 'why?', message: 'Because.', status: 'done', isNew: true, stamp: 's1', createdAt: ago(20), updatedAt: ago(2) }];
  await run(draw({ decisions: [card(1, 30), card(2, 10)], notes }));
  assert.deepEqual(await run(BOX), { height: 28, under: [], arrow: 'false', toggles: [], count: '2' });
  assert.deepEqual(await run("[document.getElementById('dec-new').getClientRects().length > 0, document.getElementById('dec-new').textContent]"), [true, i18n.plural('en', 'needs.newAnswers', 1)]);
  await run(`rawState.permissionWaits = ${JSON.stringify([{ id: 'w1', agent: false, tool: 'AskUserQuestion', at: ago(3) }])}; renderHealth()`);
  assert.deepEqual(await run(BOX), { height: 28, under: [], arrow: 'false', toggles: [], count: '3' }, 'an alert that asks, by the status tiles');
});

test('a toggle on a folded box opens the box with its list; a box of toggles alone has no arrow and shows an opened list', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const { run } = await open(t);
  await run(draw({ decisions: [card(1, 30)], userActions: [LATER] }));
  for (const wasOpen of [false, true]) {
    await run(click('#ny-box'));
    await run("document.querySelector('[data-ny-fold=\"later\"]').focus()");
    await run(toggle('later'));
    const box = await run(BOX);
    assert.deepEqual([box.under, box.arrow, box.toggles], [['decisions', 'ny-fold-later'], 'true', ['true']], `the list was ${wasOpen ? 'open' : 'closed'} before`);
    assert.equal(await run('document.activeElement.dataset.nyFold'), 'later', 'the keyboard stays on the toggle');
  }
  // folded, then every card goes
  await run(click('#ny-box'));
  await run(draw({ userActions: [LATER] }));
  assert.deepEqual(await run(BOX).then((box) => [box.under, box.arrow, box.toggles]), [['ny-fold-later'], null, ['true']]);
  await run(toggle('later'));
  assert.deepEqual(await run(BOX).then((box) => [box.under, box.height]), [[], 28], 'the toggle closes its list as ever');
  await run(toggle('later'));
  assert.deepEqual(await run(BOX).then((box) => box.under), ['ny-fold-later']);
  // a card again: the choice still holds
  await run(draw({ decisions: [card(2, 5)], userActions: [LATER] }));
  assert.deepEqual(await run(BOX).then((box) => [box.under, box.arrow]), [[], 'false']);
});

test('the fold is kept over a reload; without localStorage the page works and the box starts open', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const { run, load } = await open(t);
  const again = async () => { await load(); await prepare(run); await run(draw({ decisions: [card(1, 30)] })); return run(BOX).then((box) => box.arrow); };
  await run(draw({ decisions: [card(1, 30)] }));
  await run(click('#ny-box'));
  assert.equal(await again(), 'false');
  assert.deepEqual(await run("[localStorage.getItem('monitor-needs-box'), Object.keys(localStorage).filter((key) => /wait|strip/.test(key))]"), ['shut', []]);
  await run(click('#ny-box'));
  assert.equal(await again(), 'true');

  for (const broken of [
    "Object.defineProperty(window, 'localStorage', { get() { throw new Error('refused'); } })",
    "for (const name of ['getItem', 'setItem']) Storage.prototype[name] = () => { throw new Error('refused'); }",
  ]) {
    const page = await open(t, 'en', broken);
    await page.run(draw({ decisions: [card(1, 30)] }));
    assert.equal((await page.run(BOX)).arrow, 'true', 'starts open');
    await page.run(click('#ny-box'));
    assert.equal((await page.run(BOX)).arrow, 'false');
    await page.run(click('#ny-box'));
    assert.equal((await page.run(BOX)).arrow, 'true');
    assert.deepEqual(await page.run('window.errors'), []);
  }
});

test('whatever takes the owner to a card opens the box first: the top line, the details from the feed, a row or the keyboard', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const { run, key, eventually } = await open(t);
  const decisions = Array.from({ length: 7 }, (_, i) => card(i + 1, 70 - i * 5));
  const userActions = ['Release: tag', 'Release: notes'].map((title, i) => ({ id: `step-${i}`, title, status: 'open', createdAt: ago(80 - i) }));
  const tasks = [{ id: 'TASK-9', title: 'Just a task', status: 'In Progress', updated_date: ago(30) }];
  await run(`store.set('monitor-needs-all', 'closed'); needsAll = false; ${draw({ decisions, userActions, tasks, permissionWaits: [{ id: 'w1', agent: false, tool: 'AskUserQuestion', at: ago(3) }] })}`);
  const fold = () => run("setNeedsShut(true); document.activeElement.blur()");
  const shut = "document.getElementById('waitbox').classList.contains('shut')";
  const closeAll = () => run('closeDrawer()');

  // the top line says «Needs you» off the Work page
  await fold();
  await run("setTab('feed')");
  await run(click('#as-top'));
  assert.deepEqual(await run(`[${shut}, document.body.dataset.tab, document.activeElement.id]`), [false, 'now', 'waitbox']);

  // a task that is no card of the box leaves it folded
  await fold();
  await run("openDrawer('TASK-9')");
  assert.equal(await run(shut), true);
  await closeAll();

  // a card behind «All», and a step inside a line of steps
  for (const id of ['decision-7', 'step-1']) {
    await fold();
    await run(`openDrawer('${id}')`);
    assert.equal(await run(shut), false, id);
    await closeAll();
  }

  // the feed's link, and a row anywhere else, by the keyboard
  await fold();
  await run(`renderFeed(${JSON.stringify([{ id: 'f1', at: ago(1), kind: 'need', text: 'A choice waits', ref: 'decision-1' }])}); setTab('feed')`);
  await run(click('.feed-ref'));
  assert.equal(await run(shut), false, 'the feed');
  await closeAll();
  await fold();
  await run(`(() => { const row = document.createElement('div'); row.className = 'row'; row.dataset.item = 'decision-2'; row.tabIndex = 0; document.getElementById('feed').append(row); row.focus(); })()`);
  await key('Enter', 13, { text: '\r' });
  await eventually(`!${shut}`, 'a row opened by the keyboard');
});

test('what is typed in a card stays over fold, redraw and unfold, and its boxes have their height again', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const { run, session } = await open(t);
  const question = { id: 'q-1', title: 'Which day?', isQuestion: true, status: 'open', createdAt: ago(30) };
  const one = card(1, 40);
  await run(draw({ decisions: [one], userActions: [question] }));
  await run("for (const it of document.querySelectorAll('#decisions .ny-it')) setNeedOpen(it, true)");
  const text = 'first line\nsecond line\nthird line\nfourth line';
  for (const box of ['#decisions textarea.dnote', '#decisions textarea.answer']) {
    await run(`document.querySelector('${box}').focus()`);
    await session.send('Input.insertText', { text });
    await run(`document.querySelector('${box}').setSelectionRange(2, 7)`);
  }
  const seen = "[...document.querySelectorAll('#decisions textarea.dnote, #decisions textarea.answer')].map((ta) => [ta.value, ta.selectionStart, ta.selectionEnd, ta.offsetHeight])";
  const before = await run(seen);
  await run("document.getElementById('ny-box').focus(); document.getElementById('ny-box').click()");
  await run(click('#ny-box'));
  assert.deepEqual(await run(seen), before, 'fold and unfold draw no card again: value, selection and height stay');

  // redrawn while folded, by a new state and by the status tiles
  await run(click('#ny-box'));
  await run(draw({ decisions: [one, card(2, 400)], userActions: [question] }));
  await run('for (const item of needCards) item.at = new Date(0).toISOString(); renderHealth()');
  assert.equal(await run('document.activeElement.id'), 'ny-box');
  await run(click('#ny-box'));
  const after = await run(seen);
  assert.deepEqual(after.filter(([value]) => value).map((row) => [row[0], row[3]]), before.map((row) => [row[0], row[3]]), 'the text stays, fitted again after the unfold');
  assert.deepEqual(await run('window.errors'), []);
});

// the box's lines are not seen while it is folded: the bar above it says that the work stops
test('a folded box whose work stops is said by the status bar on the Work page, and a click there opens it', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const bar = "(() => { const b = document.getElementById('as-top'); return [b.className, b.innerText.trim(), document.getElementById('waitbox').classList.contains('shut')]; })()";
  const stops = {
    'a permission wait': { permissionWaits: [{ id: 'w1', agent: false, tool: 'AskUserQuestion', at: ago(3) }] },
    'a typed question': { userActions: [{ id: 'q-1', title: 'Which day?', isQuestion: true, status: 'open', createdAt: ago(30) }] },
    'the button watcher down': { health: { items: [{ kind: 'watcher', level: 'bad' }] } },
  };
  for (const language of ['en', 'ar']) {
    const { run } = await open(t, language);
    const said = (n) => i18n.plural(language, 'strip.needsStop', n);
    const ok = i18n.translate(language, 'verdict.ok');
    for (const [name, stop] of Object.entries(stops)) {
      const arrives = async () => {
        await run(draw({ decisions: [card(1, 30)], ...stop }));
        if (stop.permissionWaits) await run(`rawState.permissionWaits = ${JSON.stringify(stop.permissionWaits)}; renderHealth()`);
      };
      // folded after the wait
      await arrives();
      await run('setNeedsShut(false)');
      assert.deepEqual(await run(bar), ['as-top ok', ok, false], `${language} ${name}: open, only the box says it`);
      await run(click('#ny-box'));
      assert.deepEqual(await run(bar), ['as-top needs', said(1), true], `${language} ${name}: folded after it came`);
      await run(click('#ny-box'));
      assert.deepEqual(await run(bar), ['as-top ok', ok, false], `${language} ${name}: unfolded again`);
      // it comes while the box is folded
      await run('rawState.permissionWaits = []; renderHealth()');
      await run(draw({ decisions: [card(1, 30)] }));
      await run(click('#ny-box'));
      assert.deepEqual(await run(bar), ['as-top ok', ok, true], `${language} ${name}: folded, nothing stops`);
      await arrives();
      assert.deepEqual(await run(bar), ['as-top needs', said(1), true], `${language} ${name}: came while folded`);
      await run(click('#as-top'));
      assert.deepEqual(await run(bar), ['as-top ok', ok, false], `${language} ${name}: the click opens the box`);
      assert.equal(await run('document.activeElement.id'), 'waitbox');
    }
    assert.deepEqual(await run('window.errors'), []);
  }
});

test('the last card goes while the keyboard is on the arrow: the keyboard goes to the box', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const { run } = await open(t);
  await run(draw({ decisions: [card(1, 30)], userActions: [LATER] }));
  await run("document.getElementById('ny-box').focus()");
  await run(draw({ userActions: [LATER] }));
  assert.equal(await run('document.activeElement.id'), 'waitbox');
});
