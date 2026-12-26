#!/usr/bin/env node
// TASK-507 mockup only: a throwaway copy of the page with tick boxes on a combinable card. The plugin itself is not changed.
//   node scripts/task-507-mockup.js <new temp folder> <port> <picture.png>
// The send button sends nothing here; the request it would send is printed (see "note" below).
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const repo = path.resolve(__dirname, '..');
const [root, port, picture] = [path.resolve(process.argv[2]), Number(process.argv[3]), path.resolve(process.argv[4])];
if (port === 6441) throw new Error('not on the real monitor port');
const project = path.join(root, 'my-app');
const plugin = path.join(root, 'plugin');
fs.mkdirSync(root, { recursive: true });
execFileSync('node', [path.join(repo, 'scripts/make-demo.js'), project, '--port', String(port), '--language', 'ar'], { stdio: 'ignore' });
fs.cpSync(path.join(repo, 'plugin'), plugin, { recursive: true });

// ---- one combinable decision with 8 options (the shape of decision-223) ----
const labels = ['Q1 تُثبت أرقام الدفعات بعد القياس', 'Q2 القياس من السجل أولًا بلا صرف', 'Q3 المراجعة والإصلاح داخل الدفعات الست', 'Q4 نفاد الدورات أو الوقت كنهاية دفعة',
  'Q5 بعد إعادة التشغيل تنتهي المهمة المنتظرة ويبقى عملها', 'Q6 لا مراجعة تلقائية للعمل العالق', 'Q7 من TASK-497 يؤخذ الحفظ عند الحد فقط', 'Q8 أخطاء الاتصال تُحسب من سقف المهمة'];
fs.writeFileSync(path.join(project, 'backlog/decisions/decision-9 - demo.md'), `---\nid: decision-9\ntitle: 'ثمانية أسئلة قبل بناء حد التكلفة بالدفعات'\ndate: '${new Date().toISOString().slice(0, 16).replace('T', ' ')}'\nstatus: proposed\n---\n\n## Context\n\nمثال\n`);
const detailsFile = path.join(project, '.monitor/state/details.json');
const details = fs.existsSync(detailsFile) ? JSON.parse(fs.readFileSync(detailsFile, 'utf8')) : {};
details['decision-9'] = { summary: 'مثال: يمكن أخذ أي عدد من الاختيارات معًا.', options: labels.map((label) => ({ label, effect: 'مثال' })), combinable: true };
fs.writeFileSync(detailsFile, JSON.stringify(details, null, 2));

// ---- the mockup: patch the copy of the page ----
const page = path.join(plugin, 'monitor/index.html');
let html = fs.readFileSync(page, 'utf8');
const swap = (from, to) => { if (!html.includes(from)) throw new Error(`page changed, not found: ${from}`); html = html.replace(from, () => to); };
swap('  /* The note field of a decision card:', `  /* TASK-507: a combinable card. Options are toggles that stay on the card; one button sends the ticked ones. */
  .opts .act.tick { display: inline-flex; align-items: flex-start; gap: 8px; }
  .tick .box { flex: none; width: 15px; height: 15px; margin-top: 2px; border-radius: 4px; box-shadow: inset 0 0 0 1.5px var(--faint); display: grid; place-items: center; font-size: 11px; line-height: 1; }
  .opts .act.tick[aria-checked="true"] { background: color-mix(in srgb, var(--blue) 16%, transparent); box-shadow: inset 0 0 0 1.5px var(--blue); }
  .tick[aria-checked="true"] .box { background: var(--blue); box-shadow: none; color: var(--panel); font-weight: 800; }
  .tick[aria-checked="true"] .box::after { content: "✓"; }
  .pickbar { flex: 1 1 100%; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  /* The note field of a decision card:`);
