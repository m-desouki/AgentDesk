// Token usage per model: counted from fake Claude Code transcripts in a throwaway folder (the real ~/.claude is never touched).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const vm = require('vm');
const { spawn } = require('child_process');
const { PLUGIN_DIR, MONITOR_DIR, tmpDir, makeProject, runScript, startScript, projectEnv, readJson, waitFor } = require('./helpers');
const { loadConfig } = require('../plugin/monitor/lib/config');
const usage = require('../plugin/monitor/lib/usage');

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const SECRET = 'the prompt text that must never be stored';

// An assistant line the way Claude Code writes it (only the fields that matter, plus text that must not leak).
const answer = ({ id, model = 'claude-opus-5-5', at, cwd, input = 10, output = 20, cacheWrite = 300, cacheRead = 4000 }) => JSON.stringify({
  type: 'assistant', uuid: `uuid-${id}-${Math.random().toString(36).slice(2)}`, requestId: `req_${id}`, timestamp: new Date(at).toISOString(), cwd, isSidechain: false,
  message: { id: `msg_${id}`, model, role: 'assistant', content: [{ type: 'text', text: SECRET }], usage: { input_tokens: input, output_tokens: output, cache_creation_input_tokens: cacheWrite, cache_read_input_tokens: cacheRead } },
});
const userLine = (cwd, at) => JSON.stringify({ type: 'user', timestamp: new Date(at).toISOString(), cwd, message: { role: 'user', content: `${SECRET} "assistant" "usage"` } });

// A project whose monitor was activated two days ago, and an empty transcripts folder for it.
const setup = (config = {}, { withGit = false } = {}) => {
  const project = makeProject({ config, withGit });
  const projectsDir = tmpDir('agentdesk-transcripts-');
  const loaded = loadConfig({ cwd: project.root, env: projectEnv(project) });
  const now = Date.now();
  const activatedAt = new Date(now - 2 * DAY).toISOString();
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, usage.INDEX_NAME), JSON.stringify({ version: 1, activatedAt, activatedFrom: 'test' }));
  const folder = path.join(projectsDir, usage.encodeProjectPath(project.root));
  const write = (relative, lines, { append = false, newline = true } = {}) => {
    const file = path.join(projectsDir, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    (append ? fs.appendFileSync : fs.writeFileSync)(file, lines.join('\n') + (newline ? '\n' : ''));
    return file;
  };
  const scan = (at = now) => usage.scanUsage(loaded, { projectsDir, now: at });
  const totals = (at = now) => Object.fromEntries(usage.summarizeUsage(scan(at), { now: at }).models.map((row) => [row.model, row.all]));
  return { project, projectsDir, config: loaded, now, activatedAt, folder, name: path.basename(folder), write, scan, totals };
};

