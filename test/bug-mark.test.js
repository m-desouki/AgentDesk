// A task labelled `bug` is told from an ordinary one at a glance: on a live row the bug stands where the row's sign stood, or before the
// number where the sign asks for the owner's answer; in Remaining it always goes before the number and the tile keeps the state (TASK-698).
// Only the label makes a bug, never the title.
const test = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, openPage } = require('./support/browser-page');
const { forScript } = require('./support/for-script');
const i18n = require('../plugin/monitor/i18n');

const taskFile = (dir, n, title, labels = []) => [`backlog/${dir}/task-${n} - Work.md`, `---\nid: TASK-${n}\ntitle: '${title}'\nstatus: To Do\n${labels.length ? `labels:\n${labels.map((label) => `  - ${label}\n`).join('')}` : ''}---\n\n## Description\n\n<!-- SECTION:DESCRIPTION:BEGIN -->\nThe total is wrong.\n<!-- SECTION:DESCRIPTION:END -->\n`];
const files = Object.fromEntries([
  taskFile('tasks', 1, 'The total is short', ['bug']), taskFile('tasks', 2, 'Bug: export the report'), taskFile('tasks', 3, 'Save does nothing', ['later', 'bug']),
  taskFile('archive/tasks', 4, 'An old fault', ['bug']),
]);

// The page keeps the state of the test: from here on no answer of the server replaces it (the details of a task are still read).
const HOLD = "{ clearTimeout(creditTimer); const realFetch = window.fetch; window.fetch = (url, ...rest) => (String(url).startsWith('/api/') && !String(url).startsWith('/api/item/') ? new Promise(() => {}) : realFetch(url, ...rest)); }";
const HELPERS = `
  var before = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
  var row = (n, change) => ({ id: 'TASK-' + n, title: 'Work ' + n, status: 'In Progress', step: 0, state: 'wait', local: true, agent: null, lastNote: '', since: before(n), times: [], ...change });
  var running = (n) => row(n, { state: 'run', agent: { id: 'exec-' + n, role: 'executor', model: 'opus', note: '', startedAt: before(5), step: 'writes the tests', progress: 40 } });
  var asking = (n) => row(n, { state: 'run', step: 1, agent: { id: 'credit-' + n, role: 'executor', model: 'sonnet', credit: true, stepKind: 'owner', step: 'x', startedAt: before(5) } });
  var show = (rows, workers = []) => { lastState = { ...lastState, pipeline: { rows, loose: [] }, workers }; renderNow(lastState); };
  var drawnBox = (html) => { const box = document.createElement('div'); box.innerHTML = html; return box.firstElementChild; };
  var signOf = (one) => { const sign = one.querySelector('.ox-st'), pre = [...one.querySelectorAll('.bug-pre')].filter((el) => !el.isConnected || el.getClientRects().length); // one of the two places of the number is hidden at any width
    return { kind: sign.className, bug: sign.getAttribute('aria-label'), tip: sign.title, drawn: sign.querySelector('.bug-body') ? 'bug' : 'sign', before: pre.map((el) => el.getAttribute('aria-label')) }; };
  var sign = (n) => signOf(document.querySelector('#now [data-item="TASK-' + n + '"]'));
  0`;
const open = async (t, language) => {
  const page = await openPage(t, { language }, { files });
  await page.load();
  await page.run(HOLD);
  await page.run(HELPERS);
  return page;
};
const colorOf = (selector) => `getComputedStyle(document.querySelector('${selector}')).color`;
const tokenColor = (name) => `(() => { const probe = document.body.appendChild(document.createElement('i')); probe.style.color = 'var(--${name})'; const found = getComputedStyle(probe).color; probe.remove(); return found; })()`;

