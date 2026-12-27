// The programs that hold the Console key: no signal opens their debugger, and while one is open they take no key (lib/no-debugger.js).
// Stand-in programs and a made-up key only; every debugger here listens on a free port of its own.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const inspector = require('inspector');
const path = require('path');
const { spawnSync, spawn } = require('child_process');
const { makeProject, startScript, runScript, waitFor, tmpDir, pageCookie, sleep, projectEnv, quietPort, readJson, MONITOR_DIR } = require('./helpers');
const { makeTools } = require('./support/credit-tools');
const { inspectPids } = require('../plugin/monitor/lib/file-lock');
const { NO_DEBUGGER, debuggerOpen } = require('../plugin/monitor/lib/no-debugger');
const { createConsoleKey } = require('../plugin/monitor/lib/console-key');
const { createCreditService } = require('../plugin/monitor/lib/credit-service');
const { waitForKey, waitingMonitors, giveKey } = require('../plugin/monitor/lib/key-hand-over');

const KEY = `sk-ant-api03-${'Fake_Key-0123456789abcdef'.repeat(3)}`;
const OWN_PORT = '--inspect-port=127.0.0.1:0';
const isWindows = process.platform === 'win32' && 'there is no such signal on Windows';
const noStandIns = process.platform === 'win32' && 'starts stand-ins for programs that have no .exe';
const psWorks = inspectPids([process.pid]).size > 0;
const homeEnv = () => ({ AGENTDESK_HOME: path.join(tmpDir('no-debugger-'), 'desk') });
const macKey = (tools, env, root = tmpDir()) => createConsoleKey({ root, env, platform: 'darwin', programs: tools.mac });
const openDebugger = (t) => { inspector.open(0, '127.0.0.1'); t.after(() => inspector.close()); };
const reads = (tools) => tools.calls('security').filter(({ args }) => args.includes('-w')).length;

