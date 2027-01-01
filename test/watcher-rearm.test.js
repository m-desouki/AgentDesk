// TASK-703: the button watcher is re-armed by the coordinator, so the hooks ask for it where it matters: the Stop hook at every turn end
// of the coordinator while no watcher is alive (no 30 minutes, no exit grace), the prompt hook at every prompt past the grace and at the
// prompt that brings the watcher's own exit, PostToolUse after monitor_request_close; and `watch --once` refuses a second copy of
// itself in the same session and an output that goes to /dev/null.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawnSync } = require('child_process');
const { outputWithoutRole, PLUGIN_DIR, MONITOR_DIR, makeStartedProject: makeProject, projectEnv, runScript, startScript, readJson, waitFor } = require('./helpers');

const HOOK = path.join(PLUGIN_DIR, 'hooks', 'session-guard.js');
const fire = (project, event, { cwd = project.root } = {}) => {
  const result = runScript(project, HOOK, [], { input: JSON.stringify({ session_id: 's1', cwd, ...event }), env: { CLAUDE_PROJECT_DIR: project.root } });
  assert.equal(result.status, 0, 'a hook always exits 0');
  return result.stdout.trim() ? outputWithoutRole(JSON.parse(result.stdout)) : null;
};
const contextOf = (output) => (output && output.hookSpecificOutput ? output.hookSpecificOutput.additionalContext : '');
const heartbeatFile = (project) => path.join(project.stateDir, 'run', 'button-watcher.json');
const writeHeartbeat = (project, record) => { fs.mkdirSync(path.dirname(heartbeatFile(project)), { recursive: true }); fs.writeFileSync(heartbeatFile(project), JSON.stringify(record)); };
const minutesAgo = (n) => new Date(Date.now() - n * 60000).toISOString();
// a --once watcher that ended normally n minutes ago
// a --once watcher of session s1 (the coordinator's in these tests) that ended normally n minutes ago
const exitedWatcher = (project, n, extra = {}) => writeHeartbeat(project, { pid: 999999, at: minutesAgo(n + 0.1), exitedAt: minutesAgo(n), session: 's1', ...extra });
const serverRecord = (project) => { fs.mkdirSync(path.join(project.stateDir, 'run'), { recursive: true }); fs.writeFileSync(path.join(project.stateDir, 'run', 'server.json'), JSON.stringify({ pid: 1 })); };
// A session that is not the coordinator: it runs in a folder of its own checkout (a worktree) under the project.
const worktreeOf = (project) => { const dir = path.join(project.root, 'worktrees', 'task-1'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, '.git'), 'gitdir: elsewhere\n'); return dir; };
const listening = async (t) => {
  const server = net.createServer((socket) => socket.destroy());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return server.address().port;
};
const notification = (taskId, description) => `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n<output-file>/x/${taskId}.output</output-file>\n<status>completed</status>\n<summary>Background command "${description}" completed (exit code 0)</summary>\n</task-notification>`;
const watchCommand = 'node "/x/plugin/cli/agentdesk.js" watch --once';

// ---- A: Stop ----
test('Stop: the coordinator is held at every turn end while no watcher runs, also right after an exit; never twice in one turn', async (t) => {
  const port = await listening(t);
  const project = makeProject({ config: { port } });
  writeHeartbeat(project, { pid: 999999, at: minutesAgo(10), session: 's1' }); // its last watcher died
  for (let turn = 0; turn < 3; turn += 1) {
    const held = fire(project, { hook_event_name: 'Stop' });
    assert.equal(held && held.decision, 'block', `turn ${turn + 1}: no 30 minutes between`);
    assert.match(held.reason, /button watcher is NOT running.*Re-arm it now/s);
  }
  assert.equal(fire(project, { hook_event_name: 'Stop', stop_hook_active: true }), null, 'the turn already goes on because of a Stop hook');
  exitedWatcher(project, 0.2);
  assert.match(fire(project, { hook_event_name: 'Stop' }).reason, /Re-arm it now/, 'in the exit grace too: this is the turn end that matters');
  assert.equal(fire(project, { hook_event_name: 'Stop', session_id: 's2' }), null, 'another main session in the checkout: the last watcher was not its own, so the grace holds');
  writeHeartbeat(project, { pid: 999999, at: new Date().toISOString() });
  assert.equal(fire(project, { hook_event_name: 'Stop' }), null, 'a live watcher: nothing to say');
});

