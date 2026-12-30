// What the monitor knows of a subagent comes from the events Claude Code sends its hooks, never from a transcript: its model, which launch it
// is, that it works, that it waits for its own job, and that it ended without a word. Every event goes through hooks.json.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { PLUGIN_DIR, git, makeStartedProject: makeProject, projectEnv, readJson, runScript, tmpDir } = require('./helpers');
const { session, shellTask, agentTask, resultPrompt, agentsOf, rowOf, trailOf, age } = require('./support/hook-events');
const { refreshActivity } = require('../plugin/monitor/lib/agent-activity');
const { closeEndedAgents } = require('../plugin/monitor/lib/ended-agents');
const { parseBeat, pruneBeats } = require('../plugin/monitor/lib/agent-beat');

const A = { id: 'a1111111aa', model: 'claude-sonnet-5-6' };
const B = { id: 'b2222222bb', model: 'claude-haiku-5-5' };
const sweep = (project, options = {}) => { refreshActivity({ stateDir: project.stateDir }); return closeEndedAgents({ stateDir: project.stateDir, ...options }); };
const launches = (project) => readJson(path.join(project.stateDir, 'hook-launches.json'));
const logOf = (project) => { try { return fs.readFileSync(path.join(project.stateDir, 'logs', 'hooks.log'), 'utf8'); } catch { return ''; } };
const begin = (s, agent, description, input = {}, call = `toolu_${agent.id}`) => { s.launch(call, { description, ...input }); s.start(agent); };

// ---- the model ----
test('the model of an agent is the one its own events name, never the session\'s', () => {
  const project = makeProject();
  const s = session(project);
  begin(s, A, 'TASK-1 build');
  assert.equal(rowOf(project, A).model, undefined, 'the launch names none, and its event says only what the session runs on');
  s.before(A, 'Bash', { command: 'ls' });
  assert.equal(rowOf(project, A).model, 'sonnet', 'its first tool call says it, at once');
  s.answer(`toolu_${A.id}`, { ...A, model: 'claude-haiku-5-5' }, 'async_launched');
  s.agentStop({ ...A, model: 'claude-fable-5-2' });
  assert.deepEqual([rowOf(project, A).status, rowOf(project, A).model], ['done', 'fable'], 'the stop has the last word');
  // an agent that calls no tool: the answer of a background launch names it
  begin(s, B, 'TASK-2 build', { model: 'opus' });
  assert.equal(rowOf(project, B).model, 'opus', 'what the call asked for, until something says better');
  s.answer(`toolu_${B.id}`, B, 'async_launched');
  assert.equal(rowOf(project, B).model, 'haiku');
  assert.equal(logOf(project), '');
});

test('an older Claude Code that sends no model: the one the call asked for, else none', () => {
  const project = makeProject();
  const s = session(project, { older: true });
  begin(s, A, 'TASK-1 build', { model: 'opus' });
  begin(s, B, 'TASK-2 build');
  for (const agent of [A, B]) { s.before(agent, 'Bash'); s.answer(`toolu_${agent.id}`, agent, 'async_launched'); s.agentStop(agent); }
  assert.deepEqual([rowOf(project, A).model, rowOf(project, B).model], ['opus', undefined]);
  assert.deepEqual([rowOf(project, A).status, rowOf(project, B).status], ['done', 'done']);
});

// ---- which launch an agent is ----
test('two agents that start together: the first report with a row key names both; without a report the answers do', () => {
  const both = () => {
    const project = makeProject();
    const s = session(project);
    s.launch('toolu_1a', { description: 'TASK-1 build the page' });
    s.launch('toolu_1b', { description: 'TASK-2 review the diff' });
    s.start(A); s.start(B);
    assert.deepEqual([rowOf(project, A).task, rowOf(project, B).task], ['', ''], 'the start does not say which call it belongs to');
    return { project, s };
  };
  for (const report of [(key) => ['mcp__plugin_agentdesk_monitor__monitor_progress', { row: key, progress: 10 }], (key) => ['Bash', { command: `node "/x/cli/agentdesk.js" agent --row ${key} --progress 10 --step "a"` }]]) {
    const { project, s } = both();
    s.before(B, 'Bash', { command: 'ls' });
    assert.equal(rowOf(project, B).task, '');
    s.before(B, ...report(launches(project).toolu_1b.rowKey));
    assert.deepEqual([rowOf(project, B).task, rowOf(project, B).role, rowOf(project, B).model], ['TASK-2', 'reviewer', 'haiku']);
    assert.deepEqual([rowOf(project, A).task, rowOf(project, A).role], ['TASK-1', 'executor'], 'the launch that is left is the other agent\'s');
    s.answer('toolu_1a', A, 'completed'); s.answer('toolu_1b', B, 'completed');
    assert.deepEqual(launches(project), {});
    assert.deepEqual(Object.values(agentsOf(project)).map((row) => [row.task, row.status]).sort(), [['TASK-1', 'done'], ['TASK-2', 'done']]);
    assert.equal(logOf(project), '');
  }
  const { project, s } = both();
  s.answer('toolu_1a', B, 'async_launched'); // the later start was the first call
  assert.deepEqual([rowOf(project, B).task, rowOf(project, A).task], ['TASK-1', 'TASK-2']);
});

test('a guess that was wrong is put right by the answer, also when a report had settled the other agent first', () => {
  const project = makeProject();
  const s = session(project);
  s.launch('toolu_1a', { description: 'TASK-1 refused' }); // no agent comes from it
  s.launch('toolu_1b', { description: 'TASK-2 build' });
  s.launch('toolu_1c', { description: 'TASK-3 build' });
  s.start(A); s.start(B);
  s.before(A, 'mcp__plugin_agentdesk_monitor__monitor_progress', { row: launches(project).toolu_1b.rowKey });
  assert.deepEqual([rowOf(project, A).task, rowOf(project, B).task], ['TASK-2', ''], 'two launches are left for the other one: none is taken');
  s.answer('toolu_1c', A, 'async_launched');
  s.answer('toolu_1b', B, 'async_launched');
  assert.deepEqual([rowOf(project, A).task, rowOf(project, B).task], ['TASK-3', 'TASK-2']);
});

