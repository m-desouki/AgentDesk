// Work on Console credit, on the page: what the gear says of it, the panel, the one yes, the runs, their stop and their result, in a
// real browser against a real server. The key store, the windows of the system and claude are stand-ins; the key is made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const { waitFor, tmpDir } = require('./helpers');
const { createConsoleKey } = require('../plugin/monitor/lib/console-key');
const { makeTools } = require('./support/credit-tools');
const { forScript } = require('./support/for-script');
const { SKIP, WAIT_MS, TEST_MS, openPage, CUT_OFF_CREDIT_READS } = require('./support/browser-page');
const i18n = require('../plugin/monitor/i18n');

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const { creditLine, creditWait } = vm.runInNewContext(`${html.slice(html.indexOf('/* gear-logic:begin */'), html.indexOf('/* gear-logic:end */'))}; ({ creditLine, creditWait })`);
const { WAITS } = require('../plugin/monitor/lib/credit-wait');
const KEY = `sk-ant-api03-${'Fake_Key-0123456789abcdef'.repeat(3)}`;
const state = (over = {}, key = {}) => ({ enabled: true, isReady: true, isPaused: false, stopped: '', waiting: null, results: 0, maxResults: 6, fitting: 0, isTurn: true, source: 'credit', unlabelled: 0, capUsd: 10, leftUsd: 5, reservedUsd: 0, minReserveUsd: 1.08, claude: true, runs: [], ...over, key: { saved: true, mode: 'keychain', refused: false, ...key } });
const AT_WORK = [{ phase: 'working' }];

test('the line in the gear: the most urgent thing first, and nothing before the server has answered', () => {
  const cases = [[null, ''], [state(), 'on'], [state({ enabled: false }), 'offKey'], [state({ enabled: false }, { saved: false }), 'off'], [state({ isReady: false }, { saved: false }), 'noKey'],
    [state({}, { saved: false, mode: 'typed' }), 'on'], [state({ isReady: false }, { refused: true }), 'refused'], [state({ isReady: false }), 'yes'], [state({ capUsd: 0, leftUsd: 0 }), 'zero'], [state({ capUsd: 0, leftUsd: 0, isReady: false }), 'zero'], [state({ claude: false }), 'noClaude'], [state({ claude: null }), 'on'], [state({ leftUsd: 0.5 }), 'cap'],
    [state({ leftUsd: 0.5, reservedUsd: 1 }), 'on'], [state({ results: 6 }), 'review'], [state({ results: 5 }), 'on'], [state({ results: 6, isPaused: true }), 'on'], [state({ enabled: false, problem: 'x' }), 'broken'], [state({ runs: AT_WORK }), 'running'], [state({ enabled: false, problem: 'x', isUnsupported: true }), 'unsupported']];
  for (const [credit, line] of cases) assert.equal(creditLine(credit), line, JSON.stringify(credit));
});

test('why nothing starts now: one reason, with its words in both languages', () => {
  const cases = [[state({ waiting: { command: 'x' }, isReady: false }), 'typed'], [state({ isReady: false }), ''], [state({ isReady: false, stopped: 'owner' }), ''], [state({ capUsd: 0, leftUsd: 0, isPaused: true }), ''], [state({ isPaused: true }), 'paused'], [state({ service: { kind: 'network', until: '' }, isPaused: true }), 'network'], [state({ service: { kind: 'overloaded', until: '' }, runs: AT_WORK }), 'overloaded'], [state({ service: { kind: 'network', until: '' }, isReady: false }), ''], [state({ results: 6 }), 'review'], [state({ results: 5, runs: AT_WORK }), 'review'],
    [state({ leftUsd: 0.5 }), ''], [state({ claude: false }), ''], [state({ fitting: null }), ''], [state({ fitting: 1 }), ''], [state({ fitting: 1, tooDear: 1, unlabelled: 2 }), 'tooDear'], [state({ fitting: 1, isTurn: false, source: 'share' }), 'share'], [state({ fitting: 1, isTurn: false, source: 'plan' }), 'plan'], [state({ unlabelled: 2 }), 'label'], [state({ tooDear: 1, unlabelled: 2 }), 'tooDear'], [state(), '']];
  for (const [credit, why] of cases) assert.equal(creditWait(credit), why, JSON.stringify(credit));
  const { STOP_REASONS } = require('../plugin/monitor/lib/credit-spend');
  for (const language of i18n.languages) {
    for (const [, why] of cases) if (why && !['review', 'tooDear'].includes(why)) assert.ok(i18n.translate(language, 'credit.waits')[why], why);
    for (const reason of STOP_REASONS) if (reason) assert.ok(i18n.translate(language, 'credit.stops')[reason], reason);
  }
  assert.equal(i18n.plural('ar', 'credit.held', 6), 'توقف البدء: 6 نتائج تنتظر المراجعة');
  assert.equal(i18n.plural('en', 'credit.held', 6), 'Nothing starts: 6 results wait for review');
});

test('every code the server can answer with, and every end of a run, has its words', () => {
  const lib = (file) => fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'lib', file), 'utf8');
  const codes = ['credit-service.js', 'console-key.js', 'key-owners.js', 'key-hand-over.js', 'credit-run.js', 'credit-spend.js'].flatMap((file) => [...lib(file).matchAll(/new (?:CreditError|KeyError|RunError|SpendError)\('([\w-]+)'/g)].map((match) => match[1]));
  const words = i18n.translate('en', 'credit.refusals');
  assert.deepEqual([...new Set(codes)].filter((code) => !words[code]), []);
  for (const language of ['ar', 'en']) for (const outcome of ['server', 'lost', 'owner', 'cap', 'off-limits', 'declined', 'error', ...WAITS]) assert.ok(i18n.translate(language, 'credit.outcomes')[outcome], outcome);
});

const click = (selector) => `document.querySelector('${selector}').click()`;
const text = (selector) => `document.querySelector('${selector}').textContent`;
const shown = (selector) => `!!document.querySelector('${selector}')?.offsetParent`;
const taskFile = (n, title) => [`backlog/tasks/task-${n} - Fix.md`, `---\nid: TASK-${n}\ntitle: ${title}\nstatus: To Do\nlabels:\n  - credit-ok\n---\n\n## Description\n\n<!-- SECTION:DESCRIPTION:BEGIN -->\nThe total is wrong.\n<!-- SECTION:DESCRIPTION:END -->\n`];
const openCredit = async (t, { language = 'en', fakePlan = 'done', isUnsupported = false, tasks = [taskFile(7, 'Fix the total')] } = {}) => {
  let tools;
  const page = await openPage(t, { net: false, language }, {
    files: Object.fromEntries(tasks), preload: ['credit-tools.js'],
    moreEnv: (dir) => { const at = path.join(dir, 'tools'); fs.mkdirSync(at); tools = makeTools(at); return { CREDIT_TOOLS: JSON.stringify({ platform: 'darwin', isUnsupported, programs: tools.mac, claude: tools.claude, fakePlan }) }; },
  });
  await page.load();
  return { ...page, tools };
};
const type = (value) => `(() => { const field = $('credit-cap-field'); field.focus(); field.value = '${value}'; field.dispatchEvent(new Event('input')); })()`;
const FITS = "(() => { placeGear(); const menu = $('gear-menu'), box = menu.getBoundingClientRect(); return menu.scrollWidth <= menu.clientWidth && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight; })()";

