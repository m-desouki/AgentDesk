// TASK-674: the page's findings of the line-by-line code review (TASK-668, group 2), each tested on the page's own code. No browser:
// every function is cut out of the page as it is and run with stand-ins for what it calls; one check of the credit panel uses Chrome.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const i18n = require('../plugin/monitor/i18n');
const { SKIP, TEST_MS, openPage, CUT_OFF_CREDIT_READS } = require('./support/browser-page');
const { startChrome, closeChrome } = require('./support/chrome');
const { tmpDir, waitFor } = require('./helpers');

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const between = (begin, end) => { const from = html.indexOf(begin); const to = html.indexOf(end, from); assert.ok(from > 0 && to > from, `${begin} … ${end} is in the page`); return html.slice(from + begin.length, to); };
// A top-level `const name = …` of the page: its one line, or up to the `};` that closes it at the start of a line.
const defOf = (name) => {
  const at = html.indexOf(`\nconst ${name} = `);
  assert.ok(at >= 0, `const ${name} is in the page`);
  const lineEnd = html.indexOf('\n', at + 1);
  if (!/\{$/.test(html.slice(at + 1, lineEnd).trimEnd())) return `${html.slice(at + 1, lineEnd)}\n`; // a line comment ends there
  return `${html.slice(at + 1, html.indexOf('\n};', at) + 3)}\n`;
};
const tx = (key, vars) => i18n.translate('en', key, vars);
const txn = (key, count, vars) => i18n.plural('en', key, count, vars);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('a time that cannot be read is said with the dash or left out, never as "NaN" (L-B)', () => {
  const ctx = { tx, txn, esc, Date };
  vm.runInNewContext(`${between('/* when:begin */', '/* when:end */')}
    ${['secondsSince', 'ago', 'agoC', 'sinceC', 'tookWords', 'remReason', 'schedAgo', 'schedWhy', 'schedWhyText'].map(defOf).join('\n')}
    Object.assign(this, { ago, agoC, sinceC, tookWords, remReason, schedWhy });`, ctx);
  const bad = '20/11/2026 10:00';
  assert.equal(ctx.ago(bad), '—');
  assert.match(ctx.agoC(bad), /^—$/);
  assert.match(ctx.sinceC(bad), /^—$/);
  assert.equal(ctx.ago(''), '—', 'a missing time as before');
  assert.equal(ctx.ago(new Date(Date.now() - 5 * 60000).toISOString()), '5 minutes ago', 'a good time as before');
  assert.equal(ctx.tookWords({ at: bad, endedAt: new Date().toISOString() }), '');
  assert.equal(ctx.tookWords({ at: '2026-11-20T10:00:00Z', endedAt: '2026-11-20T10:00:30Z' }), tx('credit.took', { time: tx('credit.sec', { n: 30 }) }));
  const reason = ctx.remReason({ group: 'notStarted', reason: 'notStarted', readySince: bad, cards: {} });
  assert.doesNotMatch(reason, /NaN/);
  const now = Date.now();
  const why = ctx.schedWhy({ action: 'merge', noGate: true, readyAt: undefined }, now);
  assert.equal(why, 'the review finished, no gate recorded in this project');
  assert.equal(ctx.schedWhy({ action: 'start-review', readyAt: undefined }, now), 'the build finished');
  assert.match(ctx.schedWhy({ action: 'start-review', readyAt: new Date(now - 5 * 60000).toISOString() }, now), /^the build finished \S/);
});

test('the same query typed again after the field was cleared shows its results, not the hint (M7)', () => {
  const els = { 'search-results': { dataset: {}, innerHTML: '' }, 'search-box': { open: true }, 'search-input': { value: '' } };
  const ctx = {
    $: (id) => els[id], lastState: {}, tx, esc, I18N: i18n, bdi: (h) => h, agoI: (h) => h, ownText: esc,
    searchPool: () => [], searchItems: () => ({ results: [{ id: 'TASK-42', title: 'Fix the total', kind: 'task' }], total: 1 }),
  };
  vm.runInNewContext(`${defOf('renderSearch')}; this.renderSearch = renderSearch;`, ctx);
  const box = els['search-results'];
  for (const value of ['42', '', '42']) { els['search-input'].value = value; ctx.renderSearch(); }
  assert.match(box.innerHTML, /TASK-42/);
  assert.doesNotMatch(box.innerHTML, /search-hint/);
});

test('a credit record with no sums draws a dash, and a failed draw never leaves the panel asking (M5)', async () => {
  const ctx = { isolated: (t) => `\u2068${t}\u2069` };
  vm.runInNewContext(`${defOf('dollars')}; this.dollars = dollars;`, ctx);
  assert.equal(ctx.dollars(null), '—');
  assert.equal(ctx.dollars(undefined), '—');
  assert.equal(ctx.dollars(2.5), '\u2068$2.50\u2069');
  assert.equal(ctx.dollars(3), '\u2068$3\u2069');
  const panel = {
    tx, document: { activeElement: null, body: {} }, sayCredit: () => {}, askCredit: async () => ({}), readCredit: async () => {},
    renderCredit: () => { throw new TypeError('drawing failed'); }, gearOpen: false, isCreditShown: false, creditTurn: 0, credit: null, creditDraft: null,
  };
  vm.runInNewContext(`let isCreditAsking = false; ${defOf('changeCredit')}
    this.change = changeCredit; this.asking = () => isCreditAsking;`, panel);
  await panel.change('setting', { enabled: true }, false).catch(() => {});
  assert.equal(panel.asking(), false, 'the controls take a click again');
});

// The credit's state polls, with stand-ins for the network and the timers. ownHelpers: the page's own read and draw helpers; else plain
// stand-ins for them, so the timing is checked on its own.
const PLAIN_HELPERS = 'const timedRead = (url) => fetch(url); const drawPolled = (what, draw) => draw();';
const creditPoll = (answer, { draw = () => {}, ownHelpers = true } = {}) => {
  const timers = [];
  const errors = [];
  const ctx = {
    fetch: async () => ({ ok: true, json: async () => answer }), AbortSignal: { timeout: () => undefined },
    setTimeout: (fn, ms) => { timers.push(ms); return timers.length; }, clearTimeout: () => {},
    renderCredit: draw, renderHealth: () => {}, isActiveRun: (run) => run.phase !== 'ended', console: { error: (...words) => errors.push(words.join(' ')) },
  };
  vm.runInNewContext(`${ownHelpers ? ['POLL_LIMIT_MS', 'timedRead', 'drawPolled'].map(defOf).join('\n') : PLAIN_HELPERS}
    let creditTurn = 0, creditTimer = null, credit = null, isCreditShown = false;
    ${defOf('readCredit')}
    this.readCredit = readCredit;`, ctx);
  return { ctx, timers, errors };
};
const CREDIT_OFF = { enabled: false, isReady: true, runs: [], key: { saved: true, mode: 'typed' }, waiting: null };

test('with the credit off and its panel closed the page still reads it, slowly, and fast while a typed key is awaited (M6)', async () => {
  const off = creditPoll(CREDIT_OFF, { ownHelpers: false });
  await off.ctx.readCredit();
  assert.deepEqual(off.timers, [20000]);
  const waiting = creditPoll({ ...CREDIT_OFF, waiting: { command: 'x' } }, { ownHelpers: false });
  await waiting.ctx.readCredit();
  assert.deepEqual(waiting.timers, [1500]);
  const on = creditPoll({ ...CREDIT_OFF, enabled: true }, { ownHelpers: false });
  await on.ctx.readCredit();
  assert.deepEqual(on.timers, [5000], 'as before while it is on');
});

test('a drawing error in the polls beside tick is said in the console, and is not a lost answer (L-G)', async () => {
  const credit = creditPoll(CREDIT_OFF, { draw: () => { throw new TypeError('x'); } });
  await credit.ctx.readCredit();
  assert.match(credit.errors.join('\n'), /monitor: drawing the credit failed/);
  assert.deepEqual(credit.timers, [20000], 'the poll goes on');

  const errors = [];
  const gates = {
    RECENT_GATES_WALL: 5, gates: null, gatesTimer: null, lastState: null, document: { hidden: false }, AbortSignal: { timeout: () => undefined },
    fetch: async () => ({ ok: true, json: async () => ({ running: [] }) }), setTimeout: () => 1, clearTimeout: () => {},
    renderTests: () => { throw new TypeError('x'); }, console: { error: (...words) => errors.push(words.join(' ')) },
  };
  vm.runInNewContext(`${['POLL_LIMIT_MS', 'timedRead', 'drawPolled', 'pollGates'].map(defOf).join('\n')}; this.pollGates = pollGates;`, gates);
  await gates.pollGates();
  assert.match(errors.join('\n'), /monitor: drawing the gates failed/);

  const sched = {
    AbortSignal: { timeout: () => undefined }, lastState: {}, schedData: null, schedLastOk: 0, schedFailing: false, console: { error: () => {}, warn: () => {} },
    fetch: async () => ({ ok: true, json: async () => ({ ready: [{ item: 'TASK-1' }] }) }),
    schedStartable: (data) => new Set((data?.ready || []).map((line) => line.item)), withOptimistic: (s) => s,
    renderState: () => { throw new TypeError('x'); }, paintStale: () => {}, renderHealth: () => {}, renderSchedRow: () => {}, renderSchedDrawer: () => {},
  };
  vm.runInNewContext(`${['POLL_LIMIT_MS', 'timedRead', 'drawPolled'].map(defOf).join('\n')}
    let schedBusy = false;
    ${defOf('loadSched')}
    this.loadSched = loadSched; this.state = () => ({ schedLastOk, schedFailing });`, sched);
  await sched.loadSched();
  assert.equal(sched.state().schedFailing, false);
  assert.ok(sched.state().schedLastOk > 0, 'the answer came: the schedule is not stale');
});

test('the polls beside tick end their read after 15 s, and the schedule is read once at a time (L-G)', async () => {
  const seen = [];
  const ctx = { fetch: (url, options) => { seen.push([url, options]); return new Promise(() => {}); }, AbortSignal: { timeout: (ms) => ({ ms }) } };
  vm.runInNewContext(`${['POLL_LIMIT_MS', 'timedRead'].map(defOf).join('\n')}; this.timedRead = timedRead;`, ctx);
  ctx.timedRead('/api/gates');
  assert.deepEqual(JSON.parse(JSON.stringify(seen[0][1])), { cache: 'no-store', signal: { ms: 15000 } });
  for (const name of ['pollGates', 'readCredit', 'loadSched', 'loadDiagnostics']) assert.match(defOf(name), /timedRead\(/, `${name} reads with the time limit`);

  const answers = [];
  const sched = {
    AbortSignal: { timeout: () => undefined }, lastState: null, schedData: null, schedLastOk: 0, schedFailing: false, console: { error: () => {}, warn: () => {} },
    fetch: () => new Promise((resolve) => { answers.push(() => resolve({ ok: true, json: async () => ({}) })); }), schedStartable: () => new Set(),
    paintStale: () => {}, renderHealth: () => {}, renderSchedRow: () => {}, renderSchedDrawer: () => {},
  };
  vm.runInNewContext(`${['POLL_LIMIT_MS', 'timedRead', 'drawPolled'].map(defOf).join('\n')}
    let schedBusy = false, schedAgain = false;
    ${defOf('loadSched')}
    this.loadSched = loadSched;`, sched);
  sched.loadSched(); sched.loadSched(); sched.loadSched();
  await settle();
  assert.equal(answers.length, 1, 'one read at a time');
  answers[0](); await settle(); await settle();
  assert.equal(answers.length, 2, 'the asks that came meanwhile are one more read right after it, not lost');
  answers[1](); await settle(); await settle();
  assert.equal(answers.length, 2, 'and no more');
});

test('a refused click whose redraw throws still frees the card\'s buttons (P1-5)', async () => {
  const errors = [];
  const ctx = {
    rawState: {}, lastState: {}, render: () => { throw new TypeError('x'); }, sending: new Set(), optimistic: new Map(), unsureClicks: new Map(), ticked: new Map(),
    drafts: new Map(), noteDrafts: new Map(), reasonDrafts: new Map(), drawnHtml: new Map(), OPTIMISTIC_TYPES: new Set(['decide']), NOTE_MAX: 2000,
    isBusy: () => false, noteFor: () => '', clearSendError: () => {}, setSendError: () => {}, showToast: () => {}, withFp: (b) => b, withClientId: (b) => b,
    clickDone: () => {}, errText: (e) => String(e), tx, dropDraft: () => {}, setDock: () => {}, isAbort: () => false, tick: () => {},
    CSS: { escape: (s) => s }, document: { querySelectorAll: () => [] }, console: { error: (...words) => errors.push(words.join(' ')) },
    postAction: async () => ({ ok: false, status: 409, json: async () => ({ error: 'card changed' }) }),
  };
  vm.runInNewContext(`${defOf('redrawAfterClick')}\n${defOf('sendAction')}; this.sendAction = sendAction;`, ctx);
  await ctx.sendAction({ dataset: { type: 'decide', target: 'decision-1', choice: 'accepted' }, closest: () => null });
  assert.equal(ctx.sending.size, 0, 'no card is left sending');
  assert.ok(errors.length >= 1, 'the drawing errors are in the console');
});

test('"Send selected" is off when its note would be longer than the server takes, as "All" is left out (P1-6)', () => {
  const { decisionButtons, ticked } = vm.runInNewContext(`${between('/* line-dir:begin */', '/* line-dir:end */')}\n${between('/* decision-buttons:begin */', '/* decision-buttons:end */')}; ({ decisionButtons, ticked })`, { esc, isBusy: () => false, I18N: i18n, tx, RTL: false });
  const labels = ['a', 'b', 'c'].map((c) => c.repeat(1500));
  ticked.set('decision-1', new Set(labels));
  const markup = decisionButtons('decision-1', labels, true);
  const send = /<button[^>]*data-tick-send[^>]*>/.exec(markup)[0];
  assert.match(send, / disabled/);
  assert.match(send, new RegExp(`title="${tx('err.noteTooLong')}"`));
  ticked.set('decision-1', new Set(labels.slice(0, 2)));
  assert.doesNotMatch(/<button[^>]*data-tick-send[^>]*>/.exec(decisionButtons('decision-1', labels, true))[0], / disabled| title=/, 'two fit');
});

test('the news feed\'s "Yesterday" is the calendar\'s day, also the night after the clocks go forward (P1-7)', (t) => {
  const zone = process.env.TZ;
  process.env.TZ = 'Europe/Berlin';
  t.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  const NOW = new Date(2026, 2, 30, 0, 30).getTime(); // Monday 00:30, the night after the change of 29 March
  class AtNow extends Date { constructor(...args) { if (args.length) super(...args); else super(NOW); } }
  const ctx = { Date: AtNow, tx };
  vm.runInNewContext(`${defOf('sameDay')}\n${defOf('dayLabel')}; this.dayLabel = dayLabel;`, ctx);
  assert.equal(ctx.dayLabel(new Date(2026, 2, 29, 12, 0)), 'Yesterday');
  assert.notEqual(ctx.dayLabel(new Date(2026, 2, 28, 23, 45)), 'Yesterday');
  assert.equal(ctx.dayLabel(new Date(2026, 2, 30, 0, 10)), tx('day.today'));
});

test('a recommendation read that failed is asked for again, and a card whose details changed is read again (P1-8)', async () => {
  const asked = [];
  let answer = { ok: false, status: 500 };
  const ctx = { recommendations: new Map(), markRecommended: () => {}, fetch: async (url) => { asked.push(url); return { ok: answer.ok, status: answer.status, json: async () => answer.item }; } };
  vm.runInNewContext(`${defOf('recommendFps')}\n${defOf('loadRecommendations')}; this.load = loadRecommendations;`, ctx);
  const card = { id: 'decision-1', fp: 'a', options: ['x', 'y'] };
  ctx.load([card]); await settle();
  answer = { ok: true, item: { explain: { recommendation: 'x' } } };
  ctx.load([card]); await settle();
  assert.equal(asked.length, 2, 'asked again after the 500');
  assert.equal(ctx.recommendations.get('decision-1'), 'x');
  ctx.load([card]); await settle();
  assert.equal(asked.length, 2, 'not again while the card is the same');
  answer = { ok: true, item: { explain: { recommendation: 'y' } } };
  ctx.load([{ ...card, fp: 'b' }]); await settle();
  assert.equal(asked.length, 3);
  assert.equal(ctx.recommendations.get('decision-1'), 'y');
});

test('a failed gate or side agent with no end time is old in every browser, not an alert for ever (P1-13)', () => {
  // Firefox and Safari read Date.parse(0) as NaN; Chrome and Node as the year 2000, which hid the fault from the tests.
  const { computeAlerts } = vm.runInNewContext(`{ const parse = Date.parse; Date.parse = (text) => (String(text) === '0' ? NaN : parse(text)); }
    ${between('/* ops-logic:begin */', '/* ops-logic:end */')}; ({ computeAlerts })`);
  const now = Date.parse('2026-11-19T12:00:00Z');
  const alerts = computeAlerts({ now, loose: [{ id: 'side-1', status: 'failed' }], gatesRecent: [{ id: 'TASK-1', result: 'failed' }] });
  assert.deepEqual(Array.from(alerts, (a) => a.kind).filter((kind) => ['sideFailed', 'gateFailed'].includes(kind)), []);
  const fresh = computeAlerts({ now, loose: [{ id: 'side-1', status: 'failed', endedAt: new Date(now - 1000).toISOString() }], gatesRecent: [{ id: 'TASK-1', result: 'failed', finishedAt: new Date(now - 1000).toISOString() }] });
  assert.deepEqual(Array.from(fresh, (a) => a.kind).filter((kind) => ['sideFailed', 'gateFailed'].includes(kind)).sort(), ['gateFailed', 'sideFailed'], 'a recent one is still said');
});

test('a task of the owner\'s group with no card the page names draws its row (P1-15)', () => {
  const ctx = { tx, txn };
  vm.runInNewContext(`${defOf('remCards')}; this.remCards = remCards;`, ctx);
  assert.doesNotThrow(() => ctx.remCards({ triage: 1 }));
  assert.equal(ctx.remCards({ decision: 1, action: 1 }), txn('remaining.cards', 2, { kinds: tx('remaining.and', { a: txn('remaining.decisions', 1), b: txn('remaining.actions', 1) }) }));
});

test('a side agent whose time runs out while the table is drawn leaves no error (P1-17)', () => {
  const ctx = { loosePhase: () => 'gone', LOOSE_LOOK: { run: ['run', 'run'] } };
  vm.runInNewContext(`${defOf('cutLine')}${defOf('looseRow')}; this.looseRow = looseRow;`, ctx);
  assert.equal(ctx.looseRow({ id: 'side-1', endedAt: new Date().toISOString() }), '');
});

test('a new page version waits while the report or the help window is open (P1-23)', () => {
  const ctx = { drawerId: '', schedOpen: false, dockOpen: null, gearOpen: false, reportOpen: false, isHelp: false, hasDrafts: () => false, sending: new Set(), document: { querySelector: () => null } };
  vm.runInNewContext(`const helpOpen = () => isHelp; ${defOf('holdsReload')}; this.holdsReload = holdsReload;`, ctx);
  assert.equal(ctx.holdsReload(), false);
  ctx.reportOpen = true;
  assert.equal(ctx.holdsReload(), true);
  ctx.reportOpen = false; ctx.isHelp = true;
  assert.equal(ctx.holdsReload(), true);
});

test('a project name with " - " in it is whole in the header (P1-24)', () => {
  const start = html.indexOf('const BASE_TITLE = document.title;');
  const code = html.slice(start, html.indexOf('\n}\n', start) + 2);
  const drawn = (title) => {
    const els = { 'brand-name': {}, 'brand-icon': {}, 'brand-project': {} };
    vm.runInNewContext(code, { document: { title }, $: (id) => els[id] });
    return [els['brand-name'].textContent, els['brand-project'].textContent];
  };
  assert.deepEqual(drawn('AgentDesk - shop - admin'), ['AgentDesk', 'shop - admin']);
  assert.deepEqual(drawn('AgentDesk - shop'), ['AgentDesk', 'shop']);
  assert.deepEqual(drawn('AgentDesk'), ['AgentDesk', '']);
});

test('the chosen tab is not written to storage that nothing reads (P1-25)', () => {
  const written = [];
  const ctx = { document: { body: { dataset: {} }, querySelectorAll: () => [] }, store: { set: (key) => written.push(key) } };
  vm.runInNewContext(`${defOf('setTab')}; setTab('team');`, ctx);
  assert.equal(ctx.document.body.dataset.tab, 'team');
  assert.deepEqual(written, []);
  assert.doesNotMatch(html, /monitor-tab/);
});

test('the gear says a broken credit record is broken, and its panel stays usable (M5, in Chrome)', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const page = await openPage(t, { net: false, language: 'en' });
  await page.load();
  await page.eventually('!!credit', 'the credit read');
  // what the server answers for a record it cannot use (lib/credit-spend.js readCredit), over its own answer
  const said = await page.run(`(() => { ${CUT_OFF_CREDIT_READS}
    credit = { ...credit, problem: 'cut', spentUsd: null, allUsd: null, reservedUsd: null, monthUsd: null, leftUsd: 0, tasksLeft: null, runs: [] };
    let error = '';
    try { renderCredit(); } catch (e) { error = String(e); }
    return { error, line: document.getElementById('credit-line').textContent, asking: isCreditAsking };
  })()`);
  assert.equal(said.error, '');
  assert.equal(said.line, tx('credit.lineBroken'));
  assert.equal(said.asking, false);
});

test('the recommendation note on a card follows a new read: other advice replaces it, none removes it (P1-8, in Chrome)', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const dir = tmpDir('agentdesk-chrome-');
  const page = path.join(dir, 'page.html');
  // the card as the page draws it, and the page's own markRecommended with plain stand-ins for what it calls
  fs.writeFileSync(page, `<!doctype html><meta charset="utf-8"><div id="decisions"><div class="row" data-item="decision-1"><div class="grow"><div class="thumbs"></div></div>
    <button class="act pick" data-note="Push now">Push now</button><button class="act pick" data-note="Wait">Wait</button></div></div><script>
    const esc = ${esc.toString()};
    const tx = (key) => key; const lineDir = () => ''; const markDrawerPick = () => {};
    const markPicks = (box, text) => { for (const b of box.querySelectorAll('.act.pick')) b.classList.toggle('recd', !!text && text.startsWith(b.dataset.note)); };
    const recommendations = new Map();
    ${defOf('markRecommended')}
    window.show = (text) => { recommendations.set('decision-1', text); markRecommended(); return [...document.querySelectorAll('.rec-note span')].map((el) => el.textContent).concat([...document.querySelectorAll('.recd')].map((b) => 'filled:' + b.dataset.note)); };
  </script>`);
  const chrome = startChrome(path.join(dir, 'profile'));
  t.after(async () => { await closeChrome(chrome, dir); });
  const devtools = await waitFor(() => { try { return fs.readFileSync(path.join(dir, 'profile', 'DevToolsActivePort'), 'utf8').split('\n')[0].trim() || null; } catch { return null; } }, { what: 'Chrome to start', timeoutMs: 30000 });
  const target = await waitFor(async () => { try { return (await (await fetch(`http://127.0.0.1:${devtools}/json/list`)).json()).find((x) => x.type === 'page'); } catch { return null; } }, { what: 'a page target' });
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  t.after(() => ws.close());
  let next = 0; const waiting = new Map();
  ws.onmessage = (event) => { const msg = JSON.parse(event.data); const done = waiting.get(msg.id); if (typeof done === 'function') done(msg); waiting.delete(msg.id); };
  const send = (method, params = {}) => new Promise((done) => { const id = ++next; waiting.set(id, done); ws.send(JSON.stringify({ id, method, params })); });
  const run = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result?.result?.value;
  await send('Page.navigate', { url: `file://${page}` });
  await waitFor(() => run("typeof show === 'function'"), { what: 'the page' });
  assert.deepEqual(await run("show('Push now: it is ready.')"), ['Push now: it is ready.', 'filled:Push now']);
  assert.deepEqual(await run("show('Push now: it is ready.')"), ['Push now: it is ready.', 'filled:Push now'], 'the same advice: one note, as it was');
  assert.deepEqual(await run("show('Wait until tomorrow.')"), ['Wait until tomorrow.', 'filled:Wait'], 'other advice replaces the note');
  assert.deepEqual(await run("show('')"), [], 'no advice now: the note and the filled button go');
});
