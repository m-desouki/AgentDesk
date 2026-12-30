// TASK-86.7: on Windows every hook command starts a Git Bash process (and maybe a console window), so a Bash call starts one shell per
// event: `on-bash.sh pre` writes the agent's sign of life and runs the six checks in one shell, `on-bash.sh post` / `failed` the sign of
// life and the background check. Before, a Bash call started 9 shells (start, kill, checkout, branch, task, temp, push, end, background).
// These tests count the shells from hooks.json, and drive the joined command against each check run alone, as its own hook ran before.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { PLUGIN_DIR, makeProject, projectEnv, tmpDir } = require('./helpers');

const HOOKS = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'), 'utf8')).hooks;
const CHECKS = ['kill', 'checkout', 'branch', 'task', 'temp', 'push'];

// As Claude Code reads a matcher (code.claude.com/docs/en/hooks): none or "*" is every tool; only letters, digits, _, -, spaces, "," and
// "|" make a list of exact names; anything else is a JavaScript regular expression, unanchored.
const matches = (matcher, tool) => {
  if (!matcher || matcher === '*') return true;
  if (/^[\w\s,|-]+$/.test(matcher)) return matcher.split(/[|,]/).map((name) => name.trim()).includes(tool);
  return new RegExp(matcher).test(tool);
};
const commandsFor = (event, tool) => (HOOKS[event] || []).filter(({ matcher }) => matches(matcher, tool)).flatMap(({ hooks }) => hooks.filter((hook) => hook.type === 'command').map((hook) => hook.command));
const TOOL_EVENTS = ['PreToolUse', 'PostToolUse', 'PostToolUseFailure'];

