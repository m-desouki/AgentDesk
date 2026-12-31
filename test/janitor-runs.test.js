// The server's runs of the janitor (lib/janitor-runs.js, TASK-534): a run after an agent row ends, a failure recorded and exposed,
// never two at once, the off switch, and ASK rows as decision cards. The only processes touched are the ones these tests start.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { makeProject, needsBacklogCli, runScript, startScript, tmpDir, readJson, sleep, waitFor, MONITOR_DIR, freshPort } = require('./helpers');
const { forScript } = require('./support/for-script');
const { createJanitorRuns, cardFor, resultOf } = require('../plugin/monitor/lib/janitor-runs');
const i18n = require('../plugin/monitor/lib/i18n-safe');
const { decisionFacts } = require('../plugin/monitor/lib/decisions');
const gateLock = require('../plugin/monitor/lib/gate-lock');
const { loadConfig } = require('../plugin/monitor/lib/config');
const { inspectPids } = require('../plugin/monitor/lib/file-lock');

const psWorks = inspectPids([process.pid]).has(process.pid);
const skip = !psWorks && 'ps is blocked here (sandbox)';
// the janitor ends no process on Windows (stopRefusal in lib/platform/windows.js)
const skipStop = skip || (process.platform === 'win32' && 'the janitor stops nothing on Windows');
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
  const port = freshPort();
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
const ask = { key: 'worktree:TASK-7', kind: 'worktree', name: 'TASK-7', why: '2 unmerged commit(s)', blockers: ['unmerged'] };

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
  assert.equal(decisions().length, 1, 'what one run asks goes on one card (TASK-667)');
  const ids = [passing[0].key, ask.key].map((key) => ledger().cards[key].card);
  assert.equal(ids[0], ids[1]);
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
  const before = process.env.MONITOR_CONFIG, beforeNew = process.env.AGENTDESK_CONFIG;
  t.after(() => { if (before === undefined) delete process.env.MONITOR_CONFIG; else process.env.MONITOR_CONFIG = before; if (beforeNew !== undefined) process.env.AGENTDESK_CONFIG = beforeNew; });
  delete process.env.AGENTDESK_CONFIG; // it beats MONITOR_CONFIG (TASK-599)
  const { run, ledger } = withBacklog('en');
  process.env.MONITOR_CONFIG = 'test/fixture-project/.claude/monitor.json';
  await run([ask]);
  assert.match(String(ledger().cards[ask.key]?.card), /^decision-\d+$/, JSON.stringify(ledger()));
});

test('the card for an ASK row is one card.js accepts, in both languages', needsBacklogCli(), async () => {
  for (const language of ['ar', 'en']) {
    const { project, run, ledger } = withBacklog(language);
    const one = service(12, 'its starter is gone');
    await run([one]); // a service is carded on its second good run, 10 minutes on
    await run([ask, one]);
    const ids = [ask.key, one.key].map((key) => ledger().cards[key]?.card);
    for (const id of ids) assert.match(String(id), /^decision-\d+$/, JSON.stringify(ledger()));
    assert.equal(ids[0], ids[1], 'one card for both');
    assert.equal(readJson(path.join(project.stateDir, 'details.json'))[ids[0]].options.length, 3, 'look first, remove the folders, keep them');
    await run([ask]); // the service went: the card still holds the worktree
    await run([]);
    const single = await (async () => { await run([{ ...ask, key: 'worktree:TASK-8', name: 'TASK-8' }]); return ledger().cards['worktree:TASK-8'].card; })();
    assert.match(String(single), /^decision-\d+$/);
    assert.equal(readJson(path.join(project.stateDir, 'details.json'))[single].options.length, 3);
  }
});

