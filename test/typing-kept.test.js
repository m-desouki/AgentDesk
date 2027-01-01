// A redraw of the «Needs you» box by the status tiles (renderHealth: an age ticks, an alert comes) keeps what is typed in a note or answer box,
// the keyboard and the selection (TASK-718). In the built page in headless Chrome, with the page's own reads cut off.
const test = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, TEST_MS, openPage } = require('./support/browser-page');

const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
const STATE = { tasks: [], decisions: [{ id: 'decision-1', title: 'Choice 1', open: true, status: 'proposed', date: ago(30) }],
  userActions: [{ id: 'q-1', title: 'Which name?', status: 'open', isQuestion: true, createdAt: ago(20) }],
  requests: [], notes: [], permissionWaits: [], health: { items: [] }, stateWarnings: [], orphanTests: [], pipeline: { rows: [], loose: [] }, net: null };

test('typing in «Needs you» survives a redraw by the status tiles: note and answer boxes keep the newest text, the focus and the selection', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const page = await openPage(t, { net: false });
  const { run, session } = page;
  await page.load();
  await page.size(1440, 900);
  await run(`(() => {
    const real = window.fetch;
    window.fetch = (url, options) => (/api\\/(state|gates|credit|schedule)/.test(url) ? new Promise(() => {}) : real(url, options));
    clearTimeout(pollTimer); clearTimeout(gatesTimer); clearTimeout(creditTimer); creditTurn += 1;
    render({ ...rawState, ...${JSON.stringify(STATE)} });
    for (const it of document.querySelectorAll('#decisions .ny-it')) setNeedOpen(it, true);
  })()`);
  const type = async (text) => { for (const char of text) await session.send('Input.insertText', { text: char }); };
  // A card ages: the box's HTML changes, so the health redraw writes it again from the cards of the last state.
  let age = 40;
  const tick = async () => {
    age += 60;
    assert.equal(await run(`(() => { const old = document.querySelector('#decisions textarea'); for (const item of needCards) item.at = '${ago(age)}'; renderHealth(); return old.isConnected; })()`), false, 'the box was written again');
  };
  const alerts = (n) => run(`rawState.permissionWaits = ${JSON.stringify(Array.from({ length: n }, (_, i) => ({ id: `w${i}`, agent: false, tool: 'AskUserQuestion', at: ago(9 - i) })))}; renderHealth()`);
  const seen = (box) => run(`(() => { const t = document.querySelector('${box}'); return { focus: document.activeElement === t, value: t.value, start: t.selectionStart, end: t.selectionEnd }; })()`);
  const held = (value, start, end = start) => ({ focus: true, value, start, end });

  for (const [box, draftsOf] of [['#decisions textarea.dnote', 'noteDrafts'], ['#decisions textarea.answer', 'drafts']]) {
    await run(`document.querySelector('${box}').focus()`);
    await type('hello');
    await run(`document.querySelector('${box}').setSelectionRange(3, 3)`);
    await tick();
    assert.deepEqual(await seen(box), held('hello', 3), `${box}: an age ticked`);
    await type('XY');
    await alerts(1);
    assert.deepEqual(await seen(box), held('helXYlo', 5), `${box}: an alert came`);
    await run(`document.querySelector('${box}').setSelectionRange(1, 4)`);
    await tick();
    assert.deepEqual(await seen(box), held('helXYlo', 1, 4), `${box}: the selection`);

    // typed after the last state, then left: the next redraw shows the newer text, not the one the cards were built with
    await run(`document.querySelector('${box}').setSelectionRange(7, 7)`);
    await type(' more');
    await run('document.activeElement.blur()');
    await tick();
    assert.equal((await seen(box)).value, 'helXYlo more', `${box}: left, then redrawn`);
    assert.equal((await seen(box)).focus, false, `${box}: a box left alone does not take the keyboard`);

    // emptied (as after a send): no redraw brings the old text back
    await run(`setDraft(${draftsOf}, document.querySelector('${box}').dataset.target, ''); document.querySelector('${box}').value = ''`);
    await run(`render(rawState)`);
    await run(`document.querySelector('${box}').focus()`);
    await type('a');
    await run(`render(rawState); document.querySelector('${box}').select()`);
    await type('b');
    await tick();
    assert.deepEqual(await seen(box), held('b', 1), `${box}: cached cards hold «a»`);
    // new lines alone are no draft, and are still kept in the box being typed in
    await run(`document.querySelector('${box}').select()`);
    await type('\n');
    await tick();
    assert.deepEqual(await seen(box), held('\n', 1), `${box}: a new line alone`);
    await run(`document.querySelector('${box}').select()`);
    await type('c');
    await run('document.activeElement.blur()');
    await alerts(0);
  }
  assert.equal(await run("document.querySelector('#decisions textarea.dnote').closest('.notebar').querySelector('.nsend').disabled"), false, 'the send button follows the text');

  // a long answer's «Full answer» button is measured again after a redraw by the status tiles
  const more = "(() => { const b = document.querySelector('#decisions [data-answer-more]'); return b ? { hidden: b.hidden, shown: !!b.offsetParent } : null; })()";
  await run(`render({ ...rawState, notes: [{ id: 'n1', type: 'note', target: 'decision-1', comment: 'why?', answer: ${JSON.stringify('Because of a long reason. '.repeat(80))}, status: 'done', isNew: false, stamp: 's1', createdAt: '${ago(20)}', updatedAt: '${ago(2)}' }] })`);
  await run("for (const it of document.querySelectorAll('#decisions .ny-it')) setNeedOpen(it, true)");
  assert.deepEqual(await run(more), { hidden: false, shown: true }, 'the long answer is cut');
  await tick();
  assert.deepEqual(await run(more), { hidden: false, shown: true }, '«Full answer» after an age ticked');
  // opened, it stays whole over the redraws until the owner closes it; closed, no redraw opens it again
  const answer = "(() => { const b = document.querySelector('#decisions [data-answer-more]'); return [b.textContent, b.getAttribute('aria-expanded'), b.hidden, b.closest('.qa-a').querySelector('.qa-t').classList.contains('cut')]; })()";
  const whole = ['Less', 'true', false, false], cut = ['Full answer', 'false', false, true];
  const press = () => run("document.querySelector('#decisions [data-answer-more]').click()");
  await press();
  for (const redraw of [tick, tick, () => alerts(1), () => run('render(rawState)'), tick]) { await redraw(); assert.deepEqual(await run(answer), whole, 'the opened answer stays open'); }
  await press();
  for (const redraw of [tick, () => alerts(0), () => run('render(rawState)'), tick]) { await redraw(); assert.deepEqual(await run(answer), cut, 'the closed answer stays closed'); }

  // the card typed in is not folded behind «All» when lines that stop the work come above it
  await run("store.set('monitor-needs-all', 'closed'); needsAll = false; document.querySelector('#decisions textarea.answer').focus()");
  await alerts(6);
  assert.equal((await seen('#decisions textarea.answer')).focus, true, 'still on screen and focused');
  assert.equal(await run("document.activeElement.closest('.ny-it').hidden || !document.activeElement.offsetParent"), false);

  // a decision the coordinator holds keeps its place in the box (decision-494) and opens there to its whole card, note box too
  await alerts(0);
  const held1 = { id: 'decision-2', title: 'Held choice', open: true, status: 'proposed', date: ago(50), withCoordinator: true };
  const holding = (...more) => run(`render({ ...rawState, decisions: ${JSON.stringify([held1, ...more])} })`);
  await holding();
  await run("setNeedOpen(document.querySelector('#decisions .ny-it[data-ny=\"decision:decision-2\"]'), true)");
  const box = '#decisions textarea.dnote[data-target="decision-2"]';
  await run(`document.querySelector('${box}').focus()`);
  await type('hello');
  await run(`document.querySelector('${box}').setSelectionRange(3, 3)`);
  const written = (change) => run(`(() => { const old = document.querySelector('${box}'); ${change}; return !old.isConnected; })()`);
  assert.equal(await written(`render({ ...rawState, decisions: ${JSON.stringify([{ ...held1, title: 'Held choice, reworded' }])} })`), true, 'the box was written again');
  assert.deepEqual(await seen(box), held('hello', 3), 'the held card: redrawn with a new state');
  // a deferred card comes: the toggles in the head are written again too
  const toggles = await run("document.getElementById('ny-folds').innerHTML");
  await holding({ ...held1, id: 'decision-3', title: 'Another', withCoordinator: false, deferred: true });
  assert.notEqual(await run("document.getElementById('ny-folds').innerHTML"), toggles, 'the toggles were written again');
  await type('XY');
  assert.deepEqual(await seen(box), held('helXYlo', 5), 'the held card: the head toggles redrawn');
  await tick();
  assert.deepEqual(await seen(box), held('helXYlo', 5), 'the held card: a redraw by the status tiles');
  await run(`document.querySelector('${box}').setSelectionRange(1, 4)`);
  await tick();
  assert.deepEqual(await seen(box), held('helXYlo', 1, 4), 'the held card: the selection');

  // a question's drawer has an answer box of its own
  await run(`render({ ...rawState, decisions: [], userActions: ${JSON.stringify(STATE.userActions)} }); setDraft(drafts, 'q-1', ''); openDrawer('q-1')`);
  const inDrawer = '#drawer-acts textarea.answer';
  await run(`document.querySelector('${inDrawer}').focus()`);
  await type('hello');
  await run(`document.querySelector('${inDrawer}').setSelectionRange(3, 3)`);
  const redrawn = (call) => run(`(() => { const old = document.querySelector('${inDrawer}'); ${call}; return !old.isConnected; })()`);
  assert.equal(await redrawn('renderDrawerActions()'), true, 'the drawer was written again');
  assert.deepEqual(await seen(inDrawer), held('hello', 3), 'the drawer, redrawn alone');
  await type('XY');
  assert.equal(await redrawn('render(rawState)'), true, 'written again with the new state');
  assert.deepEqual(await seen(inDrawer), held('helXYlo', 5), 'the drawer, redrawn with the state');
});

