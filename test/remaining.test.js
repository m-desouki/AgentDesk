// «Remaining»: the wait reason of every open task comes from real state (lib/remaining.js), and the page draws the
// block right under the live operations, folds it, and remembers the fold.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { remainingTasks, lastRunsOf, taskRefs } = require('../plugin/monitor/lib/remaining');
const { askedByDecision, ownerWaiting } = require('../plugin/monitor/lib/owner-wait');
const { buildSnapshot } = require('../plugin/monitor/lib/scheduler/inputs');
const i18n = require('../plugin/monitor/i18n');

const NOW = Date.parse('2026-11-29T12:00:00Z');
const HOUR = 3600 * 1000;
const base = { now: NOW, staleAfterMs: 6 * HOUR };
const task = (n, extra = {}) => ({ id: `TASK-${n}`, title: `task ${n}`, status: 'To Do', labels: [], ...extra });
const reasonOf = (result, id) => result.rows.find((r) => r.id === id);

test('a result on Console credit that nobody has looked at is a group of its own, not a task that has not started', () => {
  const tasks = [{ id: 'TASK-1', status: 'To Do', labels: ['credit-ok'] }, { id: 'TASK-2', status: 'To Do' }, { id: 'TASK-3', status: 'In Progress' }, { id: 'TASK-4', status: 'To Do', labels: ['later'] }];
  const { rows } = remainingTasks({ tasks, creditResults: new Set(['TASK-1', 'TASK-3', 'TASK-4']), lastRunByTask: new Map([['TASK-1', 'done']]) });
  assert.deepEqual(rows.map((row) => [row.id, row.group, row.reason]), [['TASK-1', 'review', 'credit'], ['TASK-3', 'review', 'credit'], ['TASK-2', 'notStarted', 'notStarted'], ['TASK-4', 'deferred', 'deferred']]);
});

test('Done tasks are left out; every other status is listed', () => {
  const result = remainingTasks({ ...base, tasks: [task(1), task(2, { status: 'In Progress' }), task(3, { status: 'Done' })] });
  assert.deepEqual(result.rows.map((r) => r.id), ['TASK-1', 'TASK-2']);
  assert.equal(result.count, 2);
});

test('an open decision naming the task in its title puts it in the owner group; a user action by its title or its task field', () => {
  const result = remainingTasks({
    ...base,
    tasks: [task(10), task(11), task(12), task(13)],
    decisions: [{ id: 'decision-1', title: 'TASK-10: which layout?', open: true }, { id: 'decision-2', title: 'closed one TASK-13', open: false }],
    userActions: [{ id: 'renew', title: 'Renew the cert for task-11', status: 'open' }, { id: 'play', title: 'Upload the listing', task: 'TASK-12', status: 'open' }],
  });
  assert.deepEqual(['TASK-10', 'TASK-11', 'TASK-12'].map((id) => [reasonOf(result, id).group, reasonOf(result, id).cards]), [['owner', { decision: 1 }], ['owner', { action: 1 }], ['owner', { action: 1 }]]);
  assert.equal(reasonOf(result, 'TASK-13').kind, 'idle', 'a closed decision waits on nobody');
  assert.deepEqual(result.rows.map((r) => r.id), ['TASK-10', 'TASK-11', 'TASK-12', 'TASK-13'], 'the owner group first');
  assert.equal(result.count, 4);
});

test('a waiting card that names no task is never listed or put on a task', () => {
  const result = remainingTasks({
    ...base,
    tasks: [task(20), task(21, { status: 'In Progress' })],
    decisions: [{ id: 'decision-398', title: 'iPhone app: start now or later?', open: true }, { id: 'decision-399', title: 'Pick the palette', open: true }],
    userActions: [{ id: 'play-apply', title: 'Apply for production on Google Play', status: 'open' }],
    shownTaskIds: new Set(['TASK-21']),
  });
  assert.deepEqual(result.rows.map((r) => r.id), ['TASK-20'], 'TASK-21 has an agent: «Live operations» shows it');
  assert.equal(result.count, 1);
  assert.equal(reasonOf(result, 'TASK-20').kind, 'idle', 'the untied cards are not put on a task');
});

test('a deferred, closed, done or already-clicked card is not shown and not counted, tied or not', () => {
  const requestsByTarget = new Map([
    ['decision-2', { type: 'decide', status: 'pending', createdAt: new Date(NOW - HOUR).toISOString() }],
    ['decision-4', { type: 'decide', status: 'done', createdAt: new Date(NOW - HOUR).toISOString() }],
    ['step-2', { type: 'user_done', status: 'pending', createdAt: new Date(NOW - HOUR).toISOString() }],
  ]);
  const result = remainingTasks({
    ...base,
    tasks: [task(21), task(22)],
    decisions: [
      { id: 'decision-1', title: 'parked', open: true, deferred: true },
      { id: 'decision-2', title: 'TASK-21 colours', open: true },
      { id: 'decision-3', title: 'closed', open: false },
      { id: 'decision-4', title: 'answered, untied', open: true },
    ],
    userActions: [{ id: 'later', title: 'TASK-22 step', status: 'open', deferred: true }, { id: 'step-2', title: 'clicked step', status: 'open' }, { id: 'step-3', title: 'done step', status: 'done' }],
    requestsByTarget,
  });
  assert.deepEqual(result.rows.map((r) => r.id), ['TASK-21', 'TASK-22']);
  for (const id of ['TASK-21', 'TASK-22']) assert.equal(reasonOf(result, id).kind, 'idle', id);
  assert.equal(result.count, 2);
});

test('needs-decision waits for his approval only on the hand\'s terms: not deferred, not clicked, no live agent', () => {
  const requestsByTarget = new Map([['TASK-61', { type: 'start_task', status: 'pending', createdAt: new Date(NOW - HOUR).toISOString() }]]);
  const nd = { labels: ['needs-decision'] };
  const result = remainingTasks({ ...base, tasks: [task(60, nd), task(61, nd), task(62, { ...nd, deferred: true }), task(63, nd), task(64, nd)], liveTaskIds: new Set(['TASK-63', 'TASK-64']), shownTaskIds: new Set(['TASK-63']), requestsByTarget });
  assert.deepEqual([reasonOf(result, 'TASK-60').group, reasonOf(result, 'TASK-60').cards], ['owner', { approval: 1 }]);
  assert.equal(reasonOf(result, 'TASK-61').kind, 'idle', 'his start click settled it');
  assert.equal(reasonOf(result, 'TASK-62').kind, 'idle');
  assert.equal(reasonOf(result, 'TASK-63'), undefined, 'a live agent: shown in Live operations, not here');
  assert.equal(reasonOf(result, 'TASK-64').kind, 'idle', 'edits in its worktree, no recorded agent: listed here, and no approval is asked');
});

