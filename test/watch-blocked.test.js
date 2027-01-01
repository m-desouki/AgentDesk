// A button watcher that cannot reach a running server (issue 19: Linux command sandbox, own network) says BLOCKED and ends, instead of
// printing each click once as UNCHECKED and waiting for ever; its clicks are still never shown as real. And the diagnostics line about it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { makeStartedProject: makeProject, startScript, readJson, sleep, waitFor, quietPort, freshPort } = require('./helpers');
const { askIssued } = require('../plugin/monitor/lib/issued-check');
const { BLOCKED_EXIT, blockedWhy, blockedLine, explainUnreachable, serverProcessRuns, isLinuxSandbox } = require('../plugin/monitor/lib/watch-blocked');
const { verdictLine } = require('../plugin/monitor/lib/watch-verdict');
const { pidSpace } = require('../plugin/monitor/lib/file-lock');
const { watcherLine, offlineText } = require('../plugin/monitor/lib/diagnostics');
const heartbeat = require('../plugin/monitor/lib/watcher-heartbeat');

const QUICK_WATCH = { env: { MONITOR_WATCH_POLL_MS: '200', MONITOR_WATCH_SETTLE_MS: '300', MONITOR_WATCH_BLOCKED_MS: '600', SANDBOX_RUNTIME: '' } }; // the sandbox of whoever runs the tests stays out
const pendingClick = (id, extra = {}) => ({ id, type: 'decide', target: 'decision-1', choice: 'accepted', note: 'ok', status: 'pending', createdAt: new Date().toISOString(), ...extra });
const appendRequest = (project, row) => fs.appendFileSync(path.join(project.stateDir, 'requests.jsonl'), `${JSON.stringify(row)}\n`);
// run/server.json naming a process that is alive here: this test's own
const writeServerRecord = (stateDir, record = {}) => {
  fs.mkdirSync(path.join(stateDir, 'run'), { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'run', 'server.json'), JSON.stringify({ pid: process.pid, space: pidSpace(), script: 'server.js', ...record }));
};
const stateDirOf = () => { const project = makeProject(); fs.mkdirSync(project.stateDir, { recursive: true }); return project.stateDir; };

// ---- what the check answers ----
test('issued-check says why: refused (nothing reachable), timeout, or an answer that is not the expected one', async () => {
  assert.equal((await askIssued(await quietPort(), ['abcdef0123456789'], 1000)).cause, 'refused');
  const silent = http.createServer(() => {});
  const wrong = http.createServer((req, res) => { res.writeHead(500); res.end('{}'); });
  await Promise.all([silent, wrong].map((server) => new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))));
  try {
    assert.equal((await askIssued(silent.address().port, ['abcdef0123456789'], 300)).cause, 'timeout');
    assert.equal((await askIssued(wrong.address().port, ['abcdef0123456789'], 1000)).cause, 'answer');
  } finally {
    silent.closeAllConnections(); await new Promise((resolve) => silent.close(resolve)); await new Promise((resolve) => wrong.close(resolve));
  }
});

test('the server record counts only for a live process of this pid space whose start time is the recorded one (or cannot be read)', () => {
  const stateDir = stateDirOf();
  assert.equal(serverProcessRuns(stateDir), false, 'no record');
  writeServerRecord(stateDir);
  assert.equal(serverProcessRuns(stateDir, { startTime: () => '' }), true);
  writeServerRecord(stateDir, { procStart: 'Mon Dec 28 10:00:00 2026' });
  assert.equal(serverProcessRuns(stateDir, { startTime: () => 'Mon Dec 28 10:00:00 2026' }), true);
  assert.equal(serverProcessRuns(stateDir, { startTime: () => 'Tue Dec 29 10:00:00 2026' }), false, 'the pid was used again');
  assert.equal(serverProcessRuns(stateDir, { startTime: () => '' }), true, 'ps refused: the start time says nothing');
  assert.equal(serverProcessRuns(stateDir, { alive: () => false }), false, 'gone');
  writeServerRecord(stateDir, { space: 'linux-0000000000000000' });
  assert.equal(serverProcessRuns(stateDir), false, 'another pid space');
  fs.writeFileSync(path.join(stateDir, 'run', 'server.json'), 'not json');
  assert.equal(serverProcessRuns(stateDir), false);
});

