// A run on Console credit of which one answer was longer than one answer may be (lib/credit-run.js 'too-long'): what it wrote is kept, the same
// run goes on once, and a second time the task ends. Stand-in programs only: no request to Anthropic, a made-up key.
const test = require('node:test');
const assert = require('node:assert/strict');
const { git } = require('./helpers');
const i18n = require('../plugin/monitor/i18n');
const spend = require('../plugin/monitor/lib/credit-spend');
const { MAX_OUTPUT, MODELS, worstAnswer, reserveFor } = require('../plugin/monitor/lib/credit-models');
const { childEnv } = require('../plugin/monitor/lib/credit-run');
const { promptOf, reviewPromptOf, fixPromptOf, resumePromptOf, afterTooLong } = require('../plugin/monitor/lib/credit-review');
const { newRun, newOn } = require('./support/credit-work');

const recordOf = ({ project, env }) => spend.readCredit(project.root, env);
const inputs = ({ tools }) => tools.calls('claude').map(({ input }) => input);
const failuresOf = (root, env) => JSON.parse(require('fs').readFileSync(spend.creditFile(root, env), 'utf8')).failures;
const CAUSE = /was cut off because one of its answers was longer than one answer may be/;

test('the limit of one answer: claude is given it, the reservation counts on it, and every prompt says it', () => {
  assert.equal(childEnv('/x').CLAUDE_CODE_MAX_OUTPUT_TOKENS, String(MAX_OUTPUT));
  assert.equal(MAX_OUTPUT, 16000);
  for (const model of Object.keys(MODELS)) assert.ok(reserveFor(model, 0.5) >= 0.5 + worstAnswer(model) - 1e-9, model);
  const task = { id: 'TASK-9', title: 'Fix', description: 'The total is wrong.' };
  const prompts = [promptOf(task), reviewPromptOf(task, 'd'), fixPromptOf(task, 'd', []), resumePromptOf(task, 'd'), resumePromptOf(task, 'd', true)];
  for (const prompt of prompts) assert.ok(prompt.includes(`${MAX_OUTPUT} tokens at most, thinking included`));
  for (const at of [0, 2, 3, 4]) assert.match(prompts[at], /Write files in parts/);
  assert.match(prompts[3], /cut off by a lost connection/);
  assert.match(prompts[4], CAUSE);
  assert.doesNotMatch(prompts[4], /lost connection/);
  assert.match(afterTooLong(promptOf(task)), CAUSE);
  for (const language of ['ar', 'en']) assert.ok(i18n.translate(language, 'credit.outcomes')['too-long'], language);
});

test('a run: it ends as too long, counts what claude reports, and what it wrote is committed', async (t) => {
  const { run, project, tools } = newRun(t, 'done', { model: 'sonnet' });
  tools.plan({ service: 'tooLong', partial: 'half.txt' });
  const result = await run.done;
  assert.deepEqual([result.outcome, result.spentUsd, result.basis, result.changed, Boolean(result.tip)], ['too-long', 0.32, 'reported', ['half.txt'], true]);
  assert.equal(git(project.root, 'show', `${result.branch}:half.txt`), 'half');
});

test('once it goes on from what was written, without a pause, is told why, and is no failure', async (t) => {
  const made = await newOn(t, { tasks: [], pauseOf: () => 3600000 });
  made.tools.plan({ service: 'tooLong', serviceFor: 'build', serviceTimes: 1, partial: 'half.txt' });
  made.list.push('TASK-1');
  const [run] = await made.ended(1);
  assert.deepEqual([run.outcome, run.verdict], ['done', 'good']);
  const { runs, stopped } = recordOf(made);
  const failures = failuresOf(made.project.root, made.env);
  assert.deepEqual(runs.map(({ kind, outcome }) => [kind, outcome]), [['build', 'too-long'], ['build', 'done'], ['review', 'done']]);
  assert.deepEqual([runs[1].of, failures, stopped], [runs[0].id, 0, '']);
  assert.ok(Math.abs(run.spentUsd - runs.reduce((sum, one) => sum + one.spentUsd, 0)) < 1e-6, 'counted in full');
  assert.match(inputs(made)[1], /^Go on with the task below/);
  assert.match(inputs(made)[1], CAUSE);
  assert.equal(/API Error/.test(inputs(made).join()), false);
});

