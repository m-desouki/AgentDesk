// The «Needs you» box at the top of the Work page (TASK-685, decision-445), in the built page in headless Chrome. The page's own reads are
// cut off and the state is put in by hand, so no poll draws over what a test looks at.
const test = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, TEST_MS, openPage } = require('./support/browser-page');
const i18n = require('../plugin/monitor/i18n');

const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
const card = (n, minutes, over = {}) => ({ id: `decision-${n}`, title: `Choice ${n}`, open: true, status: 'proposed', date: ago(minutes), ...over });
const STATE = { tasks: [], decisions: [], userActions: [], requests: [], notes: [], permissionWaits: [], health: { items: [] }, stateWarnings: [], orphanTests: [],
  pipeline: { rows: [], loose: [] }, net: null };

const open = async (t, language = 'en') => {
  const page = await openPage(t, { language, net: false });
  await page.load();
  // the first read of the schedule is done, so a late answer cannot take the place of the one a test puts in
  await page.eventually('schedData !== null && !schedBusy', 'the first schedule read');
  await page.size(1440, 900);
  await page.run(`(() => {
    window.posts = []; window.errors = [];
    addEventListener('error', (e) => window.errors.push(e.message));
    const real = window.fetch;
    window.fetch = (url, options) => {
      if (options?.method === 'POST') { window.posts.push(JSON.parse(options.body)); return Promise.resolve(new Response('{}', { status: 200 })); }
      return /api\\/(state|gates|credit|schedule)/.test(url) ? new Promise(() => {}) : real(url, options);
    };
    clearTimeout(pollTimer); clearTimeout(gatesTimer); clearTimeout(creditTimer); creditTurn += 1;
    window.base = { ...rawState, ...${JSON.stringify(STATE)} };
    render(window.base);
  })()`);
  return page;
};
const draw = (change) => `render({ ...window.base, ...${JSON.stringify(change)} })`;
const lines = "[...document.querySelectorAll('#decisions .ny-it')].map((el) => el.dataset.ny)";

