// TASK-667, the rest of the research (backlog/docs/research/task-667/janitor-flood.md): a background job that ended is no unfinished
// agent, an ignored file with the same bytes in the main checkout is not lost, a card says the real reason, and the server's runs do
// not start in the seconds a sleeping Mac is awake, nor get killed by a clock that counted the sleep. Only processes these tests start
// are touched.
delete process.env.AGENTDESK_CONFIG; // it beats MONITOR_CONFIG (TASK-599)
process.env.MONITOR_CONFIG = process.env.MONITOR_CONFIG || require('path').join(__dirname, 'fixture-project', '.claude', 'monitor.json');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const rules = require('../plugin/monitor/lib/janitor-rules');
const { lostIgnored } = require('../plugin/monitor/lib/janitor-ignored');
const { askReason } = require('../plugin/monitor/lib/janitor-reasons');
const i18n = require('../plugin/monitor/lib/i18n-safe');
const { makeProject, tmpDir, readJson, needsBacklogCli, MONITOR_DIR, waitFor, sleep } = require('./helpers');
const { forScript } = require('./support/for-script');
const { createJanitorRuns } = require('../plugin/monitor/lib/janitor-runs');
const { loadConfig } = require('../plugin/monitor/lib/config');

const NOW = Date.parse('2026-12-30T08:00:00Z');
const iso = (hoursAgo) => new Date(NOW - hoursAgo * 3600000).toISOString();
const wt = (o) => ({ name: 'task-624', branch: 'task-624', locked: false, unmergedCount: 0, changedCount: 0, ignoredFiles: [], lastActivityMs: NOW - 30 * 3600000, ...o });
const verdict = (o, agents = {}) => rules.decideWorktree(wt(o), { agents, runningGateTasks: [], now: NOW });

test('a background job that ended as stopped does not hold a worktree; a real agent that stopped unfinished still does', () => {
  const job = { id: 'job-gate-b14m2a1cu', kind: 'job', jobKind: 'gate', role: 'executor', task: 'TASK-624', status: 'stopped', startedAt: iso(31), updatedAt: iso(31) };
  assert.equal(verdict({}, { [job.id]: job }).action, 'REMOVE');
  assert.equal(verdict({ name: 'credit-TASK-624-b47d12bf', branch: 'credit/task-624-b47d12bf' }, { [job.id]: job }).action, 'REMOVE');
  // a job that failed is still a question, and so is a working one
  assert.equal(verdict({}, { [job.id]: { ...job, status: 'failed' } }).action, 'ASK');
  assert.equal(verdict({}, { [job.id]: { ...job, status: 'working', updatedAt: iso(0.1) } }).action, 'KEEP');
  const agent = { id: 'exec-task-624-a38bf6', role: 'executor', task: 'TASK-624', status: 'stopped', startedAt: iso(31), updatedAt: iso(31) };
  const held = verdict({}, { [agent.id]: agent });
  assert.equal(held.action, 'ASK');
  assert.match(held.why, /exec-task-624-a38bf6.*stopped, not done/);
  // the same work started again and finished (task-637): the stopped row no longer holds it
  const again = { ...agent, id: 'exec-task-624-a100e7', status: 'done', startedAt: iso(30), updatedAt: iso(29) };
  assert.equal(verdict({}, { [agent.id]: agent, [again.id]: again }).action, 'REMOVE');
  // a row that finished before the stopped one began says nothing about it, nor does a planner's
  assert.equal(verdict({}, { [agent.id]: { ...agent, startedAt: iso(28), updatedAt: iso(28) }, [again.id]: again }).action, 'ASK');
  const planner = { ...again, id: 'plan-task-624-affec9', role: 'planner' };
  assert.equal(verdict({}, { [agent.id]: agent, [planner.id]: planner }).action, 'ASK');
});

