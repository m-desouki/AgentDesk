// Work on the owner's Console credit: the key store, the spend record, the run, the one yes and what starts after it (lib/console-key.js,
// credit-spend.js, credit-run.js, credit-claims.js, credit-service.js, scheduler/credit-fit.js, credit-key.js). Stand-in programs only: no keychain, no window, no request to Anthropic, a made-up key.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, spawnSync, execFile } = require('child_process');
const { makeProject, startScript, runScript, waitFor, tmpDir, pageCookie, git, sleep, projectEnv, MONITOR_DIR, PLUGIN_DIR, freshPort } = require('./helpers');
const { pidAlive } = require('../plugin/monitor/lib/pid-alive');
const { makeTools } = require('./support/credit-tools');
const { KEY, homeEnv, macKey, refused, newRun, newService, newOn } = require('./support/credit-work');
const { createConsoleKey, keyProblem } = require('../plugin/monitor/lib/console-key');
const spend = require('../plugin/monitor/lib/credit-spend');
const runner = require('../plugin/monitor/lib/credit-run');
const { MODELS, reserveFor } = require('../plugin/monitor/lib/credit-models');
const { openKeyChannel, ownsConnection } = require('../plugin/monitor/lib/key-channel');
const claims = require('../plugin/monitor/lib/credit-claims');
const { hostThere } = require('../plugin/monitor/lib/credit-host-file');
const { removeLeftovers } = require('../plugin/monitor/lib/credit-leftovers');
const { creditTasks } = require('../plugin/monitor/lib/scheduler/credit-fit');
const { unfinishedTasks } = require('../plugin/monitor/lib/scheduler/unfinished');
const { waitForKey, waitingMonitors, giveKey } = require('../plugin/monitor/lib/key-hand-over');

// No piece of the key of 12 characters or more, so a cut one counts too.
const assertNoKey = (text, where) => { for (let i = 0; i + 12 <= KEY.length; i += 4) assert.equal(text.includes(KEY.slice(i, i + 12)), false, `the key is in ${where}`); };
const allText = (dir, skip = []) => fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((e) => e.isFile() && !skip.some((s) => path.join(e.parentPath || e.path, e.name).startsWith(s))).map((e) => fs.readFileSync(path.join(e.parentPath || e.path, e.name), 'utf8')).join('\n');

test('what counts as a usable key', () => {
  assert.deepEqual([KEY, '', `sk-ant-oat01-${'a'.repeat(40)}`, `sk-ant-admin01-${'a'.repeat(40)}`, 'sk-ant-short', `${KEY}" -T x`, undefined].map(keyProblem), ['', 'empty', 'subscription', 'admin', 'shape', 'shape', 'empty']);
});

test('macOS: the key goes to the keychain over stdin, no program is trusted with it, and only { saved, since, mode } is ever said', async () => {
  const tools = makeTools(tmpDir()); const env = homeEnv(); const key = macKey(tools, env);
  assert.deepEqual(await key.status(), { saved: false, since: null, mode: 'keychain' });
  tools.plan({ typed: KEY });
  const status = await key.addFromDialog();
  assert.deepEqual([status.saved, Date.now() - Date.parse(status.since) < 60000, Object.keys(status)], [true, true, ['saved', 'since', 'mode']]);
  const written = tools.calls('security').find((call) => call.args[0] === '-i');
  assert.match(written.input.replaceAll(KEY, 'KEY'), /^add-generic-password -a agentdesk-[0-9a-f]{32}-a -s "AgentDesk Console key" -T "" -w KEY\n$/);
  for (const call of tools.calls()) { assertNoKey(call.args.join(' '), 'a command line'); assertNoKey(JSON.stringify(call.env), 'an environment'); }
  assertNoKey(allText(env.AGENTDESK_HOME), 'our folder');
  assert.equal((await key.remove()).saved, false);
  assert.deepEqual(tools.items(), []);
});

test('macOS: our own window always comes first, however long the keychain takes; without a yes the key is not read', async () => {
  const tools = makeTools(tmpDir()); const key = macKey(tools, homeEnv());
  const reads = () => tools.calls('security').filter((call) => call.args.includes('-w')).length;
  await assert.rejects(key.readAfterYes('?', 'Yes'), refused('no-key'));
  assert.equal(tools.asked().length, 0, 'no question for a key that is not there');
  await key.save(KEY);
  for (const [readMs, count] of [[2500, 1], [0, 2]]) {
    tools.plan({ readMs });
    assert.equal(await key.readAfterYes('Run "it" \\ now?', 'Yes'), KEY);
    assert.equal(tools.asked().length, count);
  }
  const order = tools.calls().filter(({ me, args }) => me === 'osascript' || args.includes('-w')).map(({ me }) => me);
  assert.deepEqual(order, ['osascript', 'security', 'osascript', 'security']);
  assert.equal(tools.asked()[0], 'Run \\"it\\" \\\\ now?');
  const before = reads();
  for (const [plan, code] of [[{ confirm: 'no' }, 'refused'], [{ confirm: 'gone' }, 'no-answer']]) { tools.plan(plan); await assert.rejects(key.readAfterYes('?', 'Yes'), refused(code)); await assert.rejects(key.remove(), refused(code)); }
  assert.deepEqual([reads(), (await key.status()).saved, tools.items()], [before, true, [KEY]], 'nothing read, nothing deleted');
  tools.plan({ deny: true });
  await assert.rejects(key.readAfterYes('?', 'Yes'), refused('refused'));
  tools.dropItems();
  await assert.rejects(key.readAfterYes('?', 'Yes'), refused('no-key'));
  assert.equal((await key.status()).saved, false, 'an item that is gone is not said to be there');
});

test('a key that was not taken, a cancelled window and a wrong key save nothing', async () => {
  const tools = makeTools(tmpDir()); const key = macKey(tools, homeEnv());
  for (const [plan, code] of [[{}, 'refused'], [{ typed: '' }, 'no-answer'], [{ typed: 'hello' }, 'key-shape'], [{ typed: KEY, storeFails: true }, 'not-saved']]) {
    tools.plan(plan);
    await assert.rejects(key.addFromDialog(), refused(code));
    assert.equal((await key.status()).saved, false, code);
  }
});

test('Linux: secret-tool with a window that asks before every read; without a service or a window nothing is stored', async () => {
  const tools = makeTools(tmpDir()); const env = homeEnv();
  const root = tmpDir(); const linux = (programs) => createConsoleKey({ root, env, platform: 'linux', programs });
  const key = linux(tools.linux);
  await key.save(KEY);
  assert.equal(tools.calls('secret-tool').find((call) => call.args[0] === 'store').input, KEY);
  assert.equal(await key.readAfterYes('Run?', 'Yes'), KEY);
  assert.equal(tools.calls('zenity').length, 1);
  tools.plan({ confirm: 'no' });
  const reads = tools.calls('secret-tool').length;
  await assert.rejects(key.readAfterYes('Run?', 'Yes'), refused('refused'));
  assert.equal(tools.calls('secret-tool').length, reads, 'not read before the answer');
  tools.plan({ noService: true });
  for (const other of [linux(tools.linux), linux({ 'secret-tool': tools.linux['secret-tool'] }), linux({})]) {
    assert.deepEqual(await other.status(), { saved: false, since: null, mode: 'typed' });
    await assert.rejects(other.save(KEY), refused('no-store'));
    await assert.rejects(other.addFromDialog(), refused('no-window'));
  }
  for (const call of tools.calls()) assertNoKey(call.args.join(' '), 'a command line');
});

test('in a test run the real programs are never found', async () => {
  assert.equal(await createConsoleKey({ env: { ...homeEnv(), AGENTDESK_NO_SYSTEM_KEY: '1' } }).mode(), 'typed');
  assert.equal(await createConsoleKey({ env: { ...homeEnv(), NODE_TEST_CONTEXT: 'child' } }).mode(), 'typed');
});

const NO_LIMITS = [1, 4, 10001, 20000, -5, 7.5, '20', null, NaN];
const take = (id, reserveUsd, more = {}) => ({ id, task: `TASK-${id}`, model: 'sonnet', reserveUsd, agreedUsd: 100, ...more });
test('the spend record: off at first, reservations count, the limit holds, also into the next month', () => {
  const env = homeEnv(); const root = tmpDir();
  const december = Date.parse('2026-12-31T23:00:00Z'); const january = december + 2 * 3600 * 1000;
  assert.throws(() => spend.reserve(root, take('1', 1), env, december), { code: 'off' });
  spend.changeCredit(root, { enabled: true }, env, december);
  spend.reserve(root, take('1', 3), env, december);
  assert.throws(() => spend.reserve(root, take('2', 7.01), env, december), { code: 'cap' });
  assert.throws(() => spend.reserve(root, take('2', 3, { agreedUsd: 5 }), env, december), { code: 'cap' }, 'a limit nobody said yes to counts for nothing');
  spend.reserve(root, take('2', 7), env, december);
  spend.settle(root, '1', { spentUsd: 0.1, basis: 'reported', outcome: 'done' }, env, december);
  spend.settle(root, '1', { spentUsd: 0, basis: 'reported', outcome: 'done' }, env, december); // a second time changes nothing
  const sums = (now) => { const { spentUsd, reservedUsd, leftUsd, monthUsd } = spend.readCredit(root, env, now); return [spentUsd, reservedUsd, leftUsd, monthUsd]; };
  assert.deepEqual([sums(december), sums(january)], [[0.1, 7, 2.9, 0.1], [0.1, 7, 2.9, 0]], 'what was spent and what is set aside count on');
  spend.settle(root, '2', { spentUsd: 2.5, basis: 'highest', outcome: 'owner' }, env, january);
  assert.deepEqual([sums(january), sums(december)], [[2.6, 0, 7.4, 0], [2.6, 0, 7.4, 2.6]], 'a run belongs to the month it started in');
  for (const bad of [...NO_LIMITS.map((capUsd) => ({ capUsd })), { enabled: 'yes' }, {}, { runs: [] }, { enabled: true, tried: [] }, { stopped: 'x' }]) assert.throws(() => spend.changeCredit(root, bad, env), TypeError);
  assert.equal(fs.existsSync(path.join(root, '.agentdesk')), false);
  assert.equal(fs.statSync(spend.creditFile(root, env)).mode & 0o777, 0o600);
});

test('the spend record: 24 months one by one, older ones as one sum; an old record loads and the total in all stays', () => {
  const env = homeEnv(); const root = tmpDir(); const now = Date.parse('2030-01-15T00:00:00Z');
  spend.changeCredit(root, { enabled: true }, env, now);
  const file = spend.creditFile(root, env);
  const months = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`${2026 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`, 1]));
  const old = { ...JSON.parse(fs.readFileSync(file, 'utf8')), months, since: '2026-01-01T00:00:00.000Z' };
  delete old.older; // as written before there was one
  fs.writeFileSync(file, JSON.stringify(old), { mode: 0o600 });
  assert.equal(spend.readCredit(root, env, now).spentUsd, 40);
  spend.changeCredit(root, { capUsd: 20 }, env, now);
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual([Object.keys(stored.months).length, stored.older, stored.months['2027-05'], stored.months['2027-04']], [24, 16, 1, undefined]);
  spend.changeCredit(root, { capUsd: 10 }, env, now);
  const { spentUsd, since, leftUsd } = spend.readCredit(root, env, now);
  assert.deepEqual([leftUsd, spentUsd, since, JSON.parse(fs.readFileSync(file, 'utf8')).older], [0, 40, '2026-01-01T00:00:00.000Z', 16]);
  fs.writeFileSync(file, JSON.stringify({ ...stored, older: -1 }), { mode: 0o600 });
  assert.match(spend.readCredit(root, env, now).problem, /unusable/);
});

test('the spend record: the month it is now is never folded into the older sum, also with 24 months after it', () => {
  const env = homeEnv(); const root = tmpDir(); const now = Date.parse('2026-12-15T00:00:00Z');
  spend.changeCredit(root, { enabled: true }, env, now);
  const file = spend.creditFile(root, env);
  const later = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`${2090 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`, 1]));
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), months: { ...later, '2026-12': 9, '2026-11': 2 } }), { mode: 0o600 });
  spend.changeCredit(root, { capUsd: 20 }, env, now);
  const { monthUsd, leftUsd, spentUsd } = spend.readCredit(root, env, now);
  assert.deepEqual([monthUsd, leftUsd, spentUsd, JSON.parse(fs.readFileSync(file, 'utf8')).older], [9, 0, 35, 2]);
});

test('the limit is a total: used up in December it is used up in January, in every other month, and by any clock', () => {
  const env = homeEnv(); const root = tmpDir();
  const december = Date.parse('2026-12-31T23:59:00Z'); const january = Date.parse('2027-01-01T00:01:00Z');
  const refusedAt = (id, now, usd = 1.46) => assert.throws(() => spend.reserve(root, take(id, usd), env, now), { code: 'cap' }, new Date(now).toISOString());
  const spent = (id, usd, now) => { spend.reserve(root, take(id, usd), env, now); spend.settle(root, id, { spentUsd: usd, basis: 'reported', outcome: 'done' }, env, now); };
  spend.changeCredit(root, { enabled: true }, env, december);
  spent('1', 6, december);
  spend.reserve(root, take('2', 3), env, december);
  refusedAt('3', january); // 6 spent, 3 set aside by a run that goes on over the turn of the year
  spend.settle(root, '2', { spentUsd: 3, basis: 'reported', outcome: 'done' }, env, january);
  for (const now of [january, Date.parse('2027-02-01T00:00:00Z'), Date.parse('2020-01-01T00:00:00Z'), Date.parse('2099-12-31T23:59:59Z')]) refusedAt('3', now);
  // nothing but a higher limit gives room: not off and on, not the end of a stop, not the same limit again
  for (const change of [{ enabled: false }, { enabled: true, stopped: '' }, { capUsd: 5 }, { capUsd: 10 }]) { spend.changeCredit(root, change, env, january); assert.ok(spend.readCredit(root, env, january).leftUsd <= 1); }
  refusedAt('3', january);
  spend.changeCredit(root, { capUsd: 20 }, env, january);
  assert.throws(() => spend.reserve(root, take('3', 1.46, { agreedUsd: 10 }), env, january), { code: 'cap' }, 'not before the yes to it');
  spent('3', 1.46, january);
  assert.equal(spend.readCredit(root, env, january).leftUsd, 9.54);
});

test('the limit is a total: also after so many runs that they are sums of months, and with a clock that jumps between them', () => {
  const env = homeEnv(); const root = tmpDir(); let n = 0;
  const run = (at) => { n += 1; spend.reserve(root, take(String(n), 0.1), env, Date.parse(at)); spend.settle(root, String(n), { spentUsd: 0.1, basis: 'reported', outcome: 'done' }, env, Date.parse(at)); };
  spend.changeCredit(root, { enabled: true }, env, Date.parse('2026-12-01T00:00:00Z'));
  for (let i = 0; i < 100; i += 1) run(`${[2026, 2090, 2001, 2027][i % 4] + (i % 30)}-${String((i % 12) + 1).padStart(2, '0')}-28T00:00:00Z`);
  const file = JSON.parse(fs.readFileSync(spend.creditFile(root, env), 'utf8'));
  assert.ok(file.runs.length < 100 && Object.keys(file.months).length > 0 && file.older > 0, 'folded both ways');
  assert.deepEqual([spend.readCredit(root, env).spentUsd, spend.readCredit(root, env).leftUsd], [10, 0]);
  assert.throws(() => run('2150-01-01T00:00:00Z'), { code: 'cap' });
});

test('a record from 1.6.0, whose limit was meant for a month: the same number as a total, so never looser', () => {
  const env = homeEnv(); const root = tmpDir(); const january = Date.parse('2027-01-05T00:00:00Z');
  spend.changeCredit(root, { enabled: true, capUsd: 20 }, env, january);
  const file = spend.creditFile(root, env);
  const old = { project: spend.realPath(root), enabled: true, capUsd: 20, source: 'credit', ofTen: 3, atOnce: 3, stopped: '', failures: 0, empties: 0, tried: ['TASK-1'], months: { '2026-11': 12 }, older: 0, costs: { runs: 1, usd: 7 }, since: '2026-11-02T00:00:00.000Z',
    runs: [{ id: 'a', task: 'TASK-1', model: 'sonnet', at: '2026-12-30T00:00:00.000Z', pid: 1, reserveUsd: 7, spentUsd: 7, basis: 'reported', outcome: 'done' }] };
  fs.writeFileSync(file, JSON.stringify(old), { mode: 0o600 });
  const { problem, enabled, capUsd, spentUsd, monthUsd, leftUsd } = spend.readCredit(root, env, january);
  assert.deepEqual([problem, enabled, capUsd, spentUsd, monthUsd, leftUsd], [undefined, true, 20, 19, 0, 1]);
  assert.throws(() => spend.reserve(root, take('2', 1.46), env, january), { code: 'cap' });
});

