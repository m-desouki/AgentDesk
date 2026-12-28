// The server's runs of the janitor (lib/janitor-runs.js, TASK-534): a run after an agent row ends, a failure recorded and exposed,
// never two at once, the off switch, and ASK rows as decision cards. The only processes touched are the ones these tests start.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { execFileSync } = require('child_process');
const { makeProject, needsBacklogCli, runScript, startScript, tmpDir, readJson, sleep, waitFor, MONITOR_DIR } = require('./helpers');
const { forScript } = require('./support/for-script');
const { createJanitorRuns, resultOf } = require('../plugin/monitor/lib/janitor-runs');
const { decisionFacts } = require('../plugin/monitor/lib/decisions');
const gateLock = require('../plugin/monitor/lib/gate-lock');
const { loadConfig } = require('../plugin/monitor/lib/config');
const { inspectPids } = require('../plugin/monitor/lib/file-lock');

const psWorks = inspectPids([process.pid]).has(process.pid);
const skip = !psWorks && 'ps is blocked here (sandbox)';
// the janitor ends no process on Windows (stopRefusal in lib/platform/windows.js)
const skipStop = skip || (process.platform === 'win32' && 'the janitor stops nothing on Windows');
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
const runLines = (stateDir) => lines(path.join(stateDir, 'janitor.jsonl')).map((line) => JSON.parse(line)).filter((row) => row.run);
const configOf = (project) => loadConfig({ cwd: project.root, env: {} });
const script = (name, text) => { const file = path.join(tmpDir('agentdesk-runs-'), name); fs.writeFileSync(file, text); return file; };
// The line travels as base64: no value is spliced into the script's source as text.
const report = (value) => `process.stdout.write(Buffer.from('${Buffer.from(`janitor-report ${forScript(value)}\n`).toString('base64')}', 'base64'));`;
const quiet = (t) => t.mock.method(console, 'error', () => {});

// A project with a dangling symlink in its worktrees folder: the one leftover a round always removes, whatever its age.
const withLeftover = (config = {}) => {
  const project = makeProject({ withGit: true, config });
  fs.mkdirSync(path.join(project.root, 'worktrees'), { recursive: true });
  const link = path.join(project.root, 'worktrees', 'TASK-9');
  fs.symlinkSync(path.join(project.root, 'nowhere'), link);
  fs.mkdirSync(project.stateDir, { recursive: true });
  return { project, isThere: () => fs.lstatSync(link, { throwIfNoEntry: false }) !== undefined };
};

test('a result is ok, failed or refused', () => {
  assert.equal(resultOf([]), 'ok');
  assert.equal(resultOf(['failed chrome 12: boom']), 'failed');
  for (const why of ['ps gave no answer', 'refused: a git worktree', 'kill EPERM', 'lsof is not installed']) assert.equal(resultOf([why]), 'refused', why);
});

test('runs never overlap, and what asks during a run gets one more', async (t) => {
  const project = makeProject();
  const marks = path.join(project.root, 'marks');
  const fake = script('janitor.js', `const fs = require('fs'); const file = ${forScript(marks)}; fs.appendFileSync(file, 'begin\\n'); setTimeout(() => { fs.appendFileSync(file, 'end\\n'); ${report({ result: 'ok', reason: '', asks: [] })} }, 200);`);
  fs.mkdirSync(project.stateDir, { recursive: true });
  const runs = createJanitorRuns({ config: configOf(project), stateDir: project.stateDir, script: fake });
  const first = runs.trigger('agent-ended');
  runs.trigger('timer');
  runs.trigger('agent-ended');
  assert.equal(runs.status().running, true);
  await first;
  assert.deepEqual(lines(marks), ['begin', 'end', 'begin', 'end']);
  assert.equal(runs.status().running, false);
  assert.equal(runLines(project.stateDir).length, 2);
  quiet(t);
});

