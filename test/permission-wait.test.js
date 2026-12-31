// "Waiting for your permission" (TASK-678): the hooks that note and end a wait, what the server makes of it, and the line on the page.
const { makeStartedProject, makeProject, startScript, freshPort, waitFor, PLUGIN_DIR, tmpDir } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { session } = require('./support/hook-events');
const { SKIP, openPage, WAIT_MS, TEST_MS } = require('./support/browser-page');
const { noteWait, clearOn, readWaits, pruneWaits, waitDir, KEEP_MS } = require('../plugin/monitor/lib/permission-wait');
const { spawnSync } = require('child_process');
const { stallOf, isPresumedGone } = require('../plugin/monitor/lib/agent-stall');
const { endReasonOf } = require('../plugin/monitor/lib/ended-agents');

const HOUR = 60 * 60 * 1000;
const SECRET = 'curl -H secret-word';
const waits = (project) => readWaits(project.stateDir).map(({ session: id, agent, tool }) => [id, agent, tool]);
const pointers = () => { try { return fs.readdirSync(path.join(process.env.AGENTDESK_HOME, 'permission')).sort(); } catch { return []; } };
const ask = (s, agent, tool = 'Bash', mode = 'default') => s.send({ ...s.common, permission_mode: mode, ...(agent ? { agent_id: agent, agent_type: 'general-purpose' } : {}), hook_event_name: 'PermissionRequest', tool_name: tool, tool_input: { command: SECRET }, permission_suggestions: [] });
const event = (s, name, more = {}) => s.send({ ...s.common, hook_event_name: name, ...more });
const batch = (s, agent) => event(s, 'PostToolBatch', { ...(agent ? { agent_id: agent, agent_type: 'general-purpose' } : {}), tool_calls: [{ tool_name: 'Bash', tool_input: { command: SECRET } }] });

test('the two new hooks are async, stay in the file of the newer events, and print nothing', () => {
  const hooks = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'hooks', 'interrupt.json'), 'utf8')).hooks;
  for (const name of ['PermissionRequest', 'PostToolBatch']) assert.deepEqual(hooks[name].flatMap((entry) => entry.hooks.map((hook) => hook.async)), [true], name);
  const older = fs.readFileSync(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'), 'utf8');
  assert.equal(/PermissionRequest|PostToolBatch/.test(older), false);
  const project = makeStartedProject();
  const s = session(project, { id: 'quiet1' });
  assert.deepEqual(ask(s), [], 'an answer here would answer the prompt');
  assert.deepEqual(batch(s), []);
});

test('a wait is noted with the tool and the asker, never the call, and each event ends the right one', () => {
  const project = makeStartedProject();
  const s = session(project, { id: 'sess1' });
  ask(s); ask(s, 'a1', 'Write'); ask(s, 'a2', 'AskUserQuestion');
  assert.deepEqual(waits(project).sort(), [['sess1', '', 'Bash'], ['sess1', 'a1', 'Write'], ['sess1', 'a2', 'AskUserQuestion']]);
  const dir = path.join(project.stateDir, 'run', 'permission');
  for (const name of fs.readdirSync(dir)) assert.equal(fs.readFileSync(path.join(dir, name), 'utf8').includes('secret'), false);
  assert.deepEqual(pointers(), ['sess1.a1', 'sess1.a2', 'sess1.main']);

  event(s, 'Stop', { stop_hook_active: false });
  assert.deepEqual(waits(project).map((w) => w[1]).sort(), ['a1', 'a2'], 'the main turn ends while its agents still wait');
  batch(s, 'a1');
  assert.deepEqual(waits(project).map((w) => w[1]), ['a2']);
  event(s, 'SubagentStop', { agent_id: 'a2', agent_type: 'general-purpose' });
  assert.deepEqual(waits(project), []);

  for (const [name, more] of [['Interrupt', { reason: 'permission_denied' }], ['UserPromptSubmit', { prompt: 'go' }], ['PostToolBatch', { tool_calls: [] }], ['StopFailure', {}]]) {
    ask(s); event(s, name, more);
    assert.deepEqual(waits(project), [], name);
  }
  ask(s, 'a3'); event(s, 'StopFailure', { agent_id: 'a3', agent_type: 'general-purpose' });
  assert.deepEqual(waits(project), []);

  ask(s); ask(s, 'a4'); event(s, 'SessionEnd', { reason: 'clear' });
  assert.deepEqual(waits(project).map((w) => w[1]), ['a4'], 'after /clear the background agents go on');
  ask(s); event(s, 'SessionEnd', { reason: 'other' });
  assert.deepEqual([waits(project), pointers()], [[], []]);

  ask(s, null, 'Bash', 'dontAsk');
  assert.deepEqual(waits(project), [], 'dontAsk refuses without a dialog');
});

