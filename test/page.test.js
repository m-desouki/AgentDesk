// The page is one HTML file with an inline script (its CSP allows nothing else). Two checks that need no browser:
// the script parses, and the rule that decides what counts as "waiting on the owner" behaves as specified.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const i18n = require('../plugin/monitor/i18n');

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const scriptOf = (page) => page.slice(page.indexOf('<script>') + '<script>'.length, page.lastIndexOf('</script>'));
// the text of a piece of markup: repeated until nothing changes, and a "<" that is never closed goes too, so no tag opener is left
const stripTags = (markup) => { let text = markup; let before; do { before = text; text = text.replace(/<[^>]*>?/g, ''); } while (text !== before); return text; };

test('the page script parses', () => {
  assert.doesNotThrow(() => new vm.Script(scriptOf(html), { filename: 'index.html' }));
});

const between = (begin, end) => { const from = html.indexOf(begin); const to = html.indexOf(end, from); assert.ok(from > 0 && to > from, `${begin} … ${end} is in the page`); return html.slice(from + begin.length, to); };
const HOUR = 3600 * 1000;
const NOW = Date.parse('2026-11-19T12:00:00Z');
const splitWaiting = vm.runInNewContext(`${between('/* waiting-split:begin */', '/* waiting-split:end */')}; splitWaiting`);

test('the owner\'s click settles his part at once: pending, picked and (for answers) closed requests leave the waiting list; stale ones and unanswered cards stay', () => {
  const cards = [{ id: 'decision-1' }, { id: 'decision-2' }, { id: 'decision-3' }, { id: 'decision-4' }, { id: 'decision-5' }, { id: 'renew-cert' }, { id: 'TASK-9' }, { id: 'TASK-10' }, { id: 'decision-6' }];
  const hoursAgo = (h) => new Date(NOW - h * HOUR).toISOString();
  const requests = new Map([
    ['decision-1', { type: 'decide', status: 'picked', updatedAt: hoursAgo(5) }], // being worked on
    ['decision-2', { type: 'decide', status: 'pending', updatedAt: hoursAgo(0) }], // clicked, not picked up yet: settled from his side too
    ['decision-3', { type: 'decide', status: 'rejected', updatedAt: hoursAgo(1) }], // the coordinator closed it as refused: his click still stands
    ['decision-4', { type: 'decide', status: 'picked', updatedAt: hoursAgo(7) }], // picked past the stale age: forgotten, back to the owner
    ['decision-5', { type: 'decide', status: 'superseded' }],
    ['renew-cert', { type: 'user_done', status: 'done', updatedAt: hoursAgo(1) }], // closed by the coordinator after the fact: stays settled
    ['TASK-9', { type: 'start_task', status: 'pending', updatedAt: hoursAgo(0) }],
    ['TASK-10', { type: 'start_task', status: 'rejected', updatedAt: hoursAgo(1) }], // a refused start: the task is the owner's again
    ['decision-6', { type: 'to_decision', status: 'pending', updatedAt: hoursAgo(0) }], // only moves a card between lists
  ]);
  const { waiting, inProgress } = splitWaiting(cards, requests, { now: NOW, staleAfterMs: 6 * HOUR });
  const ids = (list) => Array.from(list, (card) => card.id); // the lists come from another realm (vm)
  assert.deepEqual(ids(inProgress), ['decision-1', 'decision-2', 'decision-3', 'renew-cert', 'TASK-9']);
  assert.deepEqual(ids(waiting), ['decision-4', 'decision-5', 'TASK-10', 'decision-6'], 'a stale open request is the owner\'s to look at again');
  assert.deepEqual(ids(splitWaiting(cards, requests, { now: NOW, staleAfterMs: 12 * HOUR }).inProgress), ['decision-1', 'decision-2', 'decision-3', 'decision-4', 'renew-cert', 'TASK-9']);
  const none = splitWaiting([], requests, { now: NOW, staleAfterMs: 6 * HOUR });
  assert.deepEqual([none.waiting.length, none.inProgress.length], [0, 0]);
});

test('the page wires the rule in: the box and the tab title count only the waiting part, and "waiting for the coordinator" is its own group built from the requests', () => {
  const script = scriptOf(html);
  // every list the badge is built from goes through splitWaiting
  for (const name of ['toTriage', 'openDecisions', 'userActions']) assert.match(script, new RegExp(`waiting: ${name}, inProgress: \\w+ \\} = splitWaiting\\([^\\n]*, requestsByTarget, freshness\\);`), name);
  assert.match(script, /const freshness = \{ now: Date\.now\(\), staleAfterMs: staleRequestHours \* 3600 \* 1000 \};/);
  assert.match(script, /renderLayout\(s, \{ decisions: toTriage\.length \+ askingDecisions\.length \+ questions\.length, steps: steps\.length \}\)/);
  // the box: the answered cards, the open decisions (one whose note the coordinator holds stays in its place, not counted: decision-494),
  // the tasks to sort, the questions, the steps and the test runs; the working fold holds only the owner's clicks
  assert.match(script, /needCards = \[\.\.\.s\.decisions\.filter\(isAnswered\)\.map\(decisionItem\), \.\.\.openDecisions\.filter\(\(d\) => !isAnswered\(d\)\)\.map\(decisionItem\), \.\.\.toTriage\.map\(triageItem\), \.\.\.questions\.map\(questionItem\), \.\.\.stepItems\(steps\), \.\.\.\(s\.orphanTests \|\| \[\]\)\.filter\(\(r\) => !stopAsked\(String\(r\.pid\)\)\)\.map\(orphanItem\)\];/);
  assert.match(script, /const workingRows = coordRequests\.filter\(\(r\) => !r\.writing\)\.map\(coordRow\);/);
  assert.match(script, /!settledNow\(t, requestsByTarget\.get\(t\.id\), todoFreshness\)/, 'a ready task he started or cancelled leaves the ready list');
  assert.match(html, /<div id="working"><\/div>/);
  assert.match(script, /setHtml\('working', workingRows\.length \? `<p class="ny-fold-hint">\$\{esc\(tx\('working\.hint'\)\)\}<\/p>\$\{workingRows\.join\(''\)\}` : ''\);/, 'the fold says what it holds, as visible text');
  assert.match(html, /<div class="ny-fold" id="ny-fold-working" hidden><div class="ny-gh"><span data-i18n="working\.title"><\/span>/, 'a fold of «Needs you», opened from its head toggle (TASK-714)');
  assert.match(script, /const coordRequests = \[\.\.\.requestsByTarget\.values\(\)\]\.filter\(\(r\) => coordKinds\[r\.type\] && openFreshRequest\(r, freshness\.now, freshness\.staleAfterMs\)\);/);
  // the request line of those rows carries the stale tag
  assert.match(script, /r\.status === 'picked' && Date\.now\(\) - Date\.parse\(r\.updatedAt \|\| r\.createdAt \|\| 0\) >= staleRequestHours \* 3600 \* 1000 \? ` <span class="req stale">\$\{tx\('req\.stale'\)\}<\/span>`/);
  // the box hides when nothing asks and no fold has rows
  assert.match(script, /box\.hidden = !items\.length && !needFolds;/);
});

// ---- The click shows at once: optimistic state, and a failed POST restores the card ----
const optimisticLogic = (() => {
  const code = `${between('/* waiting-split:begin */', '/* waiting-split:end */')}
    const optimistic = new Map(); const OPTIMISTIC_DEFER = { defer_decision: 'decisions', defer_user_action: 'userActions', defer_task: 'tasks' };
    ${html.slice(html.indexOf('const withOptimistic = (s) => {'), html.indexOf('const render = (raw) =>'))}
    ({ optimistic, withOptimistic, settledByOwner })`;
  return vm.runInNewContext(code);
})();

test('an optimistic click settles the card on the page before the server answers; taking it back restores the card', () => {
  const { optimistic, withOptimistic, settledByOwner } = optimisticLogic;
  const state = { requests: [], decisions: [{ id: 'decision-1' }], userActions: [{ id: 'cf-login' }], tasks: [{ id: 'TASK-1' }] };
  const freshness = { now: Date.now(), staleAfterMs: 6 * HOUR };
  const settled = (s, target) => settledByOwner(Array.from(s.requests).find((r) => r.target === target), freshness);
  for (const [type, target] of [['decide', 'decision-1'], ['user_done', 'cf-login'], ['start_task', 'TASK-1']]) {
    assert.equal(settled(withOptimistic(state), target), false, `${type}: nothing clicked yet`);
    optimistic.set(target, { type, choice: type === 'decide' ? 'rejected' : null, at: Date.now() });
    assert.equal(settled(withOptimistic(state), target), true, `${type}: settled at once`);
    optimistic.delete(target); // the POST failed
    assert.equal(settled(withOptimistic(state), target), false, `${type}: restored`);
  }
  optimistic.set('decision-1', { type: 'defer_decision', at: Date.now() });
  assert.equal(withOptimistic(state).decisions[0].deferred, true, 'defer drops the card at once');
  assert.equal(state.decisions[0].deferred, undefined, 'the server state itself is not touched');
  optimistic.delete('decision-1');
  // the real request replaces the stand-in
  optimistic.set('decision-1', { type: 'decide', choice: 'accepted', at: Date.now() });
  const real = { ...state, requests: [{ id: 'abc', type: 'decide', target: 'decision-1', status: 'pending', createdAt: new Date().toISOString() }] };
  assert.equal(Array.from(withOptimistic(real).requests).length, 1);
  assert.equal(optimistic.size, 0);
  // the failed POST path: taken back and told to the owner
  const script = scriptOf(html);
  assert.match(script, /const takeBack = \(message\) => \{ optimistic\.delete\(target\); setSendError\(target, message\); showToast\(message\); redrawAfterClick\(\); \};/);
  assert.match(script, /takeBack\(tx\('send\.fail', \{ error: errText\(body\.error, res\.status\) \}\)\)/);
  assert.match(script, /takeBack\(tx\('send\.fail', \{ error: tx\('send\.noServer'\) \}\)\)/);
});

