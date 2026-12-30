// Token usage per model: the module Claude Code calls with each answer's counts (driven here by a stand-in), its writer, and the totals.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { pathToFileURL } = require('url');
const { spawn, spawnSync } = require('child_process');
const { CLI_FILE, PLUGIN_DIR, MONITOR_DIR, tmpDir, makeProject, runScript, startScript, projectEnv, readJson, waitFor, freshPort } = require('./helpers');
const { loadConfig } = require('../plugin/monitor/lib/config');
const usage = require('../plugin/monitor/lib/usage');
const { noteClaudeCode, tooOldForTokens } = require('../plugin/monitor/lib/claude-code');

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const SECRET = 'the answer text that must never be stored';
const MODULE = path.join(PLUGIN_DIR, 'hooks', 'record-tokens.mjs');
const FILTER = path.join(PLUGIN_DIR, 'hooks', 'on-tokens.sh');

const answer = (id, at, { model = 'claude-opus-5-5', counts = [10, 20, 300, 4000] } = {}) => ({ id, at, model, counts });
const usageOf = ([input, output, cacheWrite, cacheRead], model = 'claude-opus-5-5') => ({ input_tokens: input, output_tokens: output, cache_creation_input_tokens: cacheWrite, cache_read_input_tokens: cacheRead, model });

// A project whose monitor was activated two days ago.
const setup = (config = {}, { withGit = false } = {}) => {
  const project = makeProject({ config, withGit });
  const loaded = loadConfig({ cwd: project.root, env: projectEnv(project) });
  const now = Date.now();
  const activatedAt = new Date(now - 2 * DAY).toISOString();
  const file = path.join(project.stateDir, usage.INDEX_NAME);
  const writeIndex = (index) => { fs.mkdirSync(project.stateDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify({ version: 1, activatedAt, activatedFrom: 'test', ...index })); };
  writeIndex({});
  const record = (answers, at = now) => usage.recordUsage(loaded, answers, { now: at });
  const totals = (at = now) => Object.fromEntries(usage.summarizeUsage(usage.readIndex(loaded.stateDir), { now: at }).models.map((row) => [row.model, row.all]));
  // what the module starts: the shell filter, with the environment Claude Code gives a hook
  const filter = (input, { cwd = project.root, env = {} } = {}) => spawnSync('sh', [FILTER], { cwd, input, encoding: 'utf8', timeout: 20000, env: projectEnv(project, { CLAUDE_PLUGIN_ROOT: PLUGIN_DIR, CLAUDE_PROJECT_DIR: cwd, CLAUDE_CODE_SESSION_ID: '', ...env }) });
  return { project, config: loaded, now, activatedAt, file, writeIndex, record, totals, filter };
};

// A stand-in for Claude Code around a fresh copy of the module. step() runs one request through it, complete() ends the turn.
let copies = 0;
const loadModule = async (run, { sleepEnds = false } = {}) => {
  const slept = [];
  const hooks = {};
  (await import(`${pathToFileURL(MODULE)}?copy=${copies += 1}`)).register((event, hook) => { hooks[event] = hook; });
  const sent = [];
  const $ = { plugin: { root: PLUGIN_DIR }, session: { root: async () => '/the/project' }, clock: { sleep: (ms, { signal }) => { slept.push(ms); return new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(new Error('aborted'))); if (sleepEnds) setImmediate(() => setImmediate(resolve)); }); } }, process: { run: async (argv, options) => { sent.push({ argv, options, answers: JSON.parse(options.stdin) }); return run ? run(argv, options) : { exitCode: 0 }; } } };
  const step = async (turnId, index, result) => {
    const next = async function* () { yield 'part'; if (result instanceof Error) throw result; return result; };
    const stream = hooks['turn.step']($, { turnId, index }, next);
    const parts = [];
    for (;;) { const { value, done } = await stream.next(); if (done) return { parts, value }; parts.push(value); }
  };
  const complete = async (e) => { const answered = await hooks['turn.complete']($, e, async () => 'done'); await new Promise(setImmediate); await new Promise(setImmediate); return answered; };
  const end = () => hooks['session.end']($, { reason: 'other' }, async () => 'ended');
  return { hooks, sent, slept, step, complete, end };
};

test('usage module: takes the counts, the model, a time and an id of each answer, never its text, and hands the answer on unchanged', async () => {
  const claude = await loadModule();
  assert.deepEqual(Object.keys(claude.hooks), ['turn.step', 'turn.complete', 'session.end']);
  const first = { answer: SECRET, toolUses: [{ input: SECRET }], usage: usageOf([1, 2, 3, 4]) };
  const { parts, value } = await claude.step('t1', 0, first);
  assert.equal(value, first);
  assert.deepEqual(parts, ['part']);
  await claude.step('t1', 1, { answer: SECRET, usage: null }); // a request that failed
  await claude.step('t1', 2, { answer: SECRET, usage: usageOf([5, 6, 7, 8], 'claude-haiku-5-5') });
  assert.equal(await claude.complete({ turnId: 't1', isAborted: false, answer: SECRET, usage: usageOf([6, 8, 10, 12]) }), 'done');
  const answers = claude.sent.flatMap((call) => call.answers);
  assert.deepEqual(answers.map(({ id, model, counts }) => [id, model, counts]), [['t1:0', 'claude-opus-5-5', [1, 2, 3, 4]], ['t1:2', 'claude-haiku-5-5', [5, 6, 7, 8]]]);
  assert.deepEqual([...new Set(answers.flatMap(Object.keys))], ['id', 'at', 'model', 'counts']);
  assert.ok(answers.every(({ at }) => Math.abs(Date.now() - at) < 5000));
  assert.deepEqual([claude.sent[0].argv, claude.sent[0].options.env], [['sh', FILTER], { CLAUDE_PROJECT_DIR: '/the/project', CLAUDE_PLUGIN_ROOT: PLUGIN_DIR }]);
  assert.doesNotMatch(JSON.stringify(claude.sent), /answer text/);
});