// PostToolBatch as Claude Code 2.1.358 writes it: the ids stand before the calls. flipped: agent_id behind them, as a later one might.
const batchText = (id, agent, { size = 10, flipped = false, input = {} } = {}) => {
  const ids = agent ? { agent_id: agent, agent_type: 'general-purpose' } : {};
  const calls = { tool_calls: [{ tool_name: 'Bash', tool_input: { command: 'x'.repeat(size), ...input } }] };
  return JSON.stringify({ session_id: id, transcript_path: '/t.jsonl', cwd: '/p', prompt_id: 'p1', permission_mode: 'default', ...(flipped ? {} : ids),
    effort: { level: 'medium' }, model: 'm', context_window: { context_window_size: 200000 }, hook_event_name: 'PostToolBatch', ...calls, ...(flipped ? ids : {}) });
};
const clear = (input) => {
  const result = spawnSync('sh', [path.join(PLUGIN_DIR, 'hooks', 'permission-clear.sh')], { input, encoding: 'utf8', timeout: 30000 });
  assert.deepEqual([result.status, result.stdout, result.stderr], [0, '', '']);
};

test('a batch of any size ends its own asker\'s wait; with agent_id behind the calls a subagent never ends the main session\'s', () => {
  const project = makeStartedProject();
  const asked = () => waits(project).map((w) => w[1]).sort();
  for (const size of [10, 8000, 20000, 2000000]) {
    noteWait(project, { session: 'sess5', tool: 'Bash' }); noteWait(project, { session: 'sess5', agent: 'a1', tool: 'Bash' });
    clear(batchText('sess5', 'a1', { size }));
    assert.deepEqual(asked(), [''], `the agent's, ${size}`);
    clear(batchText('sess5', 'a1', { size, flipped: true }));
    assert.deepEqual(asked(), [''], `flipped, ${size}`);
    clear(batchText('sess5', null, { size }));
    assert.deepEqual(asked(), [], `the main session's, ${size}`);
  }
});

test('a tool\'s own "agent_id" parameter does not keep the main session waiting', () => {
  const project = makeStartedProject();
  for (const size of [10, 20000]) {
    noteWait(project, { session: 'sess6', tool: 'mcp__x__send' });
    clear(batchText('sess6', null, { size, input: { agent_id: 'someone' } }));
    assert.deepEqual(waits(project), [], `${size}`);
  }
});

test('the server\'s sweep removes what a dead session left, and nothing that still waits', () => {
  const project = makeStartedProject();
  const old = (file) => { const at = new Date(Date.now() - KEEP_MS - 60000); fs.utimesSync(file, at, at); };
  noteWait(project, { session: 'dead1', tool: 'Bash' }); noteWait(project, { session: 'live1', tool: 'Bash' });
  const pointerOf = (name) => path.join(process.env.AGENTDESK_HOME, 'permission', name);
  old(path.join(waitDir(project.stateDir), 'dead1.main')); old(pointerOf('dead1.main'));
  old(pointerOf('live1.main')); // its marker is still there
  fs.writeFileSync(pointerOf('gone1.main'), '/nowhere/run/permission/gone1.main\n'); old(pointerOf('gone1.main'));
  pruneWaits(project.stateDir, { root: project.root });
  assert.deepEqual(fs.readdirSync(waitDir(project.stateDir)), ['live1.main']);
  assert.deepEqual(pointers().filter((name) => /^(dead|live|gone)1\./.test(name)), ['live1.main']);
  clearOn({ hook_event_name: 'Stop', session_id: 'live1' });
});

