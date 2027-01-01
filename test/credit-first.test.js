// The owner's choice "credit first", held at the launch of an agent (lib/credit-first.js, hooks/record-agent.js). Every test uses a home of
// its own outside the project (AGENTDESK_HOME) and a fake server: the real credit record and settings are never read.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const { makeProject, projectEnv, readJson, tmpDir, PLUGIN_DIR } = require('./helpers');
const { subTagOf, isWeakReason, isExempt, askCredit, canTakeTask, creditFirstRefusal, isHeldForCredit } = require('../plugin/monitor/lib/credit-first');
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
const refusal = (credit, extra = {}, agents = {}, sub = null, backlog = {}) => creditFirstRefusal({ credit, launch: launch(extra), agents, sub, ...BACKLOG, ...backlog });

const tag = (reason) => subTagOf(`TASK-9 build [sub: ${reason}]`);

test('[sub: kind: what] is taken out of the description and kept; the kind from the closed list, 3 or more characters after it, 80 at most', () => {
  assert.deepEqual(subTagOf('TASK-9 [~30m] build it [sub: browser: mockup pictures of the box]'), {
    description: 'TASK-9 [~30m] build it', reason: 'browser: mockup pictures of the box', creditReason: 'browser: mockup pictures of the box', kind: 'browser', written: 'browser', weak: null, problem: '', isBad: false, isWeak: false,
  });
  assert.equal(subTagOf('TASK-9 [SUB:  ssh:   the real   remote runner ] build').description, 'TASK-9 build');
  assert.equal(subTagOf('TASK-9 [SUB:  ssh:   the real   remote runner ] build').creditReason, 'ssh: the real remote runner');
  assert.equal(subTagOf(`TASK-9 [sub: hooks: ${'x'.repeat(73)}]`).creditReason.length, 80);
  for (const bad of ['TASK-9 [sub:]', 'TASK-9 [sub: browser:]', 'TASK-9 [sub: browser: ab]', `TASK-9 [sub: hooks: ${'x'.repeat(74)}]`]) {
    const said = subTagOf(bad);
    assert.equal(said.problem, 'bad', bad);
    assert.equal(said.isBad, true, bad);
    assert.equal(said.creditReason, '', bad);
    assert.equal(said.description, bad, `${bad}: the tag stays where it is seen`);
  }
  assert.deepEqual(subTagOf('TASK-9 build'), { description: 'TASK-9 build', reason: '', creditReason: '', kind: '', written: '', problem: '', weak: null, isBad: false, isWeak: false });
  assert.equal(subTagOf(undefined).description, '');
});

// TASK-716: the reasons the owner's record showed, sorted by the closed list
test('the kinds of the list pass, in any case and with a space before the colon; aliases count as hooks', () => {
  const cases = {
    'browser: mockup pictures of the box': 'browser', 'ssh: the real remote runner': 'ssh', 'hooks: edits session-guard.js': 'hooks',
    'rules: coordinator skill text': 'hooks', 'settings: the plugin settings file': 'hooks', 'network: reads GitHub alerts with gh': 'network',
    'outside: ps and lsof on live processes': 'outside', 'release: prepare 1.8.5': 'release', 'unfinished: goes on in task-9-main': 'unfinished',
    'HOOKS : edits hooks.json': 'hooks', 'Browser:records the page': 'browser',
  };
  for (const [reason, kind] of Object.entries(cases)) {
    const said = tag(reason);
    assert.equal(said.problem, '', reason);
    assert.equal(said.kind, kind, reason);
    assert.ok(said.creditReason, reason);
  }
  assert.equal(tag('HOOKS : edits hooks.json').creditReason, 'hooks: edits hooks.json', 'kept as kind: what, the kind in small letters');
  assert.equal(tag('rules: coordinator skill text').creditReason, 'rules: coordinator skill text', 'the kind as written');
  assert.equal(tag('hooks: edits test/credit-first.test.js and npm-run.js').problem, '', 'a file name or a path is what is edited, not a test or a command');
  assert.equal(tag('hooks: edits session-guard.js').problem, '');
  assert.equal(tag('release: prepare v1.8.5').problem, '', 'a version');
});

