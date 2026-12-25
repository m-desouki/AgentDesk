// The coordinator's role (lib/coordinator-role.js): five lines at every prompt, at every session start and in the summary of a compaction,
// and the main session's own edits refused (PreToolUse of Edit, Write and NotebookEdit through on-edit.sh and session-guard.js),
// each run through the command in hooks.json, as the harness does.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { PLUGIN_DIR, makeProject, makeStartedProject, projectEnv, readJson, tmpDir } = require('./helpers');
const { ROLE_LINES, roleText, REFUSAL, projectSlugOf } = require('../plugin/monitor/lib/coordinator-role');
const { loadConfig } = require('../plugin/monitor/lib/config');

const { hooks } = readJson(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'));
const later = readJson(path.join(PLUGIN_DIR, 'hooks', 'interrupt.json')).hooks; // events older versions do not know
const commandOf = (event, matcher) => (hooks[event] || later[event]).find((entry) => entry.matcher === matcher).hooks[0].command;
const EDIT_MATCHER = 'Edit|Write|NotebookEdit';

// A Claude folder of the test's own: the real one is never looked at.
const claudeHome = (t) => {
  const home = tmpDir('role-home-');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return { home, claudeDir: path.join(home, '.claude') };
};
const run = (project, command, event, { env = {} } = {}) => {
  const result = spawnSync('sh', ['-c', command], {
    cwd: project.root, encoding: 'utf8', timeout: 30000,
    input: JSON.stringify({ session_id: 's1', cwd: project.root, ...event }),
    env: projectEnv(project, { CLAUDE_PLUGIN_ROOT: PLUGIN_DIR, CLAUDE_PROJECT_DIR: project.root, ...env }),
  });
  assert.deepEqual([result.status, result.stderr], [0, '']);
  return result.stdout;
};
const contextOf = (stdout, eventName) => {
  const output = JSON.parse(stdout);
  assert.equal(output.hookSpecificOutput.hookEventName, eventName);
  return output.hookSpecificOutput.additionalContext;
};

// ---- the role lines -------------------------------------------------------------------------------------------------------
test('five role lines, in English, kept in one place', () => {
  assert.equal(ROLE_LINES.length, 5);
  for (const line of ROLE_LINES) assert.match(line, /^[\x20-\x7e]+$/, line);
  assert.match(ROLE_LINES[0], /coordinator.*hand work to agents.*keep the monitor true.*do not do the work/);
  assert.match(ROLE_LINES[1], /edit, test, investigation, review, design or reading of results goes to an agent.*TASK id/);
  assert.match(ROLE_LINES[2], /Look before you state anything.*guess as a guess/);
  assert.match(ROLE_LINES[3], /done only when its result has reached the owner/);
  assert.match(ROLE_LINES[4], /card.*push.*public.*deletion.*typed words.*never a click/);
  const text = roleText();
  ROLE_LINES.forEach((line, at) => assert.ok(text.includes(`${at + 1}. ${line}`), line));
});

test('at every owner prompt, also before the monitor was started and with nothing else to say', (t) => {
  const { home, claudeDir } = claudeHome(t);
  const env = { HOME: home, CLAUDE_CONFIG_DIR: claudeDir };
  for (const project of [makeProject(), makeStartedProject()]) {
    const said = contextOf(run(project, commandOf('UserPromptSubmit', undefined), { hook_event_name: 'UserPromptSubmit', prompt: 'hello' }, { env }), 'UserPromptSubmit');
    assert.ok(said.startsWith(roleText()), said);
  }
  const subagent = run(makeStartedProject(), commandOf('UserPromptSubmit', undefined), { hook_event_name: 'UserPromptSubmit', prompt: 'hello', agent_id: 'a1' }, { env });
  assert.equal(subagent, '', 'only the main session coordinates');
});

test('at every session start, also after a compaction, a resume or /clear, before the session note', (t) => {
  const { home, claudeDir } = claudeHome(t);
  const project = makeStartedProject();
  assert.equal(hooks.SessionStart[0].matcher, undefined, 'every source of SessionStart');
  for (const source of ['startup', 'resume', 'compact', 'clear']) {
    const said = contextOf(run(project, commandOf('SessionStart', undefined), { hook_event_name: 'SessionStart', source }, { env: { HOME: home, CLAUDE_CONFIG_DIR: claudeDir } }), 'SessionStart');
    assert.ok(said.startsWith(`${roleText()}\n\n`), source);
    assert.match(said, /This project has a coordinator monitor/, source);
  }
});

test('PreCompact asks the summary to keep the five lines word for word', (t) => {
  const { home, claudeDir } = claudeHome(t);
  const project = makeStartedProject();
  for (const trigger of ['auto', 'manual']) {
    const said = run(project, commandOf('PreCompact', undefined), { hook_event_name: 'PreCompact', trigger, custom_instructions: '' }, { env: { HOME: home, CLAUDE_CONFIG_DIR: claudeDir } });
    assert.match(said, /^Keep the following five lines, word for word, at the top of the summary/);
    assert.ok(said.includes(roleText()), trigger);
    assert.throws(() => JSON.parse(said), 'plain text: Claude Code adds it to the instructions of the summary');
  }
  const elsewhere = tmpDir('role-elsewhere-');
  t.after(() => fs.rmSync(elsewhere, { recursive: true, force: true }));
  assert.equal(run({ root: elsewhere }, commandOf('PreCompact', undefined), { hook_event_name: 'PreCompact', trigger: 'auto', cwd: elsewhere }, { env: { HOME: home, CLAUDE_CONFIG_DIR: claudeDir } }), '', 'not a project with a monitor');
});

// ---- the edits of the main session ---------------------------------------------------------------------------------------
const edit = (project, file, { tool = 'Edit', event = {}, env = {} } = {}) => {
  const field = tool === 'NotebookEdit' ? 'notebook_path' : 'file_path';
  const stdout = run(project, commandOf('PreToolUse', EDIT_MATCHER), { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { [field]: file, new_string: 'x' }, ...event }, { env });
  if (!stdout) return '';
  const output = JSON.parse(stdout);
  assert.equal(output.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(output.hookSpecificOutput.permissionDecision, 'deny');
  return output.hookSpecificOutput.permissionDecisionReason;
};

test('the main session is refused with each of the three tools, with a reason that says the border is deliberate', (t) => {
  const { home, claudeDir } = claudeHome(t);
  const env = { HOME: home, CLAUDE_CONFIG_DIR: claudeDir };
  for (const project of [makeProject(), makeStartedProject()]) {
    for (const tool of ['Edit', 'Write', 'NotebookEdit']) {
      const said = edit(project, path.join(project.root, 'src', 'app.js'), { tool, env });
      assert.equal(said, REFUSAL, tool);
      assert.match(said, /deliberate/);
      assert.match(said, /agent whose description starts with a TASK id/);
    }
  }
  const project = makeStartedProject();
  for (const file of [path.join(project.root, 'CLAUDE.md'), path.join(project.root, '.claude', 'monitor.json'), path.join(home, 'elsewhere.txt'), path.join(claudeDir, 'settings.json')]) {
    assert.equal(edit(project, file, { env }), REFUSAL, file);
  }
});

test('an agent is not refused', (t) => {
  const { home, claudeDir } = claudeHome(t);
  const project = makeStartedProject();
  for (const tool of ['Edit', 'Write', 'NotebookEdit']) assert.equal(edit(project, path.join(project.root, 'src', 'app.js'), { tool, event: { agent_id: 'a1b2c3' }, env: { HOME: home, CLAUDE_CONFIG_DIR: claudeDir } }), '', tool);
});

test('the session\'s Claude memory folder and the plan files stay open', (t) => {
  const { home, claudeDir } = claudeHome(t);
  const env = { HOME: home, CLAUDE_CONFIG_DIR: claudeDir };
  const project = makeStartedProject();
  const projectFolder = path.join(claudeDir, 'projects', projectSlugOf(project.root));
  const memory = path.join(projectFolder, 'memory');
  fs.mkdirSync(memory, { recursive: true });
  assert.equal(edit(project, path.join(memory, 'MEMORY.md'), { tool: 'Write', env }), '', 'found from the working folder');
  assert.equal(edit(project, path.join(memory, 'new-note.md'), { tool: 'Write', env }), '', 'a file not written yet');
  const elsewhere = path.join(claudeDir, 'projects', 'some-other-name');
  fs.mkdirSync(path.join(elsewhere, 'memory'), { recursive: true });
  assert.equal(edit(project, path.join(elsewhere, 'memory', 'MEMORY.md'), { env }), REFUSAL, 'another project\'s memory');
  const worktree = path.join(project.root, 'wt');
  fs.mkdirSync(worktree, { recursive: true });
  const fromWorktree = path.join(claudeDir, 'projects', projectSlugOf(worktree), 'memory', 'MEMORY.md');
  assert.equal(edit(project, fromWorktree, { event: { cwd: worktree }, env }), '', 'the working folder\'s memory, too');
  assert.equal(edit(project, path.join(projectFolder, 's1.jsonl'), { env }), REFUSAL, 'the session\'s own file is no memory');
  assert.equal(edit(project, path.join(claudeDir, 'plans', 'a-plan.md'), { tool: 'Write', env }), '', 'a plan file');
  assert.equal(edit(project, path.join(claudeDir, 'plans-x', 'a-plan.md'), { tool: 'Write', env }), REFUSAL, 'only inside the folder');
  assert.equal(edit(project, path.join(memory, '..', 'memory-x', 'a.md'), { env }), REFUSAL);
  // without CLAUDE_CONFIG_DIR, the folder in the home folder
  const homeMemory = path.join(home, '.claude', 'projects', projectSlugOf(project.root), 'memory', 'MEMORY.md');
  assert.equal(edit(project, homeMemory, { env: { HOME: home, CLAUDE_CONFIG_DIR: '' } }), '');
});

test('"editGuard": false or { "enabled": false } lets the edit through; on by default; a wrong value is an error', (t) => {
  const { home, claudeDir } = claudeHome(t);
  const env = { HOME: home, CLAUDE_CONFIG_DIR: claudeDir };
  for (const off of [false, { enabled: false }]) {
    const project = makeStartedProject({ config: { editGuard: off } });
    assert.equal(edit(project, path.join(project.root, 'src', 'a.js'), { env }), '', JSON.stringify(off));
    const said = contextOf(run(project, commandOf('UserPromptSubmit', undefined), { hook_event_name: 'UserPromptSubmit', prompt: 'hello' }, { env }), 'UserPromptSubmit');
    assert.ok(said.startsWith(roleText()), 'the role lines stay');
  }
  for (const on of [true, {}, { enabled: true }]) {
    const project = makeStartedProject({ config: { editGuard: on } });
    assert.equal(edit(project, path.join(project.root, 'src', 'a.js'), { env }), REFUSAL, JSON.stringify(on));
  }
  for (const bad of ['no', 0, null, { enabled: 'yes' }]) {
    const project = makeProject({ config: { editGuard: bad } });
    assert.throws(() => loadConfig({ cwd: project.root, env: { CLAUDE_PROJECT_DIR: project.root } }), /editGuard/, JSON.stringify(bad));
  }
});

test('a folder without a monitor is never refused', (t) => {
  const { home, claudeDir } = claudeHome(t);
  const elsewhere = tmpDir('role-plain-');
  t.after(() => fs.rmSync(elsewhere, { recursive: true, force: true }));
  assert.equal(edit({ root: elsewhere }, path.join(elsewhere, 'a.js'), { event: { cwd: elsewhere }, env: { HOME: home, CLAUDE_CONFIG_DIR: claudeDir } }), '');
});