test('the service does not answer: one line says so and when it tries again, on the task too, in both languages', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  for (const language of ['en', 'ar']) {
    const { run, eventually, size, tools } = await openCredit(t, { language });
    const say = (name, vars) => i18n.translate(language, name, vars);
    tools.plan({ typed: KEY, confirm: 'yes', service: 'overloaded' });
    await size(570, 900);
    await run(click('#gear')); await run(click('#credit-open'));
    await run(click('#credit-add'));
    await eventually("!$('credit-switch').disabled", 'the saved key');
    await run(click('#credit-switch'));
    // one answer agrees with itself (test/credit-snapshot.test.js): what waits has nothing set aside
    await eventually("credit.service && credit.runs.some((one) => one.waits) && credit.reservedUsd === 0", 'the pause, with nothing set aside');
    const at = await run('clock24(credit.service.until)');
    await eventually(`${text('#credit-switch-sub')} === ${JSON.stringify(`${say('credit.waits').overloaded} ${say('credit.tryAt', { time: at })}`)}`, 'the line under the switch');
    assert.deepEqual([await run("$('credit-switch').getAttribute('aria-checked')"), await run('credit.reservedUsd'), await run(FITS)], ['true', 0, true]);
    await run('drawerId = "TASK-7"; renderDrawerCredit(); drawerId = null');
    const drawn = await run("$('drawer-credit').textContent");
    assert.ok(drawn.includes(say('credit.runWaits', { why: say('credit.outcomes').overloaded })) && drawn.includes('529 Overloaded'), drawn);
    const drawnRow = `(() => { const row = document.querySelector('#now .ox-tr[data-item="TASK-7"]'); return row && [row.querySelector('.ox-st').className, row.querySelector('.sl').textContent.trim()].join('|'); })()`;
    await eventually(`${drawnRow} === ${JSON.stringify(`ox-st wait|${say('credit.steps').wait}`)}`, 'the row says that it waits, with the pause sign');
    // the same row for another reason, as a row of the table and as one of an agent; after a pause its clock is compared with nothing
    const looksOf = (stepKind, step) => run(`(() => { const looks = (html) => { const box = document.createElement('div'); box.innerHTML = html; return [box.querySelector('.ox-st').className, box.querySelector('.sl').textContent.includes(${forScript(step)})]; };
      const agent = { ...lastState.workers.find((one) => one.credit), stepKind: ${forScript(stepKind)}, step: ${forScript(step)} };
      return [looks(agentRow(agent)), looks(opsRow({ id: 'TASK-7', title: 'x', state: 'run', step: 1, local: true, since: agent.startedAt, agent, times: [] })), agentUsual({ ...agent, expectedMs: 600000 }, null).ms]; })()`);
    for (const [kind, step] of [['wait', 'wait'], ['owner', 'owner'], ['turn', 'wait']]) assert.deepEqual(await looksOf(kind, say('credit.steps')[step]), [['ox-st wait', true], ['ox-st wait', true], 0], kind);
    assert.deepEqual((await looksOf('review', say('credit.steps').review)).slice(0, 2), [['ox-st run', true], ['ox-st run', true]]);
  }
});

test('from the key to the result: one yes, and the task runs by itself', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const { run, eventually, key, size, tools, env } = await openCredit(t);
  await run(click('#gear'));
  await eventually(`${shown('#credit-open')} && ${text('#credit-line')} === 'Off'`, 'the row in the gear');
  await run(click('#credit-open'));
  assert.deepEqual([await run(shown('#gear-main')), await run('document.activeElement.id'), await run(shown('#credit-only') + ' && ' + shown('#credit-help')), await run("$('credit-switch').disabled"), await run("$('credit-cap-field').disabled && $('credit-cap-slider').disabled")], [false, 'credit-back', true, true, true]);
  await key('Escape', 27);
  assert.deepEqual([await run(shown('#gear-main')), await run('document.activeElement.id')], [true, 'credit-open'], 'one step back');
  await run(click('#credit-open'));
  tools.plan({ typed: KEY, confirm: 'no' });
  const blog = createConsoleKey({ root: tmpDir(), name: 'Blog', env, platform: 'darwin', programs: tools.mac });
  await blog.save(KEY);
  await run(click('#credit-add'));
  await eventually(`/Another project uses this key: .?Blog.?\\. Make a new key for this project in Console/.test(${text('#credit-note')})`, 'the project that has this key');
  assert.equal(await run("$('credit-switch').disabled"), true);
  tools.plan({ confirm: 'yes' }); await blog.remove(); tools.plan({ typed: KEY, confirm: 'no' });
  await run(click('#credit-add'));
  await eventually(`${text('#credit-key-sub')}.startsWith('Saved on this computer since') && !$('credit-switch').disabled`, 'the saved key');
  assert.equal(await run(text('#credit-switch-sub')), 'All work is on the subscription.');
  await run(type('50')); await run(click('#credit-cap-save'));
  await eventually("credit.capUsd === 50 && !isCreditAsking", 'the limit');
  assert.equal(tools.asked().length, 1, 'choosing it asks nothing yet: this one was for the key of the other project');
  await run(click('#credit-switch'));
  await eventually(`${text('#credit-note')}.includes('you did not agree')`, 'the refusal in words');
  assert.deepEqual([await run("$('credit-switch').getAttribute('aria-checked')"), tools.calls('claude').length], ['false', 0]);
  tools.plan({ confirm: 'yes' });
  await run(click('#credit-switch'));
  await eventually(`credit.results === 1 && ${text('#credit-switch-sub')} === 'Tasks start by themselves up to the spending limit, with no question for each.'`, 'the result, and no word where simply no task fits');
  assert.equal(await run("document.querySelector('#gear-credit').textContent.includes('TASK-7')"), false, 'the finished tasks are on the page, not in the panel');
  assert.match(tools.asked().at(-1), /up to \$50 with this key until you raise it\? .*Haiku, Sonnet, Opus or Fable/);
  assert.deepEqual([tools.calls('claude').length, await run(text('#credit-spent'))], [2, '\u2068$0.06\u2069 of \u2068$50\u2069 spent with this key']);
  for (const [width, height] of [[570, 600], [360, 500]]) { await size(width, height); assert.equal(await run(FITS), true, `${width}: the panel fits`); }
  await size(570, 900);
  const row = "document.querySelector('.ox-tr[data-item=\"TASK-7\"]')";
  await eventually(`${row}?.querySelector('.cr-fin')?.textContent.trim() === 'Finished · Waits for review' && !!${row}.querySelector('.ox-st.ok') && ${row}.querySelector('.ox-end').textContent.includes('$0.06') && !!${row}.querySelector('.cr-mark')`, 'the result among the live work');
  assert.match(await run(`${row}.title`), /Sonnet: good/);
  assert.deepEqual([await run(text('#ops-cnt')), await run(shown('#older-toggle'))], ['0', false], 'only work that runs or waits for its next step is counted');
  await eventually("!document.querySelector('.sg-chip')", 'nothing is offered as ready');
  await run(click('#gear')); await run("openDrawer('TASK-7')");
  await eventually(`${text('#drawer-credit')}.includes('Finished on your credit. Files changed: 1')`, 'the result in the task');
  assert.match(await run(text('#drawer-credit')), /\$0\.06.*Sonnet: good.*new file\.txt/s);
  const page = await run('document.documentElement.outerHTML');
  assert.equal(page.includes(KEY.slice(0, 24)), false, 'no part of the key on the page');
});

test('where a run could not be stopped the panel says why it is off, and offers nothing', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  for (const language of ['en', 'ar']) {
    const { run, eventually, size } = await openCredit(t, { language, isUnsupported: true });
    await run(click('#gear'));
    await eventually(`${shown('#credit-open')} && ${text('#credit-line')} === ${JSON.stringify(i18n.translate(language, 'credit.lineUnsupported'))}`, 'the row in the gear');
    await run(click('#credit-open'));
    assert.equal(await run(text('#credit-switch-sub')), i18n.translate(language, 'credit.unsupported'));
    const offered = await run("[...document.querySelectorAll('#gear-credit button')].filter((b) => b.offsetParent && !b.disabled).map((b) => b.id)");
    assert.deepEqual(offered, ['credit-back']);
    await size(360, 500);
    assert.equal(await run(FITS), true);
  }
});