test('the box in the browser: off the Work page the strip is not «Healthy» while the work stops, an unread answer is never folded, buttons on one row, the ready list, step groups, «Stop it»', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  for (const language of ['en', 'ar']) {
    const { run } = await open(t, language);
    const tr = (key, vars) => i18n.translate(language, key, vars);

    // 1. a permission wait in the main session is a line of «The work stops now». On the Work page the box right under the bar says so and
    // the bar does not (TASK-714); on another tab the strip's top line says so, never «Healthy», and it takes the owner to the box
    await run(draw({}));
    assert.equal(await run("document.getElementById('as-top').className"), 'as-top ok');
    await run(draw({ permissionWaits: [{ id: 'w1', agent: false, tool: 'AskUserQuestion', at: ago(3) }] }));
    assert.deepEqual(await run("[document.getElementById('as-top').className, document.getElementById('waitbox').hidden]"), ['as-top ok', false], `${language}: on the Work page only the box says it`);
    await run("setTab('feed')");
    assert.deepEqual(await run("[document.getElementById('as-top').className, document.getElementById('as-top').innerText.trim()]"), ['as-top needs', i18n.plural(language, 'strip.needsStop', 1)], `${language}: on the Feed tab, where the box is hidden`);
    await run("document.getElementById('as-top').click()");
    assert.deepEqual(await run("[document.body.dataset.tab, document.activeElement.id, document.getElementById('alerts').hidden]"), ['now', 'waitbox', true], 'to the box, and the strip stays closed');

    // 2. an answer not read yet on the 7th card, behind 5 lines that stop the work: first in its group, shown without «All», and counted
    const decisions = Array.from({ length: 7 }, (_, i) => card(i + 1, 70 - i * 5));
    const notes = [{ id: 'n1', type: 'note', target: 'decision-7', comment: 'why?', message: 'Because.', status: 'done', isNew: true, stamp: 's1', createdAt: ago(20), updatedAt: ago(2) }];
    const permissionWaits = Array.from({ length: 5 }, (_, i) => ({ id: `w${i}`, agent: false, tool: 'AskUserQuestion', at: ago(9 - i) }));
    await run(`store.set('monitor-needs-all', 'closed'); needsAll = false; ${draw({ decisions, notes, permissionWaits })}`);
    const shown = await run(lines);
    assert.equal(shown.length, 6, 'the first 5 lines, and the unread answer as well');
    assert.equal(shown[5], 'decision:decision-7', 'first in «Waits on your answer», not behind «All»');
    assert.deepEqual(await run("[document.getElementById('dec-new').hidden, document.getElementById('dec-new').textContent, document.getElementById('needs-all').hidden]"), [false, i18n.plural(language, 'needs.newAnswers', 1), false]);

    // 3. a card opened in place: every button on one row, in its order (Approve, Reject, Defer), under the text
    await run(draw({ decisions: [card(1, 30)] }));
    await run("setNeedOpen(document.querySelector('#decisions .ny-it'), true)");
    const tops = await run("[...document.querySelectorAll('#decisions .ny-d > .row > .act')].map((b) => [b.dataset.choice || b.dataset.type, Math.round(b.getBoundingClientRect().top)])");
    assert.deepEqual(tops.map(([kind]) => kind), ['accepted', 'rejected', 'defer_decision']);
    assert.equal(new Set(tops.map(([, top]) => top)).size, 1, `one row: ${JSON.stringify(tops)}`);
    const [first, last] = await run("[...document.querySelectorAll('#decisions .ny-d > .row > .act')].filter((b, i, all) => i === 0 || i === all.length - 1).map((b) => b.getBoundingClientRect().left)");
    assert.ok(language === 'ar' ? first > last : first < last, 'in reading order');

    // 4. only the ready tasks have rows: the box stays as its head with the toggle «Ready to start 1», closed; opened, the task with Start
    await run('schedData = null');
    await run(draw({ tasks: [{ id: 'TASK-9', title: 'ready one', status: 'To Do', updated_date: ago(30) }], remaining: { rows: [{ id: 'TASK-9', group: 'notStarted', reason: 'notStarted' }] } }));
    assert.deepEqual(await run("[document.querySelectorAll('#todo .row').length, document.getElementById('waitbox').hidden, document.getElementById('ny-fold-todo').hidden, document.querySelectorAll('#decisions .ny-it').length, document.getElementById('ny-calm').hidden]"), [1, false, true, 0, false]);
    assert.equal(await run("document.querySelector('[data-ny-fold=\"todo\"]').innerText.replace(/\\s+/g, ' ').trim()"), `${tr('todo.title')} 1`);
    assert.equal(await run("Math.round(document.getElementById('waitbox').getBoundingClientRect().height)"), 28, 'the head alone');
    await run("document.querySelector('[data-ny-fold=\"todo\"]').click()");
    assert.deepEqual(await run("[document.getElementById('ny-fold-todo').hidden, [...document.querySelectorAll('#todo [data-type]')].map((b) => b.dataset.type)]"), [false, ['to_decision', 'defer_task', 'cancel_task', 'start_task']]);
    await run("document.querySelector('[data-ny-fold=\"todo\"]').click()");

    // 5. steps with a shared «Prefix:» are one line, opened to each step under its short title
    const steps = ['Release: tag v2', 'Release: write the notes', 'Renew the key'].map((title, i) => ({ id: `s${i}`, title, status: 'open', createdAt: ago(40 - i) }));
    await run(draw({ userActions: steps }));
    assert.deepEqual(await run(lines), ['steps:Release', 'user:s2']);
    assert.match(await run("document.querySelector('#decisions .ny-it .ny-s').textContent"), new RegExp(i18n.plural(language, 'steps.count', 2)));
    assert.deepEqual(await run("[...document.querySelectorAll('#decisions .ny-it')[0].querySelectorAll('.ny-d .row.step .title')].map((el) => el.textContent)"), ['tag v2', 'write the notes']);

    // 6. «Stop it» on a test run left behind: once the request is in, the line waits in «Waiting for the coordinator»
    const run1 = { pid: 4242, startedAt: ago(90), folder: 'worktrees/task-1', task: 'TASK-1' };
    await run(draw({ orphanTests: [run1] }));
    assert.deepEqual(await run(lines), ['test:4242']);
    await run("document.querySelector('#decisions .ny-it [data-type=\"stop_test\"]').click()");
    assert.deepEqual(await run('window.posts.filter((p) => p.type === "stop_test").map((p) => p.target)'), ['4242']);
    await run(draw({ orphanTests: [run1], requests: [{ id: 'r1', type: 'stop_test', target: '4242', status: 'pending', createdAt: ago(0) }] }));
    assert.deepEqual(await run(lines), []);
    assert.match(await run("document.getElementById('working').textContent"), new RegExp(tr('needs.orphan.pid', { pid: '4242' })));
    assert.equal(await run("document.getElementById('waitbox').hidden"), false);
    assert.deepEqual(await run('window.errors'), []);
  }
});

