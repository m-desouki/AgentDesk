// A merged task has one true status (H2), is listed once (M12), an agent that waits on its own background job is still
// working, a gate run straight from `npm run verify` in a worktree has a row, and «Remaining» does not call a merged task "not started".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { PLUGIN_DIR, git, makeStartedProject: makeProject, runScript, startScript, readJson, waitFor, tmpDir } = require('./helpers');

const MONITOR_DIR = path.join(PLUGIN_DIR, 'monitor');
const HOOK = path.join(PLUGIN_DIR, 'hooks', 'record-agent.js');
const GUARD = path.join(PLUGIN_DIR, 'hooks', 'session-guard.js');
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const serve = async (project, port) => {
  const server = startScript(project, 'server.js', []);
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  return { base, stop: async () => { server.child.kill('SIGTERM'); await server.exited; } };
};
const taskFile = (n, status) => `---\nid: TASK-${n}\ntitle: Task ${n}\nstatus: ${status}\nlabels: []\ncreated_date: '2026-11-01T00:00:00Z'\nupdated_date: '2026-11-01T00:00:00Z'\n---\n`;

test('a task merged into main stays on the merge chain while its executor still works; it is listed once and not "not started"', async (t) => {
  const port = await freePort();
  const project = makeProject({ withGit: true, config: { port }, files: { 'backlog/tasks/task-5 - A.md': taskFile(5, 'In Progress') } });
  git(project.root, 'checkout', '-q', '-b', 'task/TASK-5');
  fs.writeFileSync(path.join(project.root, 'f.txt'), 'x');
  git(project.root, 'add', '-A'); git(project.root, 'commit', '-q', '-m', 'TASK-5: work');
  git(project.root, 'checkout', '-q', 'main');
  git(project.root, 'merge', '-q', '--no-ff', '-m', 'Merge task/TASK-5', 'task/TASK-5');
  const started = new Date(Date.now() - 3600 * 1000).toISOString();
  const now = new Date().toISOString();
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({
    'exec-task-5': { id: 'exec-task-5', role: 'executor', status: 'working', task: 'TASK-5', startedAt: started, updatedAt: now, progress: 18 },
  }));
  const s = await serve(project, port);
  t.after(s.stop);
  const state = await (await fetch(`${s.base}/api/state`)).json();
  const rows = state.pipeline.rows.filter((r) => r.id === 'TASK-5');
  assert.equal(rows.length, 1);
  assert.ok(rows[0].step >= 4, `the merge chain wins over "building" (step ${rows[0].step})`);
  assert.equal(rows[0].agent && rows[0].agent.id, 'exec-task-5', 'the working agent is attached to the row');
  const worker = state.workers.find((w) => w.name === 'exec-task-5');
  assert.equal(worker.status, 'working', 'an agent that still writes is not finished by the merge');
  assert.ok(!state.remaining.rows.some((r) => r.id === 'TASK-5'), 'not listed as waiting to start');
});

