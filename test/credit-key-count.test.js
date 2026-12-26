// The limit of the work on Console credit counts each key on its own (lib/credit-spend.js keyNow): a new key starts a fresh count, the same
// key added again goes on with its own, and no part of a key is in any file or line this writes. Stand-in programs only, made-up keys.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./helpers');
const { makeTools } = require('./support/credit-tools');
const { homeEnv, macKey, newService } = require('./support/credit-work');
const { waitFor } = require('./helpers');
const spend = require('../plugin/monitor/lib/credit-spend');
const { createConsoleKey } = require('../plugin/monitor/lib/console-key');
const { waitingMonitors, giveKey } = require('../plugin/monitor/lib/key-hand-over');
const { createKeyOwner } = require('../plugin/monitor/lib/key-owners');

const SKIP = process.platform === 'win32' && 'no credit on Windows: its record needs file owners';
const KEY_A = `sk-ant-api03-${'Fake_KeyA-0123456789abcde'.repeat(3)}`;
const KEY_B = `sk-ant-api03-${'Fake_KeyB-fedcba987654321'.repeat(3)}`;
const take = (id, reserveUsd) => ({ id, task: `TASK-${id}`, model: 'sonnet', reserveUsd, agreedUsd: 100 });
const spent = (root, env, id, usd, now = Date.now()) => {
  spend.reserve(root, take(id, usd), env, now);
  spend.settle(root, id, { spentUsd: usd, basis: 'reported', outcome: 'done' }, env, now);
};
const sums = (root, env, now) => { const { spentUsd, allUsd, leftUsd } = spend.readCredit(root, env, now); return { spentUsd, allUsd, leftUsd }; };
// No piece of a key of 12 characters or more, so a cut one counts too.
const assertNoKey = (text, where) => {
  for (const key of [KEY_A, KEY_B]) for (let i = 0; i + 12 <= key.length; i += 4) assert.equal(text.includes(key.slice(i, i + 12)), false, `a key is in ${where}`);
  assert.equal(/sk-ant/.test(text), false, `the start of a key is in ${where}`);
};
const allText = (dir) => fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).map((e) => fs.readFileSync(path.join(e.parentPath || e.path, e.name), 'utf8')).join('\n');

test('a new key starts a fresh count; what the old key spent stays in the record but no longer counts', { skip: SKIP }, async () => {
  const env = homeEnv(); const root = tmpDir(); const tools = makeTools(tmpDir()); const key = macKey(tools, env, root);
  spend.changeCredit(root, { enabled: true, capUsd: 45 }, env);
  await key.save(KEY_A);
  spent(root, env, '1', 30); spent(root, env, '2', 14);
  assert.deepEqual(sums(root, env), { spentUsd: 44, allUsd: 44, leftUsd: 1 });
  assert.throws(() => spend.reserve(root, take('3', 1.38), env), { code: 'cap' }, 'the first key used up its limit');
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  await key.save(KEY_B);
  assert.deepEqual(sums(root, env), { spentUsd: 0, allUsd: 44, leftUsd: 45 }, 'another key: a fresh count');
  const { since } = spend.readCredit(root, env);
  assert.equal(since, (await key.status()).since, 'the count starts when the key was added');
  spent(root, env, '3', 5);
  assert.deepEqual(sums(root, env), { spentUsd: 5, allUsd: 49, leftUsd: 40 });
  const runs = spend.readCredit(root, env).runs;
  assert.equal(runs.length, 3, 'the old key\'s runs stay in the record');
  assert.equal(new Set(runs.map((run) => run.key)).size, 2, 'each run carries the tag of its key');
  // without any key, nothing tells the counts apart: everything counts, as before
  await key.remove();
  assert.deepEqual(sums(root, env).spentUsd, 49);
});

test('the same key deleted and added again goes on with its own count; so does the first key after another one', { skip: SKIP }, async () => {
  const env = homeEnv(); const root = tmpDir(); const tools = makeTools(tmpDir()); const key = macKey(tools, env, root);
  spend.changeCredit(root, { enabled: true, capUsd: 45 }, env);
  await key.save(KEY_A);
  spent(root, env, '1', 40);
  await key.remove();
  await key.save(KEY_A);
  assert.deepEqual(sums(root, env), { spentUsd: 40, allUsd: 40, leftUsd: 5 }, 'the same key again: no fresh count');
  assert.throws(() => spend.reserve(root, take('2', 6), env), { code: 'cap' });
  await key.save(KEY_B);
  spent(root, env, '2', 3);
  await key.save(KEY_A);
  assert.deepEqual(sums(root, env), { spentUsd: 40, allUsd: 43, leftUsd: 5 }, 'back to the first key: its own count, not the other\'s');
  // a key typed in a terminal, never stored, is told apart the same way
  createKeyOwner({ root, env }).takeTyped(KEY_B);
  assert.equal(sums(root, env).spentUsd, 3);
});