test('a begun task labelled needs-decision waits for the owner, and the hand does not count it', () => {
  const nd = { status: 'In Progress', labels: ['needs-decision'] };
  const requestsByTarget = new Map([['TASK-71', { type: 'cancel_task', status: 'pending', createdAt: new Date(NOW - HOUR).toISOString() }]]);
  const result = remainingTasks({ ...base, tasks: [task(70, nd), task(71, nd), task(72, { ...nd, deferred: true }), task(73, { ...nd, asked: 'answered' }), task(74, { ...nd, mergedUnclosed: true })], requestsByTarget });
  assert.deepEqual(['TASK-70', 'TASK-71', 'TASK-72', 'TASK-73', 'TASK-74'].map((id) => reasonOf(result, id).reason), ['owner', 'owner', 'deferred', 'answered', 'merged']);
  assert.deepEqual(reasonOf(result, 'TASK-70').cards, { approval: 1 });
});

test('a live agent, then the pipeline step, then a mockup label, then not started', () => {
  const result = remainingTasks({
    ...base,
    tasks: [task(30, { status: 'In Progress' }), task(31, { status: 'In Progress' }), task(32, { status: 'In Progress' }), task(33, { labels: ['mockup'] }), task(34), task(35, { status: 'In Progress' }), task(36, { status: 'In Progress', labels: ['mockup'] }), task(37, { status: 'In Progress' }), task(38, { status: 'In Progress' }), task(39, { status: 'In Progress' })],
    shownTaskIds: new Set(['TASK-30']),
    pipelineRows: [
      { id: 'TASK-31', step: 2, state: 'wait' },
      { id: 'TASK-32', step: 0, state: 'run', agent: { id: 'exec-task-32' } },
      { id: 'TASK-37', step: 5, state: 'wait' },
      { id: 'TASK-38', step: 2, state: 'fail' },
      { id: 'TASK-39', step: 4, state: 'run', agent: null, gate: 'MAIN' },
    ],
  });
  const pick = (id) => { const r = reasonOf(result, id); return `${r.kind}/${r.reason}/${r.group}`; };
  for (const id of ['TASK-30', 'TASK-31', 'TASK-32']) assert.equal(reasonOf(result, id), undefined, `${id}: an agent or a pipeline step puts it in Live operations`);
  assert.equal(pick('TASK-33'), 'mock/mockup/notStarted');
  assert.equal(pick('TASK-36'), 'idle/idle/stalled', 'an In Progress task is past its mockup');
  assert.equal(pick('TASK-34'), 'idle/notStarted/notStarted');
  assert.equal(pick('TASK-35'), 'idle/idle/stalled');
  assert.deepEqual(result.rows.map((r) => r.group), ['notStarted', 'notStarted', 'stalled', 'stalled']);
});

test('a task in Live operations is not listed, even when a card names it', () => {
  const result = remainingTasks({
    ...base,
    tasks: [task(40, { status: 'In Progress' }), task(41, { labels: ['needs-decision'] }), task(42, { status: 'In Progress' }), task(43), task(44, { status: 'In Progress' })],
    decisions: [40, 42, 43, 44].map((n) => ({ id: `decision-${n}`, title: `TASK-${n} pick a colour`, open: true })),
    shownTaskIds: new Set(['TASK-40', 'TASK-43']),
    pipelineRows: [{ id: 'TASK-42', step: 1, state: 'wait' }, { id: 'TASK-44', step: 6, state: 'done' }],
  });
  assert.deepEqual(result.rows.map((r) => r.id), ['TASK-41']);
  assert.equal(result.count, 1);
});

test('several cards on one task: one row that counts them by kind; a card that names a task twice counts once', () => {
  const result = remainingTasks({
    ...base,
    tasks: [task(45, { labels: ['needs-decision'] }), task(46)],
    decisions: [{ id: 'decision-1', title: 'TASK-45: colour, then the TASK-45 icon', open: true }, { id: 'decision-2', title: 'TASK-45 and TASK-46 order', open: true }],
    userActions: [{ id: 'step-1', title: 'TASK-45 contact address', task: 'TASK-45', status: 'open' }],
  });
  assert.deepEqual(reasonOf(result, 'TASK-45').cards, { decision: 2, action: 1, approval: 1 });
  assert.deepEqual(reasonOf(result, 'TASK-46').cards, { decision: 1 });
  assert.equal(result.count, 2, 'tasks');
});

test('a To Do task with an open dependency waits on it; a Done or missing one, or the task itself, is no wait', () => {
  const result = remainingTasks({ ...base, tasks: [
    task(1), task(2, { status: 'Done' }), task(3, { dependencies: ['TASK-2', 'task-1'] }), task(4, { dependencies: ['TASK-2'] }),
    task(5, { dependencies: 'TASK-1' }), task(6, { dependencies: ['TASK-6', 'TASK-99'] }), task(7, { dependencies: ['TASK-1'], labels: ['mockup'] }),
    task(8, { dependencies: ['TASK-1'], deferred: true }), task(9, { dependencies: ['TASK-1'], status: 'In Progress' }),
  ] });
  const pick = (n) => { const r = reasonOf(result, `TASK-${n}`); return [r.group, r.reason, r.waitingOn]; };
  for (const n of [3, 5, 7]) assert.deepEqual(pick(n), ['notStarted', 'dep', 'TASK-1'], `TASK-${n}`);
  for (const n of [1, 4, 6]) assert.deepEqual(pick(n), ['notStarted', 'notStarted', undefined], `TASK-${n}`);
  assert.deepEqual(pick(8), ['deferred', 'deferred', undefined]);
  assert.deepEqual(pick(9), ['waiting', 'idle', 'TASK-1'], 'begun and left: it waits on a known task (TASK-698)');
});

test('two tasks that depend on each other do not wait on each other, and are not called free of prerequisites', () => {
  const result = remainingTasks({ ...base, tasks: [task(1, { dependencies: ['TASK-2'] }), task(2, { dependencies: ['TASK-1', 'TASK-3'] }), task(3)] });
  assert.deepEqual(result.rows.map((r) => [r.id, r.reason, r.waitingOn]), [['TASK-1', 'cycle', undefined], ['TASK-2', 'dep', 'TASK-3'], ['TASK-3', 'notStarted', undefined]]);
  const { els, render } = pageWith(null);
  render(result);
  assert.equal((els['rem-list'].innerHTML.match(/>لا شروط سابقة</g) || []).length, 1);
});

