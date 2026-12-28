// The task board follows the live backlog files and flags a task whose merge is on main while its status is
// still open; `watch --once` waits for a batch of clicks, prints it and exits (run in the background, no time cap).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { CLI_FILE, PLUGIN_DIR, git, makeStartedProject: makeProject, projectEnv, runScript, startScript, readJson, sleep, waitFor, withCardFp, pageCookie } = require('./helpers');
const { mergedButOpen } = require('../plugin/monitor/lib/forgotten-status');

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const taskFile = (n, status) => `---\nid: TASK-${n}\ntitle: Work ${n}\nstatus: ${status}\ncreated_date: '2026-11-23 10:00'\nlabels: []\n---\n\nbody\n`;
const taskPath = (project, n) => path.join(project.root, 'backlog', 'tasks', `task-${n} - Work-${n}.md`);
const pendingClick = (id, extra = {}) => ({ id, type: 'decide', target: 'decision-1', choice: 'accepted', note: 'ok', status: 'pending', createdAt: new Date().toISOString(), ...extra });
const appendRequest = (project, row) => {
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.appendFileSync(path.join(project.stateDir, 'requests.jsonl'), `${JSON.stringify(row)}\n`);
};
// A watcher that looks every 200 ms and gathers a batch for 500 ms, not 2 s and 3 s: the waits below are longer than both.
const QUICK_WATCH = { env: { MONITOR_WATCH_POLL_MS: '200', MONITOR_WATCH_SETTLE_MS: '500' } };
const heartbeatFile = (project) => path.join(project.stateDir, 'run', 'button-watcher.json');
const guardSays = (project) => {
  const res = runScript(project, path.join(PLUGIN_DIR, 'hooks', 'session-guard.js'), [], { input: JSON.stringify({ session_id: 's1', cwd: project.root, hook_event_name: 'UserPromptSubmit' }), env: { CLAUDE_PROJECT_DIR: project.root } });
  return res.stdout.trim() ? JSON.parse(res.stdout).hookSpecificOutput.additionalContext : '';
};

test('mergedButOpen: only To Do / In Progress tasks with a merge on main, with the newest merge', () => {
  const merges = [
    { sha: 'aaaaaaa1111', date: '2026-11-23T12:00:00Z', backlogId: 'TASK-3' },
    { sha: 'bbbbbbb2222', date: '2026-11-22T12:00:00Z', backlogId: 'TASK-3' },
    { sha: 'ccccccc3333', date: '2026-11-21T12:00:00Z', backlogId: 'TASK-4' },
    { sha: 'ddddddd4444', date: '2026-11-21T12:00:00Z', backlogId: 'TASK-5' },
    { sha: 'eeeeeee5555', date: '2026-11-21T12:00:00Z', backlogId: '' },
  ];
  const tasks = [{ id: 'TASK-3', status: 'To Do' }, { id: 'TASK-4', status: 'In Progress' }, { id: 'TASK-5', status: 'Done' }, { id: 'TASK-6', status: 'To Do' }];
  assert.deepEqual([...mergedButOpen(tasks, merges)], [
    ['TASK-3', { commit: 'aaaaaaa', date: '2026-11-23T12:00:00Z' }],
    ['TASK-4', { commit: 'ccccccc', date: '2026-11-21T12:00:00Z' }],
  ]);
});

