// Work on the owner's Console credit: the key store, the spend record, the run, the one yes and what starts after it (lib/console-key.js,
// credit-spend.js, credit-run.js, credit-claims.js, credit-service.js, scheduler/credit-fit.js, credit-key.js). Stand-in programs only: no keychain, no window, no request to Anthropic, a made-up key.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { makeProject, startScript, runScript, waitFor, tmpDir, pageCookie, git, sleep, projectEnv, MONITOR_DIR, PLUGIN_DIR } = require('./helpers');
const { pidAlive } = require('../plugin/monitor/lib/pid-alive');
const { makeTools } = require('./support/credit-tools');
const { createConsoleKey, keyProblem } = require('../plugin/monitor/lib/console-key');
const spend = require('../plugin/monitor/lib/credit-spend');
const runner = require('../plugin/monitor/lib/credit-run');
const { openKeyChannel, ownsConnection } = require('../plugin/monitor/lib/key-channel');
const { createCreditService } = require('../plugin/monitor/lib/credit-service');
const claims = require('../plugin/monitor/lib/credit-claims');
const { creditTasks } = require('../plugin/monitor/lib/scheduler/credit-fit');
const { waitForKey, waitingMonitors, giveKey } = require('../plugin/monitor/lib/key-hand-over');

const KEY = `sk-ant-api03-${'Fake_Key-0123456789abcdef'.repeat(3)}`;
const homeEnv = () => ({ AGENTDESK_HOME: path.join(tmpDir('credit-home-'), 'desk') });
const macKey = (tools, env, root = tmpDir()) => createConsoleKey({ root, env, platform: 'darwin', programs: tools.mac });
const refused = (code) => (e) => e.code === code && !String(e.stack).includes(KEY.slice(0, 20));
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

const NO_LIMITS = [1, 4, 501, 1000, -5, 7.5, '20', null, NaN];
const take = (id, reserveUsd, more = {}) => ({ id, task: `TASK-${id}`, model: 'sonnet', reserveUsd, agreedUsd: 100, ...more });
test('the spend record: off at first, reservations count, the limit holds, months are separate', () => {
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
  const { spentUsd, reservedUsd, leftUsd } = spend.readCredit(root, env, december);
  assert.deepEqual([spentUsd, reservedUsd, leftUsd], [0.1, 7, 2.9]);
  assert.equal(spend.readCredit(root, env, january).leftUsd, 10);
  spend.settle(root, '2', { spentUsd: 2.5, basis: 'highest', outcome: 'owner' }, env, january);
  assert.deepEqual([spend.readCredit(root, env, january).spentUsd, spend.readCredit(root, env, december).spentUsd], [0, 2.6], 'a run belongs to the month it started in');
  for (const bad of [...NO_LIMITS.map((capUsd) => ({ capUsd })), { enabled: 'yes' }, {}, { runs: [] }, { enabled: true, tried: [] }, { stopped: 'x' }]) assert.throws(() => spend.changeCredit(root, bad, env), TypeError);
  assert.equal(fs.existsSync(path.join(root, '.agentdesk')), false);
  assert.equal(fs.statSync(spend.creditFile(root, env)).mode & 0o777, 0o600);
});

