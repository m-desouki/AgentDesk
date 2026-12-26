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

test('the page draws one row per picture: the file name and a button that copies the open command (macOS) or the path', () => {
  const page = fs.readFileSync(path.join(MONITOR_DIR, 'index.html'), 'utf8');
  const code = page.slice(page.indexOf('/* pictures:begin */'), page.indexOf('/* pictures:end */'));
  const { openCommand, pictureRows } = vm.runInNewContext(`${code}; ({ openCommand, pictureRows })`, { esc: (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])), tx: (key) => key });
  assert.equal(openCommand('/p/my docs/a.png', 'darwin'), 'open "/p/my docs/a.png"');
  assert.equal(openCommand('/p/my docs/a.png', 'linux'), '/p/my docs/a.png');
  // what a shell would still read inside double quotes comes back as the one word it is
  const hostile = `/p/$(id) \`x\` "y" it's !\\a.png`;
  const echoed = spawnSync('sh', ['-c', `printf %s ${openCommand(hostile, 'darwin').slice('open '.length)}`], { encoding: 'utf8', cwd: tmpDir() });
  if (!echoed.error) assert.equal(echoed.stdout, hostile);
  const rows = pictureRows([{ name: 'a.png', path: '/p/a.png' }, { name: 'b.png', path: '/p/b.png' }], 'darwin');
  assert.equal(rows.match(/<div class="cmd">/g).length, 2);
  assert.match(rows, /<code title="open &quot;\/p\/a\.png&quot;">a\.png<\/code><button type="button" class="act copy" data-cmd="open &quot;\/p\/a\.png&quot;">btn\.copyOpen<\/button>/);
  assert.match(pictureRows([{ name: 'a.png', path: '/p/a.png' }], 'win32'), /data-cmd="\/p\/a\.png">btn\.copyPath</);
  assert.equal(pictureRows(undefined, 'darwin'), '');
  assert.ok(!/<img|src=/.test(rows), 'no picture is loaded');
});
