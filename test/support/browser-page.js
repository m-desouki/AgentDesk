// The page in a real browser: headless Chrome over the DevTools protocol. SKIP says why not: no Chrome here, or Node 20, which has no
// WebSocket.
const fs = require('fs');
const net = require('net');
const path = require('path');
const { makeProject, startScript, waitFor, tmpDir } = require('../helpers');
const { CHROME, startChrome, stopChrome, removeDir } = require('./chrome');

const SKIP = (!CHROME && 'no Chrome here') || (typeof WebSocket !== 'function' && 'this Node has no WebSocket (22 and later do)');
const connect = (url) => new Promise((resolve, reject) => {
  const ws = new WebSocket(url);
  let next = 0; const waiting = new Map();
  ws.onmessage = (event) => { const msg = JSON.parse(event.data); const done = waiting.get(msg.id); if (typeof done === 'function') done(msg); waiting.delete(msg.id); };
  ws.onerror = reject;
  ws.onopen = () => resolve({ send: (method, params = {}) => new Promise((done) => { const id = ++next; waiting.set(id, done); ws.send(JSON.stringify({ id, method, params })); }), close: () => ws.close() });
});
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

// For a test that puts its own state in the page's `credit`: run this first. The page reads /api/credit on a timer while its panel is open or
// the work is on, and an answer already on its way would put the server's state back over the test's. From here on such an answer is old to
// the page, no next read is booked, and a new one never comes back. Clicks still reach the server.
const CUT_OFF_CREDIT_READS = "{ creditTurn += 1; clearTimeout(creditTimer); const realFetch = window.fetch; window.fetch = (url, ...rest) => (url === '/api/credit' ? new Promise(() => {}) : realFetch(url, ...rest)); }";

// A wait for the page ends the moment what it waits for is there. The most it takes is longer than the server's safety rebuild (30 s,
// server.js): what a lost file event or a busy machine leaves to that rebuild is still seen.
const WAIT_MS = 45000;
// The limit of a whole test, which waits for the page several times: room for some slow waits, so that the one that fails is the one named.
const TEST_MS = 5 * WAIT_MS;

// The built page in Chrome, against a server of its own. config, files: of the project. moreEnv(dir), preload: for the server.
const openPage = async (t, config = {}, { files, moreEnv = () => ({}), preload = [] } = {}) => {
  const port = await freePort();
  const project = makeProject({ withGit: true, config: { port, language: 'en', ...config }, ...(files ? { files } : {}) });
  const dir = tmpDir('agentdesk-gear-');
  const env = { AGENTDESK_HOME: path.join(dir, 'desk'), NODE_OPTIONS: ['calm-load.js', ...preload].map((file) => `--require ${path.join(__dirname, file)}`).join(' ') };
  Object.assign(env, moreEnv(dir, env));
  const server = startScript(project, 'server.js', [], { env });
  const profile = path.join(dir, 'profile');
  const chrome = startChrome(profile);
  let session;
  t.after(async () => {
    session?.close();
    await stopChrome(chrome);
    server.child.kill('SIGTERM'); await server.exited;
    try { fs.chmodSync(env.AGENTDESK_HOME, 0o700); } catch { /* not made */ }
    await removeDir(dir);
  });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server', timeoutMs: 20000 });
  const devtools = await waitFor(() => { try { return fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim() || null; } catch { return null; } }, { what: 'Chrome to start', timeoutMs: 30000 });
  const target = await waitFor(async () => { try { return (await (await fetch(`http://127.0.0.1:${devtools}/json/list`)).json()).find((x) => x.type === 'page'); } catch { return null; } }, { what: 'a page target' });
  session = await connect(target.webSocketDebuggerUrl);
  const run = async (expression) => { const { result } = await session.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (result?.exceptionDetails) throw new Error(`${expression}: ${result.exceptionDetails.exception?.description}`); return result?.result?.value; };
  const size = (width, height) => session.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const permission = (setting) => session.send('Browser.setPermission', { permission: { name: 'notifications' }, setting, origin: base });
  const key = async (name, code, extra = {}) => { for (const type of ['keyDown', 'keyUp']) await session.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, ...extra }); };
  const load = async () => {
    await session.send('Page.navigate', { url: base });
    await waitFor(() => run("typeof lastState !== 'undefined' && !!lastState && !document.getElementById('gear-project').hidden").catch(() => false), { what: 'the page', timeoutMs: WAIT_MS });
  };
  await size(570, 900);
  return { project, env, base, session, run, size, permission, key, load, eventually: (expression, what) => waitFor(() => run(expression), { what, timeoutMs: WAIT_MS, retryThrows: true }) };
};

module.exports = { SKIP, WAIT_MS, TEST_MS, openPage, CUT_OFF_CREDIT_READS };