test('where work goes: chosen after the key, with the real count; the plan first is not there, and with the limit used up the share says that it pauses', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const agents = Object.fromEntries([1, 2, 3].map((n) => [`b${n}`, { id: `b${n}`, role: 'executor', status: 'done', task: `TASK-${20 + n}`, startedAt: `2026-12-0${n}T10:00:00Z`, updatedAt: `2026-12-0${n}T11:00:00Z` }]));
  const { run, eventually, key, size, tools } = await openCredit(t, { language: 'ar', tasks: [taskFile(7, 'x'), ['.monitor/state/archive/agents-before-20261204.json', JSON.stringify(agents)]] });
  const ar = (name, vars) => JSON.stringify(i18n.translate('ar', name, vars));
  const count = (vars) => JSON.stringify(`${i18n.translate('ar', 'credit.startedSoFar', vars)} ${i18n.translate('ar', 'credit.planGoesOn')}`);
  const pressed = "[...document.querySelectorAll('#credit-source-row [aria-pressed=\"true\"]')].filter((b) => b.offsetParent).map((b) => b.dataset.creditSource || b.dataset.creditShare).join()";
  await run(click('#gear')); await run(click('#credit-open'));
  assert.deepEqual([await run("[...document.querySelectorAll('[data-credit-source]')].filter((b) => b.offsetParent).map((b) => b.dataset.creditSource + b.disabled).join()"), await run(shown('#credit-share')), await run(`${text('#credit-source-sub')} === ${ar('credit.sourceFirst')}`)], ['sharetrue,credittrue', false, true]);
  tools.plan({ typed: KEY, confirm: 'yes' });
  await run(click('#credit-add'));
  await eventually("!document.querySelector('[data-credit-source=\"share\"]').disabled", 'the key');
  assert.equal(await run(pressed), 'credit');
  await run("document.querySelector('[data-credit-source=\"share\"]').focus()"); await key('Enter', 13, { text: '\r' });
  // the buttons of the panel take no click while a change is on its way, and a poll can show its outcome before: wait for both
  await eventually(`${pressed} === 'share,3' && !isCreditAsking`, 'the share');
  assert.equal(await run('document.activeElement.dataset.creditSource'), 'share', 'the focus stays');
  assert.equal(await run(`${text('#credit-source-sub')} === ${count({ plan: 3, credit: 0 })}`), true, 'the agents of the project, those of the archive too');
  await run(click('[data-credit-share="7"]'));
  await eventually(`${pressed} === 'share,7' && !isCreditAsking`, 'seven');
  assert.deepEqual([await run("$('credit-sides').lastChild.style.width"), await run(`${text('#credit-side-credit')} === ${ar('credit.sideCredit', { n: '70%' })}`), tools.asked().length], ['70%', true, 0]);
  await run(click('#credit-switch'));
  await eventually(`${text('#credit-source-sub')} === ${count({ plan: 3, credit: 1 })}`, 'the real count');
  for (const [width, height] of [[570, 600], [360, 500]]) { await size(width, height); assert.equal(await run(FITS), true, `${width}: the panel fits`); assert.equal(await run("[...document.querySelectorAll('#credit-source-row button')].every((b) => b.scrollWidth <= b.clientWidth)"), true, `${width}: no label is cut`); }
  await run(CUT_OFF_CREDIT_READS);
  await run('credit = { ...credit, runs: [], results: 0, isReady: true, isPaused: false, stopped: "", claude: true, fitting: 1, isTurn: false }; renderCredit()');
  assert.equal(await run(`${text('#credit-switch-sub')} === ${JSON.stringify(i18n.translate('ar', 'credit.waits').share)} && $('credit-switch-sub').classList.contains('gm-warn')`), true, 'the credit waits, and what to do');
  await run('credit = { ...credit, isTurn: true }; renderCredit()');
  assert.equal(await run(`${text('#credit-switch-sub')} === ${ar('credit.switchSub')} && !$('credit-switch-sub').classList.contains('gm-warn')`), true, 'only while it is so');
  const under = (change) => run(`credit = { ...credit, ${change} }; renderCredit(); ${text('#credit-switch-sub')}`);
  assert.equal(await under('isPaused: true'), i18n.translate('ar', 'credit.waits').paused);
  assert.equal(await under('isPaused: false, fitting: 0, unlabelled: 2'), i18n.translate('ar', 'credit.waits').label);
  assert.equal(await under('tooDear: 1'), i18n.plural('ar', 'credit.tooDear', 1), 'a task that the rest of the limit does not cover');
  assert.equal(await under("runs: [{ id: 'x', task: 'TASK-9', title: 'x', model: 'sonnet', phase: 'working', at: new Date().toISOString(), answers: 0, reserveUsd: 1.38 }]"), i18n.plural('ar', 'credit.tooDear', 1), 'also while another one runs');
  assert.equal(await under('tooDear: 0, isPaused: true'), i18n.translate('ar', 'credit.switchSub'), 'work goes on: the pause is said over the work');
  assert.equal(await under("isPaused: false, isReady: false, waiting: { command: 'credit-key add ab12cd34', usd: 10 }"), i18n.translate('ar', 'credit.waits').typed);
  assert.deepEqual([await run(`${shown('#credit-switch-row .cr-code')} && ${shown('#credit-switch-row .copy')}`), await run(FITS)], [true, true], 'the command for the terminal, under the switch');
  assert.equal(await under('isReady: true, waiting: null, runs: [], unlabelled: 0, fitting: 0'), i18n.translate('ar', 'credit.switchSub'), 'simply no task that fits');
  assert.equal(await run(shown('#credit-switch-row .cr-code')), false);
  await run('credit = { ...credit, leftUsd: 0.69, reservedUsd: 0 }; renderCredit()');
  assert.equal(await run(`${text('#credit-source-sub')} === ${ar('credit.sharePaused')} && !$('credit-full').hidden`), true);
  assert.equal(await run(text('#credit-full')), i18n.translate('ar', 'credit.full'), 'that the work stopped, and that a higher limit starts it again');
  const said = (change) => run(`credit = { ...credit, ${change} }; renderCredit(); ${text('#credit-source-sub')}`);
  assert.equal(await said("source: 'credit'"), JSON.parse(ar('credit.planGoesOn')), 'credit first starts nothing now either');
  assert.equal(await said("source: 'share', capUsd: 0, leftUsd: 0"), JSON.parse(ar('credit.sharePaused')));
  assert.equal(await said("capUsd: 10, leftUsd: 9, key: { ...credit.key, refused: true }"), JSON.parse(ar('credit.sharePaused')), 'the key was refused');
  await run('credit = { ...credit, leftUsd: 0.69, key: { ...credit.key, refused: false }, isReady: true, runs: [], results: 0 }; renderCredit()');
  assert.equal(await run(`${text('#credit-switch-sub')} === ${ar('credit.switchSub')}`), true, 'the line at the limit says it all');
  await run('credit = { ...credit, leftUsd: 9, results: 6, maxResults: 6 }; renderCredit()');
  assert.deepEqual([await run(text('#credit-line')), await run(text('#credit-switch-sub'))], [i18n.plural('ar', 'credit.held', 6), `${i18n.plural('ar', 'credit.held', 6)}. ${i18n.translate('ar', 'credit.heldMore')}`], 'held, in the gear and with where to look under the switch');
  await run('credit = { ...credit, results: 0 }; renderCredit()');
  await run("credit = { ...credit, leftUsd: 9, sources: ['plan', 'share', 'credit'], lastStarts: { plan: 7, credit: 3 } }; renderCredit()");
  assert.equal(await run(`${text('#credit-source-sub')} === ${JSON.stringify(`${i18n.translate('ar', 'credit.lastTen', { plan: 7, credit: 3 })} ${i18n.translate('ar', 'credit.otherGoesOn')}`)} && ${shown('[data-credit-source="plan"]')}`), true, 'as it will be');
});