test('a failed and a refused run are recorded and exposed, the last good one stays, and a restart knows them', async (t) => {
  quiet(t);
  const project = makeProject();
  fs.mkdirSync(project.stateDir, { recursive: true });
  const config = configOf(project);
  const run = async (body) => {
    const runs = createJanitorRuns({ config, stateDir: project.stateDir, script: script('janitor.js', body) });
    await runs.trigger('timer');
    return runs.status();
  };
  const good = await run(report({ result: 'ok', reason: '', asks: [] }));
  assert.equal(good.last.result, 'ok');
  const crashed = await run("throw new Error('boom');");
  assert.equal(crashed.last.result, 'failed');
  assert.equal(crashed.lastOkAt, good.lastOkAt);
  const refused = await run("console.error('janitor: ps gave no answer'); process.exit(1);");
  assert.equal(refused.last.result, 'refused');
  assert.match(refused.last.reason, /ps gave no answer/);
  assert.deepEqual(runLines(project.stateDir).map((row) => row.run), ['ok', 'failed', 'refused']);
  const restarted = createJanitorRuns({ config, stateDir: project.stateDir }).status();
  assert.equal(restarted.last.result, 'refused');
  assert.equal(restarted.lastOkAt, good.lastOkAt);
});

test('only a row that ends after the first look starts a run, and the timer starts one too', async () => {
  const project = makeProject();
  fs.mkdirSync(project.stateDir, { recursive: true });
  const fake = script('janitor.js', report({ result: 'ok', reason: '', asks: [] }));
  const runs = createJanitorRuns({ config: configOf(project), stateDir: project.stateDir, script: fake });
  const old = { status: 'done', endedAt: '2026-01-01T00:00:00.000Z' };
  runs.see({ a: old, b: { status: 'working' } });
  assert.equal(runs.status().running, false);
  runs.see({ a: old, b: { status: 'working' } });
  assert.equal(runs.status().running, false);
  runs.see({ a: old, b: { status: 'stopped', endedAt: '2026-01-02T00:00:00.000Z' } });
  assert.equal(runs.status().running, true);
  assert.equal(runs.status().lastAgentEndedAt, '2026-01-02T00:00:00.000Z');
  await waitFor(() => !runs.status().running, { what: 'the run to end' });
  const timed = createJanitorRuns({ config: configOf(project), stateDir: project.stateDir, script: fake, everyMs: 50 });
  timed.start();
  // the timer does not keep a process alive by itself
  await waitFor(async () => { await sleep(20); return timed.status().last?.trigger === 'timer'; }, { what: 'the timed run' });
  await timed.stop();
});

test('janitor.auto false or janitor.enabled false: no run of the server’s own; anything but true or false is an error', () => {
  for (const janitor of [{ auto: false }, { enabled: false }]) {
    const project = makeProject({ config: { janitor } });
    const runs = createJanitorRuns({ config: configOf(project), stateDir: project.stateDir });
    assert.equal(runs.trigger('timer'), null);
    runs.see({});
    runs.see({ a: { status: 'done' } });
    assert.equal(runs.status().on, false);
    assert.equal(runs.status().running, false);
  }
  assert.equal(configOf(makeProject()).janitor.auto, true);
  assert.throws(() => configOf(makeProject({ config: { janitor: { auto: 'no' } } })), /janitor\.auto must be true or false/);
});

