// TASK-675: the findings of the line-by-line review (TASK-668, group 5) in the commands, the button watcher and the config.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const { makeProject, makeStartedProject, runScript, startScript, readJson, waitFor, sleep, freshPort, tmpDir, PLUGIN_DIR } = require('./helpers');
const { loadConfigIfPresent } = require('../plugin/monitor/lib/config');

const state = (project, name) => path.join(project.stateDir, name);
const writeState = (project, name, value) => { fs.mkdirSync(project.stateDir, { recursive: true }); fs.writeFileSync(state(project, name), JSON.stringify(value)); };

// A server on the project's port; the handler decides what each request gets.
const fakeServer = async (port, handler) => {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
};
// headers and half a body, then the connection is gone
const brokenOff = (_req, res) => { res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '1000' }); res.write('{"root":'); setTimeout(() => res.socket.destroy(), 30); };

test('state-set --patch: a key that holds dots is one key, not a path', () => {
  const project = makeProject();
  writeState(project, 'details.json', { 'TASK-668': { summary: 'parent' }, 'TASK-668.2': { summary: 'old' } });
  assert.equal(runScript(project, 'state-set.js', ['details', '--patch', 'TASK-668.2.summary', '"new"']).status, 0);
  // a sub-task that has no entry yet: still its own, never a field of the parent
  assert.equal(runScript(project, 'state-set.js', ['details', '--patch', 'TASK-668.3.summary', '"third"']).status, 0);
  assert.deepEqual(readJson(state(project, 'details.json')), { 'TASK-668': { summary: 'parent' }, 'TASK-668.2': { summary: 'new' }, 'TASK-668.3': { summary: 'third' } });
  writeState(project, 'agents.json', { 'exec.one': { note: 'a' } });
  runScript(project, 'state-set.js', ['agents', '--patch', 'exec.one.note', '"b"']);
  assert.deepEqual(readJson(state(project, 'agents.json')), { 'exec.one': { note: 'b' } });
});

test('state-set writes only the six files it names, and no name every object has', () => {
  const project = makeProject();
  for (const name of ['hook-nudges', 'requests-issued.json', 'push-guard']) {
    const done = runScript(project, 'state-set.js', [name, 'k', '1']);
    assert.equal(done.status, 2, name);
    assert.equal(fs.existsSync(state(project, name.endsWith('.json') ? name : `${name}.json`)), false);
  }
  for (const args of [['__proto__', '{"a":1}'], ['--patch', '__proto__.x', '1'], ['--patch', 'a.constructor.x', '1'], ['--delete', 'constructor']]) {
    assert.equal(runScript(project, 'state-set.js', ['agents', ...args]).status, 2, args.join(' '));
  }
});

test('the streaming button watcher prints a click once, also when a look outlasts the interval', async () => {
  const project = makeProject({ config: { port: freshPort() } });
  const request = { id: 'abcdef0123456789', type: 'decide', target: 'decision-1', choice: 'yes', note: '', status: 'pending', createdAt: new Date().toISOString() };
  writeState(project, 'requests.jsonl', {});
  fs.writeFileSync(state(project, 'requests.jsonl'), '');
  const server = await fakeServer(Number(readJson(project.configFile).port), (req, res) => {
    const ids = new URL(req.url, 'http://x').searchParams.get('ids');
    const answer = req.url.startsWith('/api/requests/issued') ? { known: ids ? ids.split(',') : [], requests: ids ? { [request.id]: request } : {} } : {};
    setTimeout(() => res.end(JSON.stringify(answer)), ids ? 600 : 0);
  });
  const watcher = startScript(project, 'watch-buttons.js', [], { env: { MONITOR_WATCH_POLL_MS: '100' } });
  try {
    await sleep(800);
    fs.appendFileSync(state(project, 'requests.jsonl'), `${JSON.stringify(request)}\n`);
    await waitFor(() => watcher.output().includes(request.id), { what: 'the click' });
    await sleep(1500);
    assert.equal(watcher.output().split('\n').filter((line) => line.includes(request.id)).length, 1, watcher.output());
  } finally { watcher.child.kill(); await watcher.exited; await server.close(); }
});