test('a run at work is marked on its row and said over the work; stop all ends it, says why nothing starts, and one click asks again', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const { run, eventually, tools } = await openCredit(t, { language: 'ar', fakePlan: 'hang', tasks: [taskFile(7, 'اجعل <b>المجموع</b> صحيحا'), taskFile(8, 'وحد الرسائل'), taskFile(9, 'x'), taskFile(10, 'y')] });
  const ar = (name, vars) => JSON.stringify(i18n.translate('ar', name, vars));
  tools.plan({ typed: KEY, confirm: 'yes' });
  await run(click('#gear')); await run(click('#credit-open'));
  await run(click('#credit-add')); await eventually("!$('credit-switch').disabled", 'the key');
  await run(click('#credit-switch'));
  await eventually(`${shown('#creditbar')} && ${text('#creditbar-text')} === ${JSON.stringify(i18n.plural('ar', 'credit.barTasks', 3))}`, 'the line over the work');
  await eventually("document.querySelectorAll('.ox-ops .cr-mark').length === 3", 'the marks on their rows: as many at once as chosen, 3 at first');
  assert.equal(await run("$('gear-credit').textContent.includes('TASK-')"), false, 'the running tasks are on the page alone');
  assert.deepEqual(await run("(() => { const mark = document.querySelector('.ox-ops .cr-mark'), icon = mark.querySelector('svg').getBoundingClientRect(), box = mark.getBoundingClientRect(); return [mark.textContent, mark.title, mark.getAttribute('aria-label'), icon.left - box.left < box.right - icon.right]; })()"),
    ['API', ...Array(2).fill(i18n.translate('ar', 'credit.mark')), true], 'a key, then API, in Arabic too; the words are in the title and the name');
  assert.deepEqual(await run('Object.values({ ...REM_GROUP_ICON, ...SCHED_HOLD_ICON }).filter((name) => !ICON[name])'), [], 'every icon the lists name is there');
  assert.deepEqual(await run('[REM_GROUP_ICON.review, SCHED_HOLD_ICON.credit]'), ['key', 'key'], 'one sign for work on the credit');
  await waitFor(() => tools.calls('claude').length === 3, { what: 'the three programs to start', timeoutMs: WAIT_MS });
  await run(click('#gear')); await run(click('#creditbar-stop'));
  const stoppedWords = `${i18n.translate('ar', 'credit.stoppedWhy', { why: i18n.translate('ar', 'credit.stops').owner })} ${i18n.translate('ar', 'credit.switchYes')}`;
  await eventually(`!${shown('#creditbar')} && ${text('#credit-switch-sub')} === ${JSON.stringify(stoppedWords)}`, 'the end, and why');
  assert.deepEqual([tools.calls('claude').length, await run("$('credit-switch').getAttribute('aria-checked') + $('credit-switch').disabled")], [3, 'falsefalse'], 'the switch does not look on');
  await run(click('#credit-switch'));
  await eventually(`${shown('#creditbar')} && !isCreditAsking`, 'the next task after the new yes');
  assert.equal(tools.asked().length, 2);
  await run(click('#gear'));
  await run(click('#creditbar-stop'));
  await eventually(`!${shown('#creditbar')}`, 'the end of the last');
  await run(click('#gear')); await run(click('#credit-open')); await run(click('#credit-switch'));
  await eventually("credit.isReady && !$('credit-switch').disabled && $('credit-switch').getAttribute('aria-checked') === 'true'", 'on again'); await run(click('#credit-switch'));
  await eventually(`${text('#credit-switch-sub')} === ${ar('credit.switchOff')}`, 'off');
});

test('the limit: a slider and a number that are one value; it is saved by its button or Enter, a redraw keeps it, and 0 means no spending', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const { run, eventually, key, size, tools } = await openCredit(t, { language: 'ar', tasks: [] });
  const ar = (name, vars) => JSON.stringify(i18n.translate('ar', name, vars));
  // what is seen: the number, the slider and its words, is there something to save, the refusal
  const now = () => run("[$('credit-cap-field').value, $('credit-cap-slider').value, $('credit-cap-slider').getAttribute('aria-valuetext'), !$('credit-cap-save').hidden, $('credit-cap-problem').textContent]");
  tools.plan({ typed: KEY, confirm: 'yes' });
  await run(click('#gear')); await run(click('#credit-open')); await run(click('#credit-add')); await eventually("!$('credit-switch').disabled", 'the key');
  await run(click('#credit-switch')); await eventually('credit.isReady && !isCreditAsking', 'the yes');
  assert.deepEqual(await now(), ['10', '10', '$10', false, '']);
  await run("$('credit-cap-slider').focus()");
  await key('ArrowUp', 38); await key('ArrowUp', 38);
  assert.deepEqual(await now(), ['20', '20', '$20', true, '']);
  await run('readCredit()'); await run('readCredit()');
  assert.deepEqual([await now(), tools.asked().length], [['20', '20', '$20', true, ''], 1], 'kept through a redraw, and nothing is asked while it is chosen');
  await key('ArrowDown', 40); await key('ArrowDown', 40);
  assert.deepEqual((await now())[3], false, 'the saved value again: nothing to save');
  // the number: more than the slider can show, Arabic digits, and what is refused
  await run(type('250')); assert.deepEqual(await now(), ['250', '100', '$250', true, '']);
  await run(type('10000')); assert.deepEqual([await now(), await run("$('credit-cap-field').scrollWidth <= $('credit-cap-field').clientWidth")], [['10000', '100', '$10000', true, ''], true], 'the highest, whole in its box');
  await run(type('٣٥')); assert.deepEqual((await now()).slice(0, 2), ['35', '35']);
  const wrong = JSON.parse(ar('credit.capWrong', { min: 5, max: 10000 }));
  assert.equal(wrong, 'اكتب 0، أو رقما من 5 إلى 10000');
  for (const text of ['3', '10001', '7.5', '-5', '', 'x', '1e2']) {
    await run(type(text)); assert.equal((await now())[4], '', `${text}: not while it is typed`);
    await key('Enter', 13, { text: '\r' }); assert.deepEqual([(await now())[0], (await now())[4], await run("$('credit-cap-field').getAttribute('aria-invalid')")], [text, wrong, 'true']);
  }
  assert.deepEqual([await run('credit.capUsd'), tools.asked().length], [10, 1]);
  // a no in the window keeps what was chosen, a yes saves it
  tools.plan({ confirm: 'no' }); await run(type('250')); await key('Enter', 13, { text: '\r' });
  await eventually(`${text('#credit-note')}.includes(${ar('credit.refusals')}.refused)`, 'the refusal'); assert.deepEqual(await now(), ['250', '100', '$250', true, '']);
  tools.plan({ confirm: 'yes' }); await run(click('#credit-cap-save')); await eventually('credit.capUsd === 250 && !isCreditAsking', 'the higher limit');
  assert.deepEqual([await now(), tools.asked().length, await run('document.activeElement.id')], [['250', '100', '$250', false, ''], 3, 'credit-cap-field']);
  // the estimate only when the server has one
  assert.equal(await run(text('#credit-left')), JSON.parse(ar('credit.left', { left: '\u2068$250\u2069' })));
  // 0
  await run("{ const slider = $('credit-cap-slider'); slider.value = 0; slider.dispatchEvent(new Event('input')); }"); await run(click('#credit-cap-save'));
  // a poll can show the 0 while the save is still on its way, and the switch takes no click then
  await eventually(`!isCreditAsking && credit.capUsd === 0 && ${text('#credit-full')} === ${ar('credit.zero')} && ${shown('#credit-full')} && ${text('#credit-line')} === ${ar('credit.zero')}`, 'no spending');
  assert.equal(tools.asked().length, 3, 'lowering asks nothing');
  await run(click('#credit-switch')); await eventually('!credit.enabled && !isCreditAsking', 'off'); await run(click('#credit-switch'));
  await eventually(`${text('#credit-note')}.includes(${ar('credit.refusals')}['no-limit'])`, 'why it is not turned on');
  await run(CUT_OFF_CREDIT_READS);
  await run("credit = { ...credit, enabled: true, isReady: true, capUsd: 20, spentUsd: 1.5, leftUsd: 18.5, tasksLeft: 12 }; renderCredit()");
  assert.equal(await run(text('#credit-left')), i18n.plural('ar', 'credit.leftTasks', 12, { left: JSON.parse(ar('credit.left', { left: '\u2068$18.50\u2069' })) }));
  for (const [width, height] of [[570, 600], [360, 500]]) { await size(width, height); assert.equal(await run(FITS), true, `${width}: the panel fits`); }
  assert.equal(await run("getComputedStyle($('credit-cap-field')).direction"), 'ltr');
});

