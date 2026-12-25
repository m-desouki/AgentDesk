// The rows under Live operations in a real browser: the bar of a running row (filled: the percentage; its mark: where the time stands), the
// time left beside it, one word for a row that does not run, and the lines over the list. A redraw neither starts a row again nor takes the
// focus from it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, openPage } = require('./support/browser-page');
const i18n = require('../plugin/monitor/i18n');

// The page keeps the state of the test: from here on no answer of the server replaces it.
const HOLD = "{ clearTimeout(creditTimer); const realFetch = window.fetch; window.fetch = (url, ...rest) => (String(url).startsWith('/api/') ? new Promise(() => {}) : realFetch(url, ...rest)); }";
const HELPERS = `
  var MINUTE = 60000, before = (minutes) => new Date(Date.now() - minutes * MINUTE).toISOString();
  var row = (n, change) => ({ id: 'TASK-' + n, title: 'Work ' + n, status: 'In Progress', step: 0, state: 'wait', local: true, agent: null, lastNote: '', since: before(n), times: [], ...change });
  var running = (n, minutes, usual, progress, change = {}) => row(n, { state: 'run', since: before(minutes), agent: { id: 'exec-' + n, role: 'executor', model: 'opus', note: '', startedAt: before(minutes), step: 'writes the tests', ...(usual ? { expectedMs: usual * MINUTE } : {}), ...(progress === null ? {} : { progress }), ...change } });
  var onCredit = (n, minutes, change = {}) => ({ name: 'credit-' + n, role: 'executor', model: 'sonnet', credit: true, stepKind: 'build', startedAt: before(minutes), stepAt: before(minutes), status: 'working', active: true, note: 'Work ' + n, taskId: 'TASK-' + n, task: { id: 'TASK-' + n, title: 'Work ' + n }, ...change });
  var show = (rows, workers = [], change = {}) => { lastState = { ...lastState, pipeline: { rows, loose: [] }, workers, timing: { byKind: {}, stage: {}, credit: { byKind: {}, all: null } }, ...change }; renderNow(lastState); renderHealth(); };
  var rowOf = (n) => document.querySelector('#now [data-item="TASK-' + n + '"]');
  var seen = (n) => { const one = rowOf(n), bar = one.querySelector('.nb-bar'), end = one.querySelector('.nb-end'); return { pct: one.querySelector('.ox-pct').textContent, fill: bar.firstChild.style.width, mark: bar.lastChild.hidden ? null : Math.round(parseFloat(bar.lastChild.style.insetInlineStart)), look: ['late', 'unknown', 'key'].filter((name) => bar.classList.contains(name)).join(), left: end.firstChild.textContent, clock: end.lastChild.textContent.replace(/:\\d\\d(?= |$)/, ':--'), said: bar.getAttribute('aria-valuetext'), now: bar.getAttribute('aria-valuenow'), step: one.querySelector('.sl').textContent }; };
  0`;
const open = async (t, language) => {
  const page = await openPage(t, { language });
  await page.load();
  await page.run(HOLD);
  await page.run(HELPERS);
  return page;
};

test('the bar and the time of a running row: on time, late, with no usual time and with no report', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run } = await open(t, 'en');
  await run('show([running(1, 30, 45, 40), running(2, 51, 45, 100), running(3, 5, 0, 40), running(4, 5, 0, null), running(5, 15, 45, null)])');
  const [one, two, three, four, five] = [await run('seen(1)'), await run('seen(2)'), await run('seen(3)'), await run('seen(4)'), await run('seen(5)')];
  assert.deepEqual(one, { pct: one.pct, fill: one.pct, mark: 67, look: '', left: '15 min left', clock: '30:-- / 45:00', said: `${one.pct} · 15 min left · usually 45:00`, now: one.pct.slice(0, -1), step: '1/3 · writes the tests' });
  assert.match(one.pct, /^\d+%$/);
  assert.deepEqual([two.mark, two.look, two.left, two.clock], [100, 'late', '6 min late', '51:-- / 45:00']);
  assert.deepEqual([three.fill, three.mark, three.look, three.left, three.clock], [three.pct, null, '', 'no estimate yet', '5:--'], 'a report with no usual time: filled, and no mark');
  assert.deepEqual([four.pct, four.fill, four.mark, four.look, four.now, four.said], ['—', '0%', null, 'unknown', null, 'no estimate yet'], 'nothing known: hatched, and a dash');
  assert.match(five.pct, /^≈\d+%$/, 'worked out from the clock: marked as an estimate');
  const colors = await run(`[getComputedStyle(rowOf(2).querySelector('.nb-end b')).color, getComputedStyle(rowOf(1).querySelector('.nb-end b')).color, (() => { const probe = document.body.appendChild(document.createElement('i')); probe.style.color = 'var(--amber)'; const found = getComputedStyle(probe).color; probe.remove(); return found; })()]`);
  assert.equal(colors[0], colors[2], 'late is amber');
  assert.notEqual(colors[1], colors[2]);
});

