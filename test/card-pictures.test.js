// A card's "pictures": image files under backlog/docs, checked by card.js, served with their absolute paths, and drawn by the page
// as one row each with a button that copies the command that opens it. No picture is shown.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
const { MONITOR_DIR, PLUGIN_DIR, makeProject, projectEnv, readJson, runScript, startScript, waitFor, tmpDir } = require('./helpers');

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

test('the state gives each card its pictures with absolute paths, and leaves out a stored path outside backlog/docs', async (t) => {
  const port = await new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port: free } = s.address(); s.close(() => resolve(free)); }); });
  const project = projectOf({ port });
  const step = { id: 'see', title: 'See', status: 'open', createdAt: new Date().toISOString() };
  fs.writeFileSync(path.join(project.stateDir, 'user-actions.json'), JSON.stringify({ see: step, bare: { ...step, id: 'bare' } }));
  fs.writeFileSync(path.join(project.stateDir, 'details.json'), JSON.stringify({ see: { pictures: [shot('a.png'), 'outside.png', '../x.png', 3] } }));
  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  const { userActions } = await (await fetch(`${base}/api/state`)).json();
  const byId = Object.fromEntries(userActions.map((a) => [a.id, a]));
  assert.deepEqual(byId.see.pictures.map((p) => p.name), ['a.png']);
  assert.equal(fs.realpathSync(byId.see.pictures[0].path), fs.realpathSync(path.join(project.root, shot('a.png'))));
  assert.equal(byId.bare.pictures, undefined);
});

// How PowerShell reads a single-quoted string that is the whole of `text`: any of ' \u2018 \u2019 \u201a \u201b opens and closes
// it, and two of them in a row inside it are one. Anything left after the closing quote would be more PowerShell: null then.
const PS_SINGLE = /['\u2018\u2019\u201a\u201b]/;
const readPowershellLiteral = (text) => {
  if (!PS_SINGLE.test(text[0])) return null;
  let out = '';
  for (let i = 1; i < text.length; i += 1) {
    if (!PS_SINGLE.test(text[i])) { out += text[i]; continue; }
    if (i + 1 < text.length && PS_SINGLE.test(text[i + 1])) { out += text[i]; i += 1; continue; }
    return i === text.length - 1 ? out : null;
  }
  return null;
};

test('the page draws one row per picture: the file name and a button that copies the open command (macOS) or the path', () => {
  const page = fs.readFileSync(path.join(MONITOR_DIR, 'index.html'), 'utf8');
  const code = page.slice(page.indexOf('/* pictures:begin */'), page.indexOf('/* pictures:end */'));
  const { openCommand, pictureRows } = vm.runInNewContext(`${code}; ({ openCommand, pictureRows })`, { esc: (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])), tx: (key) => key });
  assert.equal(openCommand('/p/my docs/a.png', 'darwin'), 'open "/p/my docs/a.png"');
  assert.equal(openCommand('/p/my docs/a.png', 'linux'), "'/p/my docs/a.png'");
  assert.equal(openCommand('C:\\p\\my docs&\\a.png', 'win32'), '"C:\\p\\my docs&\\a.png"');
  // Windows: what double quotes hold in both cmd and PowerShell stays a quoted path, as before
  for (const root of ['C:\\My (work)', 'C:\\a & b ^c', "C:\\it's", 'C:\\it\u2019s \u2018x\u2019']) assert.equal(openCommand(`${root}\\a.png`, 'win32'), `"${root}\\a.png"`);
  // a path with what cmd or PowerShell still reads inside them is copied as an encoded command: letters, digits, + / = only
  const btoa = (text) => Buffer.from(text, 'latin1').toString('base64');
  const encoded = vm.runInNewContext(`${code}; openCommand`, { btoa, esc: (s) => s, tx: (key) => key });
  for (const root of ['C:\\100% $(x) `y` !z! ^w & (v)', "C:\\$it's \u2018a\u2019 \u201ab\u201b", 'C:\\\u201cq\u201d \u201eq %PATH%', 'C:\\$env:USERPROFILE\\x\'; calc; \'']) {
    const picture = `${root}\\shot.png`;
    const command = encoded(picture, 'win32');
    const [, base64] = command.match(/^powershell -NoProfile -EncodedCommand ([A-Za-z0-9+/=]+)$/) || [];
    assert.ok(base64, command);
    const script = Buffer.from(base64, 'base64').toString('utf16le');
    const [, literal] = script.match(/^Invoke-Item -LiteralPath (.*)$/s) || [];
    assert.equal(readPowershellLiteral(literal), picture, script);
  }
  // what a shell would still read inside double quotes comes back as the one word it is
  const hostile = `/p/$(id) \`x\` "y" it's !\\a.png`;
  const echoed = spawnSync('sh', ['-c', `printf %s ${openCommand(hostile, 'darwin').slice('open '.length)}`], { encoding: 'utf8', cwd: tmpDir() });
  const pasted = spawnSync('sh', ['-c', `printf %s ${openCommand(hostile, 'linux')}`], { encoding: 'utf8', cwd: tmpDir() });
  if (!echoed.error) assert.deepEqual([echoed.stdout, pasted.stdout], [hostile, hostile]);
  const rows = pictureRows([{ name: 'a.png', path: '/p/a.png' }, { name: 'b.png', path: '/p/b.png' }], 'darwin');
  assert.equal(rows.match(/<div class="cmd">/g).length, 2);
  assert.match(rows, /<code title="open &quot;\/p\/a\.png&quot;">a\.png<\/code><button type="button" class="act copy" data-cmd="open &quot;\/p\/a\.png&quot;">btn\.copyOpen<\/button>/);
  assert.match(pictureRows([{ name: 'a.png', path: '/p/a.png' }], 'win32'), /data-cmd="&quot;\/p\/a\.png&quot;">btn\.copyPath</);
  const windowsRow = vm.runInNewContext(`${code}; pictureRows`, { btoa, esc: (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])), tx: (key) => key })([{ name: 'a.png', path: 'C:\\100%\\a.png' }], 'win32');
  assert.match(windowsRow, /<code title="Invoke-Item -LiteralPath 'C:\\100%\\a\.png'">a\.png<\/code><button type="button" class="act copy" data-cmd="powershell -NoProfile -EncodedCommand [A-Za-z0-9+\/=]+">btn\.copyOpen</);
  assert.equal(pictureRows(undefined, 'darwin'), '');
  assert.ok(!/<img|src=/.test(rows), 'no picture is loaded');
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
  assert.deepEqual(shown, [{ name: 'alias.png', path: fs.realpathSync(at('a.png')) }]);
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
