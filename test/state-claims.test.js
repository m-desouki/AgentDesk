// The record at the owner's prompt, and the check of the coordinator's state words against it (TASK-539, lib/state-claims.js,
// hooks/session-guard.js). The check is silent on every doubt, so most of what follows is what it leaves alone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { PLUGIN_DIR, git, makeStartedProject, projectEnv, readJson } = require('./helpers');
const { claimsIn, mismatchOf, SNAPSHOT_HEAD } = require('../plugin/monitor/lib/state-claims');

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

const writeTask = (project, id, status) => {
  const dir = path.join(project.root, 'backlog', 'tasks');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id.toLowerCase()} - Sample.md`), `---\nid: ${id}\ntitle: Sample\nstatus: ${status}\ncreated_date: '${ago(MINUTE)}'\nlabels: []\ndependencies: []\n---\n\ntext\n`);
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
  assert.equal(stopAt(project, 'TASK-5 شغالة.'), '');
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
  assert.equal(mismatchOf({ state: 'merged' }, null), '', 'a task that is not in the backlog');
});