test('a rerun that adds nothing, also one the connection cut first, still has its work reviewed', async (t) => {
  for (const isCutToo of [false, true]) {
    const made = await newOn(t, { tasks: [], pauseOf: () => 300 });
    made.tools.plan({ service: 'tooLong', serviceFor: 'build', serviceTimes: 1, partial: 'half.txt' });
    made.now.FAKE_PLAN = 'nothing';
    if (isCutToo) made.tools.plan({ service: 'tooLong', serviceFor: 'build', serviceTimes: 1, partial: 'half.txt', then: { service: 'overloaded', serviceTimes: 2 } });
    made.list.push('TASK-1');
    const [run] = await made.ended(1);
    const { runs } = recordOf(made);
    assert.deepEqual([run.outcome, run.verdict, run.notReviewed], ['done', 'good', undefined], String(isCutToo));
    assert.deepEqual(runs.map(({ kind, outcome }) => [kind, outcome]), [['build', 'too-long'], ...(isCutToo ? [['build', 'overloaded']] : []), ['build', 'done'], ['review', 'done']]);
  }
});

test('cut answers that spend the slice: the work is committed, and the next slice goes on from it', async (t) => {
  const made = await newOn(t, { tasks: [] });
  made.tools.plan({ service: 'cutAtCap', serviceFor: 'build', serviceTimes: 1, partial: 'half.txt' });
  made.list.push('TASK-1');
  const [run] = await made.ended(1);
  await made.service.settled();
  assert.deepEqual([run.outcome, recordOf(made).runs.map(({ kind, outcome }) => `${kind} ${outcome}`)], ['done', ['build cap', 'build done', 'review done']]);
  assert.equal(git(made.project.root, 'show', `${run.branch}:half.txt`), 'half');
  assert.match(inputs(made)[1], /^Go on with the task below/);
});

test('with nothing written the task begins once more, and is told why', async (t) => {
  const made = await newOn(t, { tasks: [] });
  made.tools.plan({ service: 'tooLong', serviceFor: 'build', serviceTimes: 1 });
  made.list.push('TASK-1');
  const [run] = await made.ended(1);
  assert.deepEqual([run.outcome, recordOf(made).runs.map(({ outcome }) => outcome)], ['done', ['too-long', 'done', 'done']]);
  assert.match(inputs(made)[1], /^Do the task/);
  assert.match(inputs(made)[1], CAUSE);
});

test('a second time the task ends, as one failure, and it does not begin again', async (t) => {
  const made = await newOn(t, { tasks: [] });
  made.tools.plan({ service: 'tooLong', partial: 'half.txt' });
  made.list.push('TASK-1');
  const [run] = await made.ended(1);
  await made.service.settled();
  const { runs, stopped, tried } = recordOf(made);
  const failures = failuresOf(made.project.root, made.env);
  assert.deepEqual([run.outcome, runs.map(({ outcome }) => outcome), failures, stopped, tried], ['too-long', ['too-long', 'too-long'], 1, '', ['TASK-1']]);
  assert.ok(made.lines.at(-1).text.includes(i18n.translate('en', 'credit.outcomes')['too-long']));
});

test('a review that was too long comes once more', async (t) => {
  const made = await newOn(t, { tasks: [] });
  made.tools.plan({ service: 'tooLong', serviceFor: 'review', serviceTimes: 1 });
  made.list.push('TASK-1');
  const [run] = await made.ended(1);
  assert.deepEqual([run.outcome, run.verdict, run.notReviewed], ['done', 'good', undefined]);
  assert.deepEqual(recordOf(made).runs.map(({ kind, outcome }) => [kind, outcome]), [['build', 'done'], ['review', 'too-long'], ['review', 'done']]);
});

