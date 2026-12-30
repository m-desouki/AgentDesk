// Work on Console credit, the faults that a reading of the code found (TASK-673): a task that is still at work keeps its runs in the record, a
// try after a pause leaves no mark behind, a server that only shows recorded state writes nothing, and the smaller ones beside them.
// Stand-in programs only (support/credit-tools.js): no keychain, no window, no request to Anthropic, a made-up key.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { waitFor, tmpDir, git, makeProject, makeStartedProject, startScript, freshPort, pageCookie } = require('./helpers');
const { makeTools } = require('./support/credit-tools');
const { KEY, homeEnv, macKey, newService, newOn } = require('./support/credit-work');
const spend = require('../plugin/monitor/lib/credit-spend');
const hosts = require('../plugin/monitor/lib/credit-host-file');
const { pidSpace } = require('../plugin/monitor/lib/file-lock');
const { stopOf } = require('../plugin/monitor/lib/credit-stop');

const SKIP = process.platform === 'win32' && 'no credit on Windows: its record needs file owners';
const DECEMBER = Date.parse('2026-12-31T22:00:00Z');
const JANUARY = DECEMBER + 3 * 3600 * 1000;
const take = (id, more = {}) => ({ id, task: `TASK-${id}`, model: 'sonnet', reserveUsd: 0.1, agreedUsd: 100, ...more });
const end = (root, env, id, now, more = {}) => spend.settle(root, id, { spentUsd: 0.1, basis: 'reported', outcome: 'done', ...more }, env, now);
const spent = (root, env, id, now) => { spend.reserve(root, take(id), env, now); end(root, env, id, now); };
const idsOf = (root, env) => JSON.parse(fs.readFileSync(spend.creditFile(root, env), 'utf8')).runs.map((run) => run.id);
const recordOn = (capUsd = 100) => { const env = homeEnv(); const root = tmpDir(); spend.changeCredit(root, { enabled: true, capUsd }, env, DECEMBER); return { env, root }; };

test('the record: the build of a task whose next run is still at work stays in the list over the turn of a month, and the run after it is taken', { skip: SKIP }, () => {
  const { env, root } = recordOn();
  spent(root, env, 'b0', DECEMBER);
  for (let i = 1; i <= 25; i += 1) spent(root, env, String(i), DECEMBER + i);
  spend.reserve(root, take('r0', { task: 'TASK-b0', kind: 'review', round: 0, of: 'b0' }), env, DECEMBER + 100); // at work when the month turns
  spend.changeCredit(root, { atOnce: 2 }, env, JANUARY); // any write of the new month folds December but its last 20
  const kept = idsOf(root, env);
  assert.deepEqual([kept.includes('b0'), kept.includes('r0'), kept.includes('1'), kept.includes('25')], [true, true, false, true], 'the task at work whole, the ended ones as before');
  end(root, env, 'r0', JANUARY + 1, { verdict: 'changes' });
  spend.reserve(root, take('f0', { task: 'TASK-b0', kind: 'fix', round: 1, of: 'b0' }), env, JANUARY + 2); // 'chain' before
  const { allUsd, monthUsd } = spend.readCredit(root, env, JANUARY + 3);
  assert.deepEqual([allUsd, monthUsd], [2.7, 0], 'every run counts once, in the list or in its month');
});