test('a reason with no kind of the list is refused, whatever it says', () => {
  for (const reason of ['needs browser tests', 'code change needs its tests run', 'server, page, gh and tests', 'big page change with browser checks',
    'credit refuses tasks earlier agents worked on', 'needs tests and git worktree', 'needs a browser', 'needs SSH to the server', 'ab',
    'needs Chrome check and tests', 'big refactor of the parser', 'browser tests: the box', 'chrome: screenshots', 'يحتاج اختبارات و git']) {
    const said = tag(reason);
    assert.equal(said.problem, 'kind', reason);
    assert.equal(said.creditReason, '', reason);
    assert.equal(said.description, 'TASK-9 build', `${reason}: the tag still leaves the note`);
  }
});

test('a weak word anywhere after the kind makes the reason weak: tests, checks, git, commands, size or speed', () => {
  const cases = {
    'browser: tests': 'tests', 'browser: page checks': 'tests', 'ssh: remote runner and test runs': 'tests', 'hooks: big change': 'size',
    'browser: verify the box': 'tests', 'network: quick look at gh': 'size', 'outside: idle processes': 'size', 'release: git tags and commits': 'tools',
    'hooks: edits the hook and runs npm test': 'tools', 'unfinished: its worktree': 'tools', 'browser: يحتاج اختبار': 'tests', 'browser: slow page': 'size',
    // the review of TASK-716: a word with a dot or a slash that is no file name is looked at, part by part
    'hooks: tests.later': 'tests', 'browser: needs tests/': 'tests', 'browser: run test/all': 'tests', 'browser: testing.it': 'tests', 'hooks: big.change': 'size', 'release: git/merge': 'tools',
  };
  for (const [reason, group] of Object.entries(cases)) {
    const said = tag(reason);
    assert.equal(said.problem, 'weak', reason);
    assert.equal(said.isWeak, true, reason);
    assert.equal(said.weak.group, group, reason);
    assert.equal(said.creditReason, '', `${reason}: never kept`);
  }
  assert.equal(isWeakReason('needs Chrome check and tests'), true, 'TASK-716: a test word among others is weak now');
  assert.equal(isWeakReason('big refactor of the parser'), true, 'and so is size');
  assert.equal(isWeakReason('mockup pictures of the box'), false);
});

// TASK-716: the description of that launch named "[sub:]" in its words before the real tag, and the empty mention was read as the reason
test('every [sub: …] in the description is read: a mention of "[sub:]" before the real tag does not hide it', () => {
  const said = subTagOf('TASK-9 [~60m] explain the [sub:] tag in the guide and in the help window [sub: hooks: edits record-agent and credit-first hook code]');
  assert.equal(said.problem, '');
  assert.equal(said.creditReason, 'hooks: edits record-agent and credit-first hook code');
  assert.equal(said.description, 'TASK-9 [~60m] explain the [sub:] tag in the guide and in the help window', 'only the tag taken leaves');
  assert.equal(subTagOf('TASK-9 [sub: hooks: edits the hook] build, see [sub: …]').creditReason, 'hooks: edits the hook', 'a mention after it');
  assert.equal(subTagOf('TASK-9 [sub:] build [sub: needs tests]').problem, 'kind', 'none taken: the last one that says something is answered');
});