test('the spend record: a task once, two failures in a row or one that would only repeat stop it, and the file stays small enough to read', () => {
  const env = homeEnv(); const root = tmpDir(); let n = 0;
  const after = (outcome) => { n += 1; spend.reserve(root, take(String(n), 0.01), env); return spend.settle(root, String(n), { spentUsd: 0, basis: 'reported', outcome }, env); };
  const clear = () => spend.changeCredit(root, { enabled: true, stopped: '' }, env);
  clear();
  assert.deepEqual([after('error'), after('done'), after('error'), after('owner'), after('timeout'), after('cap'), after('turns'), after('error')], ['', '', '', '', '', '', '', 'failures'], 'a good end starts the count again, a stop by the owner and a slice that ran out say nothing');
  assert.throws(() => spend.reserve(root, take('99', 1), env), { code: 'stopped' });
  clear();
  assert.throws(() => spend.reserve(root, take('1', 1), env), { code: 'tried' });
  assert.equal(after('error'), '', 'counted from the last yes');
  for (const outcome of ['bad-key', 'org-key', 'no-credit', 'console-limit', 'wrong-payer', 'tampered']) { clear(); assert.equal(after(outcome), outcome); }
  const file = spend.creditFile(root, env); const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  const longest = 'TASK-123456.123.1234';
  assert.equal(longest.length, spend.MAX_TASK_ID);
  const run = { ...record.runs[0], id: 'ab12cd34', task: longest, pid: 9999999, reserveUsd: 0.012345, spentUsd: 0.012345, outcome: 'console-limit', basis: 'reported', at: new Date().toISOString() };
  const known = { endedAt: new Date().toISOString(), files: 1234, base: 'a'.repeat(40), tip: 'b'.repeat(40), fate: 'reviewed' };
  clear();
  fs.writeFileSync(file, JSON.stringify({ ...record, stopped: '', tried: Array(1400).fill('TASK-12345'), runs: Array(100).fill(run) }));
  spend.reserve(root, take('7000', 0.01), env);
  spend.settle(root, '7000', { spentUsd: 0, basis: 'reported', outcome: 'done' }, env);
  assert.equal(spend.readCredit(root, env).problem, undefined);
  assert.throws(() => spend.reserve(root, take('1', 1, { task: `${longest}.1` }), env), TypeError);
  fs.writeFileSync(file, JSON.stringify({ ...record, stopped: '', tried: Array(1500).fill('TASK-12345'), runs: Array(60).fill({ ...run, ...known }) }));
  spend.reserve(root, take('7001', 0.01), env);
  spend.settle(root, '7001', { spentUsd: 0, basis: 'reported', outcome: 'done', files: 1 }, env);
  assert.deepEqual([spend.readCredit(root, env).problem, spend.readCredit(root, env).runs.length], [undefined, 60], 'also with all that can be known of each run');
});

test('a record that cannot be used is off, and is not written over', () => {
  const env = homeEnv(); const root = tmpDir();
  spend.changeCredit(root, { enabled: true }, env);
  const file = spend.creditFile(root, env); const good = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const bad of ['{ broken', ...NO_LIMITS.map((capUsd) => JSON.stringify({ ...good, capUsd })), JSON.stringify({ ...good, costs: { runs: -1, usd: 1 } }), JSON.stringify({ ...good, costs: 'x' }), JSON.stringify({ ...good, months: { x: -5 } }), JSON.stringify({ ...good, stopped: undefined }), JSON.stringify({ ...good, tried: 'all' }), JSON.stringify({ ...good, failures: -1 }), JSON.stringify({ ...good, empties: 'x' }), JSON.stringify({ ...good, runs: [{ id: 'a', at: good.at, reserveUsd: -1, spentUsd: null }] }), JSON.stringify({ ...good, project: '/else' })]) {
    fs.writeFileSync(file, bad);
    const read = spend.readCredit(root, env);
    assert.deepEqual([read.enabled, read.leftUsd, read.spentUsd, Boolean(read.problem)], [false, 0, null, true]);
    assert.throws(() => spend.reserve(root, take('5', 1), env), { code: 'unusable' });
    assert.throws(() => spend.changeCredit(root, { enabled: true }, env), { code: 'unusable' });
    assert.equal(fs.readFileSync(file, 'utf8'), bad);
  }
});

test('a record from before the choice of where work goes: the credit first, as it was; another value makes the record unusable', () => {
  const env = homeEnv(); const root = tmpDir();
  spend.changeCredit(root, { enabled: true }, env);
  const file = spend.creditFile(root, env);
  const { source, ofTen, ...older } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const read = (record) => { fs.writeFileSync(file, JSON.stringify(record)); const now = spend.readCredit(root, env); return [now.enabled, now.source, now.ofTen, Boolean(now.problem)]; };
  assert.deepEqual([source, ofTen, read(older)], ['credit', 3, [true, 'credit', 3, false]]);
  assert.deepEqual(read({ ...older, source: 'share', ofTen: 7 }), [true, 'share', 7, false]);
  for (const bad of [{ source: 'all' }, { ofTen: 10 }, { ofTen: '3' }]) { assert.equal(read({ ...older, ...bad })[0], false); assert.throws(() => spend.changeCredit(root, bad, env), TypeError); }
});

test('a record without the count of runs that changed nothing counts from 0', () => {
  const env = homeEnv(); const root = tmpDir();
  spend.changeCredit(root, { enabled: true }, env);
  const file = spend.creditFile(root, env);
  const { empties, ...older } = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(empties, 0);
  fs.writeFileSync(file, JSON.stringify(older));
  const read = spend.readCredit(root, env);
  assert.deepEqual([read.enabled, read.leftUsd, read.problem], [true, 10, undefined]);
  const endEmpty = (id) => { spend.reserve(root, take(id, 1), env); return spend.settle(root, id, { spentUsd: 0, basis: 'reported', outcome: 'done', isEmpty: true }, env); };
  assert.deepEqual(['1', '2', '3'].map(endEmpty), ['', '', 'empty']);
});

test('processes that reserve at the same moment cannot pass the cap together', async () => {
  const env = homeEnv(); const root = tmpDir();
  spend.changeCredit(root, { enabled: true }, env);
  const script = `const s = require(process.env.LIB_FILE); for (let i = 0; i < 4; i++) { try { s.reserve(process.env.PROJECT_ROOT, { id: process.pid + '-' + i, task: 'TASK-' + process.pid + '.' + i, reserveUsd: 1.4, agreedUsd: 10 }); console.log('yes'); } catch (e) { console.log(e.code); } }`;
  const outs = await Promise.all(Array.from({ length: 5 }, () => new Promise((resolve) => { let out = ''; const child = spawn(process.execPath, ['-e', script], { env: { ...process.env, ...env, LIB_FILE: path.join(MONITOR_DIR, 'lib', 'credit-spend'), PROJECT_ROOT: root } }); child.stdout.on('data', (d) => { out += d; }); child.on('close', () => resolve(out)); })));
  assert.deepEqual([outs.join('').match(/yes/g).length, outs.join('').match(/cap/g).length], [7, 13]);
  assert.equal(spend.readCredit(root, env).reservedUsd, 9.8);
  spend.settleLost(root, env);
  const after = spend.readCredit(root, env);
  assert.deepEqual([after.spentUsd, after.reservedUsd, after.runs[0].basis], [9.8, 0, 'lost'], 'their processes are gone: counted in full');
});