test('usage: every answer is counted once per model: repeated lines, copies in other files and subagents included', () => {
  const s = setup();
  const cwd = s.project.root;
  const at = s.now - HOUR;
  s.write(`${s.name}/session-1.jsonl`, [
    userLine(cwd, at),
    answer({ id: 'a', at, cwd }), answer({ id: 'a', at, cwd }), answer({ id: 'a', at, cwd }), // one answer, three content blocks
    answer({ id: 'b', at, cwd, model: 'claude-sonnet-5-5', input: 1, output: 2, cacheWrite: 3, cacheRead: 4 }),
    answer({ id: 'old', at: Date.parse(s.activatedAt) - HOUR, cwd, input: 999999 }), // before the monitor was activated
    answer({ id: 'local', at, cwd, model: '<synthetic>', input: 0, output: 0, cacheWrite: 0, cacheRead: 0 }),
    'not json at all "assistant" "usage"',
  ]);
  s.write(`${s.name}/session-1/subagents/agent-x.jsonl`, [answer({ id: 'c', at, cwd: path.join(cwd, 'worktrees', 'TASK-1'), model: 'claude-fable-5-2' })]);
  s.write(`${s.name}/session-2.jsonl`, [answer({ id: 'a', at, cwd }), answer({ id: 'd', at, cwd })]); // a resumed session copies «a»
  s.write(`${s.name}/session-1/tool-results/big.jsonl`, [answer({ id: 'not-a-transcript', at, cwd, input: 5000 })]);

  const totals = s.totals();
  assert.deepEqual(totals['claude-opus-5-5'], { input: 20, output: 40, cacheWrite: 600, cacheRead: 8000, messages: 2, total: 8660 });
  assert.deepEqual(totals['claude-sonnet-5-5'], { input: 1, output: 2, cacheWrite: 3, cacheRead: 4, messages: 1, total: 10 });
  assert.equal(totals['claude-fable-5-2'].messages, 1);
  assert.deepEqual(Object.keys(totals).sort(), ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5']);
  assert.deepEqual(s.totals(), totals, 'a second scan with nothing new changes nothing');
});

test('usage: sessions opened in a sub-folder or a worktree count; a look-alike folder of another project does not', () => {
  const s = setup();
  const at = s.now - HOUR;
  const worktree = path.join(s.project.root, 'worktrees', 'TASK-7');
  s.write(`${usage.encodeProjectPath(worktree)}/w.jsonl`, [answer({ id: 'w', at, cwd: worktree })]);
  // "<root>-other" and "<root>/other" get the same folder name: only the working directory inside the lines tells them apart
  s.write(`${s.name}-other/s.jsonl`, [answer({ id: 'x', at, cwd: `${s.project.root}-other`, input: 777 })]);
  s.write(`${s.name}-other/t.jsonl`, [answer({ id: 'y', at, cwd: path.join(s.project.root, 'other') })]);
  s.write(`unrelated-project/u.jsonl`, [answer({ id: 'z', at, cwd: '/somewhere/else', input: 555 })]);
  assert.deepEqual(s.totals()['claude-opus-5-5'].messages, 2);
  assert.equal(s.totals()['claude-opus-5-5'].input, 20);
});

test('usage: scans are incremental: only new bytes are read, a half-written last line waits, and counts survive a deleted transcript', () => {
  const s = setup();
  const cwd = s.project.root;
  const at = s.now - HOUR;
  const file = s.write(`${s.name}/live.jsonl`, [answer({ id: 'a', at, cwd })]);
  assert.equal(s.totals()['claude-opus-5-5'].messages, 1);
  const whole = answer({ id: 'b', at, cwd });
  s.write(`${s.name}/live.jsonl`, [whole.slice(0, 40)], { append: true, newline: false });
  assert.equal(s.totals()['claude-opus-5-5'].messages, 1, 'a line still being written is not read');
  s.write(`${s.name}/live.jsonl`, [whole.slice(40), answer({ id: 'c', at, cwd })], { append: true });
  assert.equal(s.totals()['claude-opus-5-5'].messages, 3);
  const index = readJson(path.join(s.project.stateDir, usage.INDEX_NAME));
  assert.equal(index.files[path.join(s.name, 'live.jsonl')].offset, fs.statSync(file).size);

  // a transcript written only before the activation is never opened, and leaves no record
  const oldFile = s.write(`${s.name}/old.jsonl`, [answer({ id: 'o', at: Date.parse(s.activatedAt) - DAY, cwd })]);
  const before = new Date(Date.parse(s.activatedAt) - DAY);
  fs.utimesSync(oldFile, before, before);
  s.scan();
  assert.equal(readJson(path.join(s.project.stateDir, usage.INDEX_NAME)).files[path.join(s.name, 'old.jsonl')], undefined);

  fs.rmSync(file);
  assert.equal(s.totals()['claude-opus-5-5'].messages, 3, 'Claude Code deleting an old transcript does not lose its counts');
  assert.deepEqual(Object.keys(readJson(path.join(s.project.stateDir, usage.INDEX_NAME)).files), []);
  // the same transcript restored (new file, same answers): still counted once
  s.write(`${s.name}/live.jsonl`, [answer({ id: 'a', at, cwd }), whole, answer({ id: 'c', at, cwd }), answer({ id: 'e', at, cwd })]);
  assert.equal(s.totals()['claude-opus-5-5'].messages, 4);
});

test('usage: a scan that died after writing ids but before its index is read again without counting twice or losing answers', () => {
  const s = setup();
  const cwd = s.project.root;
  s.write(`${s.name}/a.jsonl`, [answer({ id: 'a', at: s.now - HOUR, cwd })]);
  s.scan();
  // the leftovers of a scan that never finished: ids appended, index (offsets, counts, seenBytes) not written
  fs.appendFileSync(path.join(s.project.stateDir, usage.SEEN_NAME), 'msg_b\n');
  s.write(`${s.name}/a.jsonl`, [answer({ id: 'b', at: s.now - HOUR, cwd })], { append: true });
  assert.equal(s.totals()['claude-opus-5-5'].messages, 2);
  assert.equal(fs.readFileSync(path.join(s.project.stateDir, usage.SEEN_NAME), 'utf8'), 'msg_a\nmsg_b\n');
});

test('usage: only counts are stored, never transcript text', () => {
  const s = setup();
  s.write(`${s.name}/a.jsonl`, [userLine(s.project.root, s.now), answer({ id: 'a', at: s.now - HOUR, cwd: s.project.root })]);
  s.scan();
  const stored = fs.readdirSync(s.project.stateDir).filter((name) => fs.statSync(path.join(s.project.stateDir, name)).isFile());
  assert.deepEqual(stored.sort(), [usage.SEEN_NAME, usage.INDEX_NAME].sort());
  for (const name of stored) assert.equal(fs.readFileSync(path.join(s.project.stateDir, name), 'utf8').includes('prompt text'), false, name);
});

test('usage: the activation time is found once (config file or run folder, whichever is older) and then kept', () => {
  const project = makeProject();
  const config = loadConfig({ cwd: project.root, env: projectEnv(project) });
  const projectsDir = tmpDir('agentdesk-transcripts-');
  const configBirth = fs.statSync(config.file).birthtimeMs;
  const found = usage.detectActivation(config);
  assert.ok(Math.abs(Date.parse(found.at) - configBirth) < 2000, `${found.at} is the config file's creation time`);
  assert.match(found.source, /config file/);
  assert.match(usage.detectActivation({ file: path.join(project.root, 'missing.json'), stateDir: path.join(project.root, 'missing') }, 5000).source, /first usage scan/);

  const first = usage.scanUsage(config, { projectsDir });
  assert.equal(first.activatedAt, found.at);
  const later = usage.scanUsage(config, { projectsDir, now: Date.now() + 3 * DAY });
  assert.equal(later.activatedAt, first.activatedAt);
  usage.resetUsage(config);
  assert.equal(usage.readIndex(config.stateDir).activatedAt, first.activatedAt, 'a reset counts again but keeps the activation time');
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

test('usage: `agentdesk usage` and the monitor_usage tool print the same numbers; "usage.enabled": false turns it off', async () => {
  const s = setup();
  s.write(`${s.name}/a.jsonl`, [answer({ id: 'a', at: s.now - HOUR, cwd: s.project.root, input: 1234567 })]);
  const env = { MONITOR_TRANSCRIPTS_DIR: s.projectsDir };
  const table = runScript(s.project, path.join(PLUGIN_DIR, 'bin', 'agentdesk'), ['usage'], { env });
  assert.equal(table.status, 0, table.stderr);
  assert.match(table.stdout, /claude-opus-5-5\s+1,234,567\s+20\s+300\s+4,000\s+1,238,887\s+\$4\.94\n/, 'tokens, then the cost at list prices');
  assert.match(table.stdout, /est\. cost: tokens at Claude API list prices \(checked \d{4}-\d\d-\d\d\), an estimate\. It is not your bill/);
  const json = JSON.parse(runScript(s.project, 'usage.js', ['--json', '--no-scan'], { env }).stdout);
  assert.equal(json.project, 'temp');
  assert.equal(json.models[0].all.total, 1238887);
  assert.deepEqual([json.models[0].all.costUsd, json.totals.all.costUsd, json.hasCost], [4.94, 4.94, true]);
  assert.match(json.costNote, /not your bill/);
  assert.match(json.pricesCheckedOn, /^\d{4}-\d\d-\d\d$/);
  const tool = await callTool(s.project, 'monitor_usage', {}, env);
  assert.equal(tool.result.isError, undefined);
  assert.deepEqual(JSON.parse(tool.result.content[0].text).models, json.models);
  assert.equal(runScript(s.project, 'usage.js', ['--scan'], { env }).stdout, '');
  assert.equal(runScript(s.project, 'usage.js', ['--everything'], { env }).status, 1);

  const reset = JSON.parse(runScript(s.project, 'usage.js', ['--reset', '--json'], { env }).stdout);
  assert.equal(reset.models[0].all.messages, 1, 'a reset counts the same transcripts again, once');
  assert.equal(reset.activatedAt, s.activatedAt);

  const off = setup({ usage: { enabled: false } });
  const refused = runScript(off.project, 'usage.js', [], { env: { MONITOR_TRANSCRIPTS_DIR: off.projectsDir } });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /turned off/);
});

const freePort = () => new Promise((resolve) => { const server = net.createServer(); server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); }); });

test('usage: the server counts by itself and puts the summary in the page state', async (t) => {
  const port = await freePort();
  const s = setup({ port }, { withGit: true }); // the server builds its state from a git repo
  s.write(`${s.name}/a.jsonl`, [answer({ id: 'a', at: s.now, cwd: s.project.root })]);
  const server = startScript(s.project, 'server.js', [], { env: { MONITOR_TRANSCRIPTS_DIR: s.projectsDir } });
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const state = await waitFor(async () => {
    try { const body = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json(); return body.usage && body.usage.models.length ? body : null; } catch { return null; }
  }, { what: 'the usage summary in /api/state', timeoutMs: 20000, everyMs: 200 });
  assert.equal(state.usage.activatedAt, s.activatedAt);
  assert.deepEqual(state.usage.models.map((row) => [row.model, row.today.total, row.all.messages]), [['claude-opus-5-5', 4330, 1]]);
  assert.equal(JSON.stringify(state).includes('prompt text'), false);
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
