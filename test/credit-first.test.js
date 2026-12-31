// The owner's choice "credit first", held at the launch of an agent (lib/credit-first.js, hooks/record-agent.js). Every test uses a home of
// its own outside the project (AGENTDESK_HOME) and a fake server: the real credit record and settings are never read.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const { makeProject, projectEnv, readJson, tmpDir, PLUGIN_DIR } = require('./helpers');
const { subTagOf, isExempt, askCredit, canTakeTask, creditFirstRefusal } = require('../plugin/monitor/lib/credit-first');
const { changeCredit, creditFile } = require('../plugin/monitor/lib/credit-spend');
const { isCreditNext } = require('../plugin/monitor/lib/scheduler/credit-share');
const { fromHost } = require('../plugin/monitor/lib/credit-from-host');
const { newOn } = require('./support/credit-work');

// What a server of this version says of a credit that takes a task now.
const READY = Object.freeze({ isReady: true, isPaused: false, service: null, claude: true, source: 'credit', isCreditNext: true, leftUsd: 12, minReserveUsd: 1, atOnce: 2, results: 0, maxResults: 6, runs: [] });
// tried: from the credit record, which askCredit adds to the server's answer
const ready = (change = {}) => ({ ...READY, tried: [], ...change });
const launch = (extra = {}) => ({ role: 'executor', tasks: ['TASK-9'], text: 'TASK-9 build the filter', ...extra });
// the backlog of these tests: TASK-9 is To Do with no dependency, and nothing of it was built
const BACKLOG = { isBuilt: () => false, taskOf: (id) => (id === 'TASK-9' ? { status: 'To Do', labels: [] } : undefined), isCompleted: () => true };
const refusal = (credit, extra = {}, agents = {}, isBad = false, backlog = {}) => creditFirstRefusal({ credit, launch: launch(extra), agents, isBad, ...BACKLOG, ...backlog });

test('[sub: reason] is taken out of the description and kept; a reason of 3 to 80 characters only', () => {
  assert.deepEqual(subTagOf('TASK-9 [~30m] build it [sub: needs a browser to look]'), { description: 'TASK-9 [~30m] build it', creditReason: 'needs a browser to look', isBad: false, isWeak: false });
  assert.deepEqual(subTagOf('TASK-9 [SUB:  needs   SSH to the host ] build'), { description: 'TASK-9 build', creditReason: 'needs SSH to the host', isBad: false, isWeak: false });
  assert.equal(subTagOf(`TASK-9 [sub: ${'x'.repeat(80)}]`).creditReason.length, 80);
  for (const bad of ['TASK-9 [sub: ab]', 'TASK-9 [sub:]', `TASK-9 [sub: ${'x'.repeat(81)}]`]) {
    assert.deepEqual(subTagOf(bad), { description: bad, creditReason: '', isBad: true, isWeak: false }, bad);
  }
  assert.deepEqual(subTagOf('TASK-9 build'), { description: 'TASK-9 build', creditReason: '', isBad: false, isWeak: false });
  assert.deepEqual(subTagOf(undefined), { description: '', creditReason: '', isBad: false, isWeak: false });
});

// TASK-659: a run on the credit edits and a reviewer runs the tests, so tests, git, a worktree or commands are no reason
test('a [sub: …] reason that only names tests, git, a worktree or commands is weak; any other reason is not (doubt passes)', () => {
  for (const reason of ['needs tests and git worktree', 'needs the test runner', 'runs npm test', 'must run the tests', 'needs git', 'needs a worktree',
    'runs commands', 'needs tests + git', 'tests, git, worktree', 'run npm run guards', 'needs to run node scripts', 'يحتاج اختبارات و git',
    // the review of TASK-659: punctuation, natural phrasings, the Arabic singular
    'needs tests!', 'needs "tests"', 'needs `npm test`', 'needs tests…', 'needs_tests', "needs test's", 'a credit run cannot run the tests', "a credit run can't run tests",
    'builder must run tests', 'needs tests now', 'must run tests first', 'needs to run the tests itself', 'needs tests run locally', 'needs tests to verify',
    'needs tests before commit', 'needs npm install', 'needs a terminal', 'needs bash tool', 'needs TDD', 'يحتاج اختبار', 'محتاج اختبارات']) {
    const tag = subTagOf(`TASK-9 build [sub: ${reason}]`);
    assert.equal(tag.isWeak, true, reason);
    assert.equal(tag.creditReason, reason, `${reason}: still kept for the row`);
  }
  for (const reason of ['needs a browser', 'needs npm test and a browser', 'needs SSH to the server', 'edits hooks settings', 'owner must decide the layout',
    'files outside the repo', 'merge and release', 'needs network for the API', 'big refactor of the parser', 'needs SSH', 'edits hooks', 'needs a merge',
    'needs a rebase', 'needs screenshots', 'needs playwright', 'needs Chrome check and tests']) {
    assert.equal(subTagOf(`TASK-9 build [sub: ${reason}]`).isWeak, false, reason);
  }
});