// TASK-691 (decision-449): a card of seven worktrees with 21 to 223 unmerged commits each called them leftovers and recommended
// cleaning them up. Work main does not have: look first, no word of leftovers, and the folder goes while the branch stays.
test('TASK-691: a card with unmerged, changed or ignored work recommends a look, never a clean-up', () => {
  const wt = (name, blockers) => ({ key: `worktree:${name}`, kind: 'worktree', name, why: blockers.join(', '), blockers });
  const svc = { key: 'service:chrome:9', kind: 'service', name: 'chrome', id: '9', why: 'its driver is gone' };
  for (const language of ['ar', 'en']) {
    const t = (key) => i18n.translate(language, `server.janitor.${key}`);
    for (const kind of ['unmerged', 'changed', 'ignored']) {
      const card = cardFor([wt('task-220', [kind, 'noTask']), wt('release-old', ['noTask']), svc], language);
      assert.deepEqual(card.options.map((o) => o.label), [t('card.many.inspect'), t('card.many.remove'), t('card.many.keep')], `${language} ${kind}`);
      assert.equal(card.recommend, t('card.many.recommendInspect'));
      assert.doesNotMatch(`${card.title} ${card.recommend}`, language === 'ar' ? /بقايا|تنظيف/ : /leftover|clean/i);
      assert.match(card.options[1].effect, language === 'ar' ? /يزال مجلد كل worktree ويبقى فرعه/ : /folder goes and its branch stays/);
      assert.match(card.options[2].effect, /git worktree lock/);
      const one = cardFor([wt('task-220', [kind])], language);
      assert.deepEqual(one.options.map((o) => o.label), [t('card.worktree.inspect'), t('card.worktree.remove'), t('card.worktree.keep')]);
      assert.equal(one.recommend, t('card.worktree.recommendInspect'));
      assert.match(one.options[1].effect, language === 'ar' ? /يزال المجلد ويبقى الفرع/ : /folder goes and the branch stays/);
      // its title is that of the card without reasons: a card whose id was not read is found again by its title
      assert.equal(one.title, cardFor([{ key: 'worktree:task-220', kind: 'worktree', name: 'task-220', why: '' }], language).title);
    }
    // on no branch (detached): removing the folder leaves no branch, and the card does not say it does
    const branchWords = language === 'ar' ? /ويبقى الفرع/ : /the branch stays/;
    const lone = cardFor([wt('scratch', ['unmerged', 'detached'])], language);
    assert.equal(lone.options[1].effect, t('card.worktree.removeEffectDetached'));
    assert.doesNotMatch(lone.options[1].effect, branchWords);
    assert.match(lone.options[1].effect, language === 'ar' ? /ينشئ المنسق فرعا/ : /makes a branch/);
    assert.equal(cardFor([wt('scratch', ['detached', 'noTask'])], language).options[0].effect, t('card.worktree.finishEffectDetached'));
    assert.equal(cardFor([wt('scratch', ['unmerged', 'detached']), wt('task-220', ['unmerged'])], language).options[1].effect, t('card.many.removeEffectDetached'));
    assert.equal(cardFor([wt('scratch', ['detached']), svc], language).options[0].effect, t('card.many.cleanEffectDetached'));
    assert.equal(cardFor([wt('task-220', ['unmerged']), svc], language).options[1].effect, t('card.many.removeEffect'), 'on a branch: the usual words');
    // nothing kept in them (only no task id in the name, or only services): the clean-up card as before
    const plain = cardFor([wt('release-old', ['noTask', 'detached']), svc], language);
    assert.deepEqual(plain.options.map((o) => o.label), [t('card.many.clean'), t('card.many.keep')]);
    assert.equal(plain.recommend, t('card.many.recommend'));
    assert.equal(cardFor([wt('release-old', ['noTask'])], language).recommend, t('card.worktree.recommend'));
    assert.equal(cardFor([svc], language).recommend, t('card.service.recommend'));
  }
});

// TASK-667: the night of 2026-12-30 made 14 cards, one per worktree, and two for the same one.
const worktreeAsk = (name, why = 'needs a look') => ({ key: `worktree:${name}`, kind: 'worktree', name, why });

test('TASK-667: the ASK rows of one run go on one card that names each, and the card stays while any of them is asked', needsBacklogCli(), async (t) => {
  quiet(t);
  const { project, run, ledger, decisions, statusOf } = withBacklog('en');
  const three = ['task-620', 'task-621', 'credit-TASK-624-b47d12bf'].map((name) => worktreeAsk(name));
  await run(three);
  assert.equal(decisions().length, 1);
  const id = ledger().cards[three[0].key].card;
  assert.match(String(id), /^decision-\d+$/);
  assert.deepEqual(three.map((one) => ledger().cards[one.key].card), [id, id, id]);
  const details = readJson(path.join(project.stateDir, 'details.json'))[id];
  for (const one of three) assert.ok(details.summary.includes(one.name), `${one.name} in ${details.summary}`);
  assert.equal(details.options.length, 3, 'a row without its reasons counts as holding work: look first');
  const title = decisions()[0];
  assert.match(title, /3/);
  // the same rows again: nothing new
  await run(three);
  assert.equal(decisions().length, 1);
  // one of them is gone (removed by itself): the card stays open for the other two, and nothing new is made
  await run(three.slice(1));
  assert.equal(statusOf(id), 'proposed');
  assert.equal(ledger().cards[three[0].key], undefined);
  assert.equal(decisions().length, 1);
  // a new row while that card is open: no second card (one open janitor card at a time)
  const late = worktreeAsk('task-633', '2 commits not in main');
  await run([...three.slice(1), late]);
  assert.equal(decisions().length, 1);
  assert.equal(ledger().cards[late.key], undefined);
  // the first card's rows are gone: it is superseded, and the waiting row gets its card in the same run
  await run([late]);
  assert.equal(statusOf(id), 'superseded');
  assert.equal(decisions().length, 2);
  const other = ledger().cards[late.key].card;
  assert.notEqual(other, id);
  await run([]);
  assert.equal(statusOf(other), 'superseded');
  assert.deepEqual(ledger().cards, {});
});