test('the finished tasks of the credit are on the page: the row stays when the result is taken, and one line opens the older ones', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  for (const language of ['ar', 'en']) {
    const { run, eventually, size, key, tools, project } = await openCredit(t, { language, tasks: [taskFile(7, language === 'ar' ? 'صفحة <b>الطلبات</b>: تذكر آخر تصفية اختارها القارئ في كل مرة' : 'Orders page: <b>remember</b> the last filter the reader chose')] });
    const say = (name, vars) => i18n.translate(language, name, vars); const words = say('credit.review'); const why = say('credit.outcomes');
    tools.plan({ typed: KEY, confirm: 'yes' });
    await run(click('#gear')); await run(click('#credit-open')); await run(click('#credit-add')); await eventually("!$('credit-switch').disabled", 'the key'); await run(click('#credit-switch'));
    const row = "document.querySelector('#now .ox-tr[data-item=\"TASK-7\"]')"; const state = `${row}?.querySelector('.cr-fin')?.textContent.trim()`; const mark = `${row}.querySelector('.ox-st').className`;
    await eventually(`${state} === ${forScript(`${words.ended} · ${words.waits}`)}`, 'the result, on its row');
    assert.deepEqual([await run(mark), await run("$('gear-credit').querySelectorAll('[data-item], [data-credit-task]').length"), await run(`${row}.querySelectorAll('b').length`)], ['ox-st ok', 0, 0]);
    // somebody closes the task and removes the folder: the row says so and does not go
    const file = path.join(project.root, taskFile(7, 'x')[0]);
    await run("var gone = 0; new MutationObserver(() => { if (!document.querySelector('#now [data-item=\"TASK-7\"]')) gone += 1; }).observe($('now'), { childList: true })");
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('status: To Do', 'status: Done'));
    await eventually(`${state} === ${forScript(words.ended)}`, 'the end of the wait');
    assert.deepEqual([await run('gone'), await run(mark)], [0, 'ox-st k-info'], 'it was there all the time; a closed task proves no review, and its folder is still there');
    await run("closeDrawer?.()");
    // every end, as the server would say it; no answer replaces them, also none to a request that is on its way already
    await run(`(async () => { while (inFlight) await new Promise((resolve) => setTimeout(resolve, 10));
      const realFetch = window.fetch; window.fetch = (url, ...rest) => (String(url).startsWith('/api/') ? new Promise(() => {}) : realFetch(url, ...rest)); creditTurn += 1; clearTimeout(creditTimer); setGear(false); })()`);
    await run(`
      var before = (minutes) => new Date(Date.now() - minutes * 60000).toISOString(); var real = credit.runs[0];
      var more = (id, change) => ({ ...real, id, at: before(10), endedAt: before(9.3), title: '', review: undefined, files: undefined, worktree: undefined, branch: undefined, verdict: undefined, reviewedBy: undefined, ...change });
      var ends = [more('a', { review: 'waits', verdict: 'changes', reviewedBy: 'opus' }), more('b', { review: 'merged' }), more('c', { outcome: 'off-limits', review: 'waits' }), more('d', { review: 'unchanged' }), more('e', { review: 'removed' }), more('f', { review: 'reviewed' }),
        more('g', { outcome: 'owner' }), more('h', { endedAt: undefined }), more('i', { outcome: 'not-started', error: 'no-worktree', spentUsd: 0 }), more('j', { review: 'waits', notReviewed: 'run' }), more('k', { review: 'waits', verdict: 'changes', reviewedBy: 'opus', isFixUnreviewed: true, notReviewed: 'cap' }), more('l', { review: 'waits', verdict: 'good', reviewedBy: 'opus' }), more('m', { outcome: 'cap' }), more('n', { outcome: 'network' }), more('o', { outcome: 'owner', endedBy: 'tampered' })];
      lastState = { ...lastState, tasks: lastState.tasks.map((task) => ({ ...task, status: 'To Do' })) }; credit = { ...credit, runs: [real, ...ends] }; renderCredit()`);
    assert.deepEqual(await run(`[${shown('#older-toggle')}, ${text('#older-toggle')}, ${shown('#older')}]`), [true, say('credit.older'), false]);
    await run("$('older-toggle').focus()"); await key('Enter', 13, { text: '\r' });
    assert.deepEqual([await run(text('#older-toggle')), await run("$('older-toggle').getAttribute('aria-expanded')"), await run(shown('#older')), await run('document.activeElement.id')], [say('credit.olderHide'), 'true', true, 'older-toggle']);
    const ended = words.ended;
    assert.deepEqual(await run("[...document.querySelectorAll('#older .ox-tr')].map((one) => [one.querySelector('.ox-st').className.replace('ox-st ', ''), one.querySelector('.cr-fin > span').textContent.trim()].join('|'))"), [
      `k-warn|${ended} · ${words.waits}`, `ok|${say('credit.endMerged')}`, `fail|${say('credit.endFailed', { why: why['off-limits'] })}`, `k-info|${ended} · ${words.unchanged}`, `k-info|${say('credit.endRemoved')}`, `k-info|${say('credit.endRemoved')}`,
      `halt|${say('credit.endStopped', { why: why.owner })}`, `k-info|${ended}`, `fail|${say('credit.endNotStarted', { why: say('credit.refusals')['no-worktree'] })}`, `k-warn|${say('credit.endUnreviewed')}`, `k-warn|${say('credit.endUnreviewed')}`, `ok|${ended} · ${words.waits}`,
      `k-warn|${say('credit.endStopped', { why: why.cap })}`, `halt|${say('credit.endStopped', { why: why.network })}`, `fail|${say('credit.endStopped', { why: say('credit.stops').tampered })}`], 'no green check for what failed, was stopped or was not reviewed; the one on the list above is not here again');
    // a run that another one's end stopped is recorded with that end: its words say what stopped the work, not that this task did it
    assert.deepEqual(await run("['wrong-payer', 'tampered'].map((why) => endWhy({ outcome: why, endedBy: why }))"), [say('credit.stops')['wrong-payer'], say('credit.stops').tampered]);
    // the same ends once the task is Done, not Done, or archived: the mark, the words and whether a sign stands beside them
    const drawn2 = (status, change, isOlder) => run(`(() => { const { tasks, archivedTasks } = lastState; const one = { id: 'TASK-7', title: 'x', status: 'Done' };
      lastState = { ...lastState, tasks: ${forScript(status)} === 'archived' ? [] : [{ ...one, status: ${forScript(status)} }], archivedTasks: ${forScript(status)} === 'archived' ? [one] : [] };
      const box = document.createElement('div'); box.innerHTML = finishedRow('TASK-7', 'x', more('z', ${forScript(change)}), ${isOlder}); lastState = { ...lastState, tasks, archivedTasks };
      const row = box.firstElementChild; return [row.querySelector('.ox-st').className.replace('ox-st ', ''), row.querySelector('.cr-fin > span').textContent.trim(), Boolean(row.querySelector('.cr-fin svg')), row.title]; })()`);
    const reviewed = { verdict: 'changes', reviewedBy: 'sonnet', notReviewed: 'run', isFixUnreviewed: true };
    for (const isOlder of [false, true]) {
      for (const [review, said] of [['merged', words.merged], ['removed', words.removed], ['reviewed', words.reviewed], ['unchanged', words.unchanged]]) {
        for (const more of [{}, reviewed, { verdict: 'unsure', reviewedBy: 'sonnet' }]) {
          const [icon, line, isSigned, tip] = await drawn2('Done', { review, ...more }, isOlder);
          assert.deepEqual([icon, line, isSigned, tip.includes(said)], ['ok', ended, false, true], `${review}: finished, and no more`);
          if (more.verdict) assert.ok(tip.includes(say('credit.said', { model: 'Sonnet', verdict: say('credit.verdicts')[more.verdict] })), tip);
        }
      }
      const looks = async (status, change) => (await drawn2(status, change, isOlder)).slice(0, 3);
      assert.deepEqual(await looks('Done', { review: 'waits', ...reviewed }), ['k-info', ended, false], 'its folder is still there, and nobody waits for it');
      for (const status of ['To Do', 'In Progress', 'archived']) {
        assert.deepEqual(await looks(status, { review: 'reviewed', ...reviewed }), ['k-info', say('credit.endRemoved'), false], status);
        assert.deepEqual(await looks(status, { review: 'merged' }), ['ok', say('credit.endMerged'), false], status);
        assert.deepEqual(await looks(status, { review: 'waits', ...reviewed }), ['k-warn', say('credit.endUnreviewed'), false], status);
        assert.deepEqual(await looks(status, { review: 'waits', verdict: 'unsure' }), ['ok', `${ended} · ${words.waits}`, !isOlder], status);
      }
      assert.equal((await looks('Done', { review: 'removed', outcome: 'cap' }))[0], 'k-warn', 'work that stopped at its cap did not finish');
    }
    const names = await run("[...document.querySelectorAll('#older .ox-tr')].map((one) => one.getAttribute('aria-label'))"); const took = say('credit.took', { time: say('credit.sec', { n: 42 }) });
    assert.ok(names[0].startsWith('TASK-7 · ') && names[0].includes(say('credit.said', { model: 'Opus', verdict: say('credit.verdicts').changes })) && names[0].includes(`Sonnet · ${took}`), names[0]);
    assert.ok(names[1].includes(say('credit.endMerged')) && names[2].includes(words.waits) && names[4].includes(words.removed), 'what became of it');
    assert.equal(names[7].includes(say('credit.took', { time: '' }).trim()), false, 'no duration that is not known');
    assert.ok(names[9].includes(say('credit.noReview').run) && names[10].includes(say('credit.noReview').cap), 'why it was not reviewed');
    assert.equal(await run("[...document.querySelectorAll('#older bdi')].every((name) => name.textContent.length > 10)"), true, 'a title that the record does not have comes from the task');
    await run(`lastState = { ...lastState, pipeline: { ...lastState.pipeline, loose: [], rows: [{ id: 'TASK-9', title: 'x', state: 'run', step: 0, local: true, since: before(3), agent: { id: 'a', role: 'executor', model: 'opus', startedAt: before(3) }, times: [] }, ...['a', 'c', 'j'].map((id, i) => ({ id: \`TASK-1\${i}\`, title: real.title || ${forScript(say('credit.olderList').repeat(3))}, state: id === 'c' ? 'fail' : 'wait', step: 1, local: true, since: before(9), credit: ends.find((one) => one.id === id) }))] }, workers: [] }; renderNow(lastState)`);
    assert.deepEqual([await run(text('#ops-cnt')), await run("document.querySelectorAll('#now .cr-fin').length"), await run("document.querySelectorAll('#older .ox-tr').length"), await run("document.querySelectorAll('#now .ox-tr')[1].className.includes('ox-ended')")], ['1', 3, 13, true], 'the number is the running work; what is a row is not in the older ones');
    for (const [width, height] of [[1400, 900], [570, 700], [360, 700]]) {
      await size(width, height);
      assert.equal(await run("document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#now .ox-tr, #older .ox-tr')].every((one) => one.scrollWidth <= one.clientWidth + 1)"), true, `${language} ${width}: nothing sticks out`);
      if (width > 1000) assert.equal(await run("[...document.querySelectorAll('#now .cr-fin, #older .cr-fin')].every((one) => one.previousElementSibling.offsetWidth > 100 && one.offsetWidth > 100)"), true, 'the title and the words each have a column of their own');
      assert.equal(await run("[...document.querySelectorAll('#now .ok ~ .cr-fin > span, #now .k-warn ~ .cr-fin > span, #older .ok ~ .cr-fin > span:first-child, #older .k-warn ~ .cr-fin > span:first-child, #older .k-info ~ .cr-fin > span:first-child, #now .k-info ~ .cr-fin > span')].every((one) => one.scrollWidth <= one.clientWidth + 1)"), true, `${language} ${width}: no words of a result are cut`);
    }
    await size(570, 900);
    await run("document.querySelector('#older .ox-tr:nth-child(2)').focus(); credit = { ...credit, runs: credit.runs.map((one) => ({ ...one, spentUsd: 0.2 })) }; renderCredit()");
    assert.equal(await run("document.activeElement.closest('#older') !== null"), true, 'a redraw keeps the focus in the list');
    await key('Enter', 13, { text: '\r' });
    await eventually("drawerId === 'TASK-7'", 'the details of the task');
    await run("credit = { ...credit, runs: [real] }; renderCredit()");
    const drawn = async (change) => { await run(`credit = { ...credit, runs: [{ ...real, verdict: undefined, ...${forScript(change)} }] }; renderDrawerCredit()`); return run(text('#drawer-credit')); };
    const cut = await drawn({ notReviewed: 'run' });
    assert.deepEqual([cut.includes(say('credit.noReviewWhy', { why: '' }).replace(/[\u2068\u2069]/g, '').trim()), cut.includes(say('credit.noReview').run), cut.includes(say('credit.verdicts').unsure)], [true, true, false], 'a review that was cut short is none');
    const half = await drawn({ verdict: 'changes', reviewedBy: 'opus', notReviewed: 'cap', isFixUnreviewed: true });
    for (const words of [say('credit.said', { model: 'Opus', verdict: say('credit.verdicts').changes }), say('credit.noFixReviewWhy', { why: '' }).replace(/[\u2068\u2069]/g, '').trim(), say('credit.noReview').cap]) assert.ok(half.includes(words), words);
    assert.ok((await drawn({ verdict: 'changes', reviewedBy: 'opus', isFixUnreviewed: true, notReviewed: 'unknown' })).includes(say('credit.noFixReview')));
    await run("credit = { ...credit, runs: [{ ...real, worktree: undefined, review: 'removed' }] }; renderDrawerCredit()");
    assert.equal(await run(`${text('#drawer-credit')}.includes(${forScript(say('credit.fates').removed)})`), true);
    await run("credit = { ...credit, runs: [] }; renderCredit()");
    assert.deepEqual([await run(shown('#older-toggle')), await run(shown('#older'))], [false, false], 'nothing older, no line');
  }
});

