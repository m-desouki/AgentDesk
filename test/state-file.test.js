// The files of the state folder (lib/state-file.js): a named pipe, a device, a folder or a huge file in the place of one stops nothing,
// is never taken for an empty file, and is never written over. Every script runs in a process of its own with a time limit.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { MONITOR_DIR, PLUGIN_DIR, makeProject, makeStartedProject, pageCookie, projectEnv, readJson, startScript, tmpDir, waitFor } = require('./helpers');
const { MAX_JSON_BYTES, MAX_LINES_BYTES, isRefused, readStateJson, readStateText, appendStateText, checkWritable } = require('../plugin/monitor/lib/state-file');
const { updateJson, writeJsonAtomic, appendLine } = require('../plugin/monitor/lib/safe-write');
const { archiveClosedRequests, closeRequest } = require('../plugin/monitor/lib/requests');
const { inspectPids } = require('../plugin/monitor/lib/file-lock');
const { archiveDoneUserActions } = require('../plugin/monitor/lib/archive-state');

const DAY = 86400000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const under = (root, name) => { const file = path.join(root, name); fs.mkdirSync(path.dirname(file), { recursive: true }); return file; };
const pipe = (root, name) => { const file = under(root, name); fs.rmSync(file, { force: true }); assert.equal(spawnSync('mkfifo', [file]).status, 0); return file; };
const write = (root, name, value) => { const file = under(root, name); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); return file; };
const isPipe = (file) => fs.lstatSync(file).isFIFO();
const pipeTest = (name, body) => test(name, { skip: process.platform === 'win32' && 'no named pipes here' }, body);
// the ones a command sandbox cannot run: they need ps, a server or a device
const psWorks = inspectPids([process.pid]).size > 0;
const unsandboxedPipeTest = (name, body) => test(name, { skip: (process.platform === 'win32' && 'no named pipes here') || (!psWorks && 'ps is blocked here (sandbox)') }, body);
const run = (project, file, args = [], { env = {}, input = '' } = {}) => {
  const result = spawnSync(process.execPath, [file, ...args], { cwd: project.root, encoding: 'utf8', input, timeout: 20000, killSignal: 'SIGKILL', env: projectEnv(project, env) });
  assert.equal(result.signal, null, `${path.basename(file)} ${args.join(' ')} waited on a pipe`);
  return result;
};
const command = (project, script, ...args) => run(project, path.join(MONITOR_DIR, script), args);
const hook = (project, name, event) => run(project, path.join(PLUGIN_DIR, 'hooks', name), [], { env: { CLAUDE_PROJECT_DIR: project.root }, input: JSON.stringify({ session_id: 's1', cwd: project.root, ...event }) });
const hookLines = (project) => { try { return fs.readFileSync(path.join(project.stateDir, 'logs', 'hooks.log'), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
const refusedWith = (code) => (error) => isRefused(error) && error.code === code;
const agentRow = (id, more = {}) => ({ id, role: 'executor', status: 'working', task: 'TASK-1', note: 'TASK-1 sample', agentId: `agent-${id}`, agentType: 'general-purpose', session: 's1', recordedBy: 'hook', startedAt: ago(60000), updatedAt: ago(60000), ...more });

unsandboxedPipeTest('a pipe, a device and a folder are refused at once by every reader and writer, through a link too; a missing file and a broken one are not', () => {
  const dir = tmpDir('state-');
  pipe(dir, 'pipe.json');
  fs.symlinkSync('pipe.json', path.join(dir, 'link.json'));
  fs.symlinkSync('/dev/zero', path.join(dir, 'device.json'));
  fs.mkdirSync(path.join(dir, 'folder.json'));
  for (const name of ['pipe.json', 'link.json', 'device.json', 'folder.json']) {
    const file = path.join(dir, name);
    const before = fs.lstatSync(file).ino;
    const steps = { read: () => readStateText(file), append: () => appendStateText(file, 'x\n'), line: () => appendLine(file, { a: 1 }, { whole: true }), replace: () => writeJsonAtomic(file, {}), update: () => updateJson(file, () => ({})), reset: () => updateJson(file, () => ({}), {}, { onCorrupt: 'reset' }) };
    for (const [step, work] of Object.entries(steps)) assert.throws(work, refusedWith(['link.json', 'device.json'].includes(name) && step === 'append' ? 'ELOOP' : 'ENOTFILE'), `${name}: ${step}`);
    assert.equal(fs.lstatSync(file).ino, before, name);
  }
  assert.deepEqual(fs.readdirSync(dir).sort(), ['device.json', 'folder.json', 'link.json', 'pipe.json'], 'no lock and no temp file is left');
  assert.throws(() => readStateText(path.join(dir, 'none.json')), { code: 'ENOENT' });
  assert.throws(() => readStateJson(write(dir, 'broken.json', '{')), SyntaxError);
  fs.symlinkSync('whole.json', path.join(dir, 'to-whole.json'));
  write(dir, 'whole.json', { a: 1 });
  assert.deepEqual(readStateJson(path.join(dir, 'to-whole.json')), { a: 1 }, 'a link to a plain file is read');
});

pipeTest('a pipe as the lock or as the previous copy stops nothing', () => {
  const dir = tmpDir('state-');
  const file = write(dir, 'a.json', { a: 1 });
  const lock = pipe(dir, 'a.json.lock');
  assert.throws(() => updateJson(file, (value) => { value.b = 2; }), refusedWith('ENOTFILE'));
  assert.deepEqual([readJson(file), isPipe(lock)], [{ a: 1 }, true]);
  fs.rmSync(lock);
  pipe(dir, 'a.json.prev');
  write(dir, 'a.json', '{ broken');
  assert.throws(() => updateJson(file, (value) => { value.b = 2; }), { code: 'CORRUPT_STATE' });
  assert.equal(fs.readFileSync(file, 'utf8'), '{ broken');
});

test('a file over the limit is refused and stays as it is, whatever the writer does with a broken one', () => {
  const dir = tmpDir('state-');
  for (const [name, limit] of [['agents.json', MAX_JSON_BYTES], ['feed.jsonl', MAX_LINES_BYTES]]) {
    const file = write(dir, name, '');
    fs.truncateSync(file, limit + 1); // sparse: it takes no room on the disk
    assert.throws(() => readStateText(file), refusedWith('ETOOBIG'));
    assert.throws(() => writeJsonAtomic(file, {}), refusedWith('ETOOBIG'));
    assert.throws(() => updateJson(file, () => ({}), {}, { onCorrupt: 'reset' }), refusedWith('ETOOBIG'));
    assert.equal(fs.statSync(file).size, limit + 1);
    fs.truncateSync(file, limit);
    assert.doesNotThrow(() => checkWritable(file));
  }
});

test('a .jsonl file over the limit is not added to; a log is', () => {
  const dir = tmpDir('state-');
  for (const name of ['feed.jsonl', 'hooks.log']) { write(dir, name, ''); fs.truncateSync(path.join(dir, name), MAX_LINES_BYTES + 1); }
  assert.throws(() => appendLine(path.join(dir, 'feed.jsonl'), { a: 1 }), refusedWith('ETOOBIG'));
  assert.equal(fs.statSync(path.join(dir, 'feed.jsonl')).size, MAX_LINES_BYTES + 1);
  appendStateText(path.join(dir, 'hooks.log'), 'line\n');
  assert.equal(fs.statSync(path.join(dir, 'hooks.log')).size, MAX_LINES_BYTES + 6);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('large files of a busy project are read and written whole', () => {
  const project = makeStartedProject();
  const note = 'n'.repeat(900);
  const agents = Object.fromEntries(Array.from({ length: 12000 }, (_, i) => [`r${i}`, agentRow(`r${i}`, { status: 'done', note })]));
  agents.live = agentRow('live');
  const file = write(project.stateDir, 'agents.json', agents);
  assert.ok(fs.statSync(file).size > 12e6);
  const said = command(project, 'agent.js', 'live', '--progress', '40');
  assert.equal(said.status, 0, said.stderr);
  const after = readJson(file);
  assert.deepEqual([Object.keys(after).length, after.live.progress, after.r11999.note.length], [12001, 40, 900]);
  assert.deepEqual([hook(project, 'record-agent.js', { hook_event_name: 'SubagentStop', agent_id: 'agent-live', agent_type: 'general-purpose' }).status, hookLines(project), readJson(file).live.status], [0, [], 'done']);

  const old = Array.from({ length: 8000 }, (_, i) => [{ id: `old${i}`, type: 'note', target: 'x', status: 'pending', note, createdAt: ago(40 * DAY) }, { id: `old${i}`, status: 'done', at: ago(40 * DAY) }]).flat();
  const requests = write(project.stateDir, 'requests.jsonl', `${[...old, { id: 'open1', type: 'decide', target: 'decision-1', status: 'pending', createdAt: ago(DAY) }].map((row) => JSON.stringify(row)).join('\n')}\n`);
  const size = fs.statSync(requests).size;
  assert.ok(size > 8e6);
  assert.equal(closeRequest(requests, { id: 'open1', status: 'picked' }).appended, true);
  assert.ok(fs.statSync(requests).size > size);
  assert.deepEqual(archiveClosedRequests(requests, path.join(project.root, 'archive')), { archived: 16000, live: 2 });
});

pipeTest('nothing leaves a live file while one of its archives cannot take it', () => {
  const dir = tmpDir('state-');
  const archive = path.join(dir, 'archive');
  const lines = [40, 75].flatMap((days) => [{ id: `r${days}`, type: 'note', target: 'x', status: 'pending', createdAt: ago(days * DAY) }, { id: `r${days}`, status: 'done', at: ago(days * DAY) }]);
  const requests = write(dir, 'requests.jsonl', `${lines.map((row) => JSON.stringify(row)).join('\n')}\n`);
  const text = fs.readFileSync(requests, 'utf8');
  pipe(archive, `requests-${ago(75 * DAY).slice(0, 7)}.jsonl`);
  assert.throws(() => archiveClosedRequests(requests, archive), refusedWith('ENOTFILE'));
  assert.equal(fs.readFileSync(requests, 'utf8'), text);
  assert.equal(fs.readdirSync(archive).length, 1, 'the other month got no line either: the next try would add it twice');

  const actions = write(dir, 'user-actions.json', { a: { id: 'a', status: 'done', doneAt: ago(40 * DAY) } });
  const day = pipe(archive, `user-actions-before-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}.json`);
  assert.throws(() => archiveDoneUserActions(dir, archive), refusedWith('ENOTFILE'));
  assert.deepEqual([Object.keys(readJson(actions)), isPipe(day)], [['a'], true]);
});

const STATE_FILES = ['agents.json', 'agents.json.lock', 'hook-launches.json', 'hook-nudges.json', 'requests.jsonl', 'feed.jsonl', 'details.json', 'user-actions.json', 'deferred-tasks.json', 'owner-seen.json', 'plan-limit.json', 'takeover.json', 'run/button-watcher.json', 'run/claude-code.json', 'run/asked/s1.json'];
const agent = { agent_id: 'agent-a', agent_type: 'general-purpose' };
const EVENTS = [
  ['record-agent.js', { hook_event_name: 'SessionStart', source: 'startup' }],
  ['record-agent.js', { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 't1', tool_input: { description: 'TASK-2 sample', prompt: 'x', subagent_type: 'general-purpose' } }],
  ['record-agent.js', { hook_event_name: 'SubagentStart', ...agent }],
  ['record-agent.js', { hook_event_name: 'SubagentStop', ...agent }],
  ['record-agent.js', { hook_event_name: 'StopFailure', error: 'rate_limit', last_assistant_message: "You've hit your weekly limit · resets Dec 30 at 10am (Africa/Cairo)" }],
  ['record-agent.js', { hook_event_name: 'Interrupt' }],
  ['session-guard.js', { hook_event_name: 'UserPromptSubmit', prompt: 'go on' }],
  ['session-guard.js', { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'node verify.js MAIN', run_in_background: true }, tool_response: { backgroundTaskId: 'b1' } }],
  ['session-guard.js', { hook_event_name: 'Stop', last_assistant_message: 'Which colour do you want, blue or green?', background_tasks: [] }],
  ['session-guard.js', { hook_event_name: 'SessionEnd', reason: 'other' }],
];
for (const name of STATE_FILES) {
  pipeTest(`the hooks with a pipe as ${name}: each ends with status 0 and at most one line in the log, and leaves it there`, () => {
    const project = makeStartedProject();
    write(project.stateDir, 'agents.json', { a: agentRow('a') });
    const file = pipe(project.stateDir, name);
    for (const [script, event] of EVENTS) {
      const before = hookLines(project).length;
      const result = hook(project, script, event);
      const lines = hookLines(project).slice(before);
      assert.deepEqual([result.status, result.stderr], [0, ''], event.hook_event_name);
      assert.ok(lines.length <= 1, `${event.hook_event_name}: ${lines.join('\n')}`);
      for (const line of lines) assert.match(line, /is not a plain file: it was not used and is left as it is/);
    }
    if (name !== 'run/asked/s1.json') assert.ok(isPipe(file)); // that one is deleted at the end of every turn
    if (['agents.json', 'hook-nudges.json', 'requests.jsonl'].includes(name)) assert.ok(hookLines(project).length > 0, 'it is said');
  });
}

pipeTest('a pipe as hooks.log, or as the trail of an agent, does not hold a hook', () => {
  const project = makeStartedProject();
  write(project.stateDir, 'agents.json', { a: agentRow('a') });
  pipe(project.stateDir, 'logs/hooks.log');
  pipe(project.stateDir, 'run/agents/agent-a.log');
  for (const [script, event] of EVENTS) assert.equal(hook(project, script, event).status, 0, event.hook_event_name);
  pipe(project.stateDir, 'agents.json');
  assert.equal(hook(project, ...EVENTS[2]).status, 0);
});

unsandboxedPipeTest('a command that needs a refused file says so in one line, changes nothing and fails', () => {
  const project = makeStartedProject();
  const names = ['agents.json', 'requests.jsonl', 'feed.jsonl', 'details.json', 'user-actions.json', 'deploy.json', 'usage.json'];
  const files = names.map((name) => pipe(project.stateDir, name));
  const calls = {
    'agents.json': [['agent.js', 'x', 'executor', 'working', 'TASK-1'], ['agent.js', '--task', 'TASK-1', '--progress', '5'], ['janitor.js']],
    'requests.jsonl': [['card.js', 'request-close', '{"id":"0123abcd","status":"picked"}'], ['control.js', 'status']],
    'feed.jsonl': [['feed.js', 'hello']],
    'details.json': [['card.js', 'details', '{"id":"TASK-1","summary":"x"}']],
    'user-actions.json': [['card.js', 'action-open', '{"id":"step","title":"x"}'], ['state-set.js', 'user-actions', 'x', '1']],
    'deploy.json': [['record-deploy.js', 'r1', 'abcdef1']],
    'usage.json': [['usage.js', '--no-scan'], ['usage.js', '--reset']],
  };
  if (process.platform === 'win32') calls['agents.json'].pop();
  for (const [name, list] of Object.entries(calls)) for (const args of list) {
    if (args[1] === 'action-open') fs.rmSync(path.join(project.stateDir, 'requests.jsonl')); // read first
    const result = command(project, ...args);
    assert.notEqual(result.status, 0, args.join(' '));
    assert.match(result.stderr, new RegExp(`${name.replace('.', '\\.')}" is not a plain file`), args.join(' '));
    assert.doesNotMatch(result.stderr, /\n\s+at /, args.join(' '));
  }
  assert.deepEqual(files.filter((file) => fs.existsSync(file) && !isPipe(file)), []);
  assert.equal(command(project, 'ready-stats.js').status, 0);
  assert.equal(command(project, 'feed.js', '--tail', '5').status, 0);
  const mcp = run(project, path.join(PLUGIN_DIR, 'mcp', 'server.js'), [], { env: { CLAUDE_PROJECT_DIR: project.root }, input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'monitor_agents', arguments: {} } })}\n` });
  assert.match(mcp.stdout, /"isError":true/);
  assert.match(mcp.stdout, /agents\.json\\" is not a plain file/);
});

unsandboxedPipeTest('start with a pipe as the server\'s log says so and starts nothing', () => {
  const project = makeProject({ config: { net: false } });
  const log = pipe(project.stateDir, 'logs/server.log');
  const result = run(project, path.join(MONITOR_DIR, 'control.js'), ['start'], { env: { SANDBOX_RUNTIME: '' } });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /^agentdesk: .*server\.log" is not a plain file: it was not used and is left as it is/m);
  assert.doesNotMatch(result.stderr, /\n\s+at /);
  assert.deepEqual([isPipe(log), fs.existsSync(path.join(project.stateDir, 'run', 'server.json'))], [true, false]);
});

pipeTest('a gate with a pipe as its log says so, ends as failed and leaves no record of a running gate', () => {
  const project = makeProject({ withGit: true, config: { net: false, gate: { lanes: { full: { command: 'true' } } } } });
  const log = pipe(project.stateDir, 'logs/MAIN.log');
  const result = run(project, path.join(MONITOR_DIR, 'verify.js'), ['MAIN', '--events-only'], { env: { VERIFY_NO_PREFLIGHT: '1' } });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /^gate: .*MAIN\.log" is not a plain file/m);
  assert.match(result.stdout, /^GATE-DONE failed/m);
  assert.deepEqual([isPipe(log), fs.existsSync(path.join(project.stateDir, 'checks.json')), fs.existsSync(path.join(project.stateDir, 'locks'))], [true, false, false]);
});

pipeTest('a refused usage file is not counted again from nothing', () => {
  const project = makeProject();
  const { recordUsage } = require('../plugin/monitor/lib/usage');
  const config = { file: project.configFile, root: project.root, stateDir: project.stateDir };
  const file = pipe(project.stateDir, 'usage.json');
  assert.throws(() => recordUsage(config, [{ id: 't1:0', at: Date.now(), model: 'm', counts: [1, 1, 1, 1] }]), refusedWith('ENOTFILE'));
  assert.equal(isPipe(file), true);
});

unsandboxedPipeTest('the server with pipes in its state folder answers, names them on the page, refuses the click and keeps its ledger', async (t) => {
  const project = makeProject({ config: { net: false } });
  const ledger = { version: 1, requests: { '0123abcdef': { type: 'decide', target: 'decision-1', choice: 'accepted', note: '' } } };
  const ledgerFile = write(project.stateDir, 'run/issued-requests.json', ledger);
  const names = ['agents.json', 'agents.json.prev', 'checks.json', 'user-actions.json', 'deploy.json', 'details.json', 'requests.jsonl', 'feed.jsonl', 'gate-runs.json', 'usage.json', 'ready-log.jsonl', 'hook-nudges.json', 'deferred-tasks.json', 'applied-decisions.json', 'page-last-good.json', 'logs/TASK-1.log', 'logs/hooks.log', 'archive/agents-before-20260101.json'];
  const files = names.map((name) => pipe(project.stateDir, name));
  write(project.root, 'backlog/tasks/task-1 - Sample.md', `---\nid: TASK-1\ntitle: Sample\nstatus: To Do\ncreated_date: '${ago(DAY)}'\nlabels: []\ndependencies: []\n---\n`);
  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGKILL'); await server.exited; });
  const base = `http://127.0.0.1:${readJson(project.configFile).port}`;
  const get = (name) => fetch(`${base}${name}`, { signal: AbortSignal.timeout(5000) });
  const state = await waitFor(async () => { try { const answer = await get('/api/state'); return answer.ok && await answer.json(); } catch { return null; } }, { what: 'the state', timeoutMs: 20000 });
  const warned = state.stateWarnings.map((warning) => warning.name);
  for (const name of ['agents.json', 'checks.json', 'user-actions.json', 'requests.jsonl', 'feed.jsonl']) assert.ok(warned.includes(name), `${name} in ${warned}`);
  assert.equal((await get('/api/gates')).status, 200);
  assert.equal((await get('/')).status, 200);
  const click = await fetch(`${base}/api/action`, { method: 'POST', signal: AbortSignal.timeout(5000), headers: { 'Content-Type': 'application/json', 'X-AgentDesk': '1', Origin: base, Cookie: await pageCookie(base) }, body: JSON.stringify({ type: 'defer_task', target: 'TASK-1' }) });
  assert.equal(click.status, 500, 'the page says that it was not saved');
  assert.deepEqual(readJson(ledgerFile).requests['0123abcdef'], ledger.requests['0123abcdef'], 'a click it vouched for is not forgotten');
  assert.deepEqual(files.filter((file) => !isPipe(file)), [], 'every pipe is still there');

  fs.rmSync(path.join(project.stateDir, 'agents.json'));
  write(project.stateDir, 'agents.json', { a: agentRow('a') });
  await waitFor(async () => { const now = await (await get('/api/state')).json(); return !now.stateWarnings.some((warning) => warning.name === 'agents.json') && now.workers.some((row) => row.name === 'a'); }, { what: 'the repaired file', timeoutMs: 15000 });
});

test('a line is never added through a link, also one put there after the config was read', { skip: process.platform === 'win32' && 'links need rights here' }, () => {
  const dir = tmpDir('state-');
  const target = write(dir, 'kept.txt', 'keep me\n');
  for (const name of ['gate.log', 'feed.jsonl']) {
    fs.symlinkSync(target, path.join(dir, name));
    assert.throws(() => appendStateText(path.join(dir, name), 'x\n'), refusedWith('ELOOP'));
  }
  assert.equal(fs.readFileSync(target, 'utf8'), 'keep me\n');
  fs.rmSync(dir, { recursive: true, force: true });
});
