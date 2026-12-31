// The click token: never in an answer a script reads. The page gets it as an HttpOnly, SameSite=Strict cookie set with the page;
// local tools running as the owner read it from the state folder's action-token file (mode 0600). The server binds IPv4 loopback.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { makeProject, startScript, waitFor, tmpDir, withCardFp, pageCookie, freshPort } = require('./helpers');

const decisionFile = (n) => `---\nid: decision-${n}\ntitle: Pick one ${n}\ndate: '2026-11-19'\nstatus: proposed\n---\n\nbody\n`;
const modeOf = (file) => fs.statSync(file).mode & 0o777;

const setup = async () => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port }, files: {
    'backlog/decisions/decision-1 - Pick-one-1.md': decisionFile(1),
    'backlog/decisions/decision-2 - Pick-one-2.md': decisionFile(2),
  } });
  const fakeBacklog = tmpDir('agentdesk-fake-backlog-');
  fs.writeFileSync(path.join(fakeBacklog, 'backlog'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(__dirname, 'support', 'fake-backlog.js')}" "$@"\n`, { mode: 0o755 });
  const env = { PATH: `${fakeBacklog}${path.delimiter}${process.env.PATH}`, FAKE_BACKLOG_DIR: fakeBacklog };
  const base = `http://127.0.0.1:${port}`;
  let server = null;
  const start = async (extra = {}) => {
    server = startScript(project, 'server.js', [], { env: { ...env, ...extra } });
    await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  };
  const stop = async () => { if (server && server.child.exitCode === null) { server.child.kill('SIGTERM'); await server.exited; } };
  const tokenFile = path.join(project.stateDir, 'action-token');
  const post = async (body, headers) => {
    const res = await fetch(`${base}/api/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'X-AgentDesk': '1', ...headers }, body: JSON.stringify(await withCardFp(base, body)) });
    return [res.status, (await res.json()).error];
  };
  return { port, project, base, start, stop, tokenFile, post };
};

test('the token is in a 0600 file and an HttpOnly SameSite=Strict cookie, never in a JSON answer or header', async (t) => {
  const s = await setup();
  // a file left by an older server with a wider mode is narrowed
  fs.mkdirSync(s.project.stateDir, { recursive: true });
  fs.writeFileSync(s.tokenFile, 'old\n', { mode: 0o644 });
  fs.chmodSync(s.tokenFile, 0o644);
  await s.start();
  t.after(s.stop);
  const token = fs.readFileSync(s.tokenFile, 'utf8').trim();
  assert.match(token, /^[0-9a-f]{32}$/);
  assert.equal(modeOf(s.tokenFile), 0o600);

  const page = await fetch(`${s.base}/`);
  const [setCookie, creditCookie] = page.headers.getSetCookie();
  assert.match(creditCookie, new RegExp(`^agentdesk_page_${s.port}=[0-9a-f]{32}; Path=/; HttpOnly; SameSite=Strict$`));
  assert.equal(creditCookie.includes(token), false, 'the clicks on Console credit have a secret of their own, in no file');
  assert.equal(setCookie, `agentdesk_token_${s.port}=${token}; Path=/; HttpOnly; SameSite=Strict`);

  for (const url of ['/api/state', '/api/whoami', '/api/gates', '/api/feed', '/api/schedule']) {
    const res = await fetch(`${s.base}${url}`);
    assert.equal(res.headers.get('x-monitor-token'), null, url);
    assert.equal(res.headers.get('set-cookie'), null, url);
    assert.ok(!(await res.text()).includes(token), `${url} does not carry the token`);
  }
});

test('a click is taken with the page cookie or with the file token (a local tool), and refused with neither', async (t) => {
  const s = await setup();
  await s.start();
  t.after(s.stop);
  const body = { type: 'decide', target: 'decision-1', choice: 'accepted' };
  assert.deepEqual(await s.post(body, {}), [403, 'stale token']);
  assert.deepEqual(await s.post(body, { Cookie: `agentdesk_token_${s.port + 1}=${fs.readFileSync(s.tokenFile, 'utf8').trim()}` }), [403, 'stale token'], 'another monitor\'s cookie name');
  assert.deepEqual(await s.post(body, { Cookie: `other=1; ${await pageCookie(s.base)}` }), [200, undefined]);
  assert.deepEqual(await s.post({ type: 'decide', target: 'decision-2', choice: 'rejected' }, { 'X-Monitor-Token': fs.readFileSync(s.tokenFile, 'utf8').trim() }), [200, undefined]);
});

test('«Stop it» on a test run (stop_test, TASK-685): only for a run the state lists, by pid, with no note; the server stops nothing itself', async (t) => {
  const s = await setup();
  await s.start();
  t.after(s.stop);
  const cookie = { Cookie: await pageCookie(s.base) };
  assert.deepEqual(await s.post({ type: 'stop_test', target: '4242' }, cookie), [400, 'unknown test run'], 'nothing fills state.orphanTests yet');
  assert.deepEqual(await s.post({ type: 'stop_test', target: '42; rm -rf /' }, cookie), [400, 'invalid process id']);
  assert.deepEqual(await s.post({ type: 'stop_test', target: '4242', note: 'now' }, cookie), [400, 'stop_test takes no note']);
});

test('Windows: no click is taken when it is not proven that only this user can read the token file', async (t) => {
  const s = await setup();
  t.after(() => s.stop());
  const NODE_OPTIONS = `--require ${JSON.stringify(path.join(__dirname, 'support', 'token-file-unproven.js'))}`;
  const body = { type: 'decide', target: 'decision-1', choice: 'accepted' };
  await s.start({ NODE_OPTIONS });
  assert.deepEqual(await s.post(body, { Cookie: await pageCookie(s.base) }), [403, 'stale token']);
  assert.equal(fs.existsSync(s.tokenFile), false);
  await s.stop();
  await s.start({ NODE_OPTIONS, AGENTDESK_TEST_PROVEN: '1' });
  assert.deepEqual(await s.post(body, { Cookie: await pageCookie(s.base) }), [200, undefined]);
});

test('after a server restart the old cookie is refused, and asking for the page head once brings the new one', async (t) => {
  const s = await setup();
  await s.start();
  t.after(s.stop);
  const before = await pageCookie(s.base);
  const fileBefore = fs.readFileSync(s.tokenFile, 'utf8');
  await s.stop();
  await s.start();
  assert.notEqual(fs.readFileSync(s.tokenFile, 'utf8'), fileBefore, 'a new token at each start');
  assert.equal(modeOf(s.tokenFile), 0o600);
  const body = { type: 'decide', target: 'decision-1', choice: 'accepted' };
  assert.deepEqual(await s.post(body, { Cookie: before }), [403, 'stale token']);
  const after = await pageCookie(s.base); // what the page's refreshActionToken does: HEAD /
  assert.notEqual(after, before);
  assert.deepEqual(await s.post(body, { Cookie: after }), [200, undefined]);
});

test('the server listens on IPv4 loopback only', async (t) => {
  const s = await setup();
  await s.start();
  t.after(s.stop);
  const reach = (host) => new Promise((resolve) => {
    const socket = net.connect({ host, port: s.port }, () => { socket.destroy(); resolve(true); });
    socket.setTimeout(2000, () => { socket.destroy(); resolve(false); }); // a firewall may drop instead of refusing
    socket.on('error', () => resolve(false));
  });
  assert.equal(await reach('127.0.0.1'), true);
  assert.equal(await reach('::1'), false, 'not on IPv6 loopback');
  const ownAddress = Object.values(require('os').networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal);
  if (ownAddress) assert.equal(await reach(ownAddress.address), false, 'not on the network');
});
