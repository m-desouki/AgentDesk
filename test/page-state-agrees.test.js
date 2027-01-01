// TASK-712: the page's parts agree with each other. f07: an agent's number on the Agents tab is the one the Work tab shows for its
// task. f08: the greyed agent number says why. f11: a task whose result never reached the owner is not offered to start again.
const test = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, openPage } = require('./support/browser-page');

const FREEZE = `window.fetch = () => new Promise(() => {}); const at = new Date(Date.now() - 600000).toISOString();`;

test('the Agents tab shows the Work tab\'s estimate for a task\'s agent, with "≈"', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, size, load } = await openPage(t);
  await size(1400, 900);
  await load();
  await run(`${FREEZE}
    const agent = { id: 'exec-41', role: 'executor', model: 'sonnet', startedAt: at };
    lastState = { ...lastState, timing: { stage: { 'executor|sonnet': { ms: 1200000, n: 5 } } },
      workers: [{ name: 'exec-41', role: 'executor', model: 'sonnet', active: true, status: 'working', taskId: 'TASK-41', task: { title: 'Search' }, startedAt: at, lastActivity: at },
        { name: 'side-1', role: 'researcher', model: 'haiku', active: true, status: 'working', note: 'look', startedAt: at, lastActivity: at }],
      pipeline: { loose: [], rows: [{ id: 'TASK-41', title: 'Search', status: 'In Progress', step: 0, state: 'run', local: false, agent, lastNote: '', since: at, times: [] }] } };
    render(lastState)`);
  const work = await run(`document.querySelector('#now [data-prog="task:TASK-41"]').textContent`);
  assert.match(work, /^≈\d+%$/);
  assert.equal(await run(`document.querySelector('#workers [data-prog="team:exec-41"]').textContent`), work);
  // side work has no stages: still «no report», as on the Work tab
  assert.equal(await run(`document.querySelector('#workers [data-prog="team:side-1"]').textContent`), await run(`OPS.noReport`));
});

test('the greyed «most agents» number says what turns it on', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, load } = await openPage(t);
  await load();
  await run(`${FREEZE} lastState = { ...lastState, work: { parallel: false, agents: 2, paused: false } }; $('gear').click()`);
  const line = `({ off: $('set-agents-more').disabled, shown: !$('set-agents-sub').hidden, text: $('set-agents-sub').textContent })`;
  assert.deepEqual(await run(line), { off: true, shown: true, text: 'Turn on “Work in parallel” above to change this number.' });
  await run(`lastState = { ...lastState, work: { parallel: true, agents: 2, paused: false } }; renderWork()`);
  assert.deepEqual(await run(line), { off: false, shown: true, text: 'This many agents can work at the same time.' });
});

test('a task whose result never reached the owner is not ready and has no Start', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, load } = await openPage(t);
  await load();
  // Drawn and read in one turn of the page: a poll of the page cannot draw its own state over the mock one in between.
  const seen = await run(`(() => { ${FREEZE}
    const task = (id, more) => ({ id, title: 'title of ' + id, status: 'To Do', labels: [], acTotal: 0, updated_date: at, ...more });
    const lost = { resultUndelivered: { agentId: 'a1', at } };
    lastState = { ...lastState, tasks: [task('TASK-55', lost), task('TASK-56', {}), task('TASK-57', { labels: ['needs-decision'], ...lost })],
      remaining: { count: 2, owner: 0, rows: ['TASK-55', 'TASK-56'].map((id) => ({ id, title: id, status: 'To Do', group: 'notStarted', reason: 'notStarted', cards: {} })) } };
    schedData = { at, room: { heavy: { running: 0, limit: 2 }, load: { one: 1, limit: 8, cores: 8, high: false } }, idle: [], waiting: [],
      ready: ['TASK-55', 'TASK-56'].map((item) => ({ item, action: 'start-build', priority: 'medium', readyAt: at, title: item })) };
    render(lastState); renderSchedRow();
    const buttons = (id) => { const box = document.createElement('div'); box.innerHTML = drawerButtons(id); return { start: /start_task/.test(box.innerHTML), text: box.textContent }; };
    return {
      todo: [...document.querySelectorAll('#todo .row')].map((row) => row.dataset.item),
      chips: [...document.querySelectorAll('#sched .sg-chip')].map((chip) => chip.textContent),
      held: buttons('TASK-55'), free: buttons('TASK-56'),
      card: !!document.querySelector('#decisions [data-item="TASK-57"]') && !document.querySelector('#decisions').innerHTML.includes('start_task'),
    };
  })()`);
  assert.deepEqual(seen.todo, ['TASK-56']);
  assert.deepEqual(seen.chips, ['TASK-56']);
  assert.equal(seen.held.start, false);
  assert.match(seen.held.text, /result not delivered/i);
  assert.equal(seen.free.start, true);
  // its «needs a decision» card neither
  assert.equal(seen.card, true);
});
