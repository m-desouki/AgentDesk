// Languages: one dictionary (plugin/monitor/i18n.js) holds every word the owner reads, in Arabic and in English.
// These checks keep it that way: the two languages stay in step, the Arabic stays plain (no diacritics, Western digits),
// the page and the scripts use only keys that exist, and no owner-facing text is written outside the dictionary.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { MONITOR_DIR, PLUGIN_DIR, makeProject, startScript, runScript, waitFor, freshPort } = require('./helpers');
const i18n = require('../plugin/monitor/i18n');

const { ar, en } = i18n.strings;
const ARABIC_LETTER = /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/;
const DIACRITIC = /[ً-ْٰـ]/; // fathatan … sukun, dagger alif, tatweel
const NON_WESTERN_DIGIT = /[٠-٩۰-۹]/;
const html = fs.readFileSync(path.join(MONITOR_DIR, 'index.html'), 'utf8');
const scriptStart = html.indexOf('<script>');
const script = html.slice(scriptStart + '<script>'.length, html.lastIndexOf('</script>'));
const leaves = (value) => (typeof value === 'string' ? [value] : Object.values(value));
const isPlural = (value) => !Array.isArray(value) && typeof value === 'object' && 'other' in value;

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));
const pluginFiles = walk(PLUGIN_DIR).filter((file) => /\.(js|html|md|json)$/.test(file));
// repeated until nothing changes: one removal can join the text around it into a new match
const removeAll = (text, pattern) => { const next = text.replace(pattern, ''); return next === text ? text : removeAll(next, pattern); };

test('every language has the same keys as the default one, and each value has the same shape', () => {
  assert.deepEqual(Object.keys(i18n.strings).sort(), [...i18n.languages].sort(), 'a dictionary for each language');
  const base = i18n.strings[i18n.DEFAULT_LANGUAGE];
  for (const language of i18n.languages) {
    const other = i18n.strings[language];
    assert.deepEqual(Object.keys(other).filter((key) => !(key in base)), [], `keys only in ${language}`);
    assert.deepEqual(Object.keys(base).filter((key) => !(key in other)), [], `keys missing in ${language}`);
    for (const key of Object.keys(other)) {
      const where = `${language} ${key}`;
      assert.equal(typeof other[key], typeof base[key], where);
      assert.equal(Array.isArray(other[key]), Array.isArray(base[key]), where);
      if (Array.isArray(other[key])) assert.equal(other[key].length, base[key].length, `${where}: same number of items`);
      else if (isPlural(other[key]) || isPlural(base[key])) assert.ok(isPlural(other[key]) && isPlural(base[key]), `${where}: a plural set in both`);
      else if (typeof other[key] === 'object') assert.deepEqual(Object.keys(other[key]).sort(), Object.keys(base[key]).sort(), `${where}: same entries`);
      // the same {slots} on both sides, so a caller's values land in every language
      const slots = (value) => [...new Set(leaves(value).flatMap((text) => text.match(/\{\w+\}/g) || []))].sort();
      if (!isPlural(other[key])) assert.deepEqual(slots(other[key]), slots(base[key]), `${where}: same slots`);
    }
  }
});

// The text goes into the page's markup and attributes. A key that needs one of these characters is listed here with the reason.
const NEEDS_MARKUP = {}; // 'key': 'reason'; no key needs one today
const allStrings = (value) => (typeof value === 'string' ? [value] : Object.values(value).flatMap(allStrings));

