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
const { SKIP, openPage, CUT_OFF_CREDIT_READS } = require('./support/browser-page');
const i18n = require('../plugin/monitor/i18n');

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const { creditLine, creditWait } = vm.runInNewContext(`${html.slice(html.indexOf('/* gear-logic:begin */'), html.indexOf('/* gear-logic:end */'))}; ({ creditLine, creditWait })`);
const KEY = `sk-ant-api03-${'Fake_Key-0123456789abcdef'.repeat(3)}`;
const state = (over = {}, key = {}) => ({ enabled: true, isReady: true, isPaused: false, stopped: '', waiting: null, results: 0, maxResults: 6, fitting: 0, isTurn: true, source: 'credit', unlabelled: 0, capUsd: 10, leftUsd: 5, reservedUsd: 0, minReserveUsd: 1.08, claude: true, runs: [], ...over, key: { saved: true, mode: 'keychain', refused: false, ...key } });
const AT_WORK = [{ phase: 'working' }];

test('the line in the gear: the most urgent thing first, and nothing before the server has answered', () => {
  const cases = [[null, ''], [state(), 'on'], [state({ enabled: false }), 'offKey'], [state({ enabled: false }, { saved: false }), 'off'], [state({ isReady: false }, { saved: false }), 'noKey'],
    [state({}, { saved: false, mode: 'typed' }), 'on'], [state({ isReady: false }, { refused: true }), 'refused'], [state({ isReady: false }), 'yes'], [state({ capUsd: 0, leftUsd: 0 }), 'zero'], [state({ capUsd: 0, leftUsd: 0, isReady: false }), 'zero'], [state({ claude: false }), 'noClaude'], [state({ claude: null }), 'on'], [state({ leftUsd: 0.5 }), 'cap'],
    [state({ leftUsd: 0.5, reservedUsd: 1 }), 'on'], [state({ enabled: false, problem: 'x' }), 'broken'], [state({ runs: AT_WORK }), 'running'], [state({ enabled: false, problem: 'x', isUnsupported: true }), 'unsupported']];
  for (const [credit, line] of cases) assert.equal(creditLine(credit), line, JSON.stringify(credit));
});

test('why nothing starts now: one reason, with its words in both languages', () => {
  const cases = [[state({ waiting: { command: 'x' }, isReady: false }), 'typed'], [state({ isReady: false }), ''], [state({ isReady: false, stopped: 'owner' }), ''], [state({ capUsd: 0, leftUsd: 0, isPaused: true }), ''], [state({ isPaused: true }), 'paused'], [state({ results: 6 }), 'review'], [state({ results: 5, runs: AT_WORK }), 'review'],
    [state({ leftUsd: 0.5 }), ''], [state({ claude: false }), ''], [state({ fitting: null }), 'looking'], [state({ fitting: 1 }), 'soon'], [state({ fitting: 1, isTurn: false, source: 'share' }), 'share'], [state({ fitting: 1, isTurn: false, source: 'plan' }), 'plan'], [state({ unlabelled: 2 }), 'label'], [state(), 'none']];
  for (const [credit, why] of cases) assert.equal(creditWait(credit), why, JSON.stringify(credit));
  const { STOP_REASONS } = require('../plugin/monitor/lib/credit-spend');
  for (const language of ['ar', 'en']) {
    for (const [, why] of cases) if (why) assert.ok(i18n.translate(language, 'credit.waits')[why], why);
    for (const reason of STOP_REASONS) if (reason) assert.ok(i18n.translate(language, 'credit.stops')[reason], reason);
  }
});