test('an answer that breaks off is "no answer": next.js says so, wait.js writes the wait, the reads give nothing', async () => {
  const port = freshPort();
  const project = makeProject({ config: { port }, files: { 'backlog/tasks/task-1 - a.md': '---\nid: TASK-1\ntitle: a\nstatus: To Do\n---\n' } });
  const server = await fakeServer(port, brokenOff);
  try {
    const next = await startScript(project, 'next.js').exited;
    assert.equal(next.status, 1);
    assert.match(next.stderr, /next\.js: the monitor stopped answering/);
    const waited = await startScript(project, 'wait.js', ['TASK-1', '--on', 'checks', '--why', 'gate']).exited;
    assert.equal(waited.status, 0, waited.stderr);
    assert.match(waited.stdout, /TASK-1 waits on checks/);
    assert.match(waited.stderr, /did not say/);
    const status = await startScript(project, 'control.js', ['status']).exited;
    assert.match(status.stdout, /server:/);
    assert.equal(await require('../plugin/monitor/lib/work-told').askEvents(port, 0), null);
    fs.mkdirSync(project.stateDir, { recursive: true });
    const ready = require('../plugin/monitor/lib/ready-told');
    writeState(project, ready.FILE, { at: new Date().toISOString(), places: 1, tasks: { 'TASK-1': { since: 'x', from: 'x', freeSince: new Date(0).toISOString() } } });
    assert.deepEqual(await ready.tellReady(project.stateDir, port), []);
  } finally { await server.close(); }
});

test('getAnswer ends an answer that never completes, and one that grows too large', async () => {
  const { getAnswer } = require('../plugin/monitor/lib/http-answer');
  const port = freshPort();
  const server = await fakeServer(port, (req, res) => {
    if (req.url === '/big') return res.end('x'.repeat(5000));
    res.writeHead(200);
    const drip = setInterval(() => res.write(' '), 20); // never silent long enough for the socket's own timeout
    res.on('close', () => clearInterval(drip));
  });
  try {
    await assert.rejects(getAnswer({ host: '127.0.0.1', port, path: '/slow', timeout: 1000 }, { deadlineMs: 200 }), { code: 'ETIMEDOUT' });
    await assert.rejects(getAnswer({ host: '127.0.0.1', port, path: '/big' }, { maxBytes: 100 }), { code: 'ETOOBIG' });
  } finally { await server.close(); }
});

test('a monitor.json that is there and cannot be read is a broken config, not "no monitor"', () => {
  const root = tmpDir();
  fs.mkdirSync(path.join(root, '.claude', 'monitor.json'), { recursive: true }); // a folder in its place: EISDIR
  assert.throws(() => loadConfigIfPresent({ cwd: root, env: {} }), { name: 'MonitorConfigError', code: 'BAD_CONFIG' });
  const hook = runScript({ root }, path.join(PLUGIN_DIR, 'hooks', 'record-agent.js'), [], { input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's1', cwd: root }), env: { CLAUDE_PROJECT_DIR: root } });
  assert.equal(hook.status, 0);
  assert.match(hook.stdout, /monitor\.json is broken[\s\S]*cannot read monitor config/);
});

test('a config list that is not a list is refused, not taken as empty', () => {
  for (const [config, field] of [[{ protectedPorts: 5432 }, 'protectedPorts'], [{ permanentWorktrees: 'x' }, 'permanentWorktrees'], [{ remoteHosts: 'x' }, 'remoteHosts'], [{ janitor: { unscopedKinds: 'sim' } }, 'janitor.unscopedKinds']]) {
    const project = makeProject({ config });
    assert.throws(() => loadConfigIfPresent({ cwd: project.root, env: {} }), (e) => e.message.includes(`"${field}" must be a list`), field);
  }
});

test('init --port 0 and --port "" say that the port is out of range', () => {
  for (const port of ['0', '']) {
    const root = tmpDir();
    const done = runScript({ root }, 'control.js', ['init', '--port', port]);
    assert.equal(done.status, 2, done.stdout);
    assert.match(done.stderr, /--port must be a whole number between/);
  }
});

test('stop waits for the janitor to end before it removes its record', { skip: process.platform === 'win32' && 'AgentDesk does not stop processes on Windows yet' }, async () => {
  const project = makeProject({ config: { port: freshPort() }, files: { 'janitor.js': "process.on('SIGTERM', () => setTimeout(() => process.exit(0), 1200)); setInterval(() => {}, 1000); console.log('up');\n" } });
  const fake = spawn(process.execPath, ['janitor.js'], { cwd: project.root, stdio: ['ignore', 'pipe', 'ignore'] });
  const ended = new Promise((resolve) => fake.on('exit', resolve));
  try {
    await new Promise((resolve) => fake.stdout.once('data', resolve));
    fs.mkdirSync(path.join(project.stateDir, 'run'), { recursive: true });
    fs.writeFileSync(path.join(project.stateDir, 'run', 'janitor.json'), JSON.stringify({ pid: fake.pid, startedAt: new Date().toISOString(), script: 'janitor.js' }));
    const done = await startScript(project, 'control.js', ['stop']).exited;
    assert.match(done.stdout, /janitor: stopped/, done.stdout + done.stderr);
    assert.throws(() => process.kill(fake.pid, 0), 'it had ended when stop returned');
  } finally { fake.kill('SIGKILL'); await ended; }
});

