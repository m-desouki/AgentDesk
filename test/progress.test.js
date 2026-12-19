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
  assert.match(byId.stdout, /exec-1: progress 40 \(writing the tests\)/);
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
    assert.equal(refused.status, 1, args.join(' '));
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
  const reportedProgress = new Function(`${server.slice(server.indexOf('const reportedProgress ='), server.indexOf('const reportedProgress =') + server.slice(server.indexOf('const reportedProgress =')).indexOf('\n});') + 4)}; return reportedProgress;`)();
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
    assert.equal(refused.status, 1, value);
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
  const reportedProgress = new Function(`${server.slice(from, from + server.slice(from).indexOf('\n});') + 4)}; return reportedProgress;`)();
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