test('a running task names its stage in one word, and its mark is the model of the run that is on', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  for (const [language, build, review, fix] of [['ar', 'بناء', 'مراجعة', 'تصحيح'], ['en', 'Building', 'Reviewing', 'Fixing']]) {
    const row = "document.querySelector('#now .ox-tr[data-item=\"TASK-7\"]')";
    const said = `[${row}?.querySelector('.sl')?.textContent, ${row}?.querySelector('.ox-who .mdot')?.getAttribute('aria-label'), ${row}?.querySelector('.sl')?.title, ${row}?.title.split(' ')[0]].join('|')`;
    for (const [plan, [stage, model]] of [[{ runs: { build: 'hang' } }, [build, 'Haiku']], [{ runs: { review: 'hang' } }, [review, 'Sonnet']], [{ reviews: ['changes'], runs: { fix: 'hang' } }, [fix, 'Haiku']]]) {
      const [name, text] = taskFile(7, 'Fix the total'); // Haiku does it and Sonnet reviews it
      const { run, eventually, tools } = await openCredit(t, { language, tasks: [[name, text.replace('  - credit-ok\n', '  - credit-ok\n  - credit-haiku\n')]] });
      tools.plan({ typed: KEY, confirm: 'yes', ...plan });
      await run(click('#gear')); await run(click('#credit-open')); await run(click('#credit-add')); await eventually("!$('credit-switch').disabled", 'the key');
      await run(click('#credit-switch'));
      await eventually(`${said} === '${stage}|${model}|${stage} · ${model}|${stage}'`, `${stage}, ${model}`);
    }
  }
});