test('no monitored project, no wait; a clear without one does nothing; odd ids and links are refused', () => {
  const project = makeStartedProject();
  const elsewhere = tmpDir('no-project-');
  const s = session(project, { id: 'sess2', cwd: elsewhere, env: { CLAUDE_PROJECT_DIR: elsewhere } });
  ask(s); batch(s);
  assert.deepEqual([waits(project), fs.existsSync(path.join(elsewhere, '.monitor'))], [[], false]);
  assert.equal(noteWait(project, { session: '../x', tool: 'Bash' }), false);
  clearOn({ hook_event_name: 'Stop', session_id: '../x' });

  const outside = tmpDir('outside-');
  fs.mkdirSync(path.join(project.stateDir, 'run'), { recursive: true });
  fs.symlinkSync(outside, path.join(project.stateDir, 'run', 'permission'));
  assert.equal(noteWait({ stateDir: project.stateDir, root: project.root }, { session: 'sess2', tool: 'Bash' }), false);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('an old wait is not shown, and one that waits is neither stalled, silent nor ended', () => {
  const project = makeStartedProject();
  noteWait(project, { session: 'old1', tool: 'Bash', now: Date.now() - KEEP_MS - 1000 });
  assert.deepEqual(readWaits(project.stateDir), []);
  clearOn({ hook_event_name: 'Stop', session_id: 'old1' });

  const long = new Date(Date.now() - 3 * HOUR).toISOString();
  const row = { status: 'working', recordedBy: 'hook', agentId: 'a1', updatedAt: long, lastActivity: long };
  const waiting = { ...row, waitingPermission: { at: long, tool: 'Bash' } };
  assert.equal(stallOf(row).level, 'bad');
  assert.equal(stallOf(waiting), null);
  assert.equal(isPresumedGone({ ...row, inTool: true }), true);
  assert.equal(isPresumedGone({ ...waiting, inTool: true }), false);
  assert.equal(endReasonOf(row, null, Date.now()), 'silent');
  assert.equal(endReasonOf(waiting, null, Date.now()), '');
});

test('the server shows the wait on the agent\'s row and the main session\'s apart, and takes both off', { timeout: 120000 }, async (t) => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port, replyLanguage: false } });
  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const state = async () => (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
  await waitFor(async () => { try { return Boolean(await state()); } catch { return false; } }, { what: 'the server', timeoutMs: 20000 });

  const s = session(project, { id: 'sess3' });
  event(s, 'SubagentStart', { agent_id: 'a1', agent_type: 'general-purpose' });
  ask(s, 'a1'); ask(s, null, 'ExitPlanMode');
  const seen = await waitFor(async () => { const now = await state(); return now.permissionWaits.length && now.workers.some((w) => w.permission) && now; }, { what: 'the waits', timeoutMs: 20000 });
  assert.deepEqual(seen.workers.filter((w) => w.permission).map((w) => w.permission.tool), ['Bash']);
  assert.deepEqual(seen.permissionWaits.map((w) => [w.tool, Boolean(w.agent)]), [['ExitPlanMode', false]]);

  batch(s, 'a1'); batch(s);
  await waitFor(async () => { const now = await state(); return !now.permissionWaits.length && !now.workers.some((w) => w.permission); }, { what: 'the waits to go', timeoutMs: 20000 });
});

for (const [language, row, main] of [['en', 'waiting for your permission', 'The main session is waiting for your answer'], ['ar', 'ينتظر إذنك', 'الجلسة الرئيسية تنتظر ردك']]) {
  test(`the page says who waits, in ${language}`, { skip: SKIP, timeout: TEST_MS }, async (t) => {
    const page = await openPage(t, { language, replyLanguage: false });
    await page.load();
    const s = session(page.project, { id: 'sess4', env: { AGENTDESK_HOME: page.env.AGENTDESK_HOME } });
    event(s, 'SubagentStart', { agent_id: 'a1', agent_type: 'general-purpose' });
    ask(s, 'a1', 'mcp__some_server__send_it'); ask(s, null, 'AskUserQuestion');
    await page.eventually(`[...document.querySelectorAll('#ops-body .stall.perm, .ox-tr .stall.perm')].some((e) => e.textContent.includes(${JSON.stringify(row)}) && e.textContent.includes('send_it'))`, 'the chip on the row');
    await page.eventually(`document.getElementById('waitbox').textContent.includes(${JSON.stringify(main)})`, 'the line in the «Needs you» box');
    event(s, 'SubagentStop', { agent_id: 'a1', agent_type: 'general-purpose' }); event(s, 'Stop', { stop_hook_active: false });
    await page.eventually(`!document.querySelector('.stall.perm') && !document.getElementById('waitbox').textContent.includes(${JSON.stringify(main)})`, 'both gone');
  });
}