test('a launch is refused while the credit is first, ready and has a free place, with what to do', () => {
  const said = refusal(ready());
  assert.match(said, /the owner's choice is Console credit first, and a place is free there, so this agent was not started/);
  assert.match(said, /credit-ok label and a full description/);
  assert.match(said, /If the build itself truly needs what a run there lacks, start the agent again with the reason in its description\. Only what the build itself needs counts, written as \[sub: kind: what\]: browser \(it makes pictures, a mockup or a recording\), network, ssh, outside \(files outside the repo\), hooks \(hooks, settings, keys or rules files\), release, unfinished \(an agent's unfinished worktree\)\./);
  assert.doesNotMatch(said, /was not taken/);
  assert.match(refusal(ready(), {}, {}, tag('browser: ab')), /The \[sub: …\] reason given was not taken: it must be \[sub: kind: what\], with 3 or more characters after the kind and 80 at most in all\./, 'a bad reason is said');
});

test('a reason with no kind is refused with the words of the closed list', () => {
  assert.equal(refusal(ready(), {}, {}, tag('needs browser tests')), "AgentDesk: the owner's choice is Console credit first, and a place is free there, so this agent was not started. Give the task the credit-ok label and a full description of its own, and the monitor starts it. The [sub: …] reason given was not taken: it names no accepted kind. Only what the build itself needs counts, written as [sub: kind: what]: browser (it makes pictures, a mockup or a recording), network, ssh, outside (files outside the repo), hooks (hooks, settings, keys or rules files), release, unfinished (an agent's unfinished worktree). Tests, browser tests, checks, git, a worktree, commands, size or speed are no reason: a run there edits files, and the reviewer runs the tests and looks at the page.");
});

test('a weak word after a kind is named, with what to do', () => {
  assert.match(refusal(ready(), {}, {}, tag('browser: page checks')), /The \[sub: …\] reason given was not taken: after `browser:` it names tests or checks, which are the reviewer's\. Say what the build itself does, or label the task credit-ok\.$/);
  assert.match(refusal(ready(), {}, {}, tag('hooks: big change')), /after `hooks:` it names size or speed, which is no reason\. Say what the build itself does/);
  assert.match(refusal(ready(), {}, {}, tag('rules: git commits')), /after `rules:` it names git, a worktree or commands/);
  assert.equal(refusal(ready(), {}, {}, tag('browser: mockup pictures')), '', 'a reason that is taken: no refusal');
  assert.equal(refusal(ready({ isReady: false }), {}, {}, tag('browser: tests')), '', 'the credit cannot take it: a weak reason passes');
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
  assert.equal(refusal(ready(), {}, {}, null, { isBuilt: () => true }), '', 'a second executor on a task built on the subscription before: a fix round, gate or merge');
  assert.equal(refusal(ready({ tried: ['TASK-9'] })), '', 'it ran on the credit once: it never starts there again');
  assert.equal(refusal(ready({ tried: ['TASK-009'] })), '', 'the same, zero-padded');
  assert.equal(refusal(ready(), {}, {}, null, { taskOf: () => ({ status: 'In Progress' }) }), '', 'not To Do');
  for (const label of ['hold', 'needs-decision', 'later', 'mockup']) assert.equal(refusal(ready(), {}, {}, null, { taskOf: () => ({ status: 'To Do', labels: [label] }) }), '', label);
  assert.equal(refusal(ready(), {}, {}, null, { taskOf: () => ({ status: 'To Do', dependencies: ['TASK-3'] }), isCompleted: () => false }), '', 'a dependency not on main yet');
  assert.match(refusal(ready(), {}, {}, null, { taskOf: () => ({ status: 'To Do', dependencies: ['TASK-3'] }) }), /not started/, 'a completed dependency');
  assert.equal(refusal(ready(), { tasks: ['TASK-8'] }), '', 'a task not in the backlog');
  assert.equal(refusal(ready(), { tasks: ['TASK-9', 'TASK-8'] }), '', 'one of its tasks the credit would not take');
  assert.equal(refusal(ready(), {}, {}, null, { isBuilt: undefined }), '', 'nothing to look at: no refusal');
  assert.equal(refusal(ready({ tried: undefined })), '', 'no record of what ran there');
});

test('launches that are never asked about', () => {
  assert.equal(isExempt({ tool_input: { description: 'TASK-9 build', subagent_type: 'fork' } }), true, 'a fork');
  assert.equal(isExempt({ agent_id: 'a1', tool_input: { description: 'TASK-9 build' } }), true, 'started by an agent');
  assert.equal(isExempt({ tool_input: { description: 'TASK-9 build', resume: 'a1' } }), true, 'an agent that goes on');
  for (const type of ['claude-code-guide', 'web-fetch', 'Explore', 'Plan', 'statusline-setup']) assert.equal(isExempt({ tool_input: { description: 'TASK-9 look', subagent_type: type } }), true, type);
  assert.equal(isExempt({ tool_input: { description: 'TASK-9 build [sub: browser: mockup pictures]' } }), false, 'TASK-716: a reason is asked about too, to know whether it bypassed');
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

test('the hook lets [sub: kind: what] start; the tag leaves the note and the reason is kept for the row', async (t) => {
  const { start, launches, run, project } = await setup(t);
  const out = await start({ description: 'TASK-9 [~30m] build the filter [sub: browser: mockup pictures]', subagent_type: 'general-purpose' });
  assert.doesNotMatch(out, DENY);
  const [saved] = Object.values(launches());
  assert.equal(saved.description, 'TASK-9 build the filter');
  assert.equal(saved.creditReason, 'browser: mockup pictures');
  assert.equal(saved.expectedMs, 30 * 60000);
  assert.equal(saved.task, 'TASK-9');
  await run({ hook_event_name: 'SubagentStart', agent_id: 'agent1', agent_type: 'general-purpose' });
  const [row] = Object.values(readJson(path.join(project.stateDir, 'agents.json')));
  assert.equal(row.creditReason, 'browser: mockup pictures', 'kept on the agent\'s row');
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
  assert.doesNotMatch(await start({ description: 'TASK-9 build [sub: browser: needs a browser for the pictures]' }), note, 'the reason is given');
  assert.match(await start({ description: 'TASK-9 build [sub: browser: needs the tests]' }), note, 'a weak reason is none');
  assert.match(await start({ description: 'TASK-9 build [sub: needs a browser]' }), note, 'a reason with no kind is none');
  assert.doesNotMatch(await start({ description: 'TASK-9 [review] the diff' }), note, 'not a build');
  const off = await setup(t, { enabled: false, started: true });
  assert.doesNotMatch(await off.start({ description: 'TASK-9 build the filter' }), note, 'the credit is off');
});

test('the hook refuses a first build whose [sub: …] reason names no kind, or a weak word after one, and lets a real reason start', async (t) => {
  const { start, launches } = await setup(t);
  const out = await start({ description: 'TASK-9 [~30m] build the filter [sub: needs browser tests]', subagent_type: 'general-purpose' });
  assert.match(out, DENY);
  assert.match(out, /reason given was not taken: it names no accepted kind/);
  assert.deepEqual(launches(), {}, 'a refused launch takes no place');
  const weak = await start({ description: 'TASK-9 build the filter [sub: browser: page checks]' });
  assert.match(weak, DENY);
  assert.match(weak, /after `browser:` it names tests or checks, which are the reviewer's/);
  assert.deepEqual(launches(), {});
  assert.doesNotMatch(await start({ description: 'TASK-9 build the filter [sub: browser: mockup pictures]' }), DENY);
});

// TASK-716: a reason is kept only when the launch would have been refused without it, so places full or a fix round is no bypass
test('the hook keeps no reason on a launch the credit would not have held: the row shows only real bypasses', async (t) => {
  const { start, launches } = await setup(t, { credit: ready({ isReady: false }) });
  assert.doesNotMatch(await start({ description: 'TASK-9 build the filter [sub: needs tests and git worktree]' }), DENY, 'the credit cannot take it now');
  assert.doesNotMatch(await start({ description: 'TASK-9 build the filter [sub: browser: mockup pictures]' }), DENY, 'a good reason, not needed');
  const saved = Object.values(launches());
  assert.equal(saved.length, 2);
  for (const one of saved) {
    assert.equal(one.description, 'TASK-9 build the filter', 'the tag still leaves the note');
    assert.equal(one.creditReason, undefined);
  }
  const full = await setup(t, { credit: ready({ atOnce: 1, runs: [{ task: 'TASK-1', phase: 'working' }] }) });
  assert.doesNotMatch(await full.start({ description: 'TASK-9 build the filter [sub: hooks: edits session-guard.js]' }), DENY);
  assert.equal(Object.values(full.launches())[0].creditReason, undefined, 'places full: no bypass');
});

test('the hook: a reason on a second build is no bypass', async (t) => {
  const { start, project, launches } = await setup(t);
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({ 'exec-task-9-a1': { id: 'exec-task-9-a1', role: 'executor', task: 'TASK-9', status: 'done', agentId: 'a1', recordedBy: 'hook', startedAt: new Date(Date.now() - 3600000).toISOString() } }));
  assert.doesNotMatch(await start({ description: 'TASK-9 fix the findings [sub: needs tests and git worktree]' }), DENY, 'a fix round is never refused');
  assert.doesNotMatch(await start({ description: 'TASK-9 fix the findings [sub: browser: mockup pictures]' }), DENY);
  for (const one of Object.values(launches())) assert.equal(one.creditReason, undefined);
});

test('the hook refuses a bad reason and says why', async (t) => {
  const { start, launches } = await setup(t);
  const out = await start({ description: 'TASK-9 build [sub: browser: ab]' });
  assert.match(out, DENY);
  assert.match(out, /reason given was not taken: it must be \[sub: kind: what\], with 3 or more characters after the kind and 80 at most in all/);
  assert.deepEqual(launches(), {});
});

// B2 of TASK-716: a done review, research or plan row no longer holds the task from the credit, so the hook refuses its build; a working one does
test('the hook: a done research or plan row does not stop the refusal of a first build; one at work does', async (t) => {
  const { start, project } = await setup(t);
  const rows = (status, role) => fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({ [`${role}-task-9`]: { id: `${role}-task-9`, role, task: 'TASK-9', status, agentId: 'r1', recordedBy: 'hook', startedAt: new Date(Date.now() - 3600000).toISOString(), updatedAt: new Date().toISOString() } }));
  for (const role of ['researcher', 'planner', 'reviewer']) {
    rows('done', role);
    assert.match(await start({ description: 'TASK-9 build the filter' }), DENY, `a done ${role}: the credit takes the build`);
    rows('working', role);
    assert.doesNotMatch(await start({ description: 'TASK-9 build the filter' }), DENY, `a ${role} at work: the credit would not take it`);
  }
});

// the review of TASK-716: a look-only row that is not truly at work let a first build pass with no reason on record
test('the hook: a stopped, failed or silent look-only row does not let a first build pass; a valid tag then keeps its reason', async (t) => {
  const { start, project, launches } = await setup(t);
  const old = new Date(Date.now() - 3 * 3600000).toISOString();
  const rows = {
    stopped: { role: 'researcher', status: 'stopped' },
    failed: { role: 'reviewer', status: 'failed' },
    silent: { role: 'planner', status: 'working', inTool: true, updatedAt: old, lastActivity: old },
    stale: { role: 'researcher', status: 'working', updatedAt: old, lastActivity: old },
  };
  for (const [name, extra] of Object.entries(rows)) {
    fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({ 'look-task-9': { id: 'look-task-9', task: 'TASK-9', agentId: 'r1', recordedBy: 'hook', startedAt: old, ...extra } }));
    assert.match(await start({ description: 'TASK-9 build the filter' }), DENY, `${name}: refused under credit first`);
  }
  assert.deepEqual(launches(), {});
  assert.doesNotMatch(await start({ description: 'TASK-9 build the filter [sub: browser: mockup pictures]' }), DENY);
  assert.deepEqual(Object.values(launches()).map((one) => one.creditReason), ['browser: mockup pictures'], 'the bypass is on record');
});

test('creditFirstRefusal agrees with the credit: a row that holds the task stops the refusal', () => {
  const row = (role, status) => ({ r1: { id: 'r1', role, status, task: 'TASK-9' } });
  const fresh = new Date().toISOString();
  assert.equal(refusal(ready(), {}, { r1: { id: 'r1', role: 'researcher', status: 'working', task: 'TASK-9', updatedAt: fresh } }), '', 'one at work holds it');
  assert.match(refusal(ready(), {}, row('researcher', 'done')), /not started/, 'a done researcher holds nothing');
  assert.match(refusal(ready(), {}, row('planner', 'done')), /not started/);
  assert.match(refusal(ready(), {}, row('researcher', 'working')), /not started/, 'a working row with no sign of life at all is gone');
  for (const status of ['stopped', 'failed', 'silent']) assert.match(refusal(ready(), {}, row('reviewer', status)), /not started/, `a ${status} reviewer leaves no build work: it holds nothing`);
  const old = new Date(Date.now() - 3 * 3600000).toISOString();
  assert.equal(refusal(ready(), {}, { r1: { id: 'r1', role: 'researcher', status: 'working', task: 'TASK-9', recordedBy: 'hook', agentId: 'a', updatedAt: fresh, lastActivity: fresh } }), '', 'one truly at work holds it');
  assert.match(refusal(ready(), {}, { r1: { id: 'r1', role: 'researcher', status: 'working', task: 'TASK-9', recordedBy: 'hook', agentId: 'a', updatedAt: old, lastActivity: old } }), /not started/, 'a stale one holds nothing');
  assert.match(refusal(ready(), {}, { r1: { id: 'r1', role: 'planner', status: 'working', task: 'TASK-9', recordedBy: 'hook', agentId: 'a', inTool: true, updatedAt: old, lastActivity: old } }), /not started/, 'one presumed gone holds nothing');
  assert.equal(refusal(ready(), {}, row('executor', 'working')), '', 'an executor at work');
  const asked = { credit: ready(), launch: launch(), agents: {}, ...BACKLOG };
  assert.equal(isHeldForCredit(asked), true);
  assert.equal(isHeldForCredit({ ...asked, credit: ready({ results: 6 }) }), false);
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