for (const language of ['ar', 'en']) {
  const say = (key, vars) => i18n.translate(language, key, vars);

  test(`live rows: the label puts the bug in the sign's place and colour, in words too, and no row gets taller (${language})`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const { run, size } = await open(t, language);
    // TASK-3 waits for a review on record: without one the row claims none (TASK-271)
    await run("show([running(1), running(2), row(3, { step: 1, recordedWait: { on: 'review' } }), row(5, { step: 1 })])");
    const [bug, plain, waiting] = [await run('sign(1)'), await run('sign(2)'), await run('sign(3)')];
    assert.deepEqual([bug.kind, bug.drawn, bug.before], ['ox-st run is-bug', 'bug', []]);
    assert.equal(bug.bug, say('bug.sign', { state: say('pipe.run')[0] }), 'the state is still said, after the word for a bug');
    assert.equal(bug.tip, bug.bug);
    assert.deepEqual([plain.kind, plain.drawn, plain.before], ['ox-st run', 'sign', []], 'the word in a title makes no bug');
    assert.equal(plain.bug, say('pipe.run')[0]);
    assert.deepEqual([waiting.kind, waiting.drawn], ['ox-st review is-bug', 'bug']);
    assert.ok(waiting.bug.startsWith(say('bug.word')), waiting.bug);
    assert.equal(await run(colorOf('#now [data-item="TASK-1"] .ox-st')), await run(tokenColor('green')));
    assert.equal(await run(colorOf('#now [data-item="TASK-3"] .ox-st')), await run(tokenColor('blue')));
    await run("show([row(1, { state: 'fail', step: 1 })])");
    assert.equal(await run(colorOf('#now [data-item="TASK-1"] .ox-st.is-bug')), await run(tokenColor('red')));
    const heights = "[...document.querySelectorAll('#now .ox-tr')].map((one) => one.getBoundingClientRect().height)";
    for (const width of [360, 570, 1400]) {
      await size(width, 900);
      await run('show([running(1), row(3, { step: 1 }), asking(5)])');
      const marked = await run(heights);
      await run("var kept = lastState.tasks; lastState = { ...lastState, tasks: kept.map((task) => ({ ...task, labels: [] })) }; renderNow(lastState)");
      assert.deepEqual(marked, await run(heights), `${width}px`);
      await run('lastState = { ...lastState, tasks: kept }');
    }
  });

  test(`a row on credit that asks for the owner's answer keeps its sign, with the bug before the number (${language})`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const { run, size } = await open(t, language);
    await run("var held = { name: 'credit-3', role: 'executor', model: 'sonnet', credit: true, stepKind: 'owner', step: 'x', startedAt: before(5), stepAt: before(1), status: 'working', active: true, note: 'Work 3', taskId: 'TASK-3' }");
    await run('show([asking(1)], [held])');
    for (const n of [1, 3]) {
      const one = await run(`sign(${n})`);
      assert.deepEqual([one.drawn, one.before], ['sign', [say('bug.word')]], `TASK-${n}`);
    }
    for (const width of [570, 1400]) {
      await size(width, 900);
      // before the number that is shown at this width: to its right in Arabic, to its left in English
      const places = await run(`(() => { const one = document.querySelector('#now [data-item="TASK-1"]'); const pre = [...one.querySelectorAll('.bug-pre')].filter((el) => el.getClientRects().length); const num = pre[0].parentElement.querySelector('.en'); return [pre.length, pre[0].getBoundingClientRect().left, num.getBoundingClientRect().left]; })()`);
      assert.equal(places[0], 1, `${width}px: once`);
      assert.equal(places[1] > places[2], language === 'ar', `${width}px`);
    }
  });

  test(`a task on an agent's own row, and the finished rows of work on credit, a put-away task too (${language})`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const { run } = await open(t, language);
    await run("var agent = (n) => ({ name: 'exec-' + n, role: 'executor', model: 'opus', status: 'working', active: true, startedAt: before(5), note: 'Work ' + n, taskId: 'TASK-' + n })");
    await run('show([], [agent(1), agent(2)])');
    assert.deepEqual([(await run('sign(1)')).drawn, (await run('sign(2)')).drawn], ['bug', 'sign']);
    await run("var ended = (change) => ({ id: 'z', at: before(10), endedAt: before(9), outcome: 'done', model: 'sonnet', spentUsd: 1, ...change })");
    const finished = (n, change) => run(`(() => { const one = drawnBox(finishedRow('TASK-${n}', 'x', ended(${forScript(change)}))); return { ...signOf(one), label: one.getAttribute('aria-label'), title: one.title }; })()`);
    for (const n of [1, 4]) {
      const failed = await finished(n, { outcome: 'off-limits' });
      assert.deepEqual([failed.kind, failed.drawn, failed.before], ['ox-st fail is-bug', 'bug', []], `TASK-${n}`);
      assert.ok(failed.label.startsWith(`TASK-${n} · ${say('bug.word')} · x · `) && failed.title.startsWith(`${say('bug.word')} · x · `), failed.label);
    }
    const plain = await finished(2, { outcome: 'off-limits' });
    assert.deepEqual([plain.kind, plain.drawn, plain.label.startsWith('TASK-2 · x · ')], ['ox-st fail', 'sign', true]);
  });

  test(`Remaining: the tile keeps the state's sign, and the bug goes before the number in every group (${language})`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const { run } = await open(t, language);
    await run(`var listed = (n, group, change) => ({ id: 'TASK-' + n, title: 'Work ' + n, status: 'To Do', group, reason: 'notStarted', cards: { decision: 1 }, ...change })`);
    const tiles = (rows) => run(`rows = ${rows}; [...rows].map((one) => { const el = drawnBox(remRow(one)), tile = el.querySelector('.rem-ic'); return { drawn: tile.querySelector('.bug-body') ? 'bug' : 'sign', said: tile.getAttribute('aria-label'), before: [...el.querySelectorAll('.rem-1 > .bug-pre + .num')].length, words: el.querySelector('.rem-2').textContent }; })`);
    const [bug, plain, owner, deferred, waiting] = await tiles("[listed(1, 'notStarted'), listed(2, 'notStarted'), listed(1, 'owner'), listed(3, 'deferred', { reason: 'deferred' }), listed(1, 'waiting', { status: 'In Progress', reason: 'idle', waitingOn: 'TASK-2' })]");
    assert.deepEqual([bug.drawn, bug.said, bug.before], ['sign', null, 1]);
    assert.ok(bug.words.includes(say('remaining.reason').notStarted), 'the state is in words on the row');
    assert.deepEqual([plain.drawn, plain.said, plain.before], ['sign', null, 0]);
    assert.deepEqual([owner.drawn, owner.before], ['sign', 1]);
    assert.deepEqual([deferred.drawn, deferred.before], ['sign', 1]);
    assert.deepEqual([waiting.drawn, waiting.before, waiting.words], ['sign', 1, say('pipe.waitingOn', { id: 'TASK-2' })], 'the hourglass stays on a bug that waits');
  });

  test(`task rows and All tasks show the bug before the title and the number, and Remaining's sits on the number's line (${language})`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const { run } = await open(t, language);
    const marks = (html, inside) => run(`(() => { const box = document.createElement('div'); box.innerHTML = ${html}; return [...box.querySelectorAll('[data-item]')].map((one) => [one.dataset.item, one.querySelector('${inside}').firstElementChild?.className === 'bug-pre']).sort(); })()`);
    const wanted = [['TASK-1', true], ['TASK-2', false], ['TASK-3', true]];
    assert.deepEqual(await marks("lastState.tasks.map((task) => taskRow(task, 'var(--gray)')).join('')", '.title'), wanted);
    assert.deepEqual(await marks("pops['all-tasks']()", '.all-title'), wanted);
    const off = await run(`(() => { const box = drawnBox(remRow({ id: 'TASK-1', title: 'Work', status: 'To Do', group: 'owner', reason: 'notStarted', cards: { decision: 1 } })); document.getElementById('now').replaceChildren(box); const mid = (el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; }; return mid(box.querySelector('.rem-1 > .bug-pre')) - mid(box.querySelector('.rem-1 > .num')); })()`);
    assert.ok(Math.abs(off) <= 2, `${off}px off the number`);
  });

  test(`the details say the word for a bug, and put-away tasks keep their labels (${language})`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const { run, eventually, base } = await open(t, language);
    const state = await (await fetch(`${base}/api/state`)).json();
    assert.deepEqual(state.archivedTasks.map((task) => [task.id, task.labels]), [['TASK-4', ['bug']]]);
    for (const [id, word] of [['TASK-1', say('bug.word')], ['TASK-4', say('bug.word')], ['TASK-2', say('kind').task]]) {
      await run(`openDrawer('${id}')`);
      await eventually(`document.getElementById('drawer-meta').textContent.startsWith(${JSON.stringify(`${word} · ${id} · `)})`, `the details of ${id}`);
    }
  });
}
