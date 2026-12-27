// The money of a task on Console credit, given a slice at a time (lib/credit-models.js, credit-spend.js, credit-service.js): a run that uses up its
// slice keeps what it wrote, the next slice follows while the work shows something new, a task that shows nothing new ends as stuck, and the limit
// is never passed. Stand-in programs only: no request to Anthropic, a made-up key.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { git, waitFor, tmpDir } = require('./helpers');
const i18n = require('../plugin/monitor/i18n');
const spend = require('../plugin/monitor/lib/credit-spend');
const models = require('../plugin/monitor/lib/credit-models');
const review = require('../plugin/monitor/lib/credit-review');
const { KEY, homeEnv, newService, newOn } = require('./support/credit-work');

const recordOf = ({ project, env }) => spend.readCredit(project.root, env);
const failuresOf = ({ project, env }) => JSON.parse(fs.readFileSync(spend.creditFile(project.root, env), 'utf8')).failures;
const inputs = ({ tools }) => tools.calls('claude').map(({ input }) => input);
const ends = (made) => recordOf(made).runs.map(({ kind, outcome }) => `${kind} ${outcome}`);
const SLICE_SAID = /was cut off because the money of its slice was used up/;
const LAST_SAID = /This slice may be the last one: finish the smallest whole part/;

test('the slices: what a run may spend, what a task may cost, and what must be left to start', () => {
  const { MODELS, writerOf, reviewerOf, reserveFor, taskCeilingOf, mostOf, MAX_SLICES } = models;
  assert.deepEqual(Object.keys(MODELS).map((model) => writerOf(model).capUsd), [0.25, 0.5, 1, 2]);
  assert.deepEqual(Object.keys(MODELS).map((model) => reserveFor(model, writerOf(model).capUsd)), [0.49, 1.46, 3.4, 6.8]);
  assert.deepEqual(Object.keys(MODELS).map((model) => reviewerOf(model).capUsd), [0.5, 0.5, 1, 2], 'a review gets the slice of its model');
  assert.equal(MAX_SLICES, 6);
  // the table of the plan: what one task may cost with 5, 20, 100 and 500 dollars left
  assert.deepEqual(Object.keys(MODELS).map((model) => [5, 20, 100, 500].map((left) => taskCeilingOf(model, left))), [[1.5, 1.5, 1.5, 1.5], [2.5, 3, 3, 3], [2.5, 6, 6, 6], [2.5, 10, 12, 12]]);
  assert.deepEqual(Object.keys(MODELS).map((model) => taskCeilingOf(model, reserveFor(model, writerOf(model).capUsd))), [0.25, 0.73, 1.7, 3.4], 'never under one slice: a first run that the limit covers is never refused by this guard');
  assert.deepEqual(Object.keys(MODELS).map(mostOf), [2.46, 3.96, 8.4, 16.8]);
  assert.equal(models.LEAST_USD, 0.49);
  assert.deepEqual(models.SLICE_ENDS, ['cap', 'turns', 'timeout']);
});

test('every prompt says what the run may spend; the next slice says why the last one stopped', () => {
  const task = { id: 'TASK-9', title: 'Fix', description: 'The total is wrong.' };
  for (const prompt of [review.promptOf(task, 0.5), review.fixPromptOf(task, 'd', [], 0.5), review.resumePromptOf(task, 'd', 'slice', 0.5)]) assert.match(prompt, /What you may spend in this run is about \$0\.50\. When it is used up, what you wrote is kept/);
  assert.match(review.reviewPromptOf(task, 'd', 2), /What you may spend in this run is about \$2\.00\.\n/);
  assert.doesNotMatch(review.promptOf(task), /What you may spend/, 'none where no slice is given');
  assert.match(review.resumePromptOf(task, 'd', 'slice'), SLICE_SAID);
  assert.match(review.resumePromptOf(task, 'd', true), /longer than one answer may be/);
  assert.match(review.resumePromptOf(task, 'd'), /by a lost connection/);
  assert.match(review.afterSlice(review.promptOf(task)), SLICE_SAID);
  assert.match(review.lastSlice(review.promptOf(task)), LAST_SAID);
  assert.match(review.verdictNow(review.reviewPromptOf(task, 'd')), /give your verdict now/);
  for (const language of ['ar', 'en']) {
    assert.ok(i18n.translate(language, 'credit.outcomes').stuck, language);
    assert.ok(i18n.translate(language, 'credit.steps').credit, language);
    assert.match(i18n.translate(language, 'credit.holdsCredit', { need: '$3.40', left: '$3.00' }), /\$3\.40.*\$3\.00/, language);
    assert.match(i18n.translate(language, 'credit.tooDearSums', { need: '$6.80', left: '$5.00' }), /\$6\.80.*\$5\.00/, language);
  }
});