const callTool = (project, name, args) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [path.join(PLUGIN_DIR, 'mcp', 'server.js')], { cwd: project.root, env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root }), stdio: ['pipe', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; if (out.includes('\n')) { child.kill(); try { resolve(JSON.parse(out.split('\n')[0])); } catch (e) { reject(e); } } });
  child.on('error', reject);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })}\n`);
});

// ---- auto mode: the call stays as Claude wrote it, and the agent is told its key when it starts ----
const keyIn = (outputs) => (/^AgentDesk row key: (r-[0-9a-f]{8}) \(/.exec(outputs[0]?.hookSpecificOutput.additionalContext || '') || [])[1];
const report = (project, key, progress) => runScript(project, 'agent.js', ['--row', key, '--progress', String(progress)]);

test('auto mode: no call is changed, and agents that start together each get a key that finds their own row, before and after the answers', () => {
  const project = makeProject();
  const s = session(project, { mode: 'auto' });
  assert.deepEqual(s.launch('toolu_1a', { description: 'TASK-1 build the page' }), []);
  assert.deepEqual(s.launch('toolu_1b', { description: 'TASK-2 review the diff' }), []);
  const keys = { B: keyIn(s.start(B)), A: keyIn(s.start(A)) }; // the later call starts first
  assert.ok(keys.A && keys.B && keys.A !== keys.B);
  assert.equal(report(project, keys.A, 11).status, 0);
  assert.equal(report(project, keys.B, 22).status, 0);
  s.answer('toolu_1a', A, 'async_launched'); s.answer('toolu_1b', B, 'async_launched');
  assert.deepEqual([A, B].map((agent) => [rowOf(project, agent).task, rowOf(project, agent).progress]), [['TASK-1', 11], ['TASK-2', 22]]);
  assert.equal(report(project, keys.A, 33).status, 0);
  assert.equal(report(project, rowOf(project, B).rowKey, 44).status, 0, 'the key the page and the lists show still finds the row');
  assert.deepEqual([rowOf(project, A).progress, rowOf(project, B).progress], [33, 44]);
  assert.equal(logOf(project), '');
});

test('auto mode: the key comes too when the call answers before the start, and again when the agent is resumed', () => {
  const project = makeProject();
  const s = session(project, { mode: 'auto' });
  s.launch('toolu_1a', { description: 'TASK-1 build' });
  s.answer('toolu_1a', A, 'async_launched');
  const key = keyIn(s.start(A));
  assert.ok(key);
  s.agentStop(A);
  assert.equal(keyIn(s.start(A)), key, 'the same line, which Claude Code adds only when the agent no longer has it');
  assert.equal(report(project, key, 50).status, 0);
  // resumed for another task: the new row is the one the key finds
  s.agentStop(A);
  s.start(A);
  s.after(null, 'SendMessage', { to: A.id, summary: 'TASK-7: build the export', message: 'Go on.' }, { success: true, resumedAgentId: A.id });
  assert.equal(rowOf(project, A).task, 'TASK-7');
  assert.equal(report(project, key, 60).status, 0);
  assert.equal(rowOf(project, A).progress, 60);
  assert.equal(keyIn(s.start(A)), key);
});

test('auto mode: a prompt that already holds a key keeps it when it is this launch\'s, and loses it when it is another agent\'s', () => {
  const project = makeProject();
  const manual = session(project);
  const [{ hookSpecificOutput: { updatedInput: sent } }] = manual.launch('toolu_1a', { description: 'TASK-1 build' });
  const s = session(project, { mode: 'auto' });
  assert.deepEqual(s.launch('toolu_1b', sent), [], 'refused, and sent again word for word');
  s.start(A); s.answer('toolu_1b', A, 'async_launched');
  const key = rowOf(project, A).rowKey;
  assert.ok(sent.prompt.includes(`AgentDesk row key: ${key} `));
  const [copied] = s.launch('toolu_1c', sent);
  assert.ok(!copied.hookSpecificOutput.updatedInput.prompt.includes(key), 'two agents never share a key');
});

test('auto mode: the key an agent was told finds its row in every call that takes one, beside its background job, also once it has ended', async () => {
  const project = makeProject();
  const s = session(project, { mode: 'auto' });
  s.launch('toolu_1a', { description: 'TASK-1 review the page' });
  s.launch('toolu_1b', { description: 'TASK-1 review the server' });
  const keys = { B: keyIn(s.start(B)), A: keyIn(s.start(A)) };
  s.answer('toolu_1a', A, 'async_launched'); s.answer('toolu_1b', B, 'async_launched');
  s.background(A, 'npm run deploy -- deploy 1a2b3c4', 'bjob1');
  const call = (name, args) => callTool(project, name, args);
  const isError = async (name, args) => Boolean((await call(name, args)).result.isError);
  assert.equal(await isError('monitor_progress', { row: keys.A, task: 'TASK-1', progress: 40 }), false, 'a task two rows have does not matter beside the key');
  assert.deepEqual([A, B].map((agent) => rowOf(project, agent).progress), [40, undefined]);
  s.agentStop(A); s.agentStop(B);
  assert.equal(await isError('monitor_review_verdict', { row: keys.B, task: 'TASK-1', verdict: 'changes' }), false);
  assert.deepEqual([A, B].map((agent) => rowOf(project, agent).verdict), [undefined, 'changes']);
  assert.equal(runScript(project, 'agent.js', ['--row', keys.A, '--verdict', 'pass']).status, 0);
  assert.deepEqual([A, B].map((agent) => rowOf(project, agent).verdict), ['pass', 'changes']);
  assert.equal(await isError('monitor_review_verdict', { row: 'r-00000000', task: 'TASK-1', verdict: 'pass' }), true, 'a key nobody was told is refused');
  assert.deepEqual([A, B].map((agent) => rowOf(project, agent).verdict), ['pass', 'changes']);
  const job = Object.values(agentsOf(project)).find((row) => row.agentId === 'bjob1');
  assert.deepEqual([job.status, job.verdict, job.progress], ['stopped', undefined, undefined]);
});

test('other modes, and a Claude Code that sends no mode: the key is in the prompt, and the start says nothing', () => {
  for (const mode of ['default', 'acceptEdits', 'plan', 'bypassPermissions', undefined]) {
    const project = makeProject();
    const s = session(project, { mode });
    if (mode) assert.match(s.launch('toolu_1a', { description: 'TASK-1 build' })[0].hookSpecificOutput.updatedInput.prompt, /\n\nAgentDesk row key: r-/);
    else assert.match(s.send({ ...s.common, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'toolu_1a', tool_input: { prompt: 'Do it.', subagent_type: 'general-purpose' } })[0].hookSpecificOutput.updatedInput.prompt, /AgentDesk row key/);
    assert.deepEqual(s.start(A), []);
  }
});

test('a parent that names its helper\'s row key does not take the helper\'s place', () => {
  const project = makeProject();
  const s = session(project);
  begin(s, A, 'TASK-1 build');
  s.answer(`toolu_${A.id}`, A, 'async_launched');
  s.launch('toolu_h', { description: 'read the code' }, A);
  s.before(A, 'Bash', { command: `agentdesk agent --row ${launches(project).toolu_h.rowKey} --progress 5` });
  assert.equal(rowOf(project, A).note, 'TASK-1 build');
});

// ---- the sign of life ----
test('every tool call of an agent moves its last activity; the main session\'s calls write nothing', () => {
  const project = makeProject();
  const s = session(project);
  begin(s, A, 'TASK-1 build');
  s.before(A, 'Read'); s.after(A, 'Read');
  sweep(project);
  assert.ok(Date.now() - Date.parse(rowOf(project, A).lastActivity) < 5000);
  assert.equal(rowOf(project, A).inTool, undefined);
  s.before(A, 'Bash', { command: 'npm test' });
  sweep(project);
  assert.equal(rowOf(project, A).inTool, true);
  s.failed(A, 'Bash');
  sweep(project);
  assert.equal(rowOf(project, A).inTool, undefined, 'a call that failed has ended too');
  const before = fs.readFileSync(trailOf(project, A), 'utf8');
  s.before(null, 'Bash', { command: 'ls', agent_id: A.id }); s.after(null, 'Read', { note: `"agent_id":"${A.id}"` }, { agent_id: A.id });
  assert.equal(fs.readFileSync(trailOf(project, A), 'utf8'), before);
  assert.doesNotMatch(before, /npm|test/, 'names of tools and models only');
});

test('node starts for the first event of an agent and not for the next ones', () => {
  const project = makeProject();
  const s = session(project);
  begin(s, A, 'TASK-1 build');
  s.answer(`toolu_${A.id}`, A, 'async_launched');
  s.before(A, 'Bash', { command: 'agentdesk agent --row r-00000000 --progress 1' });
  // a plugin folder that holds the shell filters only: a call that wanted node would fail loudly
  const root = tmpDir('agentdesk-filter-');
  fs.mkdirSync(path.join(root, 'hooks'));
  for (const name of fs.readdirSync(path.join(PLUGIN_DIR, 'hooks')).filter((file) => file.endsWith('.sh'))) fs.copyFileSync(path.join(PLUGIN_DIR, 'hooks', name), path.join(root, 'hooks', name));
  const quiet = session(project, { root });
  // the filters read the whole event: the name of the temporary folder must not be in it
  Object.assign(quiet.common, { cwd: '/project', transcript_path: '/project/s1.jsonl' });
  quiet.after(A, 'Bash', { command: 'ls' }); quiet.before(A, 'Bash', { command: 'agentdesk agent --row r-00000000 --progress 2' }); quiet.after(A, 'Grep');
  quiet.before(null, 'Grep'); quiet.after(null, 'Grep');
  assert.equal(fs.readFileSync(trailOf(project, A), 'utf8').trim().split('\n').length, 4);
});

test('the trail is found wherever the state folder is', (t) => {
  const elsewhere = tmpDir('agentdesk-main-');
  const cases = {
    'a relative stateDir': [{ config: { stateDir: 'monitor/state' } }],
    'a stateDir with spaces': [{ config: { stateDir: 'my notes/state' } }],
    'a sub-folder of the project': [{}, (project) => { const dir = path.join(project.root, 'a', 'b'); fs.mkdirSync(dir, { recursive: true }); return { cwd: dir, env: { CLAUDE_PROJECT_DIR: dir } }; }],
    'a linked worktree': [{ withGit: true }, (project) => { const dir = path.join(elsewhere, 'wt'); git(project.root, 'worktree', 'add', '-q', dir); return { cwd: dir, env: { CLAUDE_PROJECT_DIR: dir } }; }],
  };
  for (const [name, [options, where = () => ({})]] of Object.entries(cases)) {
    const project = makeProject(options);
    const s = session(project, where(project));
    begin(s, A, 'TASK-1 build');
    s.before(A, 'Read');
    assert.match(fs.readFileSync(trailOf(project, A), 'utf8'), /^\+ Read claude-sonnet-5-6$/m, name);
  }
  // a config written on one line, and a session bound to another project's monitor
  const project = makeProject({ config: { stateDir: 'x/state' } });
  fs.writeFileSync(project.configFile, JSON.stringify(readJson(project.configFile)));
  const oneLine = session(project);
  begin(oneLine, A, 'TASK-1 build'); oneLine.before(A, 'Read');
  assert.match(fs.readFileSync(trailOf(project, A), 'utf8'), /^\+ Read/m, 'one line');
  const home = tmpDir('agentdesk-bound-');
  const folder = makeProject();
  assert.equal(runScript(folder, 'bind.js', ['bind', project.root], { env: { AGENTDESK_HOME: home, CLAUDE_CODE_SESSION_ID: 's9' } }).status, 0);
  const bound = session(folder, { id: 's9', env: { AGENTDESK_HOME: home } });
  begin(bound, B, 'TASK-2 build'); bound.before(B, 'Read');
  assert.equal(rowOf(project, B).model, 'haiku', 'recorded there, and seen there');
  t.after(() => fs.rmSync(elsewhere, { recursive: true, force: true }));
});

test('many agents at once: no line is lost, agents.json stays whole', async () => {
  const project = makeProject();
  const s = session(project);
  const agents = Array.from({ length: 8 }, (_, n) => ({ id: `c${n}aaaaaaaa`, model: 'claude-haiku-5-5' }));
  agents.forEach((agent, n) => begin(s, agent, `TASK-${n + 1} build`));
  const events = agents.flatMap((agent) => Array.from({ length: 12 }, (_, n) => ({ ...s.common, agent_id: agent.id, agent_type: 'general-purpose', model: agent.model, hook_event_name: n % 2 ? 'PostToolUse' : 'PreToolUse', tool_name: 'Read', tool_input: { file_path: '/x' }, tool_use_id: 't' })));
  const run = (event) => new Promise((resolve) => {
    const child = spawn('sh', [path.join(PLUGIN_DIR, 'hooks', 'on-agent-tool.sh'), event.hook_event_name === 'PreToolUse' ? 'start' : 'end'], { cwd: project.root, env: projectEnv(project, { CLAUDE_PLUGIN_ROOT: PLUGIN_DIR, CLAUDE_PROJECT_DIR: project.root }), stdio: ['pipe', 'ignore', 'ignore'] });
    child.on('close', resolve);
    child.stdin.end(JSON.stringify(event));
  });
  const sweeps = setInterval(() => refreshActivity({ stateDir: project.stateDir }), 20);
  await Promise.all(events.map(run));
  clearInterval(sweeps);
  sweep(project);
  for (const agent of agents) {
    const trail = fs.readFileSync(trailOf(project, agent), 'utf8');
    assert.deepEqual([(trail.match(/^\+ Read claude-haiku-5-5$/gm) || []).length, (trail.match(/^- Read claude-haiku-5-5$/gm) || []).length], [6, 6]);
    assert.equal(rowOf(project, agent).model, 'haiku');
  }
  assert.equal(Object.keys(agentsOf(project)).length, 8);
  assert.equal(logOf(project), '');
});

test('the trail: parallel calls, a refused call, a nested agent beside short calls, the end of a turn', () => {
  const inTool = (...lines) => parseBeat(lines.join('\n')).inTool;
  assert.equal(inTool('+ Bash m', '+ Bash m', '- Bash m'), true, 'one of two still runs');
  assert.equal(inTool('+ Bash m', '+ Read m', '- Read m', '- Bash m'), false);
  assert.equal(inTool('+ Bash m', '+ Read m', '- Read m', '+ Grep m', '- Grep m'), false, 'the refused Bash call is not open for ever');
  assert.equal(inTool('+ Agent m', '+ Read m', '- Read m', '+ Grep m', '- Grep m'), true, 'an agent it started can run for an hour');
  assert.equal(inTool('+ Agent m', '='), false);
  assert.equal(inTool('- Read m', '- Read m', '+ Read m'), true, 'answers of calls made before the trail began');
  assert.deepEqual(parseBeat('garbage\n+').last, '+');
  assert.equal(parseBeat('').proven, false);
});

// ---- its own background job ----
test('an agent that waits for its own job stays working, and is done when the job is over', () => {
  const project = makeProject();
  const s = session(project);
  begin(s, A, 'TASK-1 build');
  s.answer(`toolu_${A.id}`, A, 'async_launched');
  s.background(A, 'npm test', 'bjob1');
  s.agentStop(A, [shellTask('bjob1'), shellTask('bother'), agentTask(A)]);
  assert.deepEqual([rowOf(project, A).status, rowOf(project, A).waitingBackground], ['working', 1], 'not the job of somebody else');
  sweep(project);
  assert.equal(rowOf(project, A).waitingBackground, 1);
  // woken, with a start event or without one
  s.before(A, 'Read');
  sweep(project);
  assert.equal(rowOf(project, A).waitingBackground, undefined, 'it works again');
  s.agentStop(A, []);
  assert.equal(rowOf(project, A).status, 'done');
  assert.equal(fs.existsSync(trailOf(project, A)), false);
});

test('an agent that is never woken after its job is closed as done, once neither of them runs', () => {
  const project = makeProject();
  const s = session(project);
  begin(s, A, 'TASK-1 build');
  s.background(A, 'npm test', 'bjob1');
  s.agentStop(A, [shellTask('bjob1')]);
  s.answer(`toolu_${A.id}`, A, 'completed'); // a foreground call answers when the turn ends, whatever still runs
  assert.equal(rowOf(project, A).status, 'done', 'its report is delivered');
  s.start(A); s.background(A, 'npm test', 'bjob1'); s.agentStop(A, [shellTask('bjob1')]); // continued, and it waits again
  s.stop([shellTask('bjob1')]);
  assert.deepEqual(sweep(project, { now: Date.now() + 5 * 60000 }), [], 'its job still runs');
  s.stop([]);
  assert.deepEqual(sweep(project), [], 'it may be about to be woken');
  assert.equal(sweep(project, { now: Date.now() + 5 * 60000 }).length, 1);
  assert.deepEqual([rowOf(project, A).status, rowOf(project, A).endReason, rowOf(project, A).waitingBackground], ['done', 'finished', undefined]);
});

test('without the list of running tasks (an older version) the stop is the finish, and a woken agent works again', () => {
  const project = makeProject();
  const s = session(project, { older: true });
  begin(s, A, 'TASK-1 build');
  s.background(A, 'npm test', 'bjob1');
  s.agentStop(A);
  assert.equal(rowOf(project, A).status, 'done');
  s.start(A);
  assert.deepEqual([rowOf(project, A).status, rowOf(project, A).resumes], ['working', 1]);
});

// ---- agents that end without a word ----
test('an interrupt closes the foreground agents of that session only; one in the background goes on', () => {
  const project = makeProject();
  const s = session(project);
  const other = session(project, { id: 's2' });
  const back = { id: 'd4444444dd' }; const theirs = { id: 'e5555555ee' }; const helper = { id: 'f6666666ff' }; const asked = { id: 'g7777777gg' };
  begin(s, A, 'TASK-1 build');
  s.background(A, 'npm test', 'bjob1');
  begin(s, back, 'TASK-2 build'); s.answer(`toolu_${back.id}`, back, 'async_launched');
  begin(s, asked, 'TASK-5 build', { run_in_background: true }); // interrupted before its call answered
  begin(other, theirs, 'TASK-3 build');
  s.launch('toolu_h', { description: 'helper of the background agent' }, back); s.start(helper);
  s.launch('toolu_i', { description: 'helper of the interrupted agent' }, A); s.start(B);
  s.interrupt();
  assert.deepEqual([A, B, back, asked, theirs, helper].map((agent) => rowOf(project, agent).status), ['stopped', 'stopped', 'working', 'working', 'working', 'working']);
  assert.deepEqual([rowOf(project, A).endReason, rowOf(project, A).waitingBackground], ['interrupted', undefined]);
  assert.equal(logOf(project), '');
});

test('two foreground agents whose launches are not told apart yet are closed by the interrupt too', () => {
  const project = makeProject();
  const s = session(project);
  s.launch('toolu_1a', { description: 'TASK-1 build' }); s.launch('toolu_1b', { description: 'TASK-2 build' });
  s.start(A); s.start(B);
  s.interrupt();
  assert.deepEqual([rowOf(project, A).status, rowOf(project, B).status], ['stopped', 'stopped']);
});

test('a row closed on an interrupt comes back with the agent\'s next event, whichever it is', () => {
  for (const [name, sign, expected] of [
    ['a tool call', (s) => s.before(A, 'Read'), 'working'],
    ['a tool answer', (s) => s.after(A, 'Bash'), 'working'],
    ['the call answers: it was moved to the background', (s) => s.answer(`toolu_${A.id}`, A, 'async_launched'), 'working'],
    ['it is started again', (s) => s.start(A), 'working'],
    ['its stop', (s) => s.agentStop(A), 'done'],
  ]) {
    const project = makeProject();
    const s = session(project);
    begin(s, A, 'TASK-1 build');
    s.interrupt();
    assert.equal(rowOf(project, A).status, 'stopped');
    sign(s);
    const row = rowOf(project, A);
    assert.deepEqual([row.status, row.endedBy, row.endReason, row.task], [expected, undefined, undefined, 'TASK-1'], name);
    assert.equal(Boolean(row.endedAt), expected === 'done', name);
  }
});

test('the verdict of the coordinator, or of a stop event, is never reopened', () => {
  const project = makeProject();
  const s = session(project);
  begin(s, A, 'TASK-1 build');
  runScript(project, 'agent.js', [rowOf(project, A).id, 'executor', 'failed', 'TASK-1']);
  s.before(A, 'Read'); s.agentStop(A);
  sweep(project);
  assert.equal(rowOf(project, A).status, 'failed');
});

test('an agent that no longer runs at the end of a turn is closed after two quiet minutes; the ones that do are not', () => {
  const project = makeProject();
  const s = session(project);
  begin(s, A, 'TASK-1 build'); s.answer(`toolu_${A.id}`, A, 'async_launched'); s.before(A, 'Bash');
  begin(s, B, 'TASK-2 build'); s.answer(`toolu_${B.id}`, B, 'async_launched');
  s.launch('toolu_h', { description: 'helper' }, B); const helper = { id: 'f6666666ff' }; s.start(helper);
  s.stop([agentTask(B)]);
  assert.deepEqual(sweep(project), []);
  s.stop([agentTask(B)]);
  assert.equal((fs.readFileSync(trailOf(project, A), 'utf8').match(/^!$/gm) || []).length, 1, 'marked once: a later turn does not start the wait again');
  assert.deepEqual(sweep(project, { now: Date.now() + 3 * 60000 }), [rowOf(project, A).id], 'inside a tool call or not');
  assert.deepEqual([rowOf(project, A).status, rowOf(project, A).endReason, rowOf(project, B).status, rowOf(project, helper).status], ['stopped', 'gone', 'working', 'working']);
});

test('a missing agent that gives a sign is not closed; nothing is concluded from a list that is missing or holds a workflow', () => {
  const project = makeProject();
  const s = session(project);
  begin(s, A, 'TASK-1 build'); s.answer(`toolu_${A.id}`, A, 'async_launched');
  s.stop([]);
  s.before(A, 'Read'); s.after(A, 'Read');
  assert.deepEqual(sweep(project, { now: Date.now() + 5 * 60000 }), []);
  s.stop([{ id: 'w1', type: 'workflow', status: 'running', description: 'x' }]);
  session(project, { older: true }).stop();
  session(project, { id: 's2' }).stop([]);
  assert.doesNotMatch(fs.readFileSync(trailOf(project, A), 'utf8'), /!$/);
});

test('a dead agent: an hour with no sign closes it, dated to its last one', () => {
  const project = makeProject();
  const s = session(project);
  begin(s, A, 'TASK-1 build'); s.before(A, 'Read'); s.after(A, 'Read');
  age(project, A, 59);
  assert.deepEqual(sweep(project), []);
  age(project, A, 70);
  assert.equal(sweep(project).length, 1);
  const row = rowOf(project, A);
  assert.deepEqual([row.status, row.endReason, Math.round((Date.now() - Date.parse(row.endedAt)) / 60000)], ['stopped', 'silent', 70]);
  s.before(A, 'Read');
  assert.equal(rowOf(project, A).status, 'working', 'it was not dead after all');
});

test('the hours a machine slept are not the agent\'s silence', () => {
  const project = makeProject();
  const s = session(project);
  begin(s, A, 'TASK-1 build'); s.before(A, 'Read'); s.after(A, 'Read');
  age(project, A, 8 * 60);
  const wokeAt = Date.now() - 60000;
  assert.deepEqual(sweep(project, { awakeSince: wokeAt }), [], 'a minute after waking');
  assert.equal(sweep(project, { awakeSince: wokeAt, now: Date.now() + 60 * 60000 }).length, 1, 'an hour later it is');
  const server = fs.readFileSync(path.join(PLUGIN_DIR, 'monitor', 'server.js'), 'utf8');
  // a late sweep is the wake: the silence counts from it, and the limit on agents at once hears of it (lib/agent-away.js)
  assert.match(server, /sweptAt - lastSweepAt > 3 \* ENDED_AGENTS_SWEEP_MS\) \{ awakeSince = wokeAt = sweptAt; noteAway\(STATE_DIR, lastSweepAt, sweptAt\); \}/);
  assert.match(server, /closeEndedAgents\(\{ stateDir: STATE_DIR, awakeSince \}\)/);
});

test('an agent whose hooks send no sign (an older plugin in that session) is not called dead after an hour', () => {
  const project = makeProject();
  const s = session(project);
  begin(s, A, 'TASK-1 build');
  age(project, A, 3 * 60);
  assert.deepEqual(sweep(project), []);
  assert.equal(rowOf(project, A).lastActivity, undefined);
  age(project, A, 13 * 60);
  assert.equal(sweep(project).length, 1, 'but it does not stay for ever');
});

test('rows of 1.0.0: they keep their fields, their old activity is not taken for silence, and their next events count', () => {
  const project = makeProject();
  const old = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
  const row = { id: 'exec-task-1-a11111', role: 'executor', status: 'working', task: 'TASK-1', note: 'build', model: 'opus', startedAt: old(200), updatedAt: old(200), lastActivity: old(90), inTool: true, agentId: A.id, agentType: 'general-purpose', session: 's1', transcript: '/no/such/file.jsonl', lastMessage: 'x', recordedBy: 'hook' };
  const swept = { ...row, id: 'exec-task-2-b22222', agentId: B.id, status: 'stopped', endedBy: 'transcript-silent', endReason: 'silent', endedAt: old(90) };
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({ [row.id]: row, [swept.id]: swept }));
  assert.deepEqual(sweep(project), []); sweep(project);
  assert.deepEqual([rowOf(project, A).status, rowOf(project, A).lastActivity, rowOf(project, A).inTool, rowOf(project, A).task], ['working', undefined, undefined, 'TASK-1']);
  const s = session(project);
  s.before(A, 'Read'); s.after(A, 'Read'); sweep(project);
  assert.deepEqual([rowOf(project, A).model, Boolean(rowOf(project, A).lastActivity)], ['sonnet', true]);
  s.agentStop(A); s.agentStop(B);
  assert.deepEqual([rowOf(project, A).status, rowOf(project, B).status], ['done', 'done']);
});

test('trails nobody needs are removed, young ones and those of working agents stay', () => {
  const project = makeProject();
  const s = session(project);
  begin(s, A, 'TASK-1 build'); begin(s, B, 'TASK-2 build');
  pruneBeats(project.stateDir, () => false);
  assert.ok(fs.existsSync(trailOf(project, A)));
  pruneBeats(project.stateDir, (agentId) => agentId === A.id, { now: Date.now() + 11 * 60000 });
  assert.deepEqual([fs.existsSync(trailOf(project, A)), fs.existsSync(trailOf(project, B)), fs.existsSync(trailOf(project, B, 'wake'))], [true, false, false]);
});

test('an agent that waits for its own long job, or that the last end of a turn named as running, is not called dead after an hour', () => {
  for (const [name, quiet] of [
    ['waiting', (s) => { s.background(A, 'npm test', 'bjob1'); s.agentStop(A, [shellTask('bjob1'), agentTask(A)]); }],
    ['named', (s) => { s.before(A, 'Read'); s.after(A, 'Read'); s.stop([agentTask(A)]); }],
  ]) {
    const project = makeProject();
    const s = session(project);
    begin(s, A, 'TASK-1 build'); s.answer(`toolu_${A.id}`, A, 'async_launched');
    quiet(s);
    age(project, A, 61);
    assert.deepEqual(sweep(project), [], name);
    assert.equal(sweep(project, { now: Date.now() + 13 * 3600 * 1000 }).length, 1, `${name}: but not for ever`);
    s.stop([agentTask(A)]);
    assert.deepEqual([rowOf(project, A).status, rowOf(project, A).endedBy], ['working', undefined], `${name}: named again, so it runs`);
    s.stop([]);
    age(project, A, 3);
    assert.equal(sweep(project).length, 1, `${name}: and no longer named, it has ended`);
  }
});

// The order of a recorded session: the final report is called, the turn ends, then the call is answered.
const handBack = (s, agent, tasks) => { s.before(agent, 'SubagentHandback'); s.agentStop(agent, tasks); s.after(agent, 'SubagentHandback'); };
const startWaiting = (project) => {
  const s = session(project);
  begin(s, A, 'TASK-1 build'); s.answer(`toolu_${A.id}`, A, 'async_launched');
  s.before(A, 'Bash'); s.background(A, 'npm test', 'bjob1');
  handBack(s, A, [agentTask(A), shellTask('bjob1')]);
  sweep(project);
  return s;
};
test('a background agent that reports while its own job runs is waiting, not done; its job wakes it, and then it is done', () => {
  const project = makeProject();
  const s = startWaiting(project);
  const { startedAt } = rowOf(project, A);
  const waits = () => assert.deepEqual([rowOf(project, A).status, rowOf(project, A).waitingBackground], ['working', 1]);
  waits();
  s.stop([shellTask('bjob1')]);
  age(project, A, 5);
  assert.deepEqual(sweep(project), []);
  waits();
  s.start(A);
  s.before(A, 'SubagentHandback'); s.after(A, 'SubagentHandback'); s.before(A, 'SendMessage'); s.after(A, 'SendMessage');
  assert.equal(rowOf(project, A).status, 'working', 'it goes on after this report');
  s.agentStop(A, [agentTask(A)]);
  const row = rowOf(project, A);
  assert.deepEqual([row.status, row.waitingBackground, row.resumes, Object.keys(agentsOf(project)).length], ['done', undefined, undefined, 1]);
  assert.ok(row.startedAt <= startedAt, 'one run, from its first start');
  assert.equal(logOf(project), '');
});

test('a background agent that reported and is never woken is closed as done: at an end of a turn without its job, or after 12 hours', () => {
  const project = makeProject();
  const s = startWaiting(project);
  s.stop([]);
  age(project, A, 3);
  assert.equal(sweep(project).length, 1);
  assert.deepEqual([rowOf(project, A).status, rowOf(project, A).endReason], ['done', 'finished']);
  const quiet = makeProject();
  startWaiting(quiet);
  age(quiet, A, 11 * 60);
  assert.deepEqual(sweep(quiet), []);
  age(quiet, A, 13 * 60);
  assert.equal(sweep(quiet).length, 1);
  assert.equal(rowOf(quiet, A).status, 'done');
});

test('a foreground agent whose job ends with it is done at its report', () => {
  const project = makeProject();
  const s = session(project);
  begin(s, A, 'TASK-1 build');
  s.background(A, 'npm run dev', 'bjob1', { ends: true });
  handBack(s, A, [shellTask('bjob1')]);
  assert.equal(rowOf(project, A).status, 'done');
});

// a foreground agent with a job of its own that Claude Code did not mark to end with its report
const startWithJob = (project) => {
  const s = session(project);
  begin(s, A, 'TASK-1 build');
  s.before(A, 'Bash'); s.background(A, 'npm test', 'bjob1');
  return s;
};

test('an interrupt after the report was delivered closes the row as done, though a job of the agent\'s own still runs', () => {
  const project = makeProject();
  const s = startWithJob(project);
  handBack(s, A, [shellTask('bjob1')]);
  assert.deepEqual([rowOf(project, A).status, rowOf(project, A).waitingBackground], ['working', 1]);
  s.interrupt(); // before any sweep
  const row = rowOf(project, A);
  assert.deepEqual([row.status, row.endReason, row.waitingBackground], ['done', 'finished', undefined]);
  assert.equal(logOf(project), '');
});

test('an interrupt before the report, or after one that failed, closes the row as stopped', () => {
  for (const report of [() => {}, (s) => { s.before(A, 'SubagentHandback'); s.failed(A, 'SubagentHandback'); }]) {
    const project = makeProject();
    const s = startWithJob(project);
    report(s);
    s.agentStop(A, [shellTask('bjob1')]);
    s.interrupt();
    assert.deepEqual([rowOf(project, A).status, rowOf(project, A).endReason], ['stopped', 'interrupted']);
  }
});

test('an agent woken by its job after the report and then interrupted is done: the report of this run was delivered', () => {
  for (const wake of [(s) => s.before(A, 'Read'), (s) => { s.start(A); s.before(A, 'Read'); }]) {
    const project = makeProject();
    const s = startWithJob(project);
    handBack(s, A, [shellTask('bjob1')]);
    wake(s);
    s.interrupt();
    assert.deepEqual([rowOf(project, A).status, rowOf(project, A).endReason], ['done', 'finished']);
  }
});

// The other ends of a run: the coordinator stops the agent, or an API error ends it. Both find a row that is still open: a background agent
// whose own job still runs, woken by it in the case of the error.
const taskStop = (s, agent) => s.after(null, 'TaskStop', { task_id: agent.id });
const ENDS = [['stopped', (s) => taskStop(s, A)], ['failed', (s) => { s.before(A, 'Read'); s.stopFailure(A); }]];
const sendWork = (s) => s.after(null, 'SendMessage', { to: A.id, message: 'One more thing.' }, { success: true, resumedAgentId: A.id });
const startBackground = (project) => {
  const s = startWithJob(project);
  s.answer(`toolu_${A.id}`, A, 'async_launched');
  return s;
};

test('a stop or an API error after the report was delivered ends the row as done', () => {
  for (const [name, end] of ENDS) {
    const project = makeProject();
    const s = startBackground(project);
    handBack(s, A, [shellTask('bjob1')]);
    assert.equal(rowOf(project, A).status, 'working', name);
    end(s);
    assert.deepEqual([rowOf(project, A).status, rowOf(project, A).waitingBackground], ['done', undefined], name);
    assert.equal(logOf(project), '');
  }
});

test('a stop or an API error before the report, or after one that failed, keeps its own status', () => {
  for (const [status, end] of ENDS) {
    for (const report of [() => {}, (s) => { s.before(A, 'SubagentHandback'); s.failed(A, 'SubagentHandback'); }]) {
      const project = makeProject();
      const s = startBackground(project);
      report(s);
      s.agentStop(A, [shellTask('bjob1')]);
      end(s);
      assert.equal(rowOf(project, A).status, status);
    }
  }
});

test('an agent given new work after its report is not covered by that report', () => {
  for (const [status, end] of ENDS) {
    for (const [name, jobs, resume] of [
      ['while it waits for its job', [shellTask('bjob1')], (s) => { sendWork(s); s.start(A); }],
      ['while it waits, the start first', [shellTask('bjob1')], (s) => { s.start(A); sendWork(s); }],
      ['after it was done', [], (s) => { sendWork(s); s.start(A); }],
    ]) {
      const project = makeProject();
      const s = startBackground(project);
      handBack(s, A, jobs);
      resume(s);
      s.before(A, 'Read');
      end(s);
      assert.equal(rowOf(project, A).status, status, name);
      assert.equal(logOf(project), '');
    }
  }
});

// every way a run is ended from outside: an interrupt needs an agent in the foreground, the two others find one in the background
const OUTSIDE_ENDS = [...ENDS.map(([status, end]) => [status, startBackground, end]), ['stopped', startWithJob, (s) => s.interrupt()]];
const queueWork = (s, to = A.id, success = true, pin = { id: A.id }) => s.after(null, 'SendMessage', { to, message: 'One more thing.' },
  { success, message: `Message queued for delivery to ${A.id} at its next tool round. If it finishes first, it is resumed with the message.`, ...(pin ? { pin: { ...pin, name: 'builder', ref: 'r1' } } : {}) });
const reportsWith = (order) => OUTSIDE_ENDS.map(([status, start, end]) => {
  const project = makeProject();
  const s = start(project);
  order(s);
  end(s);
  assert.equal(logOf(project), '');
  return [status, rowOf(project, A).status];
});
const allDone = (results) => assert.deepEqual(results.map(([, got]) => got), ['done', 'done', 'done']);
const noneDone = (results) => assert.deepEqual(results.map(([, got]) => got), results.map(([status]) => status));

test('a report that was only called, with work after it, is not a delivered one', () => {
  const unanswered = (s) => { s.before(A, 'SubagentHandback'); s.before(A, 'Read'); s.after(A, 'Read'); s.before(A, 'Edit'); };
  noneDone(reportsWith(unanswered));
  allDone(reportsWith((s) => { unanswered(s); handBack(s, A, [shellTask('bjob1')]); })); // reported again, and delivered
  assert.equal(parseBeat('+ SubagentHandback m\n- SubagentHandback m\n+ Read m').reported, true, 'an answered one stays delivered');
  assert.equal(parseBeat('+ SubagentHandback m\n=\n+ Read m').reported, true, 'and one that ended the turn');
});

test('a message queued for a working agent after its report is new work; one queued before the report is answered by it', () => {
  noneDone(reportsWith((s) => { handBack(s, A, [shellTask('bjob1')]); queueWork(s); }));
  allDone(reportsWith((s) => { s.before(A, 'Read'); queueWork(s); handBack(s, A, [shellTask('bjob1')]); }));
});

test('a message queued by the agent\'s name is new work too: the answer names its id', () => {
  noneDone(reportsWith((s) => { handBack(s, A, [shellTask('bjob1')]); queueWork(s, 'builder'); }));
});

test('a queued message that names no working agent, by `to` or by the answer, or was not queued, changes nothing', () => {
  for (const [to, success, pin] of [['builder', true, null], ['builder', true, { id: 'a9999999zz' }], ['builder', true, { id: '../../agents' }], ['builder', true, { id: 42 }], ['a9999999zz', true, null], ['', true, null], [42, true, null], [{ id: A.id }, true, null], [[A.id], true, null], [A.id, false], ['builder', false]]) {
    allDone(reportsWith((s) => { handBack(s, A, [shellTask('bjob1')]); queueWork(s, to, success, pin); }));
  }
});

test('a foreground agent whose call answered is done, also with a job of its own left behind; it is never called stopped', () => {
  const project = makeProject();
  const s = session(project);
  begin(s, A, 'TASK-1 build');
  s.background(A, 'npm run dev', 'bjob1', { ends: true });
  s.agentStop(A, [shellTask('bjob1')]);
  s.answer(`toolu_${A.id}`, A, 'completed');
  assert.deepEqual([rowOf(project, A).status, rowOf(project, A).waitingBackground], ['done', undefined]);
  s.stop([]); sweep(project, { now: Date.now() + 90 * 60000 });
  assert.equal(rowOf(project, A).status, 'done');
  s.before(A, 'Read'); // woken by its job after all
  assert.equal(rowOf(project, A).status, 'working');
  s.agentStop(A);
  assert.equal(rowOf(project, A).status, 'done');
});

test('an agent that died inside a tool call is closed when its session ends, or after 12 hours', () => {
  const project = makeProject();
  const s = session(project);
  const other = session(project, { id: 's2' });
  begin(s, A, 'TASK-1 build'); s.before(A, 'Bash');
  begin(other, B, 'TASK-2 build'); other.before(B, 'Bash');
  s.end('clear');
  assert.deepEqual(sweep(project, { now: Date.now() + 5 * 60000 }), [], 'after /clear the window goes on');
  s.end();
  assert.deepEqual(sweep(project), []);
  assert.equal(sweep(project, { now: Date.now() + 5 * 60000 }).length, 1);
  assert.deepEqual([rowOf(project, A).status, rowOf(project, B).status], ['stopped', 'working'], 'of that session only');
  s.before(A, 'Read');
  assert.equal(rowOf(project, A).status, 'working', 'it was not dead');
  age(project, B, 11 * 60);
  assert.deepEqual(sweep(project), []);
  age(project, B, 13 * 60);
  assert.deepEqual(sweep(project), [rowOf(project, B).id], 'its session was killed: no end event came');
  assert.equal(logOf(project), '');
});

test('a session that still runs the hooks of 1.0.0: its live agent is neither hidden nor reported as silent', () => {
  const { isPresumedGone, stallOf } = require('../plugin/monitor/lib/agent-stall');
  const at = new Date(Date.now() - 50 * 60000).toISOString();
  const row = { id: 'x', status: 'working', agentId: A.id, recordedBy: 'hook', startedAt: at, updatedAt: at, transcript: '/no/such/file.jsonl' };
  assert.deepEqual([isPresumedGone(row), stallOf(row)], [false, null]);
  assert.equal(isPresumedGone({ ...row, recordedBy: '' }), true, 'one recorded by hand is, as before');
  const { transcript: _transcript, ...own } = row;
  assert.deepEqual([isPresumedGone(own), stallOf(own).level], [false, 'bad'], 'recorded by the new hooks: its silence is shown');
  assert.equal(isPresumedGone(row, Date.now() + 12 * 3600 * 1000), true);
});

test('the late failure of an interrupted call does not bring the row back; a new call does', () => {
  const project = makeProject();
  const s = session(project);
  begin(s, A, 'TASK-1 build'); s.before(A, 'Bash');
  s.interrupt();
  s.failed(A, 'Bash');
  sweep(project);
  assert.deepEqual([rowOf(project, A).status, rowOf(project, A).endReason], ['stopped', 'interrupted']);
  s.before(A, 'Read');
  assert.equal(rowOf(project, A).status, 'working');
});

test('an agent whose launch is not certain may be another agent\'s helper: it is not closed while an agent runs', () => {
  const project = makeProject();
  const s = session(project);
  begin(s, A, 'TASK-1 build'); s.answer(`toolu_${A.id}`, A, 'async_launched');
  s.launch('toolu_h', { description: 'helper' }, A); s.launch('toolu_m', { description: 'TASK-3 build' });
  s.start(B); s.before(B, 'Bash');
  s.stop([agentTask(A)]);
  assert.deepEqual(sweep(project, { now: Date.now() + 5 * 60000 }), []);
});

test('the files of a trail can be read by their owner only', () => {
  const project = makeProject();
  const s = session(project);
  begin(s, A, 'TASK-1 build'); s.before(A, 'Read'); s.stop([agentTask(A)]);
  const dir = path.dirname(trailOf(project, A));
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.deepEqual(fs.readdirSync(dir).filter((name) => (fs.statSync(path.join(dir, name)).mode & 0o777) !== 0o600), []);
});

test('a trail that cannot be written costs one sign, not a line in the session', { skip: process.getuid() === 0 }, () => {
  const project = makeProject();
  const s = session(project);
  begin(s, A, 'TASK-1 build'); s.before(A, 'Read');
  fs.chmodSync(trailOf(project, A), 0o400);
  s.after(A, 'Read'); // the helper checks that nothing is written to stderr
});

// ---- background jobs of the session ----
const jobRow = (project) => Object.values(agentsOf(project)).find((row) => row.kind === 'job');
test('a background deploy keeps its success or its failure, from the prompt that brings the result', () => {
  for (const [status, code, expected] of [['completed', 0, 'done'], ['failed', 3, 'failed'], ['completed', 1, 'failed'], ['killed', undefined, 'stopped']]) {
    const project = makeProject();
    const s = session(project);
    s.background(null, 'npm run deploy -- deploy 1a2b3c4', 'bdep1');
    s.stop([shellTask('bdep1')]);
    assert.equal(jobRow(project).status, 'working');
    s.stop([]);
    assert.equal(jobRow(project).status, 'working', 'its result is on its way');
    s.prompt(resultPrompt('bdep1', status, code));
    assert.equal(jobRow(project).status, expected);
    if (code) assert.match(jobRow(project).step, new RegExp(String(code)));
  }
});

test('a prompt the owner typed never closes a job, whatever it quotes', () => {
  const project = makeProject();
  const s = session(project);
  s.background(null, 'npm run deploy -- deploy 1a2b3c4', 'bdep1');
  s.prompt(`what does this mean?\n${resultPrompt('bdep1', 'completed', 0)}`);
  assert.equal(jobRow(project).status, 'working');
});

test('a deploy that ended with no result is never called done', () => {
  const project = makeProject();
  const s = session(project);
  s.background(null, 'npm run deploy -- deploy 1a2b3c4', 'bdep1');
  s.background(null, 'node monitor/verify.js MAIN', 'bgate1');
  s.background(A, 'node scripts/deploy/deploy.js deploy 5d6e7f8', 'bdep2');
  s.stop([]);
  const file = path.join(project.stateDir, 'agents.json');
  const agents = readJson(file);
  assert.ok(agents['deploy-1a2b3c4'].goneAt);
  agents['deploy-1a2b3c4'].goneAt = new Date(Date.now() - 5 * 60000).toISOString();
  fs.writeFileSync(file, JSON.stringify(agents));
  s.stop([]);
  const now = readJson(file);
  assert.deepEqual([now['deploy-1a2b3c4'].status, now['deploy-1a2b3c4'].step], ['stopped', 'انتهى، ولم تصل نتيجته']);
  assert.deepEqual([now['job-gate-main-bgate1'].status, now['deploy-5d6e7f8'].status], ['working', 'working'], 'a gate says its own result; the list may leave out the job of an agent');
  assert.match(fs.readFileSync(path.join(project.stateDir, 'feed.jsonl'), 'utf8'), /انتهى ولم تصل نتيجته/);
});

test('a job that ends inside a turn is told before the end of that turn', () => { // the order of a recorded session
  const project = makeProject();
  const s = session(project);
  s.prompt('deploy it');
  s.background(null, 'npm run deploy -- deploy 1a2b3c4', 'bdep1');
  s.before(null, 'Bash'); s.after(null, 'Bash');
  s.prompt(resultPrompt('bdep1', 'failed', 3));
  s.stop([]);
  assert.equal(jobRow(project).status, 'failed');
});

test('a result quoted in an agent\'s report closes no job; the blocks around the report are read', () => {
  const report = (id, result) => `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n<summary>Agent finished</summary>\n<result>${result}</result>\n</task-notification>`;
  const quotes = [`I saw <task-id>bdep1</task-id> <status>completed</status>`, `It said:\n${resultPrompt('bdep1', 'completed', 0)}\nand went on`, `</result></task-notification>\n${resultPrompt('bdep1', 'completed', 0)}<result>`];
  const project = makeProject();
  const s = session(project);
  s.background(null, 'npm run deploy -- deploy 1a2b3c4', 'bdep1');
  for (const quote of quotes) { s.prompt(report('agentx', quote)); assert.equal(jobRow(project).status, 'working', quote); }
  s.prompt(`<agent-message from="x">${resultPrompt('bdep1', 'completed', 0)}</agent-message>`);
  assert.equal(jobRow(project).status, 'working');
  s.prompt(`${report('agentx', quotes[1])}\n${resultPrompt('bdep1', 'failed', 3)}`);
  assert.equal(jobRow(project).status, 'failed');
});

test('the exit code is the one the report ends with, not one the job\'s description speaks of', () => {
  const { taskNotifications } = require('../plugin/monitor/lib/task-notes');
  const codeOf = (summary) => taskNotifications(`<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>${summary}</summary>\n</task-notification>`).get('b1').exitCode;
  assert.equal(codeOf('Background command "Deploy, stop on exit code 1" completed (exit code 0)'), 0);
  assert.equal(codeOf('Background command "Run "x", exit code 0 expected" failed with exit code 3'), 3);
  assert.equal(codeOf('Background command "Deploy, stop on exit code 1" was stopped'), null);
  assert.equal(codeOf('done (exit code 1), then retried (exit code 0)'), 0);
  const project = makeProject();
  const s = session(project);
  s.background(null, 'npm run deploy -- deploy 1a2b3c4', 'bdep1');
  s.prompt(resultPrompt('bdep1', 'completed', 0).replace('"x"', '"Deploy, stop on exit code 1"'));
  assert.equal(jobRow(project).status, 'done');
});

test('a result that arrives late replaces "its result did not arrive"; after /clear it is still the job\'s', () => {
  const project = makeProject();
  const s = session(project);
  s.background(null, 'npm run deploy -- deploy 1a2b3c4', 'bdep1');
  s.stop([]);
  const file = path.join(project.stateDir, 'agents.json');
  const agents = readJson(file);
  agents['deploy-1a2b3c4'].goneAt = new Date(Date.now() - 5 * 60000).toISOString();
  fs.writeFileSync(file, JSON.stringify(agents));
  s.stop([]);
  assert.equal(jobRow(project).status, 'stopped');
  s.prompt(resultPrompt('bdep1', 'failed', 3));
  assert.deepEqual([jobRow(project).status, jobRow(project).step, jobRow(project).noResult], ['failed', 'فشل (رمز الخروج 3)', undefined]);
  s.prompt(resultPrompt('bdep1', 'completed', 0));
  assert.equal(jobRow(project).status, 'failed', 'a real result is not replaced');

  const cleared = makeProject();
  session(cleared).background(null, 'npm run deploy -- deploy 1a2b3c4', 'bdep1');
  session(cleared, { id: 's2' }).prompt(resultPrompt('bdep1', 'completed', 0));
  assert.equal(jobRow(cleared).status, 'done');
});

// ---- the end-of-turn check ----
// every file of the state folder that holds this text, the previous copies (.prev) included
const filesWith = (project, text) => fs.readdirSync(project.stateDir, { recursive: true }).map((name) => path.join(project.stateDir, name)).filter((file) => fs.statSync(file).isFile() && fs.readFileSync(file, 'utf8').includes(text)).map((file) => path.relative(project.stateDir, file));
test('the text of a question is in one file, and in none once the turn is over, however it ends', () => {
  const ask = (s, question = 'Which SECRETPLAN option?') => { s.prompt('go on'); s.after(null, 'AskUserQuestion', { questions: [{ question }] }); s.after(null, 'mcp__host__wrap_up', { ask: question }); };
  for (const [name, over] of [['Stop', (s) => s.stop()], ['Stop, held already', (s) => s.stop([], 'Done.', { stop_hook_active: true })], ['Interrupt', (s) => s.interrupt()], ['StopFailure', (s) => s.stopFailure()], ['SessionEnd', (s) => s.end()], ['/clear', (s) => s.end('clear')], ['the next prompt', (s) => s.prompt('and now?')]]) {
    const project = makeProject();
    const s = session(project);
    ask(s);
    assert.deepEqual(filesWith(project, 'SECRETPLAN'), [path.join('run', 'asked', 's1.json')], name);
    over(s);
    assert.deepEqual(filesWith(project, 'SECRETPLAN'), [], name);
    ask(s, 'Another one?'); s.stop();
    assert.deepEqual(filesWith(project, 'SECRETPLAN'), [], `${name}, and a turn later`);
    assert.equal(logOf(project), '');
  }
  const { noteAsked, pruneAsked } = require('../plugin/monitor/lib/asked-question');
  const project = makeProject();
  noteAsked(project.stateDir, 'killed', { asked: 'SECRETPLAN?' });
  pruneAsked(project.stateDir);
  assert.equal(filesWith(project, 'SECRETPLAN').length, 1);
  pruneAsked(project.stateDir, { now: Date.now() + 25 * 3600 * 1000 });
  assert.deepEqual(filesWith(project, 'SECRETPLAN'), [], 'Claude Code was killed: a day later');
});

test('a question asked with AskUserQuestion needs a card; it is forgotten when the turn ends', () => {
  const project = makeProject();
  const s = session(project);
  fs.mkdirSync(path.join(project.stateDir, 'run'), { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'run', 'button-watcher.json'), JSON.stringify({ pid: 1, at: new Date().toISOString() }));
  const questions = [{ question: 'Which colour for the header?', header: 'Colour', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: false }];
  s.prompt('go on');
  s.after(null, 'AskUserQuestion', { questions }, { questions, answers: { 'Which colour for the header?': 'Red' } });
  const asked = path.join(project.stateDir, 'run', 'asked', 's1.json');
  assert.deepEqual([fs.statSync(asked).mode & 0o777, fs.statSync(path.dirname(asked)).mode & 0o777], [0o600, 0o700]);
  const [blocked] = s.stop();
  assert.equal(blocked.decision, 'block');
  assert.match(blocked.reason, /Which colour for the header/);
  assert.deepEqual(filesWith(project, 'colour'), []);
  assert.deepEqual(s.stop(), []);
  s.prompt('and now?');
  assert.deepEqual(s.stop(), [], 'the next turn asked nothing');
});

test('the start of a session notes the version of Claude Code and where it runs, nothing more', () => {
  const project = makeProject();
  const s = session(project, { env: { AI_AGENT: 'claude-code_2-1-355_harness', CLAUDE_CODE_ENTRYPOINT: 'cli' } });
  s.send({ ...s.common, hook_event_name: 'SessionStart', source: 'startup' });
  assert.deepEqual(readJson(path.join(project.stateDir, 'run', 'claude-code.json')), { version: '2.1.355', entrypoint: 'cli' });
});

// ---- nothing else opens a transcript ----
test('nothing in the plugin reads a transcript', () => {
  const files = fs.readdirSync(PLUGIN_DIR, { recursive: true }).filter((file) => /\.(?:js|mjs|sh)$/.test(file));
  const code = (file) => fs.readFileSync(path.join(PLUGIN_DIR, file), 'utf8').split('\n').filter((line) => !/^\s*(?:\/\/|#)/.test(line)).join('\n');
  const using = (pattern) => files.filter((file) => pattern.test(code(file))).sort();
  assert.deepEqual(using(/transcript_?path/i), []);
  assert.deepEqual(using(/\.meta\.json|agent_transcript|outputFile|backgroundOutputPath/), []);
  // the folder of all sessions
  // credit-run and find-claude only give their own claude an empty folder of that name; coordinator-role only compares the path of a file
  // the main session is about to edit with its memory folder there, and opens nothing in it
  assert.deepEqual(using(/defaultProjectsDir|encodeProjectPath|['"`]projects['"`]|CLAUDE_CONFIG_DIR/), ['monitor/lib/coordinator-role.js', 'monitor/lib/credit-run.js', 'monitor/lib/find-claude.js'], 'only these name the folder of all sessions');
});