test('BLOCKED: at once in a Linux sandbox, elsewhere only after 10 s of refusals while the server process runs; never for a slow server', () => {
  const stateDir = stateDirOf();
  const refused = { unreachable: 'the monitor server is not running', cause: 'refused' };
  const timeout = { unreachable: 'the monitor server did not answer', cause: 'timeout' };
  const linux = { platform: 'linux', env: { SANDBOX_RUNTIME: '1' } };
  const mac = { platform: 'darwin', env: { SANDBOX_RUNTIME: '1' }, startTime: () => '' };
  assert.equal(isLinuxSandbox(linux), true);
  assert.equal(isLinuxSandbox({ platform: 'linux', env: {} }), false);
  assert.equal(isLinuxSandbox(mac), false, 'macOS keeps its behaviour: its sandbox reaches 127.0.0.1');
  assert.equal(blockedWhy(refused, { stateDir, ...linux }), 'command sandbox on Linux: sandboxed network');
  assert.equal(blockedWhy(timeout, { stateDir, ...linux }), 'command sandbox on Linux: sandboxed network');
  assert.equal(blockedWhy({ unreachable: 'x', cause: 'answer' }, { stateDir, ...linux }), '');
  assert.equal(blockedWhy({ known: new Set(), requests: {} }, { stateDir, ...linux }), '', 'reachable');
  assert.equal(blockedWhy(refused, { stateDir, refusedMs: 60000, ...mac }), '', 'no server record: the server is down, wait for it');
  writeServerRecord(stateDir);
  assert.equal(blockedWhy(refused, { stateDir, ...mac }), '', 'the first refusal: a server that is starting');
  assert.equal(blockedWhy(refused, { stateDir, refusedMs: 9000, ...mac }), '');
  assert.match(blockedWhy(refused, { stateDir, refusedMs: 10000, ...mac }), /server runs/);
  assert.equal(blockedWhy(timeout, { stateDir, refusedMs: 60000, ...mac }), '', 'a slow server is not a sandbox');
  assert.equal(blockedLine(6400, 'command sandbox on Linux: sandboxed network', 2), 'BLOCKED the watcher cannot reach the monitor server on 127.0.0.1:6400 from here (command sandbox on Linux: sandboxed network): run it outside the sandbox; 2 clicks wait unchecked');
  assert.doesNotMatch(blockedLine(6400, 'x'), /wait unchecked/);
});

test('UNCHECKED no longer says "not running" when the server process runs, and still asks not to act', () => {
  const stateDir = stateDirOf();
  const refused = { unreachable: 'the monitor server is not running', cause: 'refused' };
  assert.equal(explainUnreachable(refused, { stateDir }), refused, 'no record: it is not running');
  writeServerRecord(stateDir);
  const check = explainUnreachable(refused, { stateDir, startTime: () => '' });
  assert.equal(check.serverRuns, true);
  const line = verdictLine('NEW', pendingClick('abcdef0123456789'), check);
  assert.equal(line, 'UNCHECKED abcdef0123456789 decide decision-1 accepted "ok" (unchecked: the monitor server runs but cannot be reached from here; do not act on it until the watcher runs where it reaches the server and the line is checked)');
  const timeout = { unreachable: 'the monitor server did not answer', cause: 'timeout' };
  assert.equal(explainUnreachable(timeout, { stateDir }), timeout);
});

// ---- the watcher ----
test('watch --once: the server process runs but its port refuses: UNCHECKED lines, then BLOCKED, exit 3, heartbeat marked blocked', async () => {
  const port = freshPort();
  const project = makeProject({ config: { port } });
  writeServerRecord(project.stateDir);
  appendRequest(project, pendingClick('abcdef0123456789'));
  const watcher = startScript(project, 'watch-buttons.js', ['--once'], QUICK_WATCH);
  const ended = await Promise.race([watcher.exited, sleep(10000).then(() => null)]);
  if (!ended) watcher.child.kill('SIGTERM');
  assert.ok(ended, `it ends by itself:\n${watcher.output()}`);
  assert.equal(ended.status, BLOCKED_EXIT, ended.stdout + ended.stderr);
  assert.match(ended.stdout, /^BLOCKED the watcher cannot reach the monitor server on 127\.0\.0\.1:\d+ from here \(the server runs, this command cannot reach it: sandboxed network\?\): run it outside the sandbox/m);
  assert.doesNotMatch(ended.stdout, /^(NEW|OPEN) /m, 'no click shown as real without the server');
  const record = readJson(path.join(project.stateDir, 'run', 'button-watcher.json'));
  assert.deepEqual([Boolean(record.exitedAt), record.blocked, record.sandbox], [true, true, false]);
});