const chain = (capUsd = 100) => {
  const env = homeEnv(); const root = tmpDir();
  spend.changeCredit(root, { enabled: true, capUsd }, env);
  const base = { task: 'TASK-1', model: 'sonnet', reserveUsd: 1.46, agreedUsd: capUsd, capUsd: 0.5 };
  const take = (id, more = {}) => spend.reserve(root, { id, ...base, ...more }, env);
  const end = (id, more = {}) => spend.settle(root, id, { spentUsd: 0.5, basis: 'reported', outcome: 'cap', more: true, ...more }, env);
  return { env, root, take, end, read: () => spend.readCredit(root, env), failures: () => JSON.parse(fs.readFileSync(spend.creditFile(root, env), 'utf8')).failures };
};

test('the record: at most six slices of a build, two of a review, and a slice that ends at its cap is no failure', () => {
  const { take, end, failures, read } = chain();
  take('b', { ceilingOf: () => 100 });
  end('b');
  for (const id of ['s2', 's3', 's4', 's5', 's6']) { take(id, { of: 'b' }); end(id); }
  assert.throws(() => take('s7', { of: 'b' }), { code: 'chain' }, 'the seventh does not start');
  assert.deepEqual([failures(), read().stopped], [0, '']);
  const two = chain();
  two.take('b', { ceilingOf: () => 100 }); two.end('b', { outcome: 'done' });
  two.take('r1', { of: 'b', kind: 'review' }); two.end('r1');
  assert.throws(() => two.take('f1', { of: 'b', kind: 'fix', round: 1 }), { code: 'chain' }, 'no fix after a review that said nothing');
  two.take('r2', { of: 'b', kind: 'review' }); two.end('r2', { more: false });
  assert.throws(() => two.take('r3', { of: 'b', kind: 'review' }), { code: 'chain' }, 'a review gets two slices');
  assert.equal(two.failures(), 0);
  const stuck = chain();
  stuck.take('b', { ceilingOf: () => 100 }); stuck.end('b', { outcome: 'stuck', more: false });
  assert.equal(stuck.failures(), 1, 'a stuck task is one failure');
  assert.throws(() => stuck.take('x', { of: 'b' }), { code: 'chain' });
});

test('the record: what a task may cost comes from what is left when it starts, is kept on its build, and the service\'s cut-offs do not count against it', () => {
  const { take, end, read } = chain(5);
  const { ceiling } = take('b', { model: 'opus', reserveUsd: 3.4, capUsd: 1, ceilingOf: (left) => models.taskCeilingOf('opus', left) });
  assert.equal(ceiling, 2.5);
  assert.equal(read().runs[0].ceiling, 2.5);
  end('b', { spentUsd: 1 });
  take('n1', { of: 'b', model: 'opus', reserveUsd: 0.5, capUsd: 1, ceilingUsd: 100 }); // the build's ceiling, not the one given
  end('n1', { spentUsd: 0.4, outcome: 'network' });
  take('n2', { of: 'b', model: 'opus', reserveUsd: 0.5, capUsd: 1 });
  end('n2', { spentUsd: 0.6 });
  assert.throws(() => take('n3', { of: 'b', model: 'opus', reserveUsd: 0.5, capUsd: 1 }), { code: 'ceiling' }, '1 + 0.6 and a slice of 1 is more than 2.5');
  const open = chain(5);
  open.take('b', { model: 'opus', reserveUsd: 3.4, capUsd: 1, ceilingOf: (left) => models.taskCeilingOf('opus', left) });
  open.end('b', { spentUsd: 1 });
  for (const id of ['w1', 'w2']) { open.take(id, { of: 'b', model: 'opus', reserveUsd: 0.5, capUsd: 1 }); open.end(id, { spentUsd: 0.3, outcome: 'network' }); }
  open.take('n', { of: 'b', model: 'opus', reserveUsd: 0.5, capUsd: 1, taskUsd: 1 });
  assert.equal(open.read().runs.at(-1).id, 'n', 'what the lost connections cost counts against the limit alone');
});