test('no value of the dictionary holds <, >, & or a double quote', () => {
  const found = new Set();
  for (const language of i18n.languages) {
    for (const [key, value] of Object.entries(i18n.strings[language])) {
      if (allStrings(value).some((text) => /[<>&"]/.test(text))) found.add(key);
    }
  }
  assert.deepEqual([...found].sort(), Object.keys(NEEDS_MARKUP).sort());
});

const CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other'];
// every plural set at any depth, as [name, set]
const pluralSets = (value, name) => {
  if (typeof value === 'string' || Array.isArray(value)) return [];
  const entries = Object.entries(value);
  if (entries.every(([category, text]) => CATEGORIES.includes(category) && typeof text === 'string')) return [[name, value]];
  return entries.flatMap(([entry, inner]) => pluralSets(inner, `${name}.${entry}`));
};
// Gaps known today: these sets have no `zero` form, so a count of 0 takes `other`. Take a key off when its text is written.
const NO_ZERO_YET = {
  ar: [
    'more', 'notify.waitingMany', 'gear.parallelSub', 'gear.limit', 'credit.leftTasks', 'credit.held', 'credit.tooDear',
    'credit.results', 'credit.barTasks', 'stale.sec', 'stale.min', 'stale.hour', 'ops.creditWorking',
    'ops.creditLimit', 'remaining.count', 'remaining.cards', 'remaining.decisions', 'remaining.questions',
    'remaining.actions', 'remaining.approvals', 'ago.min', 'ago.hour', 'ago.day', 'ago.c.day', 'steps.count', 'needs.newAnswers', 'strip.needsStop',
    'worker.changed', 'where.agents', 'net.minutes', 'net.hours', 'pipe.waitingIds', 'fails.count', 'usual.runs', 'usual.runsTip',
    'server.janitor.removed', 'sched.dependents', 'sched.ui.idleN', 'sched.ui.cores',
  ],
};

test('every plural set has each category its language uses', () => {
  for (const language of i18n.languages) {
    const categories = new Intl.PluralRules(language).resolvedOptions().pluralCategories;
    const sets = Object.entries(i18n.strings[language]).flatMap(([key, value]) => pluralSets(value, key));
    const missing = sets.flatMap(([name, set]) => categories.filter((category) => !(category in set)).map((category) => `${name}: ${category}`));
    const known = (NO_ZERO_YET[language] || []).map((name) => `${name}: zero`);
    assert.deepEqual(missing.sort(), known.sort(), language);
  }
});

test('Arabic text: Arabic letters, no diacritics, Western digits; English text has no Arabic', () => {
  // One tatweel is allowed: «الـ» / «لـ» before an English term (decision-368: «حارس الـ push», «مطابق لـ main»).
  // One word keeps its shadda: «نفّذتها», the step's button (decision-496), so that it is not read as an order.
  const allowed = (text) => String(text).replace(/لـ(?= [A-Za-z])/g, 'ل').replace(/(?<![؀-ۿ])نفّذتها(?![؀-ۿ])/g, 'نفذتها');
  assert.equal(DIACRITIC.test(allowed('اضغط «نفّذتها» في حارس الـ push')), false, 'the two exceptions');
  for (const other of ['حارسـ', 'نفّذها', 'نفّذ', 'نفَّذتها', 'نفّذتهاَ', 'ونفّذتها', 'سلّم', 'نفّذتها ثم سلّم']) assert.equal(DIACRITIC.test(allowed(other)), true, `a diacritic or tatweel elsewhere still fails: ${other}`);
  for (const [key, value] of Object.entries(ar)) {
    for (const text of leaves(value)) {
      assert.equal(DIACRITIC.test(allowed(text)), false, `${key}: no diacritics or tatweel in "${text}"`);
      assert.equal(NON_WESTERN_DIGIT.test(text), false, `${key}: Western digits only in "${text}"`);
      assert.equal(/"/.test(text), false, `${key}: no double quote (the text goes into attributes)`);
    }
  }
  for (const word of Object.values(i18n.testWords)) assert.equal(DIACRITIC.test(word) || NON_WESTERN_DIGIT.test(word), false, word);
  for (const [key, value] of Object.entries(en)) {
    for (const text of leaves(value)) {
      assert.equal(ARABIC_LETTER.test(text), false, `${key}: Arabic in the English text "${text}"`);
      assert.equal(/"/.test(text), false, `${key}: no double quote (the text goes into attributes)`);
    }
  }
  // sentences, not labels, must really be translated
  const sameInBoth = Object.keys(ar).filter((key) => typeof ar[key] === 'string' && ar[key] === en[key] && /[A-Za-z؀-ۿ]{4,}/.test(ar[key]));
  assert.deepEqual(sameInBoth, []);
});

test('translate and plural: slots, fallbacks, Arabic plural forms', () => {
  assert.equal(i18n.translate('en', 'needs.all', { n: 3 }), 'All (3)');
  assert.equal(i18n.translate('ar', 'needs.all', { n: 3 }), ar['needs.all'].replace('{n}', '3'));
  assert.equal(i18n.translate('fr', 'close'), en.close, 'an unknown language is the default language');
  assert.equal(i18n.translate('en-GB', 'close'), 'Close');
  assert.equal(i18n.translate('en', 'no.such.key'), 'no.such.key');
  assert.deepEqual(i18n.translate('en', 'gate.steps'), ['Start', 'Lint', 'Tests', 'Result']);
  assert.equal(i18n.plural('en', 'ago.min', 1), '1 minute ago');
  assert.equal(i18n.plural('en', 'ago.min', 5), '5 minutes ago');
  const forms = ar['ago.min'];
  assert.deepEqual([1, 2, 5, 11, 100].map((n) => i18n.plural('ar', 'ago.min', n)), [forms.one, forms.two, forms.few.replace('{n}', '5'), forms.many.replace('{n}', '11'), forms.other.replace('{n}', '100')]);
  assert.deepEqual([i18n.normalize('AR-eg'), i18n.normalize('en_US'), i18n.normalize(undefined), i18n.normalize('de')], ['ar', 'en', 'en', 'en']);
  assert.deepEqual(Object.keys(i18n.direction).sort(), [...i18n.languages].sort(), 'a direction for each language');
  for (const language of i18n.languages) assert.ok(['rtl', 'ltr'].includes(i18n.direction[language]), language);
  assert.deepEqual([i18n.direction.ar, i18n.direction.en], ['rtl', 'ltr']);
});

test('every key the page and the scripts use is in the dictionary, and every key in the dictionary is used', () => {
  const used = new Set();
  for (const match of html.matchAll(/\b(?:txn?|text)\('([^']+)'/g)) used.add(match[1]); // text(): the same lookup, handed to the parts a test runs
  for (const match of html.matchAll(/data-i18n(?:-title|-aria-label|-placeholder)?="([^"]+)"/g)) used.add(match[1]);
  const scripts = pluginFiles.filter((file) => file.endsWith('.js') && !file.endsWith('i18n.js')).map((file) => fs.readFileSync(file, 'utf8')).join('\n');
  for (const match of scripts.matchAll(/(?:translate|plural)\([^,]+, (?:'([\w.]+)'|`([\w.]+)\$\{)/g)) used.add(match[1] || match[2]);
  for (const match of scripts.matchAll(/\btext\('([\w.]+)'/g)) { used.add(`server.janitor.${match[1]}`); used.add(`testName.${match[1]}`); }
  if (/`server\.state\.\$\{outcome\}`/.test(scripts)) for (const outcome of ['restored', 'reset', 'broken']) used.add(`server.state.${outcome}`);
  const prefixes = [...used].filter((key) => key.endsWith('.'));
  const known = (key) => key in en || prefixes.includes(key) || key.startsWith('server.janitor.') || key.startsWith('testName.');
  assert.deepEqual([...used].filter((key) => !known(key)), [], 'used but not in the dictionary');
  assert.deepEqual(Object.keys(en).filter((key) => !used.has(key)), [], 'in the dictionary but never used');
});

test('no owner-facing text outside the dictionary: no Arabic anywhere else in the plugin', () => {
  const stray = [];
  for (const file of pluginFiles) {
    // owner-steps-data.js and state-claims-data.js hold words a check matches in the agent's text, push-words.js those the push guard
    // matches in the owner's; nothing in them is shown to the owner
    if ([path.join(MONITOR_DIR, 'i18n.js'), path.join(MONITOR_DIR, 'lib', 'owner-steps-data.js'), path.join(MONITOR_DIR, 'lib', 'push-words.js'), path.join(MONITOR_DIR, 'lib', 'state-claims-data.js')].includes(file)) continue;
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, index) => { if (ARABIC_LETTER.test(line)) stray.push(`${path.relative(PLUGIN_DIR, file)}:${index + 1}`); });
  }
  assert.deepEqual(stray, []);
});

test('no owner-facing text outside the dictionary: the page has keys, never words', () => {
  // static markup: no text between tags and no literal title / aria-label / placeholder / alt
  const markup = removeAll(html.slice(html.indexOf('<body>'), scriptStart), /<!--(?:[\s\S]*?-->)?|<svg[\s\S]*?<\/svg>/g); // an opener that is never closed goes alone, the text after it is still checked
  const textNodes = [...markup.matchAll(/>([^<]+)</g)].map((match) => match[1].trim()).filter((text) => /\p{L}/u.test(text));
  assert.deepEqual(textNodes, [], 'words in the markup');
  assert.deepEqual(markup.match(/\s(?:title|aria-label|placeholder|alt)="[^"]*"/g) || [], [], 'literal attribute text in the markup');
  // the script: text attributes and element text built in template strings come from tx(), not from a literal
  const code = script.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const TECHNICAL = /^commit \$\{/; // a git word shown as it is in both languages
  const literalAttributes = [...code.matchAll(/\b(?:title|aria-label|placeholder)="([^"$]+)/g)].map((match) => match[1]).filter((text) => /\p{L}/u.test(text) && !TECHNICAL.test(`${text}\${`));
  assert.deepEqual(literalAttributes, [], 'literal attribute text in the script');
  const literalText = [...code.matchAll(/>([^<>${}`'"]*\p{L}{2,}[^<>${}`'"]*)<\/(?:span|div|button|summary|small|h\d|b|th|td|p|li|label)>/gu)].map((match) => match[1].trim())
    .filter((text) => !/^[\w*-]+(?:[.\/][\w*-]+)+$/.test(text)); // a file name pattern, shown as code
  assert.deepEqual(literalText, [], 'literal element text in the script');
  const literalAssignments = [...code.matchAll(/\.(?:textContent|title|placeholder|innerText)\s*=\s*(['"`])(?!\1)([^'"`$]*\p{L}{2,}[^'"`$]*)\1/gu)].map((match) => match[2]);
  assert.deepEqual(literalAssignments, [], 'literal text assigned in the script');
  assert.equal(/setAttribute\('aria-label', '[^']/.test(code), false, 'a literal aria-label in the script');
});

test('the dictionary can sit inside the page script, and the page reads it', () => {
  const dictionary = fs.readFileSync(path.join(MONITOR_DIR, 'i18n.js'), 'utf8');
  assert.equal(/<\/script/i.test(dictionary), false, 'the dictionary must not close the script tag it is put in');
  assert.equal((html.match(/\/\*\{\{MONITOR_I18N\}\}\*\//g) || []).length, 1, 'one slot for the dictionary');
  assert.ok(html.indexOf('/*{{MONITOR_I18N}}*/') > scriptStart);
  assert.match(html, /<html lang="\{\{MONITOR_LANG\}\}" dir="\{\{MONITOR_DIR\}\}">/);
  // as a plain script (no module) it defines the global the page uses
  const sandbox = {};
  vm.runInNewContext(dictionary, sandbox);
  assert.equal(sandbox.AGENTDESK_I18N.translate('en', 'close'), 'Close');
  assert.doesNotThrow(() => new vm.Script(script.replace('/*{{MONITOR_I18N}}*/', dictionary), { filename: 'index.html' }));
  // the viewer's choice is read and saved inside try/catch (storage can be blocked)
  assert.match(script, /try \{ saved = localStorage\.getItem\(LANG_KEY\); \} catch \{\}/);
  assert.match(script, /try \{ localStorage\.setItem\(LANG_KEY, code\); \} catch \{\}/);
});

test('the server sends the page in the project language, with the dictionary inside; stored feed lines use that language too', async (t) => {
  for (const [language, dir] of [[undefined, 'ltr'], ['ar', 'rtl'], ['en', 'ltr']]) {
    const port = freshPort();
    const project = makeProject({ withGit: true, config: { port, language } });
    const server = startScript(project, 'server.js');
    t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
    const base = `http://127.0.0.1:${port}`;
    await waitFor(async () => { try { return (await fetch(`${base}/api/whoami`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
    const page = await (await fetch(base)).text();
    assert.match(page, new RegExp(`<html lang="${language || 'en'}" dir="${dir}">`));
    assert.equal(page.includes('{{MONITOR_'), false, 'every slot is filled');
    assert.ok(page.includes('root.AGENTDESK_I18N = api'));
    assert.match(page, /<title>AgentDesk - temp<\/title>/);
  }
  // a corrupt state file is reported in the feed in the project's language
  for (const language of ['ar', 'en']) {
    const project = makeProject({ config: { language } });
    fs.mkdirSync(project.stateDir, { recursive: true });
    fs.writeFileSync(path.join(project.stateDir, 'feed.jsonl'), '');
    fs.writeFileSync(path.join(project.stateDir, 'agents.json'), '{ broken');
    runScript(project, 'agent.js', ['a1', 'executor', 'working']);
    const lines = fs.readFileSync(path.join(project.stateDir, 'feed.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    assert.equal(lines.length, 1, `one warning (${language})`);
    assert.equal(ARABIC_LETTER.test(lines[0].text), language === 'ar', lines[0].text);
    assert.ok(lines[0].text.includes('agents.json'));
  }
});

test('Arabic plurals say the number once and agree with it', () => {
  const p = (key, n, vars) => i18n.plural('ar', key, n, vars);
  assert.equal(p('server.janitor.removed', 1, { list: 'x' }), '🧹 المنظف أزال worktree واحدا منتهيا (مدمجا ونظيفا، أو رابطه مكسور): x');
  assert.match(p('server.janitor.removed', 2, { list: 'x' }), /أزال اثنين من الـ worktrees، كلاهما منته \(مدمج ونظيف/);
  assert.match(p('server.janitor.removed', 3, { list: 'x' }), /أزال 3 worktrees منتهية \(مدمجة ونظيفة/);
  assert.match(p('server.janitor.removed', 11, { list: 'x' }), /أزال 11 worktree منتهيا \(مدمجا ونظيفا/);
  assert.match(p('server.janitor.removed', 100, { list: 'x' }), /أزال 100 worktree منته \(مدمج ونظيف/);
  assert.equal(p('more', 1), 'واختبار آخر');
  assert.equal(p('more', 4), 'و4 اختبارات أخرى');
  assert.equal(p('notify.waitingMany', 2, { title: 't' }), 'بطاقتان جديدتان، أولاهما: t');
  assert.equal(p('usual.runs', 20), '(آخر 20 فحصا)');
  assert.equal(p('usual.runs', 5), '(آخر 5 فحوص)');
  assert.equal(p('ops.agentsWorking', 2), 'مساعدان يعملان');
  assert.equal(p('stale.sec', 45), '45 ثانية');
});

test('one name for the box of what needs the owner, and no English words for the lanes, the gate or the main branch', () => {
  const ar = i18n.strings.ar;
  assert.equal(ar['needs.title'], 'يحتاجك');
  assert.deepEqual(ar['needs.groups'], { stop: 'العمل متوقف الآن', reply: 'ينتظر ردك', free: 'حين تفرغ' });
  assert.deepEqual(ar.lane, { fast: 'سريع', full: 'كامل' });
  assert.equal(ar['btn.delegate'], 'ينفذها المنسق');
  for (const [key, value] of Object.entries(ar)) {
    if (typeof value === 'string') assert.doesNotMatch(value, /مستنياك|\bMAIN\b|\bGate\b|\bDeploy\b|\bMerge\b/, key);
  }
});

test('the help window names every button of an idea card, in the words of the buttons', () => {
  for (const words of [ar, en]) {
    for (const key of ['btn.toDecisions', 'btn.later', 'btn.dismiss']) {
      assert.ok(words['help.r5.see'].includes(words[key]), `help.r5.see names ${key}`);
      assert.ok(words['help.r5.do'].includes(`«${words[key]}»`), `help.r5.do says what ${key} does`);
    }
    assert.ok(words['help.r5.do'].includes(`«${words['btn.backToSuggestions']}»`), 'and how a parked idea comes back');
  }
});

test('Arabic page text uses the terms of decision-368 (TASK-662)', () => {
  const values = [];
  const walk = (v) => { if (typeof v === 'string') values.push(v); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
  walk(ar);
  assert.ok(values.length > 500, 'the Arabic dictionary was read');
  const text = values.join('\n');
  for (const old of ['وكيل', 'الوكيل', 'وكلائ', 'السيرفر', 'المراقبة', 'الإيداع', 'إيداع', 'نسخة عمل', 'نسخ عمل', 'نسختي عمل', 'مجلدات العمل', 'نسخ المهام', 'الفرع الرئيسي', 'خطاف', 'الكاش', 'نتيجة محفوظة', 'توكن', 'حارس النشر', 'لا يفحص النشر']) {
    assert.ok(!text.includes(old), `no «${old}» left in the Arabic texts`);
  }
  const t = (key) => i18n.translate('ar', key, {});
  assert.equal(t('gear.pushGuard'), 'حارس الـ push');
  assert.equal(t('gear.pushGuardOff'), 'متوقف: لا يفحص الـ push.');
  assert.equal(t('sec.mergeDeploy'), 'الدمج (merge) والنشر');
  assert.equal(t('ops.deploys'), 'النشر (deploy)');
  assert.equal(t('gates.th')[3], 'commit');
  assert.equal(t('tlog.merge'), 'دمج في main');
  assert.match(t('server.janitor.ask'), /^🧹 المنظف \(janitor\): worktrees متوقفة/);
  assert.match(t('server.health.sandbox'), /لوحة المتابعة \(monitor\)/);
  assert.match(t('server.health.codeGone'), /ملفات الخادم حذفت/);
  assert.match(t('project.sharesTip'), /^الـ tokens لكل نموذج/);
  assert.equal(t('server.janitor.needsReview'), 'يحتاج إلى مراجعة');
  assert.equal(t('server.janitor.card.worktree.keep'), 'إبقاؤه');
  assert.equal(t('server.janitor.card.worktree.finish'), 'إنهاؤه أو إزالته');
  assert.equal(t('server.janitor.card.worktree.recommend'), 'إنهاؤه أو إزالته');
  assert.match(t('server.janitor.card.worktree.finishEffect'), /^يفحص المنسق ما فيه أولا/);
});

test('TASK-691: the janitor says why it asks about a service in Arabic too', () => {
  const reasons = require('../plugin/monitor/lib/janitor-reasons');
  const say = (language) => (key, vars) => i18n.translate(language, `server.janitor.${key}`, vars);
  const cases = [
    [{ kind: 'svcMainStarterGone' }, 'خادم تطوير في المجلد الرئيسي، واختفى من بدأه'],
    [{ kind: 'svcMainTerminal' }, 'next dev في المجلد الرئيسي، بدأ من طرفية'],
    [{ kind: 'svcSimMentioned' }, 'يعمل منذ أكثر من 30 دقيقة ومساعد يذكره'],
    [{ kind: 'svcAgentMentions', id: 'exec-1', status: 'stopped' }, 'المساعد exec-1 (stopped) يذكره'],
    [{ kind: 'agent', id: 'exec-1', status: 'failed' }, 'المساعد exec-1 حالته failed ولم ينته'],
    [{ kind: 'svcAgentsWorking', n: 2, ids: 'a, b' }, 'بلا رقم مهمة، ومساعدون يعملون الآن (2: a, b): قد يكون لهم'],
    [{ kind: 'svcTerminal', inner: { kind: 'svcMainNoGate' } }, 'بدأ من طرفية (next dev في المجلد الرئيسي ولا فحص يملكه)'],
    [{ kind: 'svcTerminal', inner: { kind: 'svcNoOwner' } }, 'بدأ من طرفية (بلا مهمة ولا فحص ولا مساعد يعمل، وعمره أكثر من 10 دقائق)'],
    [{ kind: 'svcTerminal', inner: null }, 'بدأ من طرفية (بلا مهمة ولا فحص ولا مساعد يعمل، وعمره أكثر من 10 دقائق)'],
  ];
  for (const [reason, ar] of cases) {
    assert.equal(reasons.serviceReason({ reason, why: 'english' }, say('ar')), ar);
    assert.doesNotMatch(reasons.serviceReason({ reason, why: 'english' }, say('en')), /[\u0600-\u06FF]|^english$/);
  }
  assert.equal(reasons.serviceReason({ reason: { kind: 'svcTerminal', inner: { kind: 'svcTaskNoAgent', task: 'TASK-5' } } }, say('en')), 'started from a terminal (TASK-5 has no active agent or gate)');
});
