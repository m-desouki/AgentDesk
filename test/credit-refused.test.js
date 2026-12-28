// Runs beside the one that Console refused the key of (TASK-287): what they end with, what is counted for them, and when their tasks come again.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { waitFor, sleep, git, tmpDir } = require('./helpers');
const { KEY, newOn, newService } = require('./support/credit-work');
const spend = require('../plugin/monitor/lib/credit-spend');
const i18n = require('../plugin/monitor/lib/i18n-safe');

const OWNER = i18n.translate('en', 'credit.outcomes').owner;
const LONG_ENOUGH = 600;

// TASK-1 is at work with its task in hand when the key of TASK-2 is refused.
const beside = async (t, first, second = 'badkey', options = {}) => {
  const made = await newOn(t, { plan: first, tasks: ['TASK-1'], atOnce: 2, work: { parallel: true, agents: 3 }, ...options });
  await waitFor(() => made.tools.calls('claude').length === 1, { what: 'the first run has its task', timeoutMs: 60000 });
  made.now.FAKE_PLAN = second;
  made.list.push('TASK-2');
  const runs = await made.ended(2);
  await made.service.settled();
  const of = (list) => list.filter((run) => run.task === 'TASK-1').at(-1);
  const line = made.lines.find(({ ref }) => ref === 'TASK-1').text;
  return { made, one: of(runs), record: of(spend.readCredit(made.project.root, made.env).runs), line };
};
// Another key, another yes: which tasks begin again.
const again = async ({ now, consoleKey, call, ended, service, started }, count) => {
  now.FAKE_PLAN = 'nothing';
  await sleep(5);
  await consoleKey.save(KEY);
  await call('setting', { enabled: true });
  await ended(count);
  await sleep(LONG_ENOUGH);
  await service.settled();
  return started().slice(2).sort();
};

for (const [second, why] of [['badkey', 'bad-key'], ['orgkey', 'org-key']]) {
  test(`a run beside a refused one (${second}) that had no answer yet hears its own: nothing is counted, and its task comes again`, async (t) => {
    const { made, one, record, line } = await beside(t, 'latekey', second);
    assert.deepEqual([one.outcome, one.spentUsd, one.basis, one.endedBy], ['bad-key', 0, 'reported', why]);
    assert.deepEqual([record.outcome, record.spentUsd, record.basis], ['bad-key', 0, 'reported']);
    assert.ok(!line.includes(OWNER), line);
    assert.equal((await made.service.state()).spentUsd, 0);
    assert.deepEqual(await again(made, 4), ['TASK-1', 'TASK-2']);
  });
}

test('a run beside a refused one that hears nothing is ended after a while, says why, counts the worst answer and comes again', async (t) => {
  const { made, one, record, line } = await beside(t, 'mute', 'badkey', { refusalGraceMs: 500 });
  assert.deepEqual([one.outcome, one.basis, one.endedBy, one.spentUsd > 0], ['bad-key', 'highest', 'bad-key', true]);
  assert.deepEqual([record.outcome, record.basis, record.endedBy], ['bad-key', 'highest', 'bad-key']);
  assert.ok(line.includes(i18n.translate('en', 'credit.outcomes')['bad-key']) && !line.includes(OWNER), line);
  assert.equal(made.rows().find((row) => row.task === 'TASK-1').status, 'stopped');
  assert.deepEqual(await again(made, 4), ['TASK-1', 'TASK-2']);
});

test('a run beside a refused one that had an answer is ended at once, counts the worst answer and does not come again', async (t) => {
  const { made, one, line } = await beside(t, 'hang', 'badkey', { refusalGraceMs: 10 * 60 * 1000 });
  assert.deepEqual([one.outcome, one.basis, one.endedBy, one.spentUsd > 0.5], ['bad-key', 'highest', 'bad-key', true]);
  assert.ok(!line.includes(OWNER), line);
  assert.deepEqual(await again(made, 3), ['TASK-2']);
});

test('a run beside a refused one that changed its git link still counts as a failed run', async (t) => {
  const { made, one, record } = await beside(t, 'latetamper');
  assert.deepEqual([one.outcome, record.outcome], ['tampered', 'tampered']);
  assert.equal(JSON.parse(fs.readFileSync(spend.creditFile(made.project.root, made.env), 'utf8')).failures, 2);
});

test('a run beside a refused one that loses the connection while it waits for its refusal ends with the refusal', async (t) => {
  const { made, one, record, line } = await beside(t, 'latenet');
  assert.deepEqual([one.outcome, one.endedBy, record.outcome, one.spentUsd > 0.5], ['bad-key', 'bad-key', 'bad-key', true]);
  assert.ok(line.includes(i18n.translate('en', 'credit.outcomes')['bad-key']), line);
  assert.equal(made.rows().find((row) => row.task === 'TASK-1').status, 'stopped');
});

