// A card's "pictures": image files under backlog/docs, checked by card.js, handed out by /api/picture and by nothing else, and
// drawn by the page as thumbnails that open in a viewer.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');
const { spawnSync } = require('child_process');
const { MONITOR_DIR, PLUGIN_DIR, makeProject, projectEnv, readJson, runScript, startScript, waitFor, tmpDir, freshPort } = require('./helpers');
const { CHROME, startChrome, closeChrome } = require('./support/chrome');

const { checkPictures, shownPictures } = require('../plugin/monitor/lib/card-pictures');

const docs = 'backlog/docs';
const projectOf = (config = {}) => {
  const names = ['a.png', 'b.JPG', ...[1, 2, 3, 4, 5].map((n) => `n${n}.webp`)];
  const project = makeProject({ config, files: { ...Object.fromEntries(names.map((name) => [`${docs}/shots/${name}`, 'x'])), [`${docs}/note.md`]: 'x', 'outside.png': 'x' } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  return project;
};
const card = (project, verb, input) => runScript(project, 'card.js', [verb, JSON.stringify(input)]);
const detailsOf = (project, id) => readJson(path.join(project.stateDir, 'details.json'))[id];
const save = (project, input) => card(project, 'details', { id: 'decision-1', summary: 's', ...input });
const shot = (name) => `${docs}/shots/${name}`;

test('card pictures are stored once each, normalized; a rewrite keeps them and [] takes them off', () => {
  const project = projectOf();
  assert.equal(save(project, { pictures: [`./${shot('a.png')}`, shot('b.JPG'), shot('a.png')] }).status, 0);
  assert.deepEqual(detailsOf(project, 'decision-1').pictures, [shot('a.png'), shot('b.JPG')]);
  fs.rmSync(path.join(project.root, shot('a.png'))); // a file gone since does not block other words
  const again = save(project, { summary: 'other' });
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(detailsOf(project, 'decision-1').pictures, [shot('a.png'), shot('b.JPG')]);
  assert.equal(save(project, { pictures: [] }).status, 0);
  assert.equal(detailsOf(project, 'decision-1').pictures, undefined);
});

test('a bad picture path is refused, at create too, and nothing is written', () => {
  const project = projectOf();
  fs.symlinkSync(path.join(project.root, 'outside.png'), path.join(project.root, shot('link.png')));
  fs.mkdirSync(path.join(project.root, shot('dir.png')));
  const bad = [[path.join(project.root, shot('a.png'))], ['outside.png'], [`${docs}/../../outside.png`], [`${docs}/note.md`], [shot('missing.png')], [shot('link.png')], [shot('dir.png')], [''], [7], 'a.png',
    ['a.png', 'b.JPG', 'n1.webp', 'n2.webp', 'n3.webp', 'n4.webp', 'n5.webp'].map(shot)];
  for (const pictures of bad) {
    for (const out of [save(project, { pictures }), card(project, 'decision', { title: 'Which one?', summary: 's', pictures })]) {
      assert.equal(out.status, 2, `${JSON.stringify(pictures)}: ${out.stdout}${out.stderr}`);
      assert.match(out.stderr, /"pictures"/);
    }
  }
  assert.equal(detailsOf(project, 'decision-1'), undefined);
  assert.ok(!fs.existsSync(path.join(project.root, 'backlog', 'decisions')));
});

test('both explanation tools take pictures', () => {
  const project = projectOf();
  const call = (name, args) => JSON.parse(spawnSync(process.execPath, [path.join(PLUGIN_DIR, 'mcp', 'server.js')], { cwd: project.root, encoding: 'utf8', env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root }), timeout: 30000,
    input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })}\n` }).stdout).result;
  const saved = call('monitor_card_details', { id: 'decision-1', summary: 's', pictures: [shot('a.png')] });
  assert.ok(!saved.isError, saved.content[0].text);
  assert.deepEqual(detailsOf(project, 'decision-1').pictures, [shot('a.png')]);
  const step = call('monitor_user_action_open', { id: 'see', title: 'See', pictures: [shot('a.png')] });
  assert.ok(!step.isError, step.content[0].text);
  assert.deepEqual(detailsOf(project, 'see').pictures, [shot('a.png')]);
  const refused = call('monitor_decision_create', { title: 'Which?', summary: 's', pictures: ['outside.png'] });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /"pictures"/);
});

// A server over a project whose details.json is `details`, and one request to it as the raw path given (no normalizing).
const serve = async (t, project, details) => {
  const step = { id: 'see', title: 'See', status: 'open', createdAt: new Date().toISOString() };
  fs.writeFileSync(path.join(project.stateDir, 'user-actions.json'), JSON.stringify({ see: step, bare: { ...step, id: 'bare' } }));
  fs.writeFileSync(path.join(project.stateDir, 'details.json'), JSON.stringify(details));
  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const port = project.port;
  const get = (url, { cookie, method = 'GET', host } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, method, headers: { ...(cookie ? { cookie } : {}), ...(host ? { host } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
  await waitFor(async () => { try { return (await get('/api/state')).status === 200; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  const cookie = (await get('/')).headers['set-cookie'].map((c) => c.split(';')[0]).join('; ');
  return { get, cookie };
};
const servedProject = async () => { const port = freshPort(); return Object.assign(projectOf({ port }), { port }); };

test('the state gives each card its pictures with an address and no file path, and leaves out a stored path outside backlog/docs', async (t) => {
  const project = await servedProject();
  const { get } = await serve(t, project, { see: { pictures: [shot('a.png'), 'outside.png', '../x.png', 3] } });
  const { userActions } = JSON.parse((await get('/api/state')).body);
  const byId = Object.fromEntries(userActions.map((a) => [a.id, a]));
  assert.deepEqual(byId.see.pictures.map((p) => Object.keys(p).sort()), [['name', 'src']]);
  assert.equal(byId.see.pictures[0].name, 'a.png');
  assert.ok(byId.see.pictures[0].src.startsWith(`/api/picture?p=${encodeURIComponent(shot('a.png'))}&v=`), byId.see.pictures[0].src);
  assert.equal(byId.bare.pictures, undefined);
});

test('the server hands out a listed picture with its type, to the page only', async (t) => {
  const project = await servedProject();
  fs.writeFileSync(path.join(project.root, shot('v.svg')), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const { get, cookie } = await serve(t, project, { see: { pictures: [shot('a.png'), shot('b.JPG')] }, 'decision-1': { pictures: [shot('v.svg'), shot('n1.webp')] } });
  const address = (name) => `/api/picture?p=${encodeURIComponent(shot(name))}&v=1`;
  for (const [name, type] of [['a.png', 'image/png'], ['b.JPG', 'image/jpeg'], ['v.svg', 'image/svg+xml'], ['n1.webp', 'image/webp']]) {
    const res = await get(address(name), { cookie });
    assert.equal(res.status, 200, name);
    assert.equal(res.headers['content-type'], type);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['cross-origin-resource-policy'], 'same-origin');
    assert.match(res.headers['content-security-policy'], /default-src 'none';.*sandbox$/);
    assert.deepEqual(res.body, fs.readFileSync(path.join(project.root, shot(name))));
  }
  assert.equal((await get(address('a.png'))).status, 403, 'no cookie');
  assert.equal((await get(address('a.png'), { cookie: `agentdesk_token_${project.port}=${'0'.repeat(32)}` })).status, 403, 'another token');
  assert.equal((await get(address('a.png'), { cookie, host: 'evil.example' })).status, 403, 'another host');
  assert.equal((await get(address('a.png'), { cookie, method: 'POST' })).status, 405);
});

test('the server hands out nothing else: unlisted files, other spellings, traversal, links out, folders, huge files', async (t) => {
  const project = await servedProject();
  const at = (name) => path.join(project.root, shot(name));
  fs.writeFileSync(at('run.command'), 'x');
  fs.symlinkSync(path.join(project.root, 'outside.png'), at('out.png'));
  fs.symlinkSync(at('run.command'), at('inner.png'));
  fs.mkdirSync(at('dir.png'));
  fs.writeFileSync(at('huge.png'), '');
  fs.truncateSync(at('huge.png'), 20 * 1024 * 1024 + 1);
  // details.json is a file anyone can edit: what it lists is checked again at every request
  const listed = [shot('out.png'), shot('inner.png'), shot('dir.png'), shot('gone.png'), shot('huge.png'), `${docs}/note.md`];
  const { get, cookie } = await serve(t, project, { see: { pictures: [shot('a.png')] }, x: { pictures: listed }, y: { pictures: ['outside.png', `${docs}/../../outside.png`, at('b.JPG')] }, z: null });
  const asked = [...listed, 'outside.png', `${docs}/../../outside.png`, at('a.png'), at('b.JPG'), shot('b.JPG'), `./${shot('a.png')}`, `${docs}/shots/../shots/a.png`, shot('A.PNG'), `${shot('a.png')}\0`, `${docs}/shots`, `${docs}/shots/`, ''];
  const urls = [...asked.map((p) => `/api/picture?p=${encodeURIComponent(p)}`), '/api/picture', `/api/picture?p=${shot('a.png')}%00`, `/api/picture?p=..%2F..%2Fetc%2Fpasswd`,
    `/api/picture/${shot('a.png')}`, '/api/picture/', `/${shot('a.png')}`, `/api/picture/../../${shot('a.png')}`];
  for (const url of urls) {
    const res = await get(url, { cookie });
    assert.equal(res.status, 404, url);
    assert.match(res.headers['content-type'], /^application\/json/, url);
  }
});

test('the page draws one thumbnail button per picture, with its name and address', () => {
  const page = fs.readFileSync(path.join(MONITOR_DIR, 'index.html'), 'utf8');
  const code = page.slice(page.indexOf('/* pictures:begin */'), page.indexOf('/* pictures:end */'));
  const pictureThumbs = vm.runInNewContext(`${code}; pictureThumbs`, { esc: (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])), tx: (key) => key });
  const html = pictureThumbs('see', [{ name: 'a.png', src: '/api/picture?p=a&v=1' }, { name: 'b.png', src: '/api/picture?p=b&v=1' }]);
  assert.equal(html.match(/<button type="button" class="thumb" data-view-pictures="see"/g).length, 2);
  assert.match(html, /data-n="1" data-key="picture:see:1" title="b\.png" aria-label="pic\.open"><img data-picture src="\/api\/picture\?p=b&amp;v=1"/);
  assert.equal(pictureThumbs('see', undefined), '');
  assert.ok(!/copy/.test(html), 'no copy button');
});

test('in a real browser only the drawn picture takes a click: beside it the viewer closes', { skip: !CHROME && 'no Chrome here', timeout: 60000 }, async (t) => {
  const page = fs.readFileSync(path.join(MONITOR_DIR, 'index.html'), 'utf8');
  const style = page.slice(page.indexOf('<style>'), page.indexOf('</style>') + '</style>'.length);
  const code = page.slice(page.indexOf('/* pictures:begin */'), page.indexOf('// Each press restarts its own hold'));
  const src = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="red"/></svg>')}`;
  const dir = tmpDir('agentdesk-chrome-');
  const file = path.join(dir, 'page.html');
  fs.writeFileSync(file, `<!doctype html><meta charset="utf-8">${style}<body><script>
    const esc = (s) => String(s), tx = (key) => key, ico = () => '', RTL = true;
    const lastState = { decisions: [{ id: 'd', pictures: [{ name: 'a.svg', src: ${JSON.stringify(src).replace(/</g, '\\u003c')} }] }] };
    ${code}
    window.open607 = () => openViewer('d', 0);
  </script>`);
  const profile = path.join(dir, 'profile');
  const chrome = startChrome(profile);
  t.after(async () => { await closeChrome(chrome, dir); });
  const portFile = path.join(profile, 'DevToolsActivePort');
  const port = await waitFor(() => { try { return fs.readFileSync(portFile, 'utf8').split('\n')[0].trim() || null; } catch { return null; } }, { what: 'Chrome to start', timeoutMs: 30000 });
  const target = await waitFor(async () => { try { return (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === 'page'); } catch { return null; } }, { what: 'a page target' });
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  t.after(() => ws.close());
  const waiting = new Map();
  let next = 0;
  ws.onmessage = (event) => { const message = JSON.parse(event.data); waiting.get(message.id)?.(message); };
  const send = (method, params = {}) => new Promise((done) => { const id = ++next; waiting.set(id, done); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result?.result?.value;
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `file://${file}` });
  await waitFor(async () => (await evaluate('typeof window.open607')) === 'function', { what: 'the test page' });
  await evaluate('open607()');
  await waitFor(async () => (await evaluate('document.querySelector(".vpic").naturalWidth')) === 640, { what: 'the picture' });
  const box = await evaluate('(() => { const r = document.querySelector(".vpic").getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()');
  assert.deepEqual([box.w, box.h], [640, 360], 'the box of the picture is what is drawn');
  const click = async (x, y) => { for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); };
  const isOpen = () => evaluate('!!document.querySelector(".viewer")');
  await click(box.x + box.w / 2, box.y + box.h / 2);
  assert.equal(await isOpen(), true, 'a click on the picture');
  for (const [x, y] of [[box.x - 20, box.y + box.h / 2], [box.x + box.w + 20, box.y + box.h / 2], [box.x + box.w / 2, box.y - 20], [box.x + box.w / 2, box.y + box.h + 20]]) {
    await evaluate('open607()');
    await click(x, y);
    assert.equal(await isOpen(), false, `a click beside the picture at ${x},${y}`);
  }
});