test('usage module: an answer cut by an interruption is counted from the end of its turn, without the answers before it', async () => {
  const claude = await loadModule();
  await claude.step('t1', 0, { usage: usageOf([100, 10, 0, 0]) });
  await claude.step('t1', 1, undefined).catch(() => {});
  await claude.complete({ turnId: 't1', isAborted: true, usage: usageOf([150, 11, 0, 7]) });
  await claude.complete({ turnId: 'joined-late', isAborted: true, usage: usageOf([999, 0, 0, 0]) });
  await claude.step('t2', 0, { usage: usageOf([1, 1, 0, 0]) });
  await claude.complete({ turnId: 't2', isAborted: true, usage: usageOf([1, 1, 0, 0]) }); // interrupted between two answers: nothing left over
  assert.deepEqual(claude.sent.flatMap((call) => call.answers).map(({ id, counts }) => [id, counts]), [['t1:0', [100, 10, 0, 0]], ['t1:cut', [50, 1, 0, 7]], ['t2:0', [1, 1, 0, 0]]]);
});

test('usage module: a failure of its own never reaches the session, a failed write is sent again, and an error of the request passes through', async () => {
  let fails = true;
  const claude = await loadModule(async () => { if (fails) throw new Error('no process'); return { exitCode: 0 }; });
  const odd = { get usage() { throw new Error('changed shape'); } };
  assert.equal((await claude.step('t0', 0, odd)).value, odd);
  await assert.rejects(claude.step('t0', 1, new Error('overloaded')), /overloaded/);
  await claude.step('t1', 0, { usage: usageOf([1, 1, 1, 1]) });
  assert.equal(await claude.complete({ turnId: 't1' }), 'done');
  fails = false;
  await claude.step('t2', 0, { usage: usageOf([2, 2, 2, 2]) });
  await claude.complete({ turnId: 't2' });
  assert.deepEqual(claude.sent.at(-1).answers.map(({ id }) => id), ['t1:0', 't2:0']);
});

test('usage module: the end of a session waits for the last write, tries a failed one again, and waits a second at most', async () => {
  let done = 0;
  const slow = await loadModule(async () => { await new Promise((resolve) => { setTimeout(resolve, 30); }); done += 1; return { exitCode: done === 1 ? 1 : 0 }; });
  assert.equal(await slow.end(), 'ended');
  assert.deepEqual([slow.sent.length, slow.slept], [0, []], 'nothing to write: no wait');
  await slow.step('t1', 0, { usage: usageOf([1, 1, 1, 1]) });
  assert.equal(await slow.end(), 'ended');
  assert.deepEqual([done, slow.sent.map(({ answers }) => answers.map(({ id }) => id)), slow.slept], [2, [['t1:0'], ['t1:0']], [1000]]);

  const stuck = await loadModule(() => new Promise(() => {}), { sleepEnds: true });
  await stuck.step('t1', 0, { usage: usageOf([1, 1, 1, 1]) });
  assert.equal(await stuck.end(), 'ended');
});

test('usage module: writers that never answer are three at most, and what waits goes with the next that ends', async () => {
  const ends = [];
  const claude = await loadModule(() => new Promise((resolve) => { ends.push(resolve); }));
  for (let i = 0; i < 200; i += 1) {
    await claude.step(`t${i}`, 0, { usage: usageOf([1, 1, 1, 1]) });
    await claude.complete({ turnId: `t${i}` });
  }
  assert.equal(claude.sent.length, 3);
  ends[0]({ exitCode: 0 });
  await waitFor(() => claude.sent.length === 4, { what: 'the held write' });
  assert.equal(new Set(claude.sent.flatMap(({ answers }) => answers.map(({ id }) => id))).size, 200);
  // a writer that fails at once is not started again and again
  let runs = 0;
  const failing = await loadModule(async () => { runs += 1; return { exitCode: 1 }; });
  await failing.step('t1', 0, { usage: usageOf([1, 1, 1, 1]) });
  await failing.complete({ turnId: 't1' });
  await new Promise((resolve) => { setTimeout(resolve, 50); });
  assert.ok(runs <= 2, `${runs} runs`);
});

test('usage: a file that parses but is no index is copied aside and named, and its good copy goes on', () => {
  const day = usage.dayKey(Date.now());
  const others = { version: { version: 2, activatedAt: '2026-11-01T00:00:00.000Z', days: {} }, activatedAt: { version: 1, days: {} }, days: { version: 1, activatedAt: '', days: [] },
    day: { version: 1, activatedAt: '', days: { [day]: [] } }, model: { version: 1, activatedAt: '', days: { [day]: { 'claude-opus-5-5': 7 } } }, list: [] };
  for (const [name, other] of Object.entries(others)) {
    const s = setup();
    const text = JSON.stringify(other);
    fs.writeFileSync(path.join(s.project.stateDir, 'feed.jsonl'), '');
    fs.writeFileSync(s.file, text);
    s.record([answer('t1:0', s.now)]);
    s.record([answer('t2:0', s.now)]);
    assert.equal(s.totals()['claude-opus-5-5'].messages, 2, name);
    const copies = fs.readdirSync(s.project.stateDir).filter((file) => file.startsWith('usage.json.corrupt-'));
    assert.deepEqual(copies.map((file) => fs.readFileSync(path.join(s.project.stateDir, file), 'utf8')), [text], name);
    const feed = fs.readFileSync(path.join(s.project.stateDir, 'feed.jsonl'), 'utf8').trim().split('\n');
    assert.ok(feed.length === 1 && feed[0].includes(copies[0]), name);
    // the copy before it is an index: the totals go on from there
    fs.writeFileSync(s.file, text);
    s.record([answer('t3:0', s.now)]);
    assert.equal(s.totals()['claude-opus-5-5'].messages, 2, `${name}: one from the copy, one new`);
  }
});