test('a slice that brings something new: its work is committed, and the next one goes on from it; the first may only read', async (t) => {
  for (const [writes, firstPrompt] of [[['new', 'new'], /^Go on with the task/], [['none', 'new'], /^Do the task/]]) {
    const made = await newOn(t, { tasks: [] });
    made.tools.plan({ capRuns: { build: 2 }, capWrites: writes });
    made.list.push('TASK-1');
    const [run] = await made.ended(1);
    assert.deepEqual([run.outcome, run.verdict], ['done', 'good'], writes.join());
    assert.deepEqual(ends(made), ['build cap', 'build cap', 'build done', 'review done']);
    assert.equal(failuresOf(made), 0, 'a slice that ends at its cap is no failure');
    const said = inputs(made);
    assert.match(said[1], firstPrompt);
    assert.match(said[1], SLICE_SAID);
    for (const prompt of said.slice(0, 3)) assert.match(prompt, /What you may spend in this run is about \$0\.50/);
    assert.match(said[3], /What you may spend in this run is about \$0\.50\.\n/, 'the review too');
    assert.equal(git(made.project.root, 'show', `${run.branch}:part build 1.txt`), 'part');
    if (writes[0] === 'new') assert.equal(git(made.project.root, 'show', `${run.branch}:part build 0.txt`), 'part');
  }
});

test('a slice that brings nothing new gets one last slice, told to finish; then the task is stuck, a failure, its work committed and not reviewed', async (t) => {
  const made = await newOn(t, { tasks: [] });
  made.tools.plan({ capRuns: { build: 9 }, capWrites: ['new', 'none', 'none'] });
  made.list.push('TASK-1');
  const [run] = await made.ended(1);
  await made.service.settled();
  assert.deepEqual([run.outcome, run.verdict, ends(made)], ['stuck', undefined, ['build cap', 'build cap', 'build stuck']]);
  assert.match(inputs(made)[2], LAST_SAID);
  assert.doesNotMatch(inputs(made)[1], LAST_SAID);
  assert.equal(git(made.project.root, 'show', `${run.branch}:part build 0.txt`), 'part');
  assert.equal(failuresOf(made), 1);
  assert.ok(made.lines.at(-1).text.includes(i18n.translate('en', 'credit.outcomes').stuck));
  assert.deepEqual(made.rows().map(({ status }) => status), ['failed']);
});

test('a file changed and changed back is nothing new; news after the last slice goes on as before', async (t) => {
  const back = await newOn(t, { tasks: [] });
  back.tools.plan({ capRuns: { build: 9 }, capWrites: ['add:x.txt', 'add:y.txt', 'drop:y.txt', 'none'] });
  back.list.push('TASK-1');
  const [stuck] = await back.ended(1);
  assert.deepEqual([stuck.outcome, ends(back)], ['stuck', ['build cap', 'build cap', 'build cap', 'build stuck']]);
  const again = await newOn(t, { tasks: [] });
  again.tools.plan({ capRuns: { build: 3 }, capWrites: ['new', 'none', 'new'] });
  again.list.push('TASK-1');
  const [run] = await again.ended(1);
  assert.deepEqual([run.outcome, run.verdict, ends(again)], ['done', 'good', ['build cap', 'build cap', 'build cap', 'build done', 'review done']]);
  assert.match(inputs(again)[2], LAST_SAID);
  assert.doesNotMatch(inputs(again)[3], LAST_SAID, 'the news took the last slice back');
});

test('a task that keeps bringing news ends at what it may cost: six slices, not a failure, its work committed', async (t) => {
  const made = await newOn(t, { tasks: [] });
  made.tools.plan({ capRuns: { build: 99 }, capWrites: 'new' });
  made.list.push('TASK-1');
  const [run] = await made.ended(1);
  assert.deepEqual([run.outcome, run.notReviewed, ends(made).length, failuresOf(made)], ['cap', 'ceiling', 6, 0]);
  assert.equal(recordOf(made).runs[0].ceiling, 3);
  assert.equal(made.service.beside().left[0].isCommitted, true, 'every slice was committed');
  assert.equal(git(made.project.root, 'show', `${run.branch}:part build 5.txt`), 'part');
});

test('a review that uses up its slice gets one more to give its verdict, and no third', async (t) => {
  const made = await newOn(t, { tasks: [] });
  made.tools.plan({ capRuns: { review: 9 } });
  made.list.push('TASK-1');
  const [run] = await made.ended(1);
  assert.deepEqual([run.outcome, run.verdict, run.notReviewed, ends(made)], ['done', undefined, 'run', ['build done', 'review cap', 'review cap']]);
  assert.match(inputs(made)[2], /give your verdict now/);
  assert.equal(failuresOf(made), 0);
});

