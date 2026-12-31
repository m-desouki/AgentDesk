// The coordinator's role line (plugin/monitor/lib/role-line.js): what counts, whose session, what a Bash command writes, the off switch.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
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
const agentCall = (root, eventName, id, more = {}) => hook('record-agent.js', root, { hook_event_name: eventName, tool_name: 'Agent', tool_use_id: id, tool_input: { description: 'TASK-1 build', prompt: 'do it' }, ...more });
const launch = (root, more = {}) => {
  const id = `u${Math.random().toString(36).slice(2)}`;
  agentCall(root, 'PreToolUse', id, more);
  agentCall(root, 'PostToolUse', id, { tool_response: { agentId: `a-${id}`, status: 'async_launched' }, ...more });
};
// A Bash call as hooks.json routes it: through on-bash.sh to the guard.
const routed = (root, eventName, command, more = {}) => {
  const { hooks } = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'), 'utf8'));
  for (const entry of (hooks[eventName] || []).filter((one) => one.matcher === 'Bash')) {
    for (const { command: line } of entry.hooks) {
      const result = spawnSync('sh', ['-c', line], {
        input: JSON.stringify({ session_id: 's1', cwd: root, hook_event_name: eventName, tool_name: 'Bash', tool_input: { command }, ...more }),
        encoding: 'utf8', timeout: 30000, env: { ...process.env, CLAUDE_PROJECT_DIR: root, CLAUDE_PLUGIN_ROOT: PLUGIN_DIR },
      });
      assert.equal(result.status, 0, result.stderr);
    }
  }
};

test('handed out and own file edits are counted; a refused edit is marked', () => {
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

// the scratchpad's folder name needs process.getuid, which Windows does not have: a later Windows gap (TASK-86.7)
test('a write in the session\'s own scratchpad is not counted; a Bash write into the project still is', { skip: process.platform === 'win32' && 'no scratchpad without process.getuid (Windows gap, later)' }, (t) => {
  const { root, config } = started();
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'role-line-temp-')));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const id = crypto.randomUUID();
  const scratchpad = path.join(temp, root.replace(/[^A-Za-z0-9]/g, '-'), id, 'scratchpad');
  fs.mkdirSync(scratchpad, { recursive: true, mode: 0o700 });
  const env = { CLAUDE_CODE_TMPDIR: temp };
  assert.equal(hook('session-guard.js', root, { session_id: id, hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(scratchpad, 'n.md'), content: 'x' } }, env), '');
  hook('session-guard.js', root, { session_id: id, hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: path.join(scratchpad, 'n.md'), content: 'x' }, tool_response: {} }, env);
  hook('session-guard.js', root, { session_id: id, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: `echo x > ${scratchpad}/b.txt` }, tool_response: {} }, env);
  assert.equal(roleLineOf(config), null, 'nothing counted');
  hook('session-guard.js', root, { session_id: id, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'echo x > notes.txt' }, tool_response: {} }, env);
  assert.deepEqual(roleLineOf(config).list.map((row) => [row.tool, row.file]), [['Bash', 'notes.txt']]);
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
    ['echo x > /dev/../srv/project/README.md', ['README.md']], // only the device names themselves are no file
  ]) assert.deepEqual(writes(command), files, command);
  for (const command of [
    'ls -la', 'cat a.txt | grep "x > y"', 'git log --format="%an <%ae>" 2>&1 | head', "sed -n '1,5p' a.js", 'cp a.js /srv/elsewhere/', 'echo x > /dev/null', 'echo x > /dev/stdout', 'echo x > /dev/fd/2', 'echo x > /dev/tty',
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

test('a command that failed still counts what it wrote', { skip: process.platform === 'win32' }, () => {
  const { root, config } = started();
  routed(root, 'PostToolUseFailure', 'echo x > a && npm test', { error: 'Exit code 1' });
  assert.deepEqual(roleLineOf(config).list.map((row) => row.file), ['a']);
});

test('a launch is handed out once it went through: a refused or failed one is not', () => {
  const { root, config } = started();
  agentCall(root, 'PreToolUse', 'refused');
  agentCall(root, 'PreToolUse', 'failed');
  agentCall(root, 'PostToolUseFailure', 'failed', { error: 'boom' });
  assert.equal(roleLineOf(config), null);
  launch(root);
  assert.equal(roleLineOf(config).handed, 1);
});

test('sed -i on a glob, under xargs and under find -exec; arithmetic; subshells', () => {
  const root = path.resolve('/srv/project');
  const env = { HOME: '/srv/home', TMPDIR: '/srv/scratch' };
  const writes = (command) => bashWritesOf(command, { cwd: root, root, env }).map((file) => path.relative(root, file).split(path.sep).join('/'));
  for (const [command, files] of [
    ["sed -i 's/a/b/' src/*.js", ['src/*.js']],
    ["git ls-files | xargs sed -i 's/a/b/'", ['*']],
    ["git ls-files -z | xargs -0 -I{} sed -i 's/a/b/' {}", ['*']],
    ["find src -name '*.js' -exec sed -i 's/a/b/' {} +", ['src/*']],
    ["find . -type f -exec sed -i '' -e 's/a/b/' {} \\;", ['*']],
    ['(cd /tmp && ls); echo x > a', ['a']],
    ['(cd src && echo x > a); echo x > b', ['src/a', 'b']],
    ['echo $(( (n+1) >> 2 )) > a', ['a']],
  ]) assert.deepEqual(writes(command), files, command);
  for (const command of ['echo $((5>3))', 'x=$((n>>1))', 'echo "$((5>3))"', "find . -name '*.js' -exec grep -l x {} +", 'ls | xargs sed -n 1p']) assert.deepEqual(writes(command), [], command);
});

test('after a command that succeeded the hook\'s folder is the one its cd led to', () => {
  const { root, config } = started();
  fs.mkdirSync(path.join(root, 'src', 'deep'), { recursive: true });
  const src = path.join(root, 'src');
  bash(root, 'cd src && echo x > a', { cwd: src });
  bash(root, 'echo x > b && cd src', { cwd: src });
  bash(root, 'cd .. && echo x > c', { cwd: root });
  bash(root, 'cd src && echo x > d'); // the folder was not kept
  assert.deepEqual(roleLineOf(config).list.map((row) => row.file).reverse(), ['src/a', 'b', 'c', 'src/d']);
});

test('a cd target with a trailing slash does not double the path', () => {
  const { root, config } = started();
  const src = path.join(root, 'src');
  fs.mkdirSync(src, { recursive: true });
  bash(root, 'cd src/ && echo x > a', { cwd: src });
  assert.deepEqual(roleLineOf(config).list.map((row) => row.file), ['src/a']);
});

test('TASK-676 P3-F9: a session entry of another shape in role-line.json is counted from anew, not thrown on', () => {
  const { root, config } = started();
  launch(root);
  const file = path.join(config.stateDir, 'role-line.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.sessions.s1 = { handed: 1 };
  fs.writeFileSync(file, JSON.stringify(data));
  bash(root, 'echo x > notes.txt');
  const line = roleLineOf(config);
  assert.deepEqual([line.handed, line.own, line.list.map((row) => row.file)], [1, 1, ['notes.txt']]);
});