test('what the coordinator said a task waits on comes before its dependencies', () => {
  const tasks = [task(1), task(2), task(3, { dependencies: ['TASK-1'] })];
  const said = (value) => reasonOf(remainingTasks({ ...base, tasks, saidByTask: new Map([['TASK-3', value]]) }), 'TASK-3');
  assert.equal(said('TASK-2').waitingOn, 'TASK-2');
  assert.equal(said('').waitingOn, 'TASK-1');
  assert.deepEqual([said('none').reason, said('none').waitingOn], ['notStarted', undefined]);
});

test('sorted by group, then by task number; agent and pipeline tasks absent', () => {
  const result = remainingTasks({
    ...base,
    tasks: [task(9), task(8, { labels: ['mockup'] }), task(7, { status: 'In Progress' }), task(6, { status: 'In Progress' }), task(5), task(4)],
    decisions: [{ id: 'decision-1', title: 'TASK-5 and TASK-4', open: true }],
    shownTaskIds: new Set(['TASK-6']),
    pipelineRows: [{ id: 'TASK-7', step: 1, state: 'wait' }],
  });
  assert.deepEqual(result.rows.map((r) => r.id), ['TASK-4', 'TASK-5', 'TASK-8', 'TASK-9']);
});

test('deferred or later-labelled tasks show as deferred', () => {
  const result = remainingTasks({ ...base, tasks: [task(50, { labels: ['later'] }), task(51, { deferred: true })] });
  assert.deepEqual(result.rows.map((r) => r.status), ['later', 'later']);
  assert.deepEqual(result.rows.map((r) => r.group), ['deferred', 'deferred']);
});

test('groups come in the order owner, not started, stalled, deferred, whatever the task numbers', () => {
  const result = remainingTasks({ ...base, tasks: [task(1, { labels: ['later'] }), task(2, { status: 'In Progress' }), task(3), task(4, { labels: ['needs-decision'] })] });
  assert.deepEqual(result.rows.map((r) => `${r.id}:${r.group}`), ['TASK-4:owner', 'TASK-3:notStarted', 'TASK-2:stalled', 'TASK-1:deferred']);
});

test('task refs are read from text and normalised', () => {
  assert.deepEqual(taskRefs('see TASK-007 and task-12, not TASK-x'), ['TASK-7', 'TASK-12']);
});

// ---- the page ----
const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const between = (begin, end) => { const from = html.indexOf(begin); const to = html.indexOf(end, from); assert.ok(from > 0 && to > from); return html.slice(from + begin.length, to); };

test('the block sits right under the live operations on the Work tab', () => {
  const now = html.indexOf('id="now-sec"');
  const rem = html.indexOf('id="remaining-sec"');
  const next = html.indexOf('id="tests-sec"');
  assert.ok(now > 0 && rem > now && next > rem, 'now-sec, then remaining-sec, then tests-sec');
  assert.match(html, /<div class="ph rem-h"><button type="button" class="rem-fold" id="rem-toggle" aria-expanded="true" aria-controls="rem-list"/);
  assert.match(html, /const renderNow = \(s\) => \{\n  renderShipped\(s\);\n  renderSince\(s\);\n  renderRemaining\(s\.remaining, [^\n]+\);\n/);
});

const fakeEl = () => {
  const classes = new Set();
  const attrs = {};
  return { hidden: false, innerHTML: '', textContent: '', classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), has: (c) => classes.has(c) }, setAttribute: (k, v) => { attrs[k] = v; }, getAttribute: (k) => attrs[k], addEventListener: (type, fn) => { attrs[`on${type}`] = fn; }, firstChild: null };
};

