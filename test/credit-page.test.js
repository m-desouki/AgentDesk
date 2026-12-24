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
const { SKIP, openPage } = require('./support/browser-page');
const i18n = require('../plugin/monitor/i18n');

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const { creditLine, creditWait } = vm.runInNewContext(`${html.slice(html.indexOf('/* gear-logic:begin */'), html.indexOf('/* gear-logic:end */'))}; ({ creditLine, creditWait })`);
const KEY = `sk-ant-api03-${'Fake_Key-0123456789abcdef'.repeat(3)}`;
const state = (over = {}, key = {}) => ({ enabled: true, isReady: true, isPaused: false, stopped: '', waiting: null, results: 0, maxResults: 6, fitting: 0, unlabelled: 0, capUsd: 10, leftUsd: 5, reservedUsd: 0, minReserveUsd: 1.08, claude: true, runs: [], ...over, key: { saved: true, mode: 'keychain', refused: false, ...key } });
const AT_WORK = [{ phase: 'working' }];

test('the line in the gear: the most urgent thing first, and nothing before the server has answered', () => {
  const cases = [[null, ''], [state(), 'on'], [state({ enabled: false }), 'offKey'], [state({ enabled: false }, { saved: false }), 'off'], [state({ isReady: false }, { saved: false }), 'noKey'],
    [state({}, { saved: false, mode: 'typed' }), 'on'], [state({ isReady: false }, { refused: true }), 'refused'], [state({ isReady: false }), 'yes'], [state({ capUsd: 0, leftUsd: 0 }), 'zero'], [state({ capUsd: 0, leftUsd: 0, isReady: false }), 'zero'], [state({ claude: false }), 'noClaude'], [state({ claude: null }), 'on'], [state({ leftUsd: 0.5 }), 'cap'],
    [state({ leftUsd: 0.5, reservedUsd: 1 }), 'on'], [state({ enabled: false, problem: 'x' }), 'broken'], [state({ runs: AT_WORK }), 'running'], [state({ enabled: false, problem: 'x', isUnsupported: true }), 'unsupported']];
  for (const [credit, line] of cases) assert.equal(creditLine(credit), line, JSON.stringify(credit));
});

test('why nothing starts now: one reason, with its words in both languages', () => {
  const cases = [[state({ waiting: { command: 'x' }, isReady: false }), 'typed'], [state({ isReady: false }), 'yes'], [state({ isReady: false, stopped: 'owner' }), ''], [state({ capUsd: 0, leftUsd: 0, isPaused: true }), ''], [state({ isPaused: true }), 'paused'], [state({ results: 6 }), 'review'], [state({ results: 5, runs: AT_WORK }), 'review'],
    [state({ leftUsd: 0.5 }), ''], [state({ claude: false }), ''], [state({ fitting: null }), 'looking'], [state({ fitting: 1 }), 'soon'], [state({ unlabelled: 2 }), 'label'], [state(), 'none']];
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

test('from the key to the result: the workspace limit is advised first, one yes, and the task runs by itself', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, eventually, key, size, tools, env } = await openCredit(t);
  await run(click('#gear'));
  await eventually(`${shown('#credit-open')} && ${text('#credit-line')} === 'Off'`, 'the row in the gear');
  await run(click('#credit-open'));
  assert.deepEqual([await run(shown('#gear-main')), await run('document.activeElement.id'), await run(shown('#credit-advice')), await run("$('credit-switch').disabled"), await run("$('credit-cap-field').disabled && $('credit-cap-slider').disabled"), await run(shown('#credit-runs-row'))], [false, 'credit-back', true, true, true, false]);
  assert.match(await run(text('#credit-advice')), /workspace in Console for this project alone, set a spend limit/);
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
  await eventually(`${text('#credit-results')} === 'One result waits for review.' && ${text('#credit-why')} === 'No task is ready now.'`, 'the result');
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

test('a run at work is marked on its row and said over the work; stop all ends it, says why nothing starts, and one click asks again', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, eventually, tools } = await openCredit(t, { language: 'ar', fakePlan: 'hang', tasks: [taskFile(7, 'اجعل <b>المجموع</b> صحيحا'), taskFile(8, 'وحد الرسائل'), taskFile(9, 'x'), taskFile(10, 'y')] });
  const ar = (name, vars) => JSON.stringify(i18n.translate('ar', name, vars));
  tools.plan({ typed: KEY, confirm: 'yes' });
  await run(click('#gear')); await run(click('#set-parallel')); await eventually("!document.querySelector('[data-agents=\"3\"]').disabled", 'parallel work');
  await run(click('[data-agents="3"]')); await eventually("shownWork()?.agents === 3 && shownWork().parallel", 'three at once'); await run(click('#credit-open'));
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
  await eventually(`!${shown('#creditbar')} && ${text('#credit-why')} === ${ar('credit.stoppedWhy', { why: i18n.translate('ar', 'credit.stops').owner })}`, 'the end, and why');
  assert.deepEqual([tools.calls('claude').length, await run(shown('#credit-again'))], [3, true]);
  await run(click('#credit-again'));
  await eventually(shown('#creditbar'), 'the next task after the new yes');
  assert.equal(tools.asked().length, 2);
  await run(click('#gear'));
  await run(click('#creditbar-stop'));
  await eventually(`!${shown('#creditbar')}`, 'the end of the last');
  await run(click('#gear')); await run(click('#credit-open')); await run(click('#credit-switch'));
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
  await run("window.fetch = () => new Promise(() => {}); credit = { ...credit, enabled: true, isReady: true, capUsd: 20, spentUsd: 1.5, leftUsd: 18.5, tasksLeft: 12 }; renderCredit()");
  assert.equal(await run(text('#credit-left')), i18n.plural('ar', 'credit.leftTasks', 12, { left: JSON.parse(ar('credit.left', { left: '\u2068$18.50\u2069' })) }));
  for (const [width, height] of [[570, 600], [360, 500]]) { await size(width, height); assert.equal(await run(FITS), true, `${width}: the panel fits`); }
  assert.equal(await run("getComputedStyle($('credit-cap-field')).direction"), 'ltr');
});
