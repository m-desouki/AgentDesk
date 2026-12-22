// H4 in a real browser: a press that starts on a row, spans the 5 s redraw and ends on it is one click. The page's own
// setHtml runs in headless Chrome, driven over the DevTools protocol (real mouse events, so the browser itself decides what a click
// is). Skipped where no Chrome is installed, and on Node 20, which has no WebSocket. No dependencies: Node's WebSocket and fetch.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { tmpDir, waitFor } = require('./helpers');

const CHROME = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
  .find((file) => file && fs.existsSync(file));
const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const setHtmlCode = html.slice(html.indexOf('const drawnHtml = new Map();'), html.indexOf('// The health strip is patched cell by cell'));

const cdp = (url) => new Promise((resolve, reject) => {
  const ws = new WebSocket(url);
  let next = 0; const waiting = new Map();
  ws.onmessage = (event) => { const msg = JSON.parse(event.data); if (waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); } };
  ws.onerror = reject;
  ws.onopen = () => resolve({
    send: (method, params = {}) => new Promise((done) => { const id = ++next; waiting.set(id, done); ws.send(JSON.stringify({ id, method, params })); }),
    close: () => ws.close(),
  });
});

test('a press across a redraw is exactly one click with setHtml (and none with a plain innerHTML rebuild)', { skip: (!CHROME && 'no Chrome here') || (typeof WebSocket !== 'function' && 'this Node has no WebSocket (22 and later do)'), timeout: 60000 }, async (t) => {
  const dir = tmpDir('agentdesk-chrome-');
  const page = path.join(dir, 'page.html');
  fs.writeFileSync(page, `<!doctype html><meta charset="utf-8"><div id="steps"></div><script>
    const $ = (id) => document.getElementById(id);
    ${setHtmlCode}
    const ROW = '<div class="row" style="width:300px;height:60px;background:#ddd">step</div>';
    window.clicks = 0;
    document.addEventListener('click', (e) => { if (e.target.closest('.row')) window.clicks++; });
    window.redraw = () => setHtml('steps', ROW);
    window.rawRedraw = () => { $('steps').innerHTML = ROW; };
    redraw();
  </script>`);
  const profile = path.join(dir, 'profile');
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore' });
  t.after(async () => { const exited = new Promise((resolve) => chrome.once('exit', resolve)); chrome.kill('SIGKILL'); await exited; fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const portFile = path.join(profile, 'DevToolsActivePort');
  const port = await waitFor(() => { try { return fs.readFileSync(portFile, 'utf8').split('\n')[0].trim() || null; } catch { return null; } }, { what: 'Chrome to start', timeoutMs: 30000 });
  const target = await waitFor(async () => { try { return (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === 'page'); } catch { return null; } }, { what: 'a page target' });
  const session = await cdp(target.webSocketDebuggerUrl);
  t.after(() => session.close());
  const evaluate = async (expression) => (await session.send('Runtime.evaluate', { expression, returnByValue: true })).result?.result?.value;
  await session.send('Page.navigate', { url: `file://${page}` });
  await waitFor(async () => (await evaluate('typeof window.redraw')) === 'function', { what: 'the test page' });
  const at = await evaluate('(() => { const r = document.querySelector(".row").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()');
  const mouse = (type) => session.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
  const pressAcross = async (redraw) => {
    await evaluate('window.clicks = 0');
    await mouse('mousePressed');
    await evaluate(`${redraw}()`); // the state redraw lands between the press and the release
    await mouse('mouseReleased');
    return evaluate('window.clicks');
  };
  assert.equal(await pressAcross('redraw'), 1, 'setHtml leaves the row alone: one click');
  assert.equal(await pressAcross('rawRedraw'), 0, 'the old rebuild replaced the row under the pointer: the click was lost');
});
