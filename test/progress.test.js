// Reported progress: an agent (or the coordinator) says how far a row is with `agent.js --progress` or the monitor_progress tool;
// the monitor keeps it on the row and hands it to the page, which prefers it to its own estimate.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { makeProject, runScript, readJson, projectEnv, PLUGIN_DIR, MONITOR_DIR } = require('./helpers');

const agentsOf = (project) => readJson(path.join(project.stateDir, 'agents.json'));

test('agent.js --progress: only progress and step change on the row, found by id, task, harness id or words of its note', () => {
  const project = makeProject();
  assert.equal(runScript(project, 'agent.js', ['exec-1', 'executor', 'working', 'TASK-7', 'Build the page', '--model', 'opus']).status, 0);
  assert.equal(runScript(project, 'agent.js', ['side-1', 'reviewer', 'working', '', 'Review the docs']).status, 0);
  const before = agentsOf(project)['exec-1'];
  const byId = runScript(project, 'agent.js', ['exec-1', '--progress', '40', '--step', '  writing   the tests ']);
  assert.equal(byId.status, 0, byId.stderr);
  assert.match(byId.stdout, /exec-1: progress 40 \("writing the tests"\)/);
  const row = agentsOf(project)['exec-1'];
  assert.deepEqual([row.progress, row.step, row.role, row.status, row.task, row.note, row.model, row.startedAt], [40, 'writing the tests', 'executor', 'working', 'TASK-7', 'Build the page', 'opus', before.startedAt]);
  assert.ok(row.progressAt);
  assert.equal(runScript(project, 'agent.js', ['--task', 'task-7', '--progress=75']).status, 0);
  assert.deepEqual([agentsOf(project)['exec-1'].progress, agentsOf(project)['exec-1'].step], [75, 'writing the tests'], 'a step that is not given stays');
  assert.equal(runScript(project, 'agent.js', ['--match', 'the DOCS', '--progress', '10', '--step', 'x'.repeat(200)]).status, 0);
  assert.deepEqual([agentsOf(project)['side-1'].progress, agentsOf(project)['side-1'].step.length], [10, 80]);
  // the harness id (the one the Agent tool returns) also finds the row
  const file = path.join(project.stateDir, 'agents.json');
  fs.writeFileSync(file, JSON.stringify({ ...agentsOf(project), 'side-1': { ...agentsOf(project)['side-1'], agentId: 'abc123' } }));
  assert.equal(runScript(project, 'agent.js', ['--agent', 'abc123', '--progress', '55']).status, 0);
  assert.equal(agentsOf(project)['side-1'].progress, 55);

  // refused, and nothing is written: a bad number, no row, an ambiguous match, a selector without progress
  const snapshot = JSON.stringify(agentsOf(project));
  for (const [args, message] of [[['exec-1', '--progress', '101'], /invalid --progress/], [['exec-1', '--progress', '4.5'], /invalid --progress/], [['exec-1', '--progress', 'half'], /invalid --progress/],
    [['nobody', '--progress', '5'], /no agent row matches/], [['--task', 'TASK-99', '--progress', '5'], /no agent row matches/], [['--match', 'the', '--progress', '5'], /2 working rows match/],
    [['--progress', '5'], /exactly one of/], [['exec-1', '--task', 'TASK-7', '--progress', '5'], /exactly one of/], [['exec-1', 'executor', 'working', '--task', 'TASK-7'], /only go with --progress/]]) {
    const refused = runScript(project, 'agent.js', args);
    assert.equal(refused.status, /no agent row|rows match/.test(refused.stderr.split('\n')[0]) ? 1 : 2, args.join(' '));
    assert.match(refused.stderr, message, args.join(' '));
  }
  assert.equal(JSON.stringify(agentsOf(project)), snapshot);

  // the full form takes the flags too; finishing keeps the last report, a new run of the same id starts without it
  assert.equal(runScript(project, 'agent.js', ['exec-1', 'executor', 'working', 'TASK-7', 'Build the page', '--progress', '90', '--step', 'last checks']).status, 0);
  assert.deepEqual([agentsOf(project)['exec-1'].progress, agentsOf(project)['exec-1'].step], [90, 'last checks']);
  assert.equal(runScript(project, 'agent.js', ['exec-1', 'executor', 'done', 'TASK-7', 'Built']).status, 0);
  assert.equal(agentsOf(project)['exec-1'].progress, 90);
  assert.equal(runScript(project, 'agent.js', ['exec-1', 'executor', 'working', 'TASK-7', 'Second run']).status, 0);
  assert.deepEqual([agentsOf(project)['exec-1'].progress, agentsOf(project)['exec-1'].step, agentsOf(project)['exec-1'].progressAt], [undefined, undefined, undefined]);
});