test('TASK-667: a card that was made but whose id the janitor did not learn is found again, never made twice', needsBacklogCli(), async (t) => {
  quiet(t);
  const { project, ledger, decisions } = withBacklog('en');
  const config = configOf(project);
  let clock = Date.parse('2026-12-01T00:00:00.000Z');
  const run = (asks, cardScript) => { clock += 10 * 60 * 1000; return createJanitorRuns({ config, stateDir: project.stateDir, script: asking(asks), cardScript, now: () => clock }).trigger('timer'); };
  const real = path.join(MONITOR_DIR, 'card.js');
  // card.js makes the decision, then fails (it was stopped, say) or prints nothing the janitor can read
  const failing = script('card.js', `const r = require('child_process').spawnSync(process.execPath, [${JSON.stringify(real)}, ...process.argv.slice(2)], { stdio: 'ignore' }); process.exit(r.status === 0 ? 1 : 2);`);
  const silent = script('card.js', `require('child_process').spawnSync(process.execPath, [${JSON.stringify(real)}, ...process.argv.slice(2)], { stdio: 'ignore' });`);
  const one = worktreeAsk('credit-TASK-624-b47d12bf');
  await run([one], failing);
  assert.equal(decisions().length, 1);
  await run([one], real);
  assert.equal(decisions().length, 1, 'the card that is open already is the one for it');
  const id = ledger().cards[one.key].card;
  assert.match(String(id), /^decision-\d+$/);
  // one card at a time: each row below comes once the one before it is gone (its card superseded)
  const { decisionFacts: facts } = require('../plugin/monitor/lib/decisions');
  const two = worktreeAsk('task-625');
  await run([two], silent);
  assert.equal(facts(config.backlogDir, id).status, 'superseded');
  assert.equal(decisions().length, 2);
  assert.match(String(ledger().cards[two.key].card), /^decision-\d+$/, JSON.stringify(ledger()));
  // a row whose card id an older janitor never read (card: "", task-625 and decision-375), once it is no longer asked: its card is
  // found by its title and superseded
  const three = worktreeAsk('task-640');
  const before = new Set(decisions());
  await run([three], real);
  const added = decisions().find((file) => !before.has(file)); // Backlog.md 2.0.5 leaves the id out of the file name
  const orphan = added ? (/^id:\s*['"]?(decision-\d+)/im.exec(fs.readFileSync(path.join(project.root, 'backlog', 'decisions', added), 'utf8')) || ['', ''])[1].toLowerCase() : '';
  assert.equal(ledger().cards[three.key].card, orphan);
  const saved = readJson(path.join(project.stateDir, 'janitor-cards.json'));
  saved.cards[three.key] = { card: '', date: '', at: saved.cards[three.key].at };
  fs.writeFileSync(path.join(project.stateDir, 'janitor-cards.json'), JSON.stringify(saved));
  await run([], real);
  assert.equal(facts(config.backlogDir, orphan).status, 'superseded');
  assert.equal(ledger().cards[three.key], undefined);
  // the ledger is lost while a card is open: that card is found by its title, nothing is made again
  const four = worktreeAsk('task-641');
  await run([four], real);
  const open = ledger().cards[four.key].card;
  const count = decisions().length;
  fs.rmSync(path.join(project.stateDir, 'janitor-cards.json'));
  await run([four], real);
  assert.equal(decisions().length, count);
  assert.equal(ledger().cards[four.key].card, open);
});

test('TASK-667: one open janitor card at a time; more than 20 rows: the card names 20 and says how many more', needsBacklogCli(), async (t) => {
  quiet(t);
  const { project, run, ledger, decisions, statusOf } = withBacklog('en');
  const rows = Array.from({ length: 45 }, (_, i) => worktreeAsk(`../agentdesk-wt/task-${700 + i}`, '1 commits not in main'));
  await run(rows.slice(0, 15));
  await run(rows.slice(0, 30));
  await run(rows);
  assert.equal(decisions().length, 1, 'three runs, one card');
  const id = ledger().cards[rows[0].key].card;
  assert.equal(Object.values(ledger().cards).filter((entry) => entry.card === id).length, 15);
  // the owner answers it: the next run makes the second card, of 20, that says 10 more wait
  execFileSync('backlog', ['decision', 'edit', id, '-s', 'accepted'], { cwd: project.root, stdio: 'ignore' });
  await run(rows);
  assert.equal(decisions().length, 2);
  const second = ledger().cards[rows[15].key].card;
  assert.notEqual(second, id);
  assert.equal(Object.values(ledger().cards).filter((entry) => entry.card === second).length, 20);
  const summary = readJson(path.join(project.stateDir, 'details.json'))[second].summary;
  assert.match(summary, /\+10 more/);
  assert.match(summary, /dry run/);
  assert.equal(statusOf(id), 'accepted');
  await run(rows);
  assert.equal(decisions().length, 2, 'still one open');
});