test('a merged task that is still To Do: listed as merged while AgentDesk ran nothing, on the merge chain once a gate or an agent is on record', async (t) => {
  const port = await freePort();
  const project = makeProject({ withGit: true, config: { port }, files: { 'backlog/tasks/task-6 - B.md': taskFile(6, 'To Do') } });
  git(project.root, 'checkout', '-q', '-b', 'task/TASK-6');
  fs.writeFileSync(path.join(project.root, 'g.txt'), 'x');
  git(project.root, 'add', '-A'); git(project.root, 'commit', '-q', '-m', 'TASK-6: work');
  git(project.root, 'checkout', '-q', 'main');
  git(project.root, 'merge', '-q', '--no-ff', '-m', 'Merge task/TASK-6', 'task/TASK-6');
  const s = await serve(project, port);
  t.after(s.stop);
  const read = async () => (await fetch(`${s.base}/api/state`)).json();
  const isRow = (state) => state.pipeline.rows.some((r) => r.id === 'TASK-6' && r.step >= 3);
  const reasonIn = (state) => state.remaining.rows.find((r) => r.id === 'TASK-6')?.reason;
  const byHand = await read();
  assert.deepEqual([isRow(byHand), reasonIn(byHand)], [false, 'merged']);
  const ready = await (await fetch(`${s.base}/api/schedule`)).json();
  assert.ok(![...ready.ready, ...ready.idle, ...ready.waiting].some((line) => line.item === 'TASK-6'), 'its build is not offered');
  // each record alone brings the row back
  const records = {
    'checks.json': { 'TASK-1': { task: 'TASK-1', result: 'passed', finishedAt: new Date().toISOString() } },
    'agents.json': { a: { id: 'a', role: 'executor', status: 'done', task: 'TASK-6', startedAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:10:00Z' } },
  };
  for (const [name, record] of Object.entries(records)) {
    const file = path.join(project.stateDir, name);
    fs.writeFileSync(file, JSON.stringify(record));
    await waitFor(async () => { const state = await read(); return isRow(state) && !reasonIn(state); }, { what: `the row after ${name}`, timeoutMs: 20000 });
    fs.writeFileSync(file, '{}');
    await waitFor(async () => reasonIn(await read()) === 'merged', { what: `no row without ${name}`, timeoutMs: 20000 });
  }
});

test('a task merged by hand keeps its MAIN gate where the project set a gate command; the ones init writes or the built-in one do not count', async (t) => {
  const { loadConfig } = require(path.join(MONITOR_DIR, 'lib', 'config'));
  const isOwn = (lanes) => loadConfig({ cwd: makeProject({ config: { gate: { lanes } } }).root, env: {} }).gate.hasOwnLanes;
  assert.deepEqual([undefined, { full: { command: 'npm test' } }, { full: { command: ' npm run verify ' } }, { full: { command: 'make check' } }, { fast: { command: 'npm test' } }].map(isOwn), [false, false, false, true, true]);
  const port = await freePort();
  const project = makeProject({ withGit: true, config: { port, gate: { lanes: { full: { command: 'make check' } } } }, files: { 'backlog/tasks/task-6 - B.md': taskFile(6, 'In Progress') } });
  git(project.root, 'checkout', '-q', '-b', 'task/TASK-6');
  fs.writeFileSync(path.join(project.root, 'g.txt'), 'x');
  git(project.root, 'add', '-A'); git(project.root, 'commit', '-q', '-m', 'TASK-6: work');
  git(project.root, 'checkout', '-q', 'main');
  git(project.root, 'merge', '-q', '--no-ff', '-m', 'Merge task/TASK-6', 'task/TASK-6');
  const s = await serve(project, port);
  t.after(s.stop);
  const state = await (await fetch(`${s.base}/api/state`)).json();
  assert.ok(state.pipeline.rows.some((r) => r.id === 'TASK-6' && r.step >= 3), 'on the merge chain');
  assert.ok(!state.remaining.rows.some((r) => r.id === 'TASK-6'));
});

test('the page lists a task once: an agent on a task that has its own row is not a second line', () => {
  const html = fs.readFileSync(path.join(MONITOR_DIR, 'index.html'), 'utf8');
  const body = /const otherLiveAgents = \(s\) => \{[\s\S]*?\n\};/.exec(html)[0];
  const otherLiveAgents = new Function('liveLoose', `${body}; return otherLiveAgents;`)(() => []);
  const state = { pipeline: { rows: [{ id: 'TASK-757', agent: null }], loose: [] }, workers: [
    { name: 'a', active: true, taskId: 'TASK-757', startedAt: '1' },
    { name: 'b', active: true, taskId: 'TASK-9', startedAt: '2' },
    { name: 'c', active: true, taskId: '', startedAt: '3' }] };
  assert.deepEqual(otherLiveAgents(state).map((w) => w.name), ['b', 'c']);
});

const fire = (project, event, cwd) => assert.equal(runScript(project, HOOK, [], { input: JSON.stringify({ session_id: 's1', cwd: cwd || project.root, ...event }), env: { CLAUDE_PROJECT_DIR: project.root }, cwd: cwd || project.root }).status, 0);
const launchLine = (id, extra = {}) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'npm test', run_in_background: true, ...extra } }] } });
const notifyLine = (id, status) => JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', prompt: `<task-notification>\n<task-id>x</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>${status}</status>\n</task-notification>` } });