// TASK-710: a task that waits on another one has no Start in the box or its drawer (the click was only refused); it says which task it waits on
// TASK-726: a title in the other direction than the page kept its end and lost its start when it was cut
test('a long title is cut at its end, whatever its direction: its first letter stays in the line', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const english = 'Show the delivery date in every order email and again on the order page, with the time zone of the shop and a note for a late parcel';
  const arabic = 'إظهار موعد التسليم في كل رسالة طلب وفي صفحة الطلب أيضا مع المنطقة الزمنية للمتجر وملاحظة للطرد المتأخر عن موعده المعتاد كل مرة';
  for (const [language, title] of [['ar', english], ['en', arabic], ['ar', arabic], ['en', english]]) {
    const { run, size } = await open(t, language);
    const tasks = [{ id: 'TASK-9', title, status: 'To Do', updated_date: ago(30) }, { id: 'TASK-10', title, status: 'To Do', labels: ['needs-decision'], updated_date: ago(30) }];
    await run('schedData = null');
    await run(draw({ tasks, decisions: [card(1, 30, { title })], userActions: [{ id: 's1', title, status: 'open', createdAt: ago(20) }, { id: 's2', title, status: 'open', deferred: true, createdAt: ago(20) }],
      remaining: { rows: [{ id: 'TASK-9', group: 'notStarted', reason: 'notStarted' }] } }));
    for (const fold of ['later', 'todo']) await run(`document.querySelector('[data-ny-fold="${fold}"]').click()`);
    await size(708, 866);
    const cut = await run(`[...document.querySelectorAll('#waitbox .ny-t')].filter((b) => b.getClientRects().length).map((b) => {
      const own = b.querySelector(':scope > [dir]'), text = own.firstChild, line = b.getBoundingClientRect();
      const seen = (from, to) => { const range = document.createRange(); range.setStart(text, from); range.setEnd(text, to); const r = range.getBoundingClientRect(), box = own.getBoundingClientRect();
        return r.left >= Math.max(box.left, line.left) - 1 && r.right <= Math.min(box.right, line.right) + 1; };
      return [own.scrollWidth > own.clientWidth, seen(0, 1), seen(text.length - 1, text.length)];
    })`);
    assert.equal(cut.length, 5, `${language}: the card, the step, the triage line, the ready row and the deferred row`);
    assert.deepEqual(cut, Array(5).fill([true, true, false]), `${language} page, ${title === english ? 'English' : 'Arabic'} title: cut, its start seen, its end not`);
  }
});

// The line after a title: an id in it is whole while the title can still give way, and any cut text keeps its start
test('the line after a title keeps its start: an id is whole, and a cut text is cut at its end', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const english = 'Show the delivery date in every order email and again on the order page, with the time zone of the shop and a note for a late parcel';
  const arabic = 'إظهار موعد التسليم في كل رسالة طلب وفي صفحة الطلب أيضا مع المنطقة الزمنية للمتجر وملاحظة للطرد المتأخر عن موعده المعتاد كل مرة';
  for (const [language, long] of [['ar', english], ['en', arabic], ['ar', arabic], ['en', english]]) {
    const { run, size } = await open(t, language);
    const request = (target, status) => ({ id: `r-${target}`, type: 'start_task', target, status, message: long, createdAt: ago(20), updatedAt: ago(2) });
    await run('schedData = null');
    await run(draw({ tasks: [{ id: 'TASK-9', title: long, status: 'To Do', updated_date: ago(30) }],
      decisions: [card(7, 30, { title: long }), card(8, 29, { title: long, summary: long }), card(9, 28, { title: 'x' })],
      userActions: [{ id: 's1', title: long, detail: long, status: 'open', createdAt: ago(20) }],
      requests: [request('TASK-9', 'rejected'), { ...request('decision-9', 'picked'), type: 'decide' }],
      remaining: { rows: [{ id: 'TASK-9', group: 'notStarted', reason: 'notStarted' }] } }));
    for (const fold of ['working', 'todo']) await run(`document.querySelector('[data-ny-fold="${fold}"]').click()`);
    await size(708, 866);
    const read = await run(`[...document.querySelectorAll('#waitbox .ny-s')].filter((line) => line.getClientRects().length).map((line) => {
      const within = (r, box) => r.left >= box.left - 1 && r.right <= box.right + 1;
      const seen = (own, end) => {
        const walk = document.createTreeWalker(own, NodeFilter.SHOW_TEXT), nodes = [];
        while (walk.nextNode()) nodes.push(walk.currentNode);
        const node = end ? nodes.at(-1) : nodes[0], range = document.createRange();
        range.setStart(node, end ? node.length - 1 : 0); range.setEnd(node, end ? node.length : 1);
        const r = range.getBoundingClientRect();
        return within(r, own.getBoundingClientRect()) && within(r, line.getBoundingClientRect());
      };
      const id = line.querySelector(':scope > .en');
      return { key: line.closest('[data-item]')?.dataset.item, id: id ? id.scrollWidth <= id.clientWidth && within(id.getBoundingClientRect(), line.getBoundingClientRect()) : null,
        cut: [...line.querySelectorAll(':scope > bdi, .ny-msg')].filter((own) => own.scrollWidth > own.clientWidth).map((own) => [seen(own, false), seen(own, true)]) };
    })`);
    const where = `${language} page, ${long === english ? 'English' : 'Arabic'} words: ${JSON.stringify(read)}`;
    assert.deepEqual(read.map((line) => line.key).sort(), ['TASK-9', 'decision-7', 'decision-8', 'decision-9', 's1'], where);
    for (const line of read) {
      if (line.key !== 's1') assert.equal(line.id, true, `the id is whole: ${where}`);
      if (line.key !== 'decision-7') assert.deepEqual(line.cut, [[true, false]], `cut at its end: ${where}`);
    }
  }
});

