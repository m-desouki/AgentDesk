// TASK-472: a command that runs a script sitting directly in a shared temp folder is warned about, never refused.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { sharedScripts } = require('../plugin/monitor/lib/temp-guard');
const { PLUGIN_DIR, makeProject, projectEnv } = require('./helpers');

const env = { TMPDIR: '/var/folders/ab/cd/T/' };
const found = (command, cwd = '/work/project') => sharedScripts(command, { cwd, env });

test('a script directly in a shared temp folder is named, however it is run', () => {
  for (const command of [
    'python3 $TMPDIR/fix.py', 'python3 "${TMPDIR}fix.py"', 'bash /tmp/x.sh', 'node /private/tmp/claude-501/a.js', '$TMPDIR/run',
    'cd "$TMPDIR" && python3 fix.py', 'cd /var/folders/ab/cd/T/; ./fix.sh', 'source /tmp/claude/env.sh', 'sed -i -f $TMPDIR/s.sed a.js',
    'FOO=1 timeout 5 python3 -u /var/folders/zz/yy/T/fix.py',
  ]) assert.equal(found(command).length, 1, command);
  assert.deepEqual(found('python3 fix.py', '/private/var/folders/ab/cd/T'), ['fix.py']);
});

test('a folder of its own, inline code and mere reading are not named', () => {
  for (const command of [
    'python3 $TMPDIR/task-472/fix.py', 'bash /private/tmp/claude-501/task-472/x.sh', 'cat /tmp/fix.py', 'python3 fix.py', 'node -e "1" /tmp/a',
    'python3 -c "print(1)"', 'export TMPDIR=/private/tmp/claude-501/task-1; python3 $TMPDIR/a.py', 'echo "python3 /tmp/a.py"',
    '(cd /tmp && ls); python3 fix.py', 'python3 $DIR/fix.py', 'cat > /work/a.sh <<EOF\nbash /tmp/b.sh\nEOF',
  ]) assert.deepEqual(found(command), [], command);
});

test('a huge command returns fast and silent: only its start is read', () => {
  const began = Date.now();
  assert.deepEqual(found(`${'$(('.repeat(30000)}; python3 /tmp/x.py`), []);
  assert.ok(Date.now() - began < 2000, `took ${Date.now() - began} ms`);
});

test('through on-bash.sh: a warning with no decision; silent without such a script', { skip: process.platform === 'win32' }, () => {
  const project = makeProject();
  const run = (command) => spawnSync('sh', [path.join(PLUGIN_DIR, 'hooks', 'on-bash.sh'), 'temp'], {
    cwd: project.root, encoding: 'utf8', timeout: 30000,
    input: JSON.stringify({ session_id: 's1', cwd: project.root, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }),
    env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root, CLAUDE_PLUGIN_ROOT: PLUGIN_DIR }),
  });
  const warned = run('python3 /tmp/fix.py');
  assert.equal(warned.status, 0);
  const out = JSON.parse(warned.stdout).hookSpecificOutput;
  assert.match(out.additionalContext, /\/tmp\/fix\.py from a shared temp folder/);
  assert.equal(out.permissionDecision, undefined);
  const read = run('cat /tmp/fix.py');
  assert.deepEqual([read.status, read.stdout], [0, '']);
});

// In Code Mode a hook that runs out of time refuses the call, so this one ends by itself, allowing it.
test('a check that does not end is cut off and the call goes on; a doubling TMPDIR stays small', () => {
  const began = Date.now();
  assert.deepEqual(found(`${'export TMPDIR=$TMPDIR$TMPDIR; '.repeat(200)}python3 fix.py`), []);
  assert.ok(Date.now() - began < 2000, `took ${Date.now() - began} ms`);
  const stuck = `require(${JSON.stringify(path.join(PLUGIN_DIR, 'monitor', 'lib', 'temp-guard'))}).sharedScripts = () => { for (;;); };`;
  const project = makeProject();
  const preload = path.join(project.root, 'stuck.js');
  fs.writeFileSync(preload, stuck);
  const result = spawnSync(process.execPath, ['-r', preload, path.join(PLUGIN_DIR, 'hooks', 'guard-temp.js')], {
    cwd: project.root, encoding: 'utf8', timeout: 8000,
    input: JSON.stringify({ cwd: project.root, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'python3 /tmp/fix.py' } }),
    env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root }),
  });
  assert.deepEqual([result.status, result.stdout], [0, '']);
});