test('a launch is refused while the credit is first, ready and has a free place, with what to do', () => {
  const said = refusal(ready());
  assert.match(said, /the owner's choice is Console credit first, and a place is free there, so this agent was not started/);
  assert.match(said, /credit-ok label and a full description/);
  assert.match(said, /\[sub: reason\], 3 to 80 characters/);
  assert.doesNotMatch(said, /was not used/);
  assert.match(refusal(ready(), {}, {}, true), /The \[sub: …\] reason given was not used: it must be 3 to 80 characters/, 'a bad reason is said');
});

test('the credit is not ready, or has no place: nothing is refused', () => {
  const cases = {
    'not ready (no yes, stopped)': { isReady: false },
    paused: { isPaused: true },
    'the service waits': { service: { kind: 'network', until: 'later' } },
    'no claude program': { claude: false },
    'no money left for a task': { leftUsd: 0.5, minReserveUsd: 1 },
    'the places are taken': { atOnce: 1, runs: [{ task: 'TASK-1', phase: 'working' }] },
    'too many results wait for a review': { results: 6 },
    'results and runs together reach the most': { results: 5, runs: [{ task: 'TASK-1', phase: 'working' }] },
    'the subscription\'s turn in a share': { source: 'share', isCreditNext: false },
  };
  for (const [name, change] of Object.entries(cases)) assert.equal(refusal(ready(change)), '', name);
  assert.match(refusal(ready({ atOnce: 1, runs: [{ task: 'TASK-1', phase: 'working', waits: { kind: 'owner' } }] })), /not started/, 'a run that a label holds takes no place');
  assert.match(refusal(ready({ atOnce: 2, runs: [{ task: 'TASK-1', phase: 'working' }, { task: 'TASK-2', phase: 'ended' }] })), /not started/, 'an ended run takes no place');
});

test('any doubt lets the agent start: a field an older server does not send, a broken answer, none at all', () => {
  assert.equal(refusal(null), '');
  assert.equal(refusal(undefined), '');
  for (const field of ['isReady', 'isPaused', 'service', 'claude', 'isCreditNext', 'leftUsd', 'minReserveUsd', 'atOnce', 'results', 'maxResults', 'runs']) {
    const { [field]: _left, ...older } = READY;
    assert.equal(refusal(older), '', `without ${field}`);
  }
  assert.equal(refusal(ready({ runs: 'x' })), '');
  assert.equal(refusal(ready({ atOnce: 0 })), '');
  assert.equal(refusal(ready({ source: 'plan' })), '');
  assert.equal(canTakeTask(ready()), true);
});

test('the share: refused only on the credit\'s turn, with words of the share', () => {
  assert.match(refusal(ready({ source: 'share', isCreditNext: true })), /it is the turn of the owner's Console credit in the share they chose/);
  assert.equal(refusal(ready({ source: 'share', isCreditNext: false })), '');
  // the turn as the server works it out (scheduler/credit-share.js): 3 of 10 on the credit
  assert.equal(isCreditNext(['plan', 'plan', 'plan'], 3), true);
  assert.equal(isCreditNext(['credit', 'plan'], 3), false);
});

test('a review or a fix of a result from the credit is never refused, nor a review of other work', () => {
  const credit = ready({ runs: [{ task: 'TASK-9', phase: 'ended', review: 'waits' }] });
  assert.equal(refusal(credit, { role: 'reviewer' }), '', 'its task has a run on the credit');
  assert.equal(refusal(ready(), { role: 'reviewer' }, { 'credit-TASK-9-1a2b3c4d': { credit: true, task: 'TASK-9' } }), '', 'a row of the credit is on its task');
  assert.equal(refusal(ready(), { role: 'reviewer', text: 'TASK-9 review\nRead worktrees/credit-TASK-9-1a2b3c4d' }), '', 'it names the run\'s worktree');
  assert.equal(refusal(ready(), { role: 'reviewer', text: 'TASK-9 review\nbranch credit/task-9-1a2b3c4d' }), '', 'it names the run\'s branch');
  assert.equal(refusal(ready({ runs: [{ task: 'TASK-009', phase: 'ended' }] }), { role: 'reviewer' }), '', 'a zero-padded id is the same task');
  for (const role of ['reviewer', 'researcher', 'planner']) assert.equal(refusal(ready(), { role }), '', `a ${role} of work done on the subscription`);
  assert.equal(refusal(credit), '', 'a fix of a credit result: the task runs there only once');
});

test('a launch with no task id, and one on a task a credit run works on, are not refused here', () => {
  assert.equal(refusal(ready(), { tasks: [] }), '');
  assert.equal(refusal(ready({ runs: [{ task: 'TASK-9', phase: 'working' }] })), '', 'the hook refuses it with words of its own');
});

test('only a first build is refused, of a task the credit would take with the label', () => {
  assert.match(refusal(ready()), /not started/);
  assert.equal(refusal(ready(), {}, {}, false, { isBuilt: () => true }), '', 'a second executor on a task built on the subscription before: a fix round, gate or merge');
  assert.equal(refusal(ready({ tried: ['TASK-9'] })), '', 'it ran on the credit once: it never starts there again');
  assert.equal(refusal(ready({ tried: ['TASK-009'] })), '', 'the same, zero-padded');
  assert.equal(refusal(ready(), {}, {}, false, { taskOf: () => ({ status: 'In Progress' }) }), '', 'not To Do');
  for (const label of ['hold', 'needs-decision', 'later', 'mockup']) assert.equal(refusal(ready(), {}, {}, false, { taskOf: () => ({ status: 'To Do', labels: [label] }) }), '', label);
  assert.equal(refusal(ready(), {}, {}, false, { taskOf: () => ({ status: 'To Do', dependencies: ['TASK-3'] }), isCompleted: () => false }), '', 'a dependency not on main yet');
  assert.match(refusal(ready(), {}, {}, false, { taskOf: () => ({ status: 'To Do', dependencies: ['TASK-3'] }) }), /not started/, 'a completed dependency');
  assert.equal(refusal(ready(), { tasks: ['TASK-8'] }), '', 'a task not in the backlog');
  assert.equal(refusal(ready(), { tasks: ['TASK-9', 'TASK-8'] }), '', 'one of its tasks the credit would not take');
  assert.equal(refusal(ready(), {}, {}, false, { isBuilt: undefined }), '', 'nothing to look at: no refusal');
  assert.equal(refusal(ready({ tried: undefined })), '', 'no record of what ran there');
});

test('launches that are never asked about', () => {
  assert.equal(isExempt({ tool_input: { description: 'TASK-9 build', subagent_type: 'fork' } }), true, 'a fork');
  assert.equal(isExempt({ agent_id: 'a1', tool_input: { description: 'TASK-9 build' } }), true, 'started by an agent');
  assert.equal(isExempt({ tool_input: { description: 'TASK-9 build', resume: 'a1' } }), true, 'an agent that goes on');
  for (const type of ['claude-code-guide', 'web-fetch', 'Explore', 'Plan', 'statusline-setup']) assert.equal(isExempt({ tool_input: { description: 'TASK-9 look', subagent_type: type } }), true, type);
  assert.equal(isExempt({ tool_input: { description: 'TASK-9 build [sub: needs a browser]' } }), true, 'a reason');
  assert.equal(isExempt({ tool_input: { description: 'TASK-9 build [sub: runs the tests]' } }), false, 'a weak reason is checked like none');
  assert.equal(isExempt({ tool_input: { description: 'TASK-9 build [sub: x]' } }), false, 'a bad reason is none');
  assert.equal(isExempt({ tool_input: { description: 'TASK-9 build', subagent_type: 'general-purpose' } }), false);
  assert.equal(isExempt({}), false);
});

// A fake server for one project: /api/whoami names its root (rootOf()), /api/credit says what `credit` holds. delayMs: it answers that late.
const fakeServer = async (t, { rootOf, credit, delayMs = 0, status = 200 }) => {
  const server = http.createServer((req, res) => {
    const body = req.url === '/api/whoami' ? { root: rootOf(), version: '9.9.9' } : req.url === '/api/credit' ? credit : null;
    setTimeout(() => {
      if (!body) { res.writeHead(404).end(); return; }
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    }, delayMs);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  return server.address().port;
};

// A project with its own home, credit on with credit first, and the server of `answer` on its port.
const setup = async (t, { credit = ready(), source = 'credit', enabled = true, delayMs = 0, root: otherRoot = '', status = 200, started = false } = {}) => {
  const home = path.join(tmpDir('credit-first-home-'), 'desk');
  const env = { AGENTDESK_HOME: home };
  const holder = { root: '' };
  const port = await fakeServer(t, { rootOf: () => otherRoot || holder.root, credit, delayMs, status });
  const project = makeProject({ withGit: true, config: { port }, files: { 'backlog/tasks/task-9 - Filter.md': '---\nid: TASK-9\ntitle: Filter\nstatus: To Do\nlabels: []\ndependencies: []\n---\n' } });
  holder.root = project.root;
  fs.mkdirSync(project.stateDir, { recursive: true });
  if (started) fs.writeFileSync(path.join(project.stateDir, 'action-token'), 'x\n', { mode: 0o600 });
  t.after(() => fs.rmSync(path.dirname(home), { recursive: true, force: true }));
  // never the owner's record: the file must be in the scratch home
  assert.ok(creditFile(project.root, env).startsWith(`${home}${path.sep}`), 'the credit record is in the test\'s own home');
  changeCredit(project.root, { enabled, source }, env);
  const run = (event) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(PLUGIN_DIR, 'hooks', 'record-agent.js')], { cwd: project.root, env: projectEnv(project, { ...env, CLAUDE_PROJECT_DIR: project.root }), stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.on('error', reject);
    child.on('close', () => resolve(stdout));
    child.stdin.end(JSON.stringify({ session_id: 's', cwd: project.root, hook_event_name: 'PreToolUse', tool_name: 'Agent', ...event }));
  });
  let n = 0;
  const start = (input, extra = {}) => { n += 1; return run({ tool_use_id: `toolu_${n}`, tool_input: { prompt: 'Do the work.', ...input }, ...extra }); };
  const launches = () => { try { return readJson(path.join(project.stateDir, 'hook-launches.json')); } catch { return {}; } };
  return { project, env, start, run, launches };
};
const DENY = /"permissionDecision":"deny"/;

test('the hook refuses a subscription agent while the credit is first and has a place, and saves no launch', async (t) => {
  const { start, launches } = await setup(t);
  const out = await start({ description: 'TASK-9 [~30m] build the filter', subagent_type: 'general-purpose' });
  assert.match(out, DENY);
  assert.match(out, /Console credit first, and a place is free there/);
  assert.deepEqual(launches(), {}, 'a refused launch takes no place');
});

test('the hook lets [sub: reason] start; the tag leaves the note and the reason is kept for the row', async (t) => {
  const { start, launches, run, project } = await setup(t);
  const out = await start({ description: 'TASK-9 [~30m] build the filter [sub: needs npm test and a browser]', subagent_type: 'general-purpose' });
  assert.doesNotMatch(out, DENY);
  const [saved] = Object.values(launches());
  assert.equal(saved.description, 'TASK-9 build the filter');
  assert.equal(saved.creditReason, 'needs npm test and a browser');
  assert.equal(saved.expectedMs, 30 * 60000);
  assert.equal(saved.task, 'TASK-9');
  await run({ hook_event_name: 'SubagentStart', agent_id: 'agent1', agent_type: 'general-purpose' });
  const [row] = Object.values(readJson(path.join(project.stateDir, 'agents.json')));
  assert.equal(row.creditReason, 'needs npm test and a browser', 'kept on the agent\'s row');
  assert.equal(row.note, 'TASK-9 build the filter');
});

test('what the real service says passes the host filter with every field "credit first" reads', { skip: process.platform === 'win32' && 'work on Console credit is off on Windows' }, async (t) => {
  const { service } = await newOn(t, { tasks: [] });
  const said = JSON.parse(JSON.stringify(await service.state())); // as it comes over the host's socket
  const clean = fromHost({ worktreesDir: '/wt', reviewsFile: '/state/reviews.json' }).state(said);
  for (const field of ['isReady', 'isPaused', 'service', 'claude', 'source', 'isCreditNext', 'leftUsd', 'minReserveUsd', 'atOnce', 'results', 'maxResults', 'runs', 'lostAt']) {
    assert.ok(Object.hasOwn(clean, field), `${field} is left out`);
    assert.deepEqual(clean[field], said[field], field);
  }
  assert.equal(canTakeTask(clean), true);
});

test('the hook says when a first build starts on a task without credit-ok while the credit is on', async (t) => {
  const note = /Console credit is on, and TASK-9 has no credit-ok label/;
  const { start } = await setup(t, { credit: ready({ isReady: false }), started: true }); // not refused, so the note can be seen
  assert.match(await start({ description: 'TASK-9 build the filter' }), note);
  assert.doesNotMatch(await start({ description: 'TASK-9 build [sub: needs a browser]' }), note, 'the reason is given');
  assert.match(await start({ description: 'TASK-9 build [sub: needs the tests]' }), note, 'a weak reason is none');
  assert.doesNotMatch(await start({ description: 'TASK-9 [review] the diff' }), note, 'not a build');
  const off = await setup(t, { enabled: false, started: true });
  assert.doesNotMatch(await off.start({ description: 'TASK-9 build the filter' }), note, 'the credit is off');
});

test('a weak reason is refused with what to do: the reviewer runs the tests', () => {
  const said = creditFirstRefusal({ credit: ready(), launch: launch(), agents: {}, isWeak: true, ...BACKLOG });
  assert.match(said, /Console credit first, and a place is free there, so this agent was not started/);
  assert.match(said, /the reviewer runs the tests; label it credit-ok/);
  assert.doesNotMatch(refusal(ready()), /the reviewer runs the tests/, 'only said of a weak reason');
  assert.equal(creditFirstRefusal({ credit: ready({ isReady: false }), launch: launch(), agents: {}, isWeak: true, ...BACKLOG }), '', 'the credit cannot take it: a weak reason passes');
});

test('the hook refuses a first build whose [sub: …] reason only names tests or git, and lets a real reason start', async (t) => {
  const { start, launches } = await setup(t);
  const out = await start({ description: 'TASK-9 [~30m] build the filter [sub: needs tests and git worktree]', subagent_type: 'general-purpose' });
  assert.match(out, DENY);
  assert.match(out, /the reviewer runs the tests; label it credit-ok/);
  assert.deepEqual(launches(), {}, 'a refused launch takes no place');
  assert.doesNotMatch(await start({ description: 'TASK-9 build the filter [sub: needs a browser for the picture]' }), DENY);
});

test('the hook keeps no weak reason on a launch it lets through: the row shows only real bypasses', async (t) => {
  const { start, launches } = await setup(t, { credit: ready({ isReady: false }) });
  assert.doesNotMatch(await start({ description: 'TASK-9 build the filter [sub: needs tests and git worktree]' }), DENY, 'the credit cannot take it now');
  const [saved] = Object.values(launches());
  assert.equal(saved.description, 'TASK-9 build the filter', 'the tag still leaves the note');
  assert.equal(saved.creditReason, undefined);
});

test('the hook refuses a bad reason and says why', async (t) => {
  const { start, launches } = await setup(t);
  const out = await start({ description: 'TASK-9 build [sub: no]' });
  assert.match(out, DENY);
  assert.match(out, /reason given was not used: it must be 3 to 80 characters/);
  assert.deepEqual(launches(), {});
});

test('the hook never refuses: an agent of an agent, a resumed one, a built-in helper, a reviewer of a credit result', async (t) => {
  const { start } = await setup(t, { credit: ready({ runs: [{ task: 'TASK-5', phase: 'ended', review: 'waits' }] }) });
  assert.doesNotMatch(await start({ description: 'TASK-9 build the filter' }, { agent_id: 'parent1' }), DENY, 'started by an agent');
  assert.doesNotMatch(await start({ description: 'TASK-9 build the filter', resume: 'a1' }), DENY, 'resumed');
  for (const type of ['claude-code-guide', 'web-fetch', 'Explore']) assert.doesNotMatch(await start({ description: 'TASK-9 look it up', subagent_type: type }), DENY, type);
  assert.doesNotMatch(await start({ description: 'TASK-5 [review] the credit result', prompt: 'Read worktrees/credit-TASK-5-1a2b3c4d' }), DENY, 'a reviewer of a credit result');
  assert.doesNotMatch(await start({ description: 'look at the logs' }), DENY, 'no task id');
  assert.doesNotMatch(await start({ description: 'TASK-9 build the filter', subagent_type: 'fork' }), DENY, 'a fork');
  assert.doesNotMatch(await start({ description: 'TASK-9 [review] the diff' }), DENY, 'a review of subscription work');
  assert.doesNotMatch(await start({ description: 'TASK-9 [research] the options' }), DENY, 'research');
  assert.match(await start({ description: 'TASK-9 build the filter' }), DENY, 'the same project refuses a plain first build');
});

test('the hook: a second executor on a task built on the subscription before is not refused', async (t) => {
  const { start, project } = await setup(t);
  assert.match(await start({ description: 'TASK-9 build the filter' }), DENY, 'a first build');
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({ 'exec-task-9-a1': { id: 'exec-task-9-a1', role: 'executor', task: 'TASK-9', status: 'done', agentId: 'a1', recordedBy: 'hook', startedAt: new Date(Date.now() - 3600000).toISOString() } }));
  assert.doesNotMatch(await start({ description: 'TASK-9 fix the review findings' }), DENY);
});

test('the hook: a message to an agent (SendMessage) is no launch and is never refused', async (t) => {
  const { start } = await setup(t);
  assert.doesNotMatch(await start({ to: 'a1', message: 'TASK-9 go on' }, { tool_name: 'SendMessage' }), DENY);
});

test('the hook never refuses in doubt: credit off, stopped, a broken record, no server, a slow one, another project\'s, an error', async (t) => {
  const plain = { description: 'TASK-9 build the filter' };
  await t.test('credit off', async (t2) => { const { start } = await setup(t2, { enabled: false }); assert.doesNotMatch(await start(plain), DENY); });
  await t.test('stopped', async (t2) => {
    const { start, project, env } = await setup(t2);
    assert.match(await start(plain), DENY, 'before the stop');
    changeCredit(project.root, { stopped: 'owner' }, env);
    assert.doesNotMatch(await start(plain), DENY);
  });
  await t.test('a record that cannot be read', async (t2) => {
    const { start, project, env } = await setup(t2);
    assert.match(await start(plain), DENY, 'while it can be read');
    fs.writeFileSync(creditFile(project.root, env), '{ broken');
    assert.doesNotMatch(await start(plain), DENY);
  });
  await t.test('the server says the credit is not ready', async (t2) => { const { start } = await setup(t2, { credit: ready({ isReady: false }) }); assert.doesNotMatch(await start(plain), DENY); });
  await t.test('an older server that does not say whose turn it is', async (t2) => {
    const { isCreditNext: _turn, ...older } = READY;
    const { start } = await setup(t2, { credit: older });
    assert.doesNotMatch(await start(plain), DENY);
  });
  await t.test('a slow server', async (t2) => { const { start } = await setup(t2, { delayMs: 3000 }); assert.doesNotMatch(await start(plain), DENY); });
  await t.test('another project\'s server', async (t2) => { const { start } = await setup(t2, { root: tmpDir('credit-first-other-') }); assert.doesNotMatch(await start(plain), DENY); });
  await t.test('a server that answers with an error', async (t2) => { const { start } = await setup(t2, { status: 500 }); assert.doesNotMatch(await start(plain), DENY); });
  await t.test('the share, on the subscription\'s turn', async (t2) => { const { start } = await setup(t2, { source: 'share', credit: ready({ source: 'share', isCreditNext: false }) }); assert.doesNotMatch(await start(plain), DENY); });
});

test('the hook: the share holds on the credit\'s turn', async (t) => {
  const { start } = await setup(t, { source: 'share', credit: ready({ source: 'share', isCreditNext: true }) });
  assert.match(await start({ description: 'TASK-9 build the filter' }), /it is the turn of the owner's Console credit in the share/);
});

test('askCredit: nothing is asked for an exempt launch or while the record says off, and no server is no answer', async (t) => {
  const home = path.join(tmpDir('credit-first-ask-'), 'desk');
  t.after(() => fs.rmSync(path.dirname(home), { recursive: true, force: true }));
  const env = { AGENTDESK_HOME: home };
  const root = tmpDir('credit-first-root-');
  const config = { root, port: 1 }; // nothing listens on port 1
  assert.equal(await askCredit(config, { tool_input: { description: 'TASK-9 build' } }, { env }), null, 'off');
  changeCredit(root, { enabled: true }, env);
  const before = Date.now();
  assert.equal(await askCredit(config, { tool_input: { description: 'TASK-9 build' } }, { env }), null, 'no server');
  assert.ok(Date.now() - before < 2000);
  assert.equal(await askCredit(config, { agent_id: 'a', tool_input: {} }, { env }), null);
});