test('the board: a merged task still "To Do" is flagged, and a status edit shows on the very next /api/state', async (t) => {
  const port = await freePort();
  const project = makeProject({ withGit: true, config: { port }, files: {
    [path.join('backlog', 'tasks', 'task-7 - Work-7.md')]: taskFile(7, 'To Do'),
    [path.join('backlog', 'tasks', 'task-8 - Work-8.md')]: taskFile(8, 'To Do'),
    [path.join('backlog', 'decisions', 'decision-1 - Pick.md')]: '---\nid: decision-1\ntitle: Pick\ndate: \'2026-11-23\'\nstatus: proposed\n---\n\nbody\n',
  } });
  git(project.root, 'checkout', '-q', '-b', 'task-7');
  fs.writeFileSync(path.join(project.root, 'work.txt'), 'done\n');
  git(project.root, 'add', 'work.txt');
  git(project.root, 'commit', '-q', '-m', 'TASK-7: the work');
  git(project.root, 'checkout', '-q', 'main');
  git(project.root, 'merge', '-q', '--no-ff', 'task-7', '-m', 'Merge TASK-7: the work');
  const mergeSha = git(project.root, 'rev-parse', '--short=7', 'HEAD');

  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  const state = async () => (await fetch(`${base}/api/state`)).json();
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  const task = async (id) => (await state()).tasks.find((row) => row.id === id);

  await t.test('TASK-7 (merged, To Do) carries the warning; TASK-8 (not merged) does not', async () => {
    assert.deepEqual((await task('TASK-7')).mergedOnMain?.commit, mergeSha);
    assert.equal((await task('TASK-8')).mergedOnMain, undefined);
  });

  await t.test('the status set to Done is served at once, and the warning goes', async () => {
    await sleep(1200); // past the one-second reuse of the backlog fingerprint
    fs.writeFileSync(taskPath(project, 7), taskFile(7, 'Done'));
    const row = await task('TASK-7'); // no waiting: the request itself sees the changed file (the file watcher's 300 ms debounce has not run yet)
    assert.equal(row.status, 'Done');
    assert.equal(row.mergedOnMain, undefined);
  });

  await t.test('watch --once: a line the server did not write is printed but never ends the wait; a real click does', async () => {
    appendRequest(project, pendingClick('f0f0f0f0f0f0f0f0', { type: 'cancel_task', target: 'TASK-9' }));
    const watcher = startScript(project, 'watch-buttons.js', ['--once'], QUICK_WATCH);
    try {
      await waitFor(() => /^UNVERIFIED f0f0f0f0f0f0f0f0/m.test(watcher.output()), { what: 'the UNVERIFIED line' });
      await sleep(700);
      assert.equal(watcher.child.exitCode, null, 'still waiting');
      const res = await fetch(`${base}/api/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}`, 'X-AgentDesk': '1', Cookie: await pageCookie(base) }, body: JSON.stringify(await withCardFp(base, { type: 'decide', target: 'decision-1', choice: 'accepted' })) });
      assert.equal(res.status, 200);
      const ended = await watcher.exited;
      assert.equal(ended.status, 0);
      assert.match(ended.stdout, /^NEW [0-9a-f]+ decide decision-1 accepted/m);
    } finally { if (watcher.child.exitCode === null) watcher.child.kill('SIGTERM'); }
  });
});

// A stand-in for the monitor server's /api/requests/issued: it vouches for the rows it is given, exactly as written.
const fakeIssuer = async (rows) => {
  const http = require('http');
  const byId = new Map(rows.map((row) => [row.id, { type: row.type, target: row.target, choice: row.choice ?? null, note: row.note || '' }]));
  const server = http.createServer((req, res) => {
    const ids = (new URL(req.url, 'http://x').searchParams.get('ids') || '').split(',').filter(Boolean);
    const known = ids.filter((id) => byId.has(id));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ known, unknown: ids.filter((id) => !byId.has(id)), requests: Object.fromEntries(known.map((id) => [id, byId.get(id)])) }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: server.address().port, add: (row) => byId.set(row.id, { type: row.type, target: row.target, choice: row.choice ?? null, note: row.note || '' }), close: () => new Promise((resolve) => server.close(resolve)) };
};