test('the record: a task that waits without a run keeps its runs while the service says so, and they go together once it does not', { skip: SKIP }, () => {
  const { env, root } = recordOn();
  spent(root, env, 'b0', DECEMBER);
  spend.reserve(root, take('r0', { task: 'TASK-b0', kind: 'review', round: 0, of: 'b0' }), env, DECEMBER + 1);
  end(root, env, 'r0', DECEMBER + 2, { verdict: 'changes' }); // and now it waits, for a label or for money, as long as that takes
  const asked = [];
  const drop = spend.keepTasks(root, (id) => { asked.push(id); return id === 'b0'; }, env);
  for (let i = 1; i <= 70; i += 1) spent(root, env, String(i), DECEMBER + 10 + i);
  assert.equal(idsOf(root, env).length, 60, 'they take places of the list: the file grows no larger for them');
  spend.changeCredit(root, { atOnce: 2 }, env, JANUARY);
  assert.deepEqual([idsOf(root, env).slice(0, 2), asked.includes('b0'), asked.includes('r0')], [['b0', 'r0'], true, false], 'asked by the id of the build');
  assert.equal(idsOf(root, env).length, 20);
  spend.reserve(root, take('f0', { task: 'TASK-b0', kind: 'fix', round: 1, of: 'b0' }), env, JANUARY + 1);
  end(root, env, 'f0', JANUARY + 2);
  drop();
  for (let i = 71; i <= 135; i += 1) spent(root, env, String(i), JANUARY + 10 + i);
  const left = idsOf(root, env);
  assert.deepEqual([left.length, ['b0', 'r0', 'f0'].filter((id) => left.includes(id))], [60, []], 'over: folded like any other, none of them alone');
  assert.equal(spend.readCredit(root, env, JANUARY + 200).allUsd, 13.8);
});

test('the record: the runs of an ended task become sums together, so that no review stands in the list without its build', { skip: SKIP }, () => {
  const { env, root } = recordOn();
  spent(root, env, 'b0', DECEMBER);
  for (let i = 1; i <= 30; i += 1) spent(root, env, String(i), DECEMBER + i);
  spend.reserve(root, take('r0', { task: 'TASK-b0', kind: 'review', round: 0, of: 'b0' }), env, DECEMBER + 40);
  end(root, env, 'r0', DECEMBER + 41);
  for (let i = 31; i <= 58; i += 1) spent(root, env, String(i), DECEMBER + 50 + i);
  assert.deepEqual(['b0', 'r0'].map((id) => idsOf(root, env).includes(id)), [true, true]);
  spent(root, env, '59', DECEMBER + 200); // the build is the 61st from the end now, the review the 30th
  const left = idsOf(root, env);
  assert.deepEqual([left.includes('b0'), left.includes('r0'), left.length, spend.readCredit(root, env, DECEMBER + 300).allUsd], [false, false, 59, 6.1]);
});

test('the record: a run without a tag that counts for the current key goes on counting when it becomes a sum', { skip: SKIP }, async () => {
  const env = homeEnv(); const root = tmpDir(); const tools = makeTools(tmpDir()); const key = macKey(tools, env, root);
  spend.changeCredit(root, { enabled: true, capUsd: 45 }, env);
  spent(root, env, 'old', Date.now() - 24 * 3600 * 1000); // before the key was added: never this key's
  await key.save(KEY);
  const since = Date.parse((await key.status()).since);
  const file = spend.creditFile(root, env);
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  // as a monitor from before runs had tags wrote it, after the key was added
  record.runs.push({ ...record.runs[0], id: 'bare', task: 'TASK-bare', at: new Date(since + 1000).toISOString(), spentUsd: 4 });
  fs.writeFileSync(file, JSON.stringify(record), { mode: 0o600 });
  assert.equal(spend.readCredit(root, env, since + 2000).spentUsd, 4);
  for (let i = 1; i <= 61; i += 1) spent(root, env, String(i), since + 2000 + i);
  assert.equal(idsOf(root, env).includes('bare'), false, 'folded');
  const { spentUsd, leftUsd, allUsd } = spend.readCredit(root, env, since + 5000);
  assert.deepEqual([spentUsd, leftUsd, allUsd], [10.1, 34.9, 10.2], 'the limit has no room that nobody said yes to');
});