test('a task on credit: its usual time comes from past runs on credit, marked as approximate; without enough of them nothing is said', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run } = await open(t, 'en');
  const drawn = async (worker, credit) => { await run(`show([], [${worker}], { timing: { byKind: { 'executor|sonnet|task': { n: 9, ms: 90 * MINUTE } }, stage: {}, credit: ${JSON.stringify(credit)} } })`); return run('seen(7)'); };
  const [build, review, all] = [{ n: 4, ms: 10 * 60000 }, { n: 3, ms: 4 * 60000 }, { n: 9, ms: 20 * 60000 }];
  const none = await drawn('onCredit(7, 5)', { byKind: {}, all: null });
  assert.deepEqual([none.pct, none.look, none.left, none.clock], ['—', 'unknown,key', 'no estimate yet', '5:--'], 'the times of the agents are not borrowed');
  const own = await drawn('onCredit(7, 5)', { byKind: { 'sonnet|build': build }, all });
  assert.deepEqual([own.pct, own.mark, own.look, own.left, own.clock, own.step], ['≈50%', 50, 'key', '≈ 5 min left', '5:-- / 10:00', '1/3 · Building']);
  assert.match(await run("rowOf(7).querySelector('.nb-end').title"), /median of the 4 earlier runs on your credit with the same model/);
  const other = await drawn('onCredit(7, 5)', { byKind: { 'opus|build': build }, all });
  assert.deepEqual([other.pct, other.clock], ['≈25%', '5:-- / 20:00'], 'another model: all the runs');
  const set = await drawn('onCredit(7, 5, { expectedMs: 50 * MINUTE })', { byKind: { 'sonnet|build': build }, all });
  assert.deepEqual([set.pct, set.clock], ['≈10%', '5:-- / 50:00'], 'the time in the description wins');
  const second = await drawn("onCredit(7, 30, { stepKind: 'review', step: 'Review', stepAt: before(1), expectedMs: 50 * MINUTE })", { byKind: { 'sonnet|review': review }, all });
  assert.deepEqual([second.pct, second.clock, second.step], ['≈25%', '1:-- / 4:00', '2/3 · Review'], 'the review has a clock and a usual time of its own');
  const late = await drawn('onCredit(7, 25)', { byKind: { 'sonnet|build': build }, all });
  assert.deepEqual([late.pct, late.left, await run("document.querySelectorAll('#alerts .al').length")], ['≈95%', '15 min late', 0], 'never more than 95%, and a rough time raises no alert');
  await run("show([], [onCredit(7, 9, { stepKind: 'wait', step: 'x', stepAt: before(2) })])");
  assert.deepEqual(await run("[rowOf(7).querySelector('.nb-w').textContent, Boolean(rowOf(7).querySelector('.nb-bar'))]"), ['Waits for the service', false], 'between two tries nothing runs');
});

for (const language of ['ar', 'en']) {
  test(`a row that does not run has one word and no bar, whole at every width (${language})`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const { run, size } = await open(t, language);
    const words = i18n.translate(language, 'ops.words');
    await run(`show([row(1, { step: 1 }), row(2, { step: 2, ready: true }), row(3, { state: 'done', step: 2, status: 'Done' }), row(4, { step: 0, fix: true }), row(5, { step: 1, asks: true }), row(6, { step: 1, stopped: true }), row(7, { step: 1, waitingOn: 'TASK-1' }), row(8, { step: 4, local: false }), row(9, { step: 4, local: false, state: 'fail' }), row(10, { step: 5, local: false }), running(11, 75, 130, 40)])`);
    assert.deepEqual(await run("[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => rowOf(n).querySelector('.nb-w').textContent)"),
      [words.review, words.ready, words.done, words.fix, words.answer, words.stopped, i18n.translate(language, 'pipe.waitingOn', { id: 'TASK-1' }), words.main, i18n.translate(language, 'pipe.fail')[4], words.deploy]);
    assert.equal(await run("document.querySelectorAll('#now .ox-tr:not(.is-run) :is(.nb-bar, .ox-pct)').length"), 0);
    assert.deepEqual(await run("[...document.querySelectorAll('#now .ox-ended')].map((one) => one.dataset.item)"), ['TASK-3'], 'the line stands over what is finished');
    for (const width of [320, 390, 480, 570, 610, 640, 1000, 1400]) {
      await size(width, 900);
      assert.deepEqual(await run(`(() => { const wrong = []; const box = document.getElementById('now-sec').getBoundingClientRect();
        for (const one of document.querySelectorAll('#now .nb-w > span, #now .nb-end b, #now .nb-end small')) { const r = one.getBoundingClientRect(); if (one.scrollWidth > one.clientWidth + 1 && getComputedStyle(one).display !== 'inline') wrong.push('cut: ' + one.textContent); if (r.left < box.left || r.right > box.right) wrong.push('outside: ' + one.textContent); }
        const last = rowOf(11), end = last.querySelector('.nb-end').getBoundingClientRect(), outer = last.getBoundingClientRect();
        if (end.top - outer.top < 3 || outer.bottom - end.bottom < 3) wrong.push('no air: ' + (end.top - outer.top) + ' ' + (outer.bottom - end.bottom));
        if (document.documentElement.scrollWidth > innerWidth) wrong.push('the page is wider');
        return wrong; })()`), [], `${width}px`);
    }
  });
}