// Single-choice cards go through the unchanged line below this one.
swap("  const picks = labels.map((label) => actButton(ownText(label),", `  if (combinable && labels.filter((label) => optionChoice(label) === 'accepted').length >= 2) {
    const ticked = mockTicks;
    const boxes = labels.filter((label) => optionChoice(label) === 'accepted').map((label) => \`<button type="button" class="act tick" role="checkbox" aria-checked="\${ticked.has(label)}" data-tick="\${esc(label)}"><span class="box" aria-hidden="true"></span><span>\${ownText(label)}</span></button>\`).join('');
    const noes = labels.filter((label) => optionChoice(label) === 'rejected').map((label) => actButton(ownText(label), 'decide', id, 'rejected', 'no', false, label)).join('');
    return boxes + \`<div class="pickbar"><button type="button" class="act ok" data-tick-send\${ticked.size ? '' : ' disabled'}>إرسال المختار (\${ticked.size})</button><button type="button" class="act pick all">\${tx('decision.all')}</button>\${noes || reject}</div>\`;
  }
  const picks = labels.map((label) => actButton(ownText(label),`);
swap('/* decision-buttons:begin */', `const mockTicks = new Set();
/* decision-buttons:begin */`);
fs.writeFileSync(page, html);

// ---- server, headless Chrome, three ticks, picture ----
const env = { PATH: process.env.PATH, HOME: path.join(root, 'home'), AGENTDESK_HOME: `${project}-desk`, AGENTDESK_CONFIG: path.join(project, '.claude/monitor.json'), AGENTDESK_KEEP_TEMP: '1', AGENTDESK_NO_SYSTEM_KEY: '1' };
fs.mkdirSync(env.HOME, { recursive: true });
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const children = [];
const main = async () => {
  children.push(spawn('node', [path.join(plugin, 'monitor/server.js')], { cwd: project, env, stdio: ['ignore', 'ignore', 'inherit'] }));
  const profile = path.join(root, 'chrome');
  const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--use-mock-keychain', '--password-store=basic', '--no-first-run', '--disable-gpu', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  children.push(chrome);
  const browser = await new Promise((found, fail) => { let said = ''; chrome.stderr.on('data', (d) => { said += d; const m = /ws:\/\/127\.0\.0\.1:(\d+)\//.exec(said); if (m) found(m[1]); }); chrome.on('exit', () => fail(new Error(said.slice(-800)))); });
  await wait(1500);
  const tab = await (await fetch(`http://127.0.0.1:${browser}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((done) => ws.addEventListener('open', done));
  let seq = 0; const pending = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); });
  const cdp = (method, params = {}) => new Promise((done) => { const id = ++seq; pending.set(id, done); ws.send(JSON.stringify({ id, method, params })); });
  const run = async (expression) => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.result.value;
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1000, deviceScaleFactor: 2, mobile: false });
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await wait(4000);
  await run(`document.documentElement.dataset.theme = 'dark'`);
  await run(`document.getElementById('inbox-btn').click()`);
  await wait(800);
  // tick Q1, Q2, Q7 and draw the card again
  await run(`(() => { [0, 1, 6].forEach((i) => mockTicks.add(${JSON.stringify(labels)}[i])); drawnHtml.clear(); render(rawState); })()`);
  await wait(800);
  const box = await run(`(() => { const row = [...document.querySelectorAll('[data-item="decision-9"]')].find((el) => el.querySelector('.tick') && el.getBoundingClientRect().height > 0); if (!row) return null; row.scrollIntoView({ block: 'center' }); const r = row.getBoundingClientRect(); return { x: r.x - 12, y: r.y + scrollY - 12, width: r.width + 24, height: r.height + 24 }; })()`);
  if (!box) throw new Error(await run(`JSON.stringify([...document.querySelectorAll('[data-item="decision-9"]')].map((e) => [e.closest('section')?.id, e.getBoundingClientRect().height, !!e.querySelector('.tick')]))`));
  const shot = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { ...box, scale: 1 } });
  fs.mkdirSync(path.dirname(picture), { recursive: true });
  fs.writeFileSync(picture, Buffer.from(shot.result.data, 'base64'));
  const note = `المختار: ${[0, 1, 6].map((i) => labels[i]).join('، ')}`;
  console.log('request:', JSON.stringify({ type: 'decide', target: 'decision-9', choice: 'accepted', note, fp: '<card fp>' }));
  console.log('note length, 3 ticked:', note.length, '| all 8:', `المختار: ${labels.join('، ')}`.length, '| server limit: 300');
  ws.close();
};
main().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => { for (const child of children) child.kill(); });