test('the switch is on only while the yes holds: off and faded without a key, and another key leads to the question at once', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const { run, eventually, tools, size } = await openCredit(t, { tasks: [] });
  const sub = text('#credit-switch-sub'); const look = "[$('credit-switch').getAttribute('aria-checked'), $('credit-switch').disabled].join()";
  tools.plan({ typed: KEY, confirm: 'yes' });
  await run(click('#gear')); await run(click('#credit-open')); await run(type('50'));
  await run(click('#credit-add')); await eventually("!$('credit-switch').disabled", 'the key');
  assert.deepEqual([await run('credit.enabled'), tools.asked().length], [false, 0], 'where the work was off, a new key asks nothing');
  await run(type('50')); await run(click('#credit-cap-save')); await eventually('credit.capUsd === 50 && !isCreditAsking', 'the limit');
  await run(click('#credit-switch')); await eventually(`credit.isReady && ${look} === 'true,false'`, 'on');
  await run(click('#credit-delete'));
  // after a change of the key the buttons are drawn again only by the next read: the button itself is waited for
  await eventually(`!$('credit-add').disabled && !credit.key.saved && ${look} === 'false,true' && ${sub} === 'All work is on the subscription. Add the key first.'`, 'off by itself, and why');
  assert.deepEqual([await run('credit.enabled'), await run('credit.capUsd'), await run("getComputedStyle($('credit-switch')).opacity < 0.6"), await run(text('#credit-line'))], [false, 50, true, 'Off']);
  await run(click('#credit-add')); await eventually(`credit.key.saved && !isCreditAsking && ${look} === 'false,false'`, 'a new key, still off');
  const asked = tools.asked().length;
  await run(click('#credit-switch')); await eventually('credit.isReady', 'on by the owner alone');
  assert.equal(tools.asked().length, asked + 1);
  // a key that Console refused, replaced while the work was on
  await run("var isRefused = true; var before = window.fetch; window.fetch = async (...all) => { const res = await before(...all); if (all[0] !== '/api/credit' || !isRefused) return res; const answer = await res.json(); return new Response(JSON.stringify({ ...answer, isReady: false, key: { ...answer.key, refused: true } })); }; readCredit()");
  await eventually(`${shown('#credit-add')} && ${look} === 'false,false' && ${sub} === 'Needs your yes again. Turn it on to agree.'`, 'the switch does not look on without the yes');
  tools.plan({ typed: KEY.replace('Fake', 'Next'), confirm: 'yes' });
  await run("isRefused = false; $('credit-add').click()");
  await eventually(`credit.isReady && ${look} === 'true,false'`, 'the yes in the same flow');
  assert.deepEqual([tools.asked().length, /up to \$50 with this key until/.test(tools.asked().at(-1))], [asked + 2, true]);
  // after an update the work goes on in the host of the version before it (lib/credit-client.js hostVersion)
  await run("var plain = window.fetch; window.fetch = async (...all) => { const res = await plain(...all); return all[0] === '/api/credit' ? new Response(JSON.stringify({ ...await res.json(), hostVersion: '1.2.3' })) : res; }; readCredit()");
  await eventually(`${sub}.endsWith(' The credit part runs version 1.2.3 until you turn it off and on.')`, 'the version');
  for (const width of [360, 570]) { await size(width, 900); assert.equal(await run(FITS), true, `${width} px`); }
});

test('once the panel says why something was not done, the next click counts, however slow the server answers', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const { run, eventually, tools } = await openCredit(t, { tasks: [] });
  tools.plan({ typed: KEY, confirm: 'no' });
  await run(click('#gear')); await run(click('#credit-open'));
  await run(click('#credit-add')); await eventually("!$('credit-switch').disabled", 'the key');
  await run("var realFetch = window.fetch; window.fetch = async (...all) => { if (all[0] === '/api/credit') await new Promise((done) => setTimeout(done, 1500)); return realFetch(...all); }");
  await run(click('#credit-switch'));
  await eventually(`${text('#credit-note')}.includes('you did not agree')`, 'the refusal in words');
  tools.plan({ confirm: 'yes' });
  await run(click('#credit-switch'));
  await eventually('credit.isReady', 'the yes');
  assert.equal(tools.asked().length, 2);
});

test('where the yes is missing, one click keeps the work off without a window, and nothing asks for the yes any more', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const { run, eventually, tools, base, size } = await openCredit(t, { tasks: [] });
  tools.plan({ typed: KEY, confirm: 'yes' });
  const next = async () => JSON.stringify(await (await fetch(`${base}/api/schedule/next`)).json());
  await run(click('#gear')); await run(click('#credit-open'));
  await run(click('#credit-add')); await eventually("!$('credit-switch').disabled", 'the key');
  assert.equal(await run(shown('#credit-keep-off')), false, 'off, and nothing is missing');
  await run(click('#credit-switch')); await eventually('credit.isReady && !isCreditAsking', 'the yes');
  assert.equal(await run(shown('#credit-keep-off')), false, 'on');
  await run("askCredit('stop', {}).then(readCredit)"); await eventually(`!credit.isReady && ${shown('#credit-keep-off')}`, 'the yes is gone');
  for (const width of [360, 570]) { await size(width, 900); assert.equal(await run(FITS), true, `${width} px`); }
  assert.notEqual(await run(text('#credit-line')), 'Off');
  const asked = tools.asked().length;
  await run("$('credit-keep-off').focus(), $('credit-keep-off').click()");
  await eventually(`!credit.enabled && !isCreditAsking && ${text('#credit-line')} === 'Off; the key is saved'`, 'off');
  assert.deepEqual([await run(shown('#credit-keep-off')), await run(text('#credit-switch-sub')), await run("$('credit-switch').getAttribute('aria-checked')"), await run('document.activeElement.id'), tools.asked().length], [false, 'All work is on the subscription.', 'false', 'credit-switch', asked]);
  assert.doesNotMatch(await next(), /consoleCredit/);
  await run(click('#credit-switch')); await eventually('credit.isReady', 'on again, by a yes');
  assert.equal(tools.asked().length, asked + 1);
});