test('the spend record: a task once, two failures in a row or one that would only repeat stop it, and the file stays small enough to read', () => {
  const env = homeEnv(); const root = tmpDir(); let n = 0;
  const after = (outcome) => { n += 1; spend.reserve(root, take(String(n), 0.01), env); return spend.settle(root, String(n), { spentUsd: 0, basis: 'reported', outcome }, env); };
  const clear = () => spend.changeCredit(root, { enabled: true, stopped: '' }, env);
  clear();
  assert.deepEqual([after('error'), after('done'), after('error'), after('owner'), after('timeout')], ['', '', '', '', 'failures'], 'a good end starts the count again, a stop by the owner says nothing');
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

const newRun = (t, plan, { before = () => {}, ...extra } = {}) => {
  const project = makeProject({ withGit: true, files: { 'a.txt': 'a\n', ...(extra.ignore ? { '.gitignore': '.claude/settings.local.json\n.env\n' } : {}) } });
  const tools = makeTools(tmpDir());
  before();
  const run = runner.startRun({ claude: tools.claude, key: KEY, model: 'opus', capUsd: 0.5, prompt: 'the task', repo: project.root, worktreesDir: path.join(project.root, 'worktrees'), base: 'main', task: 'TASK-7', id: 'ab12cd34', extraEnv: { FAKE_PLAN: plan }, ...extra });
  t.after(() => run.kill());
  return { project, tools, run };
};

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
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
test('a stranger at another address of this computer, with the port number of the helper, is not taken for the helper', { skip: !otherAddress && 'this computer has one address only' }, async (t) => {
  // the server of the run, with a second way in that says nothing until told: so the helper's connection is there while the stranger asks
  const quiet = net.createServer(() => {}); t.after(() => quiet.close());
  await new Promise((resolve) => { quiet.listen(0, '127.0.0.1', resolve); });
  const { port } = quiet.address(); const from = await freePort();
  const helper = holder(t, port, from);
  await new Promise((resolve) => { helper.stdout.once('data', resolve); });
  const ends = { remoteAddress: '127.0.0.1', remotePort: from, localAddress: '127.0.0.1', localPort: port };
  assert.equal(await ownsConnection(ends, helper.pid), true, 'the helper itself');
  for (const other of [{ remoteAddress: otherAddress }, { localAddress: otherAddress }, { remoteAddress: undefined }, { remotePort: from + 1 }]) assert.equal(await ownsConnection({ ...ends, ...other }, helper.pid), false, JSON.stringify(other));
  // the same against the real port, many times: the helper's connection is open there for the time of one look
  for (let i = 0; i < 5; i += 1) {
    const channel = await openKeyChannel(KEY); t.after(() => channel.close());
    const same = await freePort();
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

test('the limits are on the command line', () => {
  const args = runner.claudeArgs('sonnet', 1, 'ask').join(' ');
  for (const part of ['--restricted', '--settings {"apiKeyHelper":"ask"}', '--strict-mcp-config', '--tools Read,Edit,Write,Glob,Grep --allowedTools Read,Edit,Write,Glob,Grep', '--permission-mode dontAsk', '--model claude-sonnet-5-6', '--max-budget-usd 1 ']) assert.ok(args.includes(part), part);
  assert.deepEqual([runner.reserveFor('opus', 0.5), runner.reserveFor('sonnet', 0.5)], [1.66, 1.08], 'the cap and one whole answer more');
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
    const { run } = newRun(t, plan);
    await waitFor(() => run.pid, { what: 'claude' }); await sleep(700);
    run.stop('owner');
    if (plan === 'deaf') run.stop('owner');
    const result = await run.done;
    assert.deepEqual([result.outcome, result.basis, result.spentUsd > 1.1 && result.spentUsd <= 1.66], ['owner', 'highest', true], plan);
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

// tasks: what the list would offer, in its order. now.plan is what the next claude does.
const newService = (t, { plan = 'done', keyOf = macKey, tasks = ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4'], details = {}, workers = [], others = 0, work = {}, atOnce = 1, project = makeProject({ withGit: true }), env = homeEnv(), ...options } = {}) => {
  const tools = makeTools(tmpDir()); const lines = []; const now = { FAKE_PLAN: plan };
  if (atOnce) spend.changeCredit(project.root, { atOnce }, env);
  const consoleKey = keyOf(tools, env, project.root); const settings = { parallel: false, agents: 2, paused: false, ...work }; const list = [...tasks];
  const service = createCreditService({ root: project.root, repo: project.root, stateDir: project.stateDir, worktreesDir: path.join(project.root, 'worktrees'), base: 'main', language: 'en', env, consoleKey, claude: tools.claude, extraEnv: now, lookMs: 50,
    work: () => settings, findTasks: async () => ({ fit: [...list], unlabelled: 0, builds: list.length + others }), readWorkers: async () => workers,
    readTask: async (id) => ({ id, title: `Fix ${id}`, description: 'The total is wrong.', acceptanceCriteria: [{ text: 'It adds up' }], status: 'To Do', labels: ['credit-ok'], ...details[id] }), post: (line) => lines.push(line), ...options });
  t.after(() => service.close());
  const call = async (name, body, proof = { hasCookie: true }) => { const [code, answer] = await service.handle(name, body, proof); return { code, ...answer }; };
  const ended = async (count) => waitFor(async () => { const { runs } = await service.state(); return runs.filter((run) => run.phase === 'ended').length >= count && runs; }, { what: `${count} ended runs` });
  const working = (count) => waitFor(async () => (await service.state()).runs.filter((run) => run.phase === 'working').length === count, { what: `${count} runs at work` });
  const started = () => tools.calls('claude').map(({ input }) => /^# (TASK-\d+)/m.exec(input)[1]);
  const rows = () => Object.values(JSON.parse(fs.readFileSync(path.join(project.stateDir, 'agents.json'), 'utf8')));
  return { project, tools, env, lines, consoleKey, service, call, now, settings, list, ended, working, started, rows };
};
const newOn = async (t, options) => { const made = newService(t, options); await made.consoleKey.save(KEY); await made.call('setting', { enabled: true }); return made; };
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
  assert.deepEqual([state.enabled, state.isReady, state.capUsd, state.limits, started(), tools.asked()], [false, false, 10, { min: 5, max: 500 }, [], []]);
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

test('one yes that names the amount and each month; then the ready tasks run one after another, each once, and the key is read once', async (t) => {
  const { tools, service, started, ended, lines, project, env, rows, list } = await newOn(t, { name: 'Shop', tasks: ['TASK-1', 'TASK-2'] });
  await ended(2);
  await sleep(LONG_ENOUGH);
  assert.deepEqual(started(), ['TASK-1', 'TASK-2']);
  assert.deepEqual(tools.asked(), ['Let tasks of this project run on your Console credit by themselves, up to $10 each month? You are not asked for each task. Project: Shop']);
  assert.equal(tools.calls('security').filter(({ args }) => args.includes('-w')).length, 1);
  const state = await service.state();
  assert.deepEqual([state.isReady, state.spentUsd, state.reservedUsd, state.results, state.fitting, state.runs.map((run) => [run.task, run.model, run.outcome, run.title])],
    [true, 0.06, 0, 2, 0, [['TASK-2', 'sonnet', 'done', 'Fix TASK-2'], ['TASK-1', 'sonnet', 'done', 'Fix TASK-1']]]);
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
  assert.equal((await call('setting', { capUsd: 500 })).error, 'refused');
  assert.match(tools.asked().at(-1), /from \$0 to \$500 each month/);
  tools.plan({});
  assert.equal((await call('setting', { capUsd: 500 })).capUsd, 500);
});

test('a higher limit chosen while something holds the starts never raises the yes', async (t) => {
  const { tools, call, service, list, started, project, env } = await newOn(t, { tasks: [] });
  const file = spend.creditFile(project.root, env);
  const write = (change) => fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), ...change }));
  // a look at the record in between would end the yes by itself: here every step follows at once
  write({ stopped: 'owner' });
  assert.equal((await call('setting', { capUsd: 500 })).isReady, false);
  write({ stopped: '' }); list.push('TASK-1');
  assert.equal((await service.state()).isReady, false);
  await sleep(LONG_ENOUGH);
  assert.deepEqual([(await service.state()).isReady, started(), tools.asked().length], [false, [], 1]);
  await call('setting', { enabled: true });
  assert.match(tools.asked().at(-1), /up to \$500 each month/);
});

test('a run at work goes on to its end when the limit is set to 0', async (t) => {
  const { call, working, service, started } = await newOn(t, { plan: 'hang', tasks: ['TASK-1', 'TASK-2'] });
  await working(1); await call('setting', { capUsd: 0 }); await sleep(LONG_ENOUGH);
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
  assert.deepEqual([both.runs.length, both.spentUsd, spend.readCredit(root, env, november).spentUsd], [6, 0.4, 1.9], 'the page still lists the runs of November; each counts in its own month');
  assert.equal(left(december), 29, '9.6 left at 0.325 each');
  spend.changeCredit(root, { capUsd: 0 }, env, december); assert.equal(left(december), 0);
  spend.changeCredit(root, { capUsd: 500 }, env, december);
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
  assert.match(tools.asked()[0], /up to \$50 each month/);
  tools.plan({ confirm: 'no' });
  assert.equal((await call('setting', { capUsd: 100 })).error, 'refused');
  assert.deepEqual(await now(), [50, true, 2]);
  await call('setting', { capUsd: 20 });
  assert.deepEqual(await now(), [20, true, 2]);
  tools.plan({ confirmMs: 500 });
  const [raised, second, third] = await Promise.all([call('setting', { capUsd: 50 }), sleep(150).then(() => call('key', { do: 'delete' })), sleep(150).then(() => call('setting', { capUsd: 100 }))]);
  assert.deepEqual([raised.capUsd, second.error, third.error], [50, 'asking', 'asking'], 'one window at a time, and no other change behind it');
  assert.equal(tools.asked().at(-1), 'Raise the limit for work on your Console credit from $20 to $50 each month? You are not asked for each task. Project: Shop');
  // a higher limit that somebody wrote into the file is not what the owner said yes to
  spend.changeCredit(project.root, { capUsd: 100 }, env);
  await waitFor(async () => !(await service.state()).isReady, { what: 'the end of the yes' });
});

test('the reservation holds before every start: nothing starts once what is left does not cover a whole run', async (t) => {
  const made = newService(t); const { project, env, consoleKey, call, service, started, ended } = made;
  spend.changeCredit(project.root, { enabled: true }, env);
  spend.reserve(project.root, take('90', 7.5), env); spend.settle(project.root, '90', { spentUsd: 7.5, basis: 'reported', outcome: 'done' }, env);
  made.now.FAKE_PLAN = 'cap'; // counts $0.03, reserves $1.08
  await consoleKey.save(KEY); await call('setting', { enabled: true });
  await ended(3); // the first is the one above
  assert.equal((await service.state()).stopped, 'failures');
  spend.changeCredit(project.root, { enabled: true, stopped: '' }, env);
  spend.reserve(project.root, take('91', 1.4), env); spend.settle(project.root, '91', { spentUsd: 1.4, basis: 'reported', outcome: 'done' }, env);
  await call('setting', { enabled: true });
  await sleep(LONG_ENOUGH);
  const state = await service.state();
  assert.deepEqual([state.isReady, state.leftUsd, state.minReserveUsd, started().length], [true, 1.04, 1.08, 2]);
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
  // $5 covers four times the most a run can cost ($1.08), not five times
  const poor = newService(t, { atOnce: 5, plan: 'hang', tasks });
  await poor.consoleKey.save(KEY);
  await poor.call('setting', { capUsd: 5 });
  await poor.call('setting', { atOnce: 4 }); await poor.call('setting', { atOnce: 5 });
  await sleep(LONG_ENOUGH);
  assert.deepEqual([poor.started(), poor.tools.asked().length, (await poor.service.state()).isReady], [[], 0, false], 'the number alone starts nothing');
  await poor.call('setting', { enabled: true });
  await poor.working(4);
  await sleep(LONG_ENOUGH);
  const { runs, reservedUsd } = await poor.service.state();
  assert.deepEqual([runs.length, reservedUsd], [4, 4.32]);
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
  assert.deepEqual(rows().map((row) => row.status), ['failed', 'failed']);
});

test('no more than 6 results wait for a review, runs at work counted and results of earlier months too', async (t) => {
  const project = makeProject({ withGit: true });
  for (const n of [71, 72, 73, 74]) fs.mkdirSync(path.join(project.root, 'worktrees', `credit-TASK-${n}-ab12cd${n}`), { recursive: true });
  const { service, started, ended } = await newOn(t, { project });
  await ended(2);
  await sleep(LONG_ENOUGH);
  const state = await service.state();
  assert.deepEqual([state.results, state.maxResults, started(), service.beside().left.length], [6, 6, ['TASK-1', 'TASK-2'], 6]);
  fs.rmSync(path.join(project.root, 'worktrees', 'credit-TASK-71-ab12cd71'), { recursive: true });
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
  claims.closeLost(project.stateDir);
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
  assert.deepEqual([state.enabled, state.isReady, state.stopped, state.spentUsd, state.runs.map((run) => [run.outcome, run.basis]), next.started()], [true, false, '', 1.08, [['server', 'lost']], []]);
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
    assert.deepEqual([state.isReady, state.runs.map((run) => run.outcome), made.started().length], [false, ['owner', 'owner'], 2], what);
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
    assert.match(tools.asked().at(-1), /up to \$10 each month/);
  }
});

test('a claim and a reservation with no run behind them hold nothing: not for ever, and not because their number is another program now', async (t) => {
  const MINUTE = 60 * 1000; const at = (minutes) => new Date(Date.now() - minutes * MINUTE).toISOString();
  assert.ok(claims.RUN_LIVES_MS > 30 * MINUTE + 15 * 1000);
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
    row('dddddddd', 'TASK-4', late.pid, 'x', 'x'), row('eeeeeeee', 'TASK-5', late.pid, at(40), at(1)), row('ffffffff', 'TASK-6', other, at(3000), at(3000)), row('99999999', 'TASK-7', late.pid, '2099-01-01T00:00:00Z', '2099-01-01T00:00:00Z'),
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
  const { service, working, ended } = await newOn(t, { plan: 'hang', tasks: ['TASK-1'], now: () => Date.now() + ahead });
  await working(1);
  ahead = claims.RUN_LIVES_MS + 1000;
  await ended(1);
  assert.equal((await service.state()).runs[0].outcome, 'timeout');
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
  assert.deepEqual(creditTasks({ lines, state, left: ['TASK-24'] }), { fit: ['TASK-1', 'TASK-7'], unlabelled: 1, builds: tasks.length - 1 });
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
  const port = await new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port: free } = s.address(); s.close(() => resolve(free)); }); });
  const project = makeProject({ withGit: true, config: { port, net: false, language: 'en' }, files: Object.fromEntries([taskFile(7, 'labels:\n  - credit-ok\n'), taskFile(8)]) });
  const tools = makeTools(tmpDir()); const env = homeEnv();
  await macKey(tools, env, project.root).save(KEY);
  const base = `http://127.0.0.1:${port}`;
  const given = { ...env, NODE_OPTIONS: `--require ${path.join(__dirname, 'support', 'credit-tools.js')}`, CREDIT_TOOLS: JSON.stringify({ platform: 'darwin', programs: tools.mac, claude: tools.claude, fakePlan, ...more }) };
  const start = async () => { const server = startScript(project, 'server.js', [], { env: given }); await waitFor(async () => { try { return (await fetch(`${base}/api/whoami`)).ok; } catch { return false; } }, { what: 'the server' }); return server; };
  const server = await start();
  const cookie = { Cookie: await pageCookie(base) };
  const post = async (name, body, proof, origin = base) => { const response = await fetch(`${base}/api/credit/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, 'X-AgentDesk': '1', ...proof }, body: JSON.stringify(body) }); return { code: response.status, ...await response.json() }; };
  const state = async () => (await fetch(`${base}/api/credit`)).json();
  const next = async () => JSON.stringify((await (await fetch(`${base}/api/schedule/next`)).json()).consoleCredit);
  return { port, project, tools, env, base, server, start, cookie, post, state, next };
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
  assert.deepEqual([ended.runs.length, ended.runs[0].task, ended.runs[0].outcome, ended.runs[0].changed, ended.spentUsd], [1, 'TASK-7', 'done', ['new file.txt'], 0.03]);
  assert.match(tools.calls('claude')[0].input, /# TASK-7: Fix it\n\n## Description\n\nThe total is wrong\./);
  await waitFor(() => fs.existsSync(path.join(project.stateDir, 'feed.jsonl')) && fs.readFileSync(path.join(project.stateDir, 'feed.jsonl'), 'utf8').includes('TASK-7'), { what: 'the update' });
  const words = await waitFor(async () => { const said = await next(); return said?.includes('no credit-ok label') && said; }, { what: 'the second look' });
  assert.match(words, /1 ready task has no credit-ok label.*TASK-7: a run on Console credit ended \(done\); its work waits for review, uncommitted, in .*credit-TASK-7-/);
  const list = await (await fetch(`${base}/api/schedule`)).json();
  assert.deepEqual([list.ready.map((line) => line.item), list.waiting.map((line) => [line.item, line.hold.code])], [['TASK-8'], [['TASK-7', 'credit']]], 'its result waits for a review: nobody may start it again');
  const groups = async () => (await (await fetch(`${base}/api/state`)).json()).remaining.rows.map((row) => `${row.id} ${row.group}`).join();
  await waitFor(async () => await groups() === 'TASK-7 review,TASK-8 notStarted', { what: 'the result under what remains' });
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
test('beside the coordinator: no agent starts on the task; a run ends when the monitor is killed, and the next monitor counts it in full, frees its worktree and waits for a yes', async (t) => {
  const { project, tools, base, server, start, cookie, post, state, next } = await startCreditServer('hang');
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
  server.child.kill('SIGKILL');
  await server.exited;
  await waitFor(() => !pidAlive(pid), { what: 'the end of claude', ms: 5000 });
  assert.equal(await connects(portOf(call)), false, 'the way to the key is gone with the monitor');
  assertNoKey(JSON.stringify(call), 'what claude was started with');
  assert.match(git(project.root, 'worktree', 'list', '--porcelain'), /locked/);
  const second = await start();
  t.after(() => second.child.kill('SIGTERM'));
  const { runs: [run], isReady, enabled } = await state();
  assert.deepEqual([run.outcome, run.basis, run.spentUsd, git(project.root, 'worktree', 'list', '--porcelain').includes('locked'), enabled, isReady], ['lost', 'lost', 1.08, false, true, false]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(project.stateDir, 'agents.json'), 'utf8'))[`credit-${run.id}`].status, 'stopped');
  assert.equal(launch('TASK-7 build it', 'toolu_4').permissionDecision, undefined);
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
  const watcher = await waitFor(() => Number(spawnSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).stdout.split('\n').map((line) => line.trim().split(/\s+/)).find(([, parent, ...command]) => Number(parent) === process.pid && command.join(' ').includes('credit-watch.sh') && command.at(-1) === String(runner.LIMITS.minutes * 60 + 15))?.[0]), { what: 'its watcher' });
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
  assert.match(handed.stdout, /runs tasks by itself, with no question for each:\s+project Shop2J, up to \$20 each month/);
  forged.cancel(); assert.equal(await forged.key, null);
});

test('no tool and no command starts a run or says yes; credit-key takes no key as an argument and reads none that is piped in', () => {
  const sources = fs.readdirSync(path.join(PLUGIN_DIR), { recursive: true }).filter((file) => /\.m?js$/.test(file)).map((file) => [file, fs.readFileSync(path.join(PLUGIN_DIR, file), 'utf8')]);
  assert.deepEqual(sources.filter(([, text]) => /require\('[^']*credit-(?:service|run)'\)/.test(text)).map(([file]) => path.basename(file)).sort(), ['credit-service.js', 'server.js']);
  const project = makeProject();
  for (const args of [['add', KEY], [KEY], [`--key=${KEY}`], []]) { const { status, stdout, stderr } = runScript(project, 'credit-key.js', args); assert.equal(status, 2); assertNoKey(stdout + stderr, 'the output'); }
  const piped = runScript(project, 'credit-key.js', ['add'], { input: `${KEY}\n` });
  assert.deepEqual([piped.status, /in a terminal of your own/.test(piped.stdout)], [2, true]);
  assert.match(runScript(project, 'credit-key.js', ['status']).stdout, /^No key is saved/);
});