test('every code the server can answer with, and every end of a run, has its words', () => {
  const lib = (file) => fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'lib', file), 'utf8');
  const codes = ['credit-service.js', 'console-key.js', 'key-owners.js', 'key-hand-over.js', 'credit-run.js', 'credit-spend.js'].flatMap((file) => [...lib(file).matchAll(/new (?:CreditError|KeyError|RunError|SpendError)\('([\w-]+)'/g)].map((match) => match[1]));
  const words = i18n.translate('en', 'credit.refusals');
  assert.deepEqual([...new Set(codes)].filter((code) => !words[code]), []);
  for (const outcome of ['server', 'lost', 'owner', 'cap', 'off-limits']) assert.ok(i18n.translate('en', 'credit.outcomes')[outcome], outcome);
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

test('from the key to the result: one yes, and the task runs by itself', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, eventually, key, size, tools, env } = await openCredit(t);
  await run(click('#gear'));
  await eventually(`${shown('#credit-open')} && ${text('#credit-line')} === 'Off'`, 'the row in the gear');
  await run(click('#credit-open'));
  assert.deepEqual([await run(shown('#gear-main')), await run('document.activeElement.id'), await run(shown('#credit-only') + ' && ' + shown('#credit-help')), await run("$('credit-switch').disabled"), await run("$('credit-cap-field').disabled && $('credit-cap-slider').disabled"), await run(shown('#credit-runs-row'))], [false, 'credit-back', true, true, true, false]);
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
  await eventually(`${text('#credit-waiting')} === '1 waits for review' && ${text('#credit-why')} === 'No task is ready now.'`, 'the result');
  assert.match(tools.asked().at(-1), /up to \$50 each month\?/);
  assert.deepEqual([tools.calls('claude').length, await run(text('#credit-spent')), await run(shown('#credit-stop-all'))], [1, '\u2068$0.03\u2069 of \u2068$50\u2069 spent', false]);
  for (const [width, height] of [[570, 600], [360, 500]]) { await size(width, height); assert.equal(await run(FITS), true, `${width}: the panel fits`); }
  await size(570, 900);
  await eventually("document.querySelector('#rem-list [data-item=\"TASK-7\"] .rem-2')?.textContent === 'A result on your credit waits for a review'", 'the result under what remains');
  await eventually("!document.querySelector('.sg-chip')", 'nothing is offered as ready');
  await run(click('#gear')); await run("openDrawer('TASK-7')");
  await eventually(`${text('#drawer-credit')}.includes('Finished on your credit. Files changed: 1')`, 'the result in the task');
  assert.match(await run(text('#drawer-credit')), /\$0\.03.*new file\.txt/s);
  const page = await run('document.documentElement.outerHTML');
  assert.equal(page.includes(KEY.slice(0, 24)), false, 'no part of the key on the page');
});