test('a try after a pause that does not start leaves no mark on the pause: the task that waits beside it goes on', { skip: SKIP, timeout: 120000 }, async (t) => {
  const at = { ms: Date.now() };
  let gate = null; // while set, the look at the service waits for it
  const details = {};
  const made = await newOn(t, { plan: 'netfirst', tasks: ['TASK-1'], atOnce: 2, work: { parallel: true, agents: 3 }, details, now: () => at.ms, pauseOf: () => 1000, reach: () => (gate ? gate.promise : Promise.resolve('yes')) });
  await waitFor(() => made.tools.calls('claude').length === 1, { what: 'the first run has its task', timeoutMs: 60000 });
  made.now.FAKE_PLAN = 'latenet'; // the second one loses the connection four seconds after the first
  made.list.push('TASK-2');
  const runOf = async (task) => (await made.service.state()).runs.find((run) => run.task === task);
  await waitFor(async () => (await runOf('TASK-1'))?.waits, { what: 'the first task waits', timeoutMs: 60000 });
  assert.equal((await runOf('TASK-2')).phase, 'working');
  made.now.FAKE_PLAN = 'done';
  let release; gate = { promise: new Promise((resolve) => { release = resolve; }) };
  at.ms += 1001; // the pause is over: TASK-1 marks it as its try, and waits in the look
  await waitFor(async () => (await runOf('TASK-2'))?.waits, { what: 'the second task was cut off during that try, and waits too', timeoutMs: 60000 });
  details['TASK-1'] = { labels: [] }; // its label is gone: the try of TASK-1 does not start
  gate = null; release('yes');
  await waitFor(async () => (await runOf('TASK-1'))?.phase === 'ended', { what: 'the first task ended without a run', timeoutMs: 60000 });
  at.ms += 5000;
  await waitFor(async () => (await runOf('TASK-2'))?.outcome === 'done', { what: 'the second task goes on and ends well', timeoutMs: 30000 });
  assert.equal((await made.service.state()).service, null);
});

test('a server that only shows recorded state stops nothing: the record of the real one stays as it is', { skip: SKIP }, async (t) => {
  const real = await newOn(t, { tasks: [] });
  const file = spend.creditFile(real.project.root, real.env);
  const written = fs.readFileSync(file, 'utf8');
  const shown = newService(t, { project: real.project, env: real.env, tasks: [], atOnce: 0, isReadOnly: true });
  for (const body of [{}, { run: 'ab12cd34' }]) assert.deepEqual(await shown.call('stop', body), { code: 403, error: 'read-only' });
  assert.equal(fs.readFileSync(file, 'utf8'), written);
  assert.deepEqual([(await real.service.state()).isReady, spend.readCredit(real.project.root, real.env).stopped], [true, '']);
  assert.equal((await real.call('stop', {})).code, 200, 'the real one still stops');
});

test('a server that only shows recorded state does not save the map area', async (t) => {
  const area = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[31, 30], [31.1, 30], [31.1, 30.1], [31, 30]]] } }] };
  const saved = async (env) => {
    const port = freshPort();
    const project = makeStartedProject({ config: { port, pages: { map: 'map.html' } }, files: { 'map.html': '<!doctype html><title>{{MONITOR_TITLE}}</title>' } });
    const server = startScript(project, 'server.js', [], { env });
    t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
    const base = `http://127.0.0.1:${port}`;
    await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).status === 200; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
    const answer = await fetch(`${base}/api/map/area`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'X-AgentDesk': '1', Cookie: await pageCookie(base, '/map') }, body: JSON.stringify(area) });
    return [answer.status, fs.existsSync(path.join(project.stateDir, 'service-area.geojson'))];
  };
  assert.deepEqual(await saved({}), [200, true]);
  assert.deepEqual(await saved({ MONITOR_REPLAY: '{}' }), [403, false]);
});

test('a stop while the store of the key is asked about a higher limit: refused, and no error of the server', { skip: SKIP }, async (t) => {
  const made = await newOn(t, { tasks: [] });
  const { capUsd } = spend.readCredit(made.project.root, made.env);
  const mode = made.consoleKey.mode.bind(made.consoleKey);
  let release; const asked = new Promise((resolve) => { release = resolve; });
  let reached; const isAsked = new Promise((resolve) => { reached = resolve; });
  made.consoleKey.mode = async () => { reached(); await asked; return mode(); };
  const errors = []; const error = console.error; console.error = (...words) => errors.push(words.join(' ')); t.after(() => { console.error = error; });
  const raising = made.call('setting', { capUsd: capUsd + 5 });
  await isAsked;
  made.consoleKey.mode = mode;
  assert.equal((await made.call('stop', {})).code, 200);
  release();
  assert.deepEqual(await raising, { code: 409, error: 'refused' });
  console.error = error;
  assert.deepEqual([errors.filter((line) => /a request failed/.test(line)), spend.readCredit(made.project.root, made.env).capUsd], [[], capUsd]);
});