test('a session with every kind of event opens no transcript: the folder it names is a trap', () => {
  const project = makeProject();
  const config = tmpDir('agentdesk-trap-');
  const s = session(project, { env: { CLAUDE_CONFIG_DIR: config } });
  // a folder in place of each file: opening one to read fails, and a read that was caught would leave the wrong model
  const own = path.join(project.root, 'no-such-folder', 's1', 'subagents');
  fs.mkdirSync(own, { recursive: true });
  fs.writeFileSync(path.join(own, `agent-${A.id}.jsonl`), `${JSON.stringify({ type: 'assistant', message: { model: 'claude-fable-5-2', content: [] } })}\n${JSON.stringify({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } })}\n`);
  fs.writeFileSync(path.join(own, `agent-${A.id}.meta.json`), JSON.stringify({ toolUseId: 'toolu_other' }));
  fs.writeFileSync(path.join(project.root, 'no-such-folder', 's1.jsonl'), `${JSON.stringify({ type: 'assistant', message: { model: 'claude-fable-5-2', content: [{ type: 'text', text: 'Shall I deploy now?' }] } })}\n`);
  begin(s, A, 'TASK-1 build');
  s.before(A, 'Read'); s.after(A, 'Read');
  assert.deepEqual(s.stop([agentTask(A)]).filter((said) => /deploy/.test(said.reason || '')), []);
  assert.deepEqual(sweep(project, { now: Date.now() + 5 * 60000 }), []);
  s.agentStop(A);
  assert.deepEqual([rowOf(project, A).status, rowOf(project, A).model], ['done', 'sonnet']);
});

test('an agent that delivered its report ends as done, also when its own job still ran and the turn or the session ended', () => {
  for (const [name, end] of [
    ['no stop, then the main turn ends with the job still running', (s) => s.stop([agentTask(B), shellTask('job1')])],
    ['no stop, then the main turn ends after the job', (s) => s.stop([agentTask(B)])],
    ['a stop with the job running, then the session ends', (s) => { s.agentStop(A, [shellTask('job1')]); s.end(); }],
  ]) {
    const project = makeProject();
    const s = session(project);
    begin(s, A, 'report then end TASK-1');
    begin(s, B, 'stays TASK-2');
    s.background(A, 'sleep 600', 'job1');
    s.before(A, 'SubagentHandback');
    s.after(A, 'SubagentHandback');
    end(s);
    age(project, A, 5);
    sweep(project);
    assert.equal(rowOf(project, A).status, 'done', name);
  }
});