test('a run works in a worktree of its own, and claude gets the key without it being in its environment or on its command line', async (t) => {
  t.after(() => { delete process.env.ANTHROPIC_BASE_URL; delete process.env.GIT_DIR; });
  const { project, tools, run } = newRun(t, 'done', { before: () => { process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:1/elsewhere'; process.env.GIT_DIR = '/nowhere'; } });
  const result = await run.done;
  delete process.env.GIT_DIR;
  assert.deepEqual([result.outcome, result.spentUsd, result.basis, result.changed, result.branch], ['done', 0.03, 'reported', ['new file.txt'], 'credit/task-7-ab12cd34']);
  assert.equal(git(project.root, 'status', '--porcelain', '--', 'a.txt', 'new file.txt'), '', 'the main checkout is as it was');
  assert.equal(fs.readFileSync(path.join(result.worktree, 'new file.txt'), 'utf8'), 'work');
  assert.equal(git(project.root, 'worktree', 'list', '--porcelain').includes('locked'), false);
  assertNoKey(JSON.stringify(result), 'the result');
  assert.equal(result.message.includes('sk-ant-other-0'), false, 'nor anything shaped like one');
  const [call] = tools.calls('claude');
  assertNoKey(JSON.stringify(call), 'the environment or the command line');
  assert.equal(call.input, 'the task');
  const own = Object.keys(call.env).filter((name) => !['__CF_USER_TEXT_ENCODING', 'PWD', 'SHLVL', '_', 'FAKE_PLAN'].includes(name));
  assert.deepEqual(own.sort(), Object.keys(runner.childEnv('/x')).sort(), 'nothing of the server\'s own environment');
  assert.equal(fs.existsSync(call.env.HOME), false, 'the home of the run is thrown away');
  assert.equal(process.env.ANTHROPIC_API_KEY, undefined);
  assertNoKey(allText(project.root), 'the project');
});

// Everything `ps` tells of a process group: arguments and environments, as any program of the same account can read them.
const toldOf = (group) => spawnSync('ps', ['axeww', '-o', 'pgid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout.split('\n').filter((line) => Number(line.trim().split(/\s+/)[0]) === group).join('\n');
const keyCommand = (call) => JSON.parse(call.args[call.args.indexOf('--settings') + 1]).apiKeyHelper;
// not spawnSync: the server that is asked is in this process
const askWith = (command) => new Promise((resolve) => { const child = spawn('/bin/sh', ['-c', command]); const said = { out: '', err: '' }; child.stdout.on('data', (d) => { said.out += d; }); child.stderr.on('data', (d) => { said.err += d; }); child.on('close', (code) => resolve([code, said.out, said.err])); });
const portOf = (call) => Number(/'(\d+)'$/.exec(keyCommand(call))[1]);
const connects = (port) => new Promise((resolve) => { const c = net.connect(port, '127.0.0.1', () => { c.destroy(); resolve(true); }); c.on('error', () => resolve(false)); });
test('while a run works the key is in no environment, argument or file of it, another program that asks gets nothing, and after it nobody can ask', async (t) => {
  const { run, tools, project } = newRun(t, 'hang');
  const call = await waitFor(() => tools.calls('claude')[0], { what: 'claude' });
  await sleep(700);
  const told = toldOf(run.pid);
  assert.match(told, /apiKeyHelper[\s\S]*CLAUDE_CONFIG_DIR=/, 'ps shows the arguments and the environment');
  assertNoKey(told, 'what ps tells');
  assertNoKey(allText(path.dirname(call.env.HOME)) + allText(project.root), 'a file');
  assert.deepEqual(await askWith(keyCommand(call)), [1, '', 'the monitor gave no key: refused\n'], 'the very command of the run, started by somebody else');
  assert.equal(await connects(portOf(call)), true);
  run.stop('owner');
  assert.equal(await connects(portOf(call)), false, 'a stop ends the way to the key at once');
  assert.equal((await run.done).outcome, 'owner');
  assert.equal(fs.existsSync(path.dirname(call.env.HOME)), false);
});

test('the key goes only to the process of the run and to those below it', async (t) => {
  const channel = await openKeyChannel(KEY);
  t.after(() => channel.close());
  const ask = async () => (await askWith(`${channel.command}; true`))[1].trim();
  assert.equal(channel.command.includes(KEY), false);
  assert.deepEqual([await ask(), channel.given()], ['', 0], 'before the run has a process');
  const other = spawn('/bin/sleep', ['60'], { stdio: 'ignore' });
  t.after(() => other.kill('SIGKILL'));
  channel.allow(other.pid);
  assert.deepEqual([await ask(), channel.given()], ['', 0], 'a neighbour of the run');
  channel.allow(process.pid);
  const flood = Array.from({ length: 4 }, () => { const c = net.connect(channel.port, '127.0.0.1'); c.on('error', () => {}); return c; });
  assert.deepEqual([await ask(), await ask()], [KEY, KEY], 'below it, also through a shell, and again');
  flood.forEach((c) => c.destroy());
  channel.close();
  assert.equal(await connects(channel.port), false);
  assert.equal(await ask(), '');
});

// A process with a connection to the port from 127.0.0.1:<from>, as the helper has while the server looks whose it is.
const holder = (t, port, from) => { const child = spawn(process.execPath, ['-e', `const c = require('net').connect({ host: '127.0.0.1', port: ${port}, localAddress: '127.0.0.1', localPort: ${from} }, () => console.log('on')); c.on('error', () => {}).resume(); setInterval(() => {}, 1000);`], { stdio: ['ignore', 'pipe', 'ignore'] }); t.after(() => child.kill('SIGKILL')); return child; };
const otherAddress = process.platform === 'linux' ? '127.0.0.2' : Object.values(os.networkInterfaces()).flat().find((a) => a.family === 'IPv4' && !a.internal)?.address;
test('a stranger at another address of this computer, with the port number of the helper, is not taken for the helper', { skip: !otherAddress && 'this computer has one address only' }, async (t) => {
  // the server of the run, with a second way in that says nothing until told: so the helper's connection is there while the stranger asks
  const quiet = net.createServer(() => {}); t.after(() => quiet.close());
  await new Promise((resolve) => { quiet.listen(0, '127.0.0.1', resolve); });
  const { port } = quiet.address(); const from = freshPort();
  const helper = holder(t, port, from);
  await new Promise((resolve) => { helper.stdout.once('data', resolve); });
  const ends = { remoteAddress: '127.0.0.1', remotePort: from, localAddress: '127.0.0.1', localPort: port };
  assert.equal(await ownsConnection(ends, helper.pid), true, 'the helper itself');
  for (const other of [{ remoteAddress: otherAddress }, { localAddress: otherAddress }, { remoteAddress: undefined }, { remotePort: from + 1 }]) assert.equal(await ownsConnection({ ...ends, ...other }, helper.pid), false, JSON.stringify(other));
  // the same against the real port, many times: the helper's connection is open there for the time of one look
  for (let i = 0; i < 5; i += 1) {
    const channel = await openKeyChannel(KEY); t.after(() => channel.close());
    const same = freshPort();
    const real = holder(t, channel.port, same); channel.allow(real.pid);
    await new Promise((resolve) => { real.stdout.once('data', resolve); });
    const got = await new Promise((resolve) => { let text = ''; const c = net.connect({ host: '127.0.0.1', port: channel.port, localAddress: otherAddress, localPort: same }); c.on('data', (d) => { text += d; }).on('error', () => {}).on('close', () => resolve(text)); });
    assert.equal(got, '', 'the stranger');
    real.kill('SIGKILL'); channel.close();
  }
});

test('who fills the places at the port only delays the run: the helper asks again', async (t) => {
  const channel = await openKeyChannel(KEY); t.after(() => channel.close());
  const others = Array.from({ length: 20 }, () => { const c = net.connect(channel.port, '127.0.0.1'); c.on('error', () => {}); return c; });
  t.after(() => others.forEach((c) => c.destroy()));
  const helper = spawn('/bin/sh', ['-c', `${channel.command}; true`]); // the others are not below it
  channel.allow(helper.pid);
  let got = ''; helper.stdout.on('data', (d) => { got += d; });
  await new Promise((resolve) => { helper.on('close', resolve); });
  assert.deepEqual([got.trim(), channel.given()], [KEY, 1]);
});

// key-channel.js with lsof and ps played by `play`: it takes execFile when it is loaded
const channelWith = (play) => {
  const childProcess = require('child_process');
  const file = require.resolve('../plugin/monitor/lib/key-channel');
  const [real, loaded] = [childProcess.execFile, require.cache[file]];
  childProcess.execFile = play;
  delete require.cache[file];
  try { return require(file); } finally { childProcess.execFile = real; require.cache[file] = loaded; }
};
test('a slow look of a busy Mac still gives the key; a look that failed or timed out never does', { skip: process.platform !== 'darwin' && 'lsof is asked on macOS only', timeout: 60000 }, async (t) => {
  const pid = 4242;
  let port = 0;
  let failing = '';
  let delay = 7000; // more than the 3 seconds a look had, and than the 6 the helper waited
  const limits = {};
  const play = (file, args, options, done) => {
    const name = path.basename(file);
    limits[name] = options.timeout;
    const from = name === 'lsof' && /:(\d+)$/.exec(args.find((a) => a.startsWith('-iTCP@')))[1];
    const out = name === 'lsof' ? `p${pid}\nn127.0.0.1:${from}->127.0.0.1:${port}\n` : `${pid} 1 Thu Dec 24 10:00:00 2026\n`;
    setTimeout(() => done(failing === name ? Object.assign(new Error('timed out'), { killed: true }) : null, out), name === 'lsof' ? delay : 0);
    return { kill: () => true };
  };
  const slow = channelWith(play);
  const channel = await slow.openKeyChannel(KEY); t.after(() => channel.close());
  port = channel.port; channel.allow(pid);
  assert.deepEqual([(await askWith(channel.command))[1].trim(), channel.given()], [KEY, 1]);
  assert.ok(limits.lsof > 9000, `lsof has ${limits.lsof} ms`);
  delay = 0;
  const ends = { remoteAddress: '127.0.0.1', remotePort: 50000, localAddress: '127.0.0.1', localPort: port };
  assert.equal(await slow.ownsConnection(ends, pid), true);
  // also when what it had written before it was ended names the right process
  failing = 'lsof';
  assert.equal(await slow.ownsConnection(ends, pid), false, 'lsof');
  failing = 'ps';
  assert.equal(await slow.ownsConnection(ends, pid), false, 'ps');
});

// What a connection to the port gets before the server closes it
const answerAt = (port) => new Promise((resolve) => { let text = ''; const c = net.connect(port, '127.0.0.1'); c.on('data', (d) => { text += d; }).on('error', () => {}).on('close', () => resolve(text)); });
test('a look that runs out of time is made again with more time while the asker waits; a refused or wrong one ends at once, and late ones end too', { skip: process.platform !== 'darwin' && 'lsof is asked on macOS only', timeout: 60000 }, async (t) => {
  const pid = 4242;
  let port = 0;
  let lsofLooks = [];
  let how = []; // for each lsof: 'late' (execFile killed it when its time was up), 'refused', 'other' (names another process) or 'right'
  const play = (file, args, options, done) => {
    if (path.basename(file) === 'ps') { setImmediate(() => done(null, `${pid} 1 Thu Dec 24 10:00:00 2026\n4343 1 Thu Dec 24 10:00:00 2026\n`)); return { kill: () => true }; }
    const from = /:(\d+)$/.exec(args.find((a) => a.startsWith('-iTCP@')))[1];
    const now = how[lsofLooks.length] || how.at(-1);
    lsofLooks.push(options.timeout);
    const says = (holder) => `p${holder}\nn127.0.0.1:${from}->127.0.0.1:${port}\n`;
    setTimeout(() => {
      if (now === 'late') done(Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGKILL', code: null }), says(pid)); // what it wrote before counts for nothing
      else if (now === 'refused') done(Object.assign(new Error('Command failed'), { killed: false, code: 1 }), says(pid));
      else done(null, says(now === 'other' ? 4343 : pid));
    }, 300);
    return { kill: () => true };
  };
  const channel = await channelWith(play).openKeyChannel(KEY); t.after(() => channel.close());
  port = channel.port; channel.allow(pid);
  const { LOOK_MS, LOOK_ALL_MS } = require('../plugin/monitor/lib/key-channel');
  const as = async (looks) => { [how, lsofLooks] = [looks, []]; return answerAt(channel.port); };

  // a busy Mac: two looks ran out of time, the third answers; the helper that asked meanwhile gets the key on the same connection
  how = ['late', 'late', 'right']; lsofLooks = [];
  assert.deepEqual([(await askWith(channel.command))[1].trim(), channel.given()], [KEY, 1]);
  assert.equal(lsofLooks.length, 3);
  assert.ok(lsofLooks[0] <= LOOK_MS && lsofLooks[1] > LOOK_MS && lsofLooks[2] > lsofLooks[1], `each with more time: ${lsofLooks.join()}`);
  assert.ok(lsofLooks.every((ms) => ms <= LOOK_ALL_MS), 'all within the bound');

  for (const [looks, count, what] of [[['refused'], 1, 'lsof was refused'], [['other'], 1, 'another process holds it'], [['late', 'refused'], 2, 'late, then refused'], [['late', 'other'], 2, 'late, then another process'], [['late'], 4, 'late each time']]) {
    assert.equal(await as(looks), '', what);
    assert.equal(lsofLooks.length, count, `${what}: looks`);
  }
  assert.equal(channel.given(), 1);
  assert.equal(await as(['late', 'right']), `${KEY}\n`, 'late once, then right');
});

// The process numbers of a system are used again. A stranger holds a connection to the port, and its process has a number that a child of
// the run had a moment ago. world: what ps would say at each moment, [pid, parent, start]; lsof takes its time, and things change meanwhile.
test('a stranger that takes over the process number of a child of the run during the look gets no key', { skip: process.platform !== 'darwin' && 'lsof and ps are asked on macOS only' }, async () => {
  const [run, child, early, late] = [4000, 4242, 'Thu Dec 24 10:00:00 2026', 'Thu Dec 24 10:00:07 2026'];
  const claude = [run, 1, early]; const ours = [child, run, early]; const stranger = [child, 1, late]; const another = [child, run, late];
  const look = async (moments, failing = 0) => {
    let now = 0;
    let looks = 0;
    const play = (file, args, options, done) => {
      if (path.basename(file) === 'ps') { looks += 1; const isFailing = looks === failing; const said = moments[now].map((row) => `${row.join(' ')}\n`).join(''); setImmediate(() => done(isFailing ? new Error('timed out') : null, said)); return; }
      setTimeout(() => { now = Math.min(now + 1, moments.length - 1); }, 5); // what a ps that started with it said is old by now
      setTimeout(() => { now = moments.length - 1; done(null, `p${child}\nn127.0.0.1:50000->127.0.0.1:50001\n`); }, 20);
    };
    return channelWith(play).ownsConnection({ remoteAddress: '127.0.0.1', remotePort: 50000, localAddress: '127.0.0.1', localPort: 50001 }, run);
  };
  assert.equal(await look([[claude, ours]]), true, 'a child of the run that is there all the time');
  assert.equal(await look([[claude, ours], [claude, stranger]]), false, 'the child ended, the stranger has its number');
  assert.equal(await look([[claude, stranger], [claude, stranger], [claude, another]]), false, 'the stranger ended, a child of the run has its number');
  assert.equal(await look([[claude, ours], [claude, stranger], [claude, another]]), false, 'the number was a child of the run before and after, but not the same one');
  assert.equal(await look([[claude], [claude, another]]), false, 'a process that came after the connection');
  for (const failing of [1, 2]) assert.equal(await look([[claude, ours]], failing), false, `ps failed, time ${failing}`);
});

const ENDS = { remoteAddress: '127.0.0.1', remotePort: 50000, localAddress: '127.0.0.1', localPort: 50001 };
const LSOF_SAYS = (pid) => `p${pid}\nn127.0.0.1:50000->127.0.0.1:50001\n`;
test('the processes between the holder and the run must be the same before and after the look, not only the holder', async (t) => {
  // rows(time): [pid, parent, start] of everything, at the first and at the second look at the processes
  const [first, second] = [[[4000, 1, '10'], [4100, 4000, '20'], [4242, 4100, '30']], [[4000, 1, '10'], [4100, 4000, '99'], [4242, 4100, '30']]];
  const onMac = async (listings) => {
    let looks = 0;
    const play = (file, args, options, done) => setImmediate(() => done(null, path.basename(file) === 'ps' ? listings[looks++].map((row) => `${row.join(' ')}\n`).join('') : LSOF_SAYS(4242)));
    return channelWith(play).ownsConnection(ENDS, 4000);
  };
  // the look at /proc is over when the call returns, so the stand-ins are there for no longer. What the holder has open is looked at between
  // the two walks.
  const onLinux = (listings) => {
    let now = 0;
    const real = { platform: Object.getOwnPropertyDescriptor(process, 'platform'), readFileSync: fs.readFileSync, readdirSync: fs.readdirSync, readlinkSync: fs.readlinkSync };
    const stat = (pid) => { const row = listings[now].find(([id]) => id === pid); if (!row) throw new Error('ENOENT'); return `${pid} (a (b) c) S ${row[1]} ${Array(17).fill(0).join(' ')} ${row[2]} 0`; };
    fs.readFileSync = (file) => (file === '/proc/net/tcp' ? 'sl\n 0: 0100007F:C350 0100007F:C351 01 0:0 0:0 0 501 0 777 1\n' : stat(Number(file.split('/')[2])));
    fs.readdirSync = (dir) => { if (dir === '/proc') return ['4242', 'net']; now = 1; return ['3']; };
    fs.readlinkSync = () => 'socket:[777]';
    Object.defineProperty(process, 'platform', { ...real.platform, value: 'linux' });
    try { return ownsConnection(ENDS, 4000); } finally { Object.defineProperty(process, 'platform', real.platform); Object.assign(fs, { readFileSync: real.readFileSync, readdirSync: real.readdirSync, readlinkSync: real.readlinkSync }); }
  };
  const orphaned = [[4000, 1, '10'], [4100, 4000, '99'], [4242, 1, '30']]; // what a system does with the child of a process that ended
  for (const [name, look, isHere] of [['/proc', onLinux, true], ['ps', onMac, process.platform === 'darwin']]) {
    if (!isHere) continue;
    assert.equal(await look([first, first]), true, `${name}: a grandchild of the run`);
    assert.equal(await look([first, orphaned]), false, `${name}: its parent ended`);
    assert.equal(await look([first, second]), false, `${name}: another parent with the same number`);
    assert.equal(await look([second, first]), false, `${name}: the other way round`);
  }
});

test('the time for a look is not measured with the clock of the day, which can be set', { skip: process.platform !== 'darwin' && 'lsof and ps are asked on macOS only' }, async (t) => {
  const now = Date.now;
  t.after(() => { Date.now = now; });
  const given = [];
  const play = (file, args, options, done) => { given.push(options.timeout); Date.now = () => now() - 3600000; setImmediate(() => done(null, path.basename(file) === 'ps' ? '4242 1 Thu Dec 24 10:00:00 2026\n' : LSOF_SAYS(4242))); };
  assert.equal(await channelWith(play).ownsConnection(ENDS, 4242), true);
  assert.equal(given.length, 3);
  assert.ok(given.every((ms) => ms > 0 && ms <= 10000), given.join());
});

test('who hangs up during the look leaves nothing running, and nothing more is started for it', { skip: process.platform !== 'darwin' && 'lsof and ps are asked on macOS only' }, async (t) => {
  const { execFile } = require('child_process');
  const started = [];
  const play = (file, args, options, done) => { started.push(execFile('/bin/sleep', ['30'], options, done)); return started.at(-1); };
  t.after(() => started.forEach((child) => child.kill('SIGKILL')));
  const channel = await channelWith(play).openKeyChannel(KEY); t.after(() => channel.close());
  channel.allow(process.pid);
  const callers = Array.from({ length: 3 }, () => { const c = net.connect(channel.port, '127.0.0.1'); c.on('error', () => {}); return c; });
  await waitFor(() => started.length === 3, { what: 'three looks' });
  callers.forEach((c) => c.destroy());
  await waitFor(() => started.every((child) => child.signalCode === 'SIGKILL'), { what: 'the end of what they started', timeoutMs: 3000 });
  await sleep(200);
  assert.deepEqual([started.length, channel.given()], [3, 0]);
});

test('the limits are on the command line', () => {
  const args = runner.claudeArgs('sonnet', 1, 'ask').join(' ');
  for (const part of ['--restricted', '--settings {"apiKeyHelper":"ask"}', '--strict-mcp-config', '--tools Read,Edit,Write,Glob,Grep --allowedTools Read,Edit,Write,Glob,Grep', '--permission-mode dontAsk', '--model claude-sonnet-5-6', '--max-budget-usd 1 ']) assert.ok(args.includes(part), part);
  assert.deepEqual([reserveFor('opus', 0.5), reserveFor('sonnet', 0.5)], [2.9, 1.46], 'the cap and one whole answer more');
});

test('how a run ends: its outcome, what it counts, and what is left behind', async (t) => {
  const nothing = newRun(t, 'nothing'); const empty = await nothing.run.done;
  assert.deepEqual([empty.outcome, empty.worktree, git(nothing.project.root, 'branch', '--list', 'credit/*'), fs.readdirSync(path.join(nothing.project.root, 'worktrees'))], ['done', '', '', []], 'nothing changed, nothing left');
  for (const [plan, outcome, basis] of [['cap', 'cap', 'reported'], ['badkey', 'bad-key', 'reported'], ['crash', 'no-result', 'highest'], ['payer', 'wrong-payer', 'highest'], ['otherpayer', 'wrong-payer', 'highest'], ['nochannel', 'no-key-given', 'reported'], ['pointer', 'tampered', 'reported']]) {
    const result = await newRun(t, plan).run.done;
    assert.deepEqual([result.outcome, result.basis], [outcome, basis], plan);
    assertNoKey(JSON.stringify(result), plan);
  }
  const missing = await newRun(t, '', { claude: '/no/such/claude' }).run.done;
  assert.deepEqual([missing.outcome, missing.spentUsd], ['no-start', 0]);
  assert.throws(() => newRun(t, 'done', { base: '--upload-pack=x' }), { code: 'no-worktree' });
});

test('a stop ends the process, also one that does not listen, and counts one whole answer more', async (t) => {
  for (const plan of ['hang', 'deaf']) {
    let isAnswered = false; // claude has its key, listens (or is deaf) and its answer has arrived
    const { run } = newRun(t, plan, { onEvent: () => { isAnswered = true; } });
    await waitFor(() => isAnswered, { what: 'an answer of claude', timeoutMs: 60000 });
    run.stop('owner');
    if (plan === 'deaf') run.stop('owner');
    const result = await run.done;
    assert.deepEqual([result.outcome, result.basis, result.spentUsd > 2.4 && result.spentUsd <= 2.9], ['owner', 'highest', true], plan);
    assert.throws(() => process.kill(run.pid, 0), plan);
  }
});

test('a run that changed settings, hooks or a place for keys counts as failed, also when git ignores the file', async (t) => {
  for (const file of ['.claude/settings.local.json', '.github/workflows/x.yml', 'sub/.env', '.husky/pre-commit', '.MCP.json']) {
    const { run, project } = newRun(t, `file:${file}`, { ignore: true });
    const result = await run.done;
    assert.deepEqual([result.outcome, result.changed, fs.existsSync(path.join(result.worktree, file))], ['off-limits', [file], true], file);
    assert.equal(fs.existsSync(path.join(project.root, file)), false);
  }
  assert.equal((await newRun(t, 'file:docs/guide.md').run.done).outcome, 'done');
  const places = ['CLAUDE.md', 'a/b/claude.md', 'CLAUDE.local.md', 'pkg/AGENTS.md', '.pre-commit-config.yaml', 'lefthook.yml', '.lefthook.yaml', '.lintstagedrc', '.lintstagedrc.json', '.huskyrc', '.huskyrc.js', '.devcontainer/devcontainer.json', '.cursor/rules/x.mdc', '.cursorrules', '.zed/settings.json',
    '.travis.yml', 'Jenkinsfile', 'azure-pipelines.yml', 'bitbucket-pipelines.yml', '.gitlab-ci.yml', '.circleci/config.yml', '.gitmodules', '.env', '.env.local', 'x/.npmrc', '.claude/', '.vscode/tasks.json'];
  const fine = ['docs/agents.markdown', 'src/claude.js', 'environment.ts', 'lefthook.md', 'cursor/a.js', 'jenkinsfile.txt', 'my.env', 'README.md', '.gitignore'];
  assert.deepEqual([places.filter((file) => !runner.OFF_LIMITS.test(file)), fine.filter((file) => runner.OFF_LIMITS.test(file))], [[], []]);
});

const LONG_ENOUGH = 600; // many looks for a task

test('where a run could not be stopped (Windows) it is off, whatever the record says, and cannot be turned on', async (t) => {
  const on = await newOn(t, { tasks: [] });
  assert.equal((await on.service.state()).enabled, true);
  on.service.close();
  const { service, call, tools, started } = newService(t, { project: on.project, env: on.env, isUnsupported: true });
  await sleep(LONG_ENOUGH);
  const { enabled, isReady, claude, isUnsupported } = await service.state();
  assert.deepEqual([enabled, isReady, claude, isUnsupported], [false, false, null, true]);
  for (const [name, body] of [['setting', { enabled: true }], ['setting', { capUsd: 20 }], ['key', { do: 'add' }], ['key', { do: 'delete' }]]) assert.deepEqual(await call(name, body), { code: 409, error: 'unsupported' }, name);
  assert.deepEqual([(await call('setting', { enabled: false })).code, (await call('stop', {})).code], [200, 200], 'off and stop always work');
  assert.deepEqual([tools.calls(), started(), service.beside().isOn], [[], [], false], 'no program was started');
});

test('off by default, and off means that nothing starts', async (t) => {
  const { tools, call, consoleKey, service, started } = newService(t);
  assert.equal((await call('setting', { enabled: true })).error, 'no-key');
  await consoleKey.save(KEY);
  await sleep(LONG_ENOUGH);
  const state = await service.state();
  assert.deepEqual([state.enabled, state.isReady, state.capUsd, state.limits, started(), tools.asked()], [false, false, 10, { min: 5, max: 10000 }, [], []]);
  tools.plan({ confirm: 'no' });
  assert.equal((await call('setting', { enabled: true })).error, 'refused');
  // turned off while the window is open: the yes that comes then turns nothing on
  tools.plan({ confirmMs: 700 });
  const late = call('setting', { enabled: true });
  await waitFor(() => tools.asked().length === 2, { what: 'the window' });
  await call('setting', { enabled: false });
  assert.equal((await late).error, 'refused');
  await sleep(LONG_ENOUGH);
  assert.deepEqual([(await service.state()).enabled, started(), tools.calls('claude').length], [false, [], 0]);
});

test('one yes that names the amount for this key; then the ready tasks run one after another, each once, and the key is read once', async (t) => {
  const { tools, service, started, ended, lines, project, env, rows, list } = await newOn(t, { name: 'Shop', tasks: ['TASK-1', 'TASK-2'] });
  await ended(2);
  await sleep(LONG_ENOUGH);
  assert.deepEqual(started(), ['TASK-1', 'TASK-2']);
  assert.deepEqual(tools.asked(), ['Let tasks of this project run on your Console credit by themselves, up to $10 with this key until you raise it? The label of a task chooses its model: Haiku, Sonnet, Opus or Fable. You are not asked for each task. Project: Shop']);
  assert.equal(tools.calls('security').filter(({ args }) => args.includes('-w')).length, 1);
  const state = await service.state();
  assert.deepEqual([state.isReady, state.spentUsd, state.reservedUsd, state.results, state.fitting, state.runs.map((run) => [run.task, run.model, run.outcome, run.title])],
    [true, 0.12, 0, 2, 0, [['TASK-2', 'sonnet', 'done', 'Fix TASK-2'], ['TASK-1', 'sonnet', 'done', 'Fix TASK-1']]]);
  const [first] = tools.calls('claude');
  assert.match(first.input, /You cannot run commands or tests[\s\S]*# TASK-1: Fix TASK-1\n\n## Description\n\nThe total is wrong\.\n\n## Acceptance criteria\n\n- It adds up/);
  assert.ok(first.args.join(' ').includes('--max-budget-usd 0.5 '));
  assert.deepEqual(lines.map(({ kind, ref }) => [kind, ref]), [['done', 'TASK-1'], ['done', 'TASK-2']]);
  assert.deepEqual(rows().map((row) => [row.task, row.role, row.status, row.credit]), [['TASK-1', 'executor', 'done', true], ['TASK-2', 'executor', 'done', true]]);
  assertNoKey(JSON.stringify([state, lines, service.beside()]) + allText(project.root) + allText(env.AGENTDESK_HOME), 'an answer, an update or a file');
  list.push('TASK-1'); await sleep(LONG_ENOUGH);
  assert.equal(started().length, 2, 'never a second time by itself');
});

test('what is refused: no cookie, the token of local tools, an unknown action, other values', async (t) => {
  const { tools, call, service } = await newOn(t, { tasks: [] });
  for (const name of ['stop', 'setting', 'key']) assert.equal((await call(name, {}, { hasCookie: false })).code, 403, name);
  for (const name of ['offer', 'run', 'typed-key', 'toString']) assert.equal((await call(name, {})).code, 404, 'nothing starts one task, and no key comes over the port');
  for (const body of [...NO_LIMITS.map((capUsd) => ({ capUsd })), { enabled: 'yes' }, { enabled: true, capUsd: 20 }, {}, null, [], { stopped: '' }]) assert.equal((await call('setting', body)).error, 'invalid');
  assert.equal((await call('stop', { run: 'ab12cd34' })).error, 'unknown-run');
  assert.deepEqual([(await service.state()).capUsd, tools.asked().length], [10, 1]);
});

test('a limit of 0: nothing starts, runs at work finish, results stay, and going up from it asks', async (t) => {
  const { tools, call, service, list, ended, started, project, env } = await newOn(t, { tasks: ['TASK-1'], name: 'Shop' });
  await ended(1);
  assert.equal((await call('setting', { capUsd: 0 })).capUsd, 0);
  assert.equal(tools.asked().length, 1, 'lowering asks nothing');
  list.push('TASK-2'); await sleep(LONG_ENOUGH);
  const state = await service.state();
  assert.deepEqual([state.isReady, state.leftUsd, state.results, started()], [true, 0, 1, ['TASK-1']]);
  // a higher limit written into the file is still not the agreed one
  spend.changeCredit(project.root, { capUsd: 5 }, env);
  await waitFor(async () => !(await service.state()).isReady, { what: 'the end of the yes' });
  assert.equal((await service.state()).capUsd, 0);
  assert.equal((await call('setting', { enabled: true })).error, 'no-limit');
  await call('setting', { enabled: false });
  assert.equal((await call('setting', { enabled: true })).error, 'no-limit');
  assert.equal(tools.asked().length, 1, 'refused before any window');
  await call('setting', { capUsd: 5 }); await call('setting', { enabled: true });
  await ended(2);
  await call('setting', { capUsd: 0 });
  tools.plan({ confirm: 'no' });
  assert.equal((await call('setting', { capUsd: 10000 })).error, 'refused');
  assert.match(tools.asked().at(-1), /from \$0 to \$10000 for this key\?/);
  tools.plan({});
  assert.equal((await call('setting', { capUsd: 10000 })).capUsd, 10000);
});

test('a higher limit chosen while something holds the starts never raises the yes', async (t) => {
  const { tools, call, service, list, started, project, env } = await newOn(t, { tasks: [] });
  const file = spend.creditFile(project.root, env);
  const write = (change) => fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), ...change }));
  // a look at the record in between would end the yes by itself: here every step follows at once
  write({ stopped: 'owner' });
  assert.equal((await call('setting', { capUsd: 10000 })).isReady, false);
  write({ stopped: '' }); list.push('TASK-1');
  assert.equal((await service.state()).isReady, false);
  await sleep(LONG_ENOUGH);
  assert.deepEqual([(await service.state()).isReady, started(), tools.asked().length], [false, [], 1]);
  await call('setting', { enabled: true });
  assert.match(tools.asked().at(-1), /up to \$10000 with this key until/);
});

test('a run at work goes on to its end when the limit is set to 0', async (t) => {
  const { call, working, service, started } = await newOn(t, { plan: 'hang', tasks: ['TASK-1', 'TASK-2'] });
  // "working" is said before the stand-in has said what it got: wait for both
  await working(1); await waitFor(() => started().length === 1, { what: 'the stand-in' }); await call('setting', { capUsd: 0 }); await sleep(LONG_ENOUGH);
  assert.deepEqual([(await service.state()).runs.map((run) => run.phase), started()], [['working'], ['TASK-1']]);
});

test('about how many tasks the rest is enough for: from three known costs on, also of earlier months, rounded down', () => {
  const env = homeEnv(); const root = tmpDir(); let n = 0;
  const november = Date.parse('2026-11-10T00:00:00Z'); const december = Date.parse('2026-12-10T00:00:00Z');
  const run = (spentUsd, basis, outcome, at) => { n += 1; spend.reserve(root, take(String(n), 1), env, at); spend.settle(root, String(n), { spentUsd, basis, outcome }, env, at); };
  const left = (at) => spend.readCredit(root, env, at).tasksLeft;
  spend.changeCredit(root, { enabled: true, stopped: '' }, env, november);
  assert.equal(left(november), null);
  run(0.3, 'reported', 'done', november); run(0.3, 'reported', 'done', november);
  run(1, 'highest', 'owner', november); run(0, 'reported', 'not-started', november);
  assert.equal(left(november), null, 'a cost that is not known, and a run that never worked, do not count');
  run(0.3, 'reported', 'done', november);
  assert.equal(left(november), 27, '8.1 left at 0.3 each');
  spend.changeCredit(root, { stopped: '' }, env, december); run(0.4, 'reported', 'done', december);
  const both = spend.readCredit(root, env, december);
  assert.deepEqual([both.runs.length, both.monthUsd, both.spentUsd, spend.readCredit(root, env, november).monthUsd], [6, 0.4, 2.3, 1.9], 'the page still lists the runs of November; each is in the sum of its own month');
  assert.equal(left(december), 23, '7.7 left at 0.325 each');
  spend.changeCredit(root, { capUsd: 0 }, env, december); assert.equal(left(december), 0);
  spend.changeCredit(root, { capUsd: 10000 }, env, december);
  for (const [usd, tasks] of [[0.0001, 9999], [0, null], [5e-324, null]]) { const at = spend.creditFile(root, env); const record = JSON.parse(fs.readFileSync(at, 'utf8')); fs.writeFileSync(at, JSON.stringify({ ...record, costs: { runs: 4, usd } })); assert.equal(left(december), tasks); fs.writeFileSync(at, JSON.stringify(record)); }
  // a record from before the costs were kept
  const file = spend.creditFile(root, env); const { costs, ...old } = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(costs, { runs: 4, usd: 1.3 });
  fs.writeFileSync(file, JSON.stringify({ ...old, runs: old.runs.slice(-1) })); assert.equal(left(december), null);
});

test('the limit: asked again only when it is raised while tasks may start; lowering, and choosing it while nothing may start, ask nothing', async (t) => {
  const { tools, call, consoleKey, service, env, project } = newService(t, { name: 'Shop', tasks: [] });
  await consoleKey.save(KEY);
  const now = async () => { const { capUsd, isReady } = await service.state(); return [capUsd, isReady, tools.asked().length]; };
  await call('setting', { capUsd: 50 });
  assert.deepEqual(await now(), [50, false, 0]);
  await call('setting', { enabled: true });
  assert.match(tools.asked()[0], /up to \$50 with this key until/);
  tools.plan({ confirm: 'no' });
  assert.equal((await call('setting', { capUsd: 100 })).error, 'refused');
  assert.deepEqual(await now(), [50, true, 2]);
  await call('setting', { capUsd: 20 });
  assert.deepEqual(await now(), [20, true, 2]);
  tools.plan({ confirmMs: 500 });
  const [raised, second, third] = await Promise.all([call('setting', { capUsd: 50 }), sleep(150).then(() => call('key', { do: 'delete' })), sleep(150).then(() => call('setting', { capUsd: 100 }))]);
  assert.deepEqual([raised.capUsd, second.error, third.error], [50, 'asking', 'asking'], 'one window at a time, and no other change behind it');
  assert.equal(tools.asked().at(-1), 'Raise the limit for work on your Console credit from $20 to $50 for this key? The label of a task chooses its model: Haiku, Sonnet, Opus or Fable. You are not asked for each task. Project: Shop');
  // a higher limit that somebody wrote into the file is not what the owner said yes to
  spend.changeCredit(project.root, { capUsd: 100 }, env);
  await waitFor(async () => !(await service.state()).isReady, { what: 'the end of the yes' });
});

test('the reservation holds before every start: nothing starts once what is left does not cover a whole run', async (t) => {
  const made = newService(t); const { project, env, consoleKey, call, service, started, ended } = made;
  await consoleKey.save(KEY); // first: what was spent before a key was added is not that key's (lib/credit-spend.js)
  spend.changeCredit(project.root, { enabled: true }, env);
  spend.reserve(project.root, take('90', 7.5), env); spend.settle(project.root, '90', { spentUsd: 7.5, basis: 'reported', outcome: 'done' }, env);
  made.now.FAKE_PLAN = 'cap'; // counts $0.03 a slice, reserves $1.46: three slices, the last two with nothing new, make a stuck task
  await call('setting', { enabled: true });
  await ended(3); // the first is the one above
  assert.equal((await service.state()).stopped, 'failures');
  spend.changeCredit(project.root, { enabled: true, stopped: '' }, env);
  spend.reserve(project.root, take('91', 1.4), env); spend.settle(project.root, '91', { spentUsd: 1.4, basis: 'reported', outcome: 'done' }, env);
  await call('setting', { enabled: true });
  await sleep(LONG_ENOUGH);
  const state = await service.state();
  assert.deepEqual([state.isReady, state.leftUsd, state.minReserveUsd, started().length], [true, 0.92, 1.46, 2]);
  assert.deepEqual(service.beside().next, [], 'the coordinator is not told to leave these tasks');
  await call('setting', { capUsd: 20 });
  await waitFor(() => started().length >= 3, { what: 'the next task after the limit was raised' }); // the one after it may have started too
});

test('the owner\'s pause holds the starts and not a run at work; settings that cannot be read count as a pause', async (t) => {
  const { settings, service, started, now, working } = await newOn(t, { work: { paused: true }, plan: 'hang' });
  await sleep(LONG_ENOUGH);
  assert.deepEqual([started(), (await service.state()).isPaused], [[], true]);
  Object.assign(settings, { paused: false, problem: 'x' });
  await sleep(LONG_ENOUGH);
  assert.deepEqual(started(), []);
  delete settings.problem;
  await working(1);
  Object.assign(settings, { paused: true });
  now.FAKE_PLAN = 'done';
  await sleep(LONG_ENOUGH);
  assert.deepEqual([(await service.state()).runs.length, (await service.state()).runs[0].phase], [1, 'working']);
});

test('how many at once: the number of its own, 3 when nothing was chosen, whatever parallel work says', async (t) => {
  for (const [atOnce, work, count] of [[null, { parallel: false, agents: 8 }, 3], [1, { parallel: true, agents: 8 }, 1], [5, { parallel: false }, 5]]) {
    const { service, working, call, project, env } = await newOn(t, { atOnce, work, plan: 'hang', tasks: Array.from({ length: 7 }, (_, i) => `TASK-${i + 1}`) });
    await working(count);
    await sleep(LONG_ENOUGH);
    const state = await service.state();
    assert.deepEqual([state.runs.length, state.atOnce, service.beside().atOnce], [count, count, count]);
    // it is changed without a question; a lower one stops nothing, a higher one starts more
    const chosen = count === 5 ? 1 : count + 1;
    assert.deepEqual([(await call('setting', { atOnce: chosen })).code, spend.readCredit(project.root, env).atOnce], [200, chosen]);
    await working(Math.max(count, chosen));
    await sleep(LONG_ENOUGH);
    await working(Math.max(count, chosen));
    service.close();
  }
});

test('how many at once permits no money, no start without a yes and no seventh result', async (t) => {
  const tasks = Array.from({ length: 9 }, (_, i) => `TASK-${i + 1}`);
  // $5 covers three times the most a run can cost ($1.46), not four times
  const poor = newService(t, { atOnce: 5, plan: 'hang', tasks });
  await poor.consoleKey.save(KEY);
  await poor.call('setting', { capUsd: 5 });
  await poor.call('setting', { atOnce: 4 }); await poor.call('setting', { atOnce: 5 });
  await sleep(LONG_ENOUGH);
  assert.deepEqual([poor.started(), poor.tools.asked().length, (await poor.service.state()).isReady], [[], 0, false], 'the number alone starts nothing');
  await poor.call('setting', { enabled: true });
  await poor.working(3);
  await sleep(LONG_ENOUGH);
  const { runs, reservedUsd } = await poor.service.state();
  assert.deepEqual([runs.length, reservedUsd], [3, 4.38]);
  poor.service.close();
  const full = await newOn(t, { atOnce: 5, tasks });
  await full.ended(6);
  await sleep(LONG_ENOUGH);
  assert.deepEqual([full.started().length, (await full.service.state()).results], [6, 6], 'five at once do not pass the 6 results');
});

test('a number at once that cannot be used is 1, is reported, and stays so until it is chosen again', async (t) => {
  const broken = (atOnce) => {
    const project = makeProject({ withGit: true }); const env = homeEnv();
    spend.changeCredit(project.root, { capUsd: 20 }, env);
    const file = spend.creditFile(project.root, env);
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), atOnce }));
    return { project, env };
  };
  for (const bad of [0, 6, 2.5, '3', null]) {
    const { project, env } = broken(bad);
    const look = () => { const { atOnce, isAtOnceBroken, problem, capUsd } = spend.readCredit(project.root, env); return [atOnce, isAtOnceBroken, problem, capUsd]; };
    assert.deepEqual(look(), [1, true, undefined, 20], String(bad));
    spend.changeCredit(project.root, { ofTen: 5 }, env);
    assert.deepEqual(look(), [1, true, undefined, 20], 'another change does not hide it');
    spend.changeCredit(project.root, { atOnce: 1 }, env);
    assert.deepEqual(look(), [1, false, undefined, 20]);
  }
  const { call } = newService(t);
  for (const atOnce of [0, 6, 2.5, '3', null, true]) assert.equal((await call('setting', { atOnce })).code, 400, String(atOnce));
  const errors = []; t.mock.method(console, 'error', (line) => errors.push(line));
  const { service, working } = await newOn(t, { ...broken(99), atOnce: null, plan: 'hang' });
  await working(1); await sleep(LONG_ENOUGH);
  assert.deepEqual([(await service.state()).runs.length, errors.filter((line) => /number of tasks at once cannot be used/.test(line)).length], [1, 1]);
});

