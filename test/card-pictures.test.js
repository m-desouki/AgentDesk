// A card's "pictures": image files under backlog/docs, checked by card.js, handed out by /api/picture and by nothing else, and
// drawn by the page as one button each that has the server open the picture in the system's photos app (/api/picture/open).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');
const { spawnSync } = require('child_process');
const { MONITOR_DIR, PLUGIN_DIR, makeProject, projectEnv, readJson, runScript, startScript, waitFor, tmpDir, freshPort } = require('./helpers');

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

test('the refusal of a picture from elsewhere and the skill both name the folder the agent saves mockups in', () => {
  const { error } = checkPictures({ root: '/p', backlogDir: '/p/backlog' }, ['/private/tmp/shot.png']);
  assert.match(error, /Do not copy it there yourself: have the agent that made it save it under backlog\/docs\/mockups\/task-<n>\/$/);
  const skill = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'skills', 'coordinator', 'SKILL.md'), 'utf8');
  assert.match(skill, /save its pictures itself, directly under the backlog folder's `docs\/mockups\/task-<n>\/` \(`backlog\/docs\/mockups\/\.\.\.` by default\)/);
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
const serve = async (t, project, details, env = {}) => {
  const step = { id: 'see', title: 'See', status: 'open', createdAt: new Date().toISOString() };
  fs.writeFileSync(path.join(project.stateDir, 'user-actions.json'), JSON.stringify({ see: step, bare: { ...step, id: 'bare' } }));
  fs.writeFileSync(path.join(project.stateDir, 'details.json'), JSON.stringify(details));
  const server = startScript(project, 'server.js', [], { env });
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

test('the page draws one button per picture that names it to the server, and an SVG as a link to the sandboxed picture', () => {
  const page = fs.readFileSync(path.join(MONITOR_DIR, 'index.html'), 'utf8');
  const code = page.slice(page.indexOf('/* pictures:begin */'), page.indexOf('/* pictures:end */'));
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const pictureThumbs = vm.runInNewContext(`${code}; pictureThumbs`, { esc, tx: (key, { n } = {}) => (n ? `${key}:${n}` : key), ico: (name) => `<i>${name}</i>`, URLSearchParams });
  const a = shot('a b.png');
  const html = pictureThumbs('see', [{ name: 'a b.png', src: `/api/picture?p=${encodeURIComponent(a)}&v=1` }, { name: 'v.svg', src: '/api/picture?p=v&v=2' }]);
  assert.equal(html.match(/<button /g).length, 1);
  assert.match(html, new RegExp(`<button type="button" class="pics" data-key="picture:see:0" title="a b\\.png" aria-label="pic\\.openIn" data-open-picture="${a}"><i>external</i>pic\\.n:1</button>`));
  assert.match(html, /<a class="pics" data-key="picture:see:1" title="v\.svg" aria-label="pic\.openTab" href="\/api\/picture\?p=v&amp;v=2" target="_blank" rel="noopener"><i>external<\/i>pic\.n:2<\/a>/);
  assert.ok(!/<img|data-view-pictures|copy/.test(html), 'no thumbnail, no viewer, no copy button');
  assert.equal(pictureThumbs('see', undefined), '');
  assert.equal(pictureThumbs('see', []), '');
  // the viewer is gone with everything that was only its own
  for (const gone of ['openViewer', 'class="dlg viewer"', '.vstage', '--view-bg', 'data-view-pictures', "matches?.('img[data-picture]')"]) assert.ok(!page.includes(gone), gone);
  assert.match(page, /fetch\('\/api\/picture\/open', \{ method: 'POST', headers: \{ 'Content-Type': 'application\/json', 'X-AgentDesk': '1' \}/);
  assert.match(page, /showToast\(tx\('pic\.openFail'\)\)/);
});

test('the picture words are in both languages, and the viewer words are gone', () => {
  const i18n = fs.readFileSync(path.join(MONITOR_DIR, 'i18n.js'), 'utf8');
  for (const [key, ar, en] of [['pic.n', 'صورة {n}', 'Picture {n}'], ['pic.openIn', 'فتح {name} في تطبيق الصور', 'Open {name} in the photos app'], ['pic.openTab', 'فتح {name} في لسان جديد', 'Open {name} in a new tab'], ['pic.openFail', 'تعذر فتح الصورة على الجهاز', 'Could not open the picture on this computer']]) {
    assert.ok(i18n.includes(`'${key}': '${ar}'`), `${key} ar`);
    assert.ok(i18n.includes(`'${key}': '${en}'`), `${key} en`);
  }
  for (const gone of ['pic.open', 'pic.viewer', 'pic.count', 'pic.close', 'pic.prev', 'pic.next']) assert.ok(!i18n.includes(`'${gone}':`), gone);
});

// A stand-in for the photos app: it writes each path it is given to a file, and ends with `code`.
const standInOpener = (code = 0) => {
  const dir = tmpDir('agentdesk-opener-');
  const log = path.join(dir, 'opened.log');
  const program = path.join(dir, 'opener.sh');
  fs.writeFileSync(program, `#!/bin/sh\nprintf '%s\\n' "$1" >> '${log}'\nexit ${code}\n`, { mode: 0o755 });
  return { program, opened: () => { try { return fs.readFileSync(log, 'utf8').split('\n').filter(Boolean); } catch { return []; } } };
};

test('openInViewer hands only an absolute openable file to the program, as one argument and with no shell', async () => {
  const { openInViewer } = require('../plugin/monitor/lib/card-pictures');
  const calls = [];
  const run = (program, args, done) => { calls.push([program, args]); done(null); };
  assert.equal(await openInViewer('/p/a.png', { platform: 'darwin', run }), true);
  assert.equal(await openInViewer('/p/a.JPG', { platform: 'linux', run }), true);
  assert.equal(await openInViewer('C:\\p\\a.webp', { platform: 'win32', run: (program, args, done) => { calls.push([program, args]); done(Object.assign(new Error('x'), { code: 1 })); } }), process.platform === 'win32');
  assert.deepEqual(calls.slice(0, 2), [['/usr/bin/open', ['/p/a.png']], ['xdg-open', ['/p/a.JPG']]]);
  for (const file of ['/p/v.svg', '/p/v.SVG', 'p/a.png', '/p/a.png.sh', 7, undefined]) assert.equal(await openInViewer(file, { run: () => assert.fail(String(file)) }), false, String(file));
  assert.equal(await openInViewer('/p/a.png', { platform: 'darwin', run: (p, a, done) => done(new Error('no')) }), false);
  assert.equal(await openInViewer('/p/a.png', { run: () => { throw new Error('ENOENT'); } }), false);
  assert.equal(await openInViewer('/p/a.png', { run: () => {}, waitMs: 20 }), true, 'an opener that stays counts as opened');
  const page = fs.readFileSync(path.join(MONITOR_DIR, 'lib', 'card-pictures.js'), 'utf8');
  assert.ok(!/process\.env/.test(page), 'the library reads no setting of its own');
  assert.ok(!/\bexec\(|spawn\(|shell:\s*true/.test(page), 'no shell');
});

test('POST /api/picture/open opens a listed picture with the page proofs, and refuses everything else', { skip: process.platform === 'win32' && 'the stand-in opener is a sh script' }, async (t) => {
  const project = await servedProject();
  const at = (name) => path.join(project.root, shot(name));
  fs.writeFileSync(at('v.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  fs.symlinkSync(at('v.svg'), at('svgalias.png'));
  fs.symlinkSync(path.join(project.root, 'outside.png'), at('out.png'));
  const opener = standInOpener();
  const listed = [shot('a.png'), shot('v.svg'), shot('svgalias.png'), shot('out.png'), shot('gone.png')];
  const { cookie } = await serve(t, project, { see: { pictures: listed }, y: { pictures: ['outside.png', `${docs}/../../outside.png`] } }, { AGENTDESK_PICTURE_OPENER: opener.program });
  const base = `http://127.0.0.1:${project.port}`;
  const post = async (body, { headers = {}, method = 'POST', raw } = {}) => {
    const res = await fetch(`${base}/api/picture/open`, { method, headers: { 'Content-Type': 'application/json', Origin: base, 'X-AgentDesk': '1', Cookie: cookie, ...headers }, ...(method === 'GET' ? {} : { body: raw ?? JSON.stringify(body) }) });
    return res.status;
  };
  assert.equal(await post({ picture: shot('a.png') }), 200);
  assert.deepEqual(opener.opened(), [fs.realpathSync(at('a.png'))]);
  const good = { picture: shot('a.png') };
  const refusals = [
    ['another origin', good, { headers: { Origin: 'http://evil.example' } }, 403],
    ['no origin', good, { headers: { Origin: '' } }, 403],
    ['no header', good, { headers: { 'X-AgentDesk': '' } }, 403],
    ['no token', good, { headers: { Cookie: '' } }, 403],
    ['another token', good, { headers: { Cookie: `agentdesk_token_${project.port}=${'0'.repeat(32)}` } }, 403],
    ['not JSON', good, { headers: { 'Content-Type': 'text/plain' } }, 415],
    ['a form', good, { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }, 415],
    ['GET', good, { method: 'GET' }, 405],
    ['broken JSON', null, { raw: '{"picture":' }, 400],
    ['unlisted', { picture: shot('b.JPG') }, {}, 404],
    ['another spelling', { picture: `./${shot('a.png')}` }, {}, 404],
    ['traversal', { picture: `${docs}/../../outside.png` }, {}, 404],
    ['traversal in the folder', { picture: `${docs}/shots/../shots/a.png` }, {}, 404],
    ['absolute', { picture: at('a.png') }, {}, 404],
    ['listed outside backlog/docs', { picture: 'outside.png' }, {}, 404],
    ['a link out', { picture: shot('out.png') }, {}, 404],
    ['gone', { picture: shot('gone.png') }, {}, 404],
    ['SVG', { picture: shot('v.svg') }, {}, 415],
    ['a png name on an SVG', { picture: shot('svgalias.png') }, {}, 415],
    ['a number', { picture: 7 }, {}, 400],
    ['a list', { picture: [shot('a.png')] }, {}, 400],
    ['an object', { picture: { toString: shot('a.png') } }, {}, 400],
    ['nothing', {}, {}, 400],
    ['a bare string', shot('a.png'), {}, 400],
    ['null', null, {}, 400],
  ];
  for (const [what, body, options, status] of refusals) assert.equal(await post(body, options), status, what);
  const wrongHost = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: project.port, path: '/api/picture/open', method: 'POST', headers: { host: 'evil.example', origin: base, 'x-agentdesk': '1', cookie, 'content-type': 'application/json' } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end(JSON.stringify(good));
  });
  assert.equal(wrongHost, 403, 'another host');
  assert.deepEqual(opener.opened(), [fs.realpathSync(at('a.png'))], 'nothing else was opened');
});

test('POST /api/picture/open answers 500 when the opener fails, and a replay instance refuses', { skip: process.platform === 'win32' && 'the stand-in opener is a sh script' }, async (t) => {
  const failing = standInOpener(3);
  const project = await servedProject();
  const { cookie } = await serve(t, project, { see: { pictures: [shot('a.png')] } }, { AGENTDESK_PICTURE_OPENER: failing.program });
  const post = async (port, cookieHeader) => (await fetch(`http://127.0.0.1:${port}/api/picture/open`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}`, 'X-AgentDesk': '1', Cookie: cookieHeader }, body: JSON.stringify({ picture: shot('a.png') }) })).status;
  assert.equal(await post(project.port, cookie), 500);
  assert.equal(failing.opened().length, 1);
  const replayed = await servedProject();
  const opener = standInOpener();
  const replay = await serve(t, replayed, { see: { pictures: [shot('a.png')] } }, { AGENTDESK_PICTURE_OPENER: opener.program, MONITOR_REPLAY: '{}' });
  assert.equal(await post(replayed.port, replay.cookie), 403);
  assert.deepEqual(opener.opened(), []);
});

test('every plugin script this change touches passes node --check', () => {
  for (const file of ['mcp/server.js', 'monitor/server.js', 'monitor/card.js', 'monitor/i18n.js', 'monitor/lib/card-pictures.js']) {
    const out = spawnSync(process.execPath, ['--check', path.join(PLUGIN_DIR, file)], { encoding: 'utf8' });
    assert.equal(out.status, 0, `${file}: ${out.stderr}`);
  }
  const page = fs.readFileSync(path.join(MONITOR_DIR, 'index.html'), 'utf8');
  assert.match(page, /\.pics \{[^}]*background: var\(--panel\); box-shadow: inset 0 0 0 1px var\(--line-2\)/, 'the SVG link is framed like the buttons');
});

test('a relative opener setting is ignored: only an absolute program set at the server start stands in', () => {
  const server = fs.readFileSync(path.join(MONITOR_DIR, 'server.js'), 'utf8');
  assert.match(server, /const PICTURE_OPENER = path\.isAbsolute\(process\.env\.AGENTDESK_PICTURE_OPENER \|\| ''\) \? process\.env\.AGENTDESK_PICTURE_OPENER : '';/);
  assert.equal(server.split('\n').filter((line) => line.includes('process.env.AGENTDESK_PICTURE_OPENER')).length, 1, 'read in one place only');
  assert.match(server, /openInViewer\(file, \{ opener: PICTURE_OPENER \}\)/);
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