test('a watching janitor writes a line also for a round that did nothing', async () => {
  const project = makeProject({ config: { port: freshPort() } });
  const gateLock = require('../plugin/monitor/lib/gate-lock');
  const dir = path.join(project.stateDir, 'run');
  fs.mkdirSync(dir, { recursive: true });
  assert.equal(gateLock.acquire('janitor-round', { dir }).ok, true);
  const janitor = startScript(project, 'janitor.js', ['--watch']);
  try {
    await waitFor(() => /another run is at work/.test(janitor.output()), { what: 'a line for the skipped round' });
  } finally { janitor.child.kill(); await janitor.exited; gateLock.release('janitor-round', { dir }); }
});

const mcp = (project, calls) => {
  const input = calls.map(([name, args], id) => JSON.stringify({ jsonrpc: '2.0', id: id + 1, method: 'tools/call', params: { name, arguments: args } })).join('\n');
  const done = runScript(project, path.join(PLUGIN_DIR, 'mcp', 'server.js'), [], { input: `${input}\n` });
  return done.stdout.trim().split('\n').map((line) => JSON.parse(line));
};

test('MCP: free text that begins with "--" stays text, and "none" takes a task off a row', () => {
  const project = makeProject();
  const row = () => readJson(state(project, 'agents.json'))['exec-1'];
  const [made] = mcp(project, [['monitor_agent', { id: 'exec-1', role: 'executor', status: 'working', task: 'TASK-7', note: '--model=opus was too slow' }]]);
  assert.ok(!made.result.isError, JSON.stringify(made));
  assert.equal(row().note, '--model=opus was too slow');
  assert.equal(row().model, undefined);
  const [step] = mcp(project, [['monitor_progress', { id: 'exec-1', progress: 10, step: '--progress=100 is near' }]]);
  assert.ok(!step.result.isError, JSON.stringify(step));
  assert.equal(row().step, '--progress=100 is near');
  assert.equal(row().progress, 10);
  mcp(project, [['monitor_agent', { id: 'exec-1', role: 'executor', status: 'working' }]]);
  assert.equal(row().task, 'TASK-7', 'left out keeps it');
  mcp(project, [['monitor_agent', { id: 'exec-1', role: 'executor', status: 'working', task: 'none' }]]);
  assert.equal(row().task, '');
});

test('names every object has: the MCP server answers in words, agent.js refuses the id', () => {
  const project = makeProject();
  const [odd] = mcp(project, [['monitor_feed', { text: 'hi', constructor: 1, toString: 2 }]]);
  assert.equal(odd.error, undefined, JSON.stringify(odd));
  for (const id of ['__proto__', 'constructor', 'prototype']) {
    const done = runScript(project, 'agent.js', [id, 'executor', 'working']);
    assert.equal(done.status, 2, `${id}: ${done.stdout}`);
  }
});

test('unbind says that it unbound also when the folder has a broken config', { skip: process.platform === 'win32' && '`bind` is off on Windows' }, () => {
  const bound = makeProject();
  const folder = makeProject();
  const env = { CLAUDE_CODE_SESSION_ID: 's-unbind-1', AGENTDESK_HOME: tmpDir() };
  assert.equal(runScript(folder, 'bind.js', ['bind', bound.root], { env }).status, 0);
  fs.writeFileSync(folder.configFile, '{ broken');
  const done = runScript(folder, 'bind.js', ['unbind'], { env });
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /no longer bound[\s\S]*not valid JSON/);
});

test('a click whose run gives no [status, body] ends as an error and may be sent again', async () => {
  const { createClientClicks } = require('../plugin/monitor/lib/client-clicks');
  const clicks = createClientClicks();
  const first = await clicks.take('c1', async () => undefined);
  assert.equal(first[0], 500);
  assert.deepEqual(await clicks.take('c1', async () => [200, { id: 'r' }]), [200, { id: 'r' }]);
});