test('where a run could not be stopped the panel says why it is off, and offers nothing', { skip: SKIP, timeout: 120000 }, async (t) => {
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

test('where work goes: chosen after the key, with the real count; the plan first is not there, and with the limit used up the share says that it pauses', { skip: SKIP, timeout: 120000 }, async (t) => {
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
  await eventually(`${pressed} === 'share,3'`, 'the share');
  assert.equal(await run('document.activeElement.dataset.creditSource'), 'share', 'the focus stays');
  assert.equal(await run(`${text('#credit-source-sub')} === ${count({ plan: 3, credit: 0 })}`), true, 'the agents of the project, those of the archive too');
  await run(click('[data-credit-share="7"]'));
  await eventually(`${pressed} === 'share,7'`, 'seven');
  assert.deepEqual([await run("$('credit-sides').lastChild.style.width"), await run(`${text('#credit-side-credit')} === ${ar('credit.sideCredit', { n: '70%' })}`), tools.asked().length], ['70%', true, 0]);
  await run(click('#credit-switch'));
  await eventually(`${text('#credit-source-sub')} === ${count({ plan: 3, credit: 1 })}`, 'the real count');
  for (const [width, height] of [[570, 600], [360, 500]]) { await size(width, height); assert.equal(await run(FITS), true, `${width}: the panel fits`); assert.equal(await run("[...document.querySelectorAll('#credit-source-row button')].every((b) => b.scrollWidth <= b.clientWidth)"), true, `${width}: no label is cut`); }
  await run(CUT_OFF_CREDIT_READS);
  await run('credit = { ...credit, runs: [], results: 0, isReady: true, isPaused: false, stopped: "", claude: true, fitting: 1, isTurn: false }; renderCredit()');
  assert.equal(await run(`${text('#credit-why')} === ${JSON.stringify(i18n.translate('ar', 'credit.waits').share)} && ${shown('#credit-why')}`), true, 'the credit waits, and what to do');
  await run('credit = { ...credit, isTurn: true }; renderCredit()');
  assert.equal(await run(`${text('#credit-why')} === ${JSON.stringify(i18n.translate('ar', 'credit.waits').soon)}`), true, 'only while it is so');
  await run('credit = { ...credit, leftUsd: 0.69, reservedUsd: 0 }; renderCredit()');
  assert.equal(await run(`${text('#credit-source-sub')} === ${ar('credit.sharePaused')} && !$('credit-full').hidden`), true);
  const said = (change) => run(`credit = { ...credit, ${change} }; renderCredit(); ${text('#credit-source-sub')}`);
  assert.equal(await said("source: 'credit'"), JSON.parse(ar('credit.planGoesOn')), 'credit first starts nothing now either');
  assert.equal(await said("source: 'share', capUsd: 0, leftUsd: 0"), JSON.parse(ar('credit.sharePaused')));
  assert.equal(await said("capUsd: 10, leftUsd: 9, key: { ...credit.key, refused: true }"), JSON.parse(ar('credit.sharePaused')), 'the key was refused');
  await run('credit = { ...credit, leftUsd: 0.69, key: { ...credit.key, refused: false }, isReady: true, runs: [], results: 0 }; renderCredit()');
  assert.equal(await run(shown('#credit-runs-row')), false, 'the limit says it all');
  await run("credit = { ...credit, leftUsd: 9, sources: ['plan', 'share', 'credit'], lastStarts: { plan: 7, credit: 3 } }; renderCredit()");
  assert.equal(await run(`${text('#credit-source-sub')} === ${JSON.stringify(`${i18n.translate('ar', 'credit.lastTen', { plan: 7, credit: 3 })} ${i18n.translate('ar', 'credit.otherGoesOn')}`)} && ${shown('[data-credit-source="plan"]')}`), true, 'as it will be');
});

test('a run at work is marked on its row and said over the work; stop all ends it, says why nothing starts, and one click asks again', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, eventually, tools } = await openCredit(t, { language: 'ar', fakePlan: 'hang', tasks: [taskFile(7, 'اجعل <b>المجموع</b> صحيحا'), taskFile(8, 'وحد الرسائل'), taskFile(9, 'x'), taskFile(10, 'y')] });
  const ar = (name, vars) => JSON.stringify(i18n.translate('ar', name, vars));
  tools.plan({ typed: KEY, confirm: 'yes' });
  await run(click('#gear')); await run(click('#credit-open'));
  await run(click('#credit-add')); await eventually("!$('credit-switch').disabled", 'the key');
  await run(click('#credit-switch'));
  await eventually(`${shown('#creditbar')} && ${text('#creditbar-text')} === ${JSON.stringify(i18n.plural('ar', 'credit.barTasks', 3))}`, 'the line over the work');
  assert.deepEqual([await run("document.querySelectorAll('#credit-runs li').length"), await run("document.querySelectorAll('#credit-runs b').length"), await run(shown('#credit-stop-all'))], [3, 0, true], 'as many at once as parallel work says, at most 3');
  await eventually("document.querySelectorAll('.ox-ops .cr-mark').length === 3", 'the marks on their rows');
  assert.deepEqual(await run("(() => { const mark = document.querySelector('.ox-ops .cr-mark'), icon = mark.querySelector('svg').getBoundingClientRect(), box = mark.getBoundingClientRect(); return [mark.textContent, mark.title, mark.getAttribute('aria-label'), icon.left - box.left < box.right - icon.right]; })()"),
    ['API', ...Array(2).fill(i18n.translate('ar', 'credit.mark')), true], 'a key, then API, in Arabic too; the words are in the title and the name');
  assert.deepEqual(await run('Object.values({ ...REM_GROUP_ICON, ...SCHED_HOLD_ICON }).filter((name) => !ICON[name])'), [], 'every icon the lists name is there');
  assert.deepEqual(await run('[REM_GROUP_ICON.review, SCHED_HOLD_ICON.credit]'), ['key', 'key'], 'one sign for work on the credit');
  await run(click('#credit-stop-all'));
  const stoppedWords = `${i18n.translate('ar', 'credit.stoppedWhy', { why: i18n.translate('ar', 'credit.stops').owner })} ${i18n.translate('ar', 'credit.switchYes')}`;
  await eventually(`!${shown('#creditbar')} && ${text('#credit-switch-sub')} === ${JSON.stringify(stoppedWords)}`, 'the end, and why');
  assert.deepEqual([tools.calls('claude').length, await run("$('credit-switch').getAttribute('aria-checked') + $('credit-switch').disabled")], [3, 'falsefalse'], 'the switch does not look on');
  await run(click('#credit-switch'));
  await eventually(shown('#creditbar'), 'the next task after the new yes');
  assert.equal(tools.asked().length, 2);
  await run(click('#gear'));
  await run(click('#creditbar-stop'));
  await eventually(`!${shown('#creditbar')}`, 'the end of the last');
  await run(click('#gear')); await run(click('#credit-open')); await run(click('#credit-switch'));
  await eventually("credit.isReady && !$('credit-switch').disabled && $('credit-switch').getAttribute('aria-checked') === 'true'", 'on again'); await run(click('#credit-switch'));
  await eventually(`${text('#credit-switch-sub')} === ${ar('credit.switchOff')}`, 'off');
});

