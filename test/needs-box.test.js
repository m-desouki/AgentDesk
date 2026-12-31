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

test('the box in the browser: the strip is not «Healthy» while the work stops, an unread answer is never folded, buttons on one row, the ready list, step groups, «Stop it»', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  for (const language of ['en', 'ar']) {
    const { run } = await open(t, language);
    const tr = (key, vars) => i18n.translate(language, key, vars);

    // 1. a permission wait in the main session is a line of «The work stops now»: the strip's top line says so, never «Healthy», and it
    // takes the owner to the box from another tab
    await run(draw({}));
    assert.equal(await run("document.getElementById('as-top').className"), 'as-top ok');
    await run(draw({ permissionWaits: [{ id: 'w1', agent: false, tool: 'AskUserQuestion', at: ago(3) }] }));
    assert.deepEqual(await run("[document.getElementById('as-top').className, document.getElementById('as-top').innerText.trim()]"), ['as-top needs', i18n.plural(language, 'strip.needsStop', 1)], language);
    await run("setTab('feed')");
    assert.equal(await run("document.getElementById('as-top').className"), 'as-top needs', 'on the Feed tab too, where the box is hidden');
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

    // 4. only the ready tasks' fold has rows: the box stays, so the list is still there
    await run('schedData = null');
    await run(draw({ tasks: [{ id: 'TASK-9', title: 'ready one', status: 'To Do', updated_date: ago(30) }], remaining: { rows: [{ id: 'TASK-9', group: 'notStarted', reason: 'notStarted' }] } }));
    assert.deepEqual(await run("[document.querySelectorAll('#todo .row').length, document.getElementById('waitbox').hidden, document.getElementById('todo-fold').hidden, document.querySelectorAll('#decisions .ny-it').length]"), [1, false, false, 0]);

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