test('an agent whose turn ended while its own background job runs stays working until the final stop', () => {
  const project = makeProject();
  const dir = tmpDir('agentdesk-transcript-');
  const transcript = path.join(dir, 'agent.jsonl');
  const row = () => Object.values(readJson(path.join(project.stateDir, 'agents.json')))[0];
  fire(project, { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'l1', tool_input: { description: 'TASK-12 build', subagent_type: 'general-purpose', model: 'sonnet' } });
  fire(project, { hook_event_name: 'SubagentStart', agent_id: 'agent-bg0001', agent_type: 'general-purpose' });
  const stop = { hook_event_name: 'SubagentStop', agent_id: 'agent-bg0001', agent_type: 'general-purpose', agent_transcript_path: transcript, last_assistant_message: 'waiting for the tests' };
  fs.writeFileSync(transcript, `${launchLine('toolu_bg1')}\n`);
  fire(project, stop);
  assert.equal(row().status, 'working', 'the interim stop is not a finish');
  assert.equal(row().waitingBackground, 1);
  assert.ok(!row().endedAt);
  // the job reports back, the agent is woken (a start for the known agent) and ends for good
  fs.appendFileSync(transcript, `${notifyLine('toolu_bg1', 'completed')}\n`);
  fire(project, { hook_event_name: 'SubagentStart', agent_id: 'agent-bg0001', agent_type: 'general-purpose' });
  assert.equal(row().waitingBackground, undefined);
  fire(project, stop);
  assert.equal(row().status, 'done');
  assert.ok(row().endedAt);
});

test('a background job that already reported, or no transcript at all, does not hold the row', () => {
  const { pendingBackgroundTasks } = require(path.join(MONITOR_DIR, 'lib', 'agent-background'));
  const dir = tmpDir('agentdesk-transcript-');
  const file = path.join(dir, 'a.jsonl');
  fs.writeFileSync(file, `${launchLine('t1')}\n${launchLine('t2')}\n${launchLine('t3', { run_in_background: false })}\n${notifyLine('t1', 'failed')}\n`);
  assert.equal(pendingBackgroundTasks(file), 1, 't2 still runs; t1 reported; t3 is a foreground call');
  assert.equal(pendingBackgroundTasks(path.join(dir, 'missing.jsonl')), 0);
  assert.equal(pendingBackgroundTasks(''), 0);
});

test('a gate lane run straight in a worktree (npm run verify) gets a gate row with the worktree task', () => {
  const { jobOf } = require(path.join(MONITOR_DIR, 'lib', 'background-jobs'));
  const lanes = ['npm run verify:fast', 'npm run verify'];
  assert.equal(jobOf('npm run verify', 'en', [], []), null, 'unknown without the lanes');
  const cwd = '/repo/worktrees/task-773';
  const full = jobOf('timeout 600 npm run verify > out.log 2>&1', 'en', [], lanes, cwd);
  assert.deepEqual([full.kind, full.task], ['gate', 'TASK-773']);
  assert.equal(jobOf('cd worktrees/TASK-12 && npm run verify:fast', 'en', [], lanes, '/repo').task, 'TASK-12');
  assert.equal(jobOf('npm run verify:fastest', 'en', [], lanes, cwd), null, 'whole words only');
  assert.equal(jobOf('pgrep -f "npm run verify"', 'en', [], lanes, cwd), null, 'a mention is not a run');
  assert.equal(jobOf('git status', 'en', [], lanes, cwd), null);
});

test('PostToolUse(Bash, run_in_background) of `npm run verify` in a worktree records a gate job row', () => {
  const project = makeProject({ config: { gate: { lanes: { full: { command: 'npm run verify' }, fast: { command: 'npm run verify:fast' } } } } });
  const cwd = path.join(project.root, 'worktrees', 'task-77');
  fs.mkdirSync(cwd, { recursive: true });
  const result = runScript(project, GUARD, [], { input: JSON.stringify({ hook_event_name: 'PostToolUse', session_id: 's1', cwd, tool_name: 'Bash', tool_use_id: 'u1', tool_input: { command: 'npm run verify', run_in_background: true }, tool_response: { backgroundTaskId: 'bg9' } }), env: { CLAUDE_PROJECT_DIR: project.root }, cwd });
  assert.equal(result.status, 0);
  const rows = Object.values(readJson(path.join(project.stateDir, 'agents.json')));
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].jobKind, rows[0].task, rows[0].status], ['gate', 'TASK-77', 'working']);
});
