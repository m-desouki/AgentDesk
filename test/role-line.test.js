// The coordinator's role line (plugin/monitor/lib/role-line.js): what counts, whose session, what a Bash command writes, the off switch.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { PLUGIN_DIR, makeProject } = require('./helpers');
const { loadConfig } = require('../plugin/monitor/lib/config');
const { bashWritesOf, roleLineOf } = require('../plugin/monitor/lib/role-line');

const started = (options) => {
  const project = makeProject(options);
  const config = loadConfig({ cwd: project.root, env: { CLAUDE_PROJECT_DIR: project.root } });
  fs.mkdirSync(config.stateDir, { recursive: true });
  fs.writeFileSync(path.join(config.stateDir, 'action-token'), 't\n');
  return { root: fs.realpathSync(project.root), config };
};
const hook = (name, root, event, env = {}) => {
  const result = spawnSync(process.execPath, [path.join(PLUGIN_DIR, 'hooks', name)], {
    input: JSON.stringify({ session_id: 's1', cwd: root, ...event }), encoding: 'utf8', timeout: 30000, env: { ...process.env, CLAUDE_PROJECT_DIR: root, ...env },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};
const edit = (root, file, more = {}) => hook('session-guard.js', root, { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: file, content: 'x' }, ...more });
const bash = (root, command, more = {}) => hook('session-guard.js', root, { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command }, tool_response: {}, ...more });
const launch = (root, more = {}) => hook('record-agent.js', root, { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: `u${Math.random().toString(36).slice(2)}`, tool_input: { description: 'TASK-1 build', prompt: 'do it' }, ...more });

test('handed out and did itself are counted; a refused edit is marked', () => {
  const { root, config } = started();
  assert.equal(roleLineOf(config), null);
  launch(root);
  launch(root);
  assert.deepEqual(roleLineOf(config), { handed: 2, own: 0, list: [] });
  assert.match(edit(root, path.join(root, 'a.js')), /"permissionDecision":"deny"/);
  bash(root, 'echo x > notes.txt');
  bash(root, 'git status 2>&1 | head');
  const line = roleLineOf(config);
  assert.equal(line.own, 2);
  assert.deepEqual(line.list.map((row) => [row.tool, row.file, Boolean(row.refused)]), [['Bash', 'notes.txt', false], ['Write', 'a.js', true]]);
});

test('an edit the guard lets through counts unmarked', () => {
  const { root, config } = started({ config: { editGuard: false } });
  assert.equal(edit(root, path.join(root, 'a.js')), '');
  assert.equal(roleLineOf(config).list[0].refused, undefined);
});

test('only the coordinator session counts: no agent, no worker checkout, not before the first start', () => {
  const { root, config } = started();
  const agent = { agent_id: 'a1' };
  launch(root, agent);
  edit(root, path.join(root, 'a.js'), agent);
  bash(root, 'echo x > notes.txt', agent);
  const worktree = path.join(root, 'wt');
  fs.mkdirSync(worktree);
  fs.writeFileSync(path.join(worktree, '.git'), 'gitdir: nowhere\n');
  bash(root, 'echo x > notes.txt', { cwd: worktree });
  assert.equal(roleLineOf(config), null);
  fs.rmSync(path.join(config.stateDir, 'action-token'));
  bash(root, 'echo x > notes.txt');
  assert.equal(roleLineOf(config), null);
});

test('the line shows the session heard from last; a new start of the monitor counts from zero', () => {
  const { root, config } = started();
  launch(root);
  hook('session-guard.js', root, { hook_event_name: 'UserPromptSubmit', session_id: 's2', prompt: 'hi' });
  assert.deepEqual(roleLineOf(config), { handed: 0, own: 0, list: [] });
  launch(root, { session_id: 's2' });
  assert.equal(roleLineOf(config).handed, 1);
  const later = new Date(Date.now() + 60000);
  fs.utimesSync(path.join(config.stateDir, 'action-token'), later, later);
  assert.equal(roleLineOf(config), null);
  launch(root);
  assert.equal(roleLineOf(config).handed, 1);
});

test('"roleLine": false records nothing and serves nothing', () => {
  for (const roleLine of [false, { enabled: false }]) {
    const { root, config } = started({ config: { roleLine } });
    launch(root);
    edit(root, path.join(root, 'a.js'));
    assert.equal(roleLineOf(config), null);
    assert.equal(fs.existsSync(path.join(config.stateDir, 'role-line.json')), false);
  }
});

test('which Bash commands write files', () => {
  const root = path.resolve('/srv/project');
  const env = { HOME: '/srv/home', TMPDIR: '/srv/scratch' };
  const writes = (command) => bashWritesOf(command, { cwd: root, root, env }).map((file) => path.relative(root, file).split(path.sep).join('/'));
  for (const [command, files] of [
    ['echo x > a.txt', ['a.txt']],
    ['echo x >> a.txt 2>/dev/null', ['a.txt']],
    ['npm test &> run.log', ['run.log']],
    ['ls | tee -a out.txt', ['out.txt']],
    ["sed -i '' 's/a/b/' src/a.js src/b.js", ['src/a.js', 'src/b.js']],
    ["sed -i -e 's/a/b/' a.js", ['a.js']],
    ['cp /srv/elsewhere/a.js src/', ['src']],
    ['mv -f a.js b.js', ['b.js']],
    ["cat <<'EOF' > a.md\nx > y\nEOF", ['a.md']],
    ['cd src && echo x > a.js', ['src/a.js']],
  ]) assert.deepEqual(writes(command), files, command);
  for (const command of [
    'ls -la', 'cat a.txt | grep "x > y"', 'git log --format="%an <%ae>" 2>&1 | head', "sed -n '1,5p' a.js", 'cp a.js /srv/elsewhere/', 'echo x > /dev/null',
    'echo x > /srv/scratch/a', 'echo x >&2', 'echo x > "$OUT"', 'cd "$DIR" && echo x > a', '[[ a > b ]] && echo', '(( n > 3 )) && echo', 'node -e "a => b"', 'grep x <<< "a > b" # c > d',
  ]) assert.deepEqual(writes(command), [], command);
});

test('the Bash filter starts node for a command that writes', { skip: process.platform === 'win32' }, () => {
  const { root, config } = started();
  const result = spawnSync('sh', [path.join(PLUGIN_DIR, 'hooks', 'on-bash.sh'), 'background'], {
    input: JSON.stringify({ session_id: 's1', cwd: root, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'echo x > a.txt' }, tool_response: {} }),
    encoding: 'utf8', timeout: 30000, env: { ...process.env, CLAUDE_PROJECT_DIR: root, CLAUDE_PLUGIN_ROOT: PLUGIN_DIR },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(roleLineOf(config).own, 1);
});