test('an ignored file is lost only when the main checkout has no copy with the same bytes at the same path', { skip: process.platform === 'win32' && 'asks the closing janitor, which is off on Windows' }, () => {
  const main = tmpDir('agentdesk-main-'), tree = tmpDir('agentdesk-tree-');
  const put = (root, file, body) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), body); };
  put(tree, 'backlog/docs/monitor-ui/task-621/compare.png', Buffer.from([1, 2, 3, 4]));
  put(main, 'backlog/docs/monitor-ui/task-621/compare.png', Buffer.from([1, 2, 3, 4]));
  assert.deepEqual(lostIgnored(['backlog/'], tree, main), [], 'a folder whose every file is in main');
  put(tree, 'backlog/docs/notes.md', 'mine');
  assert.deepEqual(lostIgnored(['backlog/'], tree, main), ['backlog/'], 'one file of it is not in main');
  put(main, 'backlog/docs/notes.md', 'theirs');
  assert.deepEqual(lostIgnored(['backlog/'], tree, main), ['backlog/'], 'same path, other bytes');
  put(main, 'backlog/docs/notes.md', 'mine');
  assert.deepEqual(lostIgnored(['backlog/'], tree, main), []);
  put(tree, '.env.local', 'A=1');
  assert.deepEqual(lostIgnored(['.env.local', 'backlog/'], tree, main), ['.env.local']);
  // a link counts only as the same link, never by what it points at; a path out of the worktree is never "the same"
  fs.symlinkSync('/etc/hosts', path.join(tree, 'link'));
  fs.copyFileSync('/etc/hosts', path.join(main, 'link'));
  assert.deepEqual(lostIgnored(['link'], tree, main), ['link']);
  fs.rmSync(path.join(main, 'link'));
  fs.symlinkSync('/etc/hosts', path.join(main, 'link'));
  assert.deepEqual(lostIgnored(['link'], tree, main), []);
  assert.deepEqual(lostIgnored(['../x', '/etc/hosts'], tree, main), ['../x', '/etc/hosts']);
  // more files than it will look at: lost, to be safe
  for (let i = 0; i < 5; i += 1) { put(tree, `many/${i}`, 'x'); put(main, `many/${i}`, 'x'); }
  assert.deepEqual(lostIgnored(['many/'], tree, main, { maxFiles: 3 }), ['many/']);
  assert.deepEqual(lostIgnored(['many/'], tree, main, { maxFiles: 10 }), []);
});

test('the reason on a card and in the feed is the real one, in the project language', () => {
  for (const language of ['en', 'ar']) {
    const text = (key, vars) => i18n.translate(language, `server.janitor.${key}`, vars);
    const sep = i18n.translate(language, 'list.sep');
    const reason = (o, agents) => askReason(verdict(o, agents), text, sep);
    assert.match(reason({ ignoredFiles: ['backlog/', '.env.local'] }), /backlog\/.*\.env\.local/);
    assert.match(reason({ name: 'task-635-wake', branch: 'task-635-wake' }), language === 'en' ? /no task in the backlog/ : /لا مهمة/);
    assert.match(reason({ branch: '' }), /HEAD/);
    const agent = { id: 'exec-task-624-a38bf6', role: 'executor', task: 'TASK-624', status: 'stopped', startedAt: iso(31), updatedAt: iso(31) };
    assert.match(reason({}, { [agent.id]: agent }), /exec-task-624-a38bf6/);
    assert.match(reason({ unmergedCount: 2, changedCount: 1 }), /2.*1/);
    assert.doesNotMatch(reason({ ignoredFiles: ['a'] }), new RegExp(text('needsReview')));
  }
});