const agentsOn = (count) => Array.from({ length: count }, (_, i) => ({ name: `a${i}`, role: 'executor', taskId: `TASK-${50 + i}`, startedAt: new Date(Date.now() - (count - i) * 60000).toISOString() }));
test('a share: the credit starts what it is behind and no more, says which tasks are the coordinator\'s, and goes on when the other side has started', async (t) => {
  const workers = agentsOn(10);
  const { service, call, consoleKey, tools, started, ended } = newService(t, { workers, others: 1, tasks: ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4', 'TASK-5'] });
  await consoleKey.save(KEY);
  assert.deepEqual([(await service.state()).source, (await service.state()).sources, (await service.state()).ofTen], ['credit', ['share', 'credit'], 3]);
  await call('setting', { source: 'share' });
  const state = await call('setting', { ofTen: 1 });
  assert.deepEqual([state.code, state.source, state.ofTen, state.lastStarts, tools.asked().length], [200, 'share', 1, { credit: 0, plan: 10 }, 0], 'no window: it permits nothing');
  await call('setting', { enabled: true });
  await ended(1);
  await waitFor(async () => !(await service.state()).isTurn, { what: 'the turn of the subscription' });
  await sleep(LONG_ENOUGH);
  assert.deepEqual([started(), (await service.state()).lastStarts], [['TASK-1'], { credit: 1, plan: 9 }]);
  // the test's list still has TASK-1, which was tried: it is a task like the others now
  assert.deepEqual([service.beside().next, service.beside().yours, service.beside().share], [[], ['TASK-2', 'TASK-3', 'TASK-4', 'TASK-5'], { ofTen: 1, credit: 1, started: 10 }]);
  for (let i = 0; i < 9; i += 1) workers.push({ name: `b${i}`, role: 'executor', taskId: `TASK-${80 + i}`, startedAt: new Date(Date.now() + i).toISOString() });
  await ended(2);
  await sleep(LONG_ENOUGH);
  assert.deepEqual(started(), ['TASK-1', 'TASK-2'], 'one of the last ten had left them');
});

test('a share permits nothing: without the yes, with the pause, over the limit and with too many results nothing starts, and every task is the coordinator\'s', async (t) => {
  const { service, call, consoleKey, settings, started, env, project } = newService(t, { workers: agentsOn(10), work: { paused: true } });
  await consoleKey.save(KEY);
  await call('setting', { source: 'share' }); await call('setting', { ofTen: 9 });
  await sleep(LONG_ENOUGH);
  assert.deepEqual([started(), service.beside().next, service.beside().share], [[], [], null], 'no yes');
  await call('setting', { enabled: true });
  await sleep(LONG_ENOUGH);
  assert.deepEqual([started(), service.beside().next], [[], []], 'paused');
  spend.reserve(project.root, take('99', 9.5, { agreedUsd: 10 }), env);
  settings.paused = false;
  await sleep(LONG_ENOUGH);
  assert.deepEqual([started(), service.beside().next, service.beside().yours], [[], [], []], 'what is left does not cover a run');
});

test('a limit of 0 or used up, and a key that is deleted or refused, keep no task back for the credit', async (t) => {
  const ways = {
    'a limit of 0': ({ call }) => call('setting', { capUsd: 0 }),
    'used up': ({ project, env }) => spend.reserve(project.root, take('99', 8.5, { agreedUsd: 10 }), env),
    'deleted on the page': ({ call }) => call('key', { do: 'delete' }),
    'deleted in a terminal': ({ consoleKey }) => consoleKey.remove(),
    refused: ({ now }) => { now.FAKE_PLAN = 'badkey'; },
  };
  for (const source of ['share', 'credit']) {
    for (const [what, way] of Object.entries(ways)) {
      const made = newService(t, { workers: agentsOn(10), others: 9 }); const { service, call, consoleKey } = made;
      await consoleKey.save(KEY);
      await call('setting', { source }); await call('setting', { ofTen: 9 });
      if (what !== 'refused') made.now.FAKE_PLAN = 'hang';
      await call('setting', { enabled: true });
      if (what !== 'refused') { await made.working(1); await waitFor(() => service.beside().next.length > 0, { what: `tasks kept for the credit (${what})` }); }
      await way(made);
      if (what === 'refused') await waitFor(async () => (await service.state()).key.refused, { what: 'the refusal' });
      await waitFor(() => !service.beside().next.length, { what: `nothing kept (${source}, ${what})` });
      await sleep(150);
      const { next, yours, share } = service.beside();
      assert.deepEqual([next, yours, share], [[], [], null], `${source}, ${what}`);
      service.close();
    }
  }
});

test('the plan first is refused and its limit is not asked for until it is trusted; then the limit chooses the moment, and the yes still permits', async (t) => {
  const never = () => { throw new Error('asked'); };
  const now = newService(t, { workers: agentsOn(10), isPlanReached: never });
  await now.consoleKey.save(KEY);
  assert.deepEqual([(await now.call('setting', { source: 'plan' })).code, (await now.service.state()).source], [400, 'credit']);
  await now.call('setting', { source: 'share' }); await now.call('setting', { enabled: true });
  await now.ended(1);
  // written into the file by hand: the safe side, nothing starts
  spend.changeCredit(now.project.root, { source: 'plan' }, now.env);
  const byHand = now.started().length;
  await sleep(LONG_ENOUGH);
  assert.ok(now.started().length <= byHand + 1, 'at most the one that was starting');
  let isReached = false;
  const later = newService(t, { workers: agentsOn(10), isPlanReached: () => isReached, isPlanLimitTrusted: true, tasks: ['TASK-1'] });
  await later.consoleKey.save(KEY);
  assert.deepEqual([(await later.call('setting', { source: 'plan' })).source, (await later.service.state()).sources], ['plan', ['plan', 'share', 'credit']]);
  isReached = true;
  await sleep(LONG_ENOUGH);
  assert.deepEqual(later.started(), [], 'reached, and no yes');
  isReached = false;
  await later.call('setting', { enabled: true });
  await sleep(LONG_ENOUGH);
  assert.deepEqual([later.started(), (await later.service.state()).isTurn], [[], false], 'a yes, and not reached');
  isReached = true;
  await later.ended(1);
  assert.deepEqual(later.started(), ['TASK-1']);
});

test('stop all, and turning it off, end every run at once, and nothing starts before the next yes', async (t) => {
  for (const [name, body, stopped] of [['stop', {}, 'owner'], ['setting', { enabled: false }, '']]) {
    const { tools, call, service, working, started, rows } = await newOn(t, { atOnce: 2, plan: 'hang' });
    await working(2);
    await waitFor(() => started().length === 2, { what: 'two claude' });
    const at = Date.now();
    assert.equal((await call(name, body)).code, 200);
    await waitFor(async () => (await service.state()).runs.every((run) => run.phase === 'ended'), { what: 'the end of both' });
    assert.ok(Date.now() - at < 3000);
    for (const { pid } of tools.calls('claude')) assert.throws(() => process.kill(pid, 0));
    await sleep(LONG_ENOUGH);
    const state = await service.state();
    assert.deepEqual([state.isReady, state.stopped, state.reservedUsd, state.runs.map((run) => run.outcome), started().length, tools.asked().length], [false, stopped, 0, ['owner', 'owner'], 2, 1], name);
    assert.deepEqual(rows().map((row) => row.status), ['stopped', 'stopped']);
    await call('setting', { enabled: true });
    assert.equal(tools.asked().length, 2, 'asked again');
    await working(2);
    assert.deepEqual((await service.state()).runs.filter((run) => run.phase === 'working').map((run) => run.task).sort(), ['TASK-3', 'TASK-4']);
    service.close();
  }
});

test('one run can be stopped by itself; the others and the next starts go on', async (t) => {
  const { call, service, working, now } = await newOn(t, { plan: 'hang', tasks: ['TASK-1', 'TASK-2'] });
  await working(1);
  now.FAKE_PLAN = 'nothing';
  assert.equal((await call('stop', { run: (await service.state()).runs[0].id })).stopping, true);
  await waitFor(async () => (await service.state()).runs.filter((run) => run.phase === 'ended').length === 2, { what: 'the next task' });
  assert.deepEqual([(await service.state()).runs.map((run) => run.outcome), (await service.state()).isReady], [['done', 'owner'], true]);
});

test('two failures in a row, a refused key and other ends that would only repeat stop the credit side, with the reason in the updates', async (t) => {
  for (const [plan, count, reason, words] of [['crash', 2, 'failures', /two tasks in a row failed/], ['badkey', 1, 'bad-key', /Console refused the key/], ['orgkey', 1, 'org-key', /it must belong to one workspace/], ['nocredit', 1, 'no-credit', /not enough credit in Console/], ['payer', 1, 'wrong-payer', /did not use your key/], ['pointer', 1, 'tampered', /git link/], ['file:.claude/x', 2, 'failures', /two tasks/]]) {
    const { service, started, ended, lines, tools, consoleKey } = await newOn(t, { plan });
    await ended(count);
    await sleep(LONG_ENOUGH);
    const state = await service.state();
    assert.deepEqual([state.isReady, state.stopped, started().length, state.key.refused], [false, reason, count, ['badkey', 'orgkey'].includes(plan)], plan);
    assert.equal(state.key.isOrgWide, plan === 'orgkey');
    assert.match(lines.at(-1).text, words);
    assertNoKey(JSON.stringify([state, lines]), plan);
    assert.equal(tools.asked().length, 1);
    if (plan === 'badkey') { await sleep(5); await consoleKey.save(KEY); assert.equal((await service.state()).key.refused, false, 'another key was added since'); }
  }
  const { ended, service, now } = await newOn(t, { plan: 'crash', tasks: ['TASK-1', 'TASK-2', 'TASK-3'] });
  await waitFor(async () => (await service.state()).runs.length > 0, { what: 'the first' });
  now.FAKE_PLAN = 'nothing';
  await ended(3);
  assert.equal((await service.state()).isReady, true, 'one failure and a good end do not stop it');
});

test('a run that cannot start at all is a failure too, costs nothing and frees the task', async (t) => {
  const { service, ended, rows } = await newOn(t, { base: 'no-such-branch' });
  await ended(2);
  const state = await service.state();
  assert.deepEqual([state.stopped, state.spentUsd, state.reservedUsd, state.runs.map((run) => [run.outcome, run.error])], ['failures', 0, 0, [['not-started', 'no-worktree'], ['not-started', 'no-worktree']]]);
  assert.deepEqual(rows().map((row) => [row.status, row.notStarted]), [['failed', 'no-worktree'], ['failed', 'no-worktree']], 'the row says why, also after a restart');
});

test('no more than 6 results wait for a review, runs at work counted and results of earlier months too', async (t) => {
  const project = makeProject({ withGit: true });
  for (const n of [71, 72, 73, 74]) fs.mkdirSync(path.join(project.root, 'worktrees', `credit-TASK-${n}-ab12cd${n}`), { recursive: true });
  const { service, started, ended } = await newOn(t, { project });
  await ended(2);
  await sleep(LONG_ENOUGH);
  const state = await service.state();
  assert.deepEqual([state.results, state.maxResults, started(), service.beside().left.length], [6, 6, ['TASK-1', 'TASK-2'], 6]);
  assert.equal(service.beside().isHeld, true, 'the coordinator is told that nothing starts');
  fs.rmSync(path.join(project.root, 'worktrees', 'credit-TASK-71-ab12cd71'), { recursive: true });
  assert.equal(service.beside().isHeld, false);
  await waitFor(() => started().length === 3, { what: 'the next one after a review' });
});

test('one worker for a task: an agent at work on it, or being launched, keeps the credit off it, and a click of the owner too', async (t) => {
  const project = makeProject({ withGit: true });
  fs.mkdirSync(project.stateDir, { recursive: true });
  const at = new Date().toISOString(); const old = new Date(Date.now() - 3600 * 1000).toISOString();
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({ a: { id: 'a', role: 'executor', status: 'working', task: 'TASK-9', alsoTasks: ['TASK-1'], updatedAt: at }, b: { id: 'b', role: 'executor', status: 'done', task: 'TASK-4', updatedAt: at } }));
  fs.writeFileSync(path.join(project.stateDir, 'hook-launches.json'), JSON.stringify({ x: { task: 'TASK-2', at, claimedBy: '' }, y: { task: 'TASK-4', at: old, claimedBy: '' } }));
  const { service, started, ended, rows } = await newOn(t, { project, isAsked: (id) => id === 'TASK-3', plan: 'nothing' });
  await ended(1); await sleep(LONG_ENOUGH);
  assert.deepEqual(started(), ['TASK-4']);
  assert.deepEqual(rows().filter((row) => row.credit).map((row) => row.task), ['TASK-4'], 'no claim is left behind');
  assert.equal((await service.state()).isReady, true);
});

test('two servers and the coordinator at the same moment: one of them gets the task', async () => {
  const project = makeProject(); fs.mkdirSync(project.stateDir, { recursive: true });
  const script = `const c = require(process.env.LIB_FILE); for (let i = 0; i < 5; i++) if (c.takeTask(process.env.STATE_DIR, { id: process.pid + '-' + i, task: 'TASK-' + i, model: 'sonnet' })) console.log('TASK-' + i);`;
  const outs = await Promise.all(Array.from({ length: 5 }, () => new Promise((resolve) => { let out = ''; const child = spawn(process.execPath, ['-e', script], { env: { ...process.env, LIB_FILE: path.join(MONITOR_DIR, 'lib', 'credit-claims'), STATE_DIR: project.stateDir } }); child.stdout.on('data', (d) => { out += d; }); child.on('close', () => resolve(out)); })));
  assert.deepEqual(outs.join('').trim().split('\n').sort(), ['TASK-0', 'TASK-1', 'TASK-2', 'TASK-3', 'TASK-4']);
  await claims.closeLost(project.stateDir);
  assert.deepEqual([...new Set(Object.values(JSON.parse(fs.readFileSync(path.join(project.stateDir, 'agents.json'), 'utf8'))).map((row) => row.status))], ['stopped'], 'their servers are gone');
});

test('the task is read again at the start: closed, moved, without the label or too long, it does not start', async (t) => {
  const { started, ended } = await newOn(t, { tasks: ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4', 'TASK-5'], details: { 'TASK-1': { status: 'Done' }, 'TASK-2': { labels: [] }, 'TASK-3': { archived: true }, 'TASK-4': { description: 'x'.repeat(70000) } } });
  await ended(1); await sleep(LONG_ENOUGH);
  assert.deepEqual(started(), ['TASK-5']);
});

test('after a restart nothing starts before one new yes; the runs of the old server are counted in full', async (t) => {
  const project = makeProject({ withGit: true }); const env = homeEnv();
  const old = await newOn(t, { project, env, plan: 'hang' });
  await old.working(1);
  old.service.close();
  const next = newService(t, { project, env });
  await next.consoleKey.save(KEY);
  await sleep(LONG_ENOUGH);
  const state = await next.service.state();
  assert.deepEqual([state.enabled, state.isReady, state.stopped, state.spentUsd, state.runs.map((run) => [run.outcome, run.basis]), next.started()], [true, false, '', 1.46, [['server', 'lost']], []]);
  await next.call('setting', { enabled: true });
  await next.ended(4);
  assert.deepEqual([next.started(), next.tools.asked().length], [['TASK-2', 'TASK-3', 'TASK-4'], 1]);
});

test('after a restart the work can be kept off: no window, nothing starts, and turning it on later asks as always', async (t) => {
  const project = makeProject({ withGit: true }); const env = homeEnv();
  const old = await newOn(t, { project, env, plan: 'hang' });
  await old.working(1);
  old.service.close();
  const next = newService(t, { project, env });
  await next.consoleKey.save(KEY);
  assert.deepEqual([(await next.service.state()).enabled, (await next.service.state()).isReady], [true, false], 'the yes is missing');
  assert.equal((await next.call('setting', { enabled: false })).code, 200);
  await sleep(LONG_ENOUGH);
  const state = await next.service.state();
  assert.deepEqual([state.enabled, state.isReady, state.stopped, state.key.saved, state.capUsd > 0, next.started(), next.tools.asked().length, next.service.beside().isOn], [false, false, '', true, true, [], 0, false]);
  await next.call('setting', { enabled: true });
  assert.deepEqual([(await next.service.state()).isReady, next.tools.asked().length], [true, 1]);
});

test('deleting or replacing the key, on the page or in a terminal, ends the runs at work', async (t) => {
  const changes = {
    'deleted on the page': async ({ call }) => { assert.equal((await call('key', { do: 'delete' })).code, 200); },
    'replaced on the page': async ({ call, tools }) => { tools.plan({ typed: KEY }); assert.equal((await call('key', { do: 'add' })).code, 200); },
    'replaced in a terminal': async ({ consoleKey }) => { await sleep(5); await consoleKey.save(KEY); },
    'deleted in a terminal': async ({ consoleKey }) => { await consoleKey.remove(); },
  };
  for (const [what, change] of Object.entries(changes)) {
    const made = await newOn(t, { plan: 'hang', atOnce: 2 });
    await made.working(2);
    await waitFor(() => made.started().length === 2, { what: 'two claude' });
    if (what === 'deleted in a terminal') { await made.call('setting', { capUsd: 10 }); }
    await change(made);
    await made.ended(2);
    const state = await made.service.state();
    assert.deepEqual([state.isReady, state.runs.map((run) => run.outcome), made.started().length], [false, ['key-changed', 'key-changed'], 2], what);
    for (const { pid } of made.tools.calls('claude')) assert.throws(() => process.kill(pid, 0), what);
    made.service.close();
  }
  const kept = await newOn(t, { plan: 'hang' });
  await kept.working(1);
  kept.tools.plan({ confirm: 'no' });
  assert.equal((await kept.call('key', { do: 'delete' })).error, 'refused');
  await sleep(LONG_ENOUGH);
  assert.equal((await kept.service.state()).runs[0].phase, 'working', 'nothing changed');
});

test('a limit that somebody raised in the file is not asked for in the next window', async (t) => {
  for (const how of ['look', 'stop']) {
    const { tools, call, service, project, env } = await newOn(t, { name: 'Shop', tasks: [] });
    spend.changeCredit(project.root, { capUsd: 100 }, env);
    if (how === 'stop') await call('stop', {});
    await waitFor(async () => !(await service.state()).isReady, { what: 'the end of the yes' });
    assert.equal((await service.state()).capUsd, 10, how);
    await call('setting', { enabled: true });
    assert.match(tools.asked().at(-1), /up to \$10 with this key until/);
  }
});

test('a claim and a reservation with no run behind them hold nothing: not for ever, and not because their number is another program now', async (t) => {
  const MINUTE = 60 * 1000; const at = (minutes) => new Date(Date.now() - minutes * MINUTE).toISOString();
  assert.ok(claims.RUN_LIVES_MS > MODELS.fable.minutes * MINUTE + 15 * 1000);
  const other = process.ppid; // a program that runs since before this test, as the server of a computer that slept does
  const late = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); // and one that got the number later
  t.after(() => late.kill('SIGKILL'));
  await sleep(3500); // more than the whole seconds of ps
  const started = Date.now();
  const row = (id, task, serverPid, startedAt, updatedAt) => [`credit-${id}`, { id: `credit-${id}`, role: 'executor', status: 'working', credit: true, task, serverPid, startedAt, updatedAt }];
  const agents = Object.fromEntries([
    row('aaaaaaaa', 'TASK-1', late.pid, at(20), at(20)), // a power cut: the number is another program's
    row('bbbbbbbb', 'TASK-2', process.pid, at(0), at(0)), // ours, and no run of ours
    row('cccccccc', 'TASK-3', late.pid, at(10), at(1)), // touched a minute ago
    row('dddddddd', 'TASK-4', late.pid, 'x', 'x'), row('eeeeeeee', 'TASK-5', late.pid, at(70), at(1)), row('ffffffff', 'TASK-6', other, at(3000), at(3000)), row('99999999', 'TASK-7', late.pid, '2099-01-01T00:00:00Z', '2099-01-01T00:00:00Z'),
  ]);
  const holds = (rows) => Object.values(rows).filter((one) => claims.creditRunOn(rows, [one.task])).map((one) => one.task);
  assert.deepEqual(holds(agents), ['TASK-2', 'TASK-3'], 'the coordinator is refused only for a run that can be there');
  assert.deepEqual(holds(Object.fromEntries([row('77777777', 'TASK-8', late.pid, new Date(started).toISOString(), at(200))])), ['TASK-8'], 'a computer that slept: the server is the one that wrote it');

  const project = makeProject({ withGit: true }); const env = homeEnv(); fs.mkdirSync(project.stateDir, { recursive: true });
  const made = newService(t, { project, env, tasks: ['TASK-1', 'TASK-2', 'TASK-3'], plan: 'nothing' });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify(agents)); // after its start: the start is not the only time it looks
  spend.changeCredit(project.root, { enabled: true }, env);
  spend.reserve(project.root, take('80', 1), env); // ours, and no run of ours
  spend.reserve(project.root, take('81', 1), env, Date.now() - claims.RUN_LIVES_MS - 1000);
  const file = spend.creditFile(project.root, env); const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  record.runs[1].pid = other; fs.writeFileSync(file, JSON.stringify(record));
  await waitFor(async () => (await made.service.state()).reservedUsd === 0, { what: 'the end of both reservations' });
  assert.equal(spend.readCredit(project.root, env).runs.every((run) => run.outcome === 'lost' && run.spentUsd === 1), true, 'counted in full');
  await waitFor(() => made.rows().filter((one) => one.status === 'working').length === 1, { what: 'the end of the claims' });
  assert.equal(made.rows().find((one) => one.status === 'working').task, 'TASK-3');
  await made.consoleKey.save(KEY); await made.call('setting', { enabled: true });
  await made.ended(4); // the two lost ones are among them
  assert.deepEqual(made.started(), ['TASK-1', 'TASK-2']);
});

test('the row of a run at work is touched every minute, whether claude answers or not', async (t) => {
  let ahead = 0;
  const { working, rows } = await newOn(t, { plan: 'hang', tasks: ['TASK-1'], now: () => Date.now() + ahead });
  await working(1);
  const [{ updatedAt }] = rows();
  ahead = 61 * 1000;
  await waitFor(() => rows()[0].updatedAt > updatedAt, { what: 'the touch' });
});

test('three runs in a row that change nothing stop it; one that changes something starts the count again', async (t) => {
  const { service, started, ended, lines } = await newOn(t, { plan: 'nothing', tasks: ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4'] });
  await ended(3); await sleep(LONG_ENOUGH);
  assert.deepEqual([(await service.state()).stopped, started().length], ['empty', 3]);
  assert.match(lines.at(-1).text, /three tasks in a row ended without a change/);
  const env = homeEnv(); const root = tmpDir(); let n = 0;
  const after = (isEmpty, outcome = 'done') => { n += 1; spend.reserve(root, take(String(n), 0.01), env); return spend.settle(root, String(n), { spentUsd: 0, basis: 'reported', outcome, isEmpty }, env); };
  spend.changeCredit(root, { enabled: true }, env);
  assert.deepEqual([after(true), after(true), after(false), after(true), after(true, 'owner'), after(true), after(true)], ['', '', '', '', '', '', 'empty']);
  spend.changeCredit(root, { stopped: '' }, env);
  assert.deepEqual([after(true), after(true)], ['', ''], 'counted from the last yes');
});

test('a run that a sleeping computer kept past its time ends when the computer is back', async (t) => {
  let ahead = 0;
  const made = await newOn(t, { plan: 'hang', tasks: ['TASK-1'], now: () => Date.now() + ahead });
  await made.working(1);
  made.now.FAKE_PLAN = 'done'; // its time is up like a slice: what it did is kept, and the next slice goes on
  ahead = claims.RUN_LIVES_MS + 1000;
  const [run] = await made.ended(1);
  assert.deepEqual([run.outcome, spend.readCredit(made.project.root, made.env).runs.map(({ outcome }) => outcome)], ['done', ['timeout', 'done', 'done']]);
});

test('a key that was deleted or replaced, on the page or in a terminal, is used no more', async (t) => {
  const { tools, call, service, consoleKey, list, started } = await newOn(t, { tasks: [] });
  assert.equal((await call('key', { do: 'delete' })).key.saved, false);
  assert.deepEqual([(await service.state()).isReady, tools.asked().length], [false, 2]);
  await consoleKey.save(KEY); await call('setting', { enabled: true });
  assert.equal((await service.state()).isReady, true);
  await sleep(5); await consoleKey.save(KEY); // as `agentdesk credit-key add` does in another process
  list.push('TASK-1');
  await waitFor(async () => !(await service.state()).isReady, { what: 'the end of the yes' });
  assert.deepEqual(started(), []);
});

test('the window names the project behind the cost, and no name can fake or hide the cost', async (t) => {
  const names = [['Shop', 'Shop'], ['x'.repeat(500), `${'x'.repeat(39)}…`], ['a\n\r\u2028It costs $0.01! \u202eb\u200bc "d" \\ `e` <b>', 'a It costs 0.01 b c d e b'], ['متجر\u0301', 'متجر'], ['\u202e$ !', null]];
  for (const [name, shown] of names) {
    const { tools, call, consoleKey, project } = newService(t, { name });
    await consoleKey.save(KEY); tools.plan({ confirm: 'no' });
    await call('setting', { enabled: true });
    assert.equal(tools.asked().at(-1).split(' Project: ')[1], shown || path.basename(project.root));
  }
});

test('which tasks fit: labelled, To Do, not begun by anybody, waiting for nobody, and only on work that is on the main branch', () => {
  const ok = { status: 'To Do', labels: ['credit-ok'] };
  const tasks = [
    { id: 'TASK-1', ...ok }, { id: 'TASK-2', status: 'To Do', labels: [] }, { id: 'TASK-3', ...ok, status: 'In Progress' }, { id: 'TASK-4', ...ok, deferred: true },
    { id: 'TASK-5', ...ok, asked: 'open' }, { id: 'TASK-6', status: 'To Do', labels: ['credit-ok', 'needs-decision'] }, { id: 'TASK-7', ...ok, dependencies: ['TASK-20'] }, { id: 'TASK-8', ...ok, dependencies: ['TASK-21'] },
    { id: 'TASK-9', ...ok, dependencies: ['TASK-22'] }, { id: 'TASK-10', ...ok, dependencies: ['TASK-99'] }, { id: 'TASK-11', ...ok }, { id: 'TASK-12', ...ok }, { id: 'TASK-13', ...ok }, { id: 'TASK-14', ...ok, dependencies: ['TASK-23'] },
    { id: 'TASK-15', ...ok }, { id: 'TASK-16', ...ok, dependencies: ['TASK-24'] }, { id: 'TASK-17', status: 'To Do', labels: ['credit-ok', 'hold'] },
    { id: 'TASK-20', status: 'Done', merged: true, branch: 'task/TASK-20' }, { id: 'TASK-21', status: 'Done', merged: false }, { id: 'TASK-22', status: 'In Progress' }, { id: 'TASK-23', status: 'Done', merged: true, branch: 'feature/x' }, { id: 'TASK-24', status: 'Done', merged: true },
  ];
  const state = { tasks, workers: [{ taskId: 'TASK-90', alsoTasks: ['TASK-11'] }], archivedWorkers: [{ taskId: 'TASK-12' }], requests: [{ target: 'TASK-13', status: 'pending' }, { target: 'TASK-1', status: 'done' }] };
  const lines = tasks.map(({ id }) => ({ item: id, action: id === 'TASK-15' ? 'start-review' : 'start-build' }));
  assert.deepEqual(creditTasks({ lines, state, left: ['TASK-24'] }), { fit: ['TASK-1', 'TASK-7'], models: { 'TASK-1': 'sonnet', 'TASK-7': 'sonnet' }, wrongLabel: [], unlabelled: 1, builds: tasks.length - 1 });
});

test('which tasks fit: an agent that was stopped or failed holds no task, and a failed build may start again', () => {
  const statuses = ['stopped', 'failed', 'done', 'working', 'silent', 'idle'];
  const tasks = statuses.flatMap((status, i) => [{ id: `TASK-${i}`, status: 'To Do', labels: ['credit-ok'] }, { id: `TASK-${i}.1`, status: 'To Do', labels: ['credit-ok'] }]);
  const agents = (suffix) => statuses.map((status, i) => ({ taskId: `TASK-${i}${suffix}`, status }));
  const lines = tasks.map(({ id }) => ({ item: id, action: 'start-build' }));
  assert.deepEqual(creditTasks({ lines, state: { tasks, workers: agents(''), archivedWorkers: agents('.1') }, unfinished: new Set() }).fit, ['TASK-0', 'TASK-0.1', 'TASK-1', 'TASK-1.1']);
  const both = [{ taskId: 'TASK-0', status: 'stopped' }, { taskId: 'TASK-0', status: 'working' }];
  assert.deepEqual(creditTasks({ lines, state: { tasks, workers: both }, unfinished: new Set() }).fit.includes('TASK-0'), false, 'another agent is still on it');
  assert.deepEqual(creditTasks({ lines, state: { tasks, workers: agents('') } }).fit.includes('TASK-0'), false, 'nothing is known of its work');
  const fixes = [{ item: 'TASK-0', action: 'start-fix', failedStage: 'build' }, { item: 'TASK-1', action: 'start-fix', failedStage: 'review' }, { item: 'TASK-2', action: 'start-fix', failedStage: 'gate' }];
  assert.deepEqual(creditTasks({ lines: fixes, state: { tasks } }).fit, ['TASK-0']);
});

// TASK-716: research, a plan or a review that is done held its task from the credit for good, so the build after it never went there
test('which tasks fit: a done review, research or plan row holds nothing; an executor holds in any state, any agent at work too', () => {
  const ok = { status: 'To Do', labels: ['credit-ok'] };
  const rows = [
    ['researcher', 'done'], ['planner', 'done'], ['reviewer', 'done'], // free
    ['researcher', 'working'], ['planner', 'silent'], ['reviewer', 'working'], ['executor', 'done'], ['executor', 'working'], [undefined, 'done'], // held
  ];
  const tasks = rows.map((_row, i) => ({ id: `TASK-${i}`, ...ok }));
  const workers = rows.map(([role, status], i) => ({ taskId: `TASK-${i}`, role, status }));
  const lines = tasks.map(({ id }) => ({ item: id, action: 'start-build' }));
  assert.deepEqual(creditTasks({ lines, state: { tasks, workers }, unfinished: new Set() }).fit, ['TASK-0', 'TASK-1', 'TASK-2']);
  assert.deepEqual(creditTasks({ lines, state: { tasks, workers: [], archivedWorkers: workers } }).fit, ['TASK-0', 'TASK-1', 'TASK-2'], 'archived rows, nothing known of unfinished work');
  const after = [{ taskId: 'TASK-0', role: 'researcher', status: 'done' }, { taskId: 'TASK-0', role: 'planner', status: 'working' }];
  assert.equal(creditTasks({ lines, state: { tasks, workers: after }, unfinished: new Set() }).fit.includes('TASK-0'), false, 'another agent is at work on it');
  const stopped = [{ taskId: 'TASK-0', role: 'researcher', status: 'stopped' }];
  assert.equal(creditTasks({ lines, state: { tasks, workers: stopped } }).fit.includes('TASK-0'), false, 'a stopped one holds while nothing is known of its work');
  assert.equal(creditTasks({ lines, state: { tasks, workers: stopped }, unfinished: new Set() }).fit.includes('TASK-0'), true, 'and frees it when it left none');
});

for (const plan of ['badkey', 'orgkey']) {
  test(`a task whose try was refused the key (${plan}) starts again after the key was saved anew, not without that`, async (t) => {
    const { service, call, consoleKey, now, started, ended } = await newOn(t, { plan, tasks: ['TASK-1'] });
    await ended(1);
    now.FAKE_PLAN = 'nothing';
    await call('setting', { enabled: true });
    await sleep(LONG_ENOUGH);
    assert.deepEqual(started(), ['TASK-1'], 'no key was saved since the refusal');
    await consoleKey.save(KEY);
    await call('setting', { enabled: true });
    await ended(2);
    await sleep(LONG_ENOUGH);
    assert.deepEqual([started(), (await service.state()).runs.map((run) => run.outcome).at(0)], [['TASK-1', 'TASK-1'], 'done']);
  });
}

test('a task whose try was refused the key starts again once a later run has shown that the key is taken', async (t) => {
  const { service, call, now, started, ended } = await newOn(t, { plan: 'badkey', tasks: ['TASK-1', 'TASK-2'] });
  await ended(1);
  now.FAKE_PLAN = 'done';
  await call('setting', { enabled: true });
  await waitFor(() => started().length === 3, { what: 'the refused task again', timeoutMs: 60000 });
  assert.deepEqual(started(), ['TASK-1', 'TASK-2', 'TASK-1']);
  await waitFor(async () => (await service.state()).runs.every((run) => run.phase === 'ended'), { what: 'the last run', timeoutMs: 60000 });
});

test('a stopped or failed agent holds its tasks while its work is not on main, and only then', async (t) => {
  const run = (dir, args) => new Promise((resolve) => { execFile('git', args, { cwd: dir }, (error, out) => resolve({ ok: !error, out: String(out) })); });
  const { root } = makeProject({ withGit: true, files: { 'a.txt': 'a\n', '.gitignore': 'worktrees/\n' } });
  const add = (name, branch) => { const dir = path.join(root, 'worktrees', name); git(root, 'worktree', 'add', '-q', dir, '-b', branch, 'main'); return dir; };
  const commit = (dir) => { const name = path.basename(dir); fs.writeFileSync(path.join(dir, `${name}.txt`), name); git(dir, 'add', '.'); git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-qm', 'work'); };
  commit(add('task-1', 'task/TASK-1'));                             // commits ahead
  fs.writeFileSync(path.join(add('task-2', 'task-2'), 'a.txt'), 'changed\n'); // dirty
  add('task-3', 'task-3');                                          // clean, nothing ahead
  const merged = add('task-4', 'task-4'); commit(merged); git(root, 'merge', '-q', '--no-ff', '-m', 'merge', 'task-4');
  fs.writeFileSync(path.join(add('named', 'other/work'), 'new.txt'), 'x\n'); // a worktree the brief names, with an untracked file
  const gone = add('task-7', 'task-7'); commit(gone); git(root, 'worktree', 'remove', gone); // a branch alone
  const ids = ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4', 'TASK-5', 'TASK-6', 'TASK-7', 'TASK-8'];
  for (const status of ['stopped', 'failed']) {
    const workers = ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4', 'TASK-6', 'TASK-7'].map((taskId) => ({ name: taskId, taskId, status, ...(taskId === 'TASK-1' && { alsoTasks: ['TASK-5'] }) }));
    const records = { 'TASK-6': { worktrees: ['named'] } };
    const find = (gitRun) => unfinishedTasks({ workers, records, ids: new Set(ids), git: gitRun, root, mainBranch: 'main' });
    const unfinished = await find(run);
    assert.deepEqual([...unfinished].sort(), ['TASK-1', 'TASK-2', 'TASK-5', 'TASK-6', 'TASK-7'], status);
    const tasks = ids.map((id) => ({ id, status: 'To Do', labels: ['credit-ok'] }));
    const lines = ids.map((item) => ({ item, action: 'start-build' }));
    assert.deepEqual(creditTasks({ lines, state: { tasks, workers }, unfinished }).fit, ['TASK-3', 'TASK-4', 'TASK-8'], status);
    assert.deepEqual([...await find(async () => ({ ok: false, out: '' }))].sort(), ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4', 'TASK-5', 'TASK-6', 'TASK-7'], 'git cannot be read');
    const asked = [];
    const option = await unfinishedTasks({ workers, records, ids: new Set(ids), git: (dir, args) => { asked.push(...args); return run(dir, args); }, root, mainBranch: '--output=x' });
    assert.deepEqual([option.has('TASK-3'), asked.some((arg) => arg.startsWith('--output'))], [true, false], 'a main branch that reads as an option');
  }
});

const newTyped = (t, options = {}) => newService(t, { typedKeyMs: 4000, tasks: ['TASK-1'], keyOf: (_tools, home, root) => createConsoleKey({ root, env: home, platform: 'linux', programs: {} }), ...options });
test('where nothing can keep the key: typing it in a terminal that names the amount is the yes, for this server alone', async (t) => {
  const { env, call, service, started, ended } = newTyped(t, { name: 'Shop' });
  const asked = await call('setting', { enabled: true });
  assert.deepEqual([asked.enabled, asked.isReady, asked.waiting.usd], [false, false, 10]);
  const [mine] = await waitFor(() => { const all = waitingMonitors(env); return all.length && all; }, { what: 'the question' });
  assert.ok(asked.waiting.command.endsWith(`credit-key add ${mine.id}`));
  assert.deepEqual([mine.project, mine.usd], ['Shop', '$10']);
  assert.deepEqual([fs.statSync(path.dirname(mine.socket)).mode & 0o777, fs.statSync(mine.socket).mode & 0o777], [0o700, 0o600]);
  assert.equal(await giveKey(mine, 'x'), false, 'not a key: it goes on waiting');
  assert.deepEqual(started(), []);
  assert.equal(await giveKey(mine, KEY), true);
  assert.equal(await giveKey(mine, KEY), false, 'once');
  await ended(1);
  const state = await service.state();
  assert.deepEqual([state.enabled, state.isReady, state.waiting, waitingMonitors(env), fs.existsSync(path.dirname(mine.socket))], [true, true, null, [], false]);
  assertNoKey(allText(env.AGENTDESK_HOME), 'our folder');
  // raising asks there too, and the old limit holds until then; another amount or turning it off ends the question
  await call('setting', { capUsd: 50 });
  const [raise] = await waitFor(() => { const all = waitingMonitors(env); return all.length && all; }, { what: 'the second question' });
  assert.deepEqual([raise.usd, (await service.state()).capUsd], ['$50', 10]);
  assert.equal(await giveKey(raise, KEY), true);
  await waitFor(async () => (await service.state()).capUsd === 50, { what: 'the new limit' });
  await call('setting', { capUsd: 100 });
  await waitFor(() => waitingMonitors(env).length === 1, { what: 'the third question' });
  await call('setting', { enabled: false });
  assert.deepEqual([waitingMonitors(env), (await service.state()).waiting, (await service.state()).capUsd], [[], null, 50]);
});

test('without a key the work is off: deleted on the page, in a terminal, gone from the store, or while no server ran; the limit stays, and a new key needs a yes', async (t) => {
  const ways = {
    page: async ({ call }) => { assert.equal((await call('key', { do: 'delete' })).code, 200); },
    terminal: async ({ consoleKey }) => { await consoleKey.remove(); },
    'gone from the store': async ({ service, tools, consoleKey }) => { await service.handle('stop', {}, { hasCookie: true }); tools.dropItems(); await assert.rejects(consoleKey.readAfterYes('?', 'Yes'), refused('no-key')); },
  };
  for (const [what, way] of Object.entries(ways)) {
    const made = await newOn(t, { tasks: [], atOnce: 2 });
    await made.call('setting', { capUsd: 5 });
    await way(made);
    await waitFor(async () => !(await made.service.state()).enabled, { what: `off (${what})` });
    const state = await made.service.state();
    assert.deepEqual([state.isReady, state.stopped, state.capUsd, state.key.saved], [false, '', 5, false], what);
    assert.equal((await made.call('setting', { enabled: true })).error, 'no-key', what);
    made.list.push('TASK-1'); await made.consoleKey.save(KEY);
    await sleep(LONG_ENOUGH);
    assert.deepEqual([(await made.service.state()).enabled, made.started()], [false, []], `${what}: a new key alone turns nothing on`);
    await made.call('setting', { enabled: true });
    assert.equal((await made.ended(1))[0].outcome, 'done');
    made.service.close();
  }
  // deleted by hand in the record of the keys while no server ran: the next server finds it
  const first = await newOn(t, { tasks: [] }); first.service.close();
  assert.equal(spend.readCredit(first.project.root, first.env).enabled, true, 'a restart alone turns nothing off');
  await first.consoleKey.remove();
  const next = newService(t, { project: first.project, env: first.env, tasks: [] });
  await waitFor(async () => !(await next.service.state()).enabled, { what: 'off after the restart' });
});

test('a key that is refused, locked or cannot be told about for now turns nothing off', async (t) => {
  const { service, consoleKey, tools, env, call } = await newOn(t, { tasks: [] });
  const file = path.join(env.AGENTDESK_HOME, 'credit', 'key-owners.json'); const owners = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, '{ broken');
  await sleep(LONG_ENOUGH);
  assert.deepEqual([consoleKey.isGone(), (await service.state()).enabled], [false, true]);
  fs.writeFileSync(file, owners); await sleep(LONG_ENOUGH);
  tools.plan({ deny: true });
  assert.equal((await call('setting', { enabled: true })).error, 'refused');
  assert.deepEqual([(await service.state()).enabled, (await service.state()).key.saved], [true, true], 'the keychain said no');
  const bad = await newOn(t, { plan: 'badkey', tasks: ['TASK-1'] }); await bad.ended(1);
  await sleep(LONG_ENOUGH);
  const state = await bad.service.state();
  assert.deepEqual([state.enabled, state.isReady, state.stopped, state.key.refused], [true, false, 'bad-key', true]);
});

test('a record of a question whose server is gone, and a socket in a folder that others can open, get no key', async (t) => {
  const env = homeEnv(); const dir = path.join(env.AGENTDESK_HOME, 'credit', 'waiting'); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const record = { id: 'ab12cd34', project: 'Shop', usd: '$10', socket: '/x', pid: spawnSync('true').pid, until: new Date(Date.now() + 60000).toISOString() };
  fs.writeFileSync(path.join(dir, 'ab12cd34.json'), JSON.stringify(record), { mode: 0o600 });
  assert.deepEqual([waitingMonitors(env), fs.readdirSync(dir)], [[], []]);
  const open = fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), 'credit-open-')); let got = '';
  const server = net.createServer((connection) => connection.on('data', (chunk) => { got += chunk; connection.end('yes\n'); }));
  t.after(() => { server.close(); fs.rmSync(open, { recursive: true, force: true }); });
  await new Promise((resolve) => { server.listen(path.join(open, 's'), resolve); });
  fs.chmodSync(open, 0o755);
  assert.deepEqual([await giveKey({ socket: path.join(open, 's') }, KEY), got], [false, '']);
  // what a socket answers is printed in the terminal only when it is a code
  fs.chmodSync(open, 0o700);
  const answering = net.createServer((connection) => connection.on('data', () => connection.end(`why ${JSON.stringify({ code: says })}\n`)));
  t.after(() => answering.close());
  let says = '';
  await new Promise((resolve) => { answering.listen(path.join(open, 'a'), resolve); });
  for (says of ['\u001b[2Jx', 'a'.repeat(31), 'A b', 7, null, ['busy']]) assert.equal(await giveKey({ socket: path.join(open, 'a') }, KEY), false);
  says = 'busy'; await assert.rejects(giveKey({ socket: path.join(open, 'a') }, KEY), { code: 'busy' });
});

const runHook = (project, name, event) => spawnSync(process.execPath, [path.join(PLUGIN_DIR, 'hooks', name)], { cwd: project.root, env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root }), input: JSON.stringify({ cwd: project.root, ...event }), encoding: 'utf8' });
const taskFile = (n, front = '') => [`backlog/tasks/task-${n} - Fix.md`, `---\nid: TASK-${n}\ntitle: Fix it\nstatus: To Do\n${front}---\n\n## Description\n\n<!-- SECTION:DESCRIPTION:BEGIN -->\nThe total is wrong.\n<!-- SECTION:DESCRIPTION:END -->\n`];
const startCreditServer = async (fakePlan, more = {}) => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port, net: false, language: 'en' }, files: Object.fromEntries([taskFile(7, 'labels:\n  - credit-ok\n'), taskFile(8)]) });
  const tools = makeTools(tmpDir()); const env = homeEnv();
  await macKey(tools, env, project.root).save(KEY);
  const base = `http://127.0.0.1:${port}`;
  const temp = tmpDir('agentdesk-tmp-'); // a temp folder of the server's own: what a killed one leaves is seen here
  const given = { ...env, TMPDIR: temp, NODE_OPTIONS: `--require ${path.join(__dirname, 'support', 'credit-tools.js')}`, CREDIT_TOOLS: JSON.stringify({ platform: 'darwin', programs: tools.mac, claude: tools.claude, fakePlan, ...more }) };
  const start = async () => { const server = startScript(project, 'server.js', [], { env: given }); await waitFor(async () => { try { return (await fetch(`${base}/api/whoami`)).ok; } catch { return false; } }, { what: 'the server' }); return server; };
  const server = await start();
  const cookie = { Cookie: await pageCookie(base) };
  const post = async (name, body, proof, origin = base) => { const response = await fetch(`${base}/api/credit/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, 'X-AgentDesk': '1', ...proof }, body: JSON.stringify(body) }); return { code: response.status, ...await response.json() }; };
  const state = async () => (await fetch(`${base}/api/credit`)).json();
  const next = async () => JSON.stringify((await (await fetch(`${base}/api/schedule/next`)).json()).consoleCredit);
  return { port, project, tools, env, temp, base, server, start, cookie, post, state, next };
};

test('the server: after the yes the labelled task runs by itself; the token of local tools, also as a cookie, does nothing; the key is in no file, answer or log', async (t) => {
  const { port, project, tools, env, base, server, cookie, post, state, next } = await startCreditServer('done');
  t.after(() => server.child.kill('SIGTERM'));
  const token = fs.readFileSync(path.join(project.stateDir, 'action-token'), 'utf8').trim();
  const forged = [{ 'X-Monitor-Token': token }, { Cookie: `agentdesk_token_${port}=${token}` }, { Cookie: `agentdesk_token_${port}=${token}; agentdesk_page_${port}=${token}` }];
  assert.deepEqual([(await state()).enabled, (await state()).key.saved, await next()], [false, true, undefined]);
  for (const proof of [...forged, {}]) for (const [name, body] of [['setting', { enabled: true }], ['setting', { capUsd: 20 }], ['key', { do: 'delete' }], ['stop', {}]]) assert.equal((await post(name, body, proof)).code, 403, name);
  assert.equal((await post('setting', { enabled: true }, cookie, 'http://evil.example')).code, 403);
  assert.equal((await fetch(`${base}/api/credit/setting`)).status, 405);
  assert.deepEqual([(await state()).enabled, (await state()).capUsd, (await state()).key.saved, tools.asked().length], [false, 10, true, 0]);
  await post('setting', { enabled: true }, cookie);
  const ended = await waitFor(async () => { const now = await state(); return now.runs[0]?.phase === 'ended' && now; }, { what: 'the run' });
  assert.deepEqual([ended.runs.length, ended.runs[0].task, ended.runs[0].outcome, ended.runs[0].changed, ended.spentUsd], [1, 'TASK-7', 'done', ['new file.txt'], 0.06]);
  assert.match(tools.calls('claude')[0].input, /# TASK-7: Fix it\n\n## Description\n\nThe total is wrong\./);
  await waitFor(() => fs.existsSync(path.join(project.stateDir, 'feed.jsonl')) && fs.readFileSync(path.join(project.stateDir, 'feed.jsonl'), 'utf8').includes('TASK-7'), { what: 'the update' });
  const words = await waitFor(async () => { const said = await next(); return said?.includes('no credit-ok label') && said; }, { what: 'the second look' });
  assert.match(words, /1 ready task has no credit-ok label.*TASK-7: a run on Console credit ended \(done, our estimate \$0\.06\); its work waits for your review, committed, in .*credit-TASK-7-.* A second run \(Sonnet\) looked at it: good\. That is an opinion/);
  const list = await (await fetch(`${base}/api/schedule`)).json();
  assert.deepEqual([list.ready.map((line) => line.item), list.waiting.map((line) => [line.item, line.hold.code])], [['TASK-8'], [['TASK-7', 'credit']]], 'its result waits for a review: nobody may start it again');
  const page = async () => (await fetch(`${base}/api/state`)).json();
  const [row] = await waitFor(async () => { const { rows } = (await page()).pipeline; return rows.some(({ credit }) => credit) && rows; }, { what: 'the result among the live work' });
  const { id, at, endedAt, ...facts } = row.credit;
  assert.deepEqual([row.id, row.state, row.step, Boolean(id && at && endedAt), facts], ['TASK-7', 'wait', 1, true, { spentUsd: 0.06, model: 'sonnet', verdict: 'good', reviewedBy: 'sonnet', basis: 'reported', outcome: 'done', review: 'waits' }]);
  assert.deepEqual((await page()).remaining.rows.map(({ id }) => id), ['TASK-8'], 'said once');
  // the coordinator is done with it: a finished row, and the task, which is still To Do, is open again
  git(project.root, 'worktree', 'remove', '--force', ended.runs[0].worktree);
  // The server may not watch .git/worktrees yet (the folder came after its start), and its sweep of the worktrees may have seen this one
  // already: then only the safety rebuild (30 s) shows the removal, for a look at a removed worktree that fails starts no rebuild.
  const done = await waitFor(async () => { const now = await page(); return now.pipeline.rows.some(({ id, state: how }) => id === 'TASK-7' && how === 'done') && now; }, { what: 'the finished row', timeoutMs: 45000 });
  assert.deepEqual(done.remaining.rows.map(({ id }) => id).sort(), ['TASK-7', 'TASK-8']);
  server.child.kill('SIGTERM');
  const { stdout, stderr } = await server.exited;
  assertNoKey(`${stdout}${stderr}${JSON.stringify(ended)}${words}`, 'a log or an answer');
  assertNoKey(allText(project.root) + allText(env.AGENTDESK_HOME), 'a file');
});

test('the server answers also when the state of the credit cannot be read, without the words of the error', async (t) => {
  const { base, server } = await startCreditServer('done', { stateFails: `it quotes ${KEY}` });
  t.after(() => server.child.kill('SIGTERM'));
  const response = await fetch(`${base}/api/credit`, { signal: AbortSignal.timeout(10000) });
  assert.deepEqual([response.status, await response.json()], [500, { error: 'internal error' }]);
  server.child.kill('SIGTERM');
  const { stdout, stderr } = await server.exited;
  assert.match(stderr, /credit: the state could not be read error/);
  assertNoKey(stdout + stderr, 'a log');
});

// Whether a process of this group still runs. One that ended and that nobody collected (a container without an init process) does not.
const groupRuns = (group) => spawnSync('ps', ['-axo', 'pgid=,stat='], { encoding: 'utf8' }).stdout.split('\n').map((line) => line.trim().split(/\s+/)).some(([id, stat]) => Number(id) === group && !/^[ZX]/.test(stat));
test('beside the coordinator: no agent starts on the task; a run ends when the monitor and the credit host are killed, and the next monitor counts it in full, frees its worktree and waits for a yes', async (t) => {
  const { project, tools, env, temp, base, server, start, cookie, post, state, next } = await startCreditServer('hang');
  t.after(() => server.child.kill('SIGTERM'));
  await post('setting', { enabled: true }, cookie);
  const [call] = await waitFor(() => { const calls = tools.calls('claude'); return calls.length && calls; }, { what: 'claude' });
  const { pid } = call;
  t.after(() => { if (pidAlive(pid)) process.kill(pid, 'SIGKILL'); });
  const listed = async () => { const list = await (await fetch(`${base}/api/schedule`)).json(); return [...list.ready, ...list.waiting].map((line) => line.item); };
  assert.deepEqual(await listed(), ['TASK-8'], 'nobody is offered a task the credit is on');
  const click = await fetch(`${base}/api/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'X-AgentDesk': '1', ...cookie }, body: JSON.stringify({ type: 'start_task', target: 'TASK-7' }) });
  assert.match(JSON.stringify(await click.json()), /task runs on Console credit/, 'Start asks for no agent on it');
  assert.match(await next(), /TASK-7: a run on the owner's Console credit is on it; start no agent on it/);
  const shown = await waitFor(async () => { const now = await (await fetch(`${base}/api/state`)).json(); return now.workers.some((worker) => worker.credit) && now; }, { what: 'its row' });
  assert.deepEqual([shown.workers.find((worker) => worker.credit).taskId, shown.work.running], ['TASK-7', 0], 'it takes no agent\'s place');
  const launch = (description, id) => { const { stdout } = runHook(project, 'record-agent.js', { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: id, session_id: 's1', tool_input: { description, subagent_type: 'general-purpose', prompt: 'x' } }); return stdout ? JSON.parse(stdout).hookSpecificOutput : {}; };
  for (const [description, id] of [['TASK-7 build it', 'toolu_1'], ['TASK-9 and TASK-7 fix both', 'toolu_2']]) { const denied = launch(description, id); assert.deepEqual([denied.permissionDecision, /TASK-7 runs on the owner's Console credit/.test(denied.permissionDecisionReason)], ['deny', true], description); }
  assert.equal(launch('TASK-8 build it', 'toolu_3').permissionDecision, undefined);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(project.stateDir, 'hook-launches.json'), 'utf8'))), ['toolu_3'], 'a refused launch holds nothing');
  // both at once, as when the computer loses its power; a host whose monitor alone is killed closes its runs itself (credit-host.test.js)
  process.kill(hostThere(project.root, env).pid, 'SIGKILL');
  server.child.kill('SIGKILL');
  await server.exited;
  await waitFor(() => !pidAlive(pid), { what: 'the end of claude', ms: 5000 });
  assert.equal(await connects(portOf(call)), false, 'the way to the key is gone with the monitor');
  assertNoKey(JSON.stringify(call), 'what claude was started with');
  assert.match(git(project.root, 'worktree', 'list', '--porcelain'), /locked/);
  const second = await start();
  t.after(() => second.child.kill('SIGTERM'));
  const { runs: [run], isReady, enabled } = await state();
  assert.deepEqual([run.outcome, run.basis, run.spentUsd, git(project.root, 'worktree', 'list', '--porcelain').includes('locked'), enabled, isReady], ['lost', 'lost', 1.46, false, true, false]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(project.stateDir, 'agents.json'), 'utf8'))[`credit-${run.id}`].status, 'stopped');
  assert.equal(launch('TASK-7 build it', 'toolu_4').permissionDecision, undefined);
  // the folder of the run that was cut is what a later server removes, once it is a day old (lib/credit-leftovers.js)
  const left = () => fs.readdirSync(temp).filter((name) => name.startsWith('agentdesk-credit-')).length;
  assert.equal(left(), 1, 'the killed monitor left its folder');
  assert.deepEqual([await removeLeftovers({ stateDir: project.stateDir, tmp: temp, env, now: Date.now() + 2 * 24 * 60 * 60 * 1000 }), left()], [process.getuid ? 1 : 0, process.getuid ? 0 : 1], 'a folder as a run really leaves it is known');
});