test('a link counts as what it points to: a picture name on a script is refused at create and never shown', () => {
  const project = projectOf();
  const at = (name) => path.join(project.root, shot(name));
  fs.writeFileSync(at('run.command'), 'x');
  fs.symlinkSync(at('run.command'), at('inner.png'));
  fs.symlinkSync(at('a.png'), at('alias.png'));
  const refused = save(project, { pictures: [shot('inner.png')] });
  assert.equal(refused.status, 2, refused.stdout);
  assert.equal(save(project, { pictures: [shot('alias.png')] }).status, 0);
  const config = { root: project.root, backlogDir: path.join(project.root, 'backlog') };
  const shown = shownPictures(config, [shot('inner.png'), shot('alias.png')]);
  assert.deepEqual(shown, [{ name: 'alias.png', said: shot('alias.png'), path: fs.realpathSync(at('a.png')) }]);
  fs.rmSync(at('alias.png'));
  fs.symlinkSync(at('run.command'), at('alias.png')); // pointed elsewhere after the card was written
  assert.deepEqual(shownPictures(config, [shot('alias.png')]), []);
});

const open = (project, extra = {}) => { const out = card(project, 'action-open', { id: 'see', title: 'See', ...extra }); assert.equal(out.status, 0, out.stderr); };

test('a step card takes pictures at creation; opened anew it has only the ones given with it', () => {
  const project = projectOf();
  open(project, { pictures: [shot('a.png')] });
  assert.deepEqual(detailsOf(project, 'see').pictures, [shot('a.png')]);
  open(project, { detail: 'more words' }); // still the same open card
  assert.deepEqual(detailsOf(project, 'see').pictures, [shot('a.png')]);
  assert.equal(card(project, 'action-done', { id: 'see' }).status, 0);
  open(project, { title: 'Another matter' });
  assert.equal(detailsOf(project, 'see'), undefined);
  assert.equal(card(project, 'details', { id: 'see', summary: 's', pictures: [shot('a.png')] }).status, 0);
  assert.equal(card(project, 'action-done', { id: 'see' }).status, 0);
  open(project, { pictures: [shot('b.JPG')] });
  assert.deepEqual(detailsOf(project, 'see'), { summary: 's', options: [], recommendation: '', pictures: [shot('b.JPG')] });
  const bad = card(project, 'action-open', { id: 'other', title: 'T', pictures: ['outside.png'] });
  assert.equal(bad.status, 2, bad.stdout);
  assert.equal(readJson(path.join(project.stateDir, 'user-actions.json')).other, undefined);
});