// ---- the server's runs ----
const configOf = (project) => loadConfig({ cwd: project.root, env: {} });
const script = (name, body) => { const file = path.join(tmpDir('agentdesk-runs-'), name); fs.writeFileSync(file, body); return file; };
const report = (value) => `process.stdout.write(Buffer.from('${Buffer.from(`janitor-report ${forScript(value)}\n`).toString('base64')}', 'base64'));`;
const runLines = (stateDir) => (fs.existsSync(path.join(stateDir, 'janitor.jsonl')) ? fs.readFileSync(path.join(stateDir, 'janitor.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.run) : []);

test('a timer that fires long after it was due (the Mac slept) starts no run; the next one on time does', async () => {
  const project = makeProject();
  fs.mkdirSync(project.stateDir, { recursive: true });
  let offset = 0;
  const now = () => Date.now() + offset;
  const runs = createJanitorRuns({ config: configOf(project), stateDir: project.stateDir, script: script('janitor.js', report({ result: 'ok', reason: '', asks: [] })), everyMs: 300, now });
  runs.start();
  offset += 30 * 60 * 1000; // asleep for half an hour before the first tick
  await sleep(450);
  assert.equal(runLines(project.stateDir).length, 0, 'the late tick is skipped');
  assert.match(String(runs.status().skipped?.why), /slept|late/);
  await waitFor(async () => { await sleep(50); return runLines(project.stateDir).length >= 1; }, { what: 'a run on the next tick', timeoutMs: 5000 });
  await runs.stop();
});

test('a run is stopped by the time it was awake, not by a wall clock that went on while the Mac slept', async (t) => {
  t.mock.method(console, 'error', () => {});
  const project = makeProject();
  fs.mkdirSync(project.stateDir, { recursive: true });
  const config = configOf(project);
  const slow = script('janitor.js', `setTimeout(() => { ${report({ result: 'ok', reason: '', asks: [] })} }, 900);`);
  // awake the whole time: over its limit, it is stopped
  const killed = createJanitorRuns({ config, stateDir: project.stateDir, script: slow, runTimeoutMs: 300 });
  await killed.trigger('timer');
  assert.equal(killed.status().last.result, 'failed');
  assert.match(killed.status().last.reason, /stopped after/);
  // the same run, but the clock jumps an hour while it waits (a sleep): it finishes
  let offset = 0;
  const asleep = createJanitorRuns({ config, stateDir: project.stateDir, script: script('janitor.js', `setTimeout(() => { ${report({ result: 'ok', reason: '', asks: [] })} }, 500);`), runTimeoutMs: 700, now: () => Date.now() + offset });
  setTimeout(() => { offset += 3600 * 1000; }, 150);
  const fast = createJanitorRuns({ config, stateDir: project.stateDir, script: slow, runTimeoutMs: 5000 });
  await asleep.trigger('timer');
  assert.equal(asleep.status().last.result, 'ok', JSON.stringify(asleep.status().last));
  await fast.trigger('timer');
  assert.equal(fast.status().last.result, 'ok');
});

test('a card found again by its title gets its text when it has none', needsBacklogCli(), async (t) => {
  t.mock.method(console, 'error', () => {});
  const BACKLOG = { 'backlog/config.yml': 'project_name: "temp"\nstatuses: ["To Do", "In Progress", "Done"]\nauto_commit: false\ncheck_active_branches: false\nremote_operations: false\n' };
  const project = makeProject({ config: { language: 'en' }, files: BACKLOG });
  fs.mkdirSync(project.stateDir, { recursive: true });
  const config = configOf(project);
  const real = path.join(MONITOR_DIR, 'card.js');
  // card.js stopped between making the decision and writing its text (decision-383): the backlog decision only
  const titleOnly = script('card.js', `if (process.argv[2] === 'details') { require('child_process').execFileSync(process.execPath, [${JSON.stringify(real)}, ...process.argv.slice(2)], { stdio: 'inherit' }); process.exit(0); } const input = JSON.parse(process.argv[3]); require('child_process').execFileSync('backlog', ['decision', 'create', input.title, '--plain'], { cwd: ${JSON.stringify(project.root)}, stdio: 'ignore' }); process.exit(1);`);
  const ask = { key: 'worktree:task-616', kind: 'worktree', name: 'task-616', why: '1 ignored files would be lost (backlog/)', blockers: ['ignored'] };
  let clock = Date.parse('2026-12-01T00:00:00.000Z');
  const run = (cardScript) => { clock += 10 * 60 * 1000; return createJanitorRuns({ config, stateDir: project.stateDir, script: script('janitor.js', report({ result: 'ok', reason: '', asks: [ask] })), cardScript, now: () => clock }).trigger('timer'); };
  await run(titleOnly);
  const ledger = readJson(path.join(project.stateDir, 'janitor-cards.json'));
  const id = ledger.cards[ask.key]?.card;
  assert.match(String(id), /^decision-\d+$/, JSON.stringify(ledger));
  const details = readJson(path.join(project.stateDir, 'details.json'));
  assert.match(String(details[id]?.summary), /task-616/, JSON.stringify(details));
  assert.equal(details[id].options.length, 3, 'ignored files that would be lost: look first, remove the folder, keep it');
  await run(real);
  assert.equal(fs.readdirSync(path.join(project.root, 'backlog', 'decisions')).length, 1);
});