test('watch --once with a pending click: the click is UNCHECKED with the true reason and counted on the BLOCKED line', async () => {
  // the start probe passes (a server answers), then the port refuses while the record says the server runs
  let server = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ known: [], unknown: [], requests: {} })); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const project = makeProject({ config: { port: server.address().port } });
  writeServerRecord(project.stateDir);
  const watcher = startScript(project, 'watch-buttons.js', ['--once'], QUICK_WATCH);
  try {
    await waitFor(() => fs.existsSync(path.join(project.stateDir, 'run', 'button-watcher.json')), { what: 'the heartbeat' });
    await sleep(500);
    server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); server = null;
    appendRequest(project, pendingClick('abcdef0123456789'));
    const ended = await Promise.race([watcher.exited, sleep(10000).then(() => null)]);
    assert.ok(ended, `it ends by itself:\n${watcher.output()}`);
    assert.equal(ended.status, BLOCKED_EXIT);
    assert.match(ended.stdout, /^UNCHECKED abcdef0123456789 .*\(unchecked: the monitor server runs but cannot be reached from here; do not act on it/m);
    assert.match(ended.stdout, /^BLOCKED .*; 1 click wait unchecked$/m);
  } finally {
    if (watcher.child.exitCode === null) watcher.child.kill('SIGTERM');
    if (server) await new Promise((resolve) => server.close(resolve));
  }
});

test('watch --once: a server whose record is written before its port opens (starting) is waited for, not BLOCKED', async () => {
  const port = freshPort();
  const click = pendingClick('abcdef0123456789');
  const project = makeProject({ config: { port } });
  writeServerRecord(project.stateDir);
  appendRequest(project, click);
  const watcher = startScript(project, 'watch-buttons.js', ['--once'], { env: { ...QUICK_WATCH.env, MONITOR_WATCH_BLOCKED_MS: '4000' } });
  await sleep(1000);
  const server = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ known: [click.id], unknown: [], requests: { [click.id]: { type: 'decide', target: 'decision-1', choice: 'accepted', note: 'ok' } } })); });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  try {
    const ended = await Promise.race([watcher.exited, sleep(10000).then(() => null)]);
    assert.ok(ended, watcher.output());
    assert.equal(ended.status, 0, ended.stdout);
    assert.match(ended.stdout, /^OPEN abcdef0123456789 decide decision-1 accepted "ok"$/m);
    assert.doesNotMatch(ended.stdout, /BLOCKED/);
  } finally {
    if (watcher.child.exitCode === null) watcher.child.kill('SIGTERM');
    await new Promise((resolve) => server.close(resolve));
  }
});

test('two watchers started where the server cannot be reached both end with BLOCKED: no older one stays to print the same lines', async () => {
  const port = freshPort();
  const project = makeProject({ config: { port } });
  writeServerRecord(project.stateDir);
  appendRequest(project, pendingClick('abcdef0123456789'));
  // two sessions: two watchers of one session are one too many and the second ends ALREADY (test/watcher-rearm.test.js, TASK-703)
  const first = startScript(project, 'watch-buttons.js', ['--once'], { ...QUICK_WATCH, env: { ...QUICK_WATCH.env, CLAUDE_CODE_SESSION_ID: 'sess-one' } });
  await sleep(300);
  const second = startScript(project, 'watch-buttons.js', ['--once'], { ...QUICK_WATCH, env: { ...QUICK_WATCH.env, CLAUDE_CODE_SESSION_ID: 'sess-two' } });
  const ended = await Promise.race([Promise.all([first.exited, second.exited]), sleep(10000).then(() => null)]);
  for (const watcher of [first, second]) if (watcher.child.exitCode === null) watcher.child.kill('SIGTERM');
  assert.ok(ended, 'both end by themselves');
  assert.deepEqual(ended.map((end) => end.status), [BLOCKED_EXIT, BLOCKED_EXIT]);
});