// ---- A decision with several options: one button per option, in the "waiting on you" row and in the drawer ----
const buttonsOf = (markup) => [...markup.matchAll(/<button type="button" class="act ([^"]*)" data-type="(\w+)" data-target="([^"]*)"(?: data-choice="(\w+)")?(?: data-note="([^"]*)")?(?: data-tick-send)?( disabled)?>(?:<bdi dir="\w+">)?([^<]*)(?:<\/bdi>)?<\/button>/g)]
  .map(([, cls, type, target, choice, note, , label]) => ({ cls: cls.trim(), type, target, choice: choice || '', note: note || '', label }));
const escHtml = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const decisionButtons = vm.runInNewContext(`${between('/* line-dir:begin */', '/* line-dir:end */')}\n${between('/* decision-buttons:begin */', '/* decision-buttons:end */')}; decisionButtons`, { esc: escHtml, isBusy: () => false, I18N: i18n, tx: (key, vars) => i18n.translate('ar', key, vars) });
const { 'btn.approve': APPROVE, 'btn.reject': REJECT } = i18n.strings.ar;

test('a decision with 2+ options gets one button per option: accepted, with the option\'s label as the note; Reject stays', () => {
  const buttons = buttonsOf(decisionButtons('decision-12', ['الخيار الأول', 'الخيار الثاني', 'الخيار الثالث']));
  assert.deepEqual(buttons.map((b) => b.label), ['الخيار الأول', 'الخيار الثاني', 'الخيار الثالث', REJECT]);
  for (const b of buttons.slice(0, 3)) assert.deepEqual([b.type, b.target, b.choice, b.note, b.cls], ['decide', 'decision-12', 'accepted', b.label, 'pick'], b.label);
  assert.deepEqual([buttons[3].choice, buttons[3].note, buttons[3].cls], ['rejected', '', 'no']);
  assert.ok(!buttons.some((b) => b.label === APPROVE), 'no bare Approve on a which-one question');
});

test('decision buttons: no options or one option keeps Approve / Reject; an option that means no is the reject button; labels are escaped', () => {
  for (const options of [undefined, [], ['الوحيد'], ['', '  ']]) {
    assert.deepEqual(buttonsOf(decisionButtons('decision-1', options)).map((b) => `${b.label}:${b.choice}:${b.note}`), [`${APPROVE}:accepted:`, `${REJECT}:rejected:`], JSON.stringify(options));
  }
  const withNo = buttonsOf(decisionButtons('decision-2', ['نبدأ دلوقتي', 'أجّل لبعدين']));
  assert.deepEqual(withNo.map((b) => `${b.choice}:${b.cls}`), ['accepted:pick', 'rejected:no'], 'no second Reject when an option already says no');
  assert.equal(withNo[1].note, 'أجّل لبعدين', 'the owner\'s own wording still reaches the coordinator');
  const markup = decisionButtons('decision-3', ['<b>"x"</b> & y', 'تاني']);
  assert.ok(!markup.includes('<b>'), 'a label is text, never markup');
  assert.match(markup, /data-note="&lt;b&gt;&quot;x&quot;&lt;\/b&gt; &amp; y"/);
});

test('«لا» and «لأ» mean no when the word ends there, never as the first letters of another word', () => {
  const choices = (labels) => labels.map((label) => `${label}=${buttonsOf(decisionButtons('decision-6', [label, 'تاني']))[0].choice}`);
  const no = ['لا', 'لا، اتركه', 'لا.', 'لا اتركه', 'لا: نكمل', ' لا ', 'لا؟', 'لأ', 'لأ، بعدين', 'لاحقًا', 'لاحقا', 'no', 'No, keep it', 'not now',
    'لاَ', 'لَا', 'لـا', 'لأَ', 'لأً', 'لأـ', 'لَا، اتركه'];
  assert.deepEqual(choices(no), no.map((label) => `${label}=rejected`));
  const yes = ['لازم', 'لايق', 'لأن الوقت مناسب', 'لأول مرة', 'now', 'notify me', 'November',
    'لا مانع', 'لا بأس', 'لا باس، نفّذ', 'لا مشكلة', 'لَا مانع', 'لأَن الوقت مناسب', 'لَازم'];
  assert.deepEqual(choices(yes), yes.map((label) => `${label}=accepted`));
});

test('«لا» that starts a yes phrase stays a yes, whatever the tashkeel; it is a no when the label then ends in «لكن لا»', () => {
  const choices = (labels) => labels.map((label) => `${label}=${buttonsOf(decisionButtons('decision-6', [label, 'تاني']))[0].choice}`);
  const yes = ['لا مانِع', 'لا مانِعَ من الدمج', 'لا بَأس', 'لا بَأْسَ، نفّذ', 'لا مُشكِلة', 'لا مـانع', 'لا ضرر', 'لا ضَرَرَ من ذلك', 'لا مشاكل', 'لا مَشاكِل، ابدأ',
    // a condition or a doubt after the yes is not a no
    'لا مانع لكن لا تنشر', 'لا مانع، بس لا تدمج قبل المراجعة', 'لا مانع لكن لا الآن', 'لا مانع سواء نُشر أو لا', 'لا مانع لكن لا؟', 'لا مانع من «لكن لا» في النص'];
  assert.deepEqual(choices(yes), yes.map((label) => `${label}=accepted`));
  const no = ['لا مانع لدي لكن لا', 'لا مانع لدي، ولكن لا.', 'لا بأس بس لأ', 'لا مانِع لكنْ لَا', 'لا ضرر،لكن، لا!',
    // no yes phrase here: a different word that starts alike
    'لا ضرورة', 'لا ضرورة لذلك'];
  assert.deepEqual(choices(no), no.map((label) => `${label}=rejected`));
});

test('the kind the card gave an option wins over its words; an option without one is read from its label as before', () => {
  const choiceOf = (label, kinds) => buttonsOf(decisionButtons('decision-7', [label, 'تاني'], false, kinds))[0].choice;
  // the misreadings of TASK-487 and its review
  const misread = ['لا ضرر من التأجيل', 'لا ضرر، لا تنفذ', 'لا مشاكل لكن أجّل', 'لا مانع عندي من الرفض', 'لا بأس لكن لا تنفذ'];
  for (const label of misread) {
    assert.equal(choiceOf(label), 'accepted', `${label}: the text alone`);
    for (const kind of ['no', 'later']) assert.equal(choiceOf(label, { [label]: kind }), 'rejected', `${label}: ${kind}`);
  }
  const keep = 'لا مانع من حذف كلمة لكن لا';
  assert.equal(choiceOf(keep), 'rejected');
  assert.equal(choiceOf(keep, { [keep]: 'yes' }), 'accepted');
  // a kind of another label, and a label that is a property of every object, say nothing
  for (const label of ['لا', 'constructor', 'Keep']) assert.equal(choiceOf(label, { other: 'yes' }), choiceOf(label), label);
  // the kinds decide the classes, the second Reject and the tick boxes too
  const buttons = (kinds, combinable) => buttonsOf(decisionButtons('decision-8', ['Wait for it', 'Go', 'Go too'], combinable, kinds));
  assert.deepEqual(buttons({ 'Wait for it': 'later' }).map((b) => `${b.choice}:${b.cls}`), ['rejected:no', 'accepted:pick', 'accepted:pick'], 'no second Reject');
  assert.deepEqual(buttons({ 'Wait for it': 'later' }, true).map((b) => b.cls), ['ok', 'pick all', 'no']);
});

test('an older card\'s option to keep a thing as it is does not read as a refusal; a bare «اتركه» still does', () => {
  const choices = (labels) => labels.map((label) => `${label}=${buttonsOf(decisionButtons('decision-6', [label, 'تاني']))[0].choice}`);
  const yes = ['اتركها كما في التصميم', 'اتركه كما هو', 'اتركها كما هي', 'سيبه زي ما هو', 'سيبها كما هي', 'اتركها زى ما هى', 'سيبه زى ما هو', 'سيبه زي ماهو', 'Leave it as is', 'leave it as in the picture'];
  assert.deepEqual(choices(yes), yes.map((label) => `${label}=accepted`));
  const no = ['اتركه', 'اتركها', 'سيبه', 'اتركها كمان شوية', 'اتركه، كما قلت', 'لا، اتركه كما هو', 'leave it', 'Leave it for now', 'leave it aside'];
  assert.deepEqual(choices(no), no.map((label) => `${label}=rejected`));
});

test('an option is kept apart with the direction of its own words, on a button and nowhere in the click', () => {
  const markup = decisionButtons('decision-4', ['الإبقاء على «القديم»', 'Keep "old"', '1.4']);
  assert.match(markup, /<bdi dir="rtl">الإبقاء على «القديم»<\/bdi><\/button>/);
  assert.match(markup, /<bdi dir="ltr">Keep &quot;old&quot;<\/bdi><\/button>/);
  assert.match(markup, /<bdi dir="auto">1\.4<\/bdi><\/button>/);
  assert.match(markup, /data-note="الإبقاء على «القديم»"/);
  const script = scriptOf(html);
  assert.match(script, /<div class="opt"><b>\$\{ownText\(o\.label\)\}<\/b>/);
  assert.match(script, /tx\('decision\.picked', \{ choice: isolated\(choiceWords\(asked\.note\)\) \}\)/);
});

test('a title is printed apart with the direction of its own words, in both page directions', () => {
  for (const rtl of [false, true]) {
    const make = vm.runInNewContext(`${between('/* line-dir:begin */', '/* line-dir:end */')}; ({ ownText, bdiDir })`, { RTL: rtl, esc: escHtml });
    assert.equal(make.ownText('TASK-6 اسمه «القديم»'), '<bdi dir="rtl">TASK-6 اسمه «القديم»</bdi>');
    assert.equal(make.ownText('Keep "old"'), '<bdi dir="ltr">Keep &quot;old&quot;</bdi>');
    assert.match(make.bdiDir('TASK-6 عربي'), /dir="rtl"/);
    assert.match(make.bdiDir('Keep "old"'), /dir="ltr"/);
  }
  const script = scriptOf(html);
  assert.match(script, /\$\('drawer-title'\)\.innerHTML = ownText\(it\.title \|\| it\.id\);/);
  assert.doesNotMatch(script, /(?:\$\{|bdi\()esc\((?:t|d|u|sg|it|card)\??\.title[^)]*\)\)?\}<\/(?:div|span)>/, 'no title printed bare');
  assert.doesNotMatch(script, /<bdi(?: class="m")?\$\{lineDir\(/, 'a bdi never guesses from the first letter');
});

test('a card that asks for a typed answer is called a question: in the card list, set aside, in the drawer and in Remaining', () => {
  const script = scriptOf(html);
  // the line of the box says what the card is: a question (it asks for a typed answer), a step, a decision
  assert.match(script, /const questionItem = \(u\) => \(\{ key: `user:\$\{u\.id\}`, id: u\.id, group: 'stop', at: u\.createdAt \|\| '', tag: \[tx\('chip\.question'\), 't-step'\]/);
  assert.match(script, /const stepItem = \(u\) => \(\{ key: `user:\$\{u\.id\}`, id: u\.id, group: stepGroup\(u\), at: u\.createdAt \|\| '', tag: \[tx\('chip\.step'\), 't-step'\]/);
  assert.match(script, /tag: \[tx\('chip\.decision'\), 't-dec'\]/);
  for (const language of ['en', 'ar']) assert.equal(i18n.plural(language, 'remaining.questions', 1).includes(language === 'en' ? 'question' : 'سؤال'), true);
  assert.match(script, /const kindAr = it\.isQuestion \? tx\('chip\.question'\) : it\.kind === 'task' && hasBugLabel\(it\) \? tx\('bug\.word'\) : tx\('kind'\)\[it\.kind\] \|\| '';/);
  assert.match(script, /laterRow\(u, tx\(u\.isQuestion \? 'chip\.question' : 'chip\.step'\), 't-step', 'undefer_user_action'\)/);
});

test('the page wires the option buttons into the inbox row and the drawer, keeps Defer, and opens the details from the row', () => {
  const script = scriptOf(html);
  // the row: a wrapping group of option buttons under the title when there are 2+, the plain pair otherwise; Defer in both
  assert.match(script, /\(d\.options \|\| \[\]\)\.length >= 2 \? `<div class="opts" role="group" aria-label="\$\{tx\('decision\.optionsAria'\)\}">\$\{decisionButtons\(d\.id, d\.options, d\.combinable, d\.kinds\)\}\$\{actButton\(tx\('btn\.defer'\), 'defer_decision', d\.id\)\}<\/div>` : decisionButtons\(d\.id, d\.options, d\.combinable, d\.kinds\) \+ actButton\(tx\('btn\.defer'\), 'defer_decision', d\.id\)/);
  // the drawer draws the same buttons from the same state
  assert.match(script, /return decisionButtons\(id, d\.options, d\.combinable, d\.kinds\) \+ actButton\(tx\('btn\.defer'\), 'defer_decision', id\);/);
  // a visible way into the details, and the click on it reaches openItemRow although it is a button
  assert.match(script, /class="more-link" data-open-item>\$\{tx\('decision\.more'\)\}<\/button>/);
  assert.match(script, /const more = e\.target\.closest\('\[data-open-item\]'\)\?\.closest\('\.row\[data-item\]'\);\n  if \(more\) \{ openItemRow\(more\); return; \}/);
  // the option label travels as the note of the click, and the owner's typed note as its comment
  assert.match(script, /const payload = withFp\(\{ type, target, \.\.\.\(choice \? \{ choice \} : \{\}\), \.\.\.\(note \? \{ note \} : \{\}\), \.\.\.\(comment \? \{ comment \} : \{\}\) \}\);\n  try \{\n    const res = await postAction\(withClientId\(payload\)\);/);
  // the waiting rows are not replaced by an identical redraw (a press that spans a redraw is still a click on the row)
  for (const id of ['decisions', 'working', 'later']) assert.match(script, new RegExp(`setHtml\\('${id}', `), id);
  assert.match(script, /if \(drawnHtml\.get\(id\) === html && \$\(id\)\.firstChild\) return;/);
  assert.match(html, /\.opts \{ display: flex; flex-wrap: wrap;/);
});

test('the tab title carries the number of cards waiting on the owner, and nothing at 0', () => {
  const titleWithCount = vm.runInNewContext(`${between('/* title-count:begin */', '/* title-count:end */')}; titleWithCount`);
  assert.equal(titleWithCount('AgentDesk - my-app', 3), '(3) AgentDesk - my-app');
  assert.equal(titleWithCount('AgentDesk - my-app', 12), '(12) AgentDesk - my-app');
  assert.equal(titleWithCount('AgentDesk - my-app', 0), 'AgentDesk - my-app');
  const script = scriptOf(html);
  // the count is the hand badge's own (decisions, questions and steps that wait; deferred and picked-up cards are not in those lists)
  // the server's count (state.ownerWaiting) with this page's optimistic clicks on top, the page's own lists only without it
  assert.match(script, /const counts = ownerCounts\(rawState, s, \{ count: c\.decisions \+ c\.steps, ideas: ownIdeas \}\);/);
  assert.match(script, /document\.title = titleWithCount\(BASE_TITLE, counts\.count\);/);
  assert.match(script, /const BASE_TITLE = document\.title;/, 'the base title is the one the server wrote, read once');
});

// ---- themes: colours are tokens, and the light set keeps text readable ----
const cssOf = (page) => page.slice(page.indexOf('<style>'), page.indexOf('</style>'));
const tokensOf = (block) => Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const css = cssOf(html);
const darkTokens = tokensOf(css.slice(css.indexOf(':root {'), css.indexOf('@media (prefers-color-scheme: light)')));
const lightBlock = css.slice(css.indexOf('@media (prefers-color-scheme: light)'));
const lightTokens = tokensOf(lightBlock.slice(0, lightBlock.indexOf('\n  }\n') + 5));
const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

test('themes: the page follows prefers-color-scheme with no switch of its own, and every colour is a token', () => {
  assert.match(css, /@media \(prefers-color-scheme: light\) \{\n\s+:root \{\n\s+color-scheme: light;/);
  assert.match(css, /:root \{\n\s+color-scheme: dark;/);
  const script = scriptOf(html);
  assert.equal(/monitor-theme|data-theme|matchMedia\('\(prefers-color-scheme/.test(html), false, 'no theme switch and no stored choice: CSS follows the browser live');
  // the light set redefines every colour token of the dark set (sizes such as --gap and --r are shared)
  const colourTokens = Object.keys(darkTokens).filter((name) => !['--ring', '--gap', '--r'].includes(name));
  assert.deepEqual(colourTokens.filter((name) => !(name in lightTokens)), [], 'colour tokens missing from the light set');
  // outside the two token blocks the stylesheet and the script name no colour directly
  const rules = css.slice(css.indexOf('* { box-sizing: border-box; }'));
  assert.deepEqual(rules.match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g) || [], [], 'a hard-coded colour in the stylesheet');
  assert.deepEqual(script.replace(/&#\d+;/g, '').match(/#[0-9a-fA-F]{6}\b/g) || [], [], 'a hard-coded colour in the script');
});

test('themes: text colours keep WCAG AA contrast (4.5:1) on their surfaces, in light and in dark', () => {
  const pairs = [];
  for (const [name, tokens] of [['light', lightTokens], ['dark', darkTokens]]) {
    for (const surface of ['--bg', '--panel', '--raise']) {
      for (const colour of ['--text', '--muted', '--green', '--amber', '--blue', '--red', '--orange', '--teal', '--purple', '--cloud', '--m-fable', '--m-opus', '--m-sonnet', '--m-haiku']) pairs.push([name, colour, surface, tokens[colour], tokens[surface]]);
    }
    pairs.push([name, '--faint', '--panel', tokens['--faint'], tokens['--panel']]);
    for (const accent of ['amber', 'green', 'red', 'blue', 'teal', 'amber-soft']) pairs.push([name, `--on-${accent}`, `--${accent}`, tokens[`--on-${accent}`], tokens[`--${accent}`]]);
    pairs.push([name, '--tip-text', '--tip-bg', tokens['--tip-text'], tokens['--tip-bg']]);
  }
  // dark: the faint tertiary text and a few accents on the raised surface were below 4.5 before this change and are left as they were
  const knownDark = new Set(['--faint on --panel']);
  const low = pairs.map(([theme, colour, surface, a, b]) => ({ theme, pair: `${colour} on ${surface}`, ratio: Math.round(contrast(a, b) * 100) / 100 }))
    .filter((row) => row.ratio < 4.5 && !(row.theme === 'dark' && knownDark.has(row.pair)));
  assert.deepEqual(low, []);
});

test('decision buttons: no "All" unless the card says its options can be combined', () => {
  const labels = (html) => buttonsOf(html).map((b) => b.cls);
  assert.deepEqual(labels(decisionButtons('decision-5', ['Stripe', 'Adyen'])), ['pick', 'pick', 'no']);
  assert.deepEqual(labels(decisionButtons('decision-5', ['Stripe', 'Adyen'], undefined)), ['pick', 'pick', 'no']);
  assert.deepEqual(labels(decisionButtons('decision-5', ['Charts', 'Exports'], true)), ['ok', 'pick all', 'no'], 'the options are tick boxes, listed apart from the buttons that send');
  const script = scriptOf(html);
  // the row (with and without options) and the drawer all pass the card's own flag on
  assert.equal((script.match(/decisionButtons\((?:d\.id|id), d\.options, d\.combinable, d\.kinds\)/g) || []).length, 3);
});

test('decision buttons: "All" sends one accepted click whose note lists every option that is not a no', () => {
  const tx = (language) => (key, vars) => i18n.translate(language, key, vars);
  const inLanguage = (language) => vm.runInNewContext(`${between('/* line-dir:begin */', '/* line-dir:end */')}\n${between('/* decision-buttons:begin */', '/* decision-buttons:end */')}; decisionButtons`, { esc: escHtml, isBusy: () => false, I18N: i18n, tx: tx(language) });
  const english = buttonsOf(inLanguage('en')('decision-5', ['Charts', ' Exports ', 'Search'], true));
  assert.deepEqual(english.map((b) => b.label), ['Send selected (0)', 'All', 'Reject']);
  assert.deepEqual([english[1].type, english[1].target, english[1].choice, english[1].note, english[1].cls], ['decide', 'decision-5', 'accepted', 'All: Charts, Exports, Search', 'pick all']);
  const arabic = buttonsOf(decisionButtons('decision-5', ['الخيار الأول', 'الخيار الثاني'], true));
  assert.equal(arabic.find((b) => b.cls === 'pick all').note, `${i18n.strings.ar['decision.all']}: الخيار الأول${i18n.strings.ar['list.sep']}الخيار الثاني`);
  // an option that means "no" is not part of "All"; with one real option left there is nothing to combine
  const withNo = buttonsOf(inLanguage('en')('decision-6', ['Ship it', 'Ship half', 'Not now'], true));
  assert.equal(withNo.find((b) => b.cls === 'pick all').note, 'All: Ship it, Ship half');
  assert.equal(buttonsOf(inLanguage('en')('decision-7', ['Ship it', 'Later'], true)).some((b) => b.cls === 'pick all'), false);
  // no "All" on a plain yes/no card, nor when the list would not fit in a note
  assert.equal(buttonsOf(inLanguage('en')('decision-8', [], true)).some((b) => b.cls === 'pick all'), false);
  assert.equal(buttonsOf(inLanguage('en')('decision-9', ['a'.repeat(2100), 'b'.repeat(2100)], true)).some((b) => b.cls === 'pick all'), false);
});

test('desktop notifications: a new waiting card, a failed gate and a finished deploy; nothing on the first look or for old news', () => {
  const newNotifications = vm.runInNewContext(`${between('/* notify:begin */', '/* notify:end */')}; newNotifications`);
  const look = (waiting, failedGates = [], deployedAt = '', release = '') => ({ waiting: waiting.map((id) => ({ id, title: `title of ${id}` })), failedGates, deployedAt, release });
  const kinds = (list) => Array.from(list, (item) => `${item.kind}:${item.id}${item.count ? `:${item.count}` : ''}`);
  assert.deepEqual(kinds(newNotifications(null, look(['decision-1'], [{ id: 'MAIN', at: 't1' }], 'd1'))), [], 'the first look is the baseline');
  const before = look(['decision-1'], [{ id: 'MAIN', at: 't1' }], 'd1', 'r1');
  assert.deepEqual(kinds(newNotifications(before, before)), []);
  assert.deepEqual(kinds(newNotifications(before, look(['decision-1', 'renew-key', 'decision-2'], [{ id: 'MAIN', at: 't1' }], 'd1', 'r1'))), ['waiting:renew-key:2'], 'one notification for the new cards, naming the first');
  assert.deepEqual(kinds(newNotifications(before, look([], [{ id: 'MAIN', at: 't1' }], 'd1', 'r1'))), [], 'a card that left is no news');
  assert.deepEqual(kinds(newNotifications(before, look(['decision-1'], [{ id: 'MAIN', at: 't2' }, { id: 'TASK-4', at: 't3' }, { id: 'MAIN', at: 't1' }], 'd1', 'r1'))), ['gateFailed:MAIN', 'gateFailed:TASK-4'], 'a gate that failed again is news again');
  assert.deepEqual(kinds(newNotifications(before, look(['decision-1'], [{ id: 'MAIN', at: 't1' }], 'd2', 'r2'))), ['deployed:r2']);
  assert.deepEqual(kinds(newNotifications(look([]), look([], [], '', ''))), [], 'no deploy record is not a deploy');

  const script = scriptOf(html);
  // permission is asked only inside the switch's click handler, the choice is stored through the guarded store, and nothing is shown while the page is in front
  assert.equal((script.match(/Notification\.requestPermission\(/g) || []).length, 1);
  assert.match(script, /\$\('notify'\)\.onclick = async \(\) => \{[\s\S]{0,260}Notification\.requestPermission\(\)/);
  assert.match(script, /store\.set\(NOTIFY_KEY, notifyWish \? 'on' : 'off'\);/, 'what is kept is the wish');
  assert.match(script, /if \(!notifyOn\(\) \|\| !notifyAllowed \|\| pageInFront\(\) \|\| Notification\.permission !== 'granted'\) return;/);
  assert.match(script, /const pageInFront = \(\) => document\.visibilityState === 'visible' && document\.hasFocus\(\);/);
  assert.match(script, /notifyAllowed = s\.notifications !== false;/, 'the project config can remove the row');
});

test('search: by id or by words, every word must match, archived and closed items included, Arabic letter forms folded', () => {
  const searchItems = vm.runInNewContext(`${between('/* search:begin */', '/* search:end */')}; searchItems`);
  const fold = i18n.foldForSearch;
  const items = [
    { id: 'TASK-42', title: 'Settings page: dark mode switch', kind: 'task', date: '2026-11-19 10:00' },
    { id: 'TASK-142', title: 'Export orders as CSV', kind: 'archived', date: '2026-11-01 10:00' },
    { id: 'decision-7', title: 'Which chart library for the reports page?', kind: 'decision', date: '2026-11-18' },
    { id: 'TASK-9', title: '\u0635\u0641\u062D\u0629 \u0627\u0644\u0625\u0639\u062F\u0627\u062F\u0627\u062A: \u0645\u0641\u062A\u0627\u062D \u0627\u0644\u0648\u0636\u0639 \u0627\u0644\u062F\u0627\u0643\u0646', kind: 'task', date: '2026-11-17' },
    { id: 'DRAFT-3', title: '\u0642\u0627\u0626\u0645\u0629 \u0627\u0644\u0645\u0647\u0645\u0629 \u0627\u0644\u0623\u0648\u0644\u0649', kind: 'suggestion', date: '2026-11-16' },
  ];
  const ids = (query) => Array.from(searchItems(items, query, fold).results, (item) => item.id);
  assert.deepEqual(ids('42'), ['TASK-42', 'TASK-142'], 'a number finds the id that ends with it first, then ids that contain it');
  assert.deepEqual(ids('task-142'), ['TASK-142']);
  assert.deepEqual(ids('DECISION-7'), ['decision-7']);
  assert.deepEqual(ids('dark settings'), ['TASK-42'], 'every word, in any order');
  assert.deepEqual(ids('dark csv'), []);
  assert.deepEqual(ids('   '), []);
  assert.deepEqual(ids('csv'), ['TASK-142'], 'an archived task is found');
  // Arabic: hamza forms, taa marbuta / haa, alef maqsura / yaa and diacritics do not matter
  assert.deepEqual(ids('\u0627\u0639\u062F\u0627\u062F\u0627\u062A'), ['TASK-9'], 'alef without hamza finds the word written with it');
  assert.deepEqual(ids('\u0635\u0641\u062D\u0647'), ['TASK-9'], 'haa finds taa marbuta');
  assert.deepEqual(ids('\u0627\u0644\u0627\u0648\u0644\u064A \u0642\u0627\u064A\u0645\u0647'), ['DRAFT-3'], 'yaa for alef maqsura, and a hamza seat');
  assert.deepEqual(ids('\u0645\u064F\u0641\u0652\u062A\u064E\u0627\u062D'), ['TASK-9'], 'diacritics in the query are ignored');
  assert.equal(fold('  \u0625\u0650\u0639\u0652\u062F\u064E\u0627\u062F  DARK '), fold('\u0627\u0639\u062F\u0627\u062F dark'));
  // more matches than the list shows: the total says so
  const many = Array.from({ length: 45 }, (_v, n) => ({ id: `TASK-${n + 200}`, title: 'same words', kind: 'task', date: `2026-11-${String(n % 28 + 1).padStart(2, '0')}` }));
  const found = searchItems(many, 'same', fold);
  assert.deepEqual([found.results.length, found.total], [30, 45]);

  const script = scriptOf(html);
  assert.match(script, /\.\.\.\(s\.archivedTasks \|\| \[\]\)\.map/, 'archived tasks are in the pool');
  assert.match(script, /<div class="row" data-item="\$\{esc\(item\.id\)\}" tabindex="0" role="button">/, 'a result is a row that opens the drawer like any other');
});

// ---- The recommended option: only what the card's own details name ----
test('the filled button is the one option the recommendation names; none or several named leaves every button plain', () => {
  const recommendedOption = vm.runInNewContext(`${between('/* recommend:begin */', '/* recommend:end */')}; recommendedOption`);
  assert.equal(recommendedOption(['Push now', 'Wait until tomorrow'], 'Push now: all three are deployed and checked.'), 'Push now');
  assert.equal(recommendedOption(['A: start now', 'B: put it off', 'C: cancel it'], 'We suggest to put it off for a month.'), 'B: put it off', 'the label without its letter also names it');
  assert.equal(recommendedOption(['Push now', 'Wait'], 'Either Push now or Wait is fine.'), '', 'two options named: no pick');
  assert.equal(recommendedOption(['Push now', 'Wait'], 'Ask again next week.'), '');
  assert.equal(recommendedOption(['Push now', 'Wait'], ''), '');
  assert.equal(recommendedOption(undefined, 'Push now'), '');
  const script = scriptOf(html);
  // the page asks the details once per open decision and never invents a pick: the mark is set only from recommendedOption
  assert.match(script, /b\.classList\.toggle\('recd', !!label && b\.dataset\.note === label\)/);
  assert.match(script, /if \(\(recommendations\.has\(d\.id\) && recommendFps\.get\(d\.id\) === fp\) \|\| \(d\.options \|\| \[\]\)\.length < 2\) continue;/);
});

// ---- The operations console: the stage bar, usual times and the alerts are plain rules, run here without a browser ----
const opsLogic = vm.runInNewContext(`${between('/* ops-logic:begin */', '/* ops-logic:end */')}; ({ stageStates, usualMsOf, agentUsualMs, agentUsual, rowUsual, usualTip, paceOf, computeAlerts, verdictOf })`);
const plain = (value) => JSON.parse(JSON.stringify(value)); // the results come from another realm (vm)
const MIN = 60 * 1000;
// stage: the role|model medians (stage weights, ETA); byKind: the same split into task and side work (the usual time of a run, issue #2)
const timing = {
  stage: { 'executor|fable': { n: 9, ms: 5 * MIN }, 'reviewer|sonnet': { n: 4, ms: 3 * MIN } },
  byKind: { 'executor|fable|task': { n: 6, ms: 5 * MIN }, 'executor|fable|side': { n: 3, ms: 5 * MIN }, 'reviewer|sonnet|task': { n: 4, ms: 3 * MIN } },
};
const lanes = { fast: { usualMs: 52000 }, full: { usualMs: 468000 } };

test('stage bar: steps before the current one are done, the current one carries the row\'s state, a finished task is all done', () => {
  const { stageStates } = opsLogic;
  assert.deepEqual(plain(stageStates({ step: 2, state: 'run' }, 7)), ['done', 'done', 'run', 'todo', 'todo', 'todo', 'todo']);
  assert.deepEqual(plain(stageStates({ step: 3, state: 'wait' }, 7)), ['done', 'done', 'done', 'wait', 'todo', 'todo', 'todo']);
  assert.deepEqual(plain(stageStates({ step: 4, state: 'fail' }, 7)), ['done', 'done', 'done', 'done', 'fail', 'todo', 'todo']);
  assert.deepEqual(plain(stageStates({ step: 0, state: 'run' }, 3)), ['run', 'todo', 'todo']);
  assert.deepEqual(plain(stageStates({ step: 6, state: 'done' }, 7)), Array(7).fill('done'));
});

// Issue #3: a task whose own work is done and that waits on another task shows an hourglass that names that task, never the pause icon.
const pageLine = (name) => { const script = scriptOf(html); const at = script.indexOf(`\nconst ${name} = `); assert.ok(at > 0, `${name} is in the page`); return script.slice(at + 1, script.indexOf('\n', at + 1)); };
const rowLook = (language = 'ar') => vm.runInNewContext(`${between('/* ops-logic:begin */', '/* ops-logic:end */')}
${['ST_ICON', 'stIcon', 'waitingIds', 'saysRecord', 'clockOf', 'untilWords', 'recordedWords', 'reviewStepWords', 'pipeWhat', 'waitChipWords', 'waitingOnChip'].map(pageLine).join('\n')}
; ({ rowStatusKind, stIcon, pipeWhat, waitingOnChip })`, {
  esc: escHtml, ico: (name) => `<svg data-icon="${name}"></svg>`, tx: (key, vars) => i18n.translate(language, key, vars),
  txn: (key, n, vars) => i18n.plural(language, key, n, vars), plainText: (text) => text, sinceC: () => i18n.translate(language, 'ago.s.min', { n: 4 }), RUN_TEXT: i18n.translate(language, 'pipe.run'), FAIL_TEXT: i18n.translate(language, 'pipe.fail'), WAIT_TEXT: i18n.translate(language, 'pipe.wait'),
});

test('issue #3: a finished task waiting on another one shows an hourglass naming it; only a really paused or stopped one keeps the pause icon', () => {
  const { rowStatusKind, stIcon, pipeWhat, waitingOnChip } = rowLook('ar');
  const waiting = { id: 'TASK-12', step: 1, state: 'wait', waitingOn: 'TASK-9' };
  assert.equal(rowStatusKind(waiting), 'dep');
  const icon = stIcon(rowStatusKind(waiting), pipeWhat(waiting));
  assert.match(icon, /data-icon="hourglass"/);
  assert.doesNotMatch(icon, /data-icon="pause"/, 'a finished-but-waiting task never shows the pause icon');
  assert.match(icon, /aria-label="[^"]*TASK-9"/, 'the icon\'s accessible name says which task it waits on');
  assert.equal(pipeWhat(waiting), i18n.translate('ar', 'pipe.waitingOn', { id: 'TASK-9' }));
  assert.match(waitingOnChip(waiting), /TASK-9/, 'the row names the awaited task beside its title');
  assert.match(waitingOnChip(waiting), /data-icon="hourglass"/);
  assert.equal(rowLook('en').pipeWhat(waiting), 'Waiting on TASK-9');
  assert.equal(rowLook('en').pipeWhat({ ...waiting, waitingMore: 3 }), 'Waiting on TASK-9 and 3 more');
  // the words stand apart from the id, so a narrow table can show only «⌛ TASK-9» (decision-501)
  assert.match(rowLook('en').waitingOnChip({ ...waiting, waitingMore: 1 }), /><span class="wo-l">Waiting on <\/span><span class="en">TASK-9 and 1 more<\/span><\/span>$/);
  assert.match(waitingOnChip(waiting), /><span class="wo-l">تنتظر <\/span><span class="en">TASK-9<\/span><\/span>$/);
  // the awaited task is done: the server drops waitingOn and the row is back to its own step (here: a recorded wait for a review)
  const released = { id: 'TASK-12', step: 1, state: 'wait', recordedWait: { on: 'review' } };
  assert.equal(rowStatusKind(released), 'review', 'back to its own step: waiting for its review (0.2.41), not paused');
  assert.equal(waitingOnChip(released), '');
  assert.equal(pipeWhat(released), i18n.translate('ar', 'pipe.wait')[1]);
  assert.equal(rowStatusKind({ ...waiting, state: 'run' }), 'run', 'an agent on it again: running, whatever waitingOn said');
  assert.equal(rowStatusKind({ ...waiting, state: 'done' }), 'ok');
  assert.equal(rowStatusKind({ ...waiting, state: 'fail' }), 'fail');
  // a stale gate wins outright: its text, no hourglass, no chip
  const stale = { ...waiting, step: 4, staleGate: { commit: 'abc12345', head: 'def67890', at: '' } };
  assert.equal(rowStatusKind(stale), 'wait');
  assert.equal(waitingOnChip(stale), '');
  assert.equal(pipeWhat(stale), i18n.translate('ar', 'pipe.staleGate'));
  // a stopped task (the server gives it no waitingOn) keeps the pause icon
  const stopped = { id: 'TASK-13', step: 0, state: 'wait', stopped: true };
  assert.equal(rowStatusKind(stopped), 'wait');
  assert.match(stIcon(rowStatusKind(stopped), pipeWhat(stopped)), /data-icon="pause"/);
  assert.equal(rowStatusKind({ ...released, waitingOn: 'nonsense' }), 'review', 'only a TASK-n counts');
  const script = scriptOf(html);
  assert.match(script, /const st = rowStatusKind\(r\);/, 'the task row takes its icon from the one rule');
  assert.match(script, /\$\{waitingOnChip\(r\)\}\$\{resultTagOf\(r\.id\)\}<bdi\$\{bdiDir\(r\.title\)\}>\$\{cutLine\(esc\(r\.title\)\)\}<\/bdi>/);
  assert.match(script, /:\$\{r\.waitingOn \|\| ''\}`\)\}"/, 'the row is redrawn when what it waits on changes');
  assert.match(script, /const waiting = open\.filter\(\(r\) => rowStatusKind\(r\) === 'wait'\)\.length;/, 'the header\'s pause count leaves out the rows that wait on a task');
});

test('a task with no branch whose review passed says it waits to be closed, not that it is done', () => {
  const script = scriptOf(html);
  const labels = script.match(/const opsRow = \(r\) => \{\n(?:  \/\/[^\n]*\n)*  const labels = ([^\n]+);\n/)[1];
  const nameOf = (language, row) => vm.runInNewContext(`(${labels})[2]`, { r: row, STEPS: i18n.translate(language, 'pipe.steps'), STEPS_LOCAL: i18n.translate(language, 'pipe.stepsLocal'), tx: (key) => i18n.translate(language, key) });
  assert.deepEqual(['en', 'ar'].map((language) => nameOf(language, { local: true, step: 2, state: 'wait' })), ['To be closed', 'بانتظار الإغلاق']);
  assert.deepEqual([nameOf('en', { local: true, step: 2, state: 'done' }), nameOf('en', { step: 2, state: 'wait' })], ['Done', 'Task gate']);
  const lastOf = (row) => vm.runInNewContext(`(${labels})[6]`, { r: row, STEPS: i18n.translate('en', 'pipe.steps'), STEPS_LOCAL: [], tx: (key) => i18n.translate('en', key) });
  assert.deepEqual([lastOf({ step: 6, state: 'done' }), lastOf({ step: 6, state: 'done', live: true })], ['Done', 'Live check']);
});

test('owner or agent text and page text on one line: each keeps its own direction', () => {
  const script = scriptOf(html);
  const line = script.split('\n').filter((text) => /u\.detail \? `/.test(text) && /class="sub"/.test(text));
  assert.equal(line.length, 2, 'the question and the step');
  for (const text of line) assert.ok(text.includes("${u.detail ? `${bdi(esc(u.detail))} · ` : ''}${agoI(u.createdAt)}"), text);
  // no owner text beside a bare age, a separator or page words
  assert.doesNotMatch(script, /esc\((?:u\.detail|sg\.summary|w\.note|r\.message)\)\} ·|· \$\{esc\((?:w\.note|p\.step)/);
  const look = vm.runInNewContext(`${['bdi', 'isolated'].map(pageLine).join('\n')}\n; ({ bdi, isolated })`);
  assert.deepEqual([look.bdi('x'), look.isolated('x')], ['<bdi>x</bdi>', '\u2068x\u2069']);
});

test('the short message after an action has a solid background, and sits over a drawer\'s title, not its buttons', () => {
  assert.match(html, /#toast \{[^}]*background: linear-gradient\(var\(--red-bg\), var\(--red-bg\)\), var\(--panel\);/);
  assert.match(html, /body:has\(\.drawer\.open\) #toast \{ top: 8px; bottom: auto;/);
});

test('0.2.41: a row done with its step says what it waits for; the pause icon is only for a row nobody works on', () => {
  const { rowStatusKind, stIcon, pipeWhat } = rowLook('ar');
  const icon = (row) => (stIcon(rowStatusKind(row), pipeWhat(row)).match(/data-icon="(\w+)"/) || [])[1];
  assert.equal(icon({ id: 'TASK-1', step: 1, state: 'wait', recordedWait: { on: 'review' } }), 'eye', 'a wait for a review is recorded');
  assert.equal(icon({ id: 'TASK-1', step: 1, state: 'wait', handedAt: 'x' }), 'send', 'handed back');
  assert.equal(icon({ id: 'TASK-1', step: 1, state: 'wait' }), 'pause', 'neither on record: nobody is on it');
  assert.equal(icon({ id: 'TASK-1', step: 2, state: 'wait' }), 'clock', 'review done, waiting for the gate');
  assert.equal(icon({ id: 'TASK-1', step: 5, state: 'wait' }), 'clock');
  assert.equal(icon({ id: 'TASK-1', step: 2, state: 'wait', local: true }), 'checkCheck', 'a local task waiting only to be closed');
  assert.equal(pipeWhat({ id: 'TASK-1', step: 2, state: 'wait', local: true }), i18n.translate('ar', 'pipe.localWait'));
  assert.equal(icon({ id: 'TASK-1', step: 0, state: 'wait' }), 'pause', 'not started: nobody on it');
  assert.equal(icon({ id: 'TASK-1', step: 1, state: 'wait', stopped: true }), 'pause', 'stopped');
  assert.equal(icon({ id: 'TASK-1', step: 3, state: 'wait', staleGate: { commit: 'a', head: 'b' } }), 'pause', 'stale gate');
  const script = scriptOf(html);
  assert.match(script, /const ahead = open\.filter\(\(r\) => \['review', 'send', 'next', 'closing'\]\.includes\(rowStatusKind\(r\)\)\)\.length;/, 'the header counts them apart from the paused rows');
});

test('a waiting row writes what happened: handed back, a recorded wait for a review, stopped or nobody, never a review nobody recorded', () => {
  const cases = [
    [{ step: 1, handedAt: 'x' }, 'send', 'Handed back 4m ago', 'سلم نتيجته منذ 4 د'],
    [{ step: 2, handedAt: 'x' }, 'send', 'Handed back 4m ago', 'سلم نتيجته منذ 4 د'],
    [{ step: 2, handedAt: 'x', local: true }, 'send', 'Handed back 4m ago', 'سلم نتيجته منذ 4 د'],
    [{ step: 1, recordedWait: { on: 'review' } }, 'review', 'Waits for the review', 'تنتظر المراجعة'],
    [{ step: 2, recordedWait: { on: 'review' }, local: true }, 'review', 'Waits for the review', 'تنتظر المراجعة'],
    [{ step: 1, stopped: true }, 'wait', 'Stopped', 'أوقفت'],
    [{ step: 1 }, 'wait', 'No agent on it right now', 'لا يعمل عليها مساعد الآن'],
  ];
  for (const [fields, kind, ...words] of cases) {
    const row = { id: 'TASK-1', state: 'wait', ...fields };
    for (const [at, language] of ['en', 'ar'].entries()) {
      const { rowStatusKind, pipeWhat } = rowLook(language);
      assert.deepEqual([rowStatusKind(row), pipeWhat(row)], [kind, words[at]], JSON.stringify(fields));
    }
  }
  // every recorded kind replaces the next step's name, at any step and also on a stopped row
  const later = new Date(Date.now() + 40 * 24 * 3600 * 1000);
  later.setHours(9, 5, 0, 0);
  const soon = new Date();
  soon.setHours(23, 59, 0, 0);
  const day = `${later.getDate()}/${later.getMonth() + 1} 09:05`;
  const kinds = [
    [{ step: 4 }, { on: 'checks' }, 'next', 'Waits for the checks', 'تنتظر نتيجة الاختبارات'],
    [{ step: 1, handedAt: '' }, { on: 'release' }, 'next', 'Waits for the release', 'تنتظر الإصدار'],
    [{ step: 0, stopped: true }, { on: 'time', until: soon.toISOString() }, 'next', 'Waits until 23:59', 'تنتظر حتى 23:59'],
    [{ step: 0 }, { on: 'time', until: later.toISOString() }, 'next', `Waits until ${day}`, `تنتظر حتى ${day}`],
    [{ step: 2, local: true }, { on: 'other', why: 'the owner is away' }, 'next', 'the owner is away', 'the owner is away'],
    [{ step: 0, waitingOn: 'TASK-3', waitingMore: 2 }, { on: 'task', target: 'TASK-9' }, 'dep', 'Waiting on TASK-9', 'تنتظر TASK-9'],
  ];
  for (const [fields, recordedWait, kind, ...words] of kinds) {
    const row = { id: 'TASK-1', state: 'wait', ...fields, recordedWait };
    for (const [at, language] of ['en', 'ar'].entries()) {
      const { rowStatusKind, pipeWhat } = rowLook(language);
      assert.deepEqual([rowStatusKind(row), pipeWhat(row)], [kind, words[at]], JSON.stringify(recordedWait));
    }
  }
  for (const [at, language] of ['en', 'ar'].entries()) {
    const { pipeWhat } = rowLook(language);
    assert.equal(pipeWhat({ id: 'TASK-1', step: 6, state: 'done' }), ['Done', 'اكتملت'][at], 'no deploy on record: not said to be deployed');
    assert.equal(pipeWhat({ id: 'TASK-1', step: 6, state: 'done', live: true }), ['Deployed and verified', 'منشورة وتم التحقق'][at]);
  }
  assert.match(scriptOf(html), /const doing = p\.step \|\| \(r\.aside \|\| st === 'dep' \|\| saysRecord\(r\) \? pipeWhat\(r\) : labels\[at\]\);/, 'under the bar too, not the step\'s name');
});

test('usual time: build and review from the agents\' record, the two gates from their lane, nothing where no record exists', () => {
  const { usualMsOf, agentUsualMs, paceOf } = opsLogic;
  assert.equal(usualMsOf({ step: 0, state: 'run', agent: { role: 'executor', model: 'fable' } }, timing, lanes), 5 * MIN);
  assert.equal(usualMsOf({ step: 1, state: 'run', agent: { role: 'reviewer', model: 'sonnet' } }, timing, lanes), 3 * MIN);
  assert.equal(usualMsOf({ step: 0, state: 'run', agent: { role: 'executor', model: 'opus' } }, timing, lanes), 0, 'no finished run with this role and model');
  assert.equal(usualMsOf({ step: 2, state: 'run', gate: 'TASK-9' }, timing, lanes), 52000);
  assert.equal(usualMsOf({ step: 4, state: 'run', gate: 'MAIN' }, timing, lanes), 468000);
  assert.equal(usualMsOf({ step: 2, state: 'run', local: true }, timing, lanes), 0, 'a monitor-only task has no gate');
  for (const step of [3, 5, 6]) assert.equal(usualMsOf({ step, state: 'run' }, timing, lanes), 0, `step ${step} has no record`);
  assert.equal(usualMsOf({ step: 2, state: 'wait' }, timing, lanes), 0, 'only a running step has a clock');
  assert.equal(usualMsOf({ step: 2, state: 'run' }, undefined, undefined), 0);
  assert.equal(agentUsualMs({ role: 'executor', model: 'fable' }, timing), 5 * MIN);
  assert.equal(agentUsualMs({ role: 'executor' }, timing), 0);
  // 0.2.1: one or two finished runs are no usual time, so no clock turns amber and no row is flagged late on them
  const thin = { byKind: { 'executor|haiku|task': { n: 2, ms: 38000 }, 'executor|haiku|side': { n: 2, ms: 38000 } } };
  assert.equal(usualMsOf({ step: 0, state: 'run', agent: { role: 'executor', model: 'haiku' } }, thin, lanes), 0);
  assert.equal(agentUsualMs({ role: 'executor', model: 'haiku' }, thin), 0);
  assert.equal(agentUsualMs({ role: 'executor', model: 'haiku' }, { byKind: { 'executor|haiku|side': { n: 3, ms: 38000 } } }), 38000);
  assert.equal(agentUsualMs({ role: 'executor', model: 'haiku' }, { stage: { 'executor|haiku': { n: 9, ms: 38000 } } }), 0, 'issue #2: the mixed role and model median is never a fallback');
  assert.deepEqual([[4 * MIN, 5 * MIN], [8 * MIN, 5 * MIN], [11 * MIN, 5 * MIN], [11 * MIN, 0]].map(([elapsed, usual]) => paceOf(elapsed, usual)), ['ok', 'over', 'late', 'none']);
});

test('alerts: failed steps and gates, a failed side job, high load, a clock past twice its usual time; never a card that waits on the owner', () => {
  const { computeAlerts, verdictOf } = opsLogic;
  const at = (minutesAgo) => new Date(NOW - minutesAgo * MIN).toISOString();
  const kinds = (alerts) => Array.from(alerts, (alert) => `${alert.level}:${alert.kind}:${alert.id || ''}`);
  const calm = { rows: [{ id: 'TASK-1', step: 0, state: 'run', since: at(4), agent: { role: 'executor', model: 'fable' } }, { id: 'TASK-2', step: 3, state: 'wait', since: at(90) }],
    loose: [{ id: 'side-1', role: 'executor', model: 'fable', startedAt: at(6), status: 'working', live: true }],
    gatesRecent: [{ id: 'MAIN', result: 'passed', finishedAt: at(30) }, { id: 'MAIN', result: 'failed', finishedAt: at(300) }], machine: { one: 2.5, level: 'safe' }, timing, lanes, now: NOW };
  assert.deepEqual(kinds(computeAlerts(calm)), [], 'a waiting step, an older failure of a gate that passed since and a clock within its usual time are no alert');
  assert.equal(verdictOf(computeAlerts(calm)), 'ok');
  assert.deepEqual(kinds(computeAlerts({ now: NOW })), [], 'nothing known is nothing wrong');

  const failedJob = computeAlerts({ ...calm, loose: [{ id: 'job-gate-ab12cd', role: 'executor', status: 'failed', live: false, endedAt: at(1), keepMs: 3 * MIN }] });
  assert.deepEqual(Array.from(failedJob, (alert) => [alert.kind, alert.role]), [['sideFailed', 'job']], 'a background job that failed is no failed build');

  const busy = computeAlerts({ ...calm,
    rows: [{ id: 'TASK-3', step: 0, state: 'run', since: at(11), agent: { role: 'executor', model: 'fable' } }, { id: 'TASK-4', step: 2, state: 'fail', gate: 'TASK-4', since: at(5) }, { id: 'TASK-5', step: 4, state: 'run', gate: 'MAIN', since: at(9) }],
    loose: [{ id: 'side-2', note: 'docs', role: 'reviewer', model: 'sonnet', startedAt: at(7), status: 'working', live: true }, { id: 'side-3', status: 'failed', live: false, endedAt: at(1), keepMs: 3 * MIN }, { id: 'side-4', status: 'failed', live: false, endedAt: at(10), keepMs: 3 * MIN }, { id: 'side-5', status: 'stopped', live: false, endedAt: at(1) }],
    gatesRecent: [{ id: 'TASK-4', result: 'failed', finishedAt: at(5), fail: 2 }, { id: 'TASK-6', result: 'failed', finishedAt: at(20), summary: { fail: 3 } }, { id: 'TASK-7', result: 'failed', finishedAt: at(26 * 60) }],
    machine: { one: 11.4, level: 'high' } });
  assert.deepEqual(kinds(busy), ['bad:stepFailed:TASK-4', 'bad:gateFailed:TASK-6', 'bad:sideFailed:side-3', 'warn:load:', 'warn:late:TASK-3'],
    'red first; the gate of a failed task row is said once; a failure older than a day, a side job that left the page and one the owner stopped are not alerts; the full gate is within its usual time; a side agent past its time (no task) is no alert');
  assert.equal(busy.find((alert) => alert.kind === 'gateFailed').count, 3);
  assert.equal(Math.round(busy.find((alert) => alert.id === 'TASK-3').ratio * 10), 22);
  assert.equal(verdictOf(busy), 'bad');
  assert.equal(verdictOf(computeAlerts({ ...calm, machine: { one: 10, level: 'high' } })), 'warn');
  assert.deepEqual(kinds(computeAlerts({ ...calm, machine: { one: 31, level: 'danger' } })), ['bad:load:']);
  assert.deepEqual(kinds(computeAlerts({ ...calm, machine: { one: 40, five: 40, level: 'safe' } })), [], 'the level is the server\'s, never the page\'s own reading of the numbers');
  assert.equal(verdictOf(computeAlerts({ ...calm, lost: true })), 'lost');
  // tasks that failed in the same full gate share one banner (2026-11-28: one MAIN failure showed as two red lines)
  const together = computeAlerts({ now: NOW, rows: [{ id: 'TASK-8', step: 4, state: 'fail', gate: 'MAIN' }, { id: 'TASK-9', step: 4, state: 'fail', gate: 'MAIN' }, { id: 'TASK-10', step: 2, state: 'fail', gate: 'TASK-10' }] });
  assert.deepEqual(kinds(together), ['bad:stepFailed:TASK-8, TASK-9', 'bad:stepFailed:TASK-10']);
  // a full gate that failed on an older main is no alert once main has moved on: the rows say it must run again
  const moved = { now: NOW, gatesRecent: [{ id: 'MAIN', result: 'failed', commit: '9e8d7c6b', finishedAt: at(60), fail: 3 }] };
  assert.deepEqual(kinds(computeAlerts({ ...moved, mainHead: '3c4d5e6f' })), []);
  assert.deepEqual(kinds(computeAlerts({ ...moved, mainHead: '9e8d7c6b' })), ['bad:gateFailed:MAIN']);
  // and while main has not moved it stays one, however long ago; without the commit to compare, and for a task's gate, a day is the limit
  const old = (change) => computeAlerts({ now: NOW, mainHead: '9e8d7c6', gatesRecent: [{ id: 'MAIN', result: 'failed', commit: '9e8d7c6b', finishedAt: at(72 * 60), fail: 3, ...change }] });
  assert.deepEqual([{}, { commit: '' }, { id: 'TASK-7' }].map((change) => kinds(old(change))), [['bad:gateFailed:MAIN'], [], []]);
  // work on credit that stopped by itself needs the owner: it counts, unlike the owner's own stop
  assert.deepEqual(['cap', 'owner', ''].map((creditStop) => [kinds(computeAlerts({ ...calm, creditStop })), verdictOf(computeAlerts({ ...calm, creditStop }))]), [[['warn:creditStopped:'], 'warn'], [[], 'ok'], [[], 'ok']]);

  const script = scriptOf(html);
  // the strip is fed from the state and the gates the page already holds, and a waiting card is only the hand icon's count
  assert.match(script, /const alertsOf = \(s, now\) => computeAlerts\(\{ rows: \(s\.pipeline\?\.rows \|\| \[\]\)\.filter\(\(r\) => r\.state !== 'done'\), loose: s\.pipeline\?\.loose \|\| \[\], gatesRecent: gates\?\.recent \|\| \[\], machine: s\.machine \|\| \{\}, timing: s\.timing, lanes: gates\?\.lanes, now, lost: document\.body\.classList\.contains\('lost'\), mainHead: s\.deploy\?\.mainHead \|\| '', stateWarnings: s\.stateWarnings \|\| \[\], problems: problemsNow\(\), creditStop: creditStopNow\(\), creditLostAt: creditLostNow\(\), keyAccepted: keyAcceptedNow\(\), hidden: alertsHidden, health: s\.health\?\.items \|\| \[\], permissionWaits: s\.permissionWaits \|\| \[\] \}\);/);
  assert.match(script, /alertsNow = alertsOf\(s, now\);/);
  assert.match(script, /const late = alertsOf\(lastState, now\);/);
  assert.equal(script.match(/computeAlerts\(\{/g).length, 1, 'one call, so the clock and the strip cannot differ');
  assert.equal(/waitingNow/.test(between('/* ops-logic:begin */', '/* ops-logic:end */')), false);
  assert.match(script, /stripNow\.filter\(\(alert\) => alert\.level === level\)\.map\(alertLineHtml\)\.join\(''\)\)\);\n  stripRows = stripNow;\n  paintStrip\(\);\n  needAlerts = needs\.map\(alertItem\);\n  paintNeeds\(\);\n  tickClocks\(\);/, 'with no alert the strip has no rows: its top line says healthy');
  assert.match(script, /const \{ needs, strip: stripNow \} = splitNeeds\(\[\.\.\.stripAlerts\(alertsNow\), \.\.\.\[netAlertOf\(s\.net, now\)\]\.filter\(\(alert\) => alert && alert\.down\)\]\);/, 'what asks the owner goes to the box; the slow connection is only the header icon (TASK-706)');
  // the cards that wait on the owner are the «Needs you» box at the top of the Work page (TASK-685); the suggestions open from the bulb
  assert.doesNotMatch(html, /id="inbox-sec"|id="inbox-btn"|id="inbox-badge"/, 'no waiting panel and no hand button');
  const work = html.slice(html.indexOf('<div class="view" data-view="now">'), html.indexOf('<div class="view" data-view="feed">'));
  assert.ok(work.indexOf('<section class="panel needs" id="waitbox"') > 0 && work.indexOf('<section class="panel needs" id="waitbox"') < work.indexOf('id="health"'), 'the box first, above the health cells');
  assert.match(work, /id="decisions"/);
  assert.equal(/id="ideas"/.test(html.slice(html.indexOf('<main'), html.indexOf('</main>'))), false, 'suggestions open only from the header icon');
});

// ---- Progress: one number per row, from the stages and the clocks, or the agent's own report; never above the cap, never made up ----
const progressLogic = vm.runInNewContext(`${between('/* ops-logic:begin */', '/* ops-logic:end */')}; ({ taskProgress, agentProgress, stageWeights, roleUsualMs })`);

test('task progress: finished stages plus the running stage against its usual time, weighted by how long each stage takes', () => {
  const { taskProgress, stageWeights, roleUsualMs } = progressLogic;
  const since = (minutesAgo) => new Date(NOW - minutesAgo * MIN).toISOString();
  assert.equal(roleUsualMs(timing, 'executor'), 5 * MIN);
  assert.equal(roleUsualMs({ stage: { 'executor|fable': { n: 3, ms: 6 * MIN }, 'executor|sonnet': { n: 1, ms: 2 * MIN } } }, 'executor'), 5 * MIN, 'the roles\' runs, weighted by how many each model has');
  assert.equal(roleUsualMs(undefined, 'reviewer'), 0);
  // build 5 min, review 3 min, task gate 52 s, merge 60 s (no record), full gate 468 s, deploy 60 s, live check 60 s = 1180 s
  assert.deepEqual(plain(stageWeights({ step: 0, state: 'wait' }, 7, timing, lanes)), [300000, 180000, 52000, 60000, 468000, 60000, 60000]);
  const building = { step: 0, state: 'run', since: since(2.5), agent: { role: 'executor', model: 'fable' } };
  assert.deepEqual(plain(taskProgress(building, 7, timing, lanes, NOW)), { pct: 13, estimated: true, over: false, stage: 1, total: 7, step: '' }, 'half of a 300 s build out of 1180 s');
  // the full gate is the long stage: reaching it is far more than 4/7 of the way, and a merge that is waiting adds nothing yet
  const atFullGate = { step: 4, state: 'run', gate: 'MAIN', since: since(3.9), times: [400000, 100000, 50000, 30000, null, null, null] };
  assert.equal(taskProgress(atFullGate, 7, timing, lanes, NOW).pct, Math.round(((580000 + 234000) / (580000 + 468000 + 120000)) * 100), 'finished stages count what they really took');
  assert.equal(taskProgress({ step: 3, state: 'wait', times: [300000, 180000, 52000] }, 7, timing, lanes, NOW).pct, 45);
  assert.equal(taskProgress({ step: 2, state: 'fail', gate: 'TASK-4' }, 7, timing, lanes, NOW).pct, 41, 'a failed stage is not counted');
  // past the usual time: the stage stays at 95% of itself, amber, and the task never shows more than the cap
  const late = taskProgress({ ...building, since: since(30) }, 7, timing, lanes, NOW);
  assert.deepEqual([late.pct, late.over, late.estimated], [Math.round(((300000 * 0.95) / 1180000) * 100), true, true]);
  const lastStage = taskProgress({ step: 6, state: 'wait', times: [1, 1, 1, 1, 1, 1] }, 7, timing, lanes, NOW);
  assert.ok(lastStage.pct <= 95);
  assert.equal(taskProgress({ step: 6, state: 'run', agent: { role: 'executor', model: 'fable', progress: 100 }, since: since(1) }, 7, timing, lanes, NOW).pct, 95, 'held at the cap until the task is really done');
  assert.deepEqual(plain(taskProgress({ step: 6, state: 'done' }, 7, timing, lanes, NOW)), { pct: 100, estimated: false, over: false, stage: 7, total: 7, step: '' });
  // a stage with no record of its usual time adds nothing while it runs: the number is the finished stages, still an estimate
  assert.equal(taskProgress({ step: 3, state: 'run', since: since(4), times: [300000, 180000, 52000] }, 7, timing, lanes, NOW).pct, 45);
  // what the agent reported wins over the clock, and is not marked as an estimate
  const reported = taskProgress({ ...building, agent: { ...building.agent, progress: 80, step: 'writing tests' } }, 7, timing, lanes, NOW);
  assert.deepEqual([reported.pct, reported.estimated, reported.step], [Math.round(((300000 * 0.8) / 1180000) * 100), false, 'writing tests']);
  assert.equal(taskProgress({ ...building, agent: { ...building.agent, progress: 140 } }, 7, timing, lanes, NOW).estimated, true, 'a report outside 0-100 is ignored');
  // a monitor-only task: build and review, the third step is "done"
  assert.equal(taskProgress({ step: 1, state: 'run', local: true, since: since(1.5), agent: { role: 'reviewer', model: 'sonnet' }, times: [300000] }, 3, timing, lanes, NOW).pct, Math.round(((300000 + 90000) / 480000) * 100));
  assert.equal(taskProgress({ step: 2, state: 'wait', local: true, times: [300000, 180000] }, 3, timing, lanes, NOW).pct, 95);
});

test('a finished build with no review on record: the review still to come counts as a third of the build, not as a minute', () => {
  const { taskProgress, stageWeights } = progressLogic;
  const built = { step: 1, state: 'wait', times: [40 * MIN] };
  assert.equal(taskProgress({ ...built, local: true }, 3, {}, undefined, NOW).pct, 75);
  assert.equal(taskProgress(built, 7, {}, undefined, NOW).pct, 69);
  const reviewing = { ...built, local: true, state: 'run', since: new Date(NOW - MIN).toISOString(), agent: { role: 'reviewer', model: 'sonnet', progress: 50 } };
  assert.equal(taskProgress(reviewing, 3, {}, undefined, NOW).pct, 88);
  // the project's own reviews win over the share
  assert.equal(taskProgress({ ...built, local: true }, 3, { stage: { 'reviewer|sonnet': { n: 3, ms: 10 * MIN } } }, undefined, NOW).pct, 80);
  // a short build keeps the minute; a build still to be done has no share to take
  assert.equal(stageWeights({ step: 1, state: 'wait', times: [2 * MIN] }, 7, {}, undefined)[1], MIN);
  assert.equal(stageWeights({ step: 0, state: 'wait', times: [40 * MIN] }, 7, {}, undefined)[1], MIN);
});

test('side work progress: the report, else the clock against agents of the same role and model, else no number at all', () => {
  const { agentProgress } = progressLogic;
  const started = (minutesAgo) => new Date(NOW - minutesAgo * MIN).toISOString();
  const agent = { role: 'executor', model: 'fable', startedAt: started(2) };
  // A model agent that reported nothing is "no report", never a number made from its clock (it sat at ≈95%)
  const silent = { pct: null, estimated: false, silent: true, over: false, step: '' };
  assert.deepEqual(plain(agentProgress(agent, 'run', timing, NOW)), silent);
  assert.deepEqual(plain(agentProgress({ ...agent, startedAt: started(12) }, 'run', timing, NOW)), silent, 'past the usual time too: no ≈95%');
  assert.deepEqual(plain(agentProgress({ ...agent, model: 'opus' }, 'run', timing, NOW)), silent, 'no history either');
  // a background job never reports: its clock against the usual time stays its progress, and a moving bar with no history
  const job = { ...agent, id: 'job-gate-main-x1', kind: 'job', jobKind: 'gate-main' };
  const gateInfo = { lanes, running: [] };
  assert.deepEqual(plain(agentProgress(job, 'run', timing, NOW, gateInfo)), { pct: 26, estimated: true, over: false, step: '' }, 'a main gate: 2 of the 7.8 usual minutes of the full lane, never the executor median');
  assert.deepEqual(plain(agentProgress({ ...job, startedAt: started(12) }, 'run', timing, NOW, gateInfo)), { pct: 95, estimated: true, over: true, step: '' }, 'past the usual time: 95%, amber, never more');
  assert.deepEqual(plain(agentProgress(job, 'run', timing, NOW)), { pct: null, estimated: true, over: false, step: '' }, 'no lane data: a moving bar, no number');
  assert.equal(agentProgress({ ...agent, id: undefined, name: 'deploy-ab12' }, 'run', timing, NOW).silent, undefined, 'a deploy is a background job too');
  assert.deepEqual(plain(agentProgress({ ...agent, model: 'opus', progress: 30, step: 'reading the code' }, 'run', timing, NOW)), { pct: 30, estimated: false, over: false, step: 'reading the code' });
  assert.deepEqual(plain(agentProgress({ ...agent, startedAt: started(12), progress: 60 }, 'run', timing, NOW)), { pct: 60, estimated: false, over: true, step: '' }, 'a report is shown as it is, with the amber state when the clock is late');
  assert.deepEqual([agentProgress(agent, 'report', timing, NOW).pct, agentProgress(agent, 'handed', timing, NOW).pct], [98, 100]);
  assert.equal(agentProgress(agent, 'report', timing, NOW).estimated, false);
  for (const phase of ['failed', 'stopped']) assert.deepEqual(plain(agentProgress({ ...agent, progress: 70 }, phase, timing, NOW)), { pct: null, estimated: false, over: false, step: '' }, phase);

  const script = scriptOf(html);
  // an estimate carries the mark, a row with no basis gets the moving bar, and the 1s timer moves the numbers
  assert.match(script, /const pctText = \(p\) => \(p\.silent \? OPS\.noReport : p\.pct === null \? '' : `\$\{p\.estimated \? '≈' : ''\}\$\{p\.pct\}%`\);/);
  assert.equal(i18n.strings.ar.ops.noReport, 'بلا تقرير بعد');
  assert.match(script, /const barWidth = \(p\) => \(p\.silent \? 0 :/, 'a silent agent has an empty bar');
  assert.match(script, /\$\{p\.silent \? ' silent' : ''\}/);
  assert.match(html, /\.ox-pct\.silent \{ color: var\(--faint\); font-family: var\(--font\); font-size: 11px; font-weight: 500; \}/, '«لا تقرير» in a faint, light line');
  assert.match(script, /el\.classList\.toggle\('silent', !!p\.silent\);/, 'the 1s timer switches it when the first report comes');
  assert.match(script, /p\.pct === null && p\.estimated \? ' ind' : ''/);
  assert.match(script, /  paintProgress\(\);\n/);
  assert.match(script, /tx\('pipe\.cap', \{ n: at \+ 1, total: labels\.length, name: labels\[at\] \}\)/, 'the tooltip says "stage n of 7"');
});

test('duration bars: neutral up to the usual tick, amber for any run longer than usual, with the part past the tick in its own segment', () => {
  const { bulletFill } = vm.runInNewContext(`${between('/* bullet-fill:begin */', '/* bullet-fill:end */')}; ({ bulletFill })`);
  const at = (ms) => bulletFill(ms, 100);
  assert.deepEqual([at(50).over, at(100).over, at(101).over], [false, false, true]);
  assert.equal(at(100).beyond, 0);
  assert.ok(at(110).beyond > 0 && at(110).beyond < at(150).beyond, 'a small overrun is visible and grows');
  assert.equal(at(1000).fill, 100, 'capped at the end of the bar');
  assert.match(scriptOf(html), /<b class="\$\{f\.over \? 'over' : cls\}"[^\n]*<i style=/);
});

// ---- The note field of a decision card: the owner's text is always drawn as text ----
const notes = vm.runInNewContext(`${between('/* decision-notes:begin */', '/* decision-notes:end */')}; ({ noteBox, answerBlock, readNow, openAnswers, noteDrafts, sentNotes, setNotes: (m) => { notesByTarget = m; } })`, {
  I18N: i18n, esc: escHtml, ico: (name) => `<svg data-icon="${name}"></svg>`, agoC: () => '<time class="agoc">now</time>', Map, String, Boolean, tx: (key, vars) => i18n.translate('ar', key, vars),
});

test('the note field: a one-line textarea and a send button under every open decision; the typed text is escaped, never markup', () => {
  const empty = notes.noteBox('decision-7');
  assert.match(empty, /<textarea class="dnote" rows="1" maxlength="2000" dir="auto" data-target="decision-7" placeholder="ملاحظة للمنسق \(اختيارية\)"/);
  assert.match(empty, /class="nsend" data-note-send="decision-7"[^>]* disabled>/, 'nothing to send while the field is empty');
  assert.match(empty, /<div class="nhint">اختر خيارا لإرسالها معه، أو أرسلها وحدها بزر الإرسال<\/div>/);
  assert.equal(notes.answerBlock('decision-7'), '', 'no note sent yet: nothing');

  const attack = '</textarea><img src=x onerror=alert(1)> "quoted" & <b>bold</b>';
  notes.noteDrafts.set('decision-7', attack);
  const typed = notes.noteBox('decision-7');
  assert.ok(!typed.includes('<img') && !typed.includes('<b>'), typed);
  assert.equal(typed.split('</textarea>').length, 2, 'the text cannot close the textarea early');
  assert.ok(typed.includes('&lt;/textarea&gt;&lt;img src=x onerror=alert(1)&gt; &quot;quoted&quot; &amp; &lt;b&gt;bold&lt;/b&gt;</textarea>'));
  assert.match(typed, /class="notebar has-text"/);
  assert.doesNotMatch(typed, /data-note-send="decision-7"[^>]* disabled>/, 'text typed: the send button is on');

  notes.setNotes(new Map([['decision-7', { target: 'decision-7', comment: attack, createdAt: '2026-11-20T10:00:00Z' }]]));
  const sent = notes.answerBlock('decision-7');
  assert.ok(!sent.includes('<img') && !sent.includes('<b>'), sent);
  assert.match(sent, /^<div class="qa"><div class="qa-q"><svg data-icon="msg"><\/svg><q dir="auto">[^<>]*<\/q><time class="agoc">now<\/time><\/div><div class="qa-wait"><svg data-icon="clock"><\/svg><span>وصلت إلى المنسق\. سيظهر رده هنا\.<\/span><\/div><\/div>$/);

  // the coordinator's answer is as foreign to the page as the note
  const answered = { target: 'decision-7', comment: 'why?', createdAt: '2026-11-20T10:00:00Z', answer: attack, answeredAt: '2026-11-20T10:05:00Z', stamp: '0123456789abcdef', isNew: true };
  notes.setNotes(new Map([['decision-7', answered]]));
  const fresh = notes.answerBlock('decision-7');
  assert.ok(!fresh.includes('<img') && !fresh.includes('<b>'), fresh);
  assert.match(fresh, /^<div class="qa new">.*<span class="pill">جديد<\/span>.*<div class="qa-t cut" dir="auto">[^<>]*<\/div>.*data-read-answer="0123456789abcdef" data-target="decision-7">قرأته</);
  assert.match(notes.answerBlock('decision-7', true), /<div class="qa-t" dir="auto">[^<>]*<\/div><div class="qa-f"><button type="button" class="act" data-read/, 'the details show all of it');
  notes.readNow.set('decision-7', '0123456789abcdef');
  assert.doesNotMatch(notes.answerBlock('decision-7'), /qa new|pill|data-read-answer/);
  notes.setNotes(new Map([['decision-7', { ...answered, stamp: 'fedcba9876543210' }]]));
  assert.match(notes.answerBlock('decision-7'), /qa new/, 'a corrected answer is new again');
  // a closed card: who closed it and how, and a button that does not read like agreeing
  const closed = (how) => { notes.setNotes(new Map([['decision-7', { ...answered, stamp: 'aaaaaaaaaaaaaaaa', closed: how }]])); return notes.answerBlock('decision-7', true); };
  assert.match(closed({ status: 'accepted' }), /<div class="qa-closed">أغلق المنسق هذه البطاقة دون اختيار منك على البطاقة، وحالتها: مقبولة<\/div>.*data-target="decision-7">إخفاء البطاقة</);
  assert.match(closed({ status: 'rejected' }), /دون اختيار منك على البطاقة، وحالتها: مرفوضة</);
  assert.match(closed({ status: 'superseded' }), />أغلق المنسق هذه البطاقة، وحالتها: استبدل بها غيرها</);
  assert.match(closed({ status: 'accepted', mine: { choice: 'accepted', note: '<b>x</b>' } }), />أغلقت البطاقة، وقد اخترت: \u2068&lt;b&gt;x&lt;\/b&gt;\u2069</);
  assert.match(closed({ status: '<i>' }), /وحالتها: &lt;i&gt;</);
  // a status that ends in a colon, or names something every object has, is still drawn
  for (const status of ['accepted:', 'accepted:  ', ':', 'constructor', '__proto__']) assert.match(closed({ status }), /class="qa-closed">/, status);
  assert.match(closed({ status: 'accepted:' }), /وحالتها: مقبولة</);
  assert.match(closed({ status: 'constructor' }), /وحالتها: constructor</);
  assert.match(closed({ status: 'rejected', clicked: true }), />أغلق المنسق هذه البطاقة، وحالتها: مرفوضة</, 'they did choose on the card: not said otherwise');
  notes.sentNotes.set('decision-7', { comment: 'newer', createdAt: '2026-11-20T11:00:00Z' });
  assert.match(notes.answerBlock('decision-7'), />newer<\/q>.*qa-wait/);
});

test('the note field is wired: in every open decision row, sent with an option click, sent alone by its button or Enter', () => {
  const script = scriptOf(html);
  assert.match(script, /\$\{answerBlock\(d\.id\)\}\$\{d\.deferred \? '' : noteBox\(d\.id\)\}/);
  assert.match(script, /const comment = type === 'decide' \? noteFor\(btn, target\) : '';/);
  assert.match(script, /const payload = withFp\(\{ type: 'note', target, comment \}\);[\s\S]{0,80}postAction\(withClientId\(payload\)\)/);
  // Enter sends, Shift+Enter is a new line, and on a touch screen Enter is always a new line
  assert.match(script, /if \(e\.key !== 'Enter' \|\| e\.shiftKey \|\| e\.isComposing \|\| e\.keyCode === 229 \|\| !e\.target\.matches\?\.\('textarea\.dnote'\) \|\| touchScreen\(\)\) return;/);
  assert.match(script, /const touchScreen = \(\) => matchMedia\('\(pointer: coarse\)'\)\.matches;/);
  // a note sent alone closes the inbox panel only once it arrived, the way an answered click does
  assert.match(between('const sendNote = async', 'const OPTIMISTIC_TYPES'), /dropDraft\(noteDrafts, target\); if \(inDock\) setDock\(null\); \}/);
  // a click in the note area is not a click on the row (which would open the details)
  assert.match(script, /e\.target\.closest\('button, a, summary, input, textarea, \.cmd, \.phrase, \.notebar, \.nhint, \.qa'\)/);
});

// ---- The order of the live-operations table: running on top, held next, what ended at the bottom ----
const { orderOps } = vm.runInNewContext(`${between('/* ops-order:begin */', '/* ops-order:end */')}; ({ orderOps })`);
const at = (minute) => new Date(NOW + minute * MIN).toISOString();
const phaseOf = (agent) => agent.phase;
const orderOf = (rows, loose = [], others = []) => Array.from(orderOps(rows, loose, others, phaseOf), (entry) => `${entry.tier}:${entry.item.id || entry.item.name}`);

test('live operations: running rows first, then waiting and failed stages, then what ended; the latest first in each group', () => {
  const rows = [
    { id: 'TASK-1', state: 'done', since: at(-30) },
    { id: 'TASK-2', state: 'wait', since: at(-9) },
    { id: 'TASK-3', state: 'run', since: at(-4) },
    { id: 'TASK-4', state: 'fail', since: at(-12) },
    { id: 'TASK-5', state: 'done', since: at(-2) },
    { id: 'TASK-6', state: 'run', since: at(-20) },
    { id: 'TASK-7', state: 'wait', since: at(-4), credit: {} }, // ended on Console credit: it waits for a review and is no held work
  ];
  const loose = [
    { id: 'side-handed', phase: 'handed', startedAt: at(-50), endedAt: at(-3) },
    { id: 'side-run', phase: 'run', startedAt: at(-10) },
    { id: 'side-report', phase: 'report', startedAt: at(-40), endedAt: at(-1) },
    { id: 'side-failed', phase: 'failed', startedAt: at(-6), endedAt: at(-5) },
    { id: 'side-stopped', phase: 'stopped', startedAt: at(-8), endedAt: at(-7) },
  ];
  const others = [{ name: 'second-agent', startedAt: at(-15) }];
  assert.deepEqual(orderOf(rows, loose, others), [
    'run:TASK-3', 'run:side-run', 'run:second-agent', 'run:TASK-6',
    'held:TASK-2', 'held:TASK-4',
    'ended:side-report', 'ended:TASK-5', 'ended:side-handed', 'ended:TASK-7', 'ended:side-failed', 'ended:side-stopped', 'ended:TASK-1',
  ]);
  const kinds = Array.from(orderOps(rows, loose, others, phaseOf), (entry) => entry.kind);
  assert.deepEqual([kinds[1], kinds[2], kinds[3]], ['side', 'agent', 'task']);
});

test('live operations: a row with no usable time comes after the dated rows of its group, and the inputs are left as they were', () => {
  const rows = [{ id: 'TASK-1', state: 'run' }, { id: 'TASK-2', state: 'run', since: 'not a date' }, { id: 'TASK-3', state: 'run', since: at(-1) }, { id: 'TASK-4', state: 'done' }, { id: 'TASK-5', state: 'done', since: at(-1) }];
  const before = JSON.stringify(rows);
  assert.deepEqual(orderOf(rows), ['run:TASK-3', 'run:TASK-2', 'run:TASK-1', 'ended:TASK-5', 'ended:TASK-4']);
  assert.equal(JSON.stringify(rows), before);
  assert.deepEqual(orderOf([]), []);
});

test('live operations: rows with equal times, or none, keep one order whatever order the server lists them in: the newest task first, rows with no task last', () => {
  for (const time of [at(-5), undefined]) {
    const rows = ['run', 'wait'].flatMap((state) => [9, 10, 2].map((n) => ({ id: `TASK-${state === 'run' ? n : n + 20}`, state, since: time })));
    const others = [{ name: 'b-agent', startedAt: time }, { name: 'on-task', taskId: 'TASK-11', startedAt: time }, { name: 'a-agent', startedAt: time }];
    const loose = [{ id: 'side-b', phase: 'run', startedAt: time }, { id: 'side-a', phase: 'run', startedAt: time }];
    const wanted = ['run:on-task', 'run:TASK-10', 'run:TASK-9', 'run:TASK-2', 'run:a-agent', 'run:b-agent', 'run:side-a', 'run:side-b', 'held:TASK-30', 'held:TASK-29', 'held:TASK-22'];
    assert.deepEqual(orderOf(rows, loose, others), wanted, String(time));
    assert.deepEqual(orderOf([...rows].reverse(), [...loose].reverse(), [...others].reverse()), wanted, `reversed, ${time}`);
  }
});

test('the page draws the table in that order and marks the first ended row only when rows sit above it', () => {
  const script = scriptOf(html);
  assert.match(script, /const ordered = orderOps\(rows, loose, others, loosePhase\);/);
  assert.match(script, /i === firstEnded && i > 0 \? rowHtml\.replace\('ox-tr', 'ox-tr ox-ended'\) : rowHtml/);
  assert.match(html, /\.ox-tr\.ox-ended \{ border-top-color: var\(--line-2\); \}/);
});

// ---- The decision alerts: the tab title's number, the sound ----
test('the hand button is gone (decision-452); the tab title counts only what waits on the owner, never the ready tasks', () => {
  const script = scriptOf(html);
  assert.doesNotMatch(script, /inbox-btn|inbox-badge|pulseHand/);
  assert.doesNotMatch(html, /\.ibtn\.pulse|@keyframes ipulse/);
  assert.match(script, /document\.title = titleWithCount\(BASE_TITLE, counts\.count\);/, 'the tab title carries the server\'s count');
  assert.doesNotMatch(script, /counts\.count \|\| todoN/, 'no fallback to the ready tasks when nothing waits');
});

test('the sound: only a new card that waits on the owner and a failed gate; one sound per look; his own clicks are silent', () => {
  const alertRules = vm.runInNewContext(`${between('/* wait-alert:begin */', '/* wait-alert:end */')}; ({ freshWaitingIds, worthSound, soundOnce })`);
  const none = new Map();
  const fresh = (before, after, requests = none) => Array.from(alertRules.freshWaitingIds(before, after, requests, NOW));
  assert.deepEqual(fresh(null, ['decision-1', 'decision-2']), [], 'the first look is the baseline');
  assert.deepEqual(fresh([], ['decision-1']), ['decision-1'], '0 -> 1');
  assert.deepEqual(fresh(['decision-1'], ['decision-1', 'decision-2']), ['decision-2'], 'a second card while one waits is news too');
  assert.deepEqual(fresh(['decision-1', 'decision-2'], ['decision-2']), [], 'a card that left is no news');
  assert.deepEqual(fresh(['decision-1'], ['decision-1']), []);
  const restored = new Map([['decision-3', { type: 'undefer_decision', status: 'done', createdAt: new Date(NOW - 4000).toISOString() }]]);
  assert.deepEqual(fresh([], ['decision-3'], restored), [], 'a card he restored himself a moment ago');
  const restoredLongAgo = new Map([['decision-3', { type: 'undefer_decision', status: 'done', createdAt: new Date(NOW - 2 * HOUR).toISOString() }]]);
  assert.deepEqual(fresh([], ['decision-3'], restoredLongAgo), ['decision-3'], 'an old restore does not silence a card that comes back later');

  // two reasons, nothing else: the rule no longer looks at which rows changed on the page
  assert.equal(alertRules.worthSound(['decision-2'], []), true, 'a new decision or step of his');
  assert.equal(alertRules.worthSound([], [{ kind: 'gateFailed', id: 'TASK-7' }]), true, 'a task gate failed');
  assert.equal(alertRules.worthSound([], [{ kind: 'gateFailed', id: 'MAIN' }]), true, 'the MAIN gate failed');
  assert.equal(alertRules.worthSound([], []), false, 'agents, passing gates, feed lines, deploys, his own clicks: silent');
  assert.equal(alertRules.worthSound.length, 2, 'no list of changed rows goes in');
  assert.equal(alertRules.worthSound(fresh([], ['decision-3'], restored), []), false, 'a card he restored himself');

  // one sound for one look, however many reasons it has; the next look sounds again
  const queue = []; let played = 0;
  const defer = (run) => queue.push(run); const play = () => { played += 1; };
  alertRules.soundOnce(play, defer); alertRules.soundOnce(play, defer); alertRules.soundOnce(play, defer);
  assert.equal(queue.length, 1);
  queue.shift()();
  assert.equal(played, 1, 'a new card and a failed gate in the same look: one sound');
  alertRules.soundOnce(play, defer); queue.shift()();
  assert.equal(played, 2);

  // wired in: the waiting cards in renderState, the failed gates where the page already finds them (checkNotifications, before its
  // "notifications allowed?" gate); the speaker button is the only direct beep()
  const script = scriptOf(html);
  assert.equal(script.match(/\bbeep\(\);/g).length, 1, 'beep() is called directly by the speaker button only');
  assert.equal(script.match(/soundOnce\(beep, soundDefer\)/g).length, 2);
  assert.match(script, /if \(worthSound\(freshWaiting, \[\]\)\) soundOnce\(beep, soundDefer\);/);
  assert.match(script, /notifySeen = now;\n[^\n]*\n  if \(worthSound\(\[\], found\.filter\(\(item\) => item\.kind === 'gateFailed'\)\)\) soundOnce\(beep, soundDefer\);\n  if \(!notifyOn/, 'the gate sound does not depend on desktop notifications being on');
  assert.doesNotMatch(script, /changed\.length\) beep|worthSound\(freshWaiting, changed/);
  assert.match(script, /const waitingIds = waitingNow\.map\(\(card\) => card\.id\);/, 'the same cards the desktop notification and the badge are built from');
  const layout = script.slice(script.indexOf('const renderLayout = '), script.indexOf('/* usage-panel:begin */'));
  assert.doesNotMatch(layout, /beep\(|pulse/);
  // a failed gate is found from the gates the page polls, by id and finish time: a pass, a deploy or a new card is not one
  const newNotifications = vm.runInNewContext(`${between('/* notify:begin */', '/* notify:end */')}; newNotifications`);
  const look = (failedGates, extra = {}) => ({ waiting: [], failedGates, deployedAt: '', release: '', ...extra });
  const failed = (before, after) => Array.from(newNotifications(before, after)).filter((item) => item.kind === 'gateFailed').map((item) => item.id);
  assert.deepEqual(failed(null, look([{ id: 'MAIN', at: 't1' }])), [], 'the first look is the baseline');
  assert.deepEqual(failed(look([]), look([{ id: 'MAIN', at: 't1' }])), ['MAIN']);
  assert.deepEqual(failed(look([{ id: 'MAIN', at: 't1' }]), look([{ id: 'MAIN', at: 't1' }, { id: 'TASK-9', at: 't2' }])), ['TASK-9']);
  assert.deepEqual(failed(look([{ id: 'MAIN', at: 't1' }]), look([{ id: 'MAIN', at: 't1' }], { deployedAt: 'now', release: 'abc' })), [], 'a deploy is not a failed gate');
});

test('alerts that arrive while the browser still holds the audio are kept as one sound, never a burst', async () => {
  const script = scriptOf(html);
  const code = script.slice(script.indexOf('let audio;'), script.indexOf('// Unlock the audio on the first click'));
  const run = (state) => {
    const sandbox = { played: 0, soundOn: true, release: null };
    sandbox.AudioContext = function AudioContext() {
      this.state = state; this.currentTime = 0; this.destination = {};
      this.createOscillator = () => { sandbox.played += 1; return { frequency: {}, connect: (node) => node, start() {}, stop() {} }; };
      this.createGain = () => ({ gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (node) => node });
      this.resume = () => new Promise((resolve) => { sandbox.release = () => { this.state = 'running'; resolve(); }; });
    };
    vm.runInNewContext(`${code}; this.beep = beep;`, sandbox);
    return sandbox;
  };
  const open = run('running');
  open.beep(); open.beep();
  assert.equal(open.played, 2, 'audio allowed: every alert is heard');
  const held = run('suspended');
  held.beep(); held.beep(); held.beep();
  assert.equal(held.played, 0);
  held.release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(held.played, 1, 'three alerts before the first click: one sound when the audio is let through');
  held.beep();
  assert.equal(held.played, 2, 'and the next alert is heard as usual');
});

test('a drawing error in one zone does not take the hand count and the alerts down, and a failed refresh is never silent', () => {
  const script = scriptOf(html);
  assert.match(script, /for \(const \[zone, draw\] of \[\['machine', \(\) => renderMachine\(s\.machine\)\], \['feed', \(\) => renderFeed\(s\.feed \|\| \[\]\)\], \['now', \(\) => renderNow\(s\)\]\]\) \{\n    try \{ draw\(\); \} catch \(error\) \{ console\.error\(/);
  assert.ok(script.indexOf("['now', () => renderNow(s)]") < script.indexOf('renderLayout(s, { decisions: toTriage.length + askingDecisions.length + questions.length, steps: steps.length })'));
  assert.match(script, /\} catch \(error\) \{\n      failures\+\+;\n      console\.warn\('monitor: refresh failed', error\);/);
});

test('title lines follow the page\'s direction: a leading TASK-n no longer turns them LTR (start at the start edge, cut at the end)', () => {
  for (const cls of ['ox-t', 'all-title', 'title', 'grow title']) assert.doesNotMatch(html, new RegExp(`class="${cls}" dir="auto"`), cls);
  assert.match(html, /\.ox-t \{ overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: start; \}/);
  assert.doesNotMatch(html, /\[dir="rtl"\] \.ox-t \{ text-align: right; \}/);
  // free text the owner types keeps dir="auto"
  assert.match(html, /<textarea class="dnote" rows="1" maxlength="\$\{NOTE_MAX\}" dir="auto"/);
});

// ---- the pane layout ----
const pane = vm.runInNewContext(`${between('/* pane-logic:begin */', '/* pane-logic:end */')}; ({ gatePct, stripAlerts, plainFeedText, busyTaskIds, shownTaskStatus, workWord, agentLabel, tokenShares, workingAgents, GATE_PCT_CAP, splitNeeds })`);

test('a running gate has one number, and it is never 100% before the gate ends', () => {
  const started = new Date(NOW - 6 * 60000).toISOString();
  const gate = (over) => ({ startedAt: started, usualMs: 10 * 60000, streaming: true, pass: 0, fail: 0, skipped: 0, expectedTests: 3000, ...over });
  assert.equal(pane.gatePct(gate({ pass: 3186, skipped: 29 }), NOW), 60, 'every expected test ran but the slow lane is still going: the clock holds the number back');
  assert.equal(pane.gatePct(gate({ pass: 900 }), NOW), 30, 'the tests are behind the clock: the tests say it');
  assert.equal(pane.gatePct(gate({ pass: 3186, startedAt: new Date(NOW - 15 * 60000).toISOString() }), NOW), pane.GATE_PCT_CAP, 'past its usual time with every test done: 99, not 100');
  assert.equal(pane.GATE_PCT_CAP, 99);
  assert.equal(pane.gatePct(gate({ streaming: false, usualMs: 0 }), NOW), null, 'nothing to base a number on: the row shows the play icon');
  assert.equal(pane.gatePct(gate({ usualMs: 0, pass: 1500 }), NOW), 50, 'no usual time: the tests alone');
  assert.equal(pane.gatePct(gate({ streaming: false }), NOW), 60, 'an old run with no counts: the clock alone');
  const script = scriptOf(html);
  const running = script.slice(script.indexOf('const runningGate = '), script.indexOf('const GATE_HEAD'));
  assert.match(running, /const pct = gatePct\(g, Date\.now\(\)\);/);
  assert.doesNotMatch(running, /Math\.min\(100/, 'the old tests-only share could say 100% minutes before the end');
  assert.match(running, /\$\{pct === null \? '' : `<span class="num gpct"[\s\S]*?>\$\{pct\}%<\/span>`\}<\/span><span class="ox-end run">\$\{ico\('play'\)\}<\/span>/, 'the number stands with the progress; the «Time» column has the play icon');
});

test('high load turns its cell amber or red and is a row of the alert strip: high is info, danger is critical', () => {
  const alerts = [{ level: 'bad', kind: 'gateFailed', id: 'MAIN' }, { level: 'warn', kind: 'load', load: 14.1 }, { level: 'warn', kind: 'late', id: 'TASK-1' }];
  assert.deepEqual(Array.from(pane.stripAlerts(alerts), (alert) => alert.kind), ['gateFailed', 'load', 'late'], 'the main branch\'s pill counted it: the strip keeps it (inventory A9)');
  assert.equal(opsLogic.verdictOf(alerts.filter((alert) => alert.kind === 'load')), 'warn');
  assert.deepEqual(Array.from(opsLogic.computeAlerts({ now: NOW, machine: { one: 40, level: 'danger' } }), (alert) => `${alert.level}:${alert.kind}`), ['bad:load']);
  const script = scriptOf(html);
  assert.deepEqual(Array.from(pane.splitNeeds([{ level: 'warn', kind: 'load', load: 14.1 }]).strip, (alert) => alert.level), ['info'], 'high load asks nothing: info (TASK-685)');
  assert.match(script, /const \{ needs, strip: stripNow \} = splitNeeds\(\[\.\.\.stripAlerts\(alertsNow\), \.\.\.\[netAlertOf\(s\.net, now\)\]\.filter\(\(alert\) => alert && alert\.down\)\]\);\n  noteAlertsSeen\(\[\.\.\.needs, \.\.\.stripNow\], now\);\n  for \(const level of STRIP_LEVELS\) keepingFocus\(\$\(`alerts-\$\{level\}`\), \(\) => setHtml\(`alerts-\$\{level\}`, stripNow\.filter\(\(alert\) => alert\.level === level\)\.map\(alertLineHtml\)\.join\(''\)\)\);/, 'each row under its level of the one strip');
  assert.match(script, /loadCls === 'bad' \? 'bad' : loadCls \? 'hot' : '', `\$\{OPS\.load\} \$\{oneMinute\.toFixed\(1\)\} · \$\{loadState\}`, /, 'the screen-reader name says the level');
  assert.match(html, /\.hc\.hot \{ box-shadow: [^}]*var\(--amber\)/, 'a frame, no fill');
  assert.match(html, /\.hc\.bad \{ box-shadow: [^}]*var\(--red\)/);
  assert.doesNotMatch(html, /\.hc\.(hot|bad) \{[^}]*background/);
  assert.doesNotMatch(script, /OPS\.(veryHigh|high)\b/, 'no word beside the number');
  assert.match(script, /<b\$\{loadCls \? ` class="\$\{loadCls\}"` : ''\}/, 'the bar stays at every level, in the level\'s colour');
  // the gate card names the gate with its percentage, and its state in the label; every running and waiting id is in its tooltip
  assert.match(script, /const gateWord = \{ run: OPS\.gateRun, wait: OPS\.gateWait, ok: OPS\.gateOk, fail: OPS\.gateFail, halt: OPS\.gateHalt \}\[gateState\];/);
  assert.match(script, /tx\('gate\.tipOn', \{ ids: idsOf\(active\)/);
  assert.match(script, /tx\('gate\.tipWait', \{ ids: idsOf\(queued\) \}\)/);
  assert.match(html, /\.hc \.v \.gid \{ display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; direction: ltr; \}/);
});

test('feed lines: the emoji a line starts with is dropped (the kind icon says it), the task id has its own column, and every clock is 24h', () => {
  assert.equal(pane.plainFeedText('✅ gate TASK-640 نجح'), 'gate TASK-640 نجح');
  assert.equal(pane.plainFeedText('🚀 TASK-641 نزل على الموقع'), 'TASK-641 نزل على الموقع');
  assert.equal(pane.plainFeedText('⏸️ 🔀 اتدمج'), 'اتدمج', 'several, with variation selectors');
  assert.equal(pane.plainFeedText('TASK-9 ✅ تم'), 'TASK-9 ✅ تم', 'only the start of the line');
  assert.equal(pane.plainFeedText('44px على 390'), '44px على 390', 'a digit is not an emoji');
  assert.equal(pane.plainFeedText(null), '');
  const script = scriptOf(html);
  assert.match(script, /<span class="ox-t"\$\{lineDir\(f\.text\)\}>\$\{cutLine\(esc\(plainFeedText\(f\.text\)\)\)\}<\/span><span class="\$\{f\.ref === 'scheduler' \? 'ox-ref' : 'en ox-ref'\}">\$\{esc\(feedRefLabel\(f\.ref\)\)\}<\/span>/);
  assert.match(script, /<div class="feed-text">\$\{esc\(plainFeedText\(f\.text\)\)\}<\/div>/, 'the Feed tab: the page direction, not dir="auto"');
  assert.doesNotMatch(script, /clockTime|% 12 \|\| 12|time\.am|time\.pm/, 'no 12-hour clock is left on the page');
  assert.match(html, /\.ox-feed \.ox-tr \{ grid-template-columns: 40px 14px minmax\(0, 1fr\) auto; \}/);
});

test('"ready to start" is never said of a task that is already moving through the stages', () => {
  const rows = [{ id: 'TASK-1', step: 3, state: 'wait' }, { id: 'TASK-2', step: 0, state: 'run' }, { id: 'TASK-3', step: 0, state: 'wait' }, { id: 'TASK-4', step: 6, state: 'done' }];
  const busy = pane.busyTaskIds(rows);
  assert.deepEqual([...busy], ['TASK-1', 'TASK-2']);
  assert.equal(pane.shownTaskStatus({ id: 'TASK-1', status: 'To Do' }, busy), 'In Progress');
  assert.equal(pane.shownTaskStatus({ id: 'TASK-3', status: 'To Do' }, busy), 'To Do', 'nobody started it');
  assert.equal(pane.shownTaskStatus({ id: 'TASK-1', status: 'Done' }, busy), 'Done');
  assert.equal(pane.busyTaskIds(undefined).size, 0);
  const script = scriptOf(html);
  assert.match(script, /const todoAll = recent\(byStatus\('To Do'\)\.filter\(\(t\) => !liveTaskIds\.has\(t\.id\) && !busyIds\.has\(t\.id\)\)\);/, 'not in the "ready" fold of the hand panel either');
  assert.match(script, /TASK_STATUS\[shownTaskStatus\(t, busyIds\)\]/);
});

test('agents are named in words, running ones show a percentage and a bar, and the Agents tab opens with the usage table folded', () => {
  const verbsOf = (language) => vm.runInNewContext(`${/const WHO_VERB = .*;/.exec(html)[0]} WHO_VERB`, { tx: (key) => i18n.translate(language, key) });
  const verbs = verbsOf('ar');
  // a background job is recorded as an executor, and builds nothing
  const jobs = [['job-gate-ab12cd', 'Gate TASK-9', 'الفحص TASK-9'], ['job-gate-main-ab12cd', 'Gate TASK-9', 'الفحص TASK-9'], ['deploy-0e1f2a3b', 'Deploying TASK-9', 'نشر TASK-9'], ['job-systemd-ab12cd', 'Side work TASK-9', 'عمل جانبي TASK-9']];
  for (const [name, en, ar] of jobs) {
    const row = { name, kind: 'job', role: 'executor', taskId: 'TASK-9' };
    assert.deepEqual([pane.agentLabel(row, verbsOf('en'), 'x'), pane.agentLabel(row, verbs, 'x')], [en, ar], name);
    assert.equal(`${pane.workWord({ id: name, role: 'executor' }, verbs, 'x')} TASK-9`, ar, 'the rows of Live operations carry the id only');
  }
  assert.equal(pane.agentLabel({ name: 'exec-task-640-ab257f', role: 'executor', taskId: 'TASK-640' }, verbs, 'x'), 'بناء TASK-640');
  assert.equal(pane.agentLabel({ name: 'review-general-purpose-a29ff0', role: 'reviewer' }, verbs, 'x'), 'مراجعة');
  assert.equal(pane.agentLabel({ name: 'deploy-0e1f2a3b', role: 'executor', taskId: 'TASK-641' }, verbs, 'x'), 'نشر TASK-641');
  assert.equal(pane.agentLabel({ name: 'odd-1', role: 'other' }, verbs, 'عمل جانبي'), 'عمل جانبي');
  const script = scriptOf(html);
  assert.doesNotMatch(script, / · <span class="en">\$\{esc\(w\.name\)\}<\/span>/, 'the raw id is no longer a line of the row');
  assert.match(script, /<span class="wname" title="\$\{esc\(w\.name\)\}">/, 'it stays as the tooltip');
  assert.match(script, /return `<span class="wk-prog">\$\{pctCell\(key, p, w\.handedBack \? HANDED_BACK : WORKER_STATUS\.working\)\}\$\{barCell\(p, w\.handedBack \? 'ended' : 'run'\)\}<\/span>`;/, 'a gray bar and the same words for one that handed its report back');
  assert.match(script, /querySelectorAll\('#now \[data-prog\], #workers \[data-prog\]'\)/, 'the 1s timer moves them too');
  assert.match(script, /pops\.archive = \(\) => `<h2>\$\{tx\('archive'\)\} · \$\{tx\('workers\.title'\)\}<\/h2>`/, 'the archive says it is the archive');
  assert.match(script, /const FOLDS_CLOSED_AT_FIRST = \['usage'\];/, '«اكتملت مؤخرا» opens at first, so the tab has no empty half');
  assert.match(script, /f\[el\.dataset\.fold\] \?\? FOLDS_CLOSED_AT_FIRST\.includes\(el\.dataset\.fold\)/, 'his own choice wins once he has made one');
});

test('the day line left the Work tab: its numbers are the «Whole project» panel of the Agents tab (TASK-670), one bar of each model\'s share', () => {
  const shares = pane.tokenShares([{ family: 'opus', label: 'Opus', all: 300 }, { family: 'sonnet', label: 'Sonnet', all: 100 }, { family: 'haiku', label: 'Haiku', all: 0, today: 5 }], 'all');
  assert.deepEqual(Array.from(shares, (part) => [part.family, part.pct]), [['opus', 75], ['sonnet', 25]]);
  assert.equal(Math.round(shares.reduce((sum, part) => sum + part.share, 0) * 100), 100);
  assert.deepEqual(Array.from(pane.tokenShares([{ family: 'opus', all: 0 }], 'all')), []);
  const script = scriptOf(html);
  assert.doesNotMatch(script, /class="ox-cost"/, 'the per-model table left the Work tab (it is the usage panel of the Agents tab)');
  assert.doesNotMatch(html, /today-sec|class="tshare"/, 'no day line on the Work tab');
  assert.match(script, /const renderProject = \(s\) => \{/);
});

test('header and rows as approved: «EN» only, even 8px gaps in the header row, the stage number beside its name, "since" on held rows', () => {
  assert.match(html, /\.rowicons \.langsw button\.on \{ display: none; \}/, 'at every width the switch shows the other language only');
  assert.match(html, /\.rowicons \.langsw \.l-long \{ display: none; \} \.rowicons \.langsw \.l-short \{ display: inline; \}/);
  assert.match(html, /\.topbar \.hrow\.meta \{ gap: 8px; \}/);
  assert.match(html, /\.ox-el \.u, \.ox-dash \{ color: var\(--muted\); \}/, 'the usual time and the dash pass 4.5:1 in dark');
  const script = scriptOf(html);
  assert.match(script, /<span class="sn">\$\{at \+ 1\}\/\$\{labels\.length\}<\/span> · \$\{bdi\(esc\(doing\)\)\}/);
  assert.match(script, /r\.since \? sinceC\(r\.since\) : ''/);
  assert.equal(i18n.translate('ar', 'ago.s.min', { n: 5 }), 'منذ 5 د');
  assert.equal(i18n.translate('en', 'ago.s.hour', { n: 2 }), '2h ago');
  // the wide window gives the title the room the stage bar had
  assert.match(html, /grid-template-columns: 24px minmax\(70px, max-content\) minmax\(48px, 1fr\) minmax\(104px, 160px\) 30px max-content;/);
});

test('the agents cell: the number of working agents, a dash for none, and every one named in the tooltip and for a screen reader', () => {
  const worker = (name, active, model) => ({ name, active, model });
  const names = (list) => Array.from(list, (w) => w.name).join();
  assert.equal(names(pane.workingAgents([worker('a', true, 'fable'), worker('b', false, 'opus'), worker('c', true, 'sonnet')])), 'a,c', 'only the working ones, in their order');
  assert.equal(pane.workingAgents(Array.from({ length: 12 }, (_, i) => worker(`w${i}`, true, 'haiku'))).length, 12, 'no cap: every one is counted');
  assert.equal(pane.workingAgents(undefined).length, 0, 'no state yet: zero');
  assert.equal(pane.workingAgents([worker('a', false, 'opus')]).length, 0, 'nobody working: zero');
  assert.equal(names(pane.workingAgents([worker('a', true, 'opus'), { ...worker('b', true, 'opus'), handedBack: true }])), 'a', 'one that handed its report back and only waits is not working');
  // a running deploy and edits in a worktree nobody is recorded on are not a model at work
  const mixed = pane.workingAgents([worker('exec-task-1-abc', true, 'opus'), { name: 'changelog', active: true, fromWorktree: true }, { name: 'deploy-7a8b9c0d', active: true }, worker('exec-x', true, '')]);
  assert.equal(names(mixed), 'exec-task-1-abc,exec-x', 'a recorded agent counts even with no model');
  // a background job (a gate, a long command, a wait) is not an agent: the gate has its own cell
  const gateJob = { name: 'job-gate-task1-abc', kind: 'job', active: true };
  assert.equal(names(pane.workingAgents([worker('exec-task-1-abc', true, 'opus'), gateJob])), 'exec-task-1-abc', 'one agent and one gate job: 1');
  assert.equal(pane.workingAgents([gateJob]).length, 0, 'a gate job alone: zero, so the cell shows a dash and the cloud is not in use');
  assert.equal(pane.workingAgents([{ name: 'job-gate-main-abc', active: true }, { name: 'linked', kind: 'job', active: true }, { name: 'release-wait', active: true }]).length, 0);
  const script = scriptOf(html);
  assert.match(script, /const thinkingAgents = workingAgents\(s\.workers\)\.length;/, 'the "where" pill counts the same agents as the cell');
  const cell = script.slice(script.indexOf('const working = workingAgents('), script.indexOf('const running = gates?.running'));
  assert.match(cell, /const plan = working\.length \? `<span class=\"pair\">\$\{agentHalf\('', 'bot', working\.length, most\)\}<\/span>` : DASH;/, 'the number out of the limit over its bar; a dash for zero');
  assert.match(cell, /\.\.\.named, limitText, \.\.\.\(onCredit\?\.lines \|\| \[\]\), keyOff, tx\('ops\.agentsTip'\)\]\.filter\(Boolean\)\.join\('\\n'\)/, 'the tooltip has one line per agent, the limit, and the credit when it is on');
  assert.match(cell, /\$\{agentsCount\}: \$\{named\.join\(tx\('list\.sep'\)\)\}/, 'the screen-reader label names them too');
  assert.doesNotMatch(html, /\.adots|\.gdot/, 'no row of marks that could be cut');
  assert.doesNotMatch(html, /mlegend|model-legend/, 'no model key in the heading line');
  assert.match(html, /\.mdot \{ -webkit-mask: url\([^}]*stroke-width='3\.6' stroke-linecap='round'[^}]*border-radius: 0; \}/, 'the model mark is the thick star');
  assert.doesNotMatch(html, /mask: url\([^)]*M17\.5 19/, 'no cloud mask is left');
  for (const m of ['fable', 'opus', 'sonnet', 'haiku']) assert.ok(html.includes(`.mdot.m-${m} { background: var(--m-${m}); }`), `${m} keeps its colour`);
  const key = new Function(`${html.match(/const modelKey = [^\n]*/)[0]}; return modelKey;`)();
  assert.deepEqual(['claude-sonnet-5-5', 'Sonnet', 'opus[1m]', 'claude-haiku-5-5-20261001', 'fable', 'inherit', '', undefined].map(key), ['sonnet', 'sonnet', 'opus', 'haiku', 'fable', '', '', '']);
  // stats strip: label and value both start on the cell's start edge (right in RTL); the number is isolated LTR inside, never the box
  assert.ok(html.includes('.hc { display: grid;') && html.includes('text-align: start;'));
  assert.ok(html.includes('.hc .v { justify-content: flex-start; text-align: start; } .hc .v .num, .hc .v .en, .hc .v .gid { direction: ltr; unicode-bidi: isolate; text-align: start; }'));
  assert.doesNotMatch(html, /\.hc \.v \{[^}]*(justify-content: flex-end|direction: ltr)/);
  assert.ok(html.includes('.hc .v { font-variant-numeric: tabular-nums; }'));
  assert.equal(i18n.plural('ar', 'ops.agentsWorking', 2), 'مساعدان يعملان');
  assert.equal(i18n.plural('ar', 'ops.agentsWorking', 1), 'مساعد واحد يعمل');
  assert.equal(i18n.plural('ar', 'ops.agentsWorking', 5), '5 مساعدين يعملون');
  assert.equal(i18n.plural('en', 'ops.agentsWorking', 2), '2 agents working');
  assert.equal(i18n.translate('ar', 'ops.noneWorking'), 'لا مساعد يعمل');
});

test('the health strip is patched cell by cell, so an unchanged cell is never recreated (no flicker)', () => {
  const script = scriptOf(html);
  assert.match(script, /setCells\('hcells', \[agents, gate, release, load, usage\]\);/);
  assert.doesNotMatch(script, /setHtml\('hcells'/);
  assert.match(script, /if \(prev\[i\] === html\) return;/);
  assert.match(script, /box\.children\[i\]\.replaceWith\(/);
});

test('the five cards: one row wherever they fit, by the width of the strip, two by two with the usage card whole below that', () => {
  assert.ok(html.includes('.hcells { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); grid-auto-rows: 1fr; gap: 8px; }'));
  assert.doesNotMatch(html, /repeat\(6, minmax\(0, 1fr\)\); \} \.hc/, 'no three and two');
  assert.ok(html.includes('.panel.health { container: health / inline-size; }'));
  assert.ok(html.includes('@container health (min-width: 544px) and (max-width: 1161.98px) {'), 'the square beside the name');
  const phone = html.slice(html.indexOf('@container health (max-width: 543.98px) {'), html.indexOf('</style>\n</head>'));
  assert.match(phone, /\.hcells \{ grid-template-columns: repeat\(2, /);
  assert.ok(phone.includes('.hc:nth-child(5) { grid-column: span 2; }'));
});

test('the path of a gate log is whole and reads left to right in both languages', () => {
  assert.ok(html.includes('<div class="sub log-path">${tx(\'sec.log\')} <bdi class="en" dir="ltr">${esc(c.log)}</bdi></div>'));
  assert.match(html, /\.drawer-body \.log-path \{ display: block; overflow: visible;/, 'not clamped to two lines as other small text');
});

test('the model column of the operations table centres every icon and its header on one axis', () => {
  assert.match(html, /\.ox-who \{ display: flex; align-items: center; justify-content: center; \}/);
  const script = scriptOf(html);
  assert.match(script, /<span class="ox-who">\$\{who\}<\/span>/);
  assert.match(script, /<span class="ox-who">\$\{modelDot\(a\.model\) \|\| hostDot\(a\.host\) \|\| NO_MODEL\}<\/span>/);
  assert.match(script, /<span class="ox-who">\$\{modelDot\(w\.model\) \|\| hostDot\(w\.host\) \|\| NO_MODEL\}<\/span>/);
  assert.match(script, /i === 2 \? ' class="ox-who"'/);
});

// ---- Regression (third report): a click must drop the hand / bulb count at once and always reach /api/request, even when a redraw fails ----
// The real sendAction, withOptimistic and splitWaiting run here against small stand-ins for the DOM and the network.
const clickHarness = ({ renderThrows = false, postStatus = 200, state }) => {
  const code = `${between('/* when:begin */', '/* when:end */')}
    ${between('/* waiting-split:begin */', '/* waiting-split:end */')}
    const optimistic = new Map(); const OPTIMISTIC_DEFER = { defer_decision: 'decisions', defer_user_action: 'userActions', defer_task: 'tasks' };
    ${html.slice(html.indexOf('const withOptimistic = (s) => {'), html.indexOf('const render = (raw) =>'))}
    ${html.slice(html.indexOf('const cardFp = (target) =>'), html.indexOf('const OPTIMISTIC_TYPES = new Set('))}
    ${html.slice(html.indexOf('const OPTIMISTIC_TYPES = new Set('), html.indexOf('// A start request the coordinator already answered'))}
    ({ sendAction, withOptimistic, optimistic, suggestionSettled, splitWaiting })`;
  const posts = []; const counts = []; const toasts = []; const clientIds = [];
  const freshness = () => ({ now: Date.now(), staleAfterMs: 6 * HOUR });
  const ctx = {
    console: { error() {} }, Date, Math, Set, Map, Array, Object, String, Number, JSON, Promise,
    isBusy: () => false, noteFor: () => '', NOTE_MAX: 2000, showToast: (m) => toasts.push(m), tx: (k) => k, errText: String,
    drafts: new Map(), ticked: new Map(), noteDrafts: new Map(), reasonDrafts: new Map(), setDraft: (map, k, v) => (String(v || '').trim() ? map.set(k, v) : map.delete(k)), dropDraft: (map, k) => map.delete(k), sending: new Set(), sendErrors: new Map(), drawnHtml: { clear() {} }, tick() {}, setDock() {},
    askReason: async () => 'reason', lastState: state, rawState: state, CSS: { escape: (x) => x },
    document: { querySelectorAll: () => [] },
    postAction: async ({ clientId, ...body }) => { posts.push(body); clientIds.push(clientId); return { ok: postStatus === 200, status: postStatus, json: async () => ({}) }; },
    setSendError: (target, message) => ctx.sendErrors.set(target, message), clearSendError: (target) => ctx.sendErrors.delete(target),
    isolated: (text) => text, withClientId: (body) => ({ ...body, clientId: `cid-${body.type}-${body.target}` }), clickDone() {}, unsureClicks: new Map(), isAbort: (e) => e?.name === 'AbortError',
  };
  // render: what the page does with a state: the hand counts decisions that are not settled, the bulb counts suggestions that are not.
  ctx.render = (raw) => {
    const s = ctx.withOptimistic(raw);
    const byTarget = new Map(); for (const r of s.requests) if (!byTarget.has(r.target)) byTarget.set(r.target, r);
    const hand = ctx.splitWaiting(s.decisions.filter((d) => !d.deferred), byTarget, freshness()).waiting.length;
    const bulb = s.suggestions.filter((x) => !x.deferred && !ctx.suggestionSettled(x, byTarget.get(x.id), freshness())).length;
    counts.push({ hand, bulb });
    if (renderThrows && counts.length === 1) throw new Error('drawing failed');
  };
  vm.createContext(ctx);
  const api = vm.runInContext(code, ctx);
  Object.assign(ctx, { withOptimistic: api.withOptimistic, suggestionSettled: api.suggestionSettled, splitWaiting: api.splitWaiting });
  const press = (type, target, choice) => api.sendAction({ dataset: { type, target, ...(choice ? { choice } : {}) }, closest: () => null });
  return { press, posts, counts, toasts, ctx, optimistic: api.optimistic, render: () => ctx.render(ctx.rawState) };
};
const oneOpenState = () => ({
  requests: [], decisions: [{ id: 'decision-1', open: true }], userActions: [], tasks: [],
  suggestions: [{ id: 'DRAFT-1', created_date: '2026-11-19T10:00:00Z' }, { id: 'DRAFT-2', created_date: '2026-11-19T10:00:00Z' }],
});

test('a decide click drops the hand count before the coordinator answers, and the POST is sent', async () => {
  const h = clickHarness({ state: oneOpenState() });
  h.render();
  assert.deepEqual(h.counts.at(-1), { hand: 1, bulb: 2 });
  await h.press('decide', 'decision-1', 'accepted');
  assert.equal(h.counts.at(-1).hand, 0, 'settled in the optimistic redraw, no server answer yet');
  assert.equal(JSON.stringify(h.posts), JSON.stringify([{ type: 'decide', target: 'decision-1', choice: 'accepted' }]));
});

test('a click on a card sends back the content fingerprint the server gave that card', async () => {
  const state = { ...oneOpenState(), decisions: [{ id: 'decision-1', open: true, fp: '0123456789abcdef' }], userActions: [{ id: 'step-a', status: 'open', fp: 'aaaaaaaaaaaaaaaa' }],
    suggestions: [{ id: 'DRAFT-1', created_date: '2026-11-19T10:00:00Z', fp: 'bbbbbbbbbbbbbbbb' }] };
  const h = clickHarness({ state });
  await h.press('decide', 'decision-1', 'accepted');
  await h.press('user_done', 'step-a');
  await h.press('accept_suggestion', 'DRAFT-1');
  assert.deepEqual(Array.from(h.posts, (p) => `${p.target}:${p.fp}`), ['decision-1:0123456789abcdef', 'step-a:aaaaaaaaaaaaaaaa', 'DRAFT-1:bbbbbbbbbbbbbbbb']);
  // the note sent alone carries it too, and the server's two refusals have words of their own in both languages
  assert.match(between('const sendNote = async', 'const OPTIMISTIC_TYPES'), /const payload = withFp\(\{ type: 'note', target, comment \}\);/);
  for (const language of i18n.languages) for (const key of ['card changed', 'reload the page', 'pick one option']) assert.ok(i18n.strings[language].errors[key], `${language} ${key}`);
});

test('the click token travels only as the page cookie; after a server restart one HEAD of the page brings the new one', async () => {
  const script = scriptOf(html);
  assert.ok(!/X-Monitor-Token/i.test(script), 'the page never reads or sends the token itself');
  const code = `${html.slice(html.indexOf('const refreshActionToken = async'), html.indexOf('const sending = new Set();'))}
    ${html.slice(html.indexOf('const postAction = async (body) => {'), html.indexOf('// A note sent alone'))}; ({ postAction })`;
  const calls = []; let restarted = true;
  const ctx = { AbortController, setTimeout, clearTimeout, JSON, ACTION_TIMEOUT_MS: 1000,
    fetch: async (url, options = {}) => {
      calls.push(`${options.method || 'GET'} ${url} ${JSON.stringify(options.headers || {})}`);
      if (options.method === 'HEAD') { restarted = false; return { ok: true }; }
      const status = restarted ? 403 : 200;
      const body = restarted ? { error: 'stale token' } : {};
      return { status, ok: status === 200, clone: () => ({ json: async () => body }), json: async () => body };
    } };
  vm.createContext(ctx);
  const { postAction } = vm.runInContext(code, ctx);
  const res = await postAction({ type: 'decide', target: 'decision-1', choice: 'accepted', fp: '0123456789abcdef' });
  assert.equal(res.status, 200);
  assert.deepEqual(calls, [
    'POST /api/action {"Content-Type":"application/json","X-AgentDesk":"1"}',
    'HEAD / {}',
    'POST /api/action {"Content-Type":"application/json","X-AgentDesk":"1"}',
  ]);
});

test('accept and dismiss on a suggestion drop the bulb count at once and send the POST', async () => {
  const h = clickHarness({ state: oneOpenState() });
  await h.press('accept_suggestion', 'DRAFT-1');
  assert.equal(h.counts.at(-1).bulb, 1);
  await h.press('dismiss_suggestion', 'DRAFT-2');
  assert.equal(h.counts.at(-1).bulb, 0);
  assert.deepEqual(Array.from(h.posts, (p) => `${p.type}:${p.target}`), ['accept_suggestion:DRAFT-1', 'dismiss_suggestion:DRAFT-2']);
});

test('a redraw that throws never stops the POST', async () => {
  const h = clickHarness({ state: oneOpenState(), renderThrows: true });
  await assert.doesNotReject(h.press('decide', 'decision-1', 'rejected'));
  assert.equal(h.posts.length, 1, 'the click reached /api/action although the first redraw threw');
  assert.equal(h.posts[0].type, 'decide');
  assert.equal(h.optimistic.has('decision-1'), true, 'and the card stays settled');
});

test('a refused POST takes the click back: the count returns and the owner is told', async () => {
  const h = clickHarness({ state: oneOpenState(), postStatus: 400 });
  await h.press('decide', 'decision-1', 'accepted');
  assert.equal(h.counts.at(-1).hand, 1);
  assert.equal(h.toasts.length, 1);
});

test('the optimistic list covers every click that settles a card, and the redraw is guarded', () => {
  const script = scriptOf(html);
  for (const type of ['decide', 'user_done', 'accept_suggestion', 'dismiss_suggestion']) assert.match(script.slice(script.indexOf('const OPTIMISTIC_TYPES')), new RegExp(`^[^\\n]*'${type}'`), type);
  assert.match(script, /try \{ render\(rawState\); \} catch \(e\) \{ console\.error\('monitor: optimistic redraw failed', e\); \}/);
  assert.match(script, /\$\('ideas-cnt'\)\.textContent = suggestions\.length;/);
});

// ---- tickClocks must never recurse into renderNow, whatever order the rows are in ----
const clockHarness = ({ loose, domOrder, renderNowKeepsDom }) => {
  const code = `let redrawingNow = false;\n${html.slice(html.indexOf('const tickClocks = () => {'), html.indexOf('setInterval(tickClocks, 1000);'))}; tickClocks`;
  let depth = 0, maxDepth = 0, calls = 0;
  const rows = domOrder.map(([key, phase]) => ({ dataset: { key, loosePhase: phase } }));
  const ctx = {
    Date, Number, document: { body: { classList: { contains: () => false } }, querySelectorAll: (sel) => (sel === '#now [data-loose-phase]' ? rows : []) },
    fmtClock: String, paintProgress() {}, bulletFill: () => ({ fill: 0, over: false, beyond: 0 }),
    lastState: { pipeline: { loose, rows: [] } }, loosePhase: (a) => a.phase, gates: null, alertsNow: [], alertsOf: () => [], creditStopNow: () => '', creditLostNow: () => '', keyAcceptedNow: () => false, alertsHidden: [], renderHealth() {},
    problemsNow: () => [],
    renderNow: () => { calls++; depth++; maxDepth = Math.max(maxDepth, depth); if (!renderNowKeepsDom) rows.length = 0; ctx.tickClocks(); depth--; }, // the real renderNow ends with tickClocks()
  };
  vm.createContext(ctx);
  ctx.tickClocks = vm.runInContext(code, ctx);
  return { tick: () => ctx.tickClocks(), stats: () => ({ calls, maxDepth }) };
};

test('tickClocks: rows drawn in another order than the state lists them do not trigger a redraw', () => {
  const loose = [{ id: 'a', phase: 'run' }, { id: 'b', phase: 'handed' }, { id: 'c', phase: 'run' }];
  const h = clockHarness({ loose, domOrder: [['loose:c', 'run'], ['loose:a', 'run'], ['loose:b', 'handed']], renderNowKeepsDom: true });
  h.tick();
  assert.equal(h.stats().calls, 0);
});

test('tickClocks: a real difference redraws once and never recurses, even when the redraw does not fix it', () => {
  const loose = [{ id: 'a', phase: 'run' }, { id: 'b', phase: 'gone' }];
  const h = clockHarness({ loose, domOrder: [['loose:a', 'handed'], ['loose:b', 'run']], renderNowKeepsDom: true }); // renderNow leaves the rows as they are
  assert.doesNotThrow(() => { h.tick(); h.tick(); });
  assert.equal(h.stats().maxDepth, 1);
  assert.equal(h.stats().calls, 2, 'one redraw per tick, not a chain');
});

// The strip is worked out in renderHealth and again by the clock: when the two see different inputs their counts differ, and they call each other for ever.
test('tickClocks: a yes that a stop took does not set it and renderHealth calling each other', () => {
  const start = html.indexOf('const alertsOf = ');
  const shared = start > 0 ? html.slice(start, html.indexOf('const renderHealth = ', start)) : '';
  const drawn = /\n  alertsNow = (.*);\n/.exec(html.slice(html.indexOf('const renderHealth = ')))[1]; // what renderHealth counts, as the page writes it
  const code = `let redrawingNow = false;\n${shared}${html.slice(html.indexOf('const tickClocks = () => {'), html.indexOf('setInterval(tickClocks, 1000);'))}
    const renderHealth = () => { if (++redraws > 3) throw new Error('renderHealth again and again'); const s = lastState, now = Date.now(), rows = [], loose = []; alertsNow = ${drawn}; tickClocks(); };
    renderHealth();`;
  const ctx = {
    document: { body: { classList: { contains: () => false } }, querySelectorAll: () => [] },
    lastState: { pipeline: { loose: [], rows: [] } }, gates: null, alertsNow: [], alertsHidden: [], redraws: 0, computeAlerts: opsLogic.computeAlerts, fmtClock: String, paintProgress() {}, bulletFill: () => ({ fill: 0, over: false, beyond: 0 }),
    problemsNow: () => [], creditStopNow: () => '', creditLostNow: () => new Date().toISOString(), keyAcceptedNow: () => false,
  };
  vm.runInNewContext(code, ctx);
  assert.deepEqual(Array.from(ctx.alertsNow, (alert) => alert.kind), ['creditLost']);
  assert.equal(ctx.redraws, 1);
});

test('the count of merged-but-not-deployed commits lives only in the deploy cell, not also in a header chip', () => {
  assert.ok(!html.includes('id="pending-box"') && !html.includes('pending-count') && !html.includes('pending-chip'), 'no second pending counter in the header');
  assert.match(html, /const release = cell\(hasDeploy\(s\) \? 'shipped-sec' : '', 'rocket'[\s\S]*?pend\.length/, 'the deploy cell shows the pending count');
});

test('header row 2 order (DOM): list, archive, search, ideas — so search sits between ideas and archive', () => {
  const at = (id) => html.indexOf(`id="${id}"`);
  assert.ok(at('all-tasks-box') < at('archive-box') && at('archive-box') < at('search-box') && at('search-box') < at('ideas-btn'));
});

test('the where chip picks the OS logo by the server\'s platform: darwin, linux and win32 differ; anything else keeps the Apple glyph', () => {
  const { icons, names, pick } = vm.runInNewContext(`${between('/* where-icon:begin */', '/* where-icon:end */')}; ({ icons: WHERE_OS_ICONS, names: WHERE_OS_NAMES, pick: pickWhereOs })`);
  assert.equal(pick('linux'), 'linux');
  assert.equal(pick('win32'), 'win32');
  assert.equal(pick('darwin'), 'darwin');
  for (const other of ['freebsd', '', undefined, 'constructor', '__proto__']) assert.equal(pick(other), 'darwin');
  assert.equal(new Set(Object.values(icons)).size, 3, 'three different logos');
  for (const d of Object.values(icons)) assert.equal(/^[Mm][\d\s.,a-zA-Z-]+$/.test(d), true, 'one plain line path, no fill');
  // the header icons are one set: every variant of the machine logo, the cloud and the wifi share size and stroke; dim until in use
  assert.match(html, /\.spill\.where svg \{ width: 16px; height: 16px; stroke-width: 1\.9; fill: none; color: var\(--muted\); opacity: \.4; \}/);
  assert.match(html, /\.spill\.where svg \{ width: 15px; height: 15px; \}/, 'the compact bar sizes all three alike');
  assert.equal(/<path id="w-local-path"[^>]*(fill|stroke)/.test(html), false, 'the logo path carries no fill or stroke of its own: it takes the set\'s');
  const lit = /\n  (\.where:is[^{\n]*\.w-local svg,[^{\n]*\.w-model svg, \.where \.wnet:not\(\.off\) svg) \{ ([^}]*)\}/.exec(html);
  assert.ok(lit, 'one rule lights all three');
  assert.match(lit[2], /color: var\(--blue\);.*opacity: 1;/, 'lit by strength as well as colour');
  assert.match(html, /\.w-local path:not\(\[data-os="linux"\]\),[^{\n]*\.w-model path \{ fill: color-mix/, 'the closed shapes are filled when lit');
  assert.match(html, /\.where \.wnet\.slow svg \{ color: var\(--amber\); \} \.where \.wnet\.down svg \{ color: var\(--red\); \}/, 'amber and red only for a real warning');
  assert.deepEqual(Object.keys(names), Object.keys(icons));
  assert.match(html, /<path id="w-local-path"/, 'the page has the one path the pick rewrites');
});

test('a failed gate\'s test list folds: newest failed gate open, older ones closed, the owner\'s choice kept per gate', () => {
  const src = 'let newestFailKey' + between('let newestFailKey', "document.addEventListener('click'");
  const saved = new Map();
  const esc = (v) => String(v);
  const ctx = {
    store: { get: (k) => (saved.has(k) ? saved.get(k) : null), set: (k, v) => saved.set(k, v) },
    tx: (k, v) => (k === 'fails.title' ? `T${v.n}` : k), txn: () => '', esc, ico: () => '<svg></svg>',
  };
  const api = vm.runInNewContext(`${src}; ({ failsBlock, failsKey, set: (k) => { newestFailKey = k; } })`, ctx);
  const failures = [{ name: 'a', label: 'L' }];
  const g = { id: 'MAIN', finishedAt: '2026-11-28T17:18:00Z' };
  const key = api.failsKey(g);
  api.set(key);
  let html1 = api.failsBlock(failures, 3, key);
  assert.match(html1, /class="fails"/);
  assert.match(html1, /aria-expanded="true"/);
  assert.match(html1, /title="fails\.fold"/);
  assert.doesNotMatch(html1, /aria-label/, 'the visible text is the button\'s name');
  api.set('other');
  const closed = api.failsBlock(failures, 3, key);
  assert.match(closed, /class="fails closed"/);
  assert.match(closed, /aria-expanded="false"/);
  assert.match(closed, /title="fails\.unfold"/);
  saved.set(`gate-fails:${key}`, '1');
  assert.match(api.failsBlock(failures, 3, key), /class="fails"/, 'the saved choice beats the default');
  saved.clear();
  api.set('other'); // a stale gate is never the newest
  const old = api.failsBlock(failures, 3, key, true);
  assert.match(old, /class="fails closed stale"/, 'a stale failed gate starts folded and grey');
  assert.match(old, /fails\.stale/);
  assert.doesNotMatch(api.failsBlock(failures, 3), /data-fails/, 'a running gate has no fold');
  assert.match(html, /\.fails\.closed ul/);
  assert.match(html, /@media \(prefers-reduced-motion: reduce\) \{ \.fails h5 \.ft svg/);
});

test('the fold button keeps focus across a table re-draw, and choices of gates that left the list are dropped', () => {
  const draw = between('const renderTests = () => {', 'const more = $(\'gates-more\');');
  assert.ok(draw.indexOf('focusedFold = document.activeElement?.dataset?.fails') < draw.indexOf("setHtml('tests'"), 'focus is read before the rebuild');
  assert.match(draw, /querySelector\(`\[data-fails="\$\{CSS\.escape\(focusedFold\)\}"\]`\)\?\.focus\(\)/, 'and given back after it');
  const items = new Map([['gate-fails:A:1', '1'], ['gate-fails:B:2', '0'], ['other', 'x']]);
  const localStorage = { get length() { return items.size; }, key: (i) => [...items.keys()][i], removeItem: (k) => items.delete(k) };
  const src = 'const failsKey = (g) => `${g.id}:${g.finishedAt}`;' + 'const pruneFailsChoices = ' + between('const pruneFailsChoices = ', 'document.addEventListener(\'click\'');
  vm.runInNewContext(`${src}; pruneFailsChoices()`, { localStorage, gates: { recent: [{ id: 'A', finishedAt: '1' }] } });
  assert.deepEqual([...items.keys()], ['gate-fails:A:1', 'other']);
});

// ---- Visual details: tabs, the over-time line, the Agents tab ----
test('tabs: in the header the three names show from 760px; under it the inactive tabs keep their icon only', () => {
  const css = html.slice(html.indexOf('<style'), html.indexOf('</style>'));
  const block = (query) => { const at = css.indexOf(`@media (${query}) {`); assert.ok(at > 0, query); let depth = 0; for (let i = css.indexOf('{', at); i < css.length; i += 1) { if (css[i] === '{') depth += 1; if (css[i] === '}' && --depth === 0) return css.slice(at, i + 1); } return ''; };
  assert.match(block('max-width: 399px'), /\.tabs button:not\(\.on\) > span \{ display: none; \}/);
  assert.match(block('max-width: 759px'), /\.hrow\.one \.tabs button:not\(\.on\) > span \{ display: none; \}/, 'the one-row header needs the room sooner');
  assert.equal(css.split('.tabs button:not(.on) > span { display: none; }').length, 3, 'these two places only, not at 480px');
  assert.match(css, /#all-tasks-box \.num \{ display: none; \}/, 'the rest of the narrow layout is unchanged');
});

test('top area: side agents raise no over-time banner, the tasks over time are ONE calm line, the header still counts each', () => {
  const late = (id, ratio) => ({ level: 'warn', kind: 'late', id, name: id, ratio, go: 'now-sec' });
  const alerts = [{ level: 'bad', kind: 'gateFailed', id: 'MAIN' }, { level: 'warn', kind: 'load', load: 11.1 }, late('TASK-755', 2.4), late('TASK-757', 2.4), late('TASK-759', 9.9)];
  const strip = pane.stripAlerts(alerts);
  assert.deepEqual(Array.from(strip, (alert) => alert.kind), ['gateFailed', 'load', 'lateSum'], 'the late tasks are one line in place of the first');
  assert.deepEqual(plain(strip[2].items), [{ id: 'TASK-755', name: 'TASK-755', ratio: 2.4 }, { id: 'TASK-757', name: 'TASK-757', ratio: 2.4 }, { id: 'TASK-759', name: 'TASK-759', ratio: 9.9 }]);
  assert.equal(strip[2].go, 'now-sec');
  assert.deepEqual(Array.from(pane.stripAlerts([late('TASK-1', 3)]), (alert) => alert.kind), ['late'], 'one task alone keeps its own line');
  assert.equal(opsLogic.verdictOf(alerts), 'bad');

  const at = (minutesAgo) => new Date(NOW - minutesAgo * MIN).toISOString();
  const side = computeAlertsOf({ now: NOW, timing, lanes, loose: [{ id: 'fable-review', note: 'مراجعة', role: 'reviewer', model: 'sonnet', startedAt: at(120), status: 'working', live: true }] });
  assert.deepEqual(side, [], 'a two-hour side review is not "late" against a two-minute median');

  const render = vm.runInNewContext(`${html.slice(html.indexOf('const ALERT_ICON = '), html.indexOf('const VERDICT_ICON = '))}; alertLineHtml`, {
    esc: escHtml, ico: (name) => `<svg data-icon="${name}"></svg>`, OPS: { view: 'عرض' }, alertText: () => 'x', tx: (key, vars) => i18n.translate('ar', key, vars),
  });
  const line = render(strip[2]);
  assert.equal(line, '<button type="button" class="al info sum" data-jump="now-sec" data-key="alert:lateSum" title="تجاوز المدة: TASK-755 ×2.4 · TASK-757 ×2.4 · TASK-759 ×9.9"><svg data-icon="timer"></svg><span class="t" dir="auto">تجاوز المدة: <span class="en">TASK-755</span> <b class="num">×2.4</b> · <span class="en">TASK-757</span> <b class="num">×2.4</b> · <span class="en">TASK-759</span> <b class="num">×9.9</b></span></button>');
  assert.match(render({ level: 'bad', kind: 'gateFailed', id: 'MAIN', go: 'tests-sec' }), /^<button type="button" class="al bad" data-jump="tests-sec"/, 'the other lines are drawn as before');
  assert.match(html, /\.al\.sum \{ color: var\(--muted\); \} \.al\.sum > svg \{ color: var\(--muted\); \}/, 'no amber on the one line');
  assert.match(scriptOf(html), /keepingFocus\(\$\(`alerts-\$\{level\}`\), \(\) => setHtml\(`alerts-\$\{level\}`, stripNow\.filter\(\(alert\) => alert\.level === level\)\.map\(alertLineHtml\)\.join\(''\)\)\);/);
});
const computeAlertsOf = (args) => Array.from(opsLogic.computeAlerts(args), (alert) => alert.kind);

test('Agents tab: «اكتملت مؤخرا» opens at first, and line icons replace the emoji of the tab', () => {
  const { emojiIcon } = vm.runInNewContext(`${between('/* emoji-icon:begin */', '/* emoji-icon:end */')}; ({ emojiIcon })`, { esc: escHtml, ico: (name) => `<svg data-icon="${name}"></svg>`, String });
  assert.equal(emojiIcon(i18n.translate('ar', 'workers.finished', { n: 13 })), '<span class="eic ok"><svg data-icon="circleCheck"></svg></span>انتهوا (13)');
  assert.equal(emojiIcon('❌ فشل الفحص'), '<span class="eic bad"><svg data-icon="circleX"></svg></span>فشل الفحص');
  assert.equal(emojiIcon('⏳ بانتظار الفحص'), '<span class="eic wait"><svg data-icon="hourglass"></svg></span>بانتظار الفحص');
  assert.equal(emojiIcon('🔄 قيد التنفيذ'), '<span class="eic run"><svg data-icon="refresh"></svg></span>قيد التنفيذ');
  assert.equal(emojiIcon('↩️ <b>x</b>'), '&lt;b&gt;x&lt;/b&gt;', 'an emoji with no icon is dropped, and the text is escaped');
  const script = scriptOf(html);
  assert.equal(script.includes('· 🌿'), false, 'the branch name has the branch line icon');
  assert.match(script, /<span class="eic muted">\$\{ico\('branch'\)\}<\/span><span class="en">\$\{esc\(w\.worktrees\.join\(', '\)\)\}<\/span>/);
  assert.match(script, /<summary>\$\{emojiIcon\(tx\('workers\.finished', \{ n: oldFinished\.length \}\)\)\}<\/summary>/);
  assert.match(script, /return `<span class="tag" style="border-color:\$\{color\}">\$\{emojiIcon\(label\)\}<\/span>`;/, 'the merge state of a finished task');
  assert.match(script, /REQ_STATUS\[r\.status\] \? emojiIcon\(REQ_STATUS\[r\.status\]\) : esc\(r\.status\)/, 'the request state of a row');
  for (const name of ['circleX', 'refresh']) assert.match(script, new RegExp(`\\n  ${name}: '<`), `${name} is in the icon set`);
  assert.match(script, /const FOLDS_CLOSED_AT_FIRST = \['usage'\];/);
});

// ---- The owner's clicks are never lost or miscounted ----
test('a card the server marks ownerSettled stays settled with no request in the page\'s list; the counts are the server\'s with the optimistic click on top', () => {
  const { optimistic, withOptimistic } = optimisticLogic;
  const freshness = { now: NOW, staleAfterMs: 6 * HOUR };
  const split = vm.runInNewContext(`${between('/* waiting-split:begin */', '/* waiting-split:end */')}; ({ splitWaiting, suggestionSettledNow })`);
  const cards = [{ id: 'renew-cert', ownerSettled: true }, { id: 'open-port', ownerSettled: false }, { id: 'decision-9', ownerSettled: false }];
  // 35 closed requests: the page receives only the newest 30, none of them for these cards
  const requests = new Map(Array.from({ length: 30 }, (_x, i) => [`TASK-${900 + i}`, { type: 'start_task', status: 'rejected' }]));
  const { waiting, inProgress } = split.splitWaiting(cards, requests, freshness);
  assert.deepEqual([Array.from(waiting, (c) => c.id), Array.from(inProgress, (c) => c.id)], [['open-port', 'decision-9'], ['renew-cert']]);
  // the server's "false" wins over a stray old request too
  assert.equal(split.splitWaiting([{ id: 'x', ownerSettled: false }], new Map([['x', { type: 'decide', status: 'done' }]]), freshness).waiting.length, 1);
  assert.equal(split.suggestionSettledNow({ id: 'DRAFT-1', ownerSettled: true }, undefined, freshness), true);

  const { ownerCounts } = vm.runInNewContext(`${between('/* owner-count:begin */', '/* owner-count:end */')}; ({ ownerCounts })`);
  const raw = { ownerWaiting: { count: 2, ideas: 1, ids: ['decision-9', 'open-port'], ideaIds: ['DRAFT-1'] }, decisions: [{ id: 'decision-9', open: true, ownerSettled: false }], userActions: cards.slice(0, 2), tasks: [], suggestions: [{ id: 'DRAFT-1', ownerSettled: false }], requests: [] };
  assert.deepEqual({ ...ownerCounts(raw, raw, { count: 7, ideas: 7 }) }, { count: 2, ideas: 1 }, 'the server\'s numbers, not the page\'s own');
  optimistic.set('decision-9', { type: 'decide', choice: 'accepted', at: Date.now() });
  optimistic.set('DRAFT-1', { type: 'dismiss_suggestion', at: Date.now() });
  const shown = withOptimistic(raw);
  assert.equal(shown.decisions[0].ownerSettled, true, 'the click settles the card here before the server has it');
  assert.deepEqual({ ...ownerCounts(raw, shown, { count: 7, ideas: 7 }) }, { count: 1, ideas: 0 });
  optimistic.clear();
  assert.deepEqual({ ...ownerCounts({ decisions: [] }, {}, { count: 3, ideas: 2 }) }, { count: 3, ideas: 2 }, 'no server numbers (older server): the page\'s own');
});

test('the lists with buttons are redrawn only when their markup changed, so a press that spans a redraw stays on its row', () => {
  const script = scriptOf(html);
  for (const id of ['decisions', 'ideas', 'todo', 'drawer-acts', 'tests']) {
    assert.match(script, new RegExp(`setHtml\\('${id}'`), `#${id} uses setHtml`);
    assert.doesNotMatch(script, new RegExp(`\\$\\('${id}'\\)\\.innerHTML =`), `#${id} is never rebuilt by hand`);
  }
  // a press starts on a row, a redraw with the same state runs, the press ends: the row under the pointer is the same element
  let writes = 0;
  const rows = [];
  const box = { get firstChild() { return rows[0] || null; }, set innerHTML(value) { writes++; rows.length = 0; rows.push({ html: value }); } };
  const { setHtml } = vm.runInNewContext(`const $ = () => box; ${html.slice(html.indexOf('const drawnHtml = new Map();'), html.indexOf('// The health strip is patched cell by cell'))}; ({ setHtml })`, { box });
  setHtml('steps', '<div class="row">a</div>');
  const pressed = box.firstChild;
  setHtml('steps', '<div class="row">a</div>'); // the 5 s redraw during the press
  assert.equal(box.firstChild, pressed);
  assert.equal(writes, 1);
  setHtml('steps', '<div class="row">b</div>');
  assert.equal(writes, 2, 'a real change is drawn');
});

// The real postAction, sendAction, withOptimistic and settleUnsure against a server that never answers (fetch waits for the abort).
const abortHarness = () => {
  const code = `${between('/* waiting-split:begin */', '/* waiting-split:end */')}
    const optimistic = new Map(); const OPTIMISTIC_DEFER = { defer_decision: 'decisions', defer_user_action: 'userActions', defer_task: 'tasks' };
    ${html.slice(html.indexOf('const clickIds = new Map();'), html.indexOf('// A click the server has not answered in this time is given up'))}
    ${html.slice(html.indexOf('const withOptimistic = (s) => {'), html.indexOf('const render = (raw) =>'))}
    ${html.slice(html.indexOf('const postAction = async (body) => {'), html.indexOf('// A note sent alone'))}
    ${html.slice(html.indexOf('const cardFp = (target) =>'), html.indexOf('const OPTIMISTIC_TYPES = new Set('))}
    ${html.slice(html.indexOf('const OPTIMISTIC_TYPES = new Set('), html.indexOf('// A start request the coordinator already answered'))}
    ({ sendAction, withOptimistic, optimistic, splitWaiting, settleUnsure, unsureClicks, clickIds })`;
  const toasts = []; const hands = []; const sent = []; let aborted = 0; let ticks = 0;
  const state = oneOpenState();
  const ctx = {
    console: { error() {} }, Date, Math, Set, Map, Array, Object, String, Number, JSON, Promise, AbortController, setTimeout, clearTimeout, globalThis: {},
    ACTION_TIMEOUT_MS: 60, actionToken: 't', refreshActionToken: async () => false,
    // the server takes the request and never answers; only the abort ends the wait
    fetch: (_url, { body, signal }) => { sent.push(JSON.parse(body)); return new Promise((_resolve, reject) => signal.addEventListener('abort', () => { aborted++; reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); })); },
    isBusy: () => false, noteFor: () => '', NOTE_MAX: 2000, showToast: (m) => toasts.push(m), tx: (k, v) => (v ? `${k}:${v.error}` : k), errText: String,
    drafts: new Map(), ticked: new Map(), noteDrafts: new Map(), reasonDrafts: new Map(), setDraft() {}, dropDraft() {}, sending: new Set(), sendErrors: new Map(), drawnHtml: { clear() {} }, tick: () => { ticks++; }, setDock() {},
    setSendError: (target, message) => ctx.sendErrors.set(target, message), clearSendError: (target) => ctx.sendErrors.delete(target),
    askReason: async () => 'reason', lastState: state, rawState: state, CSS: { escape: (x) => x }, document: { querySelectorAll: () => [] },
  };
  ctx.render = (raw) => { const s = ctx.api.withOptimistic(raw); const byTarget = new Map(); for (const r of s.requests) if (!byTarget.has(r.target)) byTarget.set(r.target, r); hands.push(ctx.api.splitWaiting(s.decisions, byTarget, { now: Date.now(), staleAfterMs: 6 * HOUR }).waiting.length); };
  vm.createContext(ctx);
  ctx.api = vm.runInContext(code, ctx);
  const press = () => ctx.api.sendAction({ dataset: { type: 'decide', target: 'decision-1', choice: 'accepted' }, closest: () => null });
  return { ctx, api: ctx.api, press, toasts, hands, sent, state, aborted: () => aborted, ticks: () => ticks };
};

test('a POST with no answer is given up after ACTION_TIMEOUT_MS; it stays sent while the next state is checked, and a retry reuses its clientId', async () => {
  assert.match(scriptOf(html), /const ACTION_TIMEOUT_MS = 15000;/);
  const h = abortHarness();
  const started = Date.now();
  await h.press();
  assert.ok(Date.now() - started < 10000, 'the wait ends, long before those 15 seconds');
  assert.equal(h.aborted(), 1);
  assert.deepEqual(h.toasts, ['send.checking'], '"no answer yet, checking", not "the server is not answering"');
  assert.deepEqual(h.hands, [0], 'not rolled back at once');
  assert.equal(h.ctx.sendErrors.size, 0, 'no error line');
  assert.ok(h.ticks() >= 1, 'the state is looked at again at once');
  assert.equal(h.api.unsureClicks.has('decision-1'), true);
  assert.equal(h.ctx.sending.size, 0, 'the buttons work again');
  // the owner clicks again: the same clientId, so the server can answer with the request it already has
  await h.press();
  assert.equal(h.sent.length, 2);
  assert.equal(h.sent[0].clientId, h.sent[1].clientId);
  assert.match(h.sent[0].clientId, /^[\w-]{8,64}$/);
  // the next state has the request (made after the click): it arrived; it stays sent, nothing to tell
  const arrived = { ...h.state, requests: [{ id: 'r1', type: 'decide', target: 'decision-1', status: 'pending', createdAt: new Date().toISOString() }] };
  h.api.settleUnsure(arrived);
  assert.equal(h.api.unsureClicks.size, 0);
  assert.equal(h.api.clickIds.size, 0, 'its clientId is done with');
  assert.equal(h.ctx.sendErrors.size, 0);
  assert.deepEqual(h.toasts, ['send.checking', 'send.checking'], 'one "checking" per give-up, never an error');
});

test('a clientId is reused for the same click only within 5 minutes; a much later click gets a fresh one', () => {
  const page = vm.runInNewContext(`${html.slice(html.indexOf('const clickIds = new Map();'), html.indexOf('// A click the server has not answered in this time is given up'))}; ({ withClientId, clickDone, clickIds })`, { globalThis: {}, Date, Math, JSON, Map });
  const click = { type: 'note', target: 'decision-1', comment: 'x' };
  const now = Date.now();
  const first = page.withClientId(click, now).clientId;
  assert.equal(page.withClientId(click, now + 4 * 60000).clientId, first, 'a retry within 5 minutes');
  assert.notEqual(page.withClientId({ ...click, comment: 'y' }, now).clientId, first, 'another click');
  const later = page.withClientId(click, now + 6 * 60000).clientId;
  assert.notEqual(later, first, 'six minutes later: a new click');
  assert.equal(page.clickIds.size, 1, 'expired ids are dropped');
  page.clickDone(click);
  assert.equal(page.clickIds.size, 0);
});

test('a click given up on that no state shows within UNSURE_MS is taken back: the card returns and the owner is told', async () => {
  const h = abortHarness();
  await h.press();
  h.api.settleUnsure(h.state); // nothing yet: still checking
  assert.equal(h.api.unsureClicks.size, 1);
  const old = { ...h.state, requests: [{ id: 'r0', type: 'decide', target: 'decision-1', status: 'done', createdAt: new Date(Date.now() - HOUR).toISOString() }] };
  h.api.settleUnsure(old, Date.now() + 11000); // only an old request for the card: not this click
  assert.equal(h.api.unsureClicks.size, 0);
  assert.equal(h.api.optimistic.size, 0, 'rolled back');
  assert.deepEqual(h.toasts, ['send.checking', 'send.fail:send.noServer']);
  assert.equal(h.ctx.sendErrors.get('decision-1'), 'send.fail:send.noServer');
});

test('an error line goes once a real request for its card shows up; the request it already had does not clear it', () => {
  const code = `let requestsByTarget = new Map(); ${html.slice(html.indexOf('const sendErrors = new Map();'), html.indexOf('};', html.indexOf('const clearAnsweredErrors = () => {')) + 2)}
    ({ sendErrors, setSendError, clearAnsweredErrors, set: (m) => { requestsByTarget = m; } })`;
  const page = vm.runInNewContext(code, { Map });
  page.set(new Map([['decision-1', { id: 'old', type: 'decide' }]]));
  page.setSendError('decision-1', 'busy');
  page.clearAnsweredErrors();
  assert.equal(page.sendErrors.has('decision-1'), true, 'the same request as when the error came');
  page.set(new Map([['decision-1', { id: 'opt-decision-1', optimistic: true }]]));
  page.clearAnsweredErrors();
  assert.equal(page.sendErrors.has('decision-1'), true, 'a stand-in is not a real request');
  page.set(new Map([['decision-1', { id: 'new', type: 'decide' }]]));
  page.clearAnsweredErrors();
  assert.equal(page.sendErrors.has('decision-1'), false);
});

test('the reason typed in the cancel / skip / dismiss dialog is kept when the send fails and offered again; "type your answer first" goes once he types', async () => {
  const asked = [];
  const h = clickHarness({ state: { ...oneOpenState(), tasks: [{ id: 'TASK-5', status: 'To Do' }] }, postStatus: 500 });
  h.ctx.askReason = async ({ value }) => { asked.push(value); return 'لا حاجة لها'; };
  await h.press('cancel_task', 'TASK-5');
  assert.equal(h.ctx.reasonDrafts.get('TASK-5'), 'لا حاجة لها', 'kept after the failed send');
  await h.press('cancel_task', 'TASK-5');
  assert.deepEqual(asked, [undefined, 'لا حاجة لها'], 'the second dialog starts with it');
  const script = scriptOf(html);
  assert.match(script, /const askReason = \(\{ title, message, value = '' \}\) =>/);
  assert.match(script, /ta\.value = value;/);
  assert.match(script, /if \(sendErrors\.get\(target\) === tx\('err\.answerFirst'\) && e\.target\.value\.trim\(\)\) \{\n    clearSendError\(target\);/);
  assert.match(script, /dropDraft\(reasonDrafts, target\)/, 'a sent reason is dropped');
});

test('refused clicks are told in the page\'s language, also a plain 403, 413 or 415', () => {
  const errText = vm.runInNewContext(`${html.slice(html.indexOf('const errText = (e, status) => {'), html.indexOf('};', html.indexOf('const errText = (e, status) => {')) + 2)}; errText`, { tx: (key, vars) => i18n.translate('ar', key, vars) });
  const arabic = /^[؀-ۿ\s«»،.0-9]+$/;
  for (const [error, status] of [['body too large', 413], [undefined, 413], ['', 403], ['content-type must be application/json', 415], [undefined, 415], ['forbidden', 403], ['comment must be up to 2000 chars', 400]]) {
    const text = errText(error, status);
    assert.match(text, arabic, `${error} / ${status}: ${text}`);
  }
  assert.equal(errText('body too large', 413), 'النص طويل جدا');
});

const draftsHarness = (storage, lastState) => vm.runInNewContext(`${between('/* drafts-store:begin */', '/* drafts-store:end */')}; ({ drafts, noteDrafts, reasonDrafts, setDraft, dropDraft, hasDrafts, pruneDrafts, draftMeta })`,
  { drafts: new Map(), ticked: new Map(), noteDrafts: new Map(), reasonDrafts: new Map(), sessionStorage: storage, lastState, JSON, Array, Object, String, Number, Date });
const memoryStorage = () => { const store = new Map(); return { store, getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) }; };
const draftState = (over = {}) => ({ decisions: [{ id: 'decision-1', open: true, date: '2026-11-29' }], userActions: [{ id: 'cf-login', createdAt: '2026-11-29T10:00:00Z' }], tasks: [{ id: 'TASK-5', status: 'To Do', created_date: '2026-11-28' }], suggestions: [], ...over });

test('drafts of answers, notes and reasons survive a reload in sessionStorage as { value, at }; an empty draft is dropped and never blocks the reload', () => {
  const storage = memoryStorage();
  const page = draftsHarness(storage, draftState());
  assert.equal(page.hasDrafts(), false);
  page.setDraft(page.noteDrafts, 'decision-1', 'نص لم يرسل');
  assert.equal(page.hasDrafts(), true, 'a note draft blocks the reload too, not only an answer');
  page.setDraft(page.drafts, 'cf-login', '   ');
  assert.equal(page.drafts.has('cf-login'), false, 'an empty draft is dropped');
  page.setDraft(page.reasonDrafts, 'TASK-5', 'سبب');
  const stored = JSON.parse(storage.store.get('agentdesk.drafts'));
  assert.equal(stored.notes[0][1].value, 'نص لم يرسل');
  assert.equal(typeof stored.notes[0][1].at, 'number');
  assert.equal(stored.notes[0][1].stamp, '2026-11-29');
  const after = draftsHarness(storage, null); // the reload
  assert.equal(JSON.stringify([[...after.noteDrafts], [...after.reasonDrafts], after.drafts.size]), JSON.stringify([[['decision-1', 'نص لم يرسل']], [['TASK-5', 'سبب']], 0]));
  after.setDraft(after.noteDrafts, 'decision-1', '');
  after.dropDraft(after.reasonDrafts, 'TASK-5');
  assert.equal(after.hasDrafts(), false, 'cleared: the reload may go ahead');
  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  const blocked = draftsHarness(broken, draftState());
  assert.doesNotThrow(() => blocked.setDraft(blocked.drafts, 'cf-login', 'y'));
  assert.equal(blocked.hasDrafts(), true, 'without storage the drafts still live in the page');
  assert.match(scriptOf(html), /dockOpen \|\| gearOpen \|\| reportOpen \|\| helpOpen\(\) \|\| hasDrafts\(\) \|\| sending\.size/);
  assert.match(scriptOf(html), /settleUnsure\(raw\); pruneDrafts\(raw\);/, 'pruned on every new state');
});

test('drafts are pruned against the open cards, expire after a day, and a reused id never gets the old card\'s text', () => {
  const storage = memoryStorage();
  const page = draftsHarness(storage, draftState());
  page.setDraft(page.noteDrafts, 'decision-1', 'لقرار قديم');
  page.setDraft(page.drafts, 'cf-login', 'رد');
  page.setDraft(page.reasonDrafts, 'TASK-5', 'سبب');
  // decision-1 was closed and TASK-5 is done: their drafts go; the open step keeps its answer
  page.pruneDrafts(draftState({ decisions: [{ id: 'decision-1', open: false, date: '2026-11-29' }], tasks: [{ id: 'TASK-5', status: 'Done', created_date: '2026-11-28' }] }));
  assert.equal(JSON.stringify([page.noteDrafts.size, page.reasonDrafts.size, [...page.drafts]]), JSON.stringify([0, 0, [['cf-login', 'رد']]]));
  // a new card under the same id (another creation stamp): the old text is not offered for it, also after a reload
  page.setDraft(page.reasonDrafts, 'TASK-5', 'سبب'); // lastState still has the first TASK-5 (2026-11-28)
  const reloaded = draftsHarness(storage, null);
  reloaded.pruneDrafts(draftState({ tasks: [{ id: 'TASK-5', status: 'To Do', created_date: '2026-11-29T12:00:00Z' }] }));
  assert.equal(reloaded.reasonDrafts.has('TASK-5'), false, 'a reused id starts empty');
  assert.equal(reloaded.drafts.get('cf-login'), 'رد');
  // a day later: gone, and not restored from storage either
  reloaded.pruneDrafts(draftState(), Date.now() + 25 * HOUR);
  assert.equal(reloaded.hasDrafts(), false);
  const old = memoryStorage();
  old.setItem('agentdesk.drafts', JSON.stringify({ answers: [['cf-login', { value: 'قديم', at: Date.now() - 25 * HOUR, stamp: '' }]], notes: [['decision-1', 'a plain string from 0.2.9']] }));
  assert.equal(draftsHarness(old, null).hasDrafts(), false);
});

test('a state file that does not parse is an alert of the health strip, worded in the page\'s language', () => {
  const { computeAlerts, verdictOf } = opsLogic;
  const alerts = computeAlerts({ now: NOW, stateWarnings: [{ kind: 'stateFile', name: 'agents.json', from: 'prev' }, { kind: 'stateFile', name: 'checks.json', from: 'none' }] });
  assert.deepEqual(Array.from(alerts, (a) => `${a.level}:${a.kind}:${a.id}`), ['bad:stateFile:checks.json', 'warn:stateFile:agents.json']);
  assert.equal(verdictOf(alerts), 'bad');
  assert.match(i18n.translate('ar', 'alert.stateFile', { name: 'agents.json' }), /agents\.json/);
  assert.match(scriptOf(html), /alert\.kind === 'stateFile' \? \(alert\.from === 'none' \? tx\('alert\.stateFileEmpty'/);
});

test('tasks that cannot be read, a backlog elsewhere and a git with no answer are alerts of the health strip', () => {
  const alerts = opsLogic.computeAlerts({ now: NOW, stateWarnings: [{ kind: 'git', name: 'owner' }, { kind: 'backlogRead', name: 'backlog/tasks', files: 0 }, { kind: 'backlogElsewhere', name: '.backlog', expected: 'backlog' }] });
  assert.deepEqual(Array.from(alerts, (a) => `${a.level}:${a.kind}`), ['bad:backlogRead', 'bad:backlogElsewhere', 'warn:git']);
  for (const key of ['alert.backlogFolder', 'alert.backlogFiles', 'alert.backlogElsewhere', 'alert.git.missing', 'alert.git.owner', 'alert.git.failed']) {
    for (const language of i18n.languages) assert.notEqual(i18n.translate(language, key, { name: 'x', n: 2, expected: 'y' }), key);
  }
});

test('the usage cell counts tokens without cache reads, and says the number, the date and that it is this project', () => {
  const netTokens = vm.runInNewContext(`${between('/* net-tokens:begin */', '/* net-tokens:end */')}; netTokens`);
  const counts = { input: 1000, output: 2000, cacheWrite: 3000, cacheRead: 459000, total: 465000 };
  assert.equal(netTokens(counts), 6000);
  assert.equal(netTokens(undefined), 0);
  for (const lang of i18n.languages) {
    const tip = i18n.translate(lang, 'ops.usageTip', { n: '6,000', date: '19/11/2026' });
    for (const said of ['6,000', '19/11/2026']) assert.ok(tip.includes(said), `${lang} tip has ${said}`);
  }
  assert.match(i18n.translate('ar', 'ops.usageTip', {}), /هذا المشروع وحده.*بدون قراءة الـ cache/);
  assert.match(i18n.translate('en', 'ops.usageTip', {}), /this project only.*cache reads not counted/);
});

test('a line cut to one row keeps its text\'s own direction, so the cut falls on its end', () => {
  const lineDirIn = (rtl) => vm.runInNewContext(`${between('/* line-dir:begin */', '/* line-dir:end */')}; lineDir`, { RTL: rtl });
  const arabic = lineDirIn(true); const english = lineDirIn(false);
  assert.equal(arabic('Existing work found: 1 branch'), ' data-line dir="ltr"');
  assert.equal(english('عمل قائم: فرع واحد'), ' data-line dir="rtl"');
  for (const text of ['تصفية الأقسام', 'TASK-41: تصفية الأقسام تعمل', 'main نجح فحصه', 'TASK-41 نشرت', '4:52', '']) assert.equal(arabic(text), '', `${text}: the page's own direction`);
  for (const text of ['TASK-41 is deployed', '4:52', '']) assert.equal(english(text), '', text);
  assert.match(html, /:root\[dir="rtl"\] \[data-line\] \{ text-align: right; \}/, 'it still starts at the page\'s start edge');
});

test('fold arrows: one character and one rule, closed in the reading direction and open downwards', () => {
  assert.doesNotMatch(html, /content: '‹'/, 'the browser mirrors the character on a right-to-left page');
  assert.match(html, /\[dir="ltr"\] \.fold\.collapsed > h2::before \{ transform: rotate\(-90deg\); \}/);
  assert.match(html, /\n {2}\.folded \.rem-chev \{ transform: rotate\(-90deg\); \}\n {2}\[dir="rtl"\] \.folded \.rem-chev \{ transform: rotate\(90deg\); \}/);
  assert.doesNotMatch(html, /\.rem-chev \{ transform: rotate\(180deg\)/);
});

test('a job row with no model shows where it runs (this machine by its platform, or the server) instead of a dash', () => {
  const { jobHost } = require('../plugin/monitor/lib/job-host');
  assert.equal(jobHost({ id: 'deploy-abc1234', kind: 'job' }), 'server');
  assert.equal(jobHost({ id: 'job-systemd-x', kind: 'job', jobKind: 'systemd' }), 'server');
  assert.equal(jobHost({ id: 'job-gate-main-x', kind: 'job', jobKind: 'gate-main', command: 'node monitor/verify.js MAIN' }), 'local');
  assert.equal(jobHost({ id: 'job-gate-x', kind: 'job', command: 'ssh app.example.invalid uptime' }), 'server');
  assert.equal(jobHost({ id: 'job-x', kind: 'job', command: 'curl https://app.example.invalid/health' }), 'local');
  assert.equal(jobHost({ id: 'job-x', kind: 'job', command: 'curl https://app.example.invalid/health' }, ['App.Example.invalid']), 'server');
  assert.equal(jobHost({ id: 'abc', role: 'executor' }), '');
  const script = scriptOf(html);
  assert.match(script, /const hostDot = /);
  assert.match(script, /host\.local/);
  assert.match(html, /\.hdot \{[^}]*color: var\(--muted\)/);
  const dict = require('../plugin/monitor/i18n.js');
  assert.ok(JSON.stringify(dict).includes('يعمل على الخادم (Linux)'));
  // the local icon and its words follow the machine the server runs on, never a fixed macOS
  const i18n = require('../plugin/monitor/lib/i18n-safe');
  const dotOn = (platform, language) => vm.runInNewContext(`${between('/* where-icon:begin */', '/* where-icon:end */')}; ${/const describeMachine = .*/.exec(script)[0]} ${/const hostDot = .*/.exec(script)[0]} ({ dot: hostDot('local'), icons: WHERE_OS_ICONS })`, { lastState: { machine: { platform } }, esc: String, tx: (key, vars) => i18n.translate(language, key, vars) });
  for (const [platform, name] of [['linux', 'Linux'], ['darwin', 'macOS']]) {
    const { dot, icons } = dotOn(platform, 'en');
    assert.ok(dot.includes(icons[platform]), `${platform}: its own logo`);
    assert.match(dot, new RegExp(`title="Runs on this machine \\(${name}\\)"`));
    assert.ok(dotOn(platform, 'ar').dot.includes(`يعمل على هذا الجهاز (${name})`));
  }
});

test('an unchanged poll redraws the load cell in the health strip', () => {
  // The unchanged-poll path stores the new machine block and calls renderMachine only, so renderMachine must redraw the load cell itself.
  // (Static check: the page tick needs a browser; renderHealth reads the stored state and patches cell by cell, so a 5 s call is cheap.)
  const body = between('const renderMachine = (m) => {', '\n};');
  assert.match(body, /renderHealth\(\);/);
  assert.match(scriptOf(html), /else renderMachine\(body\.machine\);/);
});

test('the header load cell shows the 1-minute average, not the 5-minute one', () => {
  assert.match(scriptOf(html), /const oneMinute = Number\(m\.one\) \|\| 0;/);
  assert.doesNotMatch(scriptOf(html), /const oneMinute = Number\(m\.five\)/);
  assert.match(i18n.translate('ar', 'load.tip'), /آخر دقيقة \{one\}.*5 دقائق \{five\}/);
});

test('background job rows take their usual time from what the job is, never from the role and model median', () => {
  const { agentUsualMs, agentUsual } = opsLogic;
  const job = (jobKind, extra = {}) => ({ id: `job-${jobKind}-x1`, role: 'executor', model: 'fable', kind: 'job', jobKind, ...extra });
  const gateInfo = { lanes, running: [] };
  assert.equal(agentUsualMs(job('gate-main'), timing, gateInfo), 468000, 'a main gate: the full lane');
  assert.equal(agentUsualMs(job('gate-task', { task: 'TASK-9' }), timing, gateInfo), 52000, 'a task gate: the fast lane');
  assert.equal(agentUsualMs(job('gate', { task: 'TASK-9' }), timing, gateInfo), 52000, 'the hook records a task gate as "gate"');
  const running = [{ id: 'MAIN', lane: 'fast' }, { id: 'TASK-9', lane: 'full' }];
  assert.equal(agentUsualMs(job('gate-main'), timing, { lanes, running }), 52000, 'the lane the gate really runs wins');
  assert.equal(agentUsualMs(job('gate-task', { task: 'task-9' }), timing, { lanes, running }), 468000);
  assert.equal(agentUsualMs(job('gate-main'), timing), 0, 'no lane data: none, not the executor median');
  assert.equal(agentUsualMs(job('bulk-approve'), timing, gateInfo), 0, 'any other job has none');
  assert.equal(agentUsualMs(job('systemd'), timing, gateInfo), 0);
  const deploy = { id: 'deploy-ab12cd3', role: 'executor', model: 'fable', kind: 'job', jobKind: 'deploy' };
  assert.equal(agentUsualMs(deploy, timing, gateInfo), 0, 'no deploys on record');
  assert.equal(agentUsualMs(deploy, { ...timing, job: { deploy: { n: 4, ms: 90000 } } }, gateInfo), 90000, 'a deploy: the median of past deploys');
  assert.equal(agentUsualMs(deploy, { ...timing, job: { deploy: { n: 2, ms: 90000 } } }, gateInfo), 0, 'two deploys are no usual time');
  assert.equal(agentUsualMs({ id: 'deploy-ab12', role: 'executor', model: 'fable' }, { ...timing, job: { deploy: { n: 3, ms: 5000 } } }, gateInfo), 5000, 'a deploy row recorded by hand has no jobKind');
  assert.equal(agentUsualMs({ role: 'executor', model: 'fable' }, timing, gateInfo), 5 * MIN, 'a normal agent row still uses the median of its role, model and kind of work');
  assert.equal(agentUsual(job('gate-main', { expectedMs: 5 * MIN }), timing, gateInfo).ms, 468000, 'a set time never changes a job row (0.2.35)');
  assert.equal(agentUsual(job('gate-main'), timing, gateInfo).source, 'job');
});

// ---- A note sent alone from the inbox panel closes the panel like an option click; a failed note keeps it open with its text ----
const noteHarness = ({ postStatus = 200, throws = false } = {}) => {
  const code = `${html.slice(html.indexOf('const sendNote = async'), html.indexOf('const OPTIMISTIC_TYPES = new Set('))}; ({ sendNote })`;
  const docks = []; const noteDrafts = new Map([['decision-1', 'hello']]);
  const ctx = {
    console, Date, Set, Map, String, Promise, noteDrafts, noteSending: new Set(), sentNotes: new Map(), unsureClicks: new Map(), NOTE_MAX: 2000,
    tx: (k) => k, errText: String, showToast() {}, CSS: { escape: (x) => x }, document: { querySelectorAll: () => [] }, drawnHtml: { clear() {} }, rawState: null, lastState: null, tick() {}, render() {},
    withClientId: (b) => b, clickDone() {}, isAbort: () => false, dropDraft: (map, k) => map.delete(k), setDock: (n) => docks.push(n),
    postAction: async () => { if (throws) throw new Error('down'); return { ok: postStatus === 200, status: postStatus, json: async () => ({}) }; },
  };
  vm.createContext(ctx);
  return { ...vm.runInContext(code, ctx), docks, noteDrafts };
};
test('a note that arrived from the inbox panel closes the panel and clears the draft', async () => {
  const h = noteHarness();
  await h.sendNote('decision-1', true);
  assert.deepEqual(h.docks, [null]);
  assert.equal(h.noteDrafts.has('decision-1'), false);
});
test('a note sent outside the panel leaves the panels alone', async () => {
  const h = noteHarness();
  await h.sendNote('decision-1', false);
  assert.deepEqual(h.docks, []);
  assert.equal(h.noteDrafts.has('decision-1'), false);
});
test('a failed note keeps the panel open with its text', async () => {
  for (const opts of [{ postStatus: 500 }, { throws: true }]) {
    const h = noteHarness(opts);
    await h.sendNote('decision-1', true);
    assert.deepEqual(h.docks, []);
    assert.equal(h.noteDrafts.get('decision-1'), 'hello');
  }
});

// ---- Issue #2: the usual time of a run is the coordinator's set time, else the median of the same role, model AND kind of work ----
test('usual time: a set time beats history, task and side runs have their own buckets, and a thin bucket gives nothing', () => {
  const { agentUsual, rowUsual, usualMsOf } = opsLogic;
  const exec = { role: 'executor', model: 'opus' };
  const split = { byKind: { 'executor|opus|task': { n: 7, ms: 40 * MIN }, 'executor|opus|side': { n: 12, ms: 3 * MIN } } };
  // the kind comes from the agent's task, or from the caller (a task row's agent is task work, a side row's is side work)
  assert.deepEqual(plain(agentUsual({ ...exec, taskId: 'TASK-9' }, split)), { ms: 40 * MIN, source: 'history', n: 7, role: 'executor', model: 'opus', kind: 'task' });
  assert.equal(agentUsual(exec, split).ms, 3 * MIN, 'no task: side work');
  assert.equal(agentUsual(exec, split, undefined, 'task').ms, 40 * MIN);
  assert.equal(rowUsual({ step: 0, state: 'run', agent: exec }, split).ms, 40 * MIN, 'a task row uses the task bucket');
  // the coordinator's time wins, with the history figure beside it
  const set = { ...exec, expectedMs: 60 * MIN };
  assert.deepEqual(plain(rowUsual({ step: 0, state: 'run', agent: set }, split)), { ms: 60 * MIN, source: 'set', role: 'executor', model: 'opus', kind: 'task', historyMs: 40 * MIN, n: 7 });
  assert.deepEqual(plain(agentUsual(set, {})), { ms: 60 * MIN, source: 'set', role: 'executor', model: 'opus', kind: 'side' }, 'a set time needs no history');
  for (const bad of [0, 30000, 90000, 361 * MIN, '60', -MIN]) assert.notEqual(agentUsual({ ...exec, expectedMs: bad }, {}).source, 'set', `expectedMs ${bad} is not a set time`);
  assert.equal(agentUsual({ ...exec, expectedMs: 360 * MIN }, {}).ms, 360 * MIN);
  // fewer than 3 runs in the matching bucket: nothing, even when the other bucket and the mixed median are full
  const thin = { stage: { 'executor|opus': { n: 20, ms: 4 * MIN } }, byKind: { 'executor|opus|task': { n: 2, ms: 40 * MIN }, 'executor|opus|side': { n: 18, ms: 3 * MIN } } };
  assert.deepEqual(plain(rowUsual({ step: 0, state: 'run', agent: exec }, thin)), { ms: 0, source: 'none', role: 'executor', model: 'opus', kind: 'task' });
  assert.equal(usualMsOf({ step: 0, state: 'run', agent: exec }, thin), 0);
  assert.equal(agentUsual(exec, { byKind: { 'executor|opus|task': { n: 9, ms: 40 * MIN } } }).ms, 0, 'side work never borrows the task bucket');
  // the gates of a task row keep their lane
  assert.deepEqual(plain(rowUsual({ step: 4, state: 'run', gate: 'MAIN' }, split, lanes)), { ms: 468000, source: 'lane' });
});

test('usual time: the late alert comes at twice the set time and not before; a row with no comparable history raises none', () => {
  const { computeAlerts } = opsLogic;
  const at = (minutesAgo) => new Date(NOW - minutesAgo * MIN).toISOString();
  const lateIds = (rows, timingData = timing) => Array.from(computeAlerts({ rows, timing: timingData, lanes, now: NOW }), (alert) => `${alert.kind}:${alert.id}`);
  const merge = (minutes, extra = {}) => ({ id: 'TASK-9', step: 0, state: 'run', since: at(minutes), agent: { role: 'executor', model: 'fable', expectedMs: 60 * MIN, ...extra } });
  // history says 5 minutes; the coordinator said 60: 43 minutes is on time, 119 too, 121 is late
  assert.deepEqual(lateIds([merge(43)]), []);
  assert.deepEqual(lateIds([merge(119)]), []);
  assert.deepEqual(lateIds([merge(121)]), ['late:TASK-9']);
  // with no set time and no history of its kind: no alert, however long it runs
  const bare = { id: 'TASK-9', step: 0, state: 'run', since: at(500), agent: { role: 'executor', model: 'opus' } };
  assert.deepEqual(lateIds([bare], { stage: { 'executor|opus': { n: 30, ms: 3 * MIN } } }), []);
});

test('usual time: the clock\'s tooltip says where the time comes from, in both languages', () => {
  const { usualTip, agentUsual } = opsLogic;
  const clock = (ms) => `${Math.round(ms / MIN)}m`;
  const say = (lang) => (key, vars) => i18n.translate(lang, key, vars);
  const split = { byKind: { 'executor|opus|task': { n: 7, ms: 40 * MIN } } };
  const hist = agentUsual({ role: 'executor', model: 'opus', taskId: 'TASK-9' }, split);
  assert.equal(usualTip(hist, say('en'), clock), 'usually 40m · median of 7 opus Builder task runs');
  assert.equal(usualTip(agentUsual({ role: 'executor', model: 'opus', taskId: 'TASK-9', expectedMs: 60 * MIN }, split), say('en'), clock), 'usually 60m · set by the coordinator · past runs median 40m', 'the padding is visible');
  assert.equal(usualTip(agentUsual({ role: 'executor', model: 'opus', expectedMs: 60 * MIN }, {}), say('en'), clock), 'usually 60m · set by the coordinator');
  assert.equal(usualTip(agentUsual({ role: 'executor', model: 'opus' }, {}), say('en'), clock), i18n.strings.en.ops.noUsual);
  const ar = usualTip(hist, say('ar'), clock);
  assert.ok(ar.includes(i18n.strings.ar['usual.kind.task']) && ar.includes('منفذ') && ar.includes('7'), ar);
  assert.ok(usualTip(agentUsual({ role: 'executor', model: 'opus', expectedMs: 60 * MIN }, {}), say('ar'), clock).includes(i18n.strings.ar['usual.set']));
  for (const key of ['usual.set', 'usual.setHistory', 'usual.history', 'usual.kind.task', 'usual.kind.side']) assert.ok(i18n.strings.ar[key] && i18n.strings.en[key], key);
  // the clock cell takes the resolver's answer: its number for the amber state, its source for the tooltip
  const script = scriptOf(html);
  assert.match(script, /const elapsedCell = \(since, usual = NO_USUAL\) => `<span class="ox-el" data-usual="\$\{usual\.ms \|\| 0\}" data-usual-src="\$\{usual\.source \|\| 'none'\}" title="\$\{esc\(`\$\{tx\('pipe\.stepTime'\)\} · \$\{usualTip\(usual, tx, fmtClock\)\}`\)\}"/);
  assert.doesNotMatch(script, /stageUsualMs/, 'one resolver: the old role and model lookup is gone');
});

test('usual time: progress and stage weights use the set time; a running stage with a set time is no longer "over" at the median', () => {
  const { taskProgress, agentProgress } = progressLogic;
  const since = (minutesAgo) => new Date(NOW - minutesAgo * MIN).toISOString();
  const row = { step: 0, state: 'run', since: since(30), agent: { role: 'executor', model: 'fable', expectedMs: 60 * MIN } };
  const p = taskProgress(row, 7, timing, lanes, NOW);
  assert.equal(p.over, false, '30 of 60 set minutes is not over, though the median is 5');
  assert.equal(p.estimated, true);
  assert.equal(taskProgress({ ...row, agent: { ...row.agent, expectedMs: undefined } }, 7, timing, lanes, NOW).over, true, 'without it, the task median of 5 minutes');
  const side = { role: 'executor', model: 'fable', startedAt: since(12), progress: 40, expectedMs: 20 * MIN };
  assert.equal(agentProgress(side, 'run', timing, NOW).over, false);
  assert.equal(agentProgress({ ...side, expectedMs: undefined }, 'run', timing, NOW).over, true);
});

// ---- (0.2.42) A drawing error is not a lost connection: only the fetch counts as a failure ----
const tickHarness = ({ renderThrows = false, fetchFails = false } = {}) => {
  const errors = []; const warnings = [];
  const ctx = {
    Date, Math, JSON, Promise, Error, encodeURIComponent, AbortController, setTimeout: () => 0, clearTimeout() {},
    console: { error: (...a) => errors.push(a), warn: (...a) => warnings.push(a) },
    fetch: async () => { if (fetchFails) throw new Error('connection refused'); return { ok: true, headers: { get: () => '' }, json: async () => ({ rev: 'r1', machine: {} }) }; },
    render: () => { if (renderThrows) throw new Error('drawing failed'); },
    renderMachine() {}, showFreshness() {}, schedulePoll() {}, hasDrafts: () => false, sending: new Set(),
    drawerId: null, schedOpen: false, dockOpen: false, gearOpen: false, document: { querySelector: () => null }, location: { reload() {} },
    lastState: null, rawState: null, actionToken: '',
  };
  vm.createContext(ctx);
  const api = vm.runInContext(`let lastOk = 0, inFlight = false, again = false, failures = 0, pollTimer = null;
    let lastRev = '', lastFull = 0, forceNext = false, pageVersion = '';
    const REDRAW_MS = 30000;
    ${html.slice(html.indexOf('const tick = async (force = false) => {'), html.indexOf('const schedulePoll = () => {'))}
    ({ tick, read: () => ({ lastOk, failures, inFlight }) })`, ctx);
  return { ...api, errors, warnings };
};

test('(0.2.42) a drawing error in tick is logged as such: no failure counted, lastOk set, so the page never says the monitor is unreachable', async () => {
  const h = tickHarness({ renderThrows: true });
  await h.tick();
  const after = h.read();
  assert.equal(after.failures, 0, 'the fetch worked: not a failure');
  assert.ok(after.lastOk > 0, 'lastOk is set once the fetch succeeds');
  assert.equal(after.inFlight, false);
  assert.equal(h.warnings.length, 0, 'not reported as a failed refresh');
  assert.equal(h.errors.length, 1, 'the drawing error is logged with console.error');
  const lost = tickHarness({ fetchFails: true });
  await lost.tick();
  assert.equal(lost.read().failures, 1, 'a fetch error still counts');
  assert.equal(lost.read().lastOk, 0);
  assert.equal(lost.warnings.length, 1);
});

test('(0.2.42) the Older button pages by cursor, and entries that slide out of the state\'s window stay on the page', () => {
  const { mergeFeed, olderFeedUrl } = vm.runInNewContext(`${between('/* feed-paging:begin */', '/* feed-paging:end */')}; ({ mergeFeed, olderFeedUrl })`);
  const entry = (n) => ({ id: `e${n}`, at: `2026-11-19T00:${String(n).padStart(2, '0')}:00.000Z` });
  const range = (from, to) => Array.from({ length: from - to + 1 }, (_, i) => entry(from - i)); // newest first
  // the state holds e30..e21; the click asks for what comes before e21, by its time and id
  const loaded = mergeFeed(range(30, 21), []);
  assert.equal(olderFeedUrl(loaded), `/api/feed?before=${encodeURIComponent(entry(21).at)}&id=e21&limit=100`);
  let older = mergeFeed(loaded, range(20, 11));
  // five new entries push e25..e21 out of the state's window: the page keeps them, in order, once
  older = mergeFeed(range(35, 26), older);
  assert.deepEqual(Array.from(older, (f) => f.id), Array.from(range(35, 11), (f) => f.id));
  assert.equal(olderFeedUrl(older), `/api/feed?before=${encodeURIComponent(entry(11).at)}&id=e11&limit=100`);
  const script = scriptOf(html);
  assert.match(script, /fetch\(olderFeedUrl\(loaded\), \{ cache: 'no-store' \}\)/);
  assert.match(script, /if \(feedOlder\.length\) feedOlder = all;/);
  assert.doesNotMatch(script, /api\/feed\?skip=/);
});

// (0.2.42) The kind filter picks from everything loaded, not from the first page of all kinds.
const feedHarness = ({ feed, feedTotal, kind, shown = 25 }) => {
  const box = { innerHTML: '' };
  const ctx = {
    Date, Set, String, encodeURIComponent, $: (id) => (id === 'feed' ? box : { innerHTML: '' }), tx: (k) => k, esc: String,
    dayLabel: () => 'day', clock24: () => '00:00', plainFeedText: String, feedRefLabel: String, FEED_ICON: {}, renderFeedKinds() {},
    lastState: { feed, feedTotal }, feedOlder: [], feedShown: shown, feedKind: kind, feedBusy: false, setHtml: (id, html) => { if (id === 'feed') box.innerHTML = html; },
  };
  vm.createContext(ctx);
  vm.runInContext(`${between('/* feed-paging:begin */', '/* feed-paging:end */')}
    var renderFeed; renderFeed = ${html.slice(html.indexOf('const renderFeed = (feed) => {') + 'const renderFeed = '.length, html.indexOf("document.addEventListener('click', async (e) => {\n  const ref"))}`, ctx);
  ctx.renderFeed(feed);
  return box.innerHTML;
};

test('(0.2.42) the kind filter filters first, then takes the page; nothing of that kind loaded shows the empty line and Older', () => {
  const entry = (n, kind) => ({ id: `e${n}`, at: `2026-11-19T00:${String(n).padStart(2, '0')}:00.000Z`, kind, ref: '', text: `entry ${n}` });
  const feed = [...Array.from({ length: 30 }, (_, i) => entry(59 - i, 'info')), ...Array.from({ length: 5 }, (_, i) => entry(29 - i, 'warn'))];
  const warnings = feedHarness({ feed, feedTotal: 35, kind: 'warn' });
  assert.equal((warnings.match(/class="feed-item warn"/g) || []).length, 5, 'the five warnings past the first 25 entries are shown');
  assert.doesNotMatch(warnings, /id="feed-more"/, 'nothing older exists');
  const none = feedHarness({ feed, feedTotal: 200, kind: 'need' });
  assert.match(none, /<div class="empty">feed\.emptyKind<\/div>/, 'the empty line, not the button alone');
  assert.match(none, /id="feed-more"/);
  assert.match(feedHarness({ feed, feedTotal: 35, kind: 'need' }), /^<div class="empty">feed\.emptyKind<\/div>$/);
  assert.equal((feedHarness({ feed, feedTotal: 35, kind: '' }).match(/class="feed-item/g) || []).length, 25, 'all kinds: the first page only');
});

test('the page speaks to the owner as "you": no text of the page calls them the owner', () => {
  for (const language of i18n.languages) {
    const texts = Object.entries(i18n.strings[language]).filter(([key]) => key.startsWith('sched.'));
    for (const [key, value] of texts) assert.doesNotMatch(JSON.stringify(value), /\bowner\b|المالك/i, `${language} ${key}`);
  }
});

test('the open drawer marks the recommended option as the card does; a drawer of another item has no mark', () => {
  const src = html.slice(html.indexOf('/* recommend:begin */'), html.indexOf('const loadRecommendations'));
  const picks = ['A small helper', 'A full library'].map((note) => { const b = { dataset: { note }, on: false }; b.classList = { toggle: (_name, on) => { b.on = on; } }; return b; });
  const run = (drawerId) => vm.runInNewContext(`${src}; recommendations.set('decision-7', 'A small helper: light.'); markRecommended();`, {
    drawerId, $: () => ({ querySelectorAll: () => picks }), document: { querySelectorAll: () => [] }, tx: (k) => k, esc: String, lineDir: () => '',
  });
  run('decision-7');
  assert.deepEqual(picks.map((b) => b.on), [true, false]);
  run('decision-8');
  assert.deepEqual(picks.map((b) => b.on), [false, false]);
  assert.match(html.slice(html.indexOf('const renderDrawerActions')).slice(0, 1200), /answerLine\(drawerId\)\)\);\n  markDrawerPick\(\);/, 'marked again whenever the buttons are redrawn');
});

test('a title in Agents keeps its words whole at 390 px, and the person tile shows on its amber row in the light theme', () => {
  assert.match(html, /\.wk \.title \.t \{ flex: 1 1 min-content; max-width: max-content; overflow-wrap: break-word; \}/);
  assert.match(html, /prefers-color-scheme: light\) \{ \.rem-ic\.k-owner \{ background: var\(--amber-soft\); \} \}/);
});

test('an agent on several tasks: the row names them, and in a narrow one-line row shows only their count', () => {
  const src = html.slice(html.indexOf('const alsoTasksChip'), html.indexOf('// The task a waiting row waits on'));
  const chip = vm.runInNewContext(`${src}; alsoTasksChip`, { esc: String, tx: (key, vars) => i18n.translate('en', key, vars) });
  assert.equal(chip(undefined), '');
  assert.equal(chip({ alsoTasks: [] }), '');
  const out = chip({ alsoTasks: ['TASK-43', 'TASK-44'] });
  assert.match(out, /aria-label="The same agent also works on TASK-43 \+ TASK-44"/);
  assert.match(out, /class="en l">\+ TASK-43 \+ TASK-44<.*class="en n">\+2</);
  assert.match(html, /\(min-width: 561px\) and \(max-width: 1179px\) \{ \.ox-also \.l \{ display: none; \} \.ox-also \.n \{ display: inline; \} \}/);
});

// TASK-659, decision-511: an agent launched on the subscription past Console credit first has no mark on its row; its reason is read
// when the task is opened, in both languages
test('an agent started past the credit has no mark on its row: its reason is read in the task\'s details', () => {
  const words = html.slice(html.indexOf('const subWords'), html.indexOf('// The work of a run on Console credit that has ended'));
  const lines = html.slice(html.indexOf('const drawerSubReasons'), html.indexOf('const renderDrawerActions'));
  const reason = 'browser: mockup <pictures>';
  for (const language of ['en', 'ar']) {
    const lastState = {
      pipeline: { rows: [{ id: 'TASK-9', state: 'run', agent: { id: 'a', creditReason: reason }, also: [{ id: 'b', creditReason: 'ssh: reads a host' }] }] },
      workers: [{ name: 'a', taskId: 'TASK-9', active: true, creditReason: reason }, { name: 'c', taskId: 'TASK-10', active: true, credit: true, creditReason: 'x' }, { name: 'd', taskId: 'TASK-11', active: false, creditReason: 'x' }],
    };
    const context = { lastState, esc: (s) => String(s).replace(/</g, '&lt;'), isolated: (s) => s, tx: (key, vars) => i18n.translate(language, key, vars) };
    const { subWords, drawerSubReasons } = vm.runInNewContext(`${words}\n${lines}; ({ subWords, drawerSubReasons })`, context);
    assert.equal(subWords(undefined), '');
    assert.equal(subWords({ id: 'a' }), '');
    assert.equal(subWords({ credit: true, creditReason: 'x' }), '', 'a run on the credit is no bypass');
    const said = (r) => i18n.translate(language, 'credit.subReason', { reason: r });
    assert.ok(said(reason).includes(reason) && !said(reason).includes('{reason}'), language);
    assert.equal(drawerSubReasons('TASK-9'), [reason, 'ssh: reads a host'].map((r) => `<div class="sub dn-past">${said(r).replace(/</g, '&lt;')}</div>`).join(''), 'each reason once, escaped');
    for (const id of ['TASK-10', 'TASK-11', 'TASK-12']) assert.equal(drawerSubReasons(id), '', id);
  }
  assert.doesNotMatch(html, /subMark|cr-sub/, 'no sparkle and person badge is left');
  assert.match(html, /setHtml\('drawer-now', drawerNow\(drawerId\) \+ drawerSubReasons\(drawerId\)\)/, 'filled with the state now');
  assert.match(html.slice(html.indexOf('const agentRow ='), html.indexOf('const OPS_HEAD')), /!w\.taskId && subWords\(w\)/, 'a row that cannot be opened says it in its tooltip');
  assert.match(html, /\.cr-mark \{[^}]*background: var\(--amber-bg\); color: var\(--amber\)/, 'the amber pill of the credit badge');
  assert.doesNotMatch(html.match(/\.cr-mark \{[^}]*\}/)[0], /direction/, 'it follows the page\'s reading order');
  for (const name of ['sparkle', 'user', 'key']) assert.match(html, new RegExp(`^  ${name}: '<`, 'm'), `${name} is an icon of the page`);
});

// decision-496 (TASK-713 f06): «I did it» on a step is a neutral button, not one that already looks done
test('the step\'s «I did it» button has no green and no tick: it turns green only once pressed, through its request line', () => {
  const script = scriptOf(html);
  const calls = script.match(/actButton\(tx\('btn\.done'\)[^)]*\)/g);
  assert.equal(calls.length, 4, 'the box line, the card, the step opened in place and the details');
  for (const call of calls) assert.match(call, /^actButton\(tx\('btn\.done'\), 'user_done', (u\.)?id\)$/, `no class of its own: ${call}`);
  assert.deepEqual(['ar', 'en'].map((language) => i18n.translate(language, 'btn.done')), ['نفّذتها', 'I did it']);
  for (const language of ['ar', 'en']) assert.doesNotMatch(`${i18n.translate(language, 'btn.done')} ${i18n.translate(language, 'help.r3.see')} ${i18n.translate(language, 'help.r3.do')}`, /✓|تم التنفيذ|Done/, language);
});

// decision-498 (TASK-713 f18), decision-511: the credit badge is the key alone, with no «API» word
test('a run on the credit shows the key alone, with no word; its words are in the tooltip and the name', () => {
  const src = html.slice(html.indexOf('const creditMark'), html.indexOf('// An agent started on the subscription past Console credit first'));
  for (const language of ['en', 'ar']) {
    const mark = vm.runInNewContext(`${src}; creditMark`, { esc: String, ico: (name) => `<svg data-ico="${name}"></svg>`, tx: (key, vars) => i18n.translate(language, key, vars) });
    assert.equal(mark(undefined), '');
    assert.equal(mark({ creditReason: 'x' }), '', 'a bypass is no run on the credit');
    const out = mark({ credit: true });
    const words = i18n.translate(language, 'credit.mark');
    assert.match(out, /^<span class="cr-mark" role="img"/);
    assert.ok(out.includes(`title="${words}"`) && out.includes(`aria-label="${words}"`), language);
    assert.match(out, /"><svg data-ico="key"><\/svg><\/span>$/, 'the key alone: no star and no text');
  }
});

// ---- A background job that ended by itself with its result unknown: neutral, with its own words; stopped and failed stay red ----
for (const language of ['en', 'ar']) {
  test(`a job that ended without its result is neither red nor green, in every list of the page (${language})`, () => {
    const words = i18n.translate(language, 'noResult');
    const now = Date.now();
    const drawn = {};
    const page = vm.runInNewContext(`const WORKER_STATUS = ${between('const WORKER_STATUS = ', '// Action requests:')}
      const agentStIcon = ${between('const agentStIcon = ', '\n')}
      const SINCE_ICON = ${between('const SINCE_ICON = ', 'const paintSinceFold')}
      const DEPLOY_STATUS = ${between('const DEPLOY_STATUS = ', '\n')}
      const deployRow = (w) => ${between('const run = (w) => ', "setHtml('shipped'")}
      const archiveRow = ${between('list(s.archivedWorkers, ', ", tx('archive.agentsEmpty')")};
      const isBackgroundJob = ${between('const isBackgroundJob = ', '\n')}
      const isLiveLoose = ${between('const isLiveLoose = ', '/* other-agents:begin */').replace(/\nconst WHO_VERB[^\n]*/, '')}
      const workerRow = ${between('const workerRow = ', '// Live first, then')}; ({ looseRow, loosePhase, workerRow, sinceRow, deployRow, archiveRow })`, {
      tx: (key, vars) => i18n.translate(language, key, vars), esc: String, bdi: String, ownText: String, ico: (name) => `[${name}]`,
      iconTag: (icon, color, label) => `<tag ${icon} ${color} ${label}>`, drawn, setHtml: (id, text) => { drawn[id] = text; }, $: () => ({}), WIDE_WALL: () => true, OPS: {}, 
      num: String, bdiDir: () => '', cutLine: String, textDir: () => '', fmtClock: () => '1:00', clock24: () => '', titleOf: () => '', deployNote: String, agentLabel: () => '', gateTitle: String,
      stIcon: (kind, label) => `<icon ${kind} ${label}>`, taskSign: (kind, label) => `<icon ${kind} ${label}>`, bugBefore: () => '', idCell: () => '', barCell: (p, seg) => `<bar ${seg}>`, pctCell: () => '', elapsedCell: () => '', agoC: () => '', ago: () => '',
      agentProgress: (a, phase) => ({ step: phase === 'run' ? a.step : '' }), agentUsual: () => null, stallClass: () => '', stallBadge: () => '', lineDir: () => '', modelDot: () => '', hostDot: () => '', modelBadge: () => '',
      workerProgress: () => '', agentName: () => '', workerTask: () => '', DASH: '', NO_MODEL: '', ROLE: {}, ROLE_ICON: {}, ROLE_COLOR: {}, WHO_VERB: {}, workWord: pane.workWord, roleName: () => '', progressSources: new Map(), lastState: null, gates: null,
      clockOf: () => '', document: {}, Date, Object,
    });
    const job = (status, extra = {}) => ({ id: 'job-gate-1', name: 'job-gate-1', role: 'executor', note: 'x', status, live: status === 'working', startedAt: new Date(now - 90000).toISOString(), endedAt: new Date(now - 5000).toISOString(), ...extra });
    for (const whose of ['agent', 'session']) {
      const ended = job('stopped', { noResult: whose });
      const row = page.looseRow(ended);
      assert.ok(row.includes(`<icon k-info ${words[whose]}>`) && row.includes('<bar ended>') && row.includes(`title="${words[whose]}">${words[whose]}</span>`), row);
      assert.ok(!/fail|<icon stop|done/.test(row), row);
      const worker = page.workerRow(ended);
      assert.ok(worker.includes(`<tag info var(--muted) ${words[whose]}>`) && worker.includes(` · <bdi>${words[whose]}</bdi></div>`) && !/--red|--green/.test(worker), worker);
      // the lists it moves to later: Deploys, the archive, Finished since your last message
      const archived = page.archiveRow(ended);
      assert.ok(archived.includes(`<tag info var(--muted) ${words[whose]}>`) && archived.includes(`<bdi>${words[whose]}</bdi>`) && !/--red|--green/.test(archived), archived);
      const since = page.sinceRow({ kind: 'agent', id: 'job-gate-1', role: 'job', note: 'x', result: 'stopped', noResult: whose, ms: 60000 }, new Map());
      for (const [place, text] of [['deploys', page.deployRow({ ...ended, name: 'deploy-abc1234' })], ['since', since]]) {
        assert.ok(text.includes(`<icon k-info ${words[whose]}>`) && text.split(words[whose]).length === 3 && !/<icon (?:stop|fail|ok)/.test(text), `${place}: ${text}`);
      }
    }
    for (const [status, icon] of [['stopped', 'stop'], ['failed', 'fail']]) {
      const row = page.looseRow(job(status));
      assert.ok(row.includes(`<icon ${icon} ${i18n.translate(language, 'loose.what')[status]}>`) && row.includes('<bar fail>'), row);
      const word = i18n.translate(language, 'wstatus')[status];
      const tag = `<tag ${status === 'failed' ? 'x' : 'circleStop'} var(--red) ${word}>`;
      assert.ok(page.workerRow(job(status)).includes(tag) && page.archiveRow(job(status)).includes(tag));
      assert.ok(page.deployRow({ ...job(status), name: 'deploy-abc1234' }).includes(`<icon ${icon} ${word}>`));
      assert.ok(page.sinceRow({ kind: 'agent', id: 'job-gate-1', role: 'job', note: 'x', result: status, ms: null }, new Map()).includes(`<icon ${icon} ${i18n.translate(language, 'since.words').job[status]}>`));
    }
    assert.equal(page.loosePhase(job('stopped', { noResult: 'agent', endedAt: new Date(now - 200000).toISOString() })), 'gone', 'it leaves the table after its three minutes');
    const step = i18n.translate(language, 'jobs.step.running');
    assert.ok(page.looseRow(job('working', { step })).includes(`title="${step}">${step}</span>`), 'the whole text of a running job is in its tooltip');
  });
}

test('a decision\'s status is shown in words whatever it ends with or names', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
  const code = html.slice(html.indexOf('const decisionStatusText ='), html.indexOf('let drawerId = null;'));
  const text = vm.runInNewContext(`${code}; decisionStatusText`, { DECISION_STATUS_AR: i18n.translate('en', 'dstatus') });
  assert.equal(text('accepted: Blue'), 'Approved: Blue');
  assert.equal(text('accepted:'), 'Approved');
  for (const status of [':', 'constructor', '__proto__']) assert.equal(text(status), status);
});

// TASK-665 (the owner, 2026-12-30): «the new decision should show on top, not at the end».
test('the open decision cards are listed newest first: by their date, then by their number; the box orders its lines oldest first', () => {
  const { newestDecisionsFirst } = vm.runInNewContext(`${between('/* decision-order:begin */', '/* decision-order:end */')}; ({ newestDecisionsFirst })`);
  const cards = [
    { id: 'decision-37', date: '2026-12-20T10:00:00Z' },
    { id: 'decision-371', date: '2026-12-29T21:21:00Z' },
    { id: 'decision-9', date: '' },
    { id: 'decision-370', date: '2026-12-29T21:21:00Z' },
    { id: 'decision-12' },
  ];
  assert.deepEqual(Array.from(newestDecisionsFirst(cards), (d) => d.id), ['decision-371', 'decision-370', 'decision-37', 'decision-12', 'decision-9'], 'the same minute: the higher number first; no date: last, by number');
  assert.deepEqual(Array.from(cards, (d) => d.id)[0], 'decision-37', 'the list it was given is left as it was');
  const script = scriptOf(html);
  assert.match(script, /const allOpenDecisions = newestDecisionsFirst\(s\.decisions\.filter\(\(d\) => d\.open !== false\)\);/);
  assert.match(script, /const items = orderNeeds\(\[\.\.\.needCards, \.\.\.needAlerts\]\);/, 'decision-445: in each group the oldest first');
});

test('keepingFocus: a focused element with a key and no task that the redraw takes away is no error', () => {
  const start = html.indexOf('const keepingFocus = (box, draw) => {');
  const keepingFocus = vm.runInNewContext(`${html.slice(start, html.indexOf('\n};', start) + 3)}; keepingFocus`, {
    document: { activeElement: { dataset: { key: 'ny:decision-1:chev' } } },
    CSS: { escape: (text) => text },
  });
  let drawn = false;
  // the focused element is in the box before the redraw and gone after it, and nothing has its key
  const box = { contains: () => !drawn, querySelector: () => null };
  assert.doesNotThrow(() => keepingFocus(box, () => { drawn = true; }));
  assert.equal(drawn, true);
});