test('a run that waits for the service with money counted has its line when a refused key ends it', async (t) => {
  const { one, line } = await beside(t, 'netfirst', 'latekey');
  assert.deepEqual([one.outcome, one.spentUsd > 0.5], ['bad-key', true]);
  assert.ok(line.includes(i18n.translate('en', 'credit.outcomes')['bad-key']), line);
});

const STOPS = i18n.translate('en', 'credit.stops');
const stored = (made) => JSON.parse(fs.readFileSync(spend.creditFile(made.project.root, made.env), 'utf8'));

test('a run that a wrong payer beside it ended is recorded as that, not as the owner\'s stop, and is no failed run', async (t) => {
  const { made, one, record, line } = await beside(t, 'hang', 'payer');
  assert.deepEqual([one.outcome, one.endedBy], ['wrong-payer', 'wrong-payer']);
  assert.deepEqual([record.outcome, record.endedBy], ['wrong-payer', 'wrong-payer']);
  assert.deepEqual([stored(made).failures, stored(made).stopped], [1, 'wrong-payer']);
  assert.ok(line.includes(STOPS['wrong-payer']) && !line.includes(OWNER), line);
  assert.equal(made.rows().find((row) => row.task === 'TASK-1').status, 'stopped');
});

test('a run beside a wrong payer that had a wrong payer itself counts as a failed run', async (t) => {
  const made = await newOn(t, { plan: 'heldpayer', tasks: ['TASK-1'], atOnce: 2, work: { parallel: true, agents: 3 } });
  made.now.FAKE_RELEASE = path.join(tmpDir(), 'release');
  t.after(() => fs.writeFileSync(made.now.FAKE_RELEASE, ''));
  await waitFor(() => made.tools.calls('claude').length === 1, { what: 'the first run has its task', timeoutMs: 60000 });
  made.now.FAKE_PLAN = 'payer';
  made.list.push('TASK-2');
  await made.ended(1); // the second one has ended the first, whose own result is not in yet
  fs.writeFileSync(made.now.FAKE_RELEASE, '');
  const runs = await made.ended(2);
  await made.service.settled();
  const one = runs.find((run) => run.task === 'TASK-1');
  const record = spend.readCredit(made.project.root, made.env).runs.find((run) => run.task === 'TASK-1');
  assert.deepEqual([one.outcome, one.endedBy, record.outcome, record.endedBy], ['wrong-payer', undefined, 'wrong-payer', undefined]);
  assert.deepEqual([stored(made).failures, stored(made).stopped], [2, 'wrong-payer']);
  assert.equal(made.rows().find((row) => row.task === 'TASK-1').status, 'failed');
});

test('a run that a changed git link beside it ended is recorded as that, is no failed run, and its own folder is still trusted', async (t) => {
  const made = await newOn(t, { plan: 'done', tasks: ['TASK-1'], atOnce: 2, work: { parallel: true, agents: 3 } });
  made.tools.plan({ runs: { review: 'hang' } });
  await waitFor(() => made.tools.calls('claude').length === 2, { what: 'the first run is in its review', timeoutMs: 60000 });
  made.now.FAKE_PLAN = 'pointer';
  made.list.push('TASK-2');
  const runs = await made.ended(2);
  await made.service.settled();
  const one = runs.find((run) => run.task === 'TASK-1');
  assert.deepEqual([one.outcome, one.endedBy, one.notReviewed], ['tampered', 'tampered', 'run']);
  const [build, review] = stored(made).runs.filter((run) => run.task === 'TASK-1');
  assert.deepEqual([build.endedBy, review.outcome], ['tampered', 'tampered']);
  assert.deepEqual([stored(made).failures, stored(made).stopped], [1, 'tampered']);
  const line = made.lines.find(({ ref }) => ref === 'TASK-1').text;
  assert.ok(line.includes(STOPS.tampered) && !line.includes(i18n.translate('en', 'credit.outcomes').tampered), line);

  // merged: the page can tell only when it may look into the folder, which it does not for a run that changed its link
  git(made.project.root, 'merge', '--no-ff', '-m', 'merge', one.branch);
  const shownAs = async (service) => (await service.state()).runs.find((run) => run.task === 'TASK-1');
  await waitFor(async () => (await shownAs(made.service)).review === 'merged', { what: 'the merged work is seen', timeoutMs: 60000 });
  made.service.close();
  const later = newService(t, { tasks: [], project: made.project, env: made.env });
  await waitFor(async () => (await shownAs(later.service)).review === 'merged', { what: 'also after a restart', timeoutMs: 60000 });
  const again = await shownAs(later.service);
  assert.deepEqual([again.outcome, again.endedBy, again.notReviewed], ['tampered', 'tampered', 'run']);
});