// The two cut answers of the stand-in on Sonnet: 1000 tokens in and 16000 out each. The next request, at most: in, the last answer's 1000 and
// 16000, what the tools gave back and 16000 more; out, one whole answer.
const CUT_USD = 2 * (1000 * 2 + 16000 * 10) / 1e6;
const nextUsd = (toldBytes) => ((1000 + 16000 + toldBytes + 16000) * 4 + MAX_OUTPUT * 10) / 1e6;

test('our stop for cut tool calls: the sum claude reports counts, with the input of the request it had announced; nothing of its diagnostics is kept', async (t) => {
  for (const [cutCalls, spentUsd, basis] of [
    [{ total: 0.33, isNextAsked: false }, 0.33, 'reported'],
    [{ total: 0.33 }, 0.33 + nextUsd(0), 'highest'],
    // a large tool result within the last cut answer is in the next request's input: its bytes, with the two quotes of the JSON
    [{ total: 0.33, toldBytes: 100000 }, 0.33 + nextUsd(100002), 'highest'],
    // never past what a context holds
    [{ total: 0.33, toldBytes: 1000000 }, 0.33 + worstAnswer('sonnet'), 'highest'],
    // claude tried a request again: the run counts as any that was cut short
    [{ total: 0.33, isRetried: true }, 0.33 + worstAnswer('sonnet'), 'highest'],
    // a sum under what the answers cost by the list prices: never less than those
    [{ total: 0.3, isNextAsked: false }, CUT_USD, 'reported'],
    // a count of tokens that does not hold both answers: the run counts one whole answer more, as any run that was cut short
    [{ total: 0.33, outputTokens: 16000 }, 0.33 + worstAnswer('sonnet'), 'highest'],
  ]) {
    const { run, tools } = newRun(t, 'done', { model: 'sonnet', capUsd: 2 });
    tools.plan({ cutCalls });
    const result = await run.done;
    assert.deepEqual([result.outcome, result.basis, result.message, result.reason, Boolean(result.tip)], ['too-long', basis, '', undefined, true], JSON.stringify(cutCalls));
    assert.ok(Math.abs(result.spentUsd - spentUsd) < 1e-9, `${result.spentUsd}, not ${spentUsd}`);
  }
});

test('after our stop for cut tool calls the one rerun also happens where little credit is left', async (t) => {
  const made = await newOn(t, { tasks: [] });
  // $2.35 of the smallest limit are left: enough for the rerun and the review after the bound, not for one whole answer more
  spend.changeCredit(made.project.root, { capUsd: 5 }, made.env);
  spend.reserve(made.project.root, { id: 'before00', task: 'TASK-99', model: 'sonnet', reserveUsd: 2.65, agreedUsd: 5 }, made.env);
  spend.settle(made.project.root, 'before00', { spentUsd: 2.65, basis: 'reported', outcome: 'done' }, made.env);
  made.tools.plan({ cutCalls: { total: 0.33 } });
  made.list.push('TASK-1');
  const run = (await made.ended(2)).find(({ task }) => task === 'TASK-1'); // the other is the money spent before
  const runs = recordOf(made).runs.filter(({ id }) => id !== 'before00');
  assert.deepEqual([run.outcome, runs.map(({ kind, outcome }) => `${kind} ${outcome}`)], ['done', ['build too-long', 'build done', 'review done']]);
  assert.ok(runs[0].spentUsd >= 0.33, String(runs[0].spentUsd));
});

test('the record takes one more run after a run that was too long, never a third', () => {
  const env = { AGENTDESK_HOME: require('path').join(require('./helpers').tmpDir('credit-long-'), 'desk') };
  const root = require('./helpers').tmpDir();
  spend.changeCredit(root, { enabled: true, capUsd: 100 }, env);
  const take = (id, more = {}) => spend.reserve(root, { id, task: 'TASK-9', model: 'sonnet', reserveUsd: 2, agreedUsd: 100, ...more }, env);
  const end = (id) => spend.settle(root, id, { spentUsd: 0.1, basis: 'reported', outcome: 'too-long', more: id === 'a' }, env);
  take('a'); end('a');
  take('b', { of: 'a' }); end('b');
  assert.throws(() => take('c', { of: 'a' }), { code: 'chain' });
  assert.equal(failuresOf(root, env), 1);
});