test('the state of your click stays on one line: words and message each cut with «…», nothing drawn over anything, an old mark whole or only named', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const long = 'Will start after TASK-12 is merged, because both change the same checkout file and the gate takes a while';
  const broken = `Will start after TASK-12 is merged.\nSecond line   with spaces. ${long}`;
  const failed = 'Not sent: the server is not answering, try again after it is back up and running';
  for (const language of ['en', 'ar']) {
    const { run, size } = await open(t, language);
    const task = (id, title = 'a long title of a task that goes on and on past any room a line of this box could have') => ({ id, title, status: 'To Do', updated_date: ago(30) });
    const request = (target, status, message, minutes = 2) => ({ id: `r-${target}`, type: 'start_task', target, status, message, createdAt: ago(minutes + 1), updatedAt: ago(minutes) });
    const tasks = [task('TASK-1'), task('TASK-2'), task('TASK-3'), task('TASK-4'), task('TASK-5', 'short')];
    await run('schedData = null');
    await run(draw({ tasks, requests: [request('TASK-1', 'rejected', broken), request('TASK-2', 'picked', long, 60 * 30), request('TASK-4', 'picked', broken), request('TASK-5', 'picked', 'ok', 60 * 30)],
      remaining: { rows: ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-5'].map((id) => ({ id, group: 'notStarted', reason: 'notStarted' })) } }));
    await run(`setSendError('TASK-3', ${JSON.stringify(failed)}); render(window.base = { ...window.base, tasks: ${JSON.stringify(tasks)}, requests: [...requestsByTarget.values()], remaining: { rows: ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-5'].map((id) => ({ id, group: 'notStarted', reason: 'notStarted' })) } })`);
    for (const fold of ['working', 'todo']) await run(`document.querySelector('[data-ny-fold="${fold}"]').click()`);
    for (const width of [708, 1440]) {
      await size(width, 866);
      const rows = await run(`[...document.querySelectorAll('#waitbox .ny-state')].filter((el) => el.getClientRects().length).map((state) => {
        const row = state.closest('[data-item]'), frame = state.getBoundingClientRect();
        const walk = document.createTreeWalker(state, NodeFilter.SHOW_TEXT), drawn = [], unmarked = [];
        while (walk.nextNode()) {
          const node = walk.currentNode;
          if (!node.data.trim()) continue;
          const range = document.createRange(); range.selectNodeContents(node);
          const full = range.getBoundingClientRect();
          if (full.top >= frame.bottom - 2) continue;
          let left = full.left, right = full.right, box = null;
          for (let el = node.parentElement; el !== row; el = el.parentElement) {
            const style = getComputedStyle(el);
            if (!box && style.display !== 'inline') box = style;
            if (style.overflowX !== 'visible') { const r = el.getBoundingClientRect(); left = Math.max(left, r.left); right = Math.min(right, r.right); }
          }
          if (right - left < 1) continue;
          if (full.right - full.left - (right - left) > 1 && !(box && box.textOverflow === 'ellipsis' && !box.display.includes('flex'))) unmarked.push(node.data);
          drawn.push({ text: node.data, left, right });
        }
        drawn.sort((a, b) => a.left - b.left);
        const old = state.querySelector('.stale');
        const mark = old && (() => { const r = old.getBoundingClientRect(); return r.top >= frame.bottom - 2 ? 'away' : r.left >= frame.left - 0.5 && r.right <= frame.right + 0.5 && old.scrollWidth <= old.clientWidth + 1 ? 'whole' : 'cut'; })();
        return { id: row.dataset.item, height: Math.round(row.getBoundingClientRect().height), unmarked, over: drawn.filter((part, i) => i && part.left < drawn[i - 1].right - 1).map((part) => part.text),
          mark, tip: row.querySelector('.ny-tt').title, name: row.getAttribute('aria-label') };
      })`);
      const where = `${language} ${width}: ${JSON.stringify(rows)}`;
      assert.deepEqual(rows.map((row) => row.id).sort(), ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4', 'TASK-5'], where);
      for (const row of rows) {
        assert.deepEqual([row.height, row.unmarked, row.over], [29, [], []], `${row.id} ${where}`);
        assert.notEqual(row.mark, 'cut', `${row.id} ${where}`);
      }
      const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
      assert.equal(await run("getComputedStyle(document.querySelector('#todo .req.err .ny-words')).direction"), 'ltr', `an English send error is cut at its end: ${where}`);
      assert.ok(await run("parseFloat(getComputedStyle(document.querySelector('#todo .req .ny-words > .eic')).marginInlineEnd) > 0"), `the icon keeps its space: ${where}`);
      assert.equal(byId['TASK-5'].mark, 'whole', where);
      for (const [id, message] of [['TASK-1', broken], ['TASK-2', long]]) {
        for (const said of [byId[id].tip, byId[id].name]) assert.ok(said.includes(`\u2068${message}\u2069`), `the message is isolated: ${where}`);
      }
      for (const said of [byId['TASK-2'].tip, byId['TASK-2'].name]) assert.ok(said.includes(i18n.translate(language, 'req.stale')), where);
    }
  }
});

test('a ready row\'s id, count and age stand on one line', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  for (const language of ['en', 'ar']) {
    const { run, size } = await open(t, language);
    await run('schedData = null');
    await run(draw({ tasks: [{ id: 'TASK-9', title: 'a ready task', status: 'To Do', updated_date: ago(190), acDone: 2, acTotal: 5 }],
      remaining: { rows: [{ id: 'TASK-9', group: 'notStarted', reason: 'notStarted' }] } }));
    await run(`document.querySelector('[data-ny-fold="todo"]').click()`);
    await size(708, 866);
    // the bottoms of the digits' boxes: the fonts are of one family and differ by half a size
    const [id, ...marks] = await run(`[...document.querySelectorAll('#todo .ny-s > .en, #todo .ny-m')].map((el) => { const range = document.createRange(); range.selectNodeContents(el); return range.getBoundingClientRect().bottom; })`);
    assert.equal(marks.length, 2, language);
    for (const bottom of marks) assert.ok(Math.abs(bottom - id) <= 1.5, `${language}: the id ends at ${id}, a mark at ${bottom}`);
  }
});

test('a task that needs a decision and waits on another has no Start: it names that task and keeps Defer and Cancel', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  for (const language of ['en', 'ar']) {
    const { run } = await open(t, language);
    const task = (n, over = {}) => ({ id: `TASK-${n}`, title: `Task ${n}`, status: 'To Do', labels: ['needs-decision'], updated_date: ago(30 - n), ...over });
    await run(draw({ tasks: [task(8, { startWait: { waitingOn: 'TASK-3', waitingMore: 4 } }), task(9)] }));
    const buttons = (id) => run(`[...document.querySelectorAll('#decisions .ny-it[data-ny="task:${id}"] [data-type]')].map((b) => b.dataset.type)`);
    assert.deepEqual(await buttons('TASK-8'), ['defer_task', 'cancel_task'], language);
    assert.ok((await buttons('TASK-9')).includes('start_task'), 'a task that waits on nothing keeps it');
    const words = i18n.translate(language, 'pipe.waitingOn', { id: i18n.plural(language, 'pipe.waitingIds', 4, { id: 'TASK-3' }) });
    const text = await run(`document.querySelector('#decisions .ny-it[data-ny="task:TASK-8"]').textContent`);
    assert.ok(text.replace(/[\u2066-\u2069]/g, '').includes(words.replace(/[\u2066-\u2069]/g, '')), text);
    assert.deepEqual(await run("[drawerButtons('TASK-8').includes('start_task'), drawerButtons('TASK-9').includes('start_task')]"), [false, true]);
  }
});

// TASK-714 (decision-499): the box is drawn only when it holds something; its folds are toggles at the end of its head, closed on every
// page load and open only for the visit; an opened fold's rows are the box's own lines, the button in the cards' column.
test('the box: not drawn when empty; the folds are head toggles, closed on load, open across redraws, their rows in the box\'s line style', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  for (const language of ['en', 'ar']) {
    const { run, load, eventually } = await open(t, language);
    const tr = (key, vars) => i18n.translate(language, key, vars);
    await run('schedData = null');
    await run(draw({}));
    assert.deepEqual(await run("[document.getElementById('waitbox').hidden, document.getElementById('as-calm').hidden, document.getElementById('as-calm').textContent]"), [true, false, `· ${tr('needs.empty')}`], `${language}: no box, the bar says nothing needs you`);
    assert.equal(await run("document.querySelectorAll('.ny-foot').length"), 0, 'no foot bar');

    const deferred = card(9, 40, { deferred: true });
    await run(draw({ decisions: [card(1, 30), deferred] }));
    assert.deepEqual(await run("[document.getElementById('waitbox').hidden, document.getElementById('as-calm').hidden, document.getElementById('ny-fold-later').hidden]"), [false, true, true], 'a card: the box, the fold closed');
    const toggle = "document.querySelector('[data-ny-fold=\"later\"]')";
    assert.deepEqual(await run(`[${toggle}.innerText.replace(/\\s+/g, ' ').trim(), ${toggle}.getAttribute('aria-expanded'), !!${toggle}.closest('.ny-h')]`), [`${tr('later.title')} 1`, 'false', true], 'a toggle at the end of the head');
    await run(`${toggle}.click()`);
    assert.deepEqual(await run(`[${toggle}.getAttribute('aria-expanded'), document.getElementById('ny-fold-later').hidden]`), ['true', false]);
    // the deferred row: the box's line, its button in the same column as the card's main button
    const cols = await run(`(() => { const main = document.querySelector('#decisions .ny-main').getBoundingClientRect(), mine = document.querySelector('#later .ny-main').getBoundingClientRect(), row = document.querySelector('#later .row'), button = row.querySelector('.act');
      return [Math.round(main.left), Math.round(main.width), Math.round(mine.left), Math.round(mine.width), Math.round(row.getBoundingClientRect().height) - Math.round(document.querySelector('#decisions .ny-ln').getBoundingClientRect().height), Math.round(button.getBoundingClientRect().height), getComputedStyle(row.querySelector('.ny-t')).fontSize, button.dataset.type]; })()`);
    assert.deepEqual(cols.slice(2), [cols[0], cols[1], 0, 22, '12px', 'undefer_decision'], `${language}: the same column, the same row height as a card's line: ${cols}`);
    // open across the redraws of the visit
    await run(draw({ decisions: [card(1, 30), deferred] }));
    assert.equal(await run("document.getElementById('ny-fold-later').hidden"), false, 'still open after a redraw');
    // only the deferred card: the head says nothing needs you, and keeps its toggle
    await run(draw({ decisions: [deferred] }));
    assert.deepEqual(await run("[document.getElementById('waitbox').hidden, document.getElementById('ny-calm').hidden, document.querySelectorAll('#decisions .ny-it, #decisions .empty').length]"), [false, false, 0]);
    assert.equal(await run("getComputedStyle(document.getElementById('waitbox')).borderInlineStartColor"), 'rgba(0, 0, 0, 0)', 'only folds: no amber start bar');

    // a reload: closed, and nothing kept in this browser
    assert.deepEqual(await run("Object.keys(localStorage).filter((key) => /wait|strip/.test(key))"), []);
    await load();
    await eventually("!!document.getElementById('waitbox')", 'the page again');
    await run(`(() => { const real = window.fetch; window.fetch = (url, options) => (/api\\/(state|gates|credit|schedule)/.test(url) && options?.method !== 'POST' ? new Promise(() => {}) : real(url, options));
      clearTimeout(pollTimer); clearTimeout(gatesTimer); clearTimeout(creditTimer); creditTurn += 1; schedData = null;
      render({ ...rawState, ...${JSON.stringify(STATE)}, decisions: [${JSON.stringify(deferred)}] }); })()`);
    assert.deepEqual(await run(`[${toggle}.getAttribute('aria-expanded'), document.getElementById('ny-fold-later').hidden]`), ['false', true], `${language}: closed after a reload`);
  }
});

// TASK-714 review: the head toggles answer the keyboard, keep the focus over a redraw, and a decision the coordinator holds keeps its
// whole card (its options, its note box, «Details and recommendation») behind its line, which stays in its place in the box (TASK-713 f01).
test('the head toggles open and close with Enter and Space and keep the focus; a decision the coordinator holds opens in place to its whole card', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  for (const language of ['en', 'ar']) {
    const { run, key } = await open(t, language);
    const tr = (k, vars) => i18n.translate(language, k, vars);
    await run('schedData = null');
    const held = card(5, 50, { withCoordinator: true, options: ['Blue', 'Red'] });
    await run(draw({ decisions: [card(9, 40, { deferred: true }), held] }));
    const state = (fold) => run(`[document.querySelector('[data-ny-fold="${fold}"]').getAttribute('aria-expanded'), document.getElementById('ny-fold-${fold}').hidden, document.activeElement?.dataset.nyFold || document.activeElement?.tagName]`);
    await run("document.querySelector('[data-ny-fold=\"later\"]').focus()");
    await key('Enter', 13, { text: '\r' });
    assert.deepEqual(await state('later'), ['true', false, 'later'], `${language}: Enter opens it and the focus stays on it`);
    await key(' ', 32, { text: ' ', code: 'Space' });
    assert.deepEqual(await state('later'), ['false', true, 'later'], `${language}: Space closes it`);
    await run(draw({ decisions: [card(9, 40, { deferred: true }), held] }));
    assert.equal(await run("document.activeElement?.dataset.nyFold"), 'later', 'still focused after a redraw');

    // decision-494 (TASK-713 f01): the held decision stays a line of the box among «Waits on your reply», marked, not counted, and is
    // not in «Waiting for the coordinator» (that fold holds only the owner's clicks)
    assert.equal(await run("!!document.querySelector('[data-ny-fold=\"working\"]')"), false, 'no fold for a held decision');
    const line = "document.querySelector('#decisions .ny-it[data-ny=\"decision:decision-5\"]')";
    assert.deepEqual(await run(`[${line}.querySelector('.ny-coord')?.textContent, ${line}.querySelector('.ny-s').textContent.includes(${JSON.stringify(tr('decision.coordNoReply'))}), document.getElementById('dec-cnt').textContent]`),
      [tr('decision.noteWithCoordinator'), true, '0'], `${language}: the mark, «no reply yet», and not counted`);
    assert.equal(await run(`${line}.querySelector('.ny-main .act').textContent.trim().length > 0`), true, 'a main button');
    assert.equal(await run(`Math.round(${line}.querySelector('.ny-main').getBoundingClientRect().width)`), 140);
    await run(`${line}.querySelector('[data-ny-open]').click()`);
    const opened = await run(`(() => { const it = ${line}, d = it.querySelector('.ny-d'); const shown = (el) => !!el && el.getClientRects().length > 0;
      return { open: !d.hidden, note: shown(d.querySelector('textarea.dnote')), options: [...d.querySelectorAll('.act[data-choice], .act[data-type="defer_decision"]')].filter(shown).map((b) => b.dataset.choice || b.dataset.type), more: shown(d.querySelector('[data-open-item]')) }; })()`);
    assert.deepEqual(opened, { open: true, note: true, options: ['accepted', 'accepted', 'rejected', 'defer_decision'], more: true }, `${language}: ${JSON.stringify(opened)}`);
    // it stays opened over a redraw, and the note box takes text
    await run(draw({ decisions: [card(9, 40, { deferred: true }), held] }));
    assert.equal(await run(`!${line}.querySelector('.ny-d').hidden`), true, 'still open after a redraw');
    await run(`${line}.querySelector('textarea.dnote').focus()`);
    await key('a', 65, { text: 'a' });
    assert.equal(await run(`${line}.querySelector('textarea.dnote').value`), 'a');
    assert.deepEqual(await run('window.errors'), []);
  }
});