test('usage: a wrong field beside good totals costs neither the totals nor the next answer', () => {
  const s = setup();
  const days = { [usage.dayKey(s.now)]: { 'claude-opus-5-5': { input: 5, messages: 1 } } };
  s.writeIndex({ days, recent: 'x', pending: [null, 7, { id: 'a' }], scannedAt: '2999-01-01T00:00:00.000Z', recordedAt: 4 });
  s.record([answer('t1:0', s.now)]);
  assert.deepEqual(s.totals()['claude-opus-5-5'], { input: 15, output: 20, cacheWrite: 300, cacheRead: 4000, messages: 2, total: 4335 });
});

test('usage: the writer remembers more than twice the answers the module can send again', () => {
  const [, waiting] = /const MAX_WAITING = (\d+);/.exec(fs.readFileSync(MODULE, 'utf8'));
  assert.ok(usage.RECENT_IDS >= 2 * Number(waiting));
  const s = setup();
  const batch = Array.from({ length: Number(waiting) }, (_, i) => answer(`t${i}:0`, s.now));
  s.record(batch);
  s.record(Array.from({ length: Number(waiting) }, (_, i) => answer(`other${i}:0`, s.now)));
  s.record(batch);
  assert.equal(s.totals()['claude-opus-5-5'].messages, 2 * Number(waiting));
});

test('usage: each answer is added once per model and day, and what is not an answer is ignored', () => {
  const s = setup();
  const at = s.now - HOUR;
  s.record([answer('t1:0', at), answer('t1:0', at), answer('t1:1', at), answer('t2:0', at, { model: 'claude-sonnet-5-5', counts: [1, 2, 3, 4] })]);
  s.record([answer('t1:1', at), answer('t3:0', at - 20 * HOUR)]);
  s.record([null, {}, answer('', at), answer('t4:0', at, { model: '<synthetic>' }), answer('t4:1', 'soon'), { ...answer('t4:2', at), counts: 'many' }, answer('t4\n:3', at), answer('x'.repeat(201), at),
    answer('t4:4', s.now + 25 * HOUR), answer('t4:5', s.now - 25 * HOUR), ...[1.5, -1, 1e12, 1e300, '7', null].map((count, i) => answer(`t5:${i}`, at, { counts: [count, 1, 1, 1] })), answer('t6:0', at, { counts: [1, 1, 1] })]);
  s.record([answer('turn/7 é:0', at, { model: 'claude-haiku-5-5' })]); // an id of another shape counts
  assert.deepEqual(s.totals()['claude-opus-5-5'], { input: 30, output: 60, cacheWrite: 900, cacheRead: 12000, messages: 3, total: 12990 });
  assert.deepEqual(s.totals()['claude-sonnet-5-5'], { input: 1, output: 2, cacheWrite: 3, cacheRead: 4, messages: 1, total: 10 });
  assert.equal(s.totals()['claude-haiku-5-5'].messages, 1);
  assert.equal(Object.keys(s.totals()).length, 3);
});

test('usage: totals counted from transcripts by an older version stay, and an old server that still counts adds nothing twice', () => {
  const s = setup();
  const day = usage.dayKey(s.now);
  const old = (messages) => ({ [day]: { 'claude-opus-5-5': { input: messages, output: 0, cacheWrite: 0, cacheRead: 0, messages } } });
  const messages = (at) => s.totals(at)['claude-opus-5-5'].messages;
  const MINUTE = 60000;
  s.writeIndex({ scannedAt: new Date(s.now - 30 * 1000).toISOString(), seenBytes: 12, files: { 'a.jsonl': { offset: 5 } }, days: old(7) });
  s.record([answer('t1:0', s.now)]);
  assert.equal(messages(s.now), 8, 'shown at once');
  assert.equal(readJson(s.file).pending.length, 1, 'but not added yet: the old server may count it');
  // the old server reads the transcript, adds the same answer itself, and keeps the fields it does not know
  s.writeIndex({ ...readJson(s.file), scannedAt: new Date(s.now + 30 * 1000).toISOString(), days: old(8) });
  assert.equal(messages(s.now + 31 * 1000), 8);
  // it is stopped; the next answers are the module's alone
  s.record([answer('t2:0', s.now + MINUTE)], s.now + MINUTE);
  assert.equal(messages(s.now + MINUTE), 9);
  s.record([answer('t3:0', s.now + 10 * MINUTE)], s.now + 10 * MINUTE);
  const index = readJson(s.file);
  assert.deepEqual([messages(s.now + 10 * MINUTE), index.pending, index.seenBytes, index.files], [10, [], 12, { 'a.jsonl': { offset: 5 } }]);
});

test('usage: the writer adds to the project of the session, and leaves nothing in a folder without a monitor or with counting turned off', () => {
  const s = setup();
  const input = JSON.stringify([{ ...answer('t1:0', s.now), text: SECRET }]);
  const sub = path.join(s.project.root, 'a', 'b');
  fs.mkdirSync(sub, { recursive: true });
  const result = s.filter(input, { cwd: sub });
  assert.deepEqual([result.status, result.stdout, result.stderr], [0, '', '']);
  assert.equal(s.totals()['claude-opus-5-5'].messages, 1);
  assert.doesNotMatch(fs.readFileSync(s.file, 'utf8'), /answer text/);

  const plain = tmpDir('no-monitor-');
  assert.equal(s.filter(input, { cwd: plain }).status, 0);
  assert.deepEqual(fs.readdirSync(plain), []);

  const off = setup({ usage: { enabled: false } });
  const before = fs.readFileSync(off.file, 'utf8');
  assert.equal(off.filter(input).status, 0);
  assert.equal(fs.readFileSync(off.file, 'utf8'), before);

  // a session bound to another project's monitor: tokens count for the folder it is open in
  const other = setup();
  const home = tmpDir('agentdesk-home-');
  const env = { AGENTDESK_HOME: home, CLAUDE_CODE_SESSION_ID: 'bound-1' };
  const bound = runScript(other.project, CLI_FILE, ['bind', s.project.root], { env: { ...env, CLAUDE_PROJECT_DIR: other.project.root } });
  assert.equal(bound.status, 0, bound.stderr);
  assert.equal(other.filter(input, { env }).status, 0);
  assert.deepEqual([other.totals()['claude-opus-5-5'].messages, s.totals()['claude-opus-5-5'].messages], [1, 1]);

  // a write that failed says so to the module, which keeps the counts, and to hooks.log
  fs.rmSync(s.file);
  fs.mkdirSync(s.file);
  assert.equal(s.filter(input).status, 1);
  assert.match(fs.readFileSync(path.join(s.project.stateDir, 'logs', 'hooks.log'), 'utf8'), /Z record-tokens: \S/);
});

