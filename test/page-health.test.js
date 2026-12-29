// A server whose page no longer loads (plugin/monitor/lib/page-health.js): said by status, start and the prompt hook, and replaced by
// start when no gate or deploy runs. A plugin update is played by a copy of the plugin whose folder is renamed away.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { CLI_FILE, PLUGIN_DIR, git, tmpDir, makeProject, runScript, readJson, waitFor, freshPort } = require('./helpers');
const { inspectPids } = require('../plugin/monitor/lib/file-lock');
const gateLock = require('../plugin/monitor/lib/gate-lock');
const health = require('../plugin/monitor/lib/health');
const { codeDirInCommand } = require('../plugin/monitor/lib/page-health');

const psWorks = inspectPids([process.pid]).has(process.pid);
const skip = !psWorks && 'ps is blocked here (sandbox)';
const newProject = async () => makeProject({ withGit: true, config: { port: freshPort(), language: 'en', net: false, openInBrowser: false, janitor: { enabled: false } } });
const serverPid = (project) => readJson(path.join(project.stateDir, 'run', 'server.json')).pid;
const run = (project, command, options) => runScript(project, CLI_FILE, [command], options);
// A server started from a copy of the plugin, whose folder is then moved away, as after an update.
const startThenUpdate = (project) => {
  const holder = tmpDir('agentdesk-old plugin-');
  fs.cpSync(PLUGIN_DIR, path.join(holder, '1.0.0'), { recursive: true });
  const started = runScript(project, path.join(holder, '1.0.0', 'cli', 'agentdesk.js'), ['start']);
  assert.equal(started.status, 0, started.stderr);
  fs.renameSync(path.join(holder, '1.0.0'), path.join(holder, 'gone'));
};
const prompt = (project, session) => runScript(project, path.join(PLUGIN_DIR, 'hooks', 'session-guard.js'), [], { input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: session, cwd: project.root, prompt: 'hello' }) }).stdout;

test('the code folder of an older server is read from its command line, spaces and all', () => {
  assert.equal(codeDirInCommand('/usr/local/bin/node --x=/a/b /Users/a b/cache/1.8.1/monitor/server.js'), '/Users/a b/cache/1.8.1/monitor');
  assert.equal(codeDirInCommand('"C:\\node.exe" C:\\cache\\1.8.1\\monitor\\server.js'), 'C:\\cache\\1.8.1\\monitor');
  assert.equal(codeDirInCommand('node /x/cli/agentdesk.js serve'), '');
  assert.equal(codeDirInCommand(undefined), '');
});

test('a healthy server: status and start say nothing new, and start leaves it', { skip }, async () => {
  const project = await newProject();
  try {
    assert.equal(run(project, 'start').status, 0);
    const pid = serverPid(project);
    const status = run(project, 'status');
    assert.equal(status.status, 0);
    assert.ok(status.stdout.includes(`\nserver:   running (pid ${pid})\n`), status.stdout);
    assert.ok(run(project, 'start').stdout.includes(`server already running (pid ${pid})\n`));
    assert.equal(serverPid(project), pid);
    assert.doesNotMatch(prompt(project, 's1'), /monitor server runs, but/);
  } finally { run(project, 'stop'); }
});

test('the code folder gone: status says it without changing anything, the hook says it once, start restarts', { skip }, async () => {
  const project = await newProject();
  try {
    startThenUpdate(project);
    const pid = serverPid(project);
    const status = run(project, 'status');
    assert.equal(status.status, 1, status.stdout);
    assert.ok(status.stdout.includes(`server:   running (pid ${pid}), but the page does not answer: GET / -> 500\n          its code folder is gone (the plugin was updated). Run /agentdesk:start\n`), status.stdout);
    assert.equal(serverPid(project), pid);
    assert.match(prompt(project, 's1'), /GET \/ -> 500; its code folder is gone \(the plugin was updated\)\. Tell the owner, and run \/agentdesk:start/);
    assert.doesNotMatch(prompt(project, 's1'), /code folder is gone/);
    const start = run(project, 'start');
    assert.equal(start.status, 0, start.stderr);
    assert.match(start.stdout, /its code folder is gone \(the plugin was updated\): restarting\nserver: stopped/);
    assert.notEqual(serverPid(project), pid);
    assert.match(run(project, 'status').stdout, /\nserver:   running \(pid \d+\)\n/);
  } finally { run(project, 'stop'); }
});

test('a page that answers 500 is said and replaced; not while a gate or a deploy runs', { skip }, async () => {
  const project = await newProject();
  const gate = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const agents = path.join(project.stateDir, 'agents.json');
  try {
    // a page file that is not there: GET / answers 500
    assert.match(run(project, 'start', { env: { MONITOR_INDEX: 'no-such-page.html' } }).stdout, /warning: the page does not answer: GET \/ -> 500/);
    const pid = serverPid(project);
    const status = run(project, 'status');
    assert.match(status.stdout, /but the page does not answer: GET \/ -> 500\n          Run \/agentdesk:start to restart it; if it stays so, see /);
    assert.doesNotMatch(status.stdout, /code folder/);

    assert.equal(gateLock.acquire('id-TASK-7', { dir: path.join(project.stateDir, 'locks'), pid: gate.pid, info: { task: 'TASK-7', target: project.root } }).ok, true);
    const held = run(project, 'start');
    assert.equal(held.status, 1);
    assert.match(held.stdout, new RegExp(`not restarted: a gate is running \\(TASK-7, pid ${gate.pid}\\)`));
    assert.equal(serverPid(project), pid);
    const closed = new Promise((resolve) => gate.once('close', resolve));
    gate.kill('SIGKILL');
    await closed;

    fs.writeFileSync(agents, JSON.stringify({ 'deploy-abc1234': { id: 'deploy-abc1234', status: 'working', startedAt: new Date().toISOString() } }));
    assert.match(run(project, 'start').stdout, /not restarted: a deploy is running \(deploy-abc1234\)/);
    assert.equal(serverPid(project), pid);

    fs.writeFileSync(agents, '{}');
    assert.match(run(project, 'start').stdout, /GET \/ -> 500: restarting\n/);
    assert.notEqual(serverPid(project), pid);
  } finally { gate.kill('SIGKILL'); run(project, 'stop'); }
});

test('from a git worktree start does not restart a broken server, unless told to', { skip }, async () => {
  const project = await newProject();
  const worktree = path.join(path.dirname(project.root), 'wt');
  git(project.root, 'worktree', 'add', '-q', '-b', 'task/x', worktree);
  try {
    run(project, 'start', { env: { MONITOR_INDEX: 'no-such-page.html' } });
    const pid = serverPid(project);
    const refused = run(project, 'start', { cwd: worktree });
    assert.equal(refused.status, 1, refused.stderr);
    assert.match(refused.stdout, /not restarted: .*is a git worktree, and this would restart the monitor of its main folder/);
    assert.equal(serverPid(project), pid);
    assert.match(runScript(project, CLI_FILE, ['start', '--from-worktree'], { cwd: worktree }).stdout, /GET \/ -> 500: restarting\n/);
    assert.notEqual(serverPid(project), pid);
  } finally { run(project, 'stop'); }
});

test('the health list: a gone code folder is the one thing said, red, with a feed line', () => {
  const found = health.checkAll({ codeGone: true, now: 0 });
  assert.deepEqual(found.map(({ kind, level }) => [kind, level]), [['codeGone', 'bad']]);
  assert.match(health.feedLineOf(found[0], 'ar').text, /\/agentdesk:start/);
  assert.match(health.feedLineOf(found[0], 'en').text, /deleted by a plugin update/);
});
