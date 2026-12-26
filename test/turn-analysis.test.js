// What a message leaves with the owner (plugin/monitor/lib/turn-analysis.js): the question line, the questions of a turn and how
// many things they are. The whole hook around it is tested in session-guard.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { questionLineOf, turnFacts, askedText, thingCount, questionText, stepText, asksText, laterText, hiddenMatter } = require('../plugin/monitor/lib/turn-analysis');

test('the question line: the first line that ends in a question mark, Latin or Arabic, under its markdown', () => {
  assert.equal(questionLineOf('Done.\nWhich colour?\nMore?'), 'Which colour?');
  assert.equal(questionLineOf('خلصت المراجعة. أدمجه؟'), 'خلصت المراجعة. أدمجه؟');
  assert.equal(questionLineOf('**Ship it?**'), '**Ship it?**');
  assert.equal(questionLineOf('Done.'), '');
  assert.equal(questionLineOf(undefined), '');
});

test('code, quotes, tables, quoted titles and links ask nothing', () => {
  for (const text of ['```\nwhy?\n```', '> why?', '| why? |', 'The card «Is the pin in place?» is closed.', 'See https://x.test/a?']) assert.equal(questionLineOf(text), '', text);
});

test('a title that the text under it answers is no question, one that is the last line is', () => {
  assert.equal(questionLineOf('## Why did it fail?\nThe port was taken.'), '');
  assert.equal(questionLineOf('## Why did it fail?'), '## Why did it fail?');
});

test('the facts of a turn: the text, the asking tool and the box, the same question once', () => {
  const lines = (facts) => facts.questions.map((question) => question.line);
  assert.deepEqual(lines(turnFacts({ last_assistant_message: 'Which colour, blue or green?' }, {})), ['Which colour, blue or green?']);
  assert.deepEqual(lines(turnFacts({}, { asked: 'Which colour?' })), ['AskUserQuestion: Which colour?']);
  assert.deepEqual(lines(turnFacts({ last_assistant_message: 'Which colour, blue or green?' }, { wrapUps: ['Which colour, blue or green?'] })), ['Which colour, blue or green?']);
  assert.deepEqual(lines(turnFacts({ last_assistant_message: 'Which colour, blue or green?' }, { wrapUps: ['Delete the old logs?'] })), ['Which colour, blue or green?', 'wrap-up ask: Delete the old logs?']);
  assert.equal(turnFacts({ last_assistant_message: 'The release needs your approval.' }, {}).asks.length, 1);
});

test('the text of an asking tool, in its forms', () => {
  assert.equal(askedText({ questions: [{ question: 'a?' }] }), 'a?');
  assert.equal(askedText({ question: 'b?' }), 'b?');
  assert.equal(askedText({ ask: 'c' }), 'c');
  assert.equal(askedText({}), '');
});

test('how many things a message leaves with the owner', () => {
  assert.equal(thingCount(['Ship it?'], '', ['Ship it?']), 1);
  assert.equal(thingCount(['Ship it?'], '- run the script', []), 2);
  assert.equal(thingCount(['Should I delete the logs? The server move needs your approval.'], '', ['The server move needs your approval.']), 2);
});

test('the reminder texts name what was found', () => {
  assert.match(questionText('Ship it?'), /Ship it\?/);
  assert.match(stepText('run npm test'), /run npm test/);
  assert.match(asksText([{ text: '- TASK-7 needs your decision' }]), /\n- TASK-7 needs your decision\n/);
  assert.match(laterText('the next step is docs', false), /backlog task create/);
  assert.match(laterText('the next step is docs', true), /task new/);
});

test('an approval with no subject beside a bare go-ahead is one thing, a named matter counts for itself', () => {
  const count = (text) => { const facts = turnFacts({ last_assistant_message: text }, {}); return thingCount(facts.questions.map((q) => q.line), '', facts.asks.map((a) => a.text)); };
  assert.equal(count('التصميم خلص ومستني موافقتك. تحب أبدأ التنفيذ؟'), 1);
  assert.equal(count('The design is done and waits for your approval. Shall I start implementing?'), 1);
  assert.equal(count('مستني قرارك في المكتبة. تحب أبدأ التنفيذ؟'), 2);
});

test('a second matter no card shows: two narrow shapes, everything else is left to the card rules', () => {
  const hidden = (text, title) => { const [ask] = turnFacts({ last_assistant_message: text }, {}).asks; return hiddenMatter(text, ask, [{ title, text: title }]); };
  assert.equal(hidden('تحب أمسح الفروع القديمة؟ ومستني رأيك في لون الزرار.', 'مسح الفروع القديمة'), true);
  assert.equal(hidden('تحب أنشر الإصدار؟ مستني قرارك قبل ما أمسح قاعدة البيانات.', 'نشر الإصدار'), true);
  for (const text of ['تحب أنشر الإصدار؟ ومستني قرارك في التوقيت.', 'تحب أنشر الإصدار؟ ومستني قرارك في الباقي.', 'تحب أنشر الإصدار؟ ومستني رأيك في أقرب وقت.']) assert.equal(hidden(text, 'نشر الإصدار'), null, text);
  assert.equal(hidden('تحب أنشر الإصدار؟ ومستني رأيك في لون الزرار.', 'اختيار لون الزرار'), false);
  assert.equal(hidden('نكمل الترحيل؟ مستني قرارك قبل ما أمسح قاعدة البيانات.', 'حذف الداتابيز القديمة'), null);
});