test('two stuck tasks in a row stop the work on the credit', async (t) => {
  const made = await newOn(t, { tasks: [] });
  made.tools.plan({ capRuns: { build: 99 }, capWrites: ['new', 'none', 'none', 'new', 'none', 'none'] });
  made.list.push('TASK-1', 'TASK-2');
  const runs = await made.ended(2);
  assert.deepEqual(runs.map(({ outcome }) => outcome), ['stuck', 'stuck']);
  await waitFor(() => recordOf(made).stopped === 'failures', { what: 'the stop' });
});

test('a task whose next slice the rest does not cover waits with its work kept, and goes on when the limit is raised', async (t) => {
  const made = newService(t, { tasks: [] });
  spend.changeCredit(made.project.root, { capUsd: 5 }, made.env);
  await made.consoleKey.save(KEY);
  assert.equal((await made.call('setting', { enabled: true })).isReady, true);
  // 3.20 of 5 spent already: 1.80 is left, so the task may cost 0.90, and after a first slice of 0.40 only 1.40 is left of the 1.46 a slice sets aside
  spend.reserve(made.project.root, { id: 'old', task: 'TASK-0', model: 'sonnet', reserveUsd: 3.2, agreedUsd: 5 }, made.env);
  spend.settle(made.project.root, 'old', { spentUsd: 3.2, basis: 'reported', outcome: 'done' }, made.env);
  made.tools.plan({ capRuns: { build: 1 }, capUsd: 0.4 });
  made.list.push('TASK-1');
  const waiting = await waitFor(async () => (await made.service.state()).runs.find((one) => one.waits?.kind === 'credit'), { what: 'the wait for credit', timeoutMs: 30000 });
  assert.deepEqual([waiting.phase, waiting.waits.needUsd, waiting.waits.leftUsd], ['working', 1.46, 1.4]);
  assert.deepEqual([recordOf(made).reservedUsd, failuresOf(made)], [0, 0], 'nothing set aside, no failure');
  assert.equal(made.tools.calls('claude').length, 1);
  assert.equal((await made.call('setting', { capUsd: 6 })).capUsd, 6);
  const run = (await made.ended(2)).find(({ task }) => task === 'TASK-1'); // the first is the one spent before
  assert.deepEqual([run.outcome, run.notReviewed], ['done', 'ceiling'], 'the review did not fit under what the task may cost');
  assert.deepEqual(ends(made).slice(1), ['build cap', 'build done']);
  assert.match(inputs(made)[1], SLICE_SAID);
});

test('a task whose model the rest does not cover does not start, and the page has the sums', async (t) => {
  const findTasks = async () => ({ fit: ['TASK-1'], models: { 'TASK-1': 'fable' }, wrongLabel: [], unlabelled: 0, builds: 1 });
  const made = newService(t, { tasks: [], details: { 'TASK-1': { labels: ['credit-ok', 'credit-fable'] } }, findTasks });
  spend.changeCredit(made.project.root, { capUsd: 5 }, made.env);
  await made.consoleKey.save(KEY);
  await made.call('setting', { enabled: true });
  const state = await waitFor(async () => { const now = await made.service.state(); return now.tooDear === 1 && now; }, { what: 'the task that is too dear' });
  assert.deepEqual([state.tooDearUsd, state.leftUsd, made.tools.calls('claude').length], [6.8, 5, 0]);
});

test('the limit holds over the slices: several tasks at once, last answers past the slice, nothing ever counted over it', async (t) => {
  const made = newService(t, { tasks: [], atOnce: 3 });
  spend.changeCredit(made.project.root, { capUsd: 5 }, made.env);
  await made.consoleKey.save(KEY);
  await made.call('setting', { enabled: true });
  made.tools.plan({ capRuns: { build: 99 }, capWrites: 'new', capUsd: null }); // claude reports no sum: each counts its last answer at the most it can cost
  made.list.push('TASK-1', 'TASK-2', 'TASK-3');
  let most = 0;
  await waitFor(async () => {
    const { spentUsd, reservedUsd, runs } = recordOf(made);
    most = Math.max(most, spentUsd + reservedUsd);
    const state = await made.service.state();
    return made.tools.calls('claude').length > 2 && reservedUsd === 0 && state.runs.every((run) => run.phase === 'ended' || run.waits?.kind === 'credit') && runs.length > 2;
  }, { what: 'every task ended or waiting', timeoutMs: 60000, everyMs: 20, progress: () => made.tools.calls('claude').length });
  const { spentUsd, runs } = recordOf(made);
  assert.ok(runs.every((run) => run.basis === 'highest'), 'the dearest case');
  assert.ok(spentUsd <= 5 + 1e-9 && most <= 5 + 1e-9, `${spentUsd} ${most}`);
});