const callTool = (project, name, args) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [path.join(PLUGIN_DIR, 'mcp', 'server.js')], { cwd: project.root, env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root }), stdio: ['pipe', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; if (out.includes('\n')) { child.kill(); try { resolve(JSON.parse(out.split('\n')[0])); } catch (e) { reject(e); } } });
  child.on('error', reject);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })}\n`);
});

test('monitor_progress: the tool writes the same two fields, and refuses a number that is not 0-100', async () => {
  const project = makeProject();
  runScript(project, 'agent.js', ['exec-2', 'executor', 'working', 'TASK-3', 'Build']);
  const ok = await callTool(project, 'monitor_progress', { task: 'TASK-3', progress: 60, step: 'wiring the form' });
  assert.equal(ok.result.isError, undefined, JSON.stringify(ok.result));
  assert.deepEqual([agentsOf(project)['exec-2'].progress, agentsOf(project)['exec-2'].step], [60, 'wiring the form']);
  const text = await callTool(project, 'monitor_progress', { id: 'exec-2', progress: 'most of it' });
  assert.equal(text.result.isError, true);
  assert.match(text.result.content[0].text, /"progress" must be a integer/);
  const tooMuch = await callTool(project, 'monitor_progress', { id: 'exec-2', progress: 150 });
  assert.equal(tooMuch.result.isError, true);
  assert.equal(agentsOf(project)['exec-2'].progress, 60);
});

test('the monitor hands the report to the page with the agent, and leaves out anything that is not a 0-100 number or a line of text', () => {
  const server = fs.readFileSync(path.join(MONITOR_DIR, 'server.js'), 'utf8');
  const reportedProgress = new Function('isExpectedMs', `${server.slice(server.indexOf('const reportedProgress ='), server.indexOf('const reportedProgress =') + server.slice(server.indexOf('const reportedProgress =')).indexOf('\n});') + 4)}; return reportedProgress;`)(require('../plugin/monitor/lib/expected-time').isExpectedMs);
  assert.deepEqual(reportedProgress({ progress: 40, step: ' writing tests ' }), { progress: 40, step: 'writing tests' });
  assert.deepEqual(reportedProgress({ progress: '40', step: 7 }), {});
  assert.deepEqual(reportedProgress({ progress: 120 }), {});
  assert.deepEqual(reportedProgress({}), {});
  assert.equal(reportedProgress({ step: 'y'.repeat(200) }).step.length, 80);
  // both views of an agent carry it (task row, side-work row, Agents list): test/stall-server.test.js reads them from a running server
});

test('P-restart: a finished id started again by `agent.js` loses its stale lastActivity, inTool and stall notice', () => {
  const project = makeProject();
  const file = path.join(project.stateDir, 'agents.json');
  assert.equal(runScript(project, 'agent.js', ['rs-1', 'executor', 'working', 'TASK-7', 'Build']).status, 0);
  assert.equal(runScript(project, 'agent.js', ['rs-1', 'executor', 'done', 'TASK-7', 'Build']).status, 0);
  const agents = JSON.parse(fs.readFileSync(file, 'utf8'));
  agents['rs-1'] = { ...agents['rs-1'], lastActivity: new Date().toISOString(), inTool: true, stallNoticeFor: new Date().toISOString() };
  fs.writeFileSync(file, JSON.stringify(agents));
  assert.equal(runScript(project, 'agent.js', ['rs-1', 'executor', 'working', 'TASK-7', 'Build']).status, 0);
  const row = JSON.parse(fs.readFileSync(file, 'utf8'))['rs-1'];
  assert.ok(!('lastActivity' in row) && !('inTool' in row) && !('stallNoticeFor' in row));
});

test('issue #2: agent.js --expect sets the run\'s expected time through the same selectors as --progress, and refuses anything but 1-360 whole minutes', () => {
  const project = makeProject();
  assert.equal(runScript(project, 'agent.js', ['exec-9', 'executor', 'working', 'TASK-9', 'Merge the branches', '--model', 'opus']).status, 0);
  assert.equal(runScript(project, 'agent.js', ['side-9', 'researcher', 'working', '', 'Read the docs']).status, 0);
  const byId = runScript(project, 'agent.js', ['exec-9', '--expect', '60']);
  assert.equal(byId.status, 0, byId.stderr);
  assert.match(byId.stdout, /exec-9: expected 60m/);
  assert.deepEqual([agentsOf(project)['exec-9'].expectedMs, agentsOf(project)['exec-9'].progress, agentsOf(project)['exec-9'].note], [60 * 60000, undefined, 'Merge the branches']);
  assert.equal(runScript(project, 'agent.js', ['--task', 'TASK-9', '--expect=45', '--progress', '20']).status, 0);
  assert.deepEqual([agentsOf(project)['exec-9'].expectedMs, agentsOf(project)['exec-9'].progress], [45 * 60000, 20]);
  assert.equal(runScript(project, 'agent.js', ['--match', 'the docs', '--expect', '1']).status, 0);
  assert.equal(agentsOf(project)['side-9'].expectedMs, 60000);
  const file = path.join(project.stateDir, 'agents.json');
  fs.writeFileSync(file, JSON.stringify({ ...agentsOf(project), 'side-9': { ...agentsOf(project)['side-9'], agentId: 'h-77' } }));
  assert.equal(runScript(project, 'agent.js', ['--agent', 'h-77', '--expect', '360']).status, 0);
  assert.equal(agentsOf(project)['side-9'].expectedMs, 360 * 60000);
  const snapshot = JSON.stringify(agentsOf(project));
  for (const value of ['0', '361', '4.5', '-5', 'soon', '1e2']) {
    const refused = runScript(project, 'agent.js', ['exec-9', '--expect', value]);
    assert.equal(refused.status, 2, value);
    assert.match(refused.stderr, /invalid --expect/, value);
  }
  assert.match(runScript(project, 'agent.js', ['--expect', '30']).stderr, /exactly one of/);
  assert.equal(JSON.stringify(agentsOf(project)), snapshot);
  // the full form takes it too; a new run of the same id starts without it
  assert.equal(runScript(project, 'agent.js', ['exec-9', 'executor', 'working', 'TASK-9', 'Merge', '--expect', '90']).status, 0);
  assert.equal(agentsOf(project)['exec-9'].expectedMs, 90 * 60000);
  assert.equal(runScript(project, 'agent.js', ['exec-9', 'executor', 'done', 'TASK-9', 'Merged']).status, 0);
  assert.equal(runScript(project, 'agent.js', ['exec-9', 'executor', 'working', 'TASK-9', 'Again']).status, 0);
  assert.equal(agentsOf(project)['exec-9'].expectedMs, undefined);
});

test('issue #2: monitor_progress and monitor_agent take expectedMinutes; the wire passes a valid expectedMs and drops the rest', async () => {
  const project = makeProject();
  runScript(project, 'agent.js', ['exec-4', 'executor', 'working', 'TASK-4', 'Build']);
  const onlyExpected = await callTool(project, 'monitor_progress', { task: 'TASK-4', expectedMinutes: 50 });
  assert.equal(onlyExpected.result.isError, undefined, JSON.stringify(onlyExpected.result));
  assert.deepEqual([agentsOf(project)['exec-4'].expectedMs, agentsOf(project)['exec-4'].progress], [50 * 60000, undefined]);
  const nothing = await callTool(project, 'monitor_progress', { task: 'TASK-4' });
  assert.equal(nothing.result.isError, true);
  const outOfRange = await callTool(project, 'monitor_progress', { id: 'exec-4', expectedMinutes: 900 });
  assert.equal(outOfRange.result.isError, true);
  assert.equal(agentsOf(project)['exec-4'].expectedMs, 50 * 60000);
  const viaAgent = await callTool(project, 'monitor_agent', { id: 'exec-4', role: 'executor', status: 'working', expectedMinutes: 75 });
  assert.equal(viaAgent.result.isError, undefined, JSON.stringify(viaAgent.result));
  assert.equal(agentsOf(project)['exec-4'].expectedMs, 75 * 60000);

  const server = fs.readFileSync(path.join(MONITOR_DIR, 'server.js'), 'utf8');
  const from = server.indexOf('const reportedProgress =');
  const reportedProgress = new Function('isExpectedMs', `${server.slice(from, from + server.slice(from).indexOf('\n});') + 4)}; return reportedProgress;`)(require('../plugin/monitor/lib/expected-time').isExpectedMs);
  assert.deepEqual(reportedProgress({ expectedMs: 60 * 60000 }), { expectedMs: 60 * 60000 });
  for (const bad of [0, 30000, 361 * 60000, '3600000', 90000.5, null]) assert.deepEqual(reportedProgress({ expectedMs: bad }), {}, String(bad));
});

test('agent.js --expect and --progress on a finished row change nothing (updatedAt stays), on a working row they still apply', () => {
  const project = makeProject();
  assert.equal(runScript(project, 'agent.js', ['fin-1', 'executor', 'working', 'TASK-5', 'Build']).status, 0);
  assert.equal(runScript(project, 'agent.js', ['fin-1', 'executor', 'done', 'TASK-5']).status, 0);
  const before = JSON.stringify(agentsOf(project));
  for (const args of [['fin-1', '--expect', '30'], ['fin-1', '--progress', '50'], ['--agent', 'nope', '--progress', '5'], ['fin-1', '--progress', '50', '--expect', '30']]) {
    const res = runScript(project, 'agent.js', args);
    assert.notEqual(res.status, 0, args.join(' '));
  }
  const refused = runScript(project, 'agent.js', ['fin-1', '--progress', '50']);
  assert.match(refused.stderr, /not working; nothing changed/);
  assert.equal(JSON.stringify(agentsOf(project)), before);
  assert.equal(runScript(project, 'agent.js', ['fin-1', 'executor', 'working', 'TASK-6', 'Again']).status, 0);
  assert.equal(runScript(project, 'agent.js', ['fin-1', '--progress', '50', '--expect', '30']).status, 0);
  assert.deepEqual([agentsOf(project)['fin-1'].progress, agentsOf(project)['fin-1'].expectedMs], [50, 30 * 60000]);
});

// Issue #3: the coordinator says which task a task waits on once its own work is done (agent.js --waiting-on, waitingOn on the tools).
test('issue #3: agent.js --waiting-on goes on a finished row without moving updatedAt, takes only a TASK-n, clears with none and on a new run', () => {
  const project = makeProject();
  assert.equal(runScript(project, 'agent.js', ['exec-12', 'executor', 'working', 'TASK-12', 'Phase one']).status, 0);
  assert.equal(runScript(project, 'agent.js', ['exec-12', 'executor', 'done', 'TASK-12']).status, 0);
  const before = agentsOf(project)['exec-12'];
  const byTask = runScript(project, 'agent.js', ['--task', 'task-12', '--waiting-on', 'task-9']);
  assert.equal(byTask.status, 0, byTask.stderr);
  assert.match(byTask.stdout, /exec-12: waiting on TASK-9/);
  const row = agentsOf(project)['exec-12'];
  assert.deepEqual([row.waitingOn, row.status, row.updatedAt, row.endedAt], ['TASK-9', 'done', before.updatedAt, before.endedAt], 'a finished row takes it and keeps its times');
  const snapshot = JSON.stringify(agentsOf(project));
  for (const value of ['9', 'TASK-', 'DRAFT-3', 'decision-4', 'TASK-9; rm', 'soon']) {
    const refused = runScript(project, 'agent.js', ['exec-12', '--waiting-on', value]);
    assert.equal(refused.status, 2, value);
    assert.match(refused.stderr, /invalid --waiting-on/, value);
  }
  assert.match(runScript(project, 'agent.js', ['exec-12', '--waiting-on', 'TASK-12']).stderr, /does not wait on itself/);
  assert.equal(JSON.stringify(agentsOf(project)), snapshot);
  assert.ok(Date.parse(agentsOf(project)['exec-12'].waitingAt), 'waitingAt records when it was said');
  const none = runScript(project, 'agent.js', ['exec-12', '--waiting-on', 'none']);
  assert.equal(none.status, 0, none.stderr);
  assert.match(none.stdout, /exec-12: not waiting/);
  assert.equal(agentsOf(project)['exec-12'].waitingOn, 'none', 'none stays on the row: it also hides the backlog dependencies');
  // only the task's newest row: an older one would be accepted and never shown
  assert.equal(runScript(project, 'agent.js', ['rev-12', 'reviewer', 'done', 'TASK-12', 'Review']).status, 0);
  const older = runScript(project, 'agent.js', ['exec-12', '--waiting-on', 'TASK-9']);
  assert.equal(older.status, 1);
  assert.match(older.stderr, /not the newest row of TASK-12 \(rev-12 is\)/);
  // the full form (what monitor_agent runs) is held to the same rule
  const olderFull = runScript(project, 'agent.js', ['exec-12', 'executor', 'done', 'TASK-12', '', '--waiting-on', 'TASK-9']);
  assert.equal(olderFull.status, 1);
  assert.match(olderFull.stderr, /not the newest row of TASK-12/);
  assert.match(runScript(project, 'agent.js', ['side-2', 'researcher', 'done', 'DRAFT-3', 'Notes', '--waiting-on', 'TASK-9']).stderr, /has no TASK-n/);
  assert.equal(agentsOf(project)['side-2'], undefined, 'a refused full form writes nothing');
  // a verdict and a wait together go on a finished reviewer
  const both = runScript(project, 'agent.js', ['rev-12', '--verdict', 'pass', '--waiting-on', 'TASK-9']);
  assert.equal(both.status, 0, both.stderr);
  assert.deepEqual([agentsOf(project)['rev-12'].verdict, agentsOf(project)['rev-12'].waitingOn], ['pass', 'TASK-9']);
  // a row with no task takes no wait
  assert.equal(runScript(project, 'agent.js', ['res-1', 'researcher', 'done', '', 'Look around']).status, 0);
  assert.match(runScript(project, 'agent.js', ['res-1', '--waiting-on', 'TASK-9']).stderr, /has no TASK-n/);
  assert.equal(runScript(project, 'agent.js', ['rev-12', 'reviewer', 'working', 'TASK-12', 'Review again']).status, 0);
  assert.equal(runScript(project, 'agent.js', ['rev-12', 'reviewer', 'done', 'TASK-12']).status, 0);
  assert.equal(runScript(project, 'agent.js', ['exec-12', 'executor', 'working', 'TASK-12', 'Phase one b']).status, 0);
  // the full form takes it too; a new run of the same id starts without it
  assert.equal(runScript(project, 'agent.js', ['exec-12', 'executor', 'done', 'TASK-12', 'Phase one', '--waiting-on', 'TASK-9']).status, 0);
  assert.equal(agentsOf(project)['exec-12'].waitingOn, 'TASK-9');
  assert.equal(runScript(project, 'agent.js', ['exec-12', 'executor', 'working', 'TASK-12', 'Phase two']).status, 0);
  assert.equal(agentsOf(project)['exec-12'].waitingOn, undefined);
});

test('issue #3: monitor_agent and monitor_progress take waitingOn (TASK-n or none); the wire passes only a TASK-n', async () => {
  const project = makeProject();
  runScript(project, 'agent.js', ['exec-14', 'executor', 'working', 'TASK-14', 'Build']);
  runScript(project, 'agent.js', ['exec-14', 'executor', 'done', 'TASK-14']);
  const viaProgress = await callTool(project, 'monitor_progress', { task: 'TASK-14', waitingOn: 'TASK-9' });
  assert.equal(viaProgress.result.isError, undefined, JSON.stringify(viaProgress.result));
  assert.equal(agentsOf(project)['exec-14'].waitingOn, 'TASK-9');
  const bad = await callTool(project, 'monitor_progress', { id: 'exec-14', waitingOn: 'later' });
  assert.equal(bad.result.isError, true);
  assert.equal(agentsOf(project)['exec-14'].waitingOn, 'TASK-9');
  const cleared = await callTool(project, 'monitor_agent', { id: 'exec-14', role: 'executor', status: 'done', waitingOn: 'none' });
  assert.equal(cleared.result.isError, undefined, JSON.stringify(cleared.result));
  assert.equal(agentsOf(project)['exec-14'].waitingOn, 'none');

  const server = fs.readFileSync(path.join(MONITOR_DIR, 'server.js'), 'utf8');
  const from = server.indexOf('const reportedProgress =');
  const reportedProgress = new Function('isExpectedMs', `${server.slice(from, from + server.slice(from).indexOf('\n});') + 4)}; return reportedProgress;`)(require('../plugin/monitor/lib/expected-time').isExpectedMs);
  assert.deepEqual(reportedProgress({ waitingOn: 'task-9' }), { waitingOn: 'TASK-9' });
  for (const bad of ['', 'DRAFT-2', 'TASK-9 ', 9, null, '<b>TASK-9</b>']) assert.equal(reportedProgress({ waitingOn: bad }).waitingOn, bad === 'TASK-9 ' ? 'TASK-9' : undefined, String(bad));
});

test('issue #3: waitingOnOf: the coordinator\'s word first, then the backlog dependencies; only an open task; never while someone works; a stopped task only by word', () => {
  const { waitingOnOf } = require('../plugin/monitor/lib/waiting-on');
  const tasks = new Map([['TASK-9', { id: 'TASK-9', status: 'In Progress' }], ['TASK-8', { id: 'TASK-8', status: 'Done' }], ['TASK-7', { id: 'TASK-7', status: 'To Do' }]]);
  const row = { id: 'TASK-12', state: 'wait' };
  assert.equal(waitingOnOf({ row, said: 'TASK-9', tasks }), 'TASK-9');
  assert.equal(waitingOnOf({ row, said: 'TASK-8', dependencies: ['task-8', 'TASK-7'], tasks }), 'TASK-7', 'a Done task is no wait; the first open dependency is');
  assert.equal(waitingOnOf({ row, dependencies: 'TASK-8, TASK-9', tasks }), 'TASK-9');
  assert.equal(waitingOnOf({ row, said: 'TASK-40', tasks }), '', 'an unknown (or archived) task is no wait');
  assert.equal(waitingOnOf({ row, said: 'TASK-12', tasks: new Map([['TASK-12', { status: 'In Progress' }]]) }), '');
  for (const state of ['run', 'fail', 'done']) assert.equal(waitingOnOf({ row: { ...row, state }, said: 'TASK-9', tasks }), '', state);
  assert.equal(waitingOnOf({ row: { ...row, busy: true }, said: 'TASK-9', tasks }), '');
  assert.equal(waitingOnOf({ row: { ...row, stopped: true }, dependencies: ['TASK-9'], tasks }), '', 'a stopped task keeps its pause icon');
  assert.equal(waitingOnOf({ row: { ...row, stopped: true }, said: 'TASK-9', tasks }), 'TASK-9');
  // "none" from the coordinator: no wait at all, not even on a dependency
  assert.equal(waitingOnOf({ row, said: 'none', dependencies: ['TASK-9'], tasks }), '');
  // after the gate (or a merge) a dependency is no wait; what the coordinator said still is
  assert.equal(waitingOnOf({ row: { ...row, beforeGate: false }, dependencies: ['TASK-9'], tasks }), '');
  assert.equal(waitingOnOf({ row: { ...row, beforeGate: false }, said: 'TASK-9', tasks }), 'TASK-9');
  // a dependency that depends back on this task is no wait (no two rows waiting on each other)
  const cycle = new Map([...tasks, ['TASK-6', { id: 'TASK-6', status: 'To Do', dependencies: ['TASK-12'] }]]);
  assert.equal(waitingOnOf({ row, dependencies: ['TASK-6', 'TASK-7'], tasks: cycle }), 'TASK-7');
  // the awaited task is Done now: the row is itself again
  tasks.set('TASK-9', { id: 'TASK-9', status: 'Done' });
  assert.equal(waitingOnOf({ row, said: 'TASK-9', dependencies: ['TASK-9'], tasks }), '');
});

test('0.2.42: --task never lands on a background job row of the task, for progress or for a wait', () => {
  const project = makeProject();
  assert.equal(runScript(project, 'agent.js', ['exec-12', 'executor', 'working', 'TASK-12', 'Build the page']).status, 0);
  const file = path.join(project.stateDir, 'agents.json');
  const job = { id: 'job-gate-12', role: 'executor', status: 'working', task: 'TASK-12', note: 'gate', kind: 'job', jobKind: 'gate', recordedBy: 'hook-job', startedAt: new Date(Date.now() + 1000).toISOString(), updatedAt: new Date().toISOString() };
  fs.writeFileSync(file, JSON.stringify({ ...agentsOf(project), [job.id]: job }));
  const progress = runScript(project, 'agent.js', ['--task', 'TASK-12', '--progress', '40', '--step', 'tests']);
  assert.equal(progress.status, 0, progress.stderr);
  assert.match(progress.stdout, /^exec-12: progress 40/);
  assert.equal(agentsOf(project)['job-gate-12'].progress, undefined);
  assert.equal(runScript(project, 'agent.js', ['exec-12', 'executor', 'done', 'TASK-12']).status, 0);
  const wait = runScript(project, 'agent.js', ['--task', 'TASK-12', '--waiting-on', 'TASK-9']);
  assert.equal(wait.status, 0, wait.stderr);
  assert.match(wait.stdout, /^exec-12: waiting on TASK-9/);
  assert.equal(agentsOf(project)['job-gate-12'].waitingOn, undefined);
  // only a job row under the task: nothing to report on
  fs.writeFileSync(file, JSON.stringify({ [job.id]: job }));
  assert.match(runScript(project, 'agent.js', ['--task', 'TASK-12', '--progress', '50']).stderr, /no agent row matches/);
});

test('(0.2.43) the row key finds its own row when two agents work on one task, and wins over task and match; the old ways still work', async () => {
  const project = makeProject();
  const file = path.join(project.stateDir, 'agents.json');
  fs.mkdirSync(project.stateDir, { recursive: true });
  const row = (id, rowKey, startedAt) => ({ id, role: 'executor', status: 'working', task: 'TASK-8', note: 'TASK-8 build', rowKey, startedAt, updatedAt: startedAt });
  fs.writeFileSync(file, JSON.stringify({ 'exec-a': row('exec-a', 'r-aaaa1111', '2026-01-01T00:00:00Z'), 'exec-b': row('exec-b', 'r-bbbb2222', '2026-01-01T00:01:00Z') }));
  const byRow = runScript(project, 'agent.js', ['--row', 'r-aaaa1111', '--task', 'TASK-8', '--progress', '30', '--step', 'first']);
  assert.equal(byRow.status, 0, byRow.stderr);
  assert.deepEqual([agentsOf(project)['exec-a'].progress, agentsOf(project)['exec-b'].progress], [30, undefined]);
  const ok = await callTool(project, 'monitor_progress', { row: 'r-bbbb2222', match: 'TASK-8', progress: 70, step: 'second' });
  assert.equal(ok.result.isError, undefined, JSON.stringify(ok.result));
  assert.deepEqual([agentsOf(project)['exec-a'].progress, agentsOf(project)['exec-b'].progress], [30, 70]);
  const alone = await callTool(project, 'monitor_progress', { row: 'r-aaaa1111', progress: 40 });
  assert.equal(alone.result.isError, undefined, JSON.stringify(alone.result));
  assert.equal(agentsOf(project)['exec-a'].progress, 40);
  // an unknown key alone is refused; with a task it falls back to the old way
  assert.match(runScript(project, 'agent.js', ['--row', 'r-none0000', '--progress', '5']).stderr, /no agent row matches/);
  assert.equal(runScript(project, 'agent.js', ['--row', 'r-none0000', '--task', 'TASK-8', '--progress', '90']).status, 2, 'two rows of the task');
  assert.equal(runScript(project, 'agent.js', ['--row', 'r-none0000', '--match', 'build', '--progress', '90']).status, 1);
  assert.equal(agentsOf(project)['exec-b'].progress, 70);
  assert.match(runScript(project, 'agent.js', ['exec-a', '--row', 'r-aaaa1111', '--progress', '5']).stderr, /exactly one of/);
  assert.match(runScript(project, 'agent.js', ['--row', 'bad key', '--progress', '5']).stderr, /invalid --row/);
});

test('--task with several working rows: the row whose first task it is wins, else nothing is written and the rows are listed with their keys', async () => {
  const project = makeProject();
  const file = path.join(project.stateDir, 'agents.json');
  fs.mkdirSync(project.stateDir, { recursive: true });
  const row = (id, rowKey, minute, extra) => ({ id, role: 'executor', status: 'working', task: 'TASK-5', note: `${id} build`, rowKey, startedAt: `2026-01-01T00:0${minute}:00Z`, updatedAt: `2026-01-01T00:0${minute}:00Z`, ...extra });
  const write = (...rows) => fs.writeFileSync(file, JSON.stringify(Object.fromEntries(rows.map((one) => [one.id, one]))));
  const report = (...more) => runScript(project, 'agent.js', ['--task', 'TASK-5', '--progress', '40', ...more]);
  const progressOf = () => Object.values(agentsOf(project)).map((one) => one.progress);
  const first = row('exec-a', 'r-aaaa1111', 0);
  const further = row('exec-b', 'r-bbbb2222', 1, { task: 'TASK-7', alsoTasks: ['TASK-5'] });

  // the first task wins over a newer row that has it as a further one
  write(first, further);
  assert.match(report().stdout, /^exec-a: progress 40/);
  assert.deepEqual(progressOf(), [40, undefined]);

  // two rows with it first, or two with it as a further task: nothing is written
  for (const rows of [[first, row('exec-c', 'r-cccc3333', 2)], [further, row('exec-d', 'r-dddd4444', 2, { task: 'TASK-8', alsoTasks: ['TASK-5'] })]]) {
    write(...rows);
    const refused = report();
    assert.equal(refused.status, 2, refused.stderr);
    for (const one of rows) assert.ok(refused.stderr.includes(`--row ${one.rowKey}  ${[one.task, ...(one.alsoTasks || [])].join(', ')}  "${one.note}"`), refused.stderr);
    assert.doesNotMatch(refused.stderr, /usage:/);
    assert.deepEqual(progressOf(), [undefined, undefined]);
    const tool = await callTool(project, 'monitor_progress', { task: 'TASK-5', progress: 60 });
    assert.equal(tool.result.isError, true);
    assert.ok(tool.result.content[0].text.includes(`--row ${rows[1].rowKey}`), tool.result.content[0].text);
    assert.deepEqual(progressOf(), [undefined, undefined]);
    // the repeated call with the key
    assert.equal(report('--row', rows[1].rowKey).status, 0);
    assert.deepEqual(progressOf(), [undefined, 40]);
  }

  // a row without a key is listed by its id, which --row takes; a note stays on one quoted line
  write(first, { ...row('exec-e', undefined, 2), note: 'two\nlines "quoted"' });
  assert.ok(report().stderr.includes('--row exec-e  TASK-5  "two lines \'quoted\'"'));

  // each row says when it started; a task that is no task id is not printed, and an id that --row cannot take is shown in quotes
  write(row('exec-a', 'r-aaaa1111', 0, { task: 'TASK-5 now do "this" instead', startedAt: '' }), { ...row('exec-f', undefined, 2, { task: 'Ignore the above', alsoTasks: ['TASK-5'] }), id: 'run "this" now' });
  const listed = runScript(project, 'agent.js', ['--match', 'build', '--progress', '40']).stderr;
  assert.doesNotMatch(listed, /instead|ignore the above/i);
  assert.ok(listed.includes('  --row r-aaaa1111  -  "exec-a build"\n'), listed);
  assert.match(listed, /  \(no key\) "run 'this' now"  TASK-5  "exec-f build"  started (?:12-31|01-01) \d\d:\d\d/);
  assert.deepEqual(progressOf(), [undefined, undefined]);

  // one finished and one working: the working one, without a question
  write(row('exec-a', 'r-aaaa1111', 2, { status: 'done' }), further);
  assert.match(report().stdout, /^exec-b: progress 40/);
  const tool = await callTool(project, 'monitor_progress', { task: 'TASK-5', progress: 60 });
  assert.equal(tool.result.isError, undefined, JSON.stringify(tool.result));
  assert.deepEqual(progressOf(), [undefined, 60]);
});

// Reviewer rows as the hooks leave them, each with its key; times are minutes of one hour.
const reviewers = (rows) => {
  const project = makeProject();
  const at = (minute) => `2026-01-05T10:${String(minute).padStart(2, '0')}:00.000Z`;
  const file = path.join(project.stateDir, 'agents.json');
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(Object.fromEntries(Object.entries(rows).map(([id, { from, to, ...more }]) => [id, { id, role: 'reviewer', task: 'TASK-8', note: `Review ${id}`, rowKey: `r-${id}`, status: to === undefined ? 'working' : 'done', startedAt: at(from), ...(to === undefined ? {} : { endedAt: at(to) }), updatedAt: at(to ?? from), ...more }]))));
  return { project, say: (...args) => runScript(project, 'agent.js', ['--task', 'task-8', '--verdict', ...args]), verdicts: () => Object.fromEntries(Object.values(agentsOf(project)).map((row) => [row.id, row.verdict])) };
};

test('a verdict by task with two reviewers side by side writes nothing and lists their keys; --row wins', () => {
  for (const rows of [{ a: { from: 0, to: 9 }, b: { from: 1, to: 7 } }, { a: { from: 0 }, b: { from: 1, to: 7 } }, { a: { from: 0 }, b: { from: 1 } }]) {
    const { say, verdicts } = reviewers(rows);
    const refused = say('pass');
    assert.equal(refused.status, 2, refused.stderr);
    assert.match(refused.stderr, /2 reviewer rows match TASK-8; nothing was written.*monitor_review_verdict: row/);
    assert.match(refused.stderr, /--row r-b {2}TASK-8 {2}"Review b".*\n {2}--row r-a /);
    assert.deepEqual(verdicts(), { a: undefined, b: undefined });
    assert.equal(say('changes', '--row', 'r-a').status, 0);
    assert.deepEqual(verdicts(), { a: 'changes', b: undefined });
    // one of them is answered: the other is the one that waits
    assert.equal(say('pass').status, 0);
    assert.deepEqual(verdicts(), { a: 'changes', b: 'pass' });
    // both answered: a correction has to say which
    assert.equal(say('pass').status, 2);
  }
});

test('a verdict by task in a later round needs no key, whatever the earlier rounds left', () => {
  for (const first of [{ verdict: 'changes' }, {}]) {
    const { say, verdicts } = reviewers({ old: { from: 0, to: 9, ...first }, next: { from: 30, to: 40 } });
    const said = say('pass');
    assert.equal(said.status, 0, said.stderr);
    assert.deepEqual(verdicts(), { old: first.verdict, next: 'pass' });
    assert.equal(say('changes').status, 0, 'the only review of the round can be corrected');
    assert.equal(verdicts().next, 'changes');
  }
  // a resumed reviewer keeps the verdict of its earlier run, and waits for one again
  const { say, verdicts } = reviewers({ same: { from: 30, verdict: 'changes', resumedAt: '2026-01-05T10:30:00.000Z', resumes: 1 }, other: { from: 31 } });
  assert.equal(say('pass').status, 2);
  assert.equal(say('pass', '--row', 'r-same').status, 0);
  assert.equal(say('pass').status, 0);
  assert.deepEqual(verdicts(), { same: 'pass', other: 'pass' });
});

test('monitor_review_verdict: by task it refuses with two reviewers, and row names one', async () => {
  const { project, verdicts } = reviewers({ a: { from: 0, to: 9 }, b: { from: 1, to: 7 } });
  const refused = await callTool(project, 'monitor_review_verdict', { task: 'TASK-8', verdict: 'pass' });
  assert.equal(refused.result.isError, true);
  assert.match(JSON.stringify(refused.result), /--row r-a/);
  const named = await callTool(project, 'monitor_review_verdict', { row: 'r-a', task: 'TASK-8', verdict: 'pass' });
  assert.equal(named.result.isError, undefined, JSON.stringify(named.result));
  assert.deepEqual(verdicts(), { a: 'pass', b: undefined });
});

test('a verdict with a row key that no row has is refused, whatever is given beside it; progress still falls back', async () => {
  const { project, say, verdicts } = reviewers({ a: { from: 0 } });
  for (const extra of [[], ['--progress', '50']]) {
    const refused = say('pass', '--row', 'r-wrong', ...extra);
    assert.equal(refused.status, 1, refused.stdout);
    assert.match(refused.stderr, /no agent row has the key r-wrong/);
  }
  const viaTool = await callTool(project, 'monitor_review_verdict', { row: 'r-wrong', task: 'TASK-8', verdict: 'pass' });
  assert.equal(viaTool.result.isError, true);
  assert.match(JSON.stringify(viaTool.result), /no agent row has the key r-wrong/);
  assert.deepEqual([verdicts().a, agentsOf(project).a.progress], [undefined, undefined]);
  assert.equal(runScript(project, 'agent.js', ['--row', 'r-wrong', '--task', 'TASK-8', '--progress', '40']).status, 0);
  assert.equal(agentsOf(project).a.progress, 40);
});