test('Stop: the coordinator is held at every turn end with no record, a heartbeat of another session, or one with no session field', async (t) => {
  const port = await listening(t);
  const cases = [
    ['no record (removed on SIGTERM, or never armed)', null],
    ['another session (after /clear or resume)', { pid: 999999, at: minutesAgo(10), session: 'old-session' }],
    ['another session, ended long ago', { pid: 999999, at: minutesAgo(10.1), exitedAt: minutesAgo(10), session: 'old-session' }],
    ['no session field', { pid: 999999, at: minutesAgo(10) }],
  ];
  for (const [what, record] of cases) {
    const project = makeProject({ config: { port } });
    if (record) writeHeartbeat(project, record);
    for (let turn = 0; turn < 3; turn += 1) assert.match((fire(project, { hook_event_name: 'Stop' }) || {}).reason || '', /Re-arm it now/, `${what}: turn ${turn + 1}`);
  }
});

test('Stop: a watcher Claude Code lists in the background counts as alive before its first heartbeat; a quiet turn is not held', async (t) => {
  const port = await listening(t);
  const project = makeProject({ config: { port } });
  exitedWatcher(project, 0.1);
  assert.equal(fire(project, { hook_event_name: 'Stop', background_tasks: [{ id: 'b1', status: 'running', command: watchCommand }] }), null);
  assert.match(fire(project, { hook_event_name: 'Stop', background_tasks: [{ id: 'b2', status: 'running', command: 'gh run watch 12' }] }).reason, /Re-arm it now/, 'another background job is no watcher');
  fire(project, { hook_event_name: 'UserPromptSubmit', prompt: '/agentdesk:status' });
  assert.equal(fire(project, { hook_event_name: 'Stop' }), null, '/agentdesk:status only reads');
});

test('Stop: after a BLOCKED end the turn is held once for that end, saying so; a new BLOCKED end holds once again', async (t) => {
  const port = await listening(t);
  const project = makeProject({ config: { port } });
  exitedWatcher(project, 5, { blocked: true });
  const held = fire(project, { hook_event_name: 'Stop' });
  assert.match(held.reason, /ended BLOCKED.*outside the sandbox.*held once for that BLOCKED end, not again/s);
  assert.equal(fire(project, { hook_event_name: 'Stop' }), null, 'not every turn: the re-arm may not be allowed outside the sandbox');
  exitedWatcher(project, 1, { blocked: true, pid: 999998 });
  assert.match(fire(project, { hook_event_name: 'Stop' }).reason, /held once for that BLOCKED end/);
});

test('Stop: a session that is not the coordinator keeps the exit grace and the 30 minutes', async (t) => {
  const port = await listening(t);
  const project = makeProject({ config: { port } });
  const cwd = worktreeOf(project);
  exitedWatcher(project, 0.5);
  assert.equal(fire(project, { hook_event_name: 'Stop' }, { cwd }), null, 'in the grace');
  exitedWatcher(project, 3);
  assert.match(fire(project, { hook_event_name: 'Stop' }, { cwd }).reason, /Re-arm it now/);
  assert.equal(fire(project, { hook_event_name: 'Stop' }, { cwd }), null, 'once per 30 minutes');
});