test('the list is given also when the read cannot be logged', async () => {
  const { createScheduler } = require('../plugin/monitor/lib/scheduler/service');
  const { LOG_FILE } = require('../plugin/monitor/lib/scheduler/ready-log');
  const stateDir = tmpDir();
  fs.mkdirSync(path.join(stateDir, LOG_FILE)); // nothing can be appended to a folder
  const scheduler = createScheduler({ stateDir, config: loadConfigIfPresent({ cwd: makeProject().root, env: {} }).scheduler, mainBranch: 'main', getState: async () => ({ tasks: [], workers: [] }), git: async () => '', listWorktrees: async () => [], mainMerges: async () => [], workSettings: () => ({ parallel: false, agents: 2, paused: false }), writeEnabled: true });
  assert.ok((await scheduler.next()).room);
});

test('a part of the session start that fails leaves the rest of the text', async () => {
  const { sessionStartText } = require('../plugin/monitor/lib/session-start-text');
  const project = makeProject();
  const config = { ...loadConfigIfPresent({ cwd: project.root, env: {} }), port: 'x' };
  Object.defineProperty(config, 'openInBrowser', { get() { throw new Error('pane'); }, enumerable: true });
  const failures = [];
  const text = await sessionStartText(config, { session_id: 's1', cwd: project.root }, '', (_c, _e, error) => failures.push(error.message));
  assert.match(text, /This project has a coordinator monitor/);
  assert.ok(failures.includes('pane'));
});

test('a count that cannot be written takes no other reminder with it, at a prompt and at a stop', () => {
  const project = makeStartedProject({ config: { port: freshPort(), replyLanguage: true } });
  fs.mkdirSync(state(project, 'hook-nudges.json')); // every write of the counts throws
  fs.writeFileSync(state(project, 'requests.jsonl'), `${JSON.stringify({ id: 'abcdef0123456789', type: 'decide', target: 'decision-1', choice: 'yes', status: 'pending', createdAt: new Date().toISOString() })}\n`);
  const HOOK = path.join(PLUGIN_DIR, 'hooks', 'session-guard.js');
  const fire = (event) => runScript(project, HOOK, [], { input: JSON.stringify({ session_id: 's1', cwd: project.root, ...event }), env: { CLAUDE_PROJECT_DIR: project.root } }).stdout;
  assert.match(fire({ hook_event_name: 'UserPromptSubmit', prompt: '/agentdesk:start' }) + fire({ hook_event_name: 'UserPromptSubmit', prompt: 'hello' }), /abcdef0123456789|decision-1/);
  const stop = fire({ hook_event_name: 'Stop', last_assistant_message: 'I have finished the work you asked for and everything was checked carefully before this report was written for you.' });
  assert.match(stop, /"decision":"block"/);
});

test('an answer about a click that breaks off stops neither the streaming watcher nor a --once one', async () => {
  for (const args of [[], ['--once']]) {
    const port = freshPort();
    const project = makeProject({ config: { port, readyReminder: false, workWake: false } });
    fs.mkdirSync(project.stateDir, { recursive: true });
    fs.writeFileSync(state(project, 'requests.jsonl'), '');
    const rows = ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb'].map((id) => ({ id, type: 'decide', target: 'decision-1', choice: 'yes', note: '', status: 'pending', createdAt: new Date().toISOString() }));
    let broke = false;
    const server = await fakeServer(port, (req, res) => {
      const ids = (new URL(req.url, 'http://x').searchParams.get('ids') || '').split(',').filter(Boolean);
      if (ids.length && !broke) { broke = true; return brokenOff(req, res); }
      return res.end(JSON.stringify({ known: ids, requests: Object.fromEntries(rows.filter((row) => ids.includes(row.id)).map((row) => [row.id, row])) }));
    });
    const watcher = startScript(project, 'watch-buttons.js', args, { env: { MONITOR_WATCH_POLL_MS: '100', MONITOR_WATCH_SETTLE_MS: '100' } });
    const add = (row) => fs.appendFileSync(state(project, 'requests.jsonl'), `${JSON.stringify(row)}\n`);
    try {
      add(rows[0]);
      await waitFor(() => watcher.output().includes(`NEW ${rows[0].id}`) || watcher.output().includes(`OPEN ${rows[0].id}`), { what: `the click whose answer broke off (${args})` });
      assert.ok(broke);
      if (args.length) assert.equal((await watcher.exited).status, 0);
      else {
        add(rows[1]);
        await waitFor(() => watcher.output().includes(`NEW ${rows[1].id}`), { what: 'the later click' });
      }
    } finally { watcher.child.kill(); await watcher.exited; await server.close(); }
  }
});