const pageWith = (stored, language = 'ar') => {
  const els = Object.fromEntries(['remaining-sec', 'rem-toggle', 'rem-chev', 'rem-cnt', 'rem-list'].map((id) => [id, fakeEl()]));
  const saved = new Map(stored ? [['monitor-remaining-open', stored]] : []);
  const ctx = {
    $: (id) => els[id],
    store: { get: (k) => (saved.has(k) ? saved.get(k) : null), set: (k, v) => saved.set(k, v) },
    tx: (key, vars) => i18n.translate(language, key, vars),
    txn: (key, n, vars) => i18n.plural(language, key, n, vars),
    ico: (name) => `<svg data-icon="${name}"></svg>`,
    esc: (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
    setHtml: (id, value) => { els[id].innerHTML = value; },
    lineDir: () => '',
    textDir: () => 'auto',
    isBug: () => false,
    bugBefore: () => '',
  };
  vm.runInNewContext(`${html.match(/\nconst waitingIds = [^\n]+/)[0]}\n${between('/* remaining:begin */', '/* remaining:end */')}`, ctx);
  return { els, saved, ctx, render: (r) => vm.runInNewContext('renderRemaining(r)', Object.assign(ctx, { r })) };
};

test('the page draws the groups, and the count of listed tasks; the fold is remembered', () => {
  const remaining = remainingTasks({
    ...base,
    tasks: [task(1), task(2, { status: 'In Progress' }), task(3, { status: 'In Progress' }), task(4, { labels: ['later'] })],
    decisions: [{ id: 'decision-1', title: 'TASK-1 colours', open: true }],
    shownTaskIds: new Set(['TASK-2']),
  });
  const { els, saved, render } = pageWith(null);
  render(remaining);
  assert.equal(els['remaining-sec'].hidden, false);
  assert.equal(els['rem-cnt'].innerHTML, '<span class="num">3</span> مهام');
  assert.match(els['rem-list'].innerHTML, /<span>متوقفة بلا منفذ<\/span><span class="num">1<\/span>[\s\S]*<span>مؤجلة<\/span><span class="num">1<\/span>/);
  assert.doesNotMatch(els['rem-list'].innerHTML, /TASK-2\b/);
  const list = els['rem-list'].innerHTML;
  assert.match(list, /^<div class="rem-g"[^>]*><svg data-icon="user"><\/svg><span>مهام تنتظر ردك<\/span><span class="num">1<\/span><\/div><div class="row rem-r k-owner"[^>]*data-item="TASK-1"[\s\S]*?<span class="rem-why"[^>]*>تنتظر قرارك<\/span>/);
  assert.doesNotMatch(list, /rem-by|وكيل/, 'no constant «agent» pill, and no agent rows (Live operations shows them)');
  assert.equal(els['rem-toggle'].getAttribute('aria-expanded'), 'true');
  els['rem-toggle'].getAttribute('onclick')();
  assert.equal(saved.get('monitor-remaining-open'), 'closed');
  assert.equal(els['rem-list'].hidden, true);
  assert.equal(els['rem-toggle'].getAttribute('aria-expanded'), 'false');

  const again = pageWith('closed');
  again.render(remaining);
  assert.equal(again.els['rem-list'].hidden, true, 'a folded block stays folded on the next load');
});

test('the header has a fold button and a chevron, no button inside another; a card that names no task is not a row', () => {
  const { els, saved, render } = pageWith(null);
  render(remainingTasks({ ...base, tasks: [task(5)], decisions: [{ id: 'decision-398', title: 'Pick a palette', open: true }], userActions: [{ id: 'play-apply', title: 'Apply on Play', status: 'open' }] }));
  const list = els['rem-list'].innerHTML;
  assert.doesNotMatch(list, /decision-398|play-apply|data-card/);
  assert.match(list, /data-item="TASK-5"/);
  assert.equal(saved.get('monitor-remaining-open'), undefined, 'the fold is untouched');
  assert.equal(els['rem-toggle'].getAttribute('aria-expanded'), 'true');
  els['rem-chev'].getAttribute('onclick')();
  assert.equal(saved.get('monitor-remaining-open'), 'closed', 'the chevron folds like the toggle');
  const header = html.slice(html.indexOf('<div class="ph rem-h">'), html.indexOf('id="rem-list"'));
  assert.doesNotMatch(header.replace(/<button type="button" class="rem-fold" id="rem-toggle".*?<\/button>/, ''), /rem-toggle/, 'no button inside another');
  // a click on any .row[data-item] opens the drawer on that id
  assert.match(html, /const row = e\.target\.closest\('\.row\[data-item\]'\);\n  if \(row\) openItemRow\(row\);/);
});

test('no tasks left: a short empty line instead of an empty box', () => {
  const { els, render } = pageWith(null);
  render(remainingTasks({ ...base, tasks: [task(1, { status: 'Done' })], decisions: [{ id: 'decision-1', title: 'Pick a palette', open: true }] }));
  assert.equal(els['rem-cnt'].innerHTML, '<span class="num">0</span> مهمة');
  assert.match(els['rem-list'].innerHTML, /class="empty"[^>]*>.*لا مهام متبقية/);
});

test('no open card: the group has no rows of the owner; an old server without the field hides the block; a broken storage never throws', () => {
  const { els, render } = pageWith(null);
  render(remainingTasks({ ...base, tasks: [task(3)] }));
  assert.match(els['rem-list'].innerHTML, /لا شروط سابقة/);
  render(undefined);
  assert.equal(els['remaining-sec'].hidden, true);
  // the page's store wraps localStorage in try/catch
  assert.match(html, /get: \(k\) => \{ try \{ return localStorage\.getItem\(k\); \} catch \{ return null; \} \}/);
  assert.match(html, /set: \(k, v\) => \{ try \{ localStorage\.setItem\(k, v\); \} catch \{\} \}/);
});

test('one question, one card: a decision card that names a needs-decision task takes its start card away, and the task keeps a reason', () => {
  const nd = { labels: ['needs-decision'] };
  const at = (hours) => new Date(NOW - hours * HOUR).toISOString();
  const waitingOn = (decision, click) => {
    const requestsByTarget = new Map(click ? [['decision-1', { type: 'decide', choice: 'accepted', ...click }]] : []);
    const decisions = [{ id: 'decision-1', title: 'TASK-1: which colour?', open: true, ...decision }];
    const asked = askedByDecision({ decisions, requestsByTarget, ...base });
    const tasks = [task(1, { ...nd, asked: asked.get('TASK-1') }), task(2, { asked: asked.get('TASK-2') })];
    const hand = ownerWaiting({ tasks, decisions, requestsByTarget, ...base });
    const result = remainingTasks({ ...base, tasks, decisions, requestsByTarget });
    const row = reasonOf(result, 'TASK-1');
    const state = { tasks, decisions: decisions.map((d) => ({ ...d, ownerSettled: Boolean(click) && d.open === false })), userActions: [], workers: [], pipeline: { rows: [] }, machine: {} };
    const { blocked } = buildSnapshot(state, { now: NOW }).items.find((item) => item.id === 'TASK-1');
    return [hand.count, hand.triage, `${row.group}/${row.reason}`, row.cards, blocked.code];
  };
  assert.deepEqual(waitingOn({}), [1, 0, 'owner/owner', { decision: 1 }, 'owner'], 'open: the decision card alone');
  assert.deepEqual(waitingOn({ deferred: true }), [0, 0, 'deferred/deferred', undefined, 'deferred'], 'set aside: no second card for the same question');
  assert.deepEqual(waitingOn({ open: false }, { status: 'picked', createdAt: at(1), updatedAt: at(1) }), [0, 0, 'notStarted/answered', undefined, 'answered'], 'answered, the coordinator is on it');
  const back = [1, 1, 'owner/owner', { approval: 1 }, 'owner'];
  assert.deepEqual(waitingOn({ open: false }, { status: 'done', createdAt: at(1), updatedAt: at(1) }), back, 'the click is closed and the label still there: the start card is back');
  assert.deepEqual(waitingOn({ open: false }, { status: 'picked', createdAt: at(9), updatedAt: at(9) }), back, 'a click nobody finished does not hide the task');
  assert.deepEqual(waitingOn({ title: 'TASK-2: another one', open: true }), [2, 1, 'owner/owner', { approval: 1 }, 'owner'], 'a decision about another task changes nothing');
});

test('a decision that says what it is about hides only that task\'s start card, not one its title mentions', () => {
  const nd = { labels: ['needs-decision'] };
  const of = (about) => {
    const decisions = [{ id: 'decision-1', title: 'TASK-1: the same colour as TASK-2?', open: true, ...(about ? { about } : {}) }];
    const asked = askedByDecision({ decisions, requestsByTarget: new Map(), ...base });
    const tasks = [task(1, { ...nd, asked: asked.get('TASK-1') }), task(2, { ...nd, asked: asked.get('TASK-2') })];
    const hand = ownerWaiting({ tasks, decisions, requestsByTarget: new Map(), ...base });
    const result = remainingTasks({ ...base, tasks, decisions });
    return [hand.count, reasonOf(result, 'TASK-1').cards, reasonOf(result, 'TASK-2').cards];
  };
  assert.deepEqual(of(['TASK-1']), [2, { decision: 1 }, { approval: 1 }]);
  assert.deepEqual(of([]), [3, { approval: 1 }, { approval: 1 }], '"none": the question is about no task');
  assert.deepEqual(of(), [1, { decision: 1 }, { decision: 1 }], 'a card that says nothing: every task in the title, never two cards for one');
});

test('a task merged by hand is listed as merged, not as not started', () => {
  const { rows } = remainingTasks({ ...base, tasks: [task(1, { mergedUnclosed: true }), task(2, { status: 'In Progress', mergedUnclosed: true }), task(3, { mergedUnclosed: true, labels: ['later'] })] });
  assert.deepEqual(rows.map((r) => `${r.id} ${r.group}/${r.reason}`), ['TASK-1 stalled/merged', 'TASK-2 stalled/merged', 'TASK-3 deferred/deferred']);
});

test('the header and the card line agree with their numbers in both languages', () => {
  // Repeated until nothing changes; a tag left open is caught by the assertion in header().
  const plain = (markup) => { let text = markup; let before; do { before = text; text = text.replace(/<[^>]*>?/g, ''); } while (text !== before); return text; };
  const header = (language, n) => {
    const { els, render } = pageWith(null, language);
    render({ count: n, rows: [] });
    const shown = [els['rem-cnt'].innerHTML];
    for (const markup of shown) assert.doesNotMatch(markup, /<[^<>]*(?:<|$)/, 'no tag is left open');
    return shown.map(plain);
  };
  assert.deepEqual([1, 2, 3, 10, 11].map((n) => header('ar', n)), [
    ['مهمة واحدة'], ['مهمتان'], ['3 مهام'], ['10 مهام'], ['11 مهمة'],
  ]);
  assert.deepEqual([1, 2, 11].map((n) => header('en', n)), [['1 task'], ['2 tasks'], ['11 tasks']]);
  const line = (language, cards) => vm.runInNewContext('remCards(cards)', Object.assign(pageWith(null, language).ctx, { cards }));
  assert.equal(line('ar', { decision: 1, action: 1 }), 'بطاقتان: قرار وإجراء');
  assert.equal(line('ar', { decision: 3, approval: 1 }), '4 بطاقات: 3 قرارات واعتماد');
  assert.equal(line('en', { action: 1 }), '1 card: a step');
  assert.equal(line('en', { action: 1, question: 1 }), '2 cards: a question and a step', 'a question is called what the panel calls it');
  assert.equal(line('ar', { decision: 1, question: 2 }), '3 بطاقات: قرار وسؤالان');
  assert.equal(line('en', { decision: 2, action: 1 }), '3 cards: 2 decisions and a step');
});

test('the page shows the awaited task with the blue hourglass, in both languages; the word in the count uses the page font', () => {
  const remaining = remainingTasks({ ...base, tasks: [task(1), task(2, { dependencies: ['TASK-1'] })] });
  for (const [language, text] of [['ar', 'تنتظر TASK-1'], ['en', 'Waiting on TASK-1']]) {
    const { els, render } = pageWith(null, language);
    render(remaining);
    const row = els['rem-list'].innerHTML.split('data-item="TASK-2"')[1];
    assert.match(row, /<span class="rem-ic k-agent"><svg data-icon="hourglass">/);
    assert.ok(row.includes(`<span class="rem-why" title="${text}">${text}</span>`), row);
  }
  assert.match(html, /#rem-cnt \{[^}]*font-family: var\(--font\)/);
});

test('a task waiting on the owner says it also waits on tasks; several open dependencies are counted', () => {
  const tasks = [task(1), task(2), task(3, { status: 'Done' }), task(4, { dependencies: ['TASK-1', 'TASK-2', 'TASK-3'] }), task(5, { dependencies: ['TASK-1'], labels: ['needs-decision'] }), task(6, { dependencies: ['TASK-1', 'TASK-2', 'TASK-4', 'TASK-5'] })];
  const result = remainingTasks({ ...base, tasks, decisions: [{ id: 'decision-1', title: 'TASK-4: which way?' }] });
  const waits = (n) => { const r = reasonOf(result, `TASK-${n}`); return [r.group, r.waitingOn, r.waitingMore]; };
  assert.deepEqual([4, 5, 6].map(waits), [['owner', 'TASK-1', 1], ['owner', 'TASK-1', undefined], ['notStarted', 'TASK-1', 3]]);
  for (const [language, texts] of [['en', ['Waiting for your decision · Waiting on TASK-1 and 1 more', '1 card: your approval · Waiting on TASK-1', 'Waiting on TASK-1 and 3 more']], ['ar', ['تنتظر قرارك · تنتظر TASK-1 وواحدة أخرى', 'بطاقة: اعتماد · تنتظر TASK-1', 'تنتظر TASK-1 و3 غيرها']]]) {
    const { els, render } = pageWith(null, language);
    render(result);
    const list = els['rem-list'].innerHTML;
    for (const text of texts) assert.ok(list.includes(`>${text}</span>`), `${text}\n${list}`);
    assert.match(list.split('data-item="TASK-4"')[1], /^[^]*?<span class="rem-ic k-owner"><svg data-icon="user">/, 'the owner icon stays');
  }
});

test('a task with a pipeline row is never listed, at any step (it is a row of Live operations)', () => {
  const result = remainingTasks({
    ...base,
    tasks: [task(80), task(81, { status: 'In Progress' }), task(82, { status: 'In Progress' }), task(83, { status: 'In Progress' })],
    pipelineRows: [{ id: 'TASK-80', step: 0, state: 'wait' }, { id: 'TASK-81', step: 2, state: 'wait', local: true }, { id: 'TASK-82', step: 4, state: 'wait' }],
  });
  assert.deepEqual(result.rows.map((r) => r.id), ['TASK-83']);
  assert.equal(result.rows[0].group, 'stalled');
});

test('the hand count is the server count, less the cards this tab has just clicked', () => {
  const ownerBlock = between('/* owner-count:begin */', '/* owner-count:end */');
  const { ctx } = pageWith(null);
  vm.runInNewContext(ownerBlock, ctx);
  ctx.I18N = i18n; ctx.LANG = 'ar';
  const raw = { ownerWaiting: { count: 3, ideas: 0, ids: ['decision-1', 'decision-2', 'step-1'], ideaIds: [] } };
  const shown = { decisions: [{ id: 'decision-1', ownerSettled: true }, { id: 'decision-2' }], userActions: [{ id: 'step-1' }], tasks: [] };
  const counts = vm.runInNewContext('ownerCounts(raw, shown, { count: 0, ideas: 0 })', Object.assign(ctx, { raw, shown }));
  assert.equal(counts.count, 2);
});

test('a failed schedule refresh greys the figures after one missed poll, announces once a minute, and clears on success', () => {
  const stale = between('let schedLastOk = 0, schedFailing = false;', 'const loadSched = async');
  const bar = { hidden: true, innerHTML: '', vis: { textContent: '' }, sr: { textContent: '', writes: 0 } };
  let srWrites = 0;
  const sr = { set textContent(v) { srWrites++; this._v = v; }, get textContent() { return this._v; } };
  bar.querySelector = (q) => (q === '.stale-vis' ? bar.vis : sr);
  const classes = new Set();
  let health = 0;
  let now = 1_000_000;
  const ctx = {
    Date: { now: () => now },
    document: { body: { classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), contains: (c) => classes.has(c) } } },
    $: () => bar, tx: (k, v) => i18n.translate('ar', k, v), txn: (k, n, v) => i18n.plural('ar', k, n, v), ico: () => '', renderHealth: () => { health++; },
  };
  const c = vm.createContext(ctx);
  vm.runInContext(stale, c);
  const ev = (code) => vm.runInContext(code, c);
  ev('schedLastOk = Date.now(); schedFailing = true;');
  assert.equal(ev('staleSched()'), false, 'a fresh failure alone is not stale yet');
  now += 20000;
  assert.equal(ev('staleSched()'), true);
  ev('paintStale()');
  assert.equal(bar.hidden, false);
  assert.ok(classes.has('stale-sched'));
  assert.match(bar.vis.textContent, /منذ 20 ثانية/);
  const first = srWrites;
  now += 1000; ev('paintStale()');
  assert.match(bar.vis.textContent, /منذ 21 ثانية/, 'the visible text moves every second');
  assert.equal(srWrites, first, 'the announced text is not rewritten inside the same minute');
  now += 60000; ev('paintStale()');
  assert.equal(srWrites, first + 1, 'it is rewritten when the minute changes');
  ev('schedFailing = false; schedLastOk = Date.now();');
  ev('paintStale()');
  assert.equal(bar.hidden, true);
  assert.equal(classes.has('stale-sched'), false);
  assert.ok(health >= 2, 'the health strip is redrawn when it turns stale and when it clears');
});