test('usage: a broken usage.json with no good copy does not stop the counting, and what was lost is said', () => {
  const s = setup();
  fs.writeFileSync(path.join(s.project.stateDir, 'feed.jsonl'), '');
  fs.writeFileSync(s.file, '{ broken');
  assert.match(runScript(s.project, 'usage.js', []).stdout, /usage\.json could not be read: the counts before now are lost/);
  s.record([answer('t1:0', s.now)]);
  assert.equal(s.totals()['claude-opus-5-5'].messages, 1);
  assert.equal(readJson(s.file).activatedAt, new Date(s.now).toISOString(), 'counting since now, not since the monitor was set up');
  assert.match(JSON.parse(runScript(s.project, 'usage.js', ['--json']).stdout).note, /the counts before \d{4}-\d\d-\d\d \d\d:\d\d UTC are lost/);
  const [copy] = fs.readdirSync(s.project.stateDir).filter((name) => name.startsWith('usage.json.corrupt-'));
  assert.equal(fs.readFileSync(path.join(s.project.stateDir, copy), 'utf8'), '{ broken');
  const feed = fs.readFileSync(path.join(s.project.stateDir, 'feed.jsonl'), 'utf8');
  assert.ok(feed.includes(copy) && !/writes to it are stopped/.test(feed), feed);
  // with a good copy, the totals come back
  s.record([answer('t2:0', s.now)]);
  fs.writeFileSync(s.file, '{ broken again');
  s.record([answer('t3:0', s.now)]);
  assert.equal(s.totals()['claude-opus-5-5'].messages, 2, 'the copy is one write old');
});

test('usage: the activation time is found once (config file or run folder, whichever is older) and then kept', () => {
  const project = makeProject();
  const config = loadConfig({ cwd: project.root, env: projectEnv(project) });
  const configBirth = fs.statSync(config.file).birthtimeMs;
  const found = usage.detectActivation(config);
  assert.ok(Math.abs(Date.parse(found.at) - configBirth) < 2000, `${found.at} is the config file's creation time`);
  assert.match(found.source, /config file/);
  assert.match(usage.detectActivation({ file: path.join(project.root, 'missing.json'), stateDir: path.join(project.root, 'missing') }, 5000).source, /first count/);

  usage.startUsage(config);
  assert.equal(usage.readIndex(config.stateDir).activatedAt, found.at);
  usage.startUsage(config, { now: Date.now() + 3 * DAY });
  usage.recordUsage(config, [answer('t1:0', Date.now())]);
  assert.equal(usage.readIndex(config.stateDir).activatedAt, found.at);
  const now = Date.now() + DAY;
  usage.resetUsage(config, { now });
  const { activatedAt, days } = usage.readIndex(config.stateDir);
  assert.deepEqual([activatedAt, days], [new Date(now).toISOString(), {}], 'a reset starts again from now');
});

test('usage summary: today, the last 7 days and since activation, with a cost only for models that have a price', () => {
  const now = new Date(2026, 10, 19, 15, 0, 0).getTime(); // local time, like the day keys
  const counts = (n) => ({ input: n, output: n, cacheWrite: n, cacheRead: n, messages: 1 });
  const day = (offset) => usage.dayKey(now - offset * DAY);
  const index = { activatedAt: '2026-11-01T00:00:00.000Z', days: { [day(0)]: { opus: counts(1), haiku: counts(5) }, [day(6)]: { opus: counts(10) }, [day(7)]: { opus: counts(100) }, [day(15)]: { sonnet: counts(1000) } } };
  const plain = usage.summarizeUsage(index, { now });
  assert.deepEqual(plain.models.map((row) => [row.model, row.today.total, row.week.total, row.all.total]), [['sonnet', 0, 0, 4000], ['opus', 4, 44, 444], ['haiku', 20, 20, 20]]);
  assert.deepEqual([plain.totals.today.total, plain.totals.week.total, plain.totals.all.total, plain.totals.all.messages], [24, 64, 4464, 5]);
  assert.equal(plain.hasCost, false);
  assert.equal(plain.models[0].all.costUsd, undefined);

  const dir = tmpDir();
  const pricesFile = path.join(dir, 'prices.json');
  fs.writeFileSync(pricesFile, JSON.stringify({
    'anthropic/opus': { input_cost_per_token: 1, output_cost_per_token: 2, cache_creation_input_token_cost: 3, cache_read_input_token_cost: 4 },
    haiku: { input_cost_per_token: 1 }, // incomplete: no cost for it
  }));
  const priced = usage.summarizeUsage(index, { now, prices: usage.readPrices(pricesFile) });
  const opus = priced.models.find((row) => row.model === 'opus');
  assert.deepEqual([opus.today.costUsd, opus.all.costUsd], [10, 1110]);
  assert.equal(priced.models.find((row) => row.model === 'haiku').all.costUsd, undefined);
  assert.deepEqual([priced.totals.all.costUsd, priced.totals.all.costPartial], [1110, true], 'the total is the priced models only, and says a model is left out');
  assert.deepEqual([priced.totals.week.costUsd, priced.totals.week.costPartial], [110, true]);
  assert.equal(priced.hasCost, true);
  assert.equal(usage.readPrices(path.join(dir, 'missing.json')), null);

  const text = usage.formatUsage(priced, 'demo');
  assert.match(text, /token usage for demo, counted since 2026-11-01/);
  assert.match(text, /since activation:\n\s+model\s+input\s+output\s+cache write\s+cache read\s+total\s+est\. cost/);
  assert.match(text, /sonnet\s+1,000\s+1,000\s+1,000\s+1,000\s+4,000\s+-/);
  assert.match(text, /all models\s+1,116\s+1,116\s+1,116\s+1,116\s+4,464\s+\$1110\.00\+/);
});