test('the count of a key goes on after its runs are folded into sums, and the current key\'s sum is always kept', { skip: SKIP }, async () => {
  const env = homeEnv(); const root = tmpDir(); const tools = makeTools(tmpDir()); const key = macKey(tools, env, root);
  spend.changeCredit(root, { enabled: true, capUsd: 1000 }, env);
  await key.save(KEY_A);
  const start = Date.parse('2026-11-02T00:00:00Z');
  for (let i = 0; i < 30; i += 1) spent(root, env, `a${i}`, 1, start + i * 1000);
  // a month later: the runs of November beyond SHOWN_RUNS are folded into the sums of their month and of their key
  const later = Date.parse('2026-12-20T00:00:00Z');
  spent(root, env, 'b1', 2, later);
  const stored = JSON.parse(fs.readFileSync(spend.creditFile(root, env), 'utf8'));
  const [tag] = Object.keys(stored.keys);
  assert.deepEqual([Object.keys(stored.keys).length, stored.keys[tag].usd, stored.keys[tag].since], [1, 11, new Date(start).toISOString()]);
  assert.deepEqual(sums(root, env, later), { spentUsd: 32, allUsd: 32, leftUsd: 968 });
  assert.equal(spend.readCredit(root, env, later).since, new Date(start).toISOString(), 'since the first run of this key, folded or not');
  await key.save(KEY_B);
  assert.equal(sums(root, env, later).spentUsd, 0);
});

test('a run from before runs had a tag counts for the current key only when it began after that key was added', { skip: SKIP }, async () => {
  const env = homeEnv(); const root = tmpDir(); const tools = makeTools(tmpDir()); const key = macKey(tools, env, root);
  spend.changeCredit(root, { enabled: true, capUsd: 45 }, env);
  spent(root, env, '1', 30, Date.parse('2026-12-24T10:00:00Z')); // no key noted: as a record from before this change has it
  await key.save(KEY_A);
  const since = Date.parse((await key.status()).since);
  assert.deepEqual(sums(root, env), { spentUsd: 0, allUsd: 30, leftUsd: 45 }, 'spent before the key was added: not this key\'s');
  // an untagged run after the key was added, as written by a monitor from before this change that is still running
  const file = spend.creditFile(root, env);
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  record.runs.push({ ...record.runs[0], id: '2', task: 'TASK-2', at: new Date(since + 1000).toISOString(), spentUsd: 4 });
  fs.writeFileSync(file, JSON.stringify(record), { mode: 0o600 });
  assert.deepEqual(sums(root, env, since + 2000), { spentUsd: 4, allUsd: 34, leftUsd: 41 });
  // a tag that is not one is dropped when the record is read, and the run is then one without a tag
  record.runs[1].key = 'sk-not-a-tag'; fs.writeFileSync(file, JSON.stringify(record), { mode: 0o600 });
  assert.equal(sums(root, env, since + 2000).spentUsd, 4);
});

test('no part of a key is in the record, the note of the keys, the state or any line printed while the count changes', { skip: SKIP }, async (t) => {
  const env = homeEnv(); const root = tmpDir(); const tools = makeTools(tmpDir()); const key = macKey(tools, env, root);
  const printed = [];
  for (const name of ['log', 'error', 'warn', 'info']) t.mock.method(console, name, (...args) => { printed.push(args.map(String).join(' ')); });
  const writes = [];
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream);
    t.mock.method(stream, 'write', (chunk, ...rest) => { writes.push(String(chunk)); return write(chunk, ...rest); });
  }
  spend.changeCredit(root, { enabled: true, capUsd: 45 }, env);
  await key.save(KEY_A);
  spent(root, env, '1', 3);
  await key.remove(); await key.save(KEY_A); await key.save(KEY_B);
  createKeyOwner({ root, env }).takeTyped(KEY_A);
  spent(root, env, '2', 2);
  const answer = JSON.stringify(spend.readCredit(root, env));
  t.mock.restoreAll();
  assertNoKey(allText(env.AGENTDESK_HOME), 'our folder');
  assertNoKey(answer, 'what readCredit answers');
  assertNoKey(printed.join('\n'), 'a printed line');
  assertNoKey(writes.join(''), 'stdout or stderr');
  // the tag is not the fingerprint either: the record holds a hash of it alone
  const owners = JSON.parse(fs.readFileSync(path.join(path.dirname(spend.creditFile(root, env)), 'key-owners.json'), 'utf8'));
  const prints = Object.values(owners.projects).map((entry) => entry.held.print);
  const record = fs.readFileSync(spend.creditFile(root, env), 'utf8');
  for (const print of prints) assert.equal(record.includes(print.slice(0, 32)), false, 'the fingerprint is in the record');
});