test('a redraw leaves an unchanged row alone, moves the figures of a running one in place and gives the focus back', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, session } = await open(t, 'en');
  await run('show([running(1, 30, 45, 40), running(2, 10, 45, 10), row(3, { step: 1 })])');
  await run('var first = rowOf(1), second = rowOf(2), third = rowOf(3); second.focus()');
  await run('show([running(1, 31, 45, 60), running(2, 11, 45, 20), row(3, { step: 1 })])');
  assert.deepEqual(await run('[first === rowOf(1), second === rowOf(2), third === rowOf(3), document.activeElement === rowOf(2)]'), [true, true, true, true]);
  assert.equal(await run('seen(1).left'), '14 min left', 'and yet its figures are the new ones');
  await run("show([running(1, 31, 45, 60), running(2, 11, 45, 20, { step: 'runs them' }), row(3, { step: 1 })])");
  assert.deepEqual(await run('[first === rowOf(1), second === rowOf(2), document.activeElement === rowOf(2)]'), [true, false, true], 'a new step draws that row alone, and it keeps the focus');
  await run("show([row(2, { step: 1 }), running(1, 31, 45, 60), row(3, { step: 1 })])");
  assert.equal(await run('document.activeElement === rowOf(2)'), true, 'also when the row moved and does not run any more');
  await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  assert.equal(await run("getComputedStyle(rowOf(1).querySelector('.nb-bar i')).transitionDuration"), '0s');
});

test('the lines over the list: only what goes on or needs attention, and each leads to its place', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run } = await open(t, 'en');
  const lines = "[...document.querySelectorAll('#alerts .al')].map((one) => [one.textContent.replace('View', '').trim(), one.dataset.jump || '', one.className.replace('al ', '')])";
  const quiet = "gates = { running: [], recent: [], lanes: {} }; lastState.machine = { five: 2 }; lastState.work = { parallel: true, agents: 3, paused: false, isSet: true };";
  await run(`${quiet} show([running(1, 5, 45, 10)], [])`);
  assert.deepEqual(await run(lines), []);
  assert.equal(await run("document.querySelectorAll('.hc, #hcells, #creditbar').length"), 0, 'no cells');
  await run(`gates.running = [{ id: 'MAIN', lane: 'full', startedAt: before(1), usualMs: 4 * MINUTE, streaming: false }];
    show([running(1, 5, 45, 10)], [1, 2, 3].map((n) => ({ name: 'exec-' + n, role: 'executor', model: 'opus', status: 'working', active: true, taskId: 'TASK-' + n })), { machine: { one: 25, five: 23.4, fifteen: 9, cores: 10 }, deploy: { ...lastState.deploy, commit: 'abc1234', mainHead: 'def5678', pending: [{ id: 'TASK-5', title: 'Five' }, { id: 'TASK-6', title: 'Six' }] } })`);
  assert.deepEqual(await run(lines), [['High load (23.4) on your machine', '', 'bad'], ['Gate running: MAIN · 25%', 'tests-sec', 'info'], ['2 merged tasks wait for a deploy', 'shipped-sec', 'info'], ['Agents at the limit: 3 of 3', 'now-sec', 'info']]);
  assert.deepEqual(await run("[...document.querySelectorAll('#alerts .al')].map((one) => one.title)").then((tips) => [tips[0].includes('Last minute 25'), tips[2].includes('TASK-6 · Six')]), [true, true], 'the figures behind them are in the tooltip');
  assert.match(await run("document.getElementById('verdict').textContent"), /^1 /, 'the header counts the one that is wrong');
  await run(`${quiet} lastState.deploy.pending = []; credit = { enabled: true, isReady: false, stopped: 'credit-empty', key: { saved: true }, runs: [], spentUsd: 1, since: before(9) }; credit.stopped = Object.keys(tx('credit.stops')).find((name) => name !== 'owner'); show([], [])`);
  const [stopped] = await run(lines);
  assert.match(stopped[0], /^Work on your credit stopped: /);
  await run("document.querySelector('#alerts [data-jump=\"credit\"]').click()");
  assert.equal(await run("Boolean(document.getElementById('gear-credit').getClientRects().length)"), true, 'it opens the panel of the credit');
});