// TASK-713 review: each card's recommendation was written after the focus came back, and the browser, which holds a focused field in its
// place, scrolled the page by the height of those lines at every redraw. «Full answer» lost the keyboard at a redraw.
test('a redraw of «Needs you» neither scrolls the page under a note being typed nor takes the keyboard from «Full answer»', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  for (const language of ['en', 'ar']) {
    await t.test(language, async (tt) => {
      const { run, size, load, session, key } = await openPage(tt, { net: false, language });
      await load();
      const decisions = [1, 2, 3, 4].map((n) => ({ id: `decision-${n}`, title: `Choice ${n}`, open: true, status: 'proposed', date: ago(60 - n) }));
      const notes = [{ id: 'n1', type: 'note', target: 'decision-1', comment: 'why?', answer: 'Because of a long reason. '.repeat(80), status: 'done', isNew: false, stamp: 's1', createdAt: ago(20), updatedAt: ago(2) }];
      await run(`(() => {
        window.fetch = () => new Promise(() => {});
        clearTimeout(pollTimer); clearTimeout(gatesTimer); clearTimeout(creditTimer); creditTurn += 1;
        for (const n of [1, 2, 3, 4]) recommendations.set('decision-' + n, 'The first one, because it is lighter.');
        render({ ...rawState, ...${JSON.stringify({ ...STATE, decisions, notes, userActions: [] })} });
        for (const it of document.querySelectorAll('#decisions .ny-it')) setNeedOpen(it, true);
        render(rawState);
      })()`);
      const box = '#decisions textarea.dnote[data-target="decision-4"]';
      // where the page and the note box are, before and after a change that writes the box again
      const moved = (change) => run(`(async () => { const old = document.querySelector('${box}'), y = scrollY, top = old.getBoundingClientRect().top; ${change};
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        const now = document.querySelector('${box}'); return { scroll: Math.round(scrollY - y), seen: Math.round(now.getBoundingClientRect().top - top), focus: document.activeElement === now, written: now !== old }; })()`);
      const tick = 'for (const item of needCards) item.at = new Date(Date.parse(item.at) - 3600000).toISOString(); renderHealth()'; // every card an hour older, in the same order
      for (const width of [570, 1000, 1400]) {
        await size(width, 500);
        await run(`document.querySelector('${box}').scrollIntoView({ block: 'center' }); document.querySelector('${box}').focus({ preventScroll: true })`);
        await session.send('Input.insertText', { text: 'hello' });
        assert.ok(await run('scrollY') > 0 && await run("document.querySelectorAll('#decisions .rec-note').length") === 4, 'scrolled down, under cards with a recommendation');
        for (let i = 0; i < 3; i += 1) assert.deepEqual(await moved(tick), { scroll: 0, seen: 0, focus: true, written: true }, `${width} px: redraw ${i + 1}`);
        // what grows above the box itself is still made up for by the browser
        assert.equal((await moved("const line = document.createElement('div'); line.id = 'above'; line.style.height = '60px'; document.getElementById('waitbox').before(line)")).seen, 0, `${width} px: a line above the box`);
        await run("document.getElementById('above').remove()");
      }

      const button = "document.querySelector('#decisions [data-answer-more]')";
      const state = () => run(`[document.activeElement === ${button}, ${button}.getAttribute('aria-expanded'), ${button}.hidden]`);
      const redraw = async () => assert.equal(await run(`(() => { const old = ${button}; ${tick}; return old.isConnected; })()`), false, 'written again');
      await run(`${button}.focus()`);
      for (const open of ['true', 'false', 'true']) {
        await key('Enter', 13, { text: '\r' });
        assert.deepEqual(await state(), [true, open, false], 'Enter');
        await redraw();
        assert.deepEqual(await state(), [true, open, false], 'the button keeps the keyboard over a redraw by the status tiles');
        await run('render(rawState)');
        assert.deepEqual(await state(), [true, open, false], 'and over one with the state');
      }
    });
  }
});