test('a failed check is said beside the wait or the missing mockup, in both languages', () => {
  const remaining = remainingTasks({ ...base, tasks: [task(1), task(2, { dependencies: ['TASK-1'], checkFailed: true }), task(3, { labels: ['mockup'], checkFailed: true })] });
  for (const [language, both] of [['en', ['Waiting on TASK-1 · Its check failed', 'Waiting for a mockup · Its check failed']], ['ar', ['تنتظر TASK-1 · أخفق فحصها', 'ينتظر تصورا · أخفق فحصها']]]) {
    const { els, render } = pageWith(null, language);
    render(remaining);
    for (const text of both) assert.ok(els['rem-list'].innerHTML.includes(`>${text}</span>`), `${text}\n${els['rem-list'].innerHTML}`);
  }
});

// What the second line of each row says, per task id: [status word, reason].
const linesOf = (remaining, language) => {
  const { els, render } = pageWith(null, language);
  render(remaining);
  return new Map(els['rem-list'].innerHTML.split('<div class="row rem-r').slice(1).map((row) => [
    row.match(/data-item="([^"]+)"/)[1],
    [(row.match(/<div class="rem-2"><span(?: class="rem-state[^"]*")?>([^<]*)<\/span>/) || [])[1] || '', (row.match(/<span class="rem-why"[^>]*>([^<]*)<\/span>/) || [])[1] || ''],
  ]));
};
const both = (remaining, id) => [linesOf(remaining, 'ar').get(id), linesOf(remaining, 'en').get(id)];

test('one decision card and nothing else reads as waiting for your decision; other cards are still counted', () => {
  const tasks = [task(1), task(2), task(3), task(4, { dependencies: ['TASK-5'] }), task(5)];
  const decisions = ['TASK-1 colour', 'TASK-2 colour', 'TASK-2 size', 'TASK-3 colour', 'TASK-4 colour'].map((title, i) => ({ id: `decision-${i}`, title, open: true }));
  const result = remainingTasks({ ...base, tasks, decisions, userActions: [{ id: 'ua-1', title: 'TASK-3 export', status: 'open' }] });
  assert.deepEqual(both(result, 'TASK-1'), [['لم تبدأ', 'تنتظر قرارك'], ['Not started', 'Waiting for your decision']]);
  assert.equal(linesOf(result, 'en').get('TASK-2')[1], '2 cards: 2 decisions');
  assert.equal(linesOf(result, 'en').get('TASK-3')[1], '2 cards: a decision and a step');
  assert.equal(linesOf(result, 'ar').get('TASK-4')[1], 'تنتظر قرارك · تنتظر TASK-5');
});

test('«you put it off» only after the owner\'s click; a task merely labelled later keeps its words', () => {
  const labelled = { labels: ['needs-decision'], asked: 'open' };
  const tasks = [task(1, { deferred: true }), task(2, { labels: ['later'] }), task(3, labelled), task(4, labelled)];
  const decisions = [{ id: 'decision-3', title: 'TASK-3 plan', open: true, deferred: true }, { id: 'decision-4', title: 'TASK-4 plan', open: false }];
  const result = remainingTasks({ ...base, tasks, decisions });
  assert.deepEqual(both(result, 'TASK-1'), [['مؤجلة', 'أجلتها أنت'], ['Deferred', 'You put it off']]);
  assert.deepEqual(both(result, 'TASK-2'), [['مؤجلة', 'لا تبدأ إلا بقرارك'], ['Deferred', 'Starts only on your decision']]);
  // put off through its decision card: the task keeps its status word
  assert.deepEqual(both(result, 'TASK-3'), [['لم تبدأ', 'أجلتها أنت'], ['Not started', 'You put it off']]);
  assert.deepEqual(both(result, 'TASK-4'), [['لم تبدأ', 'لا تبدأ إلا بقرارك'], ['Not started', 'Starts only on your decision']]);
});

test('a stalled task with nothing recorded says the reason is not recorded', () => {
  const result = remainingTasks({ ...base, tasks: [task(1, { status: 'In Progress' }), task(2, { status: 'Blocked' })] });
  assert.deepEqual(both(result, 'TASK-1'), [['قيد التنفيذ', 'السبب غير مسجل'], ['In progress', 'Reason not recorded']]);
  assert.equal(linesOf(result, 'ar').get('TASK-2')[1], 'السبب غير مسجل');
});

test('a task that was begun and has nobody on it is stalled as «begun»: a run, a branch, a checked criterion or a finished part', () => {
  const tasks = [task(1), task(2, { ownBranch: true }), task(3, { acDone: 1 }), task(4), task('4.1', { status: 'Done' }), task(5), task(6, { acDone: 0, ownBranch: false }), task(7), task('7.1')];
  const result = remainingTasks({ ...base, tasks, lastRunByTask: new Map([['TASK-1', 'done']]), putAway: [task('5.1', { status: 'Done' }), task('6.1')] });
  for (const id of ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4', 'TASK-5']) {
    assert.equal(reasonOf(result, id).group, 'stalled', id);
    assert.deepEqual(both(result, id), [['بدأت', 'لا يعمل عليها أحد'], ['Begun', 'Nobody on it']]);
  }
  for (const id of ['TASK-6', 'TASK-7']) {
    assert.equal(reasonOf(result, id).group, 'notStarted', id);
    assert.deepEqual(both(result, id), [['لم تبدأ', 'لا شروط سابقة'], ['Not started', 'No prerequisites']]);
  }
});

test('a begun task keeps what holds it; one somebody works on, or one put off, does not move', () => {
  const tasks = [task(1, { acDone: 1, dependencies: ['TASK-9'] }), task(2), task(3, { acDone: 1, checkFailed: true }), task(4, { acDone: 1 }), task(5, { acDone: 1, labels: ['later'] }), task(9)];
  const result = remainingTasks({ ...base, tasks, lastRunByTask: new Map([['TASK-2', 'failed']]), liveTaskIds: new Set(['TASK-4']) });
  assert.deepEqual(both(result, 'TASK-1')[0], ['تنتظر TASK-9', ''], 'it waits on a known task: the group «waiting» says it as its state');
  assert.deepEqual(both(result, 'TASK-2')[1], ['Begun', 'The last agent on it failed']);
  assert.deepEqual(both(result, 'TASK-3')[1], ['Begun', 'Its check failed']);
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => reasonOf(result, `TASK-${n}`).group), ['waiting', 'stalled', 'stalled', 'notStarted', 'deferred']);
});