test('the limit: a slider and a number that are one value; it is saved by its button or Enter, a redraw keeps it, and 0 means no spending', { skip: SKIP, timeout: 120000 }, async (t) => {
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
  await run(type('٣٥')); assert.deepEqual((await now()).slice(0, 2), ['35', '35']);
  const wrong = JSON.parse(ar('credit.capWrong', { min: 5, max: 500 }));
  assert.equal(wrong, 'اكتب 0، أو رقما من 5 إلى 500');
  for (const text of ['3', '501', '7.5', '-5', '', 'x', '1e2']) {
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
  await eventually(`credit.capUsd === 0 && ${text('#credit-full')} === ${ar('credit.zero')} && ${shown('#credit-full')} && ${text('#credit-line')} === ${ar('credit.zero')}`, 'no spending');
  assert.equal(tools.asked().length, 3, 'lowering asks nothing');
  await run(click('#credit-switch')); await eventually('!credit.enabled && !isCreditAsking', 'off'); await run(click('#credit-switch'));
  await eventually(`${text('#credit-note')}.includes(${ar('credit.refusals')}['no-limit'])`, 'why it is not turned on');
  await run(CUT_OFF_CREDIT_READS);
  await run("credit = { ...credit, enabled: true, isReady: true, capUsd: 20, spentUsd: 1.5, leftUsd: 18.5, tasksLeft: 12 }; renderCredit()");
  assert.equal(await run(text('#credit-left')), i18n.plural('ar', 'credit.leftTasks', 12, { left: JSON.parse(ar('credit.left', { left: '\u2068$18.50\u2069' })) }));
  for (const [width, height] of [[570, 600], [360, 500]]) { await size(width, height); assert.equal(await run(FITS), true, `${width}: the panel fits`); }
  assert.equal(await run("getComputedStyle($('credit-cap-field')).direction"), 'ltr');
});

test('the last finished tasks: the last 3 and a line for more, what became of each in words, and a click opens the task', { skip: SKIP, timeout: 120000 }, async (t) => {
  for (const language of ['ar', 'en']) {
    const { run, eventually, size, key, tools } = await openCredit(t, { language, tasks: [taskFile(7, language === 'ar' ? 'صفحة <b>الطلبات</b>: تذكر آخر تصفية اختارها القارئ في كل مرة' : 'Orders page: <b>remember</b> the last filter the reader chose')] });
    const say = (name, vars) => i18n.translate(language, name, vars);
    await run(click('#gear')); await run(click('#credit-open'));
    assert.equal(await run(shown('#credit-last-row')), false, 'nothing before there is a key');
    tools.plan({ typed: KEY, confirm: 'yes' });
    // the row is there as soon as a read says that the key is saved, which can be before the answer to the click: until then the switch takes none
    await run(click('#credit-add')); await eventually(`!$('credit-switch').disabled && ${shown('#credit-last-row')} && ${text('#credit-last-none')} === ${JSON.stringify(say('credit.lastNone'))} && ${shown('#credit-last-none')}`, 'the words of an empty list');
    await run(click('#credit-switch'));
    await eventually(`${text('#credit-waiting')} === ${JSON.stringify(i18n.plural(language, 'credit.lastWaiting', 1))} && !${shown('#credit-last-none')}`, 'the real result');
    const signs = "[...document.querySelectorAll('#credit-last li')].map((li) => [...li.querySelectorAll('.cr-sign')].map((s) => s.textContent).join('|'))";
    assert.deepEqual(await run(signs), [say('credit.review').waits]);
    // every end, on top of the real one; no answer of the server replaces them
    await run(CUT_OFF_CREDIT_READS);
    await run(`var before = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
      var real = credit.runs[0]; var more = (id, change) => ({ ...real, id, at: before(10), endedAt: before(9.3), title: '', review: undefined, files: undefined, worktree: undefined, branch: undefined, ...change });
      credit = { ...credit, results: 2, source: 'share', ofTen: 3, runs: [real, more('b', { review: 'merged' }), more('c', { outcome: 'off-limits', review: 'waits' }), more('d', { review: 'unchanged' }), more('e', { review: 'removed' }), more('f', { review: 'reviewed' }),
        more('g', { outcome: 'owner' }), more('h', { endedAt: undefined }), more('i', { outcome: 'not-started', error: 'no-worktree', spentUsd: 0 })] }; renderCredit()`);
    assert.deepEqual([await run("document.querySelectorAll('#credit-last li').length"), await run(text('#credit-more')), await run("document.querySelectorAll('#credit-last b').length")], [3, i18n.plural(language, 'credit.more', 6), 0]);
    await run("$('credit-more').focus()"); await key('Enter', 13, { text: '\r' });
    const words = say('credit.review'); const why = say('credit.outcomes');
    assert.deepEqual(await run(signs), [words.waits, words.merged, `${say('credit.endFailed', { why: why['off-limits'] })}|${words.waits}`, words.unchanged, words.removed, words.reviewed, say('credit.endStopped', { why: why.owner }), words.ended, say('credit.endNotStarted', { why: say('credit.refusals')['no-worktree'] })]);
    const rows = "[...document.querySelectorAll('#credit-last .cr-end')].map((row) => row.textContent)";
    assert.ok((await run(rows))[1].includes(say('credit.took', { time: say('credit.sec', { n: 42 }) })));
    assert.equal((await run(rows))[7].includes(say('credit.took', { time: '' }).trim()), false, 'no duration that is not known');
    assert.equal(await run("[...document.querySelectorAll('#credit-last .cr-name')].every((name) => name.textContent.length > 10)"), true, 'a title that the record does not have comes from the task');
    assert.deepEqual([await run(text('#credit-more')), await run('document.activeElement.id')], [say('credit.less'), 'credit-more']);
    for (const isOpen of [true, false]) {
      await run(`isLastOpen = ${isOpen}; renderCredit()`);
      for (const [width, height] of [[570, 700], [360, 600]]) {
        await size(width, height);
        assert.equal(await run(FITS), true, `${language} ${width}: the panel fits`);
        assert.equal(await run("[...document.querySelectorAll('#credit-last-row .cr-end, #credit-last-row .cr-end > *, #credit-last-row .gm-h > *, #credit-last .cr-one > :not(.cr-name)')].every((e) => e.scrollWidth <= e.clientWidth + 1 || getComputedStyle(e).display === 'inline')"), true, `${language} ${width}: no words are cut`);
      }
    }
    await size(570, 900);
    await run("document.querySelector('#credit-last li:nth-child(2) button').focus(); credit = { ...credit, runs: credit.runs.map((one) => ({ ...one, spentUsd: 0.2 })) }; renderCredit()");
    assert.equal(await run("document.activeElement.closest('#credit-last') !== null"), true, 'a redraw keeps the focus in the list');
    await run("credit = { ...credit, problem: 'x', runs: [], results: 1 }; renderCredit()");
    assert.deepEqual([await run(shown('#credit-waiting')), await run(shown('#credit-last-none'))], [true, false], 'a record that cannot be read does not say that nothing ran');
    await run('credit = { ...credit, problem: undefined, runs: [real] }; renderCredit()');
    await run(click('#credit-last button'));
    await eventually(`drawerId === 'TASK-7' && !gearOpen && ${text('#drawer-credit')}.includes(${JSON.stringify(say('credit.runReview').slice(0, 20))})`, 'the details of the task');
    await run("credit = { ...credit, runs: [{ ...real, worktree: undefined, review: 'removed' }] }; renderDrawerCredit()");
    assert.equal(await run(`${text('#drawer-credit')}.includes(${JSON.stringify(say('credit.fates').removed)})`), true);
  }
});

test('the switch is on only while the yes holds: off and faded without a key, and another key leads to the question at once', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, eventually, tools } = await openCredit(t, { tasks: [] });
  const sub = text('#credit-switch-sub'); const look = "[$('credit-switch').getAttribute('aria-checked'), $('credit-switch').disabled].join()";
  tools.plan({ typed: KEY, confirm: 'yes' });
  await run(click('#gear')); await run(click('#credit-open')); await run(type('50'));
  await run(click('#credit-add')); await eventually("!$('credit-switch').disabled", 'the key');
  assert.deepEqual([await run('credit.enabled'), tools.asked().length], [false, 0], 'where the work was off, a new key asks nothing');
  await run(type('50')); await run(click('#credit-cap-save')); await eventually('credit.capUsd === 50 && !isCreditAsking', 'the limit');
  await run(click('#credit-switch')); await eventually(`credit.isReady && ${look} === 'true,false'`, 'on');
  await run(click('#credit-delete'));
  await eventually(`!credit.key.saved && ${look} === 'false,true' && ${sub} === 'All work is on the subscription. Add the key first.'`, 'off by itself, and why');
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
  assert.deepEqual([tools.asked().length, /up to \$50 each month/.test(tools.asked().at(-1))], [asked + 2, true]);
});