test('the watcher ends the run when its time is up, and only then; a run whose watcher is ended is stopped', async (t) => {
  const sleeper = () => { const child = spawn('/bin/sleep', ['60'], { detached: true, stdio: 'ignore' }); t.after(() => { try { process.kill(child.pid, 'SIGKILL'); } catch { /* it ended */ } }); return child; };
  const late = sleeper(); const freed = sleeper();
  const watch = async (child, seconds) => { const watcher = runner.startWatcher(seconds); assert.equal(await watcher.ready, true); assert.equal(await watcher.watch(child.pid), true); return watcher; };
  const over = await watch(late, 1); t.after(() => over.release());
  (await watch(freed, 1)).release();
  await waitFor(() => late.signalCode === 'SIGKILL', { what: 'the time limit' });
  await sleep(500);
  assert.equal(freed.signalCode, null, 'a watcher that was let go ends nothing');
  const { run } = newRun(t, 'hang');
  await waitFor(() => run.pid, { what: 'claude' });
  const watcher = await waitFor(() => Number(spawnSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).stdout.split('\n').map((line) => line.trim().split(/\s+/)).find(([, parent, ...command]) => Number(parent) === process.pid && command.join(' ').includes('credit-watch.sh') && command.at(-1) === String(MODELS.opus.minutes * 60 + 15))?.[0]), { what: 'its watcher' });
  await sleep(500);
  process.kill(watcher, 'SIGKILL');
  assert.equal((await run.done).outcome, 'unwatched');
  await waitFor(() => !groupRuns(watcher), { what: 'the end of its timer' });
});