test('a Bash call starts at most 2 hook shells, and every tool still gets one sign of life per event', () => {
  const shells = (tool) => TOOL_EVENTS.map((event) => commandsFor(event, tool).length);
  // a call that works: PreToolUse + PostToolUse; one that fails: PreToolUse + PostToolUseFailure
  const [pre, post, failed] = shells('Bash');
  assert.ok(pre + post <= 2 && pre + failed <= 2, `a Bash call starts ${pre} + ${post} (or ${failed}) hook shells: keep them at 2 in plugin/hooks/hooks.json, one per event (TASK-86.7)`);
  // the other tools as before TASK-86.7 (Bash was [7, 2, 2]): nothing grew
  const before = { Read: [1, 1, 1], BashOutput: [1, 1, 1], Agent: [2, 2, 2], Task: [2, 2, 2], Edit: [2, 2, 1], Write: [2, 2, 1], NotebookEdit: [2, 2, 1], SendMessage: [1, 2, 1], Monitor: [1, 2, 1], mcp__x__wrap_up: [1, 2, 1] };
  for (const [tool, counts] of Object.entries(before)) assert.deepEqual(shells(tool), counts, tool);
  const beats = { PreToolUse: /on-agent-tool\.sh" start;|on-bash\.sh" pre;/, PostToolUse: /on-agent-tool\.sh" end;|on-bash\.sh" post;/, PostToolUseFailure: /on-agent-tool\.sh" fail;|on-bash\.sh" failed;/ };
  for (const tool of ['Bash', ...Object.keys(before)]) {
    for (const event of TOOL_EVENTS) assert.equal(commandsFor(event, tool).filter((command) => beats[event].test(command)).length, 1, `${event} ${tool}: one sign of life`);
  }
  assert.match(commandsFor('PreToolUse', 'Bash')[0], /on-bash\.sh" pre; exit 0$/);
  assert.match(commandsFor('PostToolUse', 'Bash')[0], /on-bash\.sh" post; exit 0$/);
  assert.match(commandsFor('PostToolUseFailure', 'Bash')[0], /on-bash\.sh" failed; exit 0$/);
});

// A plugin with the real shell scripts and stand-in node hooks: each notes that it ran, and answers as FAKE_<NAME> tells it.
const FAKE = `const fs = require('fs');
const name = require('path').basename(__filename, '.js');
fs.readFileSync(0, 'utf8');
fs.appendFileSync(process.env.FAKE_RUNS, name + '\\n');
const how = process.env['FAKE_' + name.replace(/-/g, '_').toUpperCase()] || 'pass';
const say = (output) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...output } }));
if (how === 'deny') { console.error(name + ' says no'); say({ permissionDecision: 'deny', permissionDecisionReason: name + ' refuses "this"' }); }
if (how === 'warn') { console.error(name + ' warns'); say({ additionalContext: name + ' warns: "quoted"\\nnext \\\\ line' }); }
if (how === 'text') process.stdout.write(name + ' plain "text"\\twith a tab');
if (how === 'fail') { console.error('Error: ' + name + ' broke'); process.exitCode = 1; }
if (how === 'two') { console.error(name + ' ends with 2'); process.exitCode = 2; }
`;
const fakePlugin = (t) => {
  const root = tmpDir('bash-hook-plugin-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'hooks'));
  for (const file of ['on-bash.sh', 'on-agent-tool.sh']) fs.copyFileSync(path.join(PLUGIN_DIR, 'hooks', file), path.join(root, 'hooks', file));
  for (const check of CHECKS) fs.writeFileSync(path.join(root, 'hooks', `guard-${check}.js`), FAKE);
  fs.writeFileSync(path.join(root, 'hooks', 'session-guard.js'), FAKE);
  fs.writeFileSync(path.join(root, 'hooks', 'record-agent.js'), FAKE);
  return root;
};

// every check's word is in it: kill, checkout, git, backlog task create, /tmp, push
const COMMAND = 'pkill x; git checkout main; backlog task create y; sh /tmp/a.sh; git push';
const runOnBash = (setup, arg, behaviour, event) => {
  const runs = path.join(setup.dir, `runs-${Math.random().toString(36).slice(2)}`);
  fs.writeFileSync(runs, '');
  const fakes = Object.fromEntries(Object.entries(behaviour).map(([check, how]) => [CHECKS.includes(check) ? `FAKE_GUARD_${check.toUpperCase()}` : `FAKE_${check.toUpperCase()}`, how]));
  const { status, stdout, stderr } = spawnSync('sh', [path.join(setup.root, 'hooks', 'on-bash.sh'), arg], {
    cwd: setup.project.root, encoding: 'utf8', timeout: 30000, input: JSON.stringify(event),
    env: projectEnv(setup.project, { CLAUDE_PLUGIN_ROOT: setup.root, CLAUDE_PROJECT_DIR: setup.project.root, FAKE_RUNS: runs, ...fakes }),
  });
  return { status, stdout, stderr, ran: fs.readFileSync(runs, 'utf8').split('\n').filter(Boolean) };
};

// What the six hooks gave one by one, made into the one answer of the joined hook: the first refusal (a deny, or exit code 2) ends it with
// its answer, its code and the stderr so far; else the answers that add context are joined, and the code is the first that was not 0.
const contextOf = (answer) => {
  try {
    const output = JSON.parse(answer);
    if (Object.keys(output).join() === 'hookSpecificOutput' && Object.keys(output.hookSpecificOutput).join() === 'hookEventName,additionalContext') return output.hookSpecificOutput.additionalContext;
  } catch { /* not an answer: its text */ }
  return Buffer.from(answer).subarray(0, 4000).toString().replace(/[\x00-\x1f\x7f]/g, ' ');
};
const expectedOf = (alone) => {
  let stderr = '';
  let status = 0;
  const answers = [];
  const ran = [];
  for (const [check, one] of alone) {
    stderr += one.stderr;
    ran.push(...one.ran);
    if (one.status === 2 || one.stdout.includes('"permissionDecision":"deny"')) return { status: one.status, stdout: one.stdout, stderr, ran, refusedBy: check };
    if (status === 0) status = one.status;
    if (one.stdout) answers.push(one.stdout);
  }
  return { status, stdout: answers.length > 1 ? { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: answers.map(contextOf).join('\n\n') } } : (answers[0] || ''), stderr, ran };
};

test('on-bash.sh pre gives what the six checks gave as six hooks: the first refusal ends it, answers that add context are joined', (t) => {
  const setup = { root: fakePlugin(t), project: makeProject(), dir: tmpDir('bash-hook-runs-') };
  t.after(() => fs.rmSync(setup.dir, { recursive: true, force: true }));
  const event = { session_id: 's1', cwd: setup.project.root, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: COMMAND } };
  const cases = [{}];
  for (const check of CHECKS) for (const how of ['deny', 'warn', 'text', 'fail', 'two']) cases.push({ [check]: how });
  cases.push(
    Object.fromEntries(CHECKS.map((check) => [check, 'warn'])),
    { kill: 'warn', checkout: 'text', branch: 'warn', task: 'deny', temp: 'deny', push: 'deny' },
    { kill: 'fail', checkout: 'fail', branch: 'fail', task: 'fail', temp: 'warn', push: 'fail' },
    { kill: 'deny', checkout: 'deny', branch: 'deny', task: 'deny', temp: 'deny', push: 'deny' },
    { kill: 'warn', branch: 'two', push: 'deny' },
  );
  const refusedBy = new Set();
  for (const behaviour of cases) {
    const what = JSON.stringify(behaviour);
    const alone = CHECKS.map((check) => [check, runOnBash(setup, check, behaviour, event)]);
    const expected = expectedOf(alone);
    if (expected.refusedBy) refusedBy.add(expected.refusedBy);
    const joined = runOnBash(setup, 'pre', behaviour, event);
    assert.deepEqual(joined.ran, expected.ran, `${what}: the checks that ran, in order`);
    assert.equal(joined.status, expected.status, `${what}: exit code`);
    assert.equal(joined.stderr, expected.stderr, `${what}: stderr`);
    if (typeof expected.stdout === 'string') assert.equal(joined.stdout, expected.stdout, `${what}: the answer`);
    else assert.deepEqual(JSON.parse(joined.stdout), expected.stdout, `${what}: one answer that joins the others`);
  }
  assert.deepEqual([...refusedBy].sort(), [...CHECKS].sort(), 'every check refused in one case');
});

test('on-bash.sh pre with no word of any check starts no node and says nothing', (t) => {
  const setup = { root: fakePlugin(t), project: makeProject(), dir: tmpDir('bash-hook-runs-') };
  t.after(() => fs.rmSync(setup.dir, { recursive: true, force: true }));
  const joined = runOnBash(setup, 'pre', Object.fromEntries(CHECKS.map((check) => [check, 'deny'])), { session_id: 's1', cwd: '/project', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls -la' } });
  assert.deepEqual(joined, { status: 0, stdout: '', stderr: '', ran: [] });
});

test('on-bash.sh post and failed give what the background hook gave alone', (t) => {
  const setup = { root: fakePlugin(t), project: makeProject(), dir: tmpDir('bash-hook-runs-') };
  t.after(() => fs.rmSync(setup.dir, { recursive: true, force: true }));
  for (const [hook_event_name, arg] of [['PostToolUse', 'post'], ['PostToolUseFailure', 'failed']]) {
    for (const command of ['npm test', 'echo x > notes.txt', 'node gate.js']) for (const more of [{}, { tool_input: { command, run_in_background: true } }, { agent_id: 'a1' }]) {
      const event = { session_id: 's1', cwd: setup.project.root, hook_event_name, tool_name: 'Bash', tool_input: { command }, tool_response: {}, ...more };
      for (const how of ['pass', 'warn']) {
        const alone = runOnBash(setup, 'background', { session_guard: how }, event);
        assert.deepEqual(runOnBash(setup, arg, { session_guard: how }, event), alone, `${arg} ${JSON.stringify(more)} ${command} ${how}`);
      }
    }
  }
});

test('on-bash.sh pre, post and failed write the agent\'s sign of life as on-agent-tool.sh does', (t) => {
  const setup = { root: fakePlugin(t), project: makeProject(), dir: tmpDir('bash-hook-runs-') };
  t.after(() => fs.rmSync(setup.dir, { recursive: true, force: true }));
  const trail = path.join(setup.project.stateDir, 'run', 'agents', 'agent-a1.log');
  fs.mkdirSync(path.dirname(trail), { recursive: true });
  const event = (hook_event_name) => ({ session_id: 's1', agent_id: 'agent-a1', agent_type: 'general-purpose', model: 'claude-x', cwd: setup.project.root, hook_event_name, tool_name: 'Bash', tool_input: { command: 'npm test' } });
  const env = projectEnv(setup.project, { CLAUDE_PLUGIN_ROOT: setup.root, CLAUDE_PROJECT_DIR: setup.project.root });
  for (const [hook_event_name, alone, joined] of [['PreToolUse', 'start', 'pre'], ['PostToolUse', 'end', 'post'], ['PostToolUseFailure', 'fail', 'failed']]) {
    fs.writeFileSync(trail, '');
    const before = spawnSync('sh', [path.join(setup.root, 'hooks', 'on-agent-tool.sh'), alone], { cwd: setup.project.root, encoding: 'utf8', input: JSON.stringify(event(hook_event_name)), env });
    const once = fs.readFileSync(trail, 'utf8');
    assert.match(once, /^[+f-] Bash claude-x\n$/, alone);
    const now = runOnBash(setup, joined, {}, event(hook_event_name));
    assert.deepEqual([now.status, now.stdout, now.stderr], [before.status, before.stdout, before.stderr], joined);
    assert.equal(fs.readFileSync(trail, 'utf8'), once + once, `${joined} writes the same line`);
  }
  // a plugin without on-agent-tool.sh: the checks still run, nothing is said about the missing file
  fs.rmSync(path.join(setup.root, 'hooks', 'on-agent-tool.sh'));
  const left = runOnBash(setup, 'pre', { kill: 'deny' }, { ...event('PreToolUse'), tool_input: { command: 'pkill x' } });
  assert.deepEqual([left.ran, left.stderr], [['guard-kill'], 'guard-kill says no\n']);
});

test('on-bash.sh pre: the sign of life comes after the checks, and what it prints never spoils a refusal', (t) => {
  const setup = { root: fakePlugin(t), project: makeProject(), dir: tmpDir('bash-hook-runs-') };
  t.after(() => fs.rmSync(setup.dir, { recursive: true, force: true }));
  const trail = path.join(setup.project.stateDir, 'run', 'agents', 'agent-a1');
  fs.mkdirSync(path.dirname(trail), { recursive: true });
  fs.writeFileSync(`${trail}.log`, '');
  fs.writeFileSync(`${trail}.wake`, ''); // the recorder asked for node at the next event: record-agent.js runs, and prints
  const event = { session_id: 's1', agent_id: 'agent-a1', agent_type: 'general-purpose', model: 'claude-x', cwd: setup.project.root, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'pkill x' } };
  const refused = runOnBash(setup, 'pre', { kill: 'deny', record_agent: 'text' }, event);
  assert.deepEqual(refused.ran, ['guard-kill', 'record-agent'], 'the checks first, then the sign of life');
  assert.equal(JSON.parse(refused.stdout).hookSpecificOutput.permissionDecision, 'deny', refused.stdout);
  assert.equal(fs.readFileSync(`${trail}.log`, 'utf8'), '+ Bash claude-x\n');
  const warned = runOnBash(setup, 'pre', { kill: 'warn', record_agent: 'text' }, event);
  assert.match(JSON.parse(warned.stdout).hookSpecificOutput.additionalContext, /^guard-kill warns/);
  for (const [arg, hook_event_name] of [['post', 'PostToolUse'], ['failed', 'PostToolUseFailure']]) {
    const after = runOnBash(setup, arg, { record_agent: 'text', session_guard: 'warn' }, { ...event, hook_event_name, tool_input: { command: 'node gate.js', run_in_background: true } });
    assert.deepEqual(after.ran, ['record-agent', 'session-guard']);
    assert.match(JSON.parse(after.stdout).hookSpecificOutput.additionalContext, /^session-guard warns/, arg);
  }
});