test('a begun task with no prerequisites is still offered as ready to start while there is no «Ready now» list', () => {
  const { ctx } = pageWith(null);
  const code = between('const schedStartable =', '// The line: what can start');
  const remaining = remainingTasks({ ...base, tasks: [task(1, { acDone: 1 }), task(2), task(3, { status: 'In Progress' })] });
  const ids = vm.runInNewContext(`const schedStartable =${code}; [...schedStartable(null, remaining)]`, Object.assign(ctx, { remaining }));
  assert.deepEqual([...ids].sort(), ['TASK-1', 'TASK-2']);
});

test('a stalled task says the failure that is on record; «not recorded» only when there is none', () => {
  const tasks = [1, 2, 3, 4, 5].map((n) => task(n, { status: 'In Progress', ...(n === 3 ? { checkFailed: true } : {}) })).concat(task(6, { status: 'Blocked' }));
  const result = remainingTasks({ ...base, tasks, lastRunByTask: new Map([['TASK-1', 'failed'], ['TASK-2', 'stopped'], ['TASK-4', 'done'], ['TASK-6', 'failed']]) });
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => linesOf(result, 'en').get(`TASK-${n}`)[1]),
    ['The last agent on it failed', 'The last agent on it was stopped', 'Its check failed', 'Reason not recorded', 'Reason not recorded', 'The last agent on it failed']);
  assert.equal(linesOf(result, 'ar').get('TASK-1')[1], 'أخفق آخر مساعد عمل عليها');
  assert.equal(linesOf(result, 'ar').get('TASK-2')[1], 'أوقف آخر مساعد عمل عليها');
});