test('one --apply round at a time: with the lock held a run closes nothing and says refused', { skip: skipStop }, () => {
  const { project, isThere } = withLeftover();
  const dir = path.join(project.stateDir, 'run');
  assert.ok(gateLock.acquire('janitor-round', { dir }).ok);
  const env = { AGENTDESK_JANITOR_LOCK_WAIT_S: '0' };
  const refused = runScript(project, 'janitor.js', ['--apply', '--report'], { env });
  assert.equal(refused.status, 0, refused.stderr);
  assert.match(refused.stdout, /another run is at work/);
  assert.match(refused.stdout, /janitor-report \{"result":"refused"/);
  assert.ok(isThere());
  gateLock.release('janitor-round', { dir });
  const ran = runScript(project, 'janitor.js', ['--apply', '--report'], { env });
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stdout, /janitor-report \{"result":"ok"/);
  assert.equal(isThere(), false);
  assert.ok(!fs.existsSync(path.join(dir, 'janitor-round.lock')));
});

test('the server runs the janitor when a row ends and says the result in /api/state', { skip: skipStop }, async (t) => {
  const port = await freePort();
  const { project, isThere } = withLeftover({ port, net: false, openInBrowser: false });
  const agents = path.join(project.stateDir, 'agents.json');
  const startedAt = new Date().toISOString();
  const row = { id: 'r-1', status: 'working', startedAt, updatedAt: startedAt };
  fs.writeFileSync(agents, JSON.stringify({ 'r-1': row }));
  const server = startScript(project, 'server.js', [], { env: { AGENTDESK_JANITOR_AUTO: '', AGENTDESK_JANITOR_LOCK_WAIT_S: '0' } });
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const state = async () => { try { const res = await fetch(`http://127.0.0.1:${port}/api/state`); return res.ok ? await res.json() : null; } catch { return null; } };
  const first = await waitFor(state, { what: `the server ${server.errors()}`, timeoutMs: 20000 });
  assert.equal(first.janitorRuns.on, true);
  assert.equal(first.janitorRuns.last, null);
  assert.ok(isThere());

  const end = (id, at) => fs.writeFileSync(agents, JSON.stringify({ ...readJson(agents), [id]: { ...row, id, status: 'done', endedAt: at, updatedAt: at } }));
  const endedAt = new Date().toISOString();
  end('r-1', endedAt);
  const ran = await waitFor(async () => { const s = await state(); return s?.janitorRuns.last && s; }, { what: 'the run', timeoutMs: 60000 });
  assert.equal(ran.janitorRuns.last.result, 'ok', JSON.stringify(ran.janitorRuns));
  assert.equal(ran.janitorRuns.last.trigger, 'agent-ended');
  assert.equal(ran.janitorRuns.lastAgentEndedAt, endedAt);
  assert.equal(isThere(), false);
  assert.equal(runLines(project.stateDir).length, 1);

  // a run that cannot work is recorded and exposed
  assert.ok(gateLock.acquire('janitor-round', { dir: path.join(project.stateDir, 'run') }).ok);
  end('r-2', new Date().toISOString());
  const failed = await waitFor(async () => { const s = await state(); return s?.janitorRuns.last.result !== 'ok' && s; }, { what: 'the refused run', timeoutMs: 60000 });
  assert.equal(failed.janitorRuns.last.result, 'refused');
  assert.equal(failed.janitorRuns.lastOkAt, ran.janitorRuns.lastOkAt);
  assert.deepEqual(runLines(project.stateDir).map((line) => line.run), ['ok', 'refused']);
});

const asking = (asks, result = 'ok') => script('janitor.js', report({ result, reason: result === 'ok' ? '' : 'x', asks }));
const ask = { key: 'worktree:TASK-7', kind: 'worktree', name: 'TASK-7', why: '2 unmerged commit(s)' };

test('an ASK row gets one card, and again only after a good run without it', async (t) => {
  quiet(t);
  const project = makeProject();
  fs.mkdirSync(project.stateDir, { recursive: true });
  const made = path.join(project.root, 'made');
  const cardScript = script('card.js', `require('fs').appendFileSync(${JSON.stringify(made)}, process.argv[3] + '\\n'); console.log('decision-1');`);
  const config = configOf(project);
  const run = (asks, result) => createJanitorRuns({ config, stateDir: project.stateDir, script: asking(asks, result), cardScript }).trigger('timer');
  await run([ask]);
  await run([ask]);
  await run([], 'failed'); // saw too little to forget
  await run([ask]);
  assert.equal(lines(made).length, 1);
  await run([]);
  await run([ask]);
  assert.equal(lines(made).length, 2);
});

const BACKLOG = { 'backlog/config.yml': 'project_name: "temp"\nstatuses: ["To Do", "In Progress", "Done"]\nauto_commit: false\ncheck_active_branches: false\nremote_operations: false\n' };
// A project with a real backlog, one run at a time with the real card.js.
const withBacklog = (language) => {
  const project = makeProject({ config: { language }, files: BACKLOG });
  fs.mkdirSync(project.stateDir, { recursive: true });
  const config = configOf(project);
  // each run is `minutes` after the one before it
  let clock = Date.parse('2026-12-01T00:00:00.000Z');
  const run = (asks, result, minutes = 10) => {
    clock += minutes * 60 * 1000;
    return createJanitorRuns({ config, stateDir: project.stateDir, script: asking(asks, result), cardScript: path.join(MONITOR_DIR, 'card.js'), now: () => clock }).trigger('timer');
  };
  const ledger = () => readJson(path.join(project.stateDir, 'janitor-cards.json'));
  const decisions = () => { try { return fs.readdirSync(path.join(project.root, 'backlog', 'decisions')); } catch { return []; } };
  const statusOf = (id) => decisionFacts(config.backlogDir, id).status;
  return { project, run, ledger, decisions, statusOf };
};
const service = (id, why) => ({ key: `service:next-dev:${id}`, kind: 'service', name: 'next-dev', id: String(id), why });

test('a service ASK is carded once good runs 10 minutes apart ask about it, a worktree at once; a card is superseded when its ASK goes', needsBacklogCli(), async (t) => {
  quiet(t);
  const { run, ledger, decisions, statusOf } = withBacklog('en');
  const passing = [
    service(1, 'no task id, but 2 agents are working (a, b): it may be theirs'),
    service(2, 'up >30 min while an agent mentions it'),
    service(3, 'agent r-1 (failed) mentions it'),
    service(4, 'agent r-2 is stopped, not done'),
  ];
  await run(passing);
  assert.deepEqual(decisions(), [], 'no card on first sight');
  await run(passing, 'failed');
  assert.deepEqual(decisions(), [], 'a run that did not go well is not one of the two');
  await run([]);
  await run([passing[0]]);
  assert.deepEqual(decisions(), [], 'gone in between: counted from the start again');
  await run([passing[0]], 'ok', 0);
  await run([passing[0]], 'ok', 9);
  assert.deepEqual(decisions(), [], 'good runs less than 10 minutes apart');
  await run([passing[0], ask], 'ok', 1);
  assert.equal(decisions().length, 2);
  const ids = [passing[0].key, ask.key].map((key) => ledger().cards[key].card);
  await run([], 'failed');
  assert.deepEqual(ids.map(statusOf), ['proposed', 'proposed']);
  await run([]);
  assert.deepEqual(ids.map(statusOf), ['superseded', 'superseded']);
  assert.deepEqual(ledger().cards, {});
});

test('a card the owner answered keeps the answer when its ASK goes', needsBacklogCli(), async () => {
  const { project, run, ledger, statusOf } = withBacklog('en');
  await run([ask]);
  const id = ledger().cards[ask.key].card;
  execFileSync('backlog', ['decision', 'edit', id, '-s', 'accepted'], { cwd: project.root, stdio: 'ignore' });
  await run([]);
  assert.equal(statusOf(id), 'accepted');
});

test('a config named by a relative path does not send the card elsewhere', needsBacklogCli(), async (t) => {
  const before = process.env.MONITOR_CONFIG;
  t.after(() => { if (before === undefined) delete process.env.MONITOR_CONFIG; else process.env.MONITOR_CONFIG = before; });
  const { run, ledger } = withBacklog('en');
  process.env.MONITOR_CONFIG = 'test/fixture-project/.claude/monitor.json';
  await run([ask]);
  assert.match(String(ledger().cards[ask.key]?.card), /^decision-\d+$/, JSON.stringify(ledger()));
});

test('the card for an ASK row is one card.js accepts, in both languages', needsBacklogCli(), async () => {
  for (const language of ['ar', 'en']) {
    const { project, run, ledger } = withBacklog(language);
    const one = service(12, 'its starter is gone');
    await run([ask, one]);
    await run([ask, one]);
    const ids = [ask.key, one.key].map((key) => ledger().cards[key]?.card);
    for (const id of ids) assert.match(String(id), /^decision-\d+$/, JSON.stringify(ledger()));
    assert.equal(readJson(path.join(project.stateDir, 'details.json'))[ids[0]].options.length, 2);
  }
});
