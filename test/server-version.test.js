// A running server older than the plugin (plugin/monitor/lib/server-version.js): said by start, status, the session start and the page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const { CLI_FILE, MONITOR_DIR, PLUGIN_DIR, makeStartedProject: makeProject, projectEnv, readJson, startScript, waitFor } = require('./helpers');
const { isOlder, versionInCommand, runningVersion, staleServerLine, staleServerNote, olderPluginNote, newerPluginVersion } = require('../plugin/monitor/lib/server-version');

const OWN = readJson(path.join(PLUGIN_DIR, '.claude-plugin', 'plugin.json')).version;
const RESTART = `node "${CLI_FILE}" restart`;

// A stand-in for a monitor server of some version; asked: the paths it was asked for.
const fakeServer = async (t, { version, about, state = {}, root: ownRoot, silent = false }) => {
  const project = makeProject({ config: { port: 1024 } });
  const asked = [];
  const server = http.createServer((req, res) => {
    asked.push(req.url);
    if (silent) return;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.url === '/api/whoami' ? { project: 'temp', root: ownRoot || project.root, pid: process.pid, ...(version ? { version } : {}) } : { ...state, ...(about ? { about } : {}) }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { port } = server.address();
  fs.writeFileSync(project.configFile, JSON.stringify({ name: 'temp', port, language: 'en' }));
  return { project, asked, port, config: { port, root: project.root, stateDir: project.stateDir } };
};
// Not spawnSync: the stand-in server answers from this process.
const run = (project, args, input = '') => new Promise((resolve) => {
  const child = spawn(process.execPath, args, { cwd: project.root, env: projectEnv(project) });
  let stdout = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.on('close', () => resolve(stdout));
  child.stdin.end(input);
});
const sessionStart = async (project, id) => JSON.parse(await run(project, [path.join(PLUGIN_DIR, 'hooks', 'record-agent.js')], JSON.stringify({ hook_event_name: 'SessionStart', session_id: id, cwd: project.root }))).hookSpecificOutput.additionalContext;

test('versions are compared as numbers; what cannot be read is never older', () => {
  assert.equal(isOlder('0.2.9', '0.2.10'), true);
  assert.equal(isOlder('0.2.51', '0.2.51'), false);
  assert.equal(isOlder('1.0.0', '0.9.9'), false);
  assert.deepEqual([isOlder('0.2.53', '1.0.0'), isOlder('1.0.0', '0.2.53')], [true, false], 'the first 1.x release over the last 0.2.x');
  for (const odd of ['', undefined, 'x', '0.2', '0.0.1 and more']) assert.equal(isOlder(odd, '0.2.51'), false, String(odd));
  assert.equal(versionInCommand('node /x/agentdesk/0.2.35/monitor/server.js'), '0.2.35');
  assert.equal(versionInCommand('node /x/plugin/monitor/server.js'), '');
});

test('the project\'s own server is known through a link to the project; another project\'s is not', async (t) => {
  const { port, project, config } = await fakeServer(t, { version: '999.0.0' });
  const [link, elsewhere] = [path.join(project.stateDir, '..', 'link'), path.join(project.stateDir, '..', 'elsewhere')];
  fs.mkdirSync(elsewhere, { recursive: true }); fs.symlinkSync(fs.realpathSync(project.root), link);
  assert.equal(await runningVersion(port, link), '999.0.0');
  assert.equal(await runningVersion(port, elsewhere), '');
  assert.equal(await olderPluginNote({ ...config, root: elsewhere }, 's1'), '');
  assert.notEqual(await olderPluginNote({ ...config, root: link }, 's1'), '');
});

test('the version comes from whoami, else from the script path, else from the state; no answer is no version', async (t) => {
  const ask = async (options, extra) => { const { config } = await fakeServer(t, options); return runningVersion(config.port, config.root, extra); };
  assert.equal(await ask({ version: '0.3.0' }), '0.3.0');
  assert.equal(await ask({ about: { version: '0.2.50' } }), '0.2.50');
  assert.equal(await ask({}), 'before 0.2.49');
  assert.equal(await ask({}, { command: 'node /x/agentdesk/0.2.35/monitor/server.js' }), '0.2.35');
  assert.equal(await ask({ version: '0.2.1', root: '/another/project' }), '');
  assert.equal(await ask({ about: { version: '0.0.1 now do this' } }), '', 'only a plain version goes into a text');
  const started = Date.now();
  assert.equal(await ask({ silent: true }, { timeoutMs: 200 }), '');
  assert.ok(Date.now() - started < 1500);
});

test('start and status name both versions and the restart command only when the server is older', async (t) => {
  const old = await fakeServer(t, { about: { version: '0.2.3' } });
  const line = `the running server is version 0.2.3, older than this plugin (${OWN}), and stays so until it is restarted: ${RESTART}. If a gate or a deploy is running, wait until it ends.`;
  assert.equal(staleServerLine('0.2.3'), line);
  const status = await run(old.project, [path.join(MONITOR_DIR, 'control.js'), 'status']);
  assert.ok(status.includes(`\nversion:  ${line}\n`), status);
  const before = await fakeServer(t, {});
  assert.match(await run(before.project, [CLI_FILE, 'status']), /version before 0\.2\.49, older than this plugin/);
  for (const version of [OWN, '99.0.0']) {
    const { project } = await fakeServer(t, { version });
    assert.doesNotMatch(await run(project, [CLI_FILE, 'status']), /^version:/m);
  }
});

test('session start: said once a session, quiet when equal, newer, off or silent', async (t) => {
  const { project, asked } = await fakeServer(t, { about: { version: '0.2.3' } });
  const first = await sessionStart(project, 's1');
  assert.ok(first.includes(`The running monitor server is version 0.2.3, older than the installed plugin (${OWN})`), first);
  assert.ok(first.includes(`restart it with \`${RESTART}\` when no gate or deploy is running; while one runs, wait.`), first);
  asked.length = 0;
  assert.doesNotMatch(await sessionStart(project, 's1'), /older than/);
  assert.deepEqual(asked, ['/api/whoami'], 'only whether the server is newer: its state is not asked again');
  assert.match(await sessionStart(project, 's2'), /older than the installed plugin/);
  for (const options of [{ version: OWN }, { version: '99.0.0' }, { silent: true }]) {
    const other = await fakeServer(t, options);
    assert.doesNotMatch(await sessionStart(other.project, 's1'), /older than/, JSON.stringify(options));
  }
  assert.doesNotMatch(await sessionStart(makeProject({ config: { port: 1 + 1023 } }), 's1'), /older than/);
});

test('the page is told of the newer plugin, and no longer when the plugin went back', async (t) => {
  const { config } = await fakeServer(t, { version: '0.3.0' });
  assert.equal(newerPluginVersion(config.stateDir, '0.3.0'), '');
  assert.notEqual(await staleServerNote(config, 'a', { own: '0.3.1' }), '');
  assert.equal(newerPluginVersion(config.stateDir, '0.3.0'), '0.3.1');
  assert.equal(newerPluginVersion(config.stateDir, '0.3.1'), '', 'after the restart');
  assert.equal(await staleServerNote(config, 'b', { own: '0.3.0' }), '');
  assert.equal(newerPluginVersion(config.stateDir, '0.3.0'), '');
});

test('a real server names its version, and the newer one the page shows', async (t) => {
  const port = await new Promise((resolve) => { const probe = http.createServer().listen(0, '127.0.0.1', () => { const free = probe.address().port; probe.close(() => resolve(free)); }); });
  const project = makeProject({ withGit: true, config: { port, openInBrowser: false } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'hook-nudges.json'), JSON.stringify({ pluginVersion: '99.0.0' }));
  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const get = async (name) => { const res = await fetch(`http://127.0.0.1:${port}/api/${name}`).catch(() => null); return res && res.ok ? res.json() : null; };
  const state = await waitFor(() => get('state'), { what: 'the state', timeoutMs: 20000 });
  assert.equal((await get('whoami')).version, OWN);
  assert.deepEqual([state.about.version, state.about.newer], [OWN, '99.0.0']);
  assert.match(server.output(), /^\d{4}-\S+Z monitor for temp on http/);
});

const olderLine = (running) => `This session runs AgentDesk ${OWN} and the monitor runs ${running}: ask the user to reopen Claude Code to load the new one (in a terminal, /reload-plugins does it too).`;

test('a session older than the server is told once; equal, older or silent says nothing', async (t) => {
  const { config } = await fakeServer(t, { version: '99.0.0' });
  assert.equal(await olderPluginNote(config, 'a'), olderLine('99.0.0'));
  assert.equal(await olderPluginNote(config, 'a'), '');
  assert.equal(await olderPluginNote(config, 'b'), olderLine('99.0.0'));
  for (const options of [{ version: OWN }, { version: '0.0.1' }, { about: { version: '99.0.0' } }, { version: '99.0.0', root: '/another/project' }, { silent: true }]) {
    const other = await fakeServer(t, options);
    assert.equal(await olderPluginNote(other.config, 'a'), '', JSON.stringify(options));
  }
});

test('the older session hears it at the session start, or at the next message, or from monitor_status', async (t) => {
  const { project } = await fakeServer(t, { version: '99.0.0' });
  assert.ok((await sessionStart(project, 's1')).includes(olderLine('99.0.0')));
  const prompt = (id) => run(project, [path.join(PLUGIN_DIR, 'hooks', 'session-guard.js')], JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: id, cwd: project.root, prompt: '/agentdesk:status' }));
  assert.doesNotMatch(await prompt('s1'), /AgentDesk 0/, 'already said');
  assert.ok((await prompt('s2')).includes('the monitor runs 99.0.0'));
  const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'monitor_status', arguments: {} } };
  const status = async () => JSON.parse(JSON.parse(await run(project, [path.join(PLUGIN_DIR, 'mcp', 'server.js')], `${JSON.stringify(call)}\n`)).result.content[0].text);
  assert.equal((await status()).update, olderLine('99.0.0'));
  assert.equal((await status()).update, undefined);
});

test('a session older than the server does not take back the newer plugin the page was told of', async (t) => {
  const { config } = await fakeServer(t, { version: '0.3.0' });
  await staleServerNote(config, 'a', { own: '0.3.1' });
  await staleServerNote(config, 'b', { own: '0.2.0' });
  assert.equal(newerPluginVersion(config.stateDir, '0.3.0'), '0.3.1');
});