const callTool = (project, name, args, env) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [path.join(PLUGIN_DIR, 'mcp', 'server.js')], { cwd: project.root, env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root, ...env }), stdio: ['pipe', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; if (out.includes('\n')) { child.kill(); try { resolve(JSON.parse(out.split('\n')[0])); } catch (e) { reject(e); } } });
  child.on('error', reject);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })}\n`);
});

test('usage: the usage command and the monitor_usage tool print the same numbers; "usage.enabled": false turns it off', async () => {
  const s = setup();
  s.record([answer('t1:0', s.now - HOUR, { counts: [1234567, 20, 300, 4000] })]);
  const kept = fs.readFileSync(s.file, 'utf8');
  const table = runScript(s.project, CLI_FILE, ['usage']);
  assert.equal(table.status, 0, table.stderr);
  assert.match(table.stdout, /claude-opus-5-5\s+1,234,567\s+20\s+300\s+4,000\s+1,238,887\s+\$4\.94\n/, 'tokens, then the cost at list prices');
  assert.match(table.stdout, /est\. cost: tokens at Claude API list prices \(checked \d{4}-\d\d-\d\d\), an estimate\. It is not your bill/);
  const json = JSON.parse(runScript(s.project, 'usage.js', ['--json', '--no-scan']).stdout);
  assert.equal(json.project, 'temp');
  assert.equal(json.models[0].all.total, 1238887);
  assert.deepEqual([json.models[0].all.costUsd, json.totals.all.costUsd, json.hasCost], [4.94, 4.94, true]);
  assert.match(json.costNote, /not your bill/);
  assert.match(json.pricesCheckedOn, /^\d{4}-\d\d-\d\d$/);
  const tool = await callTool(s.project, 'monitor_usage', {});
  assert.equal(tool.result.isError, undefined);
  assert.deepEqual(JSON.parse(tool.result.content[0].text).models, json.models);
  const scan = runScript(s.project, 'usage.js', ['--scan']);
  assert.deepEqual([scan.status, scan.stderr], [0, '']);
  assert.match(scan.stdout, /^--scan has nothing to do any more: Claude Code reports the tokens.*\n$/);
  const folder = runScript(s.project, 'usage.js', ['--no-scan'], { env: { MONITOR_TRANSCRIPTS_DIR: '/nowhere' } });
  assert.deepEqual([folder.status, folder.stderr], [0, 'usage: MONITOR_TRANSCRIPTS_DIR has no effect any more: no session transcript is read\n']);
  assert.equal(fs.readFileSync(s.file, 'utf8'), kept, 'reading the counts writes nothing');
  assert.equal(runScript(s.project, 'usage.js', ['--everything']).status, 2);

  const reset = JSON.parse(runScript(s.project, 'usage.js', ['--reset', '--json']).stdout);
  assert.deepEqual(reset.models, []);
  assert.ok(Date.parse(reset.activatedAt) >= s.now);

  const off = setup({ usage: { enabled: false } });
  const refused = runScript(off.project, 'usage.js', []);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /turned off/);
});


test('usage: the server puts what the writer adds in the page state, and says when Claude Code is too old to count', async (t) => {
  const port = freshPort();
  const s = setup({ port }, { withGit: true }); // the server builds its state from a git repo
  const server = startScript(s.project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const stateWhen = (ready) => waitFor(async () => {
    try { const body = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json(); return body.usage && ready(body.usage) ? body : null; } catch { return null; }
  }, { what: 'the usage summary in /api/state', timeoutMs: 20000, everyMs: 200 });
  const empty = await stateWhen(() => true);
  assert.deepEqual([empty.usage.models, 'tooOld' in empty.usage], [[], false]);
  assert.equal(s.filter(JSON.stringify([answer('t1:0', s.now)])).status, 0);
  const state = await stateWhen(({ models }) => models.length);
  assert.equal(state.usage.activatedAt, s.activatedAt);
  assert.deepEqual(state.usage.models.map((row) => [row.model, row.today.total, row.all.messages]), [['claude-opus-5-5', 4330, 1]]);
  noteClaudeCode(s.config.stateDir, { AI_AGENT: 'claude-code_2-1-280_x', CLAUDE_CODE_ENTRYPOINT: 'cli' });
  s.filter(JSON.stringify([answer('t2:0', s.now)])); // any change of the state folder
  const old = await stateWhen(({ tooOld, models }) => tooOld && models[0].all.messages === 2); // the server may build between the two writes
  fs.writeFileSync(s.file, '{ broken');
  const warned = await waitFor(async () => { const body = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json(); return (body.stateWarnings || []).some(({ name }) => name === 'usage.json') ? body : null; }, { what: 'the warning about usage.json', timeoutMs: 20000, everyMs: 200 });
  assert.equal(warned.usage.models[0].all.messages, 2, 'the last value read stays on the page');
  assert.deepEqual([old.usage.tooOld, old.usage.models[0].all.messages], [{ have: '2.1.280', need: '2.1.287' }, 2]);
});

test('usage: a Claude Code that is too old is named with the version that is needed, and the totals stay', () => {
  const s = setup();
  s.record([answer('t1:0', s.now)]);
  const at = (version, entrypoint) => { noteClaudeCode(s.config.stateDir, { AI_AGENT: `claude-code_${version}_x`, CLAUDE_CODE_ENTRYPOINT: entrypoint }); return tooOldForTokens(s.config.stateDir); };
  assert.equal(tooOldForTokens(s.config.stateDir), null, 'an unknown version says nothing');
  assert.deepEqual(at('2-1-286', 'cli'), { have: '2.1.286', need: '2.1.287' });
  assert.equal(at('2-1-286', 'claude-desktop'), null);
  assert.deepEqual(at('2-1-99', 'claude-desktop'), { have: '2.1.99', need: '2.1.286' });
  for (const version of ['2-1-287', '2-2-0', '3-0-0']) assert.equal(at(version, 'cli'), null, version);
  const json = () => JSON.parse(runScript(s.project, 'usage.js', ['--json']).stdout);
  assert.equal('note' in json(), false);
  at('2-0-300', 'cli');
  assert.match(json().note, /^Claude Code 2\.0\.300 does not report its token counts: version 2\.1\.287 or later is needed/);
  const table = runScript(s.project, 'usage.js', []);
  assert.deepEqual([table.status, table.stdout.trimEnd().split('\n').filter((line) => /or later is needed/.test(line)).length], [0, 1]);
  assert.match(table.stdout, /claude-opus-5-5\s+10\s+20/);
});

test('usage: the line goes once counts arrive from the running version, and counts of another version do not hide it', () => {
  const s = setup();
  const env = (version) => ({ AI_AGENT: version && `claude-code_${version}_harness`, CLAUDE_CODE_ENTRYPOINT: 'cli' });
  const send = (id, version) => assert.equal(s.filter(JSON.stringify([answer(id, s.now)]), { env: env(version) }).status, 0);
  const note = () => JSON.parse(runScript(s.project, 'usage.js', ['--json']).stdout).note;
  s.writeIndex({ recordedAt: new Date(s.now).toISOString() }); // as 1.2.0 left it: no version is recorded
  noteClaudeCode(s.config.stateDir, env('2-1-286'));
  assert.match(note(), /2\.1\.286 does not report/);
  send('t1:0', '2-1-355');
  send('t2:0', ''); // a version that names itself nowhere
  assert.match(note(), /2\.1\.286 does not report/);
  send('t3:0', '2-1-286');
  assert.equal(note(), undefined);
  send('t4:0', '2-1-355'); // a newer session beside it does not bring the line back
  assert.equal(note(), undefined);
  assert.deepEqual(readJson(s.file).countedBy, ['2.1.355', '2.1.286']);
  noteClaudeCode(s.config.stateDir, env('2-1-280'));
  assert.match(note(), /2\.1\.280 does not report/);
});

test('usage: countedBy read from usage.json keeps only version numbers, the last 10', () => {
  const s = setup();
  const versions = Array.from({ length: 12 }, (_, i) => `2.1.${300 + i}`);
  s.writeIndex({ countedBy: [...versions.slice(0, 6), 'x'.repeat(10000), '2.1', '2.1.3 and more', 7, null, ...versions.slice(6)] });
  assert.deepEqual(usage.readIndex(s.config.stateDir).countedBy, versions.slice(-10));
  s.record([answer('t1:0', s.now)]);
  assert.deepEqual(readJson(s.file).countedBy, versions.slice(-10));
});

test('usage panel: labels from the dictionary in both languages, Western digits, short numbers with the exact one as tooltip', () => {
  const html = fs.readFileSync(path.join(MONITOR_DIR, 'index.html'), 'utf8');
  const i18n = require(path.join(MONITOR_DIR, 'i18n.js'));
  const begin = html.indexOf('/* usage-panel:begin */'); const end = html.indexOf('/* usage-panel:end */');
  assert.ok(begin > 0 && end > begin);
  const panelIn = (language) => vm.runInNewContext(`${html.slice(begin, end)}; ({ usagePanelHtml, compactTokens, usageModel })`, { tx: (key, vars) => i18n.translate(language, key, vars) });
  const { usagePanelHtml, compactTokens, usageModel } = panelIn('ar');
  const ar = i18n.strings.ar;
  const quoted = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.deepEqual(['claude-opus-5-5', 'claude-fable-5-2', 'claude-sonnet-5-5[1m]', 'claude-haiku-5-5-20261001', 'claude-3-5-sonnet-20241022', 'mystery-9'].map((id) => usageModel(id).label), ['Opus 5.5', 'Fable 5.2', 'Sonnet 5.5', 'Haiku 5.5', 'Sonnet 3.5', 'mystery-9']);
  assert.deepEqual([0, 950, 1000, 12345, 999999, 176133266, 2400000000].map(compactTokens), ['0', '950', '1.0K', '12.3K', '999.9K', '176.1M', '2.4B']);
  const counts = (n, extra = {}) => ({ input: n, output: n, cacheWrite: n, cacheRead: n, messages: 1, total: 4 * n, ...extra });
  const summary = {
    activatedAt: '2026-11-19T07:36:22.000Z', hasCost: false,
    models: [{ model: 'claude-opus-5-5', today: counts(0), week: counts(1500), all: counts(44033316) }, { model: 'claude-<b>', today: counts(0), week: counts(2), all: counts(2) }],
    totals: { today: counts(0), week: counts(1502), all: counts(44033318) },
  };
  const escapeText = (text) => String(text).replace(/</g, '&lt;');
  const all = usagePanelHtml(summary, 'all', escapeText);
  const cols = ar['usage.cols'];
  assert.ok(all.includes(`<th scope="col">${ar['usage.model']}</th><th scope="col">${cols.input}</th><th scope="col">${cols.output}</th><th scope="col">${cols.cache}</th><th scope="col">${cols.total}</th>`));
  assert.match(all, /<colgroup><col>(<col class="u-num">){4}<\/colgroup>/, 'one column template for the header and the numbers');
  assert.match(all, /<tr class="u-opus"><td><span class="u-model" title="claude-opus-5-5"><span class="u-dot"><\/span><bdi dir="ltr">Opus 5\.5<\/bdi><\/span><\/td><td class="u-n"><bdi dir="ltr" title="44,033,316">44\.0M<\/bdi><\/td>/);
  assert.ok(all.includes(`<bdi dir="ltr" title="${i18n.translate('ar', 'usage.cacheTip', { total: '88,066,632', write: '44,033,316', read: '44,033,316' })}">88.0M</bdi>`), 'cache is write + read, with the split in the tooltip');
  assert.ok(all.includes(`<td class="u-total"><bdi dir="ltr" title="176,133,264">176.1M</bdi><span class="u-share" title="${i18n.translate('ar', 'usage.share', { pct: '100' })}"><i style="width:100.0%">`));
  assert.match(all, new RegExp(quoted(ar['usage.since']).replace('\\{date\\}', '<bdi dir="ltr">\\d\\d/11/2026</bdi>').replace('\\{time\\}', '<bdi dir="ltr">\\d\\d:\\d\\d</bdi>') + '<'));
  assert.ok(all.includes(ar['usage.legend']));
  assert.equal(all.includes('class="en"'), false, 'no monospace text in the notes');
  assert.ok(all.includes(`data-usage-period="all" aria-pressed="true" class="on">${ar['usage.periods'].all}<`));
  assert.match(all, new RegExp(['today', 'week', 'all'].map((key) => quoted(ar['usage.periods'][key])).join('.*'), 's'));
  assert.match(all, /<bdi dir="ltr">&lt;b><\/bdi>/, 'a model name is escaped');
  assert.equal(all.includes('<b>'), false);
  assert.ok(all.includes(`<tr class="u-sum"><td>${ar['usage.sum']}</td><td class="u-n"><bdi dir="ltr" title="44,033,318">`));
  assert.equal(/<tr class="u-sum">.*u-share/.test(all), false, 'the totals row has no share bar');
  assert.equal(/[٠-٩۰-۹]/.test(all), false, 'no Arabic-Indic digits');
  assert.equal(all.includes('$'), false, 'the panel shows tokens only, never dollars');
  assert.ok(usagePanelHtml(summary, 'today', escapeText).includes(ar['usage.empty']));
  assert.match(usagePanelHtml(summary, 'nonsense', escapeText), /data-usage-period="today" aria-pressed="true"/);
  const english = panelIn('en').usagePanelHtml(summary, 'all', escapeText);
  assert.match(english, /<th scope="col">Model<\/th><th scope="col">Input<\/th><th scope="col">Output<\/th><th scope="col">Cache<\/th><th scope="col">Total<\/th>/);
  assert.match(english, /Counting since <bdi dir="ltr">\d\d\/11\/2026<\/bdi>, <bdi dir="ltr">\d\d:\d\d<\/bdi></);
  assert.equal(/[؀-ۿ]/.test(english), false, 'the English panel has no Arabic');
  const tooOld = panelIn('en').usagePanelHtml({ ...summary, tooOld: { have: '2.1.<b>', need: '2.1.287' } }, 'all', escapeText);
  assert.ok(tooOld.includes('<div class="sub usage-note">Nothing new is counted: <bdi dir="ltr">Claude Code 2.1.&lt;b></bdi> does not report tokens, version <bdi dir="ltr">2.1.287</bdi> or later is needed. The totals so far stay.</div>'));
  assert.equal(tooOld.replace(/<div class="sub usage-note">Nothing new.*?<\/div>/, ''), english, 'the line is the only difference');
  const priced = usagePanelHtml({ ...summary, hasCost: true, pricesCheckedOn: '2026-11-19', models: [{ model: 'claude-opus-5-5', today: counts(0), week: counts(1), all: counts(1, { costUsd: 12.5 }) }, summary.models[1]] }, 'all', escapeText);
  assert.equal(/\$|u-cost|costNote/.test(priced), false, 'a priced summary still shows no dollar figure or cost column');
  assert.equal(/[٠-٩۰-۹]/.test(priced), false);
});

test('prices: the built-in list prices, model ids with tags and dates, and a model nobody priced', () => {
  const prices = require('../plugin/monitor/lib/prices');
  const table = prices.resolvePrices();
  // dollars per million tokens in the table, dollars per token in use
  assert.deepEqual(prices.LIST_PRICES_PER_MTOK['claude-opus-5-6'], { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 });
  assert.deepEqual(prices.LIST_PRICES_PER_MTOK['claude-sonnet-5-6'], { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 });
  assert.deepEqual(prices.LIST_PRICES_PER_MTOK['claude-opus-5-5'], { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 });
  assert.deepEqual(prices.LIST_PRICES_PER_MTOK['claude-fable-5-2'], { input: 8, cacheWrite: 10, cacheRead: 0.2, output: 40 });
  assert.deepEqual(prices.LIST_PRICES_PER_MTOK['claude-sonnet-5-5'], { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 });
  assert.deepEqual(prices.LIST_PRICES_PER_MTOK['claude-haiku-5-5'], { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5 });
  for (const [model, entry] of Object.entries(prices.LIST_PRICES_PER_MTOK)) {
    assert.ok(prices.isPrice(entry), model);
    assert.ok(entry.output > entry.input && entry.cacheWrite > entry.input && entry.cacheRead < entry.input, `${model}: read < input < write < output`);
  }
  assert.match(prices.PRICES_CHECKED_ON, /^\d{4}-\d\d-\d\d$/);
  assert.equal(prices.priceFor(table, 'claude-opus-5-5').input, 4 / 1e6);
  for (const id of ['claude-sonnet-5-5[1m]', 'claude-haiku-5-5-20261001', 'claude-opus-4-5-20251101', 'anthropic/claude-opus-5-5']) assert.ok(prices.priceFor(table, id), id);
  for (const id of ['mystery-9', '<synthetic>', 'claude-opus-9', '']) assert.equal(prices.priceFor(table, id), null, `${id}: no price, no guess`);

  const counts = { input: 1e6, output: 1e6, cacheWrite: 1e6, cacheRead: 1e6, messages: 1 };
  const index = { activatedAt: '2026-11-01T00:00:00.000Z', days: { [usage.dayKey(Date.now())]: { 'claude-opus-5-5': counts, 'claude-sonnet-5-5[1m]': counts, 'mystery-9': counts } } };
  const summary = usage.summarizeUsage(index, { prices: table });
  const cost = Object.fromEntries(summary.models.map((row) => [row.model, row.all.costUsd]));
  assert.deepEqual(cost, { 'claude-opus-5-5': 29.2, 'claude-sonnet-5-5[1m]': 14.6, 'mystery-9': undefined });
  assert.deepEqual([summary.totals.all.costUsd, summary.totals.all.costPartial, summary.pricesCheckedOn], [43.8, true, prices.PRICES_CHECKED_ON]);
});

test('usage: a price file that cannot be read is said in one line, with why, and the built-in prices are used', () => {
  for (const [content, why] of [[null, 'there is no file at that path'], ['{ broken', 'it is not valid JSON'], ['[]', 'it does not hold an object of models']]) {
    const s = setup({ usage: { pricesFile: 'prices.json' } });
    if (content !== null) fs.writeFileSync(path.join(s.project.root, 'prices.json'), content);
    s.record([answer('t1:0', s.now - HOUR, { counts: [1234567, 20, 300, 4000] })]);
    const line = `usage.pricesFile could not be read (${why}), so the built-in prices were used`;
    const table = runScript(s.project, 'usage.js', []);
    assert.equal(table.status, 0, table.stderr);
    assert.ok(table.stdout.split('\n').includes(line), table.stdout);
    const json = JSON.parse(runScript(s.project, 'usage.js', ['--json']).stdout);
    assert.deepEqual([json.note, json.totals.all.costUsd], [line, 4.94]);
  }
});

test('usage: the cost note names the prices that were really used', () => {
  const prices = require('../plugin/monitor/lib/prices');
  const one = { input: 1, output: 1, cacheWrite: 1, cacheRead: 1 };
  const counts = { ...one, messages: 1 };
  const noteFor = (models, options) => {
    const index = { days: { [usage.dayKey(Date.now())]: Object.fromEntries(models.map((model) => [model, counts])) } };
    return usage.formatUsage(usage.summarizeUsage(index, { prices: prices.resolvePrices(options) })).split('\n').pop();
  };
  const options = { pricing: { 'my-model': one }, filePrices: { 'file-model': one } };
  assert.match(noteFor(['claude-opus-5-5'], options), /^est\. cost: tokens at Claude API list prices \(checked [\d-]+\), an estimate/);
  assert.match(noteFor(['my-model'], options), /^est\. cost: tokens at the project's own "pricing", an estimate/);
  assert.match(noteFor(['file-model'], options), /^est\. cost: tokens at the prices in usage\.pricesFile, an estimate/);
  assert.match(noteFor(['claude-opus-5-5', 'file-model', 'my-model'], options), /^est\. cost: tokens at Claude API list prices \(checked [\d-]+\), the prices in usage\.pricesFile and the project's own "pricing" \(by model\), an estimate/);
});

test('prices: "pricing" for a base id wins over a dated entry of the price file', () => {
  const prices = require('../plugin/monitor/lib/prices');
  const nine = { input: 9, output: 9, cacheWrite: 9, cacheRead: 9 };
  const table = prices.resolvePrices({ pricing: { 'my-model': { input: 1, output: 1, cacheWrite: 1, cacheRead: 1 } }, filePrices: { 'my-model-20261001': nine, 'other-20261001': nine } });
  assert.equal(prices.priceFor(table, 'my-model-20261001').input, 1 / 1e6);
  assert.equal(prices.priceFor(table, 'other-20261001').input, 9, 'a dated entry the project does not price stays');
});

test('prices: "pricing" in the config replaces or adds a model, false turns the estimate off, a bad entry is refused', () => {
  const prices = require('../plugin/monitor/lib/prices');
  const { loadConfig } = require('../plugin/monitor/lib/config');
  const configOf = (pricing) => { const project = makeProject({ config: pricing === undefined ? {} : { pricing } }); return loadConfig({ cwd: project.root, env: projectEnv(project) }); };
  assert.deepEqual(configOf(undefined).pricing, {});
  const own = { 'claude-opus-5-5': { input: 1, output: 2, cacheWrite: 3, cacheRead: 4 }, 'my-model': { input: 10, output: 10, cacheWrite: 10, cacheRead: 10 } };
  const table = prices.resolvePrices({ pricing: configOf(own).pricing, filePrices: { 'claude-opus-5-5': { input: 9, output: 9, cacheWrite: 9, cacheRead: 9 }, 'file-model': { input: 1, output: 1, cacheWrite: 1, cacheRead: 1 } } });
  assert.equal(prices.priceFor(table, 'claude-opus-5-5').output, 2 / 1e6, '"pricing" wins over the file and the built-in table');
  assert.equal(prices.priceFor(table, 'my-model').input, 10 / 1e6);
  assert.equal(prices.priceFor(table, 'file-model').input, 1, 'the price file is dollars per token');
  assert.equal(prices.priceFor(table, 'claude-sonnet-5-5').input, 2 / 1e6, 'other models keep the list price');
  assert.equal(prices.resolvePrices({ pricing: configOf(false).pricing }), null);
  assert.equal(usage.summarizeUsage({ days: { [usage.dayKey(Date.now())]: { 'claude-opus-5-5': { input: 5, output: 5, cacheWrite: 5, cacheRead: 5, messages: 1 } } } }, { prices: null }).hasCost, false);
  for (const bad of [true, 'cheap', [], { 'claude-opus-5-5': { input: 1 } }, { x: { input: 1, output: 1, cacheWrite: 1, cacheRead: -1 } }, { x: { input: '1', output: 1, cacheWrite: 1, cacheRead: 1 } }]) assert.throws(() => configOf(bad), /"pricing"/, JSON.stringify(bad));
});

test('TASK-676 P3-F11: while the config is broken the writer says that nothing was written, so the counts are sent again', () => {
  const { project, now, filter } = setup();
  fs.writeFileSync(path.join(project.root, '.claude', 'monitor.json'), '{ "name": "x" "port": 1 }');
  assert.equal(filter(JSON.stringify([answer('a', now)])).status, 1);
});