test('once the panel says why something was not done, the next click counts, however slow the server answers', { skip: SKIP, timeout: 120000 }, async (t) => {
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

test('where the yes is missing, one click keeps the work off without a window, and nothing asks for the yes any more', { skip: SKIP, timeout: 120000 }, async (t) => {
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

test('how many tasks at once on the credit: plus and minus, quick clicks count, no window, and the agents of the gear stay as they are', { skip: SKIP, timeout: 120000 }, async (t) => {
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

test('how to make the key: closed at first, three steps with fixed links, gone once a key is saved', { skip: SKIP, timeout: 120000 }, async (t) => {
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
      assert.ok(await run("(() => { const how = document.querySelector('#credit-steps li p'); return how.offsetHeight < 2.5 * parseFloat(getComputedStyle(how).lineHeight); })()"), `${language} ${width}: step 1 takes two lines at most`); }
    await run(click('#credit-back')); await run(click('#credit-open'));
    assert.equal(await run(help), 'false,false', 'closed again the next time');
    tools.plan({ typed: 'not-a-key' }); await run(click('#credit-add'));
    await eventually(`${text('#credit-note')}.includes(${JSON.stringify(i18n.translate(language, 'credit.refusals')['key-shape'])})`, 'what a key looks like');
    tools.plan({ typed: KEY, confirm: 'yes' }); await run(click('#credit-add')); await eventually('credit.key.saved', 'the key');
    assert.deepEqual([await run(shown('#credit-help')), await run(shown('#credit-only'))], [false, false]);
    await run(CUT_OFF_CREDIT_READS);
    await run("credit = { ...credit, key: { ...credit.key, refused: true, isOrgWide: true } }; renderCredit()");
    assert.deepEqual([await run(shown('#credit-help')), await run(text('#credit-key-sub'))], [true, say('credit.keyOrg')], 'another key is needed: the steps are there again');
  }
});

test('a saved limit stays: an answer from before the save, or a slow one after it, never shows the old limit or loses a click', { skip: SKIP, timeout: 120000 }, async (t) => {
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