const startServer = async (t, env = {}) => {
  const project = makeProject({ withGit: true, config: { port: await quietPort() } });
  const { port } = readJson(project.configFile);
  const server = startScript(project, 'server.js', [], { env: { ...homeEnv(), ...env } });
  t.after(async () => { server.child.kill('SIGKILL'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  const answers = () => fetch(`${base}/api/state`).then(({ status }) => status === 200, () => false);
  await waitFor(answers, { what: 'the server' });
  return { ...server, base, answers };
};

test('the signal that opens the debugger of a Node.js program does nothing to the server, which goes on', { skip: isWindows }, async (t) => {
  // without our listener it does open: else this test would show nothing
  const plain = spawn(process.execPath, [OWN_PORT, '-e', 'console.log(1); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => plain.kill('SIGKILL'));
  let said = ''; plain.stderr.on('data', (chunk) => { said += chunk; });
  await new Promise((resolve) => { plain.stdout.once('data', resolve); });
  plain.kill('SIGUSR1');
  await waitFor(() => /Debugger listening/.test(said), { what: 'the debugger of a program without the listener' });

  const { child, answers, errors } = await startServer(t, { NODE_OPTIONS: OWN_PORT });
  for (let i = 0; i < 3; i += 1) { child.kill('SIGUSR1'); await sleep(200); }
  assert.deepEqual([await answers(), child.exitCode, child.signalCode, /Debugger/i.test(errors())], [true, null, null, false]);
});

test('start gives the server the option that turns the signal off, where this Node has one', { skip: !psWorks && 'ps is blocked here (sandbox)' }, async (t) => {
  const project = makeProject({ withGit: true, config: { port: await quietPort() } });
  t.after(() => runScript(project, 'control.js', ['stop']));
  const started = runScript(project, 'control.js', ['start']);
  assert.equal(started.status, 0, started.stderr + started.stdout);
  const { pid } = readJson(path.join(project.stateDir, 'run', 'server.json'));
  assert.equal(inspectPids([pid]).get(pid).command.includes('--disable-sigusr1'), process.allowedNodeEnvironmentFlags.has('--disable-sigusr1'));
  assert.match(runScript(project, 'control.js', ['status']).stdout, /server:\s+running/);
});

test('what counts as open: a debugger that listens, and an option that writes the memory to a file', () => {
  const lib = path.join(MONITOR_DIR, 'lib', 'no-debugger.js');
  const answer = (args, env = {}) => spawnSync(process.execPath, [...args, '-e', `console.log(require(${JSON.stringify(lib)}).debuggerOpen())`], { encoding: 'utf8', env: { ...process.env, ...env } }).stdout.trim();
  assert.equal(answer([]), 'false');
  assert.equal(answer(NO_DEBUGGER), 'false');
  assert.equal(answer([OWN_PORT]), 'false', 'a port alone opens nothing');
  assert.equal(answer(['--inspect=127.0.0.1:0']), 'true');
  assert.equal(answer([...NO_DEBUGGER], { NODE_OPTIONS: '--inspect=127.0.0.1:0' }), 'true');
  if (process.platform !== 'win32') assert.equal(answer([], { NODE_OPTIONS: '--heapsnapshot-signal=SIGUSR2' }), 'true'); // Windows has no such signal
});

test('while a debugger is open no key is asked for, read, saved or taken from a terminal', { skip: noStandIns }, async (t) => {
  const tools = makeTools(tmpDir()); const env = homeEnv(); const key = macKey(tools, env);
  await key.save(KEY);
  const wait = (id) => waitForKey({ id, project: 'Shop', usd: '$10', ms: 60000, env });
  const waiting = wait('aaaaaaaa');
  t.after(() => waiting.cancel());
  await waitFor(() => waitingMonitors(env).length === 1, { what: 'the question' });
  const before = tools.calls().length;
  assert.equal(debuggerOpen(), false);
  openDebugger(t);
  tools.plan({ typed: KEY });
  for (const work of [() => key.readAfterYes('?', 'Yes'), () => key.addFromDialog(), () => key.save(KEY)]) await assert.rejects(work(), { code: 'debugger' });
  assert.equal(tools.calls().length, before, 'no window, and the store was not touched');
  assert.throws(() => wait('bbbbbbbb'), { code: 'debugger' });
  await assert.rejects(giveKey(waitingMonitors(env)[0], KEY), { code: 'debugger' });
});

test('a debugger that opens while our window waits: the yes comes, the key is not read', { skip: noStandIns }, async (t) => {
  const tools = makeTools(tmpDir()); const key = macKey(tools, homeEnv());
  await key.save(KEY);
  tools.plan({ confirmMs: 700 });
  const answer = assert.rejects(key.readAfterYes('?', 'Yes'), { code: 'debugger' });
  await waitFor(() => tools.asked().length === 1, { what: 'the window' });
  openDebugger(t);
  await answer;
  assert.equal(reads(tools), 0);
});

test('a debugger that opens while the yes holds ends it and the runs, and the next yes says why', { skip: noStandIns }, async (t) => {
  const tools = makeTools(tmpDir()); const env = homeEnv(); const project = makeProject({ withGit: true }); const consoleKey = macKey(tools, env, project.root);
  const service = createCreditService({
    root: project.root, repo: project.root, stateDir: project.stateDir, worktreesDir: path.join(project.root, 'worktrees'), base: 'main', language: 'en', env, consoleKey, claude: tools.claude, extraEnv: { FAKE_PLAN: 'hang' }, lookMs: 100, reach: async () => 'yes',
    work: () => ({ parallel: false, agents: 2, paused: false }), findTasks: async () => ({ fit: ['TASK-1'], unlabelled: 0 }), post: () => {},
    readTask: async (id) => ({ id, title: 'Fix it', description: 'The total is wrong.', status: 'To Do', labels: ['credit-ok'] }),
  });
  t.after(() => service.close());
  const turnOn = async () => (await service.handle('setting', { enabled: true }, { hasCookie: true }))[1];
  await consoleKey.save(KEY);
  assert.equal((await turnOn()).isReady, true);
  await waitFor(async () => (await service.state()).runs[0]?.phase === 'working', { what: 'the run' });
  openDebugger(t);
  await waitFor(async () => { const { isReady, runs } = await service.state(); return !isReady && runs[0].phase === 'ended'; }, { what: 'the end of the yes and of the run' });
  assert.equal((await turnOn()).error, 'debugger');
  assert.equal(reads(tools), 1);
});

test('a server started with a debugger open answers the page why, and credit-key asks for nothing', { skip: isWindows }, async (t) => {
  const tools = makeTools(tmpDir());
  const preload = `--require ${path.join(__dirname, 'support', 'credit-tools.js')}`;
  const env = { NODE_OPTIONS: `${preload} --inspect=127.0.0.1:0`, CREDIT_TOOLS: JSON.stringify({ platform: 'darwin', programs: tools.mac, claude: tools.claude, fakePlan: 'done' }) };
  const { base } = await startServer(t, env);
  const post = async (name, body) => (await fetch(`${base}/api/credit/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'X-AgentDesk': '1', Cookie: await pageCookie(base) }, body: JSON.stringify(body) })).json();
  assert.equal((await post('key', { do: 'add' })).error, 'debugger');
  assert.equal(tools.asked().length + reads(tools), 0);
  if (spawnSync('python3', ['--version']).status !== 0) return; // no pseudo-terminal without it
  const project = makeProject();
  const typed = spawnSync('python3', [path.join(__dirname, 'support', 'terminal.py'), '[]', process.execPath, path.join(MONITOR_DIR, 'credit-key.js'), 'add'], { cwd: project.root, env: projectEnv(project, { ...homeEnv(), ...env }), encoding: 'utf8', timeout: 60000 });
  assert.match(typed.stdout, /A debugger is open/);
  assert.equal(typed.stdout.includes('Key: '), false);
});
