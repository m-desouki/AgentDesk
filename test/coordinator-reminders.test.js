// The reminders to the coordinator about its own rules (hooks/session-guard.js): a task status that does not match who works on it
// (lib/status-reminder.js), git stash in a repository with several worktrees (lib/shared-stash.js), and a new kind of hook error
// (lib/hooks-log-health.js). Each one is said once, blocks nothing, and is silent for a subagent and without a monitor.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { withoutRole, PLUGIN_DIR, filterOnlyRoot, git, makeStartedProject: makeProject, projectEnv, readJson, tmpDir } = require('./helpers');
const { loadConfig } = require('../plugin/monitor/lib/config');

const { hooks } = readJson(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'));
const PROMPT = hooks.UserPromptSubmit[0].hooks[0].command;
const AFTER_BASH = hooks.PostToolUse.find((entry) => entry.matcher === 'Bash').hooks[0].command;
const HOUR = 3600 * 1000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();

// Runs the command of hooks.json as the harness does; the context it adds, '' for silence.
const run = (project, command, event, { root = PLUGIN_DIR, env = {} } = {}) => {
  const result = spawnSync('sh', ['-c', command], {
    cwd: project.root, encoding: 'utf8', timeout: 30000,
    input: JSON.stringify({ session_id: 's1', cwd: project.root, ...event }),
    env: projectEnv(project, { CLAUDE_PLUGIN_ROOT: root, CLAUDE_PROJECT_DIR: project.root, ...env }),
  });
  assert.deepEqual([result.status, result.stderr], [0, '']);
  if (!result.stdout) return '';
  const output = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(output), ['hookSpecificOutput'], 'a reminder only: nothing is refused');
  assert.deepEqual(Object.keys(output.hookSpecificOutput).sort(), ['additionalContext', 'hookEventName']);
  return withoutRole(output.hookSpecificOutput.additionalContext);
};
const prompt = (project, event = {}, options) => run(project, PROMPT, { hook_event_name: 'UserPromptSubmit', prompt: 'go on', ...event }, options);

// A project whose button watcher is alive, so a prompt says nothing else.
const quietProject = (options) => {
  const project = makeProject(options);
  fs.mkdirSync(path.join(project.stateDir, 'run'), { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'run', 'button-watcher.json'), JSON.stringify({ pid: 1, at: new Date().toISOString() }));
  return project;
};
const writeTask = (folder, id, status, { updated = ago(20 * HOUR), labels = [], dependencies = [] } = {}) => {
  const dir = path.join(folder, 'backlog', 'tasks');
  fs.mkdirSync(dir, { recursive: true });
  const list = (key, values) => (values.length ? `${key}:\n${values.map((value) => `  - ${value}`).join('\n')}` : `${key}: []`);
  fs.writeFileSync(path.join(dir, `${id.toLowerCase()} - Sample.md`), `---\nid: ${id}\ntitle: Sample\nstatus: ${status}\ncreated_date: '${ago(40 * HOUR)}'\nupdated_date: '${updated}'\n${list('labels', labels)}\n${list('dependencies', dependencies)}\n---\n\ntext\n`);
};
const writeState = (project, name, value) => { fs.mkdirSync(project.stateDir, { recursive: true }); fs.writeFileSync(path.join(project.stateDir, name), JSON.stringify(value)); };
const agent = (task, extra = {}) => ({ id: 'exec-1', role: 'executor', status: 'working', task, note: `${task} build it`, startedAt: ago(5 * 60000), updatedAt: ago(5 * 60000), agentId: 'a1', session: 's1', recordedBy: 'hook', ...extra });
const withAgent = (project, row) => writeState(project, 'agents.json', { [row.id]: row });

// ---- a task status that does not match ----
test('To Do while an agent builds it: said once, again only after the task has left To Do', () => {
  const project = quietProject();
  writeTask(project.root, 'TASK-12', 'To Do');
  withAgent(project, agent('TASK-12'));
  assert.match(prompt(project), /^AgentDesk reminder: TASK-12 is still "To Do" .*backlog task edit <n> -s "In Progress"/);
  assert.equal(prompt(project), '');
  assert.equal(prompt(project, { session_id: 's2' }), '');
  writeTask(project.root, 'TASK-12', 'In Progress', { updated: ago(0) });
  assert.equal(prompt(project), '');
  writeTask(project.root, 'TASK-12', 'To Do');
  assert.match(prompt(project), /TASK-12 is still "To Do"/, 'a new case');
});

test('To Do: silent while the agent has just started, only looks or plans, belongs to another session, or the task is held', () => {
  const silent = (row, task = {}) => {
    const project = quietProject();
    writeTask(project.root, 'TASK-12', 'To Do', task);
    withAgent(project, agent('TASK-12', row));
    assert.equal(prompt(project), '', JSON.stringify([row, task]));
  };
  for (const row of [{ startedAt: ago(30000) }, { role: 'researcher' }, { role: 'planner' }, { role: 'reviewer' }, { status: 'done' }, { session: 's9' }, { sideOf: 'TASK-12' }, { startedAt: ago(9 * HOUR), updatedAt: ago(9 * HOUR) }]) silent(row);
  for (const labels of [['later'], ['needs-decision'], ['mockup'], ['visual']]) silent({}, { labels });
});