const ownersOf = (root, env) => path.join(path.dirname(spend.creditFile(root, env)), 'key-owners.json');
const editPrint = (root, env, print) => {
  const file = ownersOf(root, env);
  const owners = JSON.parse(fs.readFileSync(file, 'utf8'));
  const entry = owners.projects[spend.projectIdOf(root)];
  const before = entry.held.print;
  entry.held.print = print; // since, mode and slot stay: the key still looks like the one of the yes
  fs.writeFileSync(file, JSON.stringify(owners), { mode: 0o600 });
  return before;
};

test('another program that edits only the fingerprint in the note of the keys ends the yes and does not start the count again', { skip: SKIP }, async (t) => {
  const made = newService(t, { tasks: ['TASK-1', 'TASK-2'] });
  const { project: { root }, env, consoleKey, call, service, started } = made;
  await consoleKey.save(KEY_A); // first: without a key the service turns the work off
  spend.changeCredit(root, { enabled: true, capUsd: 45 }, env); // on, but without a yes nothing starts
  spent(root, env, '1', 44); // this key used up its limit: no run fits in what is left
  assert.equal((await call('setting', { enabled: true })).code, 200);
  assert.equal((await service.state()).isReady, true);
  const right = editPrint(root, env, 'ab'.repeat(32));
  assert.equal(sums(root, env).spentUsd, 0, 'what the note says now would be a fresh count');
  await waitFor(async () => !(await service.state()).isReady, { what: 'the yes to end' });
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  assert.deepEqual(started(), [], 'nothing started on the count of another key');
  assert.equal(spend.readCredit(root, env).runs.length, 1);
  // a new yes is not given either while the note names another key than the one that is read
  const again = await call('setting', { enabled: true });
  assert.deepEqual([again.code, again.error], [409, 'key-changed']);
  assert.equal((await service.state()).isReady, false);
  // and the tag of the key is worked out from the key, so a run reserved with the yes counts what that key spent
  const tag = createKeyOwner({ root, env }).countTag(KEY_A);
  assert.throws(() => spend.reserve(root, { ...take('2', 1.38), key: { tag, since: new Date().toISOString() } }, env), { code: 'key' });
  editPrint(root, env, right);
  assert.equal(spend.keyNow(root, env).tag, tag);
  assert.equal(sums(root, env).spentUsd, 44, 'the right note: the count is where it was');
  assert.throws(() => spend.reserve(root, { ...take('2', 1.38), key: spend.keyNow(root, env) }, env), { code: 'cap' });
});

test('an edited print refuses the yes with its own code, and deleting and adding the key again keeps the count', { skip: SKIP }, async (t) => {
  const { project: { root }, env, consoleKey, tools, call, service, started } = newService(t, { tasks: ['TASK-1'] });
  await consoleKey.save(KEY_A);
  spend.changeCredit(root, { enabled: true, capUsd: 45 }, env);
  spent(root, env, '1', 44);
  editPrint(root, env, 'ab'.repeat(32));
  const refusal = await call('setting', { enabled: true });
  assert.deepEqual([refusal.code, refusal.error], [409, 'key-changed']);
  tools.plan({ confirm: 'yes', typed: KEY_A }); // the windows of the remedy
  assert.equal((await call('key', { do: 'delete' })).code, 200);
  assert.equal((await call('key', { do: 'add' })).code, 200);
  assert.equal((await call('setting', { enabled: true })).code, 200);
  assert.equal((await service.state()).isReady, true);
  assert.equal(sums(root, env).spentUsd, 44, 'the count stayed');
  assert.deepEqual(started(), []);
});

const editNote = (root, env, change) => {
  const owners = JSON.parse(fs.readFileSync(ownersOf(root, env), 'utf8'));
  change(owners, owners.projects[spend.projectIdOf(root)].held);
  fs.writeFileSync(ownersOf(root, env), JSON.stringify(owners), { mode: 0o600 });
};
// What the next yes answers: a new salt names the key differently, a new `since` it takes.
for (const [name, change, next] of [
  ['salt', (owners) => { owners.salt = 'cd'.repeat(32); }, [409, 'key-changed']],
  ['since', (owners, held) => { held.since = new Date(Date.parse(held.since) + 1000).toISOString(); }, [200, undefined]],
]) {
  test(`an edit of only the ${name} in the note of the keys ends the yes and starts nothing`, { skip: SKIP }, async (t) => {
    const { project: { root }, env, consoleKey, call, service, list, started } = newService(t, { tasks: [] });
    await consoleKey.save(KEY_A);
    spend.changeCredit(root, { capUsd: 45 }, env);
    assert.equal((await call('setting', { enabled: true })).code, 200);
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    assert.equal((await service.state()).isReady, true, 'an untouched note leaves the yes');
    editNote(root, env, change);
    await waitFor(async () => !(await service.state()).isReady, { what: 'the yes to end' });
    list.push('TASK-1'); // a task that a yes would start
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    assert.deepEqual([started(), spend.readCredit(root, env).runs], [[], []]);
    const again = await call('setting', { enabled: true });
    assert.deepEqual([again.code, again.error], next);
  });
}