test('a run on the Console credit that never began is no run on the task', () => {
  const run = (taskId, extra) => ({ id: `credit-${taskId}`, role: 'executor', task: taskId, status: 'failed', startedAt: '2026-11-29T10:00:00Z', credit: true, ...extra });
  const lastRunByTask = lastRunsOf([run('TASK-1', { notStarted: 'no-key' }), run('TASK-2'), { id: 'job-x', task: 'TASK-3', status: 'done' }, { id: 'exec-h', task: 'TASK-3', sideOf: 'TASK-3', status: 'done' }]);
  assert.deepEqual([...lastRunByTask], [['TASK-2', 'failed']]);
  const result = remainingTasks({ ...base, tasks: [task(1), task(2)], lastRunByTask });
  assert.deepEqual(both(result, 'TASK-1')[1], ['Not started', 'No prerequisites']);
  assert.equal(reasonOf(result, 'TASK-2').group, 'stalled');
});

// ---- TASK-698: the group «waiting», and the bug before the number ----
const waitOf = (on, extra = {}) => ({ on, target: null, why: `why ${on}`, until: null, ...extra });

test('a begun or In Progress task with a known wait is in «waiting»; the owner, deferred, review and merged reasons come first; a task never begun stays not started', () => {
  const tasks = [
    task(1, { status: 'In Progress' }), task(2, { acDone: 1 }), task(3), task(4, { status: 'In Progress', labels: ['later'] }),
    task(5, { status: 'In Progress', mergedUnclosed: true }), task(6, { status: 'In Progress' }), task(7, { status: 'In Progress', labels: ['needs-decision'] }),
    task(8, { status: 'In Progress' }), task(9, { status: 'Blocked' }),
  ];
  const taskWaits = new Map([1, 2, 3, 4, 5, 6, 7, 9].map((n) => [`TASK-${n}`, waitOf(n === 1 ? 'checks' : 'other', n === 1 ? { held: true } : {})]));
  const result = remainingTasks({ ...base, tasks, taskWaits, creditResults: new Set(['TASK-6']) });
  const groups = Object.fromEntries(result.rows.map((row) => [row.id, row.group]));
  assert.deepEqual(groups, { 'TASK-1': 'waiting', 'TASK-2': 'waiting', 'TASK-3': 'notStarted', 'TASK-4': 'deferred', 'TASK-5': 'stalled', 'TASK-6': 'review', 'TASK-7': 'owner', 'TASK-8': 'stalled', 'TASK-9': 'stalled' });
  assert.deepEqual(reasonOf(result, 'TASK-1').recordedWait, waitOf('checks', { held: true }), 'the row carries its wait');
  assert.equal(reasonOf(result, 'TASK-3').recordedWait, undefined, 'only a row of «waiting» carries it');
  assert.deepEqual(result.rows.map((row) => row.group), ['owner', 'review', 'notStarted', 'waiting', 'waiting', 'stalled', 'stalled', 'stalled', 'deferred'], '«waiting» comes right before «stalled»');
  // a wait is found by the task's number, however its file spells it
  assert.equal(reasonOf(remainingTasks({ ...base, tasks: [task('007', { status: 'In Progress' })], taskWaits: new Map([['TASK-7', waitOf('other')]]) }), 'TASK-7').group, 'waiting');
});

