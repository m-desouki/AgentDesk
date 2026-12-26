// The reminder to a main session that edits project files itself (hooks/on-edit.sh, session-guard.js, lib/direct-edit.js),
// run through the command in hooks.json, as the harness does.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { PLUGIN_DIR, makeStartedProject: makeProject, projectEnv, readJson, tmpDir, git } = require('./helpers');

const { hooks } = readJson(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'));
const { command } = hooks.PostToolUse.find((entry) => entry.matcher === 'Edit|Write|NotebookEdit').hooks[0];

const run = (project, event, { root = PLUGIN_DIR, env = {} } = {}) => spawnSync('sh', ['-c', command], {
  cwd: project.root, encoding: 'utf8', timeout: 30000,
  input: JSON.stringify({ session_id: 's1', cwd: project.root, hook_event_name: 'PostToolUse', ...event }),
  env: projectEnv(project, { CLAUDE_PLUGIN_ROOT: root, CLAUDE_PROJECT_DIR: project.root, ...env }),
});
const edit = (project, file, { tool = 'Edit', event = {}, ...options } = {}) => {
  const target = path.resolve(project.root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (!fs.existsSync(target)) fs.writeFileSync(target, 'x\n');
  const field = tool === 'NotebookEdit' ? 'notebook_path' : 'file_path';
  const result = run(project, { tool_name: tool, tool_input: { [field]: target, new_string: 'the text says "agent_id":"x"' }, ...event }, options);
  assert.deepEqual([result.status, result.stderr], [0, '']);
  if (!result.stdout) return '';
  const output = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(output), ['hookSpecificOutput'], 'a reminder only: no decision');
  assert.equal(output.hookSpecificOutput.hookEventName, 'PostToolUse');
  return output.hookSpecificOutput.additionalContext;
};
// A plugin root with the shell filter only: when the filter lets a call through, node fails loudly.
const filterOnly = (t) => {
  const root = tmpDir('edit-filter-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'hooks'));
  fs.copyFileSync(path.join(PLUGIN_DIR, 'hooks', 'on-edit.sh'), path.join(root, 'hooks', 'on-edit.sh'));
  return root;
};

test('an edit by the main session is reminded, with each of the three tools', () => {
  for (const tool of ['Edit', 'Write', 'NotebookEdit']) {
    const said = edit(makeProject(), 'src/app.js', { tool });
    assert.match(said, /src\/app\.js/);
    assert.match(said, /subagent whose description starts with TASK-n/);
    assert.match(said, /Nothing was blocked here \(the edit border is off, or this session is not the coordinator\); if the owner wants this done here, go on\./);
    assert.doesNotMatch(said, /CLAUDE\.md/, 'a file does not decide it');
  }
});

test('at most once per 30 minutes a session', () => {
  const project = makeProject();
  assert.ok(edit(project, 'src/a.js'));
  assert.equal(edit(project, 'src/b.js'), '');
  assert.ok(edit(project, 'src/b.js', { event: { session_id: 's2' } }), 'another session has its own limit');
  const file = path.join(project.stateDir, 'hook-nudges.json');
  const nudges = readJson(file);
  nudges.sessions.s1.dispatchAt = new Date(Date.now() - 31 * 60000).toISOString();
  fs.writeFileSync(file, JSON.stringify(nudges));
  assert.ok(edit(project, 'src/a.js'));
});

test('a subagent is never reminded, and node does not start for its edits or without a monitor', (t) => {
  const project = makeProject();
  const root = filterOnly(t);
  assert.equal(edit(project, 'src/a.js', { event: { agent_id: 'a1' }, root }), '');
  const bare = { root: tmpDir('no-monitor-') };
  assert.equal(edit(bare, 'src/a.js', { root }), '');
  assert.notEqual(run(project, { tool_name: 'Edit', tool_input: { file_path: path.join(project.root, 'src/a.js') } }, { root }).stderr, '', 'the main session reaches node');
  // the hook itself holds the rule too, should the filter let such an edit through
  const { runScript } = require('./helpers');
  const direct = runScript(project, path.join(PLUGIN_DIR, 'hooks', 'session-guard.js'), [], { input: JSON.stringify({ session_id: 's1', agent_id: 'a1', cwd: project.root, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(project.root, 'src/a.js') } }), env: { CLAUDE_PROJECT_DIR: project.root } });
  assert.deepEqual([direct.status, direct.stdout], [0, '']);
});

test('no reminder outside the project, nor for the backlog, the state and archive folders, .claude and CLAUDE.md', () => {
  const project = makeProject();
  const outside = tmpDir('outside-');
  for (const file of [path.join(outside, 'a.js'), `${project.root}-other/a.js`, 'backlog/tasks/task-1.md', '.monitor/state/feed.jsonl', '.monitor/archive/a.json', '.monitor/share/note.md', '.monitor/serve.log', '.claude/monitor.json', 'CLAUDE.md', 'docs/CLAUDE.md']) {
    if (file === '.claude/monitor.json') assert.ok(fs.existsSync(path.join(project.root, file)));
    assert.equal(edit(project, file), '', file);
  }
  assert.ok(edit(project, 'src/a.js'), 'the skipped edits did not use up the reminder');
  const custom = makeProject({ config: { backlogDir: 'plan' } });
  assert.equal(edit(custom, 'plan/tasks/task-1.md'), '');
  assert.ok(edit(custom, 'backlog/a.js'), 'the configured folder decides');
  const moved = makeProject({ config: { stateDir: 'tools/state' } });
  for (const file of ['tools/state/feed.jsonl', 'tools/share/note.md']) assert.equal(edit(moved, file), '', file);
  assert.ok(edit(moved, 'tools/build.js'), 'the folder around a configured state folder is project work');
});

test('a linked worktree outside the project folder is project work; its backlog is not', () => {
  const project = makeProject({ withGit: true });
  const tree = path.join(tmpDir('trees-'), 'task-1');
  git(project.root, 'worktree', 'add', '-q', '-b', 'task-1', tree);
  assert.equal(edit(project, path.join(tree, 'backlog/tasks/task-1.md')), '');
  assert.match(edit(project, path.join(tree, 'src/a.js')), /\("src\/a\.js"\)/);
  assert.ok(edit({ ...project, root: tree }, path.join(tree, 'src/b.js'), { event: { session_id: 's2' } }), 'a session opened in the worktree');
});

test('"dispatchReminder": false or { "enabled": false } turns it off, AGENTDESK_SESSION_GUARD=0 too; a wrong value is an error', () => {
  for (const off of [false, { enabled: false }]) assert.equal(edit(makeProject({ config: { dispatchReminder: off } }), 'src/a.js'), '');
  for (const on of [true, {}, { enabled: true }]) assert.ok(edit(makeProject({ config: { dispatchReminder: on } }), 'src/a.js'));
  assert.equal(edit(makeProject(), 'src/a.js', { env: { AGENTDESK_SESSION_GUARD: '0' } }), '');
  const { loadConfig } = require('../plugin/monitor/lib/config');
  for (const bad of ['no', 0, null, [], { enabled: 'no' }]) {
    const project = makeProject({ config: { dispatchReminder: bad } });
    assert.throws(() => loadConfig({ cwd: project.root, env: { CLAUDE_PROJECT_DIR: project.root } }), /dispatchReminder/, JSON.stringify(bad));
  }
});