test('In Progress with nobody on it for hours: said once, several tasks in one line', () => {
  const project = quietProject();
  for (let n = 1; n <= 7; n += 1) writeTask(project.root, `TASK-${n}`, 'In Progress');
  withAgent(project, agent('TASK-1', { status: 'done', startedAt: ago(21 * HOUR), updatedAt: ago(20 * HOUR), endedAt: ago(20 * HOUR) }));
  assert.match(prompt(project), /^AgentDesk reminder: TASK-1, TASK-2, TASK-3, TASK-4, TASK-5 and 2 more are "In Progress", but nobody has worked on them for over 12 hours/);
  assert.equal(prompt(project), '');
});

test('In Progress: silent when it changed lately, somebody is on it, or something says why it waits', () => {
  const check = (prepare, task = {}, expected = '') => {
    const project = quietProject();
    writeTask(project.root, 'TASK-12', 'In Progress', task);
    prepare(project);
    const said = prompt(project);
    if (expected) assert.match(said, expected); else assert.equal(said, '', String(prepare));
  };
  check(() => {}, {}, /TASK-12 is "In Progress"/);
  check(() => {}, { updated: ago(11 * HOUR) });
  check(() => {}, { labels: ['later'] });
  check((project) => withAgent(project, agent('TASK-12')));
  check((project) => withAgent(project, agent('TASK-3', { alsoTasks: ['TASK-12'] })));
  check((project) => withAgent(project, agent('TASK-12', { status: 'done', endedAt: ago(HOUR) })));
  check((project) => writeState(project, 'deferred-tasks.json', ['TASK-12']));
  check((project) => writeState(project, 'user-actions.json', { key: { id: 'key', title: 'Give the key', detail: 'for TASK-12', status: 'open', createdAt: ago(30 * HOUR) } }));
  check((project) => writeState(project, 'user-actions.json', { key: { id: 'key', title: 'For TASK-120', status: 'open', createdAt: ago(30 * HOUR) } }), {}, /TASK-12 is/);
  check((project) => writeTask(project.root, 'TASK-9', 'To Do'), { dependencies: ['TASK-9'] });
  check((project) => writeTask(project.root, 'TASK-9', 'Done'), { dependencies: ['TASK-9'] }, /TASK-12 is/);
  const ended = { status: 'done', startedAt: ago(21 * HOUR), updatedAt: ago(20 * HOUR), endedAt: ago(20 * HOUR) };
  check((project) => { writeTask(project.root, 'TASK-9', 'To Do'); withAgent(project, agent('TASK-12', { ...ended, waitingOn: 'TASK-9' })); });
  check((project) => {
    const dir = path.join(project.root, 'backlog', 'decisions');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'decision-1 - x.md'), `---\nid: decision-1\ntitle: Which library for TASK-12\ndate: '${ago(30 * HOUR)}'\nstatus: proposed\n---\n`);
  });
});

test('a status the task has in a worktree counts: its agent moved it there', () => {
  const project = quietProject({ withGit: true });
  const linked = path.join(tmpDir('linked-'), 'wt');
  git(project.root, 'worktree', 'add', '-q', '-b', 'work', linked);
  writeTask(project.root, 'TASK-12', 'To Do');
  writeTask(linked, 'TASK-12', 'In Progress');
  withAgent(project, agent('TASK-12'));
  assert.equal(prompt(project), '');
  writeTask(linked, 'TASK-12', 'To Do');
  assert.match(prompt(project), /TASK-12 is still "To Do"/);
});

// ---- git stash ----
const stash = (project, command, { event = {}, ...options } = {}) => run(project, AFTER_BASH, { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '' }, ...event }, options);
const twoWorktrees = (options) => {
  const project = makeProject({ withGit: true, ...options });
  project.linked = path.join(tmpDir('linked-'), 'wt');
  git(project.root, 'worktree', 'add', '-q', '-b', 'work', project.linked);
  return project;
};

test('work on Console credit that stopped by itself is said at the next prompt, each stop once a session', () => {
  const project = quietProject(); const spend = require('../plugin/monitor/lib/credit-spend');
  const env = { ...process.env, ...projectEnv(project, {}) }; const root = loadConfig({ cwd: project.root, env: { CLAUDE_PROJECT_DIR: project.root } }).root;
  const say = (event) => prompt(project, event);
  assert.equal(say(), '');
  spend.changeCredit(root, { enabled: true, capUsd: 50 }, env);
  const fail = (n) => { spend.reserve(root, { id: `r${n}`, task: `TASK-${n}`, model: 'sonnet', reserveUsd: 1.38, agreedUsd: 50 }, env); spend.settle(root, `r${n}`, { spentUsd: 0.1, basis: 'reported', outcome: 'error' }, env); };
  fail(1); assert.equal(say(), '');
  fail(2); assert.match(say(), /credit stopped by itself: two tasks in a row failed\. .*says yes/);
  assert.equal(say(), '', 'once'); assert.notEqual(say({ session_id: 's2' }), '');
  spend.changeCredit(root, { stopped: '' }, env); assert.equal(say(), '');
  fail(3); fail(4); assert.notEqual(say(), '', 'another stop');
  spend.changeCredit(root, { stopped: 'owner' }, env); assert.equal(say({ session_id: 's3' }), '');
});

