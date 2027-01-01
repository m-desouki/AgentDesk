// The record at the owner's prompt, and the check of the coordinator's state words against it (TASK-539, lib/state-claims.js,
// hooks/session-guard.js). The check is silent on every doubt, so most of what follows is what it leaves alone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { PLUGIN_DIR, git, makeStartedProject, projectEnv, readJson } = require('./helpers');
const { claimsIn, mismatchOf, SNAPSHOT_HEAD } = require('../plugin/monitor/lib/state-claims');
const { changeCredit, creditFile } = require('../plugin/monitor/lib/credit-spend');

const { hooks } = readJson(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'));
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const MINUTE = 60000;

const run = (project, event) => {
  const command = hooks[event.hook_event_name][0].hooks[0].command;
  const result = spawnSync('sh', ['-c', command], {
    cwd: project.root, encoding: 'utf8', timeout: 30000,
    input: JSON.stringify({ session_id: 's1', cwd: project.root, ...event }),
    env: projectEnv(project, { CLAUDE_PLUGIN_ROOT: PLUGIN_DIR, CLAUDE_PROJECT_DIR: project.root }),
  });
  assert.deepEqual([result.status, result.stderr], [0, '']);
  return result.stdout ? JSON.parse(result.stdout) : null;
};
const snapshotAt = (project, event = {}) => {
  const output = run(project, { hook_event_name: 'UserPromptSubmit', prompt: 'go on', ...event });
  const context = output ? output.hookSpecificOutput.additionalContext : '';
  return context.split('\n\n').find((part) => part.startsWith(SNAPSHOT_HEAD)) || '';
};
// The reason of a refusal that is about a state word, '' for any other end of the turn.
const stopAt = (project, message, event = {}) => {
  const output = run(project, { hook_event_name: 'Stop', last_assistant_message: message, background_tasks: [], session_crons: [], ...event });
  const reason = output && output.decision === 'block' ? output.reason : '';
  return reason.includes('a state that the record does not show') ? reason : '';
};

const writeTask = (project, id, status, labels = []) => {
  const dir = path.join(project.root, 'backlog', 'tasks');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id.toLowerCase()} - Sample.md`), `---\nid: ${id}\ntitle: Sample\nstatus: ${status}\ncreated_date: '${ago(MINUTE)}'\nlabels: [${labels.join(', ')}]\ndependencies: []\n---\n\ntext\n`);
};
const writeState = (project, name, value) => fs.writeFileSync(path.join(project.stateDir, name), JSON.stringify(value));
const agent = (task, extra = {}) => ({ id: `exec-${task}`, role: 'executor', status: 'working', task, note: `${task} build it`, startedAt: ago(5 * MINUTE), updatedAt: ago(5 * MINUTE), agentId: `a-${task}`, session: 's1', recordedBy: 'hook', ...extra });
const withAgents = (project, ...rows) => writeState(project, 'agents.json', Object.fromEntries(rows.map((row) => [row.id, row])));

// TASK-5 has a branch with a commit that main does not have; TASK-6 was merged.
const makeProject = (config = {}) => {
  const project = makeStartedProject({ withGit: true, config });
  const commit = (name) => { fs.writeFileSync(path.join(project.root, name), name); git(project.root, 'add', name); git(project.root, 'commit', '-q', '-m', name); };
  git(project.root, 'checkout', '-q', '-b', 'task-6'); commit('six');
  git(project.root, 'checkout', '-q', 'main');
  git(project.root, 'merge', '-q', '--no-ff', '-m', 'Merge TASK-6: branch task-6', 'task-6');
  git(project.root, 'checkout', '-q', '-b', 'task-5'); commit('five');
  git(project.root, 'checkout', '-q', 'main');
  writeTask(project, 'TASK-5', 'In Progress');
  writeTask(project, 'TASK-6', 'In Progress');
  return project;
};

test('the snapshot names tasks in progress, agents, the last gate and the credit, and stays small', () => {
  const project = makeProject();
  for (let n = 10; n < 40; n += 1) writeTask(project, `TASK-${n}`, 'In Progress');
  withAgents(project, ...Array.from({ length: 12 }, (_, n) => agent(`TASK-${n + 10}`)), agent('TASK-9', { status: 'done', endedAt: ago(MINUTE) }));
  writeState(project, 'checks.json', { 'TASK-6': { task: 'TASK-6', result: 'passed', finishedAt: ago(12 * MINUTE) }, 'TASK-5': { task: 'TASK-5', result: 'failed', finishedAt: ago(90 * MINUTE) } });
  const said = snapshotAt(project);
  assert.match(said, /^AgentDesk record now: In Progress: TASK-5, TASK-6, TASK-10, TASK-11, TASK-12 \+27 more\. Agents working: 12 \(TASK-10, .* \+7 more\)\. Last gate: TASK-6 passed 1[23] min ago\. Console credit: off\.$/);
  assert.ok(said.length < 400, String(said.length));
});

test('with the credit on, the snapshot tells the free places and the open tasks without credit-ok', () => {
  const project = makeProject();
  writeTask(project, 'TASK-7', 'To Do');
  writeTask(project, 'TASK-8', 'To Do');
  // the credit record of the test's own home: the same environment the hook gets
  const { AGENTDESK_HOME } = projectEnv(project);
  assert.ok(AGENTDESK_HOME, 'never the owner\'s record');
  changeCredit(project.root, { enabled: true }, { AGENTDESK_HOME });
  assert.match(snapshotAt(project), /Console credit: on, \$10\.00 left, 3 of 3 places free, 2 open tasks without credit-ok\.$/);
});

// TASK-659: only a task that could start counts, and the first builds that went past the credit with [sub: …] are counted
test('with the credit on, only tasks that could start count as without credit-ok, and first builds past the credit are told', () => {
  const project = makeProject({ language: 'en' }); // the count of [sub:] is in the project's language;
  writeTask(project, 'TASK-7', 'To Do'); // counts
  writeTask(project, 'TASK-8', 'To Do', ['hold']);
  writeTask(project, 'TASK-9', 'To Do', ['later']);
  writeTask(project, 'TASK-10', 'To Do', ['needs-decision']);
  writeTask(project, 'TASK-11', 'To Do'); // an agent works on it
  writeTask(project, 'TASK-12', 'To Do'); // ran on the credit once
  writeTask(project, 'TASK-13', 'To Do', ['credit-ok']);
  writeTask(project, 'TASK-14', 'To Do'); // counts
  const { AGENTDESK_HOME } = projectEnv(project);
  assert.ok(AGENTDESK_HOME, 'never the owner\'s record');
  changeCredit(project.root, { enabled: true }, { AGENTDESK_HOME });
  const file = creditFile(project.root, { AGENTDESK_HOME });
  assert.ok(file.startsWith(AGENTDESK_HOME));
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), tried: ['task-12'] })); // as the hook reads it: worksOn
  const build = (task, minutes, extra = {}) => agent(task, { id: `exec-${task}-${minutes}`, status: 'done', startedAt: ago(minutes * MINUTE), ...extra });
  withAgents(project, agent('TASK-11'),
    build('TASK-20', 50, { creditReason: 'needs tests and git worktree' }), build('TASK-20', 40), // one task: its first build counts once
    build('TASK-21', 30), build('TASK-22', 20, { creditReason: 'browser: mockup pictures' }),
    build('TASK-24', 45, { role: undefined, credit: true }), build('TASK-24', 15, { creditReason: 'hooks: edits x' }), // built on the credit first: its fix round is no first build
    agent('TASK-23', { id: 'rev-TASK-23', role: 'reviewer', creditReason: 'x y z' })); // no build
  // TASK-716: the kinds are named; a reason kept before the closed list has none
  assert.match(snapshotAt(project), /Console credit: on, \$10\.00 left, 3 of 3 places free, 2 open tasks without credit-ok, 2 of the last 4 first builds went past the credit with \[sub:\] \(1 browser, 1 no kind\)\.$/);
});

test('first builds past the credit are told by kind, most first, aliases as hooks, in the project\'s language', () => {
  const project = makeProject({ language: 'en' });
  const { AGENTDESK_HOME } = projectEnv(project);
  assert.ok(AGENTDESK_HOME, 'never the owner\'s record');
  changeCredit(project.root, { enabled: true }, { AGENTDESK_HOME });
  const reasons = ['hooks: edits a', 'rules: the skill', 'settings: hooks.json', 'browser: mockup pictures', 'browser: a recording', 'release: prepare 1.8.5', '', '', '', ''];
  withAgents(project, ...reasons.map((creditReason, i) => agent(`TASK-${30 + i}`, { id: `exec-TASK-${30 + i}`, status: 'done', startedAt: ago((60 - i) * MINUTE), ...(creditReason ? { creditReason } : {}) })));
  assert.match(snapshotAt(project), /6 of the last 10 first builds went past the credit with \[sub:\] \(3 hooks, 2 browser, 1 release\)\.$/);
  const ar = makeProject({ language: 'ar' });
  changeCredit(ar.root, { enabled: true }, projectEnv(ar));
  withAgents(ar, agent('TASK-40', { id: 'exec-TASK-40', status: 'done', startedAt: ago(5 * MINUTE), creditReason: 'needs a browser' }), agent('TASK-41', { id: 'exec-TASK-41', status: 'done', startedAt: ago(4 * MINUTE), creditReason: 'ssh: the remote runner' }));
  assert.match(snapshotAt(ar), /2 من آخر 2 بناءات أولى تجاوزت الرصيد بالصيغة \[sub:\] \(1 ssh، 1 بلا نوع\)\.$/);
});

test('no snapshot: nothing under way, a background result, or the reminders turned off', () => {
  const empty = makeStartedProject();
  assert.equal(snapshotAt(empty), '');
  const project = makeProject();
  assert.equal(snapshotAt(project, { prompt: '<task-notification>\n<task-id>x1</task-id>\n<status>completed</status>\n</task-notification>' }), '');
  assert.equal(snapshotAt(makeProject({ coordinatorReminders: false })), '');
});

test('a false state word is refused once, with what the record says', () => {
  const project = makeProject();
  const reason = stopAt(project, 'TASK-5 merged.');
  assert.match(reason, /TASK-5 "merged": its status is "In Progress" and its branch holds commits that are not in the main branch/);
  assert.equal(stopAt(project, 'TASK-5 merged.'), '', 'the same claim is said once');
});

test('the Arabic words count, before or after the id', () => {
  assert.match(stopAt(makeProject(), '- ✅ **TASK-5** اتدمجت دلوقتي.'), /TASK-5 "اتدمجت"/);
  assert.match(stopAt(makeProject(), 'دمجت TASK-5 في main.'), /TASK-5 "دمجت"/);
  const busy = makeProject();
  withAgents(busy, agent('TASK-5'));
  assert.match(stopAt(busy, 'TASK-5 خلصت.'), /an agent still works on it/);
});

test('never a second block in the same turn, none when the reminders are off', () => {
  assert.equal(stopAt(makeProject(), 'TASK-5 merged.', { stop_hook_active: true }), '');
  assert.equal(stopAt(makeProject({ coordinatorReminders: false }), 'TASK-5 merged.'), '');
});

test('a true claim passes: a merged task, a finished one, an agent at work', () => {
  const project = makeProject();
  assert.equal(stopAt(project, 'TASK-6 merged.\nTASK-6 done.'), '');
  writeTask(project, 'TASK-5', 'Done');
  assert.equal(stopAt(project, 'TASK-5 merged.'), '');
  writeTask(project, 'TASK-5', 'In Progress');
  withAgents(project, agent('TASK-5'));
  assert.equal(stopAt(project, 'TASK-5 running.'), '');
});

test('running: refused only when the last agent failed or was stopped and nothing works on it', () => {
  const project = makeProject();
  assert.equal(stopAt(project, 'TASK-5 running.'), '', 'no run on record: not known');
  withAgents(project, agent('TASK-5', { status: 'stopped', endedAt: ago(MINUTE) }));
  assert.equal(stopAt(project, 'TASK-5 running.', { background_tasks: [{ id: 'b', status: 'running', command: 'agentdesk merge TASK-5:task-5' }] }), '');
  assert.match(stopAt(project, 'TASK-5 لسه شغالة.'), /its last agent was stopped/);
});

test('passed: refused after a failed gate with no passing review since', () => {
  const project = makeProject();
  assert.equal(stopAt(project, 'TASK-5 passed.'), '', 'no gate on record');
  writeState(project, 'checks.json', { 'TASK-5': { task: 'TASK-5', result: 'failed', finishedAt: ago(10 * MINUTE), counts: { fail: 2 } } });
  assert.match(stopAt(project, 'TASK-5 نجحت.'), /its last gate failed/);
  withAgents(project, agent('TASK-5', { status: 'done', role: 'reviewer', endedAt: ago(MINUTE), verdict: 'pass', verdictAt: ago(MINUTE) }));
  assert.equal(stopAt(project, 'TASK-5 passed.'), '');
});

test('quoted, asked, negated, conditional, past and reported lines are no claims', () => {
  const lines = [
    '> TASK-5 merged.', '| TASK-5 | merged |', '## TASK-5 merged', 'TASK-5 merged?', 'TASK-5 اتدمجت؟', 'You wrote "TASK-5 merged."', 'المكتوب «TASK-5 اتدمجت».',
    '```\nTASK-5 merged.\n```', '`TASK-5 merged`', 'TASK-5 not merged.', 'TASK-5 مش اتدمجت.', 'If TASK-5 merged, I start the next one.', 'لما TASK-5 تخلص، TASK-5 اتدمجت.',
    'بعد ما TASK-5 اتدمجت، هبدأ.', 'Yesterday TASK-5 merged.', 'امبارح TASK-5 اتدمجت.', 'The report said TASK-5 merged.', 'The fix from TASK-5 is done.', 'TASK-5 done, the review runs now.',
    'TASK-5 review passed.', 'TASK-5 passed review.', 'مراجعة TASK-5 خلصت.', 'TASK-5 merged main into itself.', 'TASK-5 running the tests.', 'TASK-5 شغالة عندك دلوقتي ولا لأ',
    'TASK-5 status: In Progress.', 'see backlog/TASK-5 done.',
  ];
  for (const line of lines) assert.deepEqual(claimsIn(line), [], line);
});

test('the claims that are read', () => {
  const said = (line) => claimsIn(line).map((claim) => `${claim.id} ${claim.state}`);
  assert.deepEqual(said('TASK-5 is merged into main.'), ['TASK-5 merged']);
  assert.deepEqual(said('- TASK-5: done'), ['TASK-5 done']);
  assert.deepEqual(said('TASK-1.2 gate passed, TASK-7 next.'), ['TASK-1.2 passed']);
  assert.deepEqual(said('بوابة TASK-5 نجحت.'), ['TASK-5 passed']);
  assert.deepEqual(said('TASK-9 مش جاهزة. TASK-5 اتدمجت دلوقتي.'), ['TASK-5 merged'], 'a doubt in another sentence');
});

test('a gate still running is named only when the gate is named', () => {
  const facts = { status: 'In Progress', merged: false, gate: 'running' };
  assert.equal(mismatchOf({ state: 'passed', gate: false }, facts), '');
  assert.match(mismatchOf({ state: 'passed', gate: true }, facts), /still running/);
  assert.match(mismatchOf({ state: 'passed', gate: true }, { ...facts, gateQueued: true }), /gate is still waiting for its turn$/);
  assert.equal(mismatchOf({ state: 'merged' }, null), '', 'a task that is not in the backlog');
});

test('merged work that reached main another way is never refused', () => {
  const project = makeProject();
  const run = (...args) => git(project.root, ...args);
  const commit = (name) => { fs.writeFileSync(path.join(project.root, name), name); run('add', name); run('commit', '-q', '-m', name); };
  const branch = (name, file) => { run('checkout', '-q', '-b', name); commit(file); run('checkout', '-q', 'main'); };
  for (const n of [20, 21, 22, 23]) writeTask(project, `TASK-${n}`, 'In Progress');
  branch('task-20', 'squashed');
  run('merge', '-q', '--squash', 'task-20'); run('commit', '-q', '-m', 'TASK-20: title (#12)');
  branch('task-21', 'picked'); commit('newer'); run('cherry-pick', 'task-21');
  branch('credit/task-22-abc', 'attempt'); commit('by-hand');
  branch('task-23', 'pushed'); run('update-ref', 'refs/remotes/origin/task-23', 'refs/heads/task-23');
  for (const n of [20, 21, 22, 23]) assert.equal(stopAt(project, `TASK-${n} merged.`), '', `TASK-${n}`);
});

test('lines under a header of a plan, a goal or a condition are no claims', () => {
  const lines = [
    'TASK-574 passed, gate failed.', 'To close this, TASK-571 merged.', 'Left to do, TASK-571 merged.', 'الباقي — TASK-571 merged.', 'المطلوب: الدمج. TASK-571 اتدمجت.',
    'Once the gate passes:\n- TASK-571 merged', 'بعد البوابة:\n- TASK-571 اتدمجت', 'Plan for tonight:\n1. TASK-571 merged\n2. TASK-570 done',
    'الهدف:\n✅ TASK-571 اتدمجت', 'Not yet:\n- TASK-571 merged', 'اللي لسه ما خلصش:\n- TASK-570 خلصت', '**Goal:**\n\n- TASK-571 merged',
    '## Plan\n- TASK-571 merged', 'لما تخلص البوابة:\n- TASK-571 اتدمجت', 'Plan:\n- first:\n- TASK-571 merged',
  ];
  for (const line of lines) assert.deepEqual(claimsIn(line), [], line);
  for (const line of ['Plan:\n- TASK-1 later\n\n- TASK-5 merged.', 'الهدف:\n- TASK-1\nالحالة:\n- TASK-5 اتدمجت']) assert.deepEqual(claimsIn(line).map((claim) => claim.id), ['TASK-5'], line);
});

test('a bare «شغالة» is never read as running', () => {
  for (const line of ['TASK-5 شغالة.', 'TASK-5 شغال', 'TASK-5 شغالة دلوقتي.', 'شغالة TASK-5.']) assert.deepEqual(claimsIn(line), [], line);
  assert.deepEqual(claimsIn('TASK-5 لسه شغالة.').map((claim) => claim.state), ['running']);
});