test('how many tasks at once on the credit: plus and minus, quick clicks count, no window, and the agents of the gear stay as they are', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const { run, eventually, tools, key, size } = await openCredit(t, { tasks: [] });
  tools.plan({ typed: KEY, confirm: 'yes' });
  const row = "[$('credit-at-once').textContent, $('credit-at-once-less').disabled, $('credit-at-once-more').disabled].join()";
  await run(click('#gear')); await run(click('#credit-open'));
  assert.equal(await run(row), '3,true,true', 'before there is a key it cannot be changed');
  await run(click('#credit-add')); await eventually(`${row} === '3,false,false'`, 'the key');
  await run("for (const n of [1, 2, 3]) $('credit-at-once-more').click()");
  assert.equal(await run(row), '5,false,true', 'shown at once, and it stops at the end');
  await eventually('credit.atOnce === 5 && atOnceWish === null', 'the newest of the quick clicks');
  await run("$('credit-at-once').focus()"); await key('ArrowDown', 40); await key('ArrowLeft', 37);
  await eventually('credit.atOnce === 3 && atOnceWish === null', 'the arrows');
  assert.deepEqual([tools.asked().length, await run('shownWork().agents'), await run('shownWork().parallel'), await run("['valuenow', 'valuemin', 'valuemax'].map((name) => $('credit-at-once').getAttribute(`aria-${name}`)).join()")], [0, 2, false, '3,1,5']);
  for (const width of [360, 570]) { await size(width, 900); assert.equal(await run(FITS), true, `${width} px`); }
  await run(CUT_OFF_CREDIT_READS);
  await run('credit = { ...credit, atOnce: 1, isAtOnceBroken: true }; renderCredit()');
  assert.match(await run(text('#credit-at-once-sub')), /could not be read, so one task runs at a time/);
});

test('how to make the key: closed at first, three steps with fixed links, gone once a key is saved', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const checksWidths = process.platform === 'darwin'; // the fonts of macOS
  if (!checksWidths) t.diagnostic('text widths depend on macOS fonts');
  const PAGES = ['https://platform.claude.com/settings/workspaces', 'https://platform.claude.com/spending/spend-limits', 'https://platform.claude.com/keys/api-keys'];
  for (const language of ['ar', 'en']) {
    const { run, eventually, tools, size, key } = await openCredit(t, { language, tasks: [] });
    const say = (name) => i18n.translate(language, name);
    const help = "[$('credit-steps').getClientRects().length > 0, $('credit-help').getAttribute('aria-expanded')].join()";
    await run(click('#gear')); await eventually(shown('#credit-open'), 'the row in the gear'); await run(click('#credit-open'));
    assert.deepEqual([await run(help), await run(text('#credit-key-sub')), await run(text('#credit-only'))], ['false,false', say('credit.keyNone'), say('credit.keyOnly')]);
    await run("$('credit-help').focus()"); await key('Enter', 13, { text: '\r' });
    assert.equal(await run(help), 'true,true');
    assert.deepEqual(await run("[...document.querySelectorAll('#credit-steps a')].map((a) => [a.href, a.target, a.rel])"), PAGES.map((page) => [page, '_blank', 'noopener noreferrer']));
    assert.deepEqual(await run("[...document.querySelectorAll('#credit-steps bdi')].map((name) => name.textContent)"), ['Create workspace', 'Workspace limits', 'Set limit', 'Monthly spend limit', 'Create key', 'Scope', 'Organization']);
    for (const width of [360, 570]) { await size(width, 900); assert.deepEqual([await run(FITS), await run("[...document.querySelectorAll('#credit-steps bdi')].every((name) => name.getClientRects().length === 1)")], [true, true], `${language} ${width}: inside, each name in one piece`);
      if (checksWidths) assert.ok(await run("(() => { const how = document.querySelector('#credit-steps li p'); return how.offsetHeight < 2.5 * parseFloat(getComputedStyle(how).lineHeight); })()"), `${language} ${width}: step 1 takes two lines at most`); }
    await run(click('#credit-back')); await run(click('#credit-open'));
    assert.equal(await run(help), 'false,false', 'closed again the next time');
    tools.plan({ typed: 'not-a-key' }); await run(click('#credit-add'));
    await eventually(`${text('#credit-note')}.includes(${JSON.stringify(i18n.translate(language, 'credit.refusals')['key-shape'])})`, 'what a key looks like');
    tools.plan({ typed: KEY, confirm: 'yes' }); await run(click('#credit-add')); await eventually('credit.key.saved', 'the key');
    assert.deepEqual([await run(shown('#credit-help')), await run(shown('#credit-only'))], [false, false]);
    await run(CUT_OFF_CREDIT_READS);
    await run("credit = { ...credit, typedError: 'key-changed' }; renderCredit()");
    assert.equal(await run(text('#credit-switch-sub')), say('credit.notDone').replace('{why}', say('credit.refusals')['key-changed']), 'why a typed key turned nothing on');
    await run("credit = { ...credit, key: { ...credit.key, refused: true, isOrgWide: true } }; renderCredit()");
    assert.deepEqual([await run(shown('#credit-help')), await run(text('#credit-key-sub'))], [true, say('credit.keyOrg')], 'another key is needed: the steps are there again');
  }
});

test('a saved limit stays: an answer from before the save, or a slow one after it, never shows the old limit or loses a click', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const { run, eventually, tools, base } = await openCredit(t, { tasks: [] });
  const shownLimit = () => run("[$('credit-cap-field').value, $('credit-cap-slider').value, $('credit-cap-field').disabled, $('credit-cap-save').hidden]");
  const stored = async () => (await (await fetch(`${base}/api/credit`)).json()).capUsd;
  tools.plan({ typed: KEY, confirm: 'yes' });
  await run(click('#gear')); await run(click('#credit-open'));
  await run(click('#credit-add')); await eventually("!$('credit-switch').disabled", 'the key');
  await run(click('#credit-switch')); await eventually('credit.isReady && !isCreditAsking', 'the yes');
  // the server has answered this read with the old limit, and the answer is still on its way while a higher one is saved
  await run("var realFetch = window.fetch, late = null; window.fetch = async (...all) => { const answer = await realFetch(...all); if (all[0] === '/api/credit' && !late) { late = {}; await new Promise((go) => { late.go = go; }); } return answer; }");
  await run('void (oldRead = readCredit())'); await eventually('late?.go', 'an answer on its way');
  await run(type('60')); await run(click('#credit-cap-save'));
  await eventually('credit.capUsd === 60 && !isCreditAsking', 'the higher limit');
  await run('late.go(); oldRead.then(() => true)');
  assert.deepEqual([await run('credit.capUsd'), await shownLimit(), await stored()], [60, ['60', '60', false, true], 60], 'the old answer changes nothing');
  // every read is slow now: the answer to the save itself is enough
  await run("window.fetch = async (...all) => { if (all[0] === '/api/credit') await new Promise(() => {}); return realFetch(...all); }; void readCredit()");
  await run(type('70')); await run(click('#credit-cap-save')); await eventually(`!isCreditAsking && ${text('#credit-note')} === ''`, 'saved');
  await run('renderCredit()');
  assert.deepEqual([await shownLimit(), await stored()], [['70', '70', false, true], 70], 'the new limit, and the panel takes a click');
  await run(type('20')); await run(click('#credit-cap-save')); await eventually("!isCreditAsking && $('credit-cap-save').hidden", 'the next save');
  assert.deepEqual([await shownLimit(), await stored()], [['20', '20', false, true], 20], 'the click after it counts');
});