// A ready task's line: the state of your click first, then criteria count, age and tags in the room left, whole ones only; all of it in
// the row's tooltip and name. And a finished task's line says nothing about a refused click.
test('a ready task\'s line keeps the state of your click, draws whole marks and names the rest; a finished task shows no refused click', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  for (const language of ['en', 'ar']) {
    const { run, size } = await open(t, language);
    const task = (id, title, extra = {}) => ({ id, title, status: 'To Do', updated_date: ago(190), acDone: 2, acTotal: 5, ...extra });
    const tagged = { mergedOnMain: { commit: 'abc1234', date: ago(60) }, statusNote: { finished: true }, check: { result: 'failed', at: ago(30), commit: 'abc1234' }, branch: 'b' };
    const tasks = [task('TASK-1', 'refused one'), task('TASK-2', 'waiting one', { ownerSettled: false }), task('TASK-3', 'all tags', tagged), task('TASK-4', 'none', { acTotal: 0 }),
      task('TASK-5', 'a very long title of a task that goes on and on past any room a line of this box could ever have for it', tagged),
      { id: 'TASK-10', title: 'finished one', status: 'Done', updated_date: ago(30) }];
    const request = (target, status, message) => ({ id: `r-${target}`, type: 'start_task', target, status, message, createdAt: ago(20), updatedAt: ago(2) });
    const requests = [request('TASK-1', 'rejected', 'choose on the card first'), request('TASK-2', 'picked', 'after TASK-1'), request('TASK-5', 'rejected', 'choose on the card first'), request('TASK-10', 'rejected', 'choose on the card')];
    await run('schedData = null');
    await run(draw({ tasks, requests, remaining: { rows: tasks.slice(0, 5).map((x) => ({ id: x.id, group: 'notStarted', reason: 'notStarted' })) } }));
    await run("document.querySelector('[data-ny-fold=\"todo\"]').click()");
    for (const width of [708, 1000, 1440]) {
      await size(width, 866);
      const rows = await run(`[...document.querySelectorAll('#todo .row')].map((row) => {
        const rect = (el) => el.getBoundingClientRect();
        const inside = (a, b) => a.width > 0 && a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 2 && a.bottom <= b.bottom + 2;
        const sub = rect(row.querySelector('.ny-s')), box = row.querySelector('.ny-marks'), state = row.querySelector('.ny-state'), title = row.querySelector('.ny-t');
        const parts = [...row.children].filter((el) => el.getClientRects().length).map(rect).sort((a, b) => a.left - b.left);
        let word = true;
        if (state) {
          const text = document.createTreeWalker(state.querySelector('.req, .waitline'), NodeFilter.SHOW_TEXT);
          let node = text.nextNode(); while (node && node.data.trim().length < 3) node = text.nextNode();
          const range = document.createRange(); range.setStart(node, 0); range.setEnd(node, 3);
          word = inside(rect(range), rect(state)) && inside(rect(range), sub);
        }
        const marks = [...row.querySelectorAll('.ny-m')].map((el) => ({ drawn: rect(el).top < rect(box).bottom - 2, whole: inside(rect(el), rect(box)) && inside(rect(el), sub) }));
        return { id: row.dataset.item, height: Math.round(rect(row).height), overlap: parts.some((part, i) => i && part.left < parts[i - 1].right - 0.5),
          idSeen: inside(rect(row.querySelector('.ny-s > .en')), sub), state: state ? state.textContent.replace(/^· /, '').trim() : '', word, marks,
          title: [rect(title).width, Math.min(title.scrollWidth, 60)], tip: row.querySelector('.ny-tt').title, name: row.getAttribute('aria-label'),
          names: [...row.querySelectorAll('.ny-m .tag')].map((el) => el.getAttribute('aria-label')), roles: [...row.querySelectorAll('.ny-m .tag')].map((el) => el.getAttribute('role')),
          buttons: [...row.querySelectorAll('[data-type]')].map((b) => b.dataset.type) };
      })`);
      assert.equal(rows.length, 5);
      for (const row of rows) {
        const where = `${language} ${width} ${row.id}: ${JSON.stringify(row)}`;
        assert.deepEqual([row.height, row.overlap, row.idSeen, row.word], [29, false, true, true], where);
        assert.deepEqual(row.buttons.slice(-4), row.id === 'TASK-2' ? [] : ['to_decision', 'defer_task', 'cancel_task', 'start_task'], where);
        assert.ok(row.title[0] >= row.title[1] - 0.5, `the title keeps its start: ${where}`);
        assert.ok(row.marks.every((mark) => !mark.drawn || mark.whole), `a drawn mark is whole: ${where}`);
        assert.equal(row.tip, row.name, where);
        for (const part of [row.id, ...row.names, ...(row.state ? [row.state] : []), ...(row.id === 'TASK-4' ? [] : [i18n.translate(language, 'task.ac', { done: 2, total: 5 })])]) assert.ok(row.tip.replace(/[\u2068\u2069]/g, '').includes(part), `named: ${part} in ${where}`);
        assert.ok(row.roles.every((role) => role === 'img'), where);
      }
      const [refused, waiting, all, none] = ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4'].map((id) => rows.find((row) => row.id === id));
      assert.match(refused.state, /choose on the card first/);
      assert.match(waiting.state, /TASK-1/);
      assert.deepEqual([none.state, all.state, all.names.length], ['', '', 3]);
      assert.ok(none.marks.every((mark) => mark.drawn), `${language} ${width}: the age alone always fits`);
      if (width === 1440) assert.ok(all.marks.every((mark) => mark.drawn), `${language}: wide, all of them: ${JSON.stringify(all)}`);
    }
    const rejected = i18n.translate(language, 'req').rejected.replace(/^\S+ /, '');
    assert.ok((await run("document.querySelector('#todo [data-item=\"TASK-1\"]').textContent")).includes(rejected), 'a task that waits still shows the refusal');
    const done = await run("document.querySelector('#done [data-item=\"TASK-10\"]').textContent");
    assert.doesNotMatch(done, new RegExp(`${rejected}|choose on the card`), 'the finished one does not');
  }
});