// ---- B: UserPromptSubmit ----
test('UserPromptSubmit: the coordinator hears "NOT running" at every prompt past the grace; another session once per 30 minutes', () => {
  const project = makeProject();
  serverRecord(project);
  exitedWatcher(project, 0.5);
  assert.equal(fire(project, { hook_event_name: 'UserPromptSubmit', prompt: 'hello' }), null, 'in the grace: being re-armed');
  exitedWatcher(project, 3);
  for (let n = 0; n < 3; n += 1) assert.match(contextOf(fire(project, { hook_event_name: 'UserPromptSubmit', prompt: 'next' })), /button watcher is NOT running/, `prompt ${n + 1}`);
  const cwd = worktreeOf(project);
  assert.match(contextOf(fire(project, { hook_event_name: 'UserPromptSubmit', prompt: 'x', session_id: 's2' }, { cwd })), /NOT running/);
  assert.doesNotMatch(contextOf(fire(project, { hook_event_name: 'UserPromptSubmit', prompt: 'x', session_id: 's2' }, { cwd })), /NOT running/, 'said once in 30 minutes');
});

test('UserPromptSubmit: the prompt that brings the watcher\'s own exit says "re-arm it now", in the grace too; an agent named "watcher" is no watcher', () => {
  const project = makeProject();
  serverRecord(project);
  // the coordinator armed it in the background: its task id is noted
  fire(project, { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: watchCommand, run_in_background: true }, tool_response: { backgroundTaskId: 'bwatch01' } });
  assert.deepEqual(readJson(path.join(project.stateDir, 'hook-nudges.json')).sessions.s1.watcherTasks, ['bwatch01']);
  exitedWatcher(project, 0.1);
  const exit = contextOf(fire(project, { hook_event_name: 'UserPromptSubmit', prompt: notification('bwatch01', 'Arm it') }));
  assert.match(exit, /This prompt brings the button watcher's own exit.*pick each click, then re-arm it now: run `node "[^"]+" watch --once`/s);
  assert.equal(fire(project, { hook_event_name: 'UserPromptSubmit', prompt: notification('bother01', 'Run the unit tests') }), null, 'another job\'s end in the grace: nothing');
  const named = contextOf(fire(project, { hook_event_name: 'UserPromptSubmit', prompt: notification('bnoted02', 'Re-arm the button watcher') }));
  assert.match(named, /button watcher is NOT running.*Re-arm it now/s, 'a shell job not noted: told by its description');
  assert.doesNotMatch(named, /output file/, 'but its output file is not known to hold the batch');
  const agent = `<task-notification>\n<task-id>a1b2c3</task-id>\n<status>completed</status>\n<summary>Agent "TASK-9 review button watcher hooks" completed</summary>\n<result>looks fine</result>\n</task-notification>`;
  assert.doesNotMatch(contextOf(fire(project, { hook_event_name: 'UserPromptSubmit', prompt: agent })), /watcher/i, 'an agent whose description names the watcher, in the grace: nothing about the watcher');
  assert.equal(fire(project, { hook_event_name: 'UserPromptSubmit', prompt: notification('bwatch03', 'Check the watcher log') }), null, '"watcher" alone is not the button watcher');
  writeHeartbeat(project, { pid: 999999, at: new Date().toISOString() });
  assert.equal(fire(project, { hook_event_name: 'UserPromptSubmit', prompt: notification('bwatch01', 'Arm it') }), null, 'a watcher runs again (a second one was refused): nothing to re-arm');
});