test('every list of the groups has «waiting»: the server order, the page, the diagnostics and both languages', () => {
  const { GROUP_ORDER } = require('../plugin/monitor/lib/remaining');
  const diagnostics = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'lib', 'diagnostics.js'), 'utf8');
  assert.deepEqual(GROUP_ORDER, ['owner', 'review', 'notStarted', 'waiting', 'stalled', 'deferred']);
  assert.ok(diagnostics.includes(`const REMAINING_GROUPS = ${JSON.stringify(GROUP_ORDER).replace(/"/g, "'").replace(/,/g, ', ')};`));
  const { ctx } = pageWith(null);
  assert.deepEqual(JSON.parse(vm.runInNewContext('JSON.stringify([Object.keys(REM_GROUP_ICON), Object.keys(REM_GROUP_CLASS)])', ctx)), [GROUP_ORDER, GROUP_ORDER]);
  for (const language of ['ar', 'en']) assert.deepEqual(Object.keys(i18n.translate(language, 'remaining.group')), GROUP_ORDER, language);
  assert.equal(i18n.translate('ar', 'remaining.group').waiting, 'تنتظر دورها أو شرطا');
  assert.equal(i18n.translate('en', 'remaining.group').waiting, 'Waiting for something');
});

test('a waiting row says its state as a word and an icon: the merge only while something holds it, a task, else the recorded reason', () => {
  const tasks = [1, 2, 3, 4, 5].map((n) => task(n, { status: 'In Progress' })).concat(task(9));
  const taskWaits = new Map([
    ['TASK-1', waitOf('checks', { held: true, why: 'after the running gate' })], ['TASK-2', waitOf('checks', { why: 'its merge was accepted' })],
    ['TASK-3', waitOf('task', { target: 'TASK-9', why: 'needs its API' })], ['TASK-4', waitOf('other', { why: 'volunteers on Windows' })],
  ]);
  const remaining = remainingTasks({ ...base, tasks, taskWaits, saidByTask: new Map([['TASK-5', 'TASK-9']]) });
  for (const language of ['ar', 'en']) {
    const say = (key, vars) => i18n.translate(language, key, vars);
    const { els, render } = pageWith(null, language);
    render(remaining);
    const rows = new Map(els['rem-list'].innerHTML.split('<div class="row rem-r').slice(1).map((row) => [row.match(/data-item="([^"]+)"/)[1], row]));
    const drawn = (id) => { const row = rows.get(id); return [row.match(/<span class="rem-ic ([^"]+)"><svg data-icon="([^"]+)">/).slice(1).join(' '), (row.match(/<span class="rem-state ([^"]+)">([^<]*)<\/span>/) || []).slice(1).join(' '), (row.match(/<span class="rem-why"[^>]*>([^<]*)<\/span>/) || [])[1] || '']; };
    assert.deepEqual(drawn('TASK-1'), ['k-agent merge', `k-agent ${say('remaining.waitMerge')}`, 'after the running gate'], language);
    assert.deepEqual(drawn('TASK-2'), ['k-idle merge', `k-idle ${say('remaining.waitFor')}`, 'its merge was accepted'], 'nothing holds it now: its reason, never «waits for the merge»');
    assert.deepEqual(drawn('TASK-3'), ['k-agent hourglass', `k-agent ${say('pipe.waitingOn', { id: 'TASK-9' })}`, 'needs its API']);
    assert.deepEqual(drawn('TASK-4'), ['k-idle info', `k-idle ${say('remaining.waitFor')}`, 'volunteers on Windows'], 'only «waits:» is bold; the reason is cut with "…" and has a tooltip');
    assert.match(rows.get('TASK-4'), /<span class="rem-state k-idle">[^<]*<\/span><span class="rem-why" title="volunteers on Windows">/, 'no dot between «waits:» and its reason');
    assert.deepEqual(drawn('TASK-5'), ['k-agent hourglass', `k-agent ${say('pipe.waitingOn', { id: 'TASK-9' })}`, ''], 'what the coordinator said it waits on');
    assert.match(els['rem-list'].innerHTML, new RegExp(`<svg data-icon="hourglass"></svg><span>${say('remaining.group').waiting}</span><span class="num">5</span>`));
  }
  assert.equal(i18n.translate('ar', 'remaining.waitMerge'), 'تنتظر الدمج');
  assert.deepEqual([i18n.translate('ar', 'remaining.waitFor'), i18n.translate('en', 'remaining.waitFor')], ['تنتظر:', 'Waiting:']);
});

test('a task in «waiting» is never offered as ready to start while there is no «Ready now» list', () => {
  const { ctx } = pageWith(null);
  const code = between('const schedStartable =', '// The line: what can start');
  const remaining = remainingTasks({ ...base, tasks: [task(1, { acDone: 1 }), task(2, { acDone: 1 }), task(3, { acDone: 1, dependencies: ['TASK-4'] }), task(4)], taskWaits: new Map([['TASK-1', waitOf('other')], ['TASK-2', waitOf('owner')]]) });
  assert.deepEqual(remaining.rows.filter((row) => row.group === 'waiting').map((row) => row.id), ['TASK-1', 'TASK-2', 'TASK-3']);
  const ids = vm.runInNewContext(`const schedStartable =${code}; [...schedStartable(null, remaining)]`, Object.assign(ctx, { remaining }));
  assert.deepEqual([...ids].sort(), ['TASK-4']);
});

test('the bug sign goes before the number in every group, and the tile keeps the state; the guides say so', () => {
  const code = between('const remRow = (row) => {', '\nconst remGroups');
  assert.match(code, /bugBefore\(row\.id, true\)/);
  assert.doesNotMatch(code, /is-bug/, 'the bug no longer takes the tile');
  const guide = fs.readFileSync(path.join(__dirname, '..', 'docs', 'GUIDE.md'), 'utf8');
  const guideAr = fs.readFileSync(path.join(__dirname, '..', 'docs', 'ar', 'GUIDE.md'), 'utf8');
  assert.doesNotMatch(guide, /in place of the sign in its tile/);
  assert.match(guide, /\*\*Waiting for something\*\*/);
  assert.doesNotMatch(guideAr, /مكان العلامة في مربعها/);
  assert.match(guideAr, /\*\*تنتظر دورها أو شرطا\*\*/);
});