test('a salt edited while the task is being read, after the yes was checked, starts no run', { skip: SKIP }, async (t) => {
  let edit = null;
  let edited = false;
  const readTask = async (id) => {
    if (edit) { edit(); edit = null; edited = true; } // inside the start: the yes was checked before this read
    return { id, title: `Fix ${id}`, description: 'The total is wrong.', acceptanceCriteria: [{ text: 'It adds up' }], status: 'To Do', labels: ['credit-ok'] };
  };
  const { project: { root }, env, consoleKey, call, service, list, started } = newService(t, { tasks: [], readTask });
  await consoleKey.save(KEY_A);
  spend.changeCredit(root, { capUsd: 45 }, env);
  assert.equal((await call('setting', { enabled: true })).code, 200);
  edit = () => editNote(root, env, (owners) => { owners.salt = 'cd'.repeat(32); });
  list.push('TASK-1');
  service.look();
  await waitFor(() => edited, { what: 'the task to be read' });
  await waitFor(async () => !(await service.state()).isReady, { what: 'the yes to end' });
  await service.settled();
  assert.deepEqual([started(), spend.readCredit(root, env).runs], [[], []]);
});

for (const [name, spoil, code] of [['names another key', (root, env) => editPrint(root, env, 'ab'.repeat(32)), 'key-changed'], ['cannot be read', (root, env) => fs.writeFileSync(ownersOf(root, env), 'not json'), 'key-record']]) {
  test(`a key typed in a terminal and a note that ${name}: the page is told why nothing started`, { skip: SKIP }, async (t) => {
    const { env, call, service, started } = newService(t, { typedKeyMs: 4000, tasks: ['TASK-1'], keyOf: (_tools, home, root) => {
      const key = createConsoleKey({ root, env: home, platform: 'linux', programs: {} });
      // another program writes between the key being taken and the yes
      return { ...key, takeTyped: async (typed) => { const since = await key.takeTyped(typed); spoil(root, home); return since; } };
    } });
    await call('setting', { enabled: true });
    const [waiting] = await waitFor(() => { const all = waitingMonitors(env); return all.length && all; }, { what: 'the question' });
    assert.equal(await giveKey(waiting, KEY_A), true);
    await waitFor(async () => (await service.state()).typedError === code, { what: code });
    assert.deepEqual([(await service.state()).isReady, started()], [false, []]);
    await call('setting', { enabled: false });
    assert.equal((await service.state()).typedError, '');
  });
}

test('a run is tagged with the key of the yes: another key saved just before the reservation refuses it rather than count it elsewhere', { skip: SKIP }, async () => {
  const env = homeEnv(); const root = tmpDir(); const tools = makeTools(tmpDir()); const key = macKey(tools, env, root);
  spend.changeCredit(root, { enabled: true, capUsd: 45 }, env);
  await key.save(KEY_A);
  const ofYes = spend.keyNow(root, env);
  assert.equal(key.countTag(KEY_A), ofYes.tag, 'the tag of the key in memory is the one the note gives');
  assert.notEqual(key.countTag(KEY_B), ofYes.tag);
  spent(root, env, '1', 40);
  await key.save(KEY_B); // between the look at the key and the reservation
  assert.throws(() => spend.reserve(root, { ...take('2', 1.38), key: ofYes }, env), { code: 'key' });
  assert.equal(spend.readCredit(root, env).runs.length, 1, 'nothing was reserved');
  spend.reserve(root, { ...take('2', 1.38), key: spend.keyNow(root, env) }, env);
  assert.equal(spend.readCredit(root, env).runs.at(-1).key, key.countTag(KEY_B));
  // without a key nothing is told apart: a yes without a tag reserves only while the note names none
  await key.remove();
  assert.equal(spend.keyNow(root, env), null);
  spend.reserve(root, { ...take('3', 1.38), key: null }, env);
  assert.equal(spend.readCredit(root, env).runs.at(-1).key, undefined);
});