// ---- C: PostToolUse of monitor_request_close ----
test('monitor_request_close while no watcher runs adds "re-arm it now", once while it stays gone; a live watcher, an agent, another session or a stopped monitor add nothing', () => {
  const hooks = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'), 'utf8')).hooks;
  const entry = hooks.PostToolUse.find((one) => new RegExp(`^(?:${one.matcher})$`).test('mcp__plugin_agentdesk_monitor__monitor_request_close') && /session-guard\.js/.test(one.hooks[0].command));
  assert.ok(entry, 'hooks.json routes monitor_request_close to the guard');
  assert.ok(entry.hooks[0].timeout <= 10);
  const close = { hook_event_name: 'PostToolUse', tool_name: 'mcp__plugin_agentdesk_monitor__monitor_request_close', tool_input: { id: 'abcdef0123', status: 'picked' }, tool_response: {} };
  const project = makeProject();
  assert.equal(fire(project, close), null, 'no server record and nothing listens: a stopped monitor');
  serverRecord(project);
  exitedWatcher(project, 0.1);
  assert.equal(fire(project, { ...close, agent_id: 'a1' }), null, 'an agent does not arm the watcher');
  assert.equal(fire(project, close, { cwd: worktreeOf(project) }), null, 'not the coordinator');
  assert.match(contextOf(fire(project, close)), /No button watcher runs.*next click will not reach you\. Re-arm it now: run `node "[^"]+" watch --once`/s);
  assert.equal(fire(project, close), null, 'one note while the same watcher stays gone, not one per close');
  exitedWatcher(project, 0.05, { pid: 999997 });
  assert.match(contextOf(fire(project, close)), /No button watcher runs/, 'gone again: said again');
  writeHeartbeat(project, { pid: 999999, at: new Date().toISOString() });
  assert.equal(fire(project, close), null);
});

// ---- E: one watcher per session ----
const watchOnce = (project, session, extra = {}) => startScript(project, 'watch-buttons.js', ['--once'], { env: { CLAUDE_CODE_SESSION_ID: session, MONITOR_WATCH_POLL_MS: '100', ...extra } });

test('a second watch --once in the same session ends at once with one line while a live one beats; its record stays the other\'s', async () => {
  const project = makeProject();
  const record = { pid: process.pid, at: new Date().toISOString(), startedAt: minutesAgo(1), session: 'sess-a' }; // this test's own pid: alive
  writeHeartbeat(project, record);
  const second = await watchOnce(project, 'sess-a').exited;
  assert.equal(second.status, 0);
  assert.match(second.stdout, /^ALREADY a button watcher of this session runs \(pid \d+\); this one ends without watching.*If it is not among this session's background tasks, stop pid \d+ and run this again\./);
  assert.equal(second.stdout.trim().split('\n').length, 1, 'one line');
  assert.deepEqual(readJson(heartbeatFile(project)), record, 'no beat, no exit mark on the other\'s record');
});

test('no refusal for a stale heartbeat, a dead pid or a watcher of another session', async () => {
  const cases = [
    ['stale', { pid: process.pid, at: minutesAgo(10), session: 'sess-a' }],
    ['dead pid', { pid: 2 ** 22 + 12345, at: new Date().toISOString(), session: 'sess-a' }],
    ['another session', { pid: process.pid, at: new Date().toISOString(), session: 'sess-b' }],
    ['exited', { pid: process.pid, at: minutesAgo(0.2), exitedAt: minutesAgo(0.1), session: 'sess-a' }],
  ];
  for (const [what, record] of cases) {
    const project = makeProject();
    writeHeartbeat(project, record);
    const watcher = watchOnce(project, 'sess-a');
    try {
      await waitFor(() => readJson(heartbeatFile(project)).pid === watcher.child.pid, { what: `${what}: the new watcher beats` });
      assert.doesNotMatch(watcher.output(), /ALREADY/, what);
    } finally { watcher.child.kill('SIGTERM'); }
    await watcher.exited;
  }
});

test('watch --once with its output going to /dev/null refuses, with exit 2, and writes no heartbeat', { skip: process.platform === 'win32' }, () => {
  const project = makeProject();
  const devNull = fs.openSync('/dev/null', 'w');
  try {
    const res = spawnSync(process.execPath, [path.join(MONITOR_DIR, 'watch-buttons.js'), '--once'], { cwd: project.root, env: projectEnv(project, { CLAUDE_CODE_SESSION_ID: 'sess-a' }), stdio: ['ignore', devNull, 'pipe'], encoding: 'utf8', timeout: 30000 });
    assert.equal(res.status, 2);
    assert.match(res.stderr, /REFUSED the watcher's output goes to \/dev\/null.*run_in_background: true/s);
  } finally { fs.closeSync(devNull); }
  assert.equal(fs.existsSync(heartbeatFile(project)), false, 'it never looked alive to the hooks');
});