test('watch --once: requests already pending at start are printed as OPEN and it exits 0 (through the agentdesk command too)', async () => {
  const pending = pendingClick('abcdef0123456789');
  const issuer = await fakeIssuer([pending]);
  try {
    const project = makeProject({ config: { port: issuer.port } });
    appendRequest(project, pending);
    appendRequest(project, pendingClick('abcdef0123456780', { status: 'picked' }));
    const child = spawn(process.execPath, [CLI_FILE, 'watch', '--once'], { cwd: project.root, env: projectEnv(project), stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    const started = Date.now();
    const status = await new Promise((resolve) => child.on('close', resolve));
    assert.equal(status, 0);
    assert.ok(Date.now() - started < 8000, 'no waiting when a click is already pending');
    assert.match(stdout, /^OPEN abcdef0123456789 decide decision-1 accepted "ok"$/m);
    assert.doesNotMatch(stdout, /abcdef0123456780/, 'a picked request is not printed');
    const record = readJson(heartbeatFile(project));
    assert.ok(Date.parse(record.exitedAt) > 0, 'a normal exit leaves the record, marked exited (0.2.1)');
    assert.doesNotMatch(guardSays(project), /NOT running/, 'and the guard gives the coordinator a moment to re-arm it');
  } finally { await issuer.close(); }
});

test('watch --once with the server down: a pending line is printed once as UNCHECKED, never ends the wait, and is checked again when the server is back (0.2.1)', async () => {
  const port = await freePort();
  const pending = pendingClick('abcdef0123456789');
  const project = makeProject({ config: { port } });
  appendRequest(project, pending);
  const watcher = startScript(project, 'watch-buttons.js', ['--once'], QUICK_WATCH);
  let issuer = null;
  try {
    await waitFor(() => /^UNCHECKED abcdef0123456789 decide decision-1 accepted "ok" \(unchecked: /m.test(watcher.output()), { what: 'the UNCHECKED line' });
    await sleep(900); // some more looks
    assert.equal(watcher.child.exitCode, null, 'still waiting');
    assert.equal(watcher.output().match(/abcdef0123456789/g).length, 1, 'printed once');
    // the server comes back on the same port and vouches for the line
    const http = require('http');
    issuer = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ known: [pending.id], unknown: [], requests: { [pending.id]: { type: 'decide', target: 'decision-1', choice: 'accepted', note: 'ok' } } })); });
    await new Promise((resolve) => issuer.listen(port, '127.0.0.1', resolve));
    const ended = await watcher.exited;
    assert.equal(ended.status, 0);
    assert.match(ended.stdout, /^NEW abcdef0123456789 decide decision-1 accepted "ok"$/m);
  } finally {
    if (watcher.child.exitCode === null) watcher.child.kill('SIGTERM');
    if (issuer) await new Promise((resolve) => issuer.close(resolve));
  }
});

test('watch --once: waits with a live heartbeat (no "watcher NOT running" warning), then prints the new click and exits 0', async () => {
  const issuer = await fakeIssuer([]);
  const project = makeProject({ config: { port: issuer.port } });
  const watcher = startScript(project, 'watch-buttons.js', ['--once'], QUICK_WATCH);
  try {
    await waitFor(() => fs.existsSync(heartbeatFile(project)), { what: 'the heartbeat' });
    assert.equal(readJson(heartbeatFile(project)).pid, watcher.child.pid);
    await sleep(900);
    assert.equal(watcher.child.exitCode, null, 'nothing pending: still waiting');
    assert.doesNotMatch(guardSays(project), /NOT running/);
    const click = pendingClick('0123456789abcdef');
    issuer.add(click);
    appendRequest(project, click);
    const ended = await watcher.exited;
    assert.equal(ended.status, 0);
    assert.match(ended.stdout, /^NEW 0123456789abcdef decide decision-1 accepted "ok"/m);
  } finally { if (watcher.child.exitCode === null) watcher.child.kill('SIGTERM'); await issuer.close(); }
  assert.ok(readJson(heartbeatFile(project)).exitedAt, 'the record stays, marked exited');
  // past the grace after that exit, the guard asks for it again
  const record = readJson(heartbeatFile(project));
  fs.writeFileSync(heartbeatFile(project), JSON.stringify({ ...record, exitedAt: new Date(Date.now() - 3 * 60000).toISOString() }));
  fs.writeFileSync(path.join(project.stateDir, 'run', 'server.json'), '{"pid":1}\n'); // left by a server that crashed
  assert.match(guardSays(project), /NOT running.*cli[\\/]+agentdesk\.js" watch --once/s, 'once the grace is over, the guard asks for it again');
});