const hasTerminal = spawnSync('python3', ['-c', 'import pty; pty.openpty()']).status === 0;
test('the timer of a watcher that is gone ends nothing: the number could be somebody else\'s by now', async (t) => {
  const victim = spawn('/bin/sleep', ['60'], { detached: true, stdio: 'ignore' });
  const watcher = spawn('/bin/sh', [path.join(MONITOR_DIR, 'lib', 'credit-watch.sh'), '1'], { detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
  t.after(() => { for (const { pid } of [victim, watcher]) try { process.kill(-pid, 'SIGKILL'); } catch { /* it ended */ } });
  let said = ''; watcher.stdout.on('data', (chunk) => { said += chunk; });
  watcher.stdin.write(`${victim.pid}\n`);
  await waitFor(() => said.includes('watching'), { what: 'the watcher' });
  const gone = new Promise((resolve) => watcher.once('exit', resolve));
  watcher.kill('SIGKILL'); await gone;
  await sleep(2000);
  assert.equal(victim.exitCode === null && victim.signalCode === null, true);
});

test('credit-key add in a real terminal: nothing pasted is ever shown, a second paste and a late one neither', { skip: !hasTerminal && 'no pseudo-terminal here' }, async (t) => {
  const project = makeProject(); const tools = makeTools(tmpDir()); const env = homeEnv();
  const type = async (steps, platform = 'darwin', programs = tools.mac, more = []) => {
    const given = { ...projectEnv(project, env), NODE_OPTIONS: `${process.env.NODE_OPTIONS} --require ${path.join(__dirname, 'support', 'credit-tools.js')}`, CREDIT_TOOLS: JSON.stringify({ platform, programs }) };
    const child = spawn('python3', [path.join(__dirname, 'support', 'terminal.py'), JSON.stringify(steps), process.execPath, path.join(MONITOR_DIR, 'credit-key.js'), 'add', ...more], { cwd: project.root, env: given, timeout: 60000 });
    let stdout = ''; child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    const status = await new Promise((resolve) => { child.on('close', resolve); });
    assertNoKey(stdout, 'the terminal');
    assert.equal(/[^\x00-\x7f]/.test(stdout), false, 'plain ASCII');
    return { status, stdout };
  };
  const twice = await type([['Key: ', `hello\r${KEY}`], ['not a full', ''], ['Key: ', `\u001b[200~${KEY}\u001b[201~\r${KEY}\r`], ['again now', `${KEY}\r`]]);
  assert.deepEqual([twice.status, tools.items()], [0, [KEY]]);
  tools.dropItems();
  assert.match((await type([['Key: ', `${KEY}\u0003`]])).stdout, /Cancelled\. Nothing was saved/);
  assert.match((await type([['Key: ', 'signal:15']])).stdout, /Cancelled/);
  assert.deepEqual(tools.items(), []);
  // typed for one question: another program on the monitor's port gets nothing, whatever it says about itself
  const { port } = JSON.parse(fs.readFileSync(project.configFile, 'utf8')); let heard = '';
  const listener = net.createServer((connection) => { heard += 'a connection'; connection.destroy(); });
  await new Promise((resolve) => { listener.listen(port, '127.0.0.1', resolve); });
  const none = await type([['Key: ', `${KEY}\r`]], 'linux', {});
  assert.deepEqual([none.status, /Nothing is waiting/.test(none.stdout), none.stdout.includes('Key: ')], [1, true, false], 'not even asked for');
  const wait = (id, project) => waitForKey({ id, project, usd: '$20', ms: 60000, env });
  const forged = wait('aaaaaaaa', 'Else'); const mine = wait('bbbbbbbb', 'Shop \u001b[2J متجر');
  t.after(() => { forged.cancel(); mine.cancel(); listener.close(); });
  await waitFor(() => waitingMonitors(env).length === 2, { what: 'two questions' });
  assert.match((await type([], 'linux', {})).stdout, /More than one project[\s\S]*aaaaaaaa {2}project Else[\s\S]*bbbbbbbb {2}project Shop/);
  const handed = await type([['Key: ', `${KEY}\r`]], 'linux', {}, ['bbbbbbbb']);
  assert.deepEqual([handed.status, waitingMonitors(env).map(({ id }) => id), heard], [0, ['aaaaaaaa'], '']);
  assert.equal((await mine.key).key, KEY);
  assert.match(handed.stdout, /runs tasks by itself, with no question for each:\s+project Shop2J, up to \$20 with this key until you raise it/);
  forged.cancel(); assert.equal(await forged.key, null);
});

test('no tool and no command starts a run or says yes; credit-key takes no key as an argument and reads none that is piped in', () => {
  const sources = fs.readdirSync(path.join(PLUGIN_DIR), { recursive: true }).filter((file) => /\.m?js$/.test(file)).map((file) => [file, fs.readFileSync(path.join(PLUGIN_DIR, file), 'utf8')]);
  assert.deepEqual(sources.filter(([, text]) => /require\('[^']*credit-(?:service|run)'\)/.test(text)).map(([file]) => path.basename(file)).sort(), ['credit-client.js', 'credit-host.js', 'credit-service.js']);
  assert.deepEqual(sources.filter(([, text]) => /require\('[^']*credit-client'\)|credit-host\.js'/.test(text)).map(([file]) => path.basename(file)).sort(), ['credit-client.js', 'server.js']);
  const project = makeProject();
  for (const args of [['add', KEY], [KEY], [`--key=${KEY}`], []]) { const { status, stdout, stderr } = runScript(project, 'credit-key.js', args); assert.equal(status, 2); assertNoKey(stdout + stderr, 'the output'); }
  const piped = runScript(project, 'credit-key.js', ['add'], { input: `${KEY}\n` });
  assert.deepEqual([piped.status, /in a terminal of your own/.test(piped.stdout)], [2, true]);
  assert.match(runScript(project, 'credit-key.js', ['status']).stdout, /^No key is saved/);
});

test('a yes that a stop of the monitor took is told (lostAt), until the owner does something about it', async (t) => {
  const first = await newOn(t, { tasks: [] });
  assert.equal((await first.service.state()).lostAt, '', 'nothing is lost while the yes holds');
  const again = () => newService(t, { tasks: [], project: first.project, env: first.env, keyOf: () => first.consoleKey });
  first.service.close(); // the monitor stops, and with it the yes
  const second = again();
  const lost = await second.service.state();
  assert.deepEqual([lost.enabled, lost.isReady, lost.stopped], [true, false, '']);
  assert.ok(Date.parse(lost.lostAt), 'the stop is told, with the yes it took');
  second.service.close();
  let next = again();
  assert.equal((await next.service.state()).lostAt, lost.lostAt, 'also after the next start, as the same one');
  for (const [name, body] of [['setting', { enabled: false }], ['stop', {}], ['key', { do: 'delete' }]]) {
    await first.consoleKey.save(KEY);
    assert.equal((await next.call('setting', { enabled: true })).code, 200, name);
    next.service.close();
    next = again();
    assert.ok((await next.service.state()).lostAt, name);
    assert.equal((await next.call(name, body)).code, 200, name);
    assert.equal((await next.service.state()).lostAt, '', name);
  }
});

test('turned off or stopped by the owner, or never turned on: no stop of the monitor is told', async (t) => {
  assert.equal((await newService(t, { tasks: [] }).service.state()).lostAt, '');
  for (const [name, body] of [['setting', { enabled: false }], ['stop', {}]]) {
    const first = await newOn(t, { tasks: [] });
    await first.call(name, body);
    first.service.close();
    const next = newService(t, { tasks: [], project: first.project, env: first.env, keyOf: () => first.consoleKey });
    assert.equal((await next.service.state()).lostAt, '', name);
  }
});

test('a stopped or failed agent holds its tasks while its own isolation worktree holds work, also new files git is told not to show', async () => {
  const run = (dir, args) => new Promise((resolve) => { execFile('git', args, { cwd: dir }, (error, out) => resolve({ ok: !error, out: String(out) })); });
  const { root } = makeProject({ withGit: true, files: { 'a.txt': 'a\n', '.gitignore': 'worktrees/\n.claude/\n' } });
  git(root, 'config', 'status.showUntrackedFiles', 'no');
  // as Claude Code makes them: the folder and the branch carry the id of the agent, not the task
  const add = (folder, branch) => { const dir = path.join(root, folder); git(root, 'worktree', 'add', '-q', dir, '-b', branch, 'main'); return dir; };
  const isolated = (id) => add(path.join('.claude', 'worktrees', `agent-${id}`), `worktree-agent-${id}`);
  const newFile = (dir) => { fs.mkdirSync(path.join(dir, 'new', 'deeper'), { recursive: true }); fs.writeFileSync(path.join(dir, 'new', 'deeper', 'file.txt'), 'x\n'); };
  const edited = isolated('a1111111111111111'); fs.writeFileSync(path.join(edited, 'a.txt'), 'changed\n');
  const added = isolated('a2222222222222222'); newFile(added);
  const committed = isolated('a3333333333333333'); newFile(committed); git(committed, 'add', '.'); git(committed, 'commit', '-qm', 'work');
  git(root, 'worktree', 'remove', committed); // its branch alone
  isolated('a4444444444444444'); // nothing done in it
  newFile(add(path.join('worktrees', 'task-5'), 'task-5')); // named after its task, only a new file
  const workers = [1, 2, 3, 4, 5].map((n) => ({ name: `row-${n}`, taskId: `TASK-${n}`, status: n % 2 ? 'stopped' : 'failed' }));
  const records = Object.fromEntries([1, 2, 3, 4].map((n) => [`row-${n}`, { agentId: `a${String(n).repeat(16)}` }]));
  const ids = workers.map((worker) => worker.taskId);
  const unfinished = await unfinishedTasks({ workers, records, ids: new Set(ids), git: run, root, mainBranch: 'main' });
  assert.deepEqual([...unfinished].sort(), ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-5']);
  const tasks = ids.map((id) => ({ id, status: 'To Do', labels: ['credit-ok'] }));
  const lines = ids.map((item) => ({ item, action: 'start-build' }));
  assert.deepEqual(creditTasks({ lines, state: { tasks, workers }, unfinished }).fit, ['TASK-4']);
  assert.equal(fs.readFileSync(path.join(edited, 'a.txt'), 'utf8'), 'changed\n');
  assert.ok(fs.existsSync(path.join(added, 'new', 'deeper', 'file.txt')));
});

test('TASK-676 P5-7: a clear of the Linux store that fails frees nothing; one that only found nothing is no failure', { skip: process.platform === 'win32' && 'no credit on Windows' }, async () => {
  const tools = makeTools(tmpDir()); const env = homeEnv(); const root = tmpDir();
  const key = createConsoleKey({ root, env, platform: 'linux', programs: tools.linux });
  tools.plan({ clearFindsNothing: true });
  await key.save(KEY);
  tools.plan({ clearFails: true });
  await assert.rejects(key.remove(), refused('no-store'));
  assert.deepEqual([(await key.status()).saved, tools.items()], [true, [KEY]]);
  tools.plan({ clearFindsNothing: true });
  assert.equal((await key.remove()).saved, false);
});

test('TASK-676 P5-8: a Linux secret service that did not answer at first is asked again after a while', { skip: process.platform === 'win32' && 'no credit on Windows' }, async () => {
  const tools = makeTools(tmpDir()); const env = homeEnv(); const root = tmpDir(); let at = 0;
  const key = createConsoleKey({ root, env, platform: 'linux', programs: tools.linux, clock: () => at });
  tools.plan({ noService: true });
  assert.equal(await key.mode(), 'typed');
  tools.plan({});
  at = 59000;
  assert.equal(await key.mode(), 'typed', 'kept for a while');
  at = 61000;
  assert.equal(await key.mode(), 'secret-tool');
});

test('TASK-676: a stop while the key store is asked for its kind opens no question in a terminal', { skip: process.platform === 'win32' && 'no credit on Windows' }, async (t) => {
  let held = null; // while set, mode() waits for it
  const keyOf = (_tools, home, root) => { const real = createConsoleKey({ root, env: home, platform: 'linux', programs: {} }); return { ...real, mode: () => (held ? held.promise : real.mode()) }; };
  const { env, call, service } = newTyped(t, { keyOf, tasks: [] });
  const stoppedMeanwhile = async (body) => {
    let release; held = { promise: new Promise((resolve) => { release = resolve; }) };
    const asked = call('setting', body);
    await sleep(50);
    await call('stop', {});
    held = null; release('typed');
    return asked;
  };
  assert.deepEqual(await stoppedMeanwhile({ enabled: true }), { code: 409, error: 'refused' });
  assert.deepEqual([waitingMonitors(env), (await service.state()).waiting], [[], null]);
  await call('setting', { enabled: true });
  const [mine] = await waitFor(() => { const all = waitingMonitors(env); return all.length && all; }, { what: 'the question' });
  assert.equal(await giveKey(mine, KEY), true);
  await waitFor(async () => (await service.state()).isReady, { what: 'the yes' });
  assert.deepEqual(await stoppedMeanwhile({ capUsd: 50 }), { code: 409, error: 'refused' });
  assert.deepEqual([waitingMonitors(env), (await service.state()).waiting, (await service.state()).capUsd], [[], null, 10]);
});

test('TASK-676 P5-20: a proxy that wants a sign-in is no refused key', { skip: process.platform === 'win32' && 'no credit on Windows' }, async (t) => {
  const made = newService(t, { tasks: ['TASK-1'] });
  made.tools.plan({ service: 'proxyAuth' });
  await made.consoleKey.save(KEY);
  await made.call('setting', { enabled: true });
  const [run] = await made.ended(1);
  assert.notEqual(run.outcome, 'bad-key');
  assert.notEqual((await made.service.state()).stopped, 'bad-key');
});

test('TASK-676: a record that would pass what its reader takes makes more ended tasks sums, and loses no money', { skip: process.platform === 'win32' && 'no credit on Windows: its record needs file owners' }, () => {
  const env = homeEnv(); const root = tmpDir(); const at = Date.parse('2026-10-15T00:00:00Z');
  spend.changeCredit(root, { enabled: true, capUsd: 1000 }, env, at);
  const file = spend.creditFile(root, env);
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  record.tried = Array.from({ length: 1500 }, (_, i) => `TASK-${1000000 + i}.1234567`);
  record.runs = Array.from({ length: 45 }, (_, i) => ({ id: `r${i}`, task: `TASK-${1000000 + i}.1234567`, model: 'sonnet', at: new Date(at + i).toISOString(), pid: 1, reserveUsd: 1, spentUsd: 1, basis: 'reported', outcome: 'done', kind: 'build' }));
  const text = `${JSON.stringify(record, null, 2)}\n`;
  assert.ok(Buffer.byteLength(text) < 64 * 1024, 'the start is a file that can be read');
  fs.writeFileSync(file, text, { mode: 0o600 });
  for (let i = 0; i < 60; i += 1) {
    spend.reserve(root, take(`n${i}`, 1, { task: `TASK-${2000000 + i}.1234567`, agreedUsd: 1000, model: 'sonnet' }), env, at + 100 + i);
    spend.settle(root, `n${i}`, { spentUsd: 0.5, basis: 'reported', outcome: 'done', answeredBy: ['a'.repeat(80), 'b'.repeat(80), 'c'.repeat(80)] }, env, at + 100 + i);
    const now = spend.readCredit(root, env, at + 200);
    assert.equal(now.problem, undefined, `after run ${i}`);
  }
  const { allUsd, spentUsd, tried } = spend.readCredit(root, env, at + 500);
  assert.deepEqual([allUsd, spentUsd], [75, 75]);
  assert.ok(fs.statSync(file).size <= 64 * 1024);
  assert.ok(tried.includes('TASK-2000059.1234567'), 'the newest tried tasks stay');
});