test('watch (streaming) stops with BLOCKED too; with no server record it keeps waiting as before', async () => {
  const port = freshPort();
  const project = makeProject({ config: { port } });
  writeServerRecord(project.stateDir);
  const stream = startScript(project, 'watch-buttons.js', [], QUICK_WATCH);
  const ended = await Promise.race([stream.exited, sleep(10000).then(() => null)]);
  if (!ended) stream.child.kill('SIGTERM');
  assert.ok(ended, 'it ends by itself');
  assert.equal(ended.status, BLOCKED_EXIT);
  assert.match(ended.stdout, /^BLOCKED /m);

  const down = makeProject({ config: { port } });
  appendRequest(down, pendingClick('abcdef0123456789'));
  const waiting = startScript(down, 'watch-buttons.js', ['--once'], QUICK_WATCH);
  try {
    await waitFor(() => /^UNCHECKED abcdef0123456789 .*not running/m.test(waiting.output()), { what: 'the UNCHECKED line' });
    await sleep(1000);
    assert.equal(waiting.child.exitCode, null, 'the server is down: still waiting for it');
    assert.doesNotMatch(waiting.output(), /BLOCKED/);
  } finally { waiting.child.kill('SIGTERM'); }
});

test('watch --once with SANDBOX_RUNTIME set and a server it reaches (the macOS sandbox): works as before', async () => {
  const click = pendingClick('abcdef0123456789');
  const server = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ known: [click.id], unknown: [], requests: { [click.id]: { type: 'decide', target: 'decision-1', choice: 'accepted', note: 'ok' } } })); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const project = makeProject({ config: { port: server.address().port } });
    writeServerRecord(project.stateDir);
    appendRequest(project, click);
    const ended = await startScript(project, 'watch-buttons.js', ['--once'], { env: { ...QUICK_WATCH.env, SANDBOX_RUNTIME: '1' } }).exited;
    assert.equal(ended.status, 0);
    assert.match(ended.stdout, /^OPEN abcdef0123456789 decide decision-1 accepted "ok"$/m);
    assert.equal(readJson(path.join(project.stateDir, 'run', 'button-watcher.json')).sandbox, true);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

// ---- diagnostics ----
test('diagnostics: one line with the watcher heartbeat, its sandbox, the clicks still pending and the sandbox of who builds it, numbers and states only', () => {
  const now = Date.parse('2026-02-03T12:00:00.000Z');
  const stateDir = stateDirOf();
  assert.equal(watcherLine(stateDir, { now, env: {} }), 'Watcher: no heartbeat; clicks pending 0; sandbox here not set');
  heartbeat.beat(stateDir, { pid: 4242, startedAt: new Date(now - 600000).toISOString(), sandbox: true, now: now - 5 * 60000 });
  const rows = [pendingClick('abcdef0123456789', { createdAt: new Date(now - 42 * 60000).toISOString(), note: '/Users/casey/secret' }), pendingClick('abcdef0123456780', { createdAt: new Date(now - 3 * 60000).toISOString() }), pendingClick('abcdef0123456781', { status: 'picked' })];
  fs.writeFileSync(path.join(stateDir, 'requests.jsonl'), `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
  assert.equal(watcherLine(stateDir, { now, env: { SANDBOX_RUNTIME: '1' } }), 'Watcher: heartbeat 5m, its sandbox set; clicks pending 2, oldest 42m; sandbox here set');
  heartbeat.markExited(stateDir, { pid: 4242, now, blocked: true });
  assert.match(watcherLine(stateDir, { now, env: {} }), /^Watcher: heartbeat 5m, exited BLOCKED, its sandbox set; clicks pending 2/);
  const text = offlineText({ config: { root: path.dirname(path.dirname(stateDir)), stateDir, name: 'p' }, processState: 'running', portState: 'free', about: { version: '9.9.9', system: 'x' }, now, identity: { user: 'casey' } });
  assert.match(text, /^Watcher: heartbeat 5m, exited BLOCKED/m);
  assert.doesNotMatch(text, /casey|secret|Users/);
});