test('a limit of 0 is the owner\'s own choice, and no work that stopped by itself', () => {
  const record = { enabled: true, stopped: '', leftUsd: 0, reservedUsd: 0, capUsd: 0, runs: [] };
  assert.deepEqual([stopOf(record), stopOf(record, { isAgreed: false }), stopOf({ ...record, stopped: 'failures' }), stopOf({ ...record, capUsd: 5 })], ['', '', 'failures', 'limit']);
});

test('a record that names a folder outside the worktrees unlocks nothing there at a start', { skip: SKIP }, async (t) => {
  const project = makeProject({ withGit: true }); const env = homeEnv();
  const outside = path.join(project.root, 'kept-ab12cd34');
  git(project.root, 'worktree', 'add', '-q', '-b', 'kept', outside);
  git(project.root, 'worktree', 'lock', outside);
  const isLocked = () => /^locked/m.test(git(project.root, 'worktree', 'list', '--porcelain').split('\n\n').find((entry) => entry.includes('kept-ab12cd34')) || '');
  assert.equal(isLocked(), true);
  spend.changeCredit(project.root, { enabled: true, capUsd: 20 }, env);
  // with nothing behind it the reservation counts as lost at the start, and its folder would be <worktrees>/credit-/../../kept-ab12cd34
  spend.reserve(project.root, { id: 'ab12cd34', task: '/../../kept', model: 'sonnet', reserveUsd: 1, agreedUsd: 20 }, env);
  assert.equal(path.join(project.root, 'worktrees', 'credit-/../../kept-ab12cd34'), outside);
  const made = newService(t, { project, env, tasks: [] });
  await made.service.state();
  assert.deepEqual([spend.readCredit(project.root, env).runs[0].outcome, isLocked()], ['lost', true]);
});

test('a host file without the start of its process counts only while it is touched: any other program can have that number later', { skip: SKIP }, async (t) => {
  const env = homeEnv(); const root = fs.realpathSync(tmpDir());
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  t.after(() => other.kill('SIGKILL'));
  const file = hosts.hostFile(root, env);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const write = (procStart) => fs.writeFileSync(file, JSON.stringify({ format: 1, root, pid: other.pid, space: pidSpace(), procStart, version: '1.8.0', since: new Date().toISOString() }), { mode: 0o600 });
  write('');
  assert.equal(hosts.hostThere(root, env)?.pid, other.pid, 'touched just now');
  const long = new Date(Date.now() - hosts.QUIET_MS - 1000);
  fs.utimesSync(file, long, long);
  assert.equal(hosts.hostThere(root, env), null, 'quiet for longer than a host ever is');
  assert.equal(await hosts.endLeftHost(root, { ms: 2000, env }), true, 'so the wait for it ends');
});

test('"still here" is said by the clock of the day too: a sleep of the computer counts', () => {
  const now = hosts.markNow();
  assert.ok(hosts.sinceMark(now) < 1000);
  assert.ok(hosts.sinceMark({ ...now, wall: now.wall - 10 * 60 * 1000 }) >= 10 * 60 * 1000, 'asleep for ten minutes: the steady clock stood still');
  assert.ok(hosts.sinceMark({ ...now, steady: now.steady - 40000 }) >= 40000, 'the clock of the day set back');
  const host = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'credit-host.js'), 'utf8');
  assert.match(host, /if \(sinceMark\(said\) > STILL_HERE_MS\) \{ said = markNow\(\); held\.stillHere\(\); \}/);
});