test('git stash with more than one worktree: said once a session, from any of them', () => {
  const project = twoWorktrees();
  assert.match(stash(project, 'git stash'), /^AgentDesk reminder: this repository has 2 worktrees, and they all share one git stash/);
  assert.equal(stash(project, 'git stash pop'), '');
  assert.match(stash(project, `cd ${project.linked} && git stash push -m x`, { event: { session_id: 's2' } }), /2 worktrees/);
  assert.match(stash(project, `git -C ${project.linked} stash -u 2>/dev/null`, { event: { session_id: 's3' } }), /2 worktrees/);
});

test('git stash: silent when it only reads, is only mentioned, or nobody shares the stash', () => {
  const project = twoWorktrees();
  const other = tmpDir('other-repo-');
  git(other, 'init', '-q');
  for (const command of ['git stash list', 'git stash show -p', 'git log --grep "git stash"', 'echo "git stash"', "cat <<'X'\ngit stash\nX", `cd ${other} && git stash`, 'cd "$SCRATCH" && git stash', 'git stash --help']) assert.equal(stash(project, command), '', command);
  assert.equal(stash(makeProject({ withGit: true }), 'git stash'), '', 'one worktree');
  fs.rmSync(project.linked, { recursive: true });
  assert.equal(stash(project, 'git stash'), '', 'the other worktree is gone');
});

test('git stash: node does not start for a subagent, nor for a command without it', (t) => {
  const project = twoWorktrees();
  const root = filterOnlyRoot(t);
  assert.equal(stash(project, 'git stash', { root, event: { agent_id: 'a1' } }), '');
  assert.equal(stash(project, 'git status', { root }), '');
  assert.equal(stash(project, 'git stash', { event: { agent_id: 'a1', run_in_background: true } }), '', 'nor does it speak when node runs for another reason');
});

// ---- a new kind of hook error ----
const logErrors = (project, ...lines) => {
  fs.mkdirSync(path.join(project.stateDir, 'logs'), { recursive: true });
  fs.appendFileSync(path.join(project.stateDir, 'logs', 'hooks.log'), lines.map((line) => `${new Date().toISOString()} ${line}\n`).join(''));
};

test('a hook error that repeats is said once a session; another kind is said', () => {
  const project = quietProject();
  logErrors(project, "PreToolUse: ENOENT: no such file, open '/Users/dev/my-app/a-1.tmp'");
  assert.match(prompt(project), /1 new error line in the hooks log .*not said again in this session/s);
  logErrors(project, "PreToolUse: ENOENT: no such file, open '/Users/dev/my-app/b-22.tmp'");
  assert.equal(prompt(project), '', 'only the path differs');
  logErrors(project, 'PreToolUse: ENOENT: no such file, open \'/x\'', 'Stop: lock not taken after 3000 ms');
  assert.match(prompt(project), /1 new error line .*the newest: "Stop: lock not taken/s);
  logErrors(project, 'Stop: lock not taken after 3017 ms');
  assert.equal(prompt(project), '');
});

// ---- all three ----
const everyCase = (options) => {
  const project = twoWorktrees(options);
  fs.mkdirSync(path.join(project.stateDir, 'run'), { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'run', 'button-watcher.json'), JSON.stringify({ pid: 1, at: new Date().toISOString() }));
  writeTask(project.root, 'TASK-12', 'To Do');
  writeTask(project.root, 'TASK-13', 'In Progress');
  withAgent(project, agent('TASK-12'));
  logErrors(project, 'Stop: something failed');
  return project;
};

test('silent for a subagent, without a monitor, and with the switch off', () => {
  const spoken = everyCase();
  assert.equal(prompt(spoken, { agent_id: 'a1' }), '');
  assert.equal(prompt(spoken).split('\n\n').length, 3, 'all three at once');
  assert.ok(stash(spoken, 'git stash'));
  const bare = everyCase();
  fs.rmSync(path.join(bare.root, '.claude'), { recursive: true });
  assert.deepEqual([prompt(bare), stash(bare, 'git stash')], ['', '']);
  for (const off of [false, { enabled: false }]) {
    const project = everyCase({ config: { coordinatorReminders: off } });
    assert.deepEqual([prompt(project), stash(project, 'git stash')], ['', '']);
  }
  const project = everyCase();
  const options = { env: { AGENTDESK_SESSION_GUARD: '0' } };
  assert.deepEqual([prompt(project, {}, options), stash(project, 'git stash', options)], ['', '']);
});

test('a wrong value of the switch is an error', () => {
  for (const bad of ['no', 0, null, { enabled: 'no' }]) {
    const project = makeProject({ config: { coordinatorReminders: bad } });
    assert.throws(() => loadConfig({ cwd: project.root, env: { CLAUDE_PROJECT_DIR: project.root } }), /coordinatorReminders/, JSON.stringify(bad));
  }
});