test('a task or a draft refuses pictures instead of keeping ones no page shows', () => {
  const project = projectOf();
  for (const id of ['TASK-1', 'DRAFT-2', 'task-3']) {
    const out = card(project, 'details', { id, title: 'T', summary: 's', pictures: [shot('a.png')] });
    assert.equal(out.status, 2, `${id}: ${out.stdout}${out.stderr}`);
    assert.match(out.stderr, /"pictures"/);
    assert.equal(detailsOf(project, id), undefined);
  }
});

test('a path a shell could read as a command is refused at create, by the CLI and the tools, and never shown', () => {
  const project = projectOf();
  const config = { root: project.root, backlogDir: path.join(project.root, 'backlog') };
  const signs = [...'$`%&"\'\u201c\u201d\u201e\u2018\u2019\u201a\u201b!^;|<>()', '\n', '\u0085'];
  for (const sign of signs) {
    const name = shot(`x${sign}y.png`);
    // Windows takes no such name for a file; the path is refused there all the same
    try { fs.writeFileSync(path.join(project.root, name), 'x'); } catch { /* not a name here */ }
    assert.match(checkPictures(config, [name]).error, /"pictures".*character/, JSON.stringify(sign));
    assert.deepEqual(shownPictures(config, [name]), [], JSON.stringify(sign));
  }
  const out = save(project, { pictures: [shot('x&y.png')] });
  assert.equal(out.status, 2, out.stdout);
  assert.match(out.stderr, /rename the file/);
  assert.equal(detailsOf(project, 'decision-1'), undefined);
  // a clean name that links to such a file
  try { fs.symlinkSync(path.join(project.root, shot('x&y.png')), path.join(project.root, shot('clean.png'))); } catch { return; }
  assert.ok(checkPictures(config, [shot('clean.png')]).error);
  assert.deepEqual(shownPictures(config, [shot('clean.png')]), []);
});
