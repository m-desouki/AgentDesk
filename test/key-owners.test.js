// One Console key works for one project (lib/key-owners.js, lib/console-key.js, credit-key.js). Stand-in programs only: no keychain, no window, made-up keys.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { makeProject, projectEnv, runScript, tmpDir, waitFor, git } = require('./helpers');
const { makeTools } = require('./support/credit-tools');
const { createConsoleKey } = require('../plugin/monitor/lib/console-key');
const { createKeyOwner, ownersFile } = require('../plugin/monitor/lib/key-owners');
const { createCreditService } = require('../plugin/monitor/lib/credit-service');
const { creditFile, readCredit, changeCredit } = require('../plugin/monitor/lib/credit-spend');
const { waitingMonitors, giveKey } = require('../plugin/monitor/lib/key-hand-over');

const KEY = `sk-ant-api03-${'Fake_Key-0123456789abcdef'.repeat(3)}`;
const OTHER_KEY = `sk-ant-api03-${'Else_Key-fedcba9876543210'.repeat(3)}`;
const isRoot = Boolean(process.getuid) && process.getuid() === 0;
const used = (project) => (e) => e.code === 'key-used' && e.project === project && !String(e.stack).includes('Fake_Key');
const setUp = ({ platform = 'darwin' } = {}) => {
  const env = { AGENTDESK_HOME: path.join(tmpDir('credit-home-'), 'desk') }; const tools = makeTools(tmpDir());
  const root = tmpDir('shop-'); const other = tmpDir('blog-');
  const keyOf = (folder, name, more = {}) => createConsoleKey({ root: folder, name, env, platform, programs: platform === 'darwin' ? tools.mac : tools.linux, ...more });
  const file = ownersFile(root, env); const record = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  return { env, tools, root, other, keyOf, shop: keyOf(root, 'Shop'), blog: keyOf(other, 'Blog'), file, record };
};
const saved = async (...keys) => Promise.all(keys.map(async (key) => (await key.status()).saved));

for (const platform of ['darwin', 'linux']) {
  test(`each project has its own item, named as its credit record is; one key is refused in a second project (${platform})`, async () => {
    const { env, tools, root, shop, blog, file, record } = setUp({ platform });
    await shop.save(KEY);
    assert.deepEqual(await saved(shop, blog), [true, false]);
    await assert.rejects(blog.save(KEY), used('Shop'));
    assert.deepEqual([await saved(shop, blog), tools.items()], [[true, false], [KEY]]);
    await blog.save(OTHER_KEY);
    assert.deepEqual([await shop.readAfterYes('?', 'Yes'), await blog.readAfterYes('?', 'Yes')], [KEY, OTHER_KEY]);
    const id = path.basename(creditFile(root, env), '.json');
    assert.ok(fs.readdirSync(tools.dir).includes(`item-agentdesk-${id}-a`));
    assert.deepEqual([fs.statSync(file).mode & 0o777, fs.statSync(path.dirname(file)).mode & 0o777], [0o600, 0o700]);
    const text = fs.readFileSync(file, 'utf8');
    for (const key of [KEY, OTHER_KEY]) for (let i = 7; i + 12 <= key.length; i += 4) assert.equal(text.includes(key.slice(i, i + 12)), false);
    // the print is of this computer: with another salt it is another one
    assert.notEqual(record().projects[id].held.print, require('crypto').createHash('sha256').update(KEY).digest('hex'));
    // deleting one leaves the other, and frees the key
    await shop.remove();
    assert.deepEqual([await saved(shop, blog), tools.items()], [[false, true], [OTHER_KEY]]);
    await blog.save(KEY);
    assert.deepEqual(tools.items(), [KEY], 'the item it had before is gone too');
    await shop.save(OTHER_KEY); // free since blog replaced it
    assert.deepEqual(await saved(shop, blog), [true, true]);
  });
}

test('another project\'s item is never read to compare', async () => {
  const { tools, shop, blog } = setUp();
  await shop.save(KEY);
  const before = tools.calls('security').length;
  await assert.rejects(blog.save(KEY), used('Shop'));
  assert.deepEqual([tools.calls('security').slice(before), tools.asked()], [[], []]);
});

test('a save that fails, is cancelled or is refused leaves nothing and keeps the older key', async () => {
  const { tools, shop, blog, record } = setUp();
  await shop.save(KEY); await blog.save(OTHER_KEY);
  const before = record(); const NEW = `${KEY}x`;
  for (const [plan, code] of [[{ typed: NEW, storeFails: true }, 'not-saved'], [{}, 'refused'], [{ typed: '' }, 'no-answer'], [{ typed: 'hello' }, 'key-shape'], [{ typed: OTHER_KEY }, 'key-used']]) {
    tools.plan(plan);
    await assert.rejects(shop.addFromDialog(), { code });
    assert.deepEqual([record(), tools.items().sort()], [before, [KEY, OTHER_KEY].sort()], code);
  }
  tools.plan({});
  assert.equal(await shop.readAfterYes('?', 'Yes'), KEY);
  await blog.save(NEW); // nothing of the failed save holds it
});

test('the window that took the key says which project uses it, in the language of the page', async () => {
  const { tools, shop, other, keyOf } = setUp();
  await shop.save(KEY); tools.plan({ typed: KEY });
  for (const [language, words] of [['en', /Another project uses this key: .?Shop.?\. Make a new key for this project in Console/], ['ar', /هذا المفتاح لمشروع آخر: .?Shop.?\. أنشئ في Console مفتاحا جديدا/]]) {
    await assert.rejects(keyOf(other, 'Blog', { language }).addFromDialog(), used('Shop'));
    assert.match(tools.calls('osascript').at(-1).input, words);
  }
});

// One process per project, all at the same moment.
const SAVE = "const { createConsoleKey } = require(process.env.LIB); createConsoleKey({ root: process.env.ROOT, name: process.env.NAME, platform: 'darwin', programs: JSON.parse(process.env.PROGRAMS) }).save(process.env.KEY).then(() => console.log('saved'), (e) => console.log(e.code));";
test('two projects that save one key at the same moment: one of them gets it', async () => {
  const { env, tools } = setUp(); tools.plan({ storeMs: 700 });
  const answers = await Promise.all(['one', 'two', 'three', 'four'].map((name) => new Promise((resolve) => {
    const child = spawn(process.execPath, ['-e', SAVE], { env: { ...process.env, ...env, LIB: path.join(__dirname, '..', 'plugin', 'monitor', 'lib', 'console-key.js'), ROOT: tmpDir(), NAME: name, KEY, PROGRAMS: JSON.stringify(tools.mac) } });
    let out = ''; child.stdout.on('data', (chunk) => { out += chunk; }); child.on('close', () => resolve(out.trim()));
  })));
  assert.deepEqual([answers.sort(), tools.items()], [['key-used', 'key-used', 'key-used', 'saved'], [KEY]]);
});

test('a save that was cut short holds the key only while its process is there; one that took too long does not get a key that is taken since', () => {
  const { env, root, other, file, record } = setUp();
  const [shop, blog] = [createKeyOwner({ root, name: 'Shop', env }), createKeyOwner({ root: other, name: 'Blog', env })];
  const change = (work) => { const now = record(); work(Object.values(now.projects).find((entry) => entry.name === 'Shop').next); fs.writeFileSync(file, JSON.stringify(now)); };
  const { token } = shop.take(KEY);
  assert.throws(() => blog.take(KEY), used('Shop'));
  assert.throws(() => shop.take(OTHER_KEY), { code: 'busy' });
  change((next) => { next.at = new Date(Date.now() - 3 * 60 * 1000).toISOString(); });
  const late = blog.take(KEY);
  assert.throws(() => shop.keep(token, 'keychain'), used('Blog'));
  blog.giveBack(late.token);
  change((next) => { next.at = new Date().toISOString(); next.pid = 2 ** 30; });
  blog.take(KEY);
});

test('a project whose folder is gone does not hold its key for ever, and its item goes when the key is saved elsewhere', async () => {
  const { tools, root, shop, blog, record } = setUp();
  await shop.save(KEY);
  const away = `${root}-away`; fs.renameSync(root, away);
  tools.plan({ storeFails: true });
  await assert.rejects(blog.save(KEY), { code: 'not-saved' });
  assert.deepEqual(tools.items(), [KEY], 'a save that fails takes nothing from it');
  tools.plan({});
  await blog.save(KEY);
  assert.deepEqual([tools.items(), Object.values(record().projects).map(({ name }) => name)], [[KEY], ['Blog']]);
  fs.renameSync(away, root); // a disk that is connected again
  assert.deepEqual(await saved(shop, blog), [false, true]);
  await assert.rejects(shop.save(KEY), used('Blog'));
});

test('a record that cannot be read or holds something else: refused with a reason, nothing is guessed or written', { skip: isRoot }, async () => {
  const { tools, shop, blog, file, record } = setUp();
  await shop.save(KEY);
  const good = record(); const entry = Object.values(good.projects)[0];
  const bad = ['', '{', '[]', '{}', JSON.stringify({ ...good, salt: '' }), JSON.stringify({ ...good, projects: { x: { ...entry, held: { ...entry.held, print: 'short' } } } }), JSON.stringify({ ...good, projects: { x: { ...entry, held: { ...entry.held, since: 'soon' } } } })];
  const refuses = async (what) => {
    const calls = tools.calls().length;
    for (const work of [() => blog.save(KEY), () => shop.save(OTHER_KEY), () => shop.addFromDialog(), () => shop.remove(), () => shop.readAfterYes('?', 'Yes'), () => blog.takeTyped(KEY)]) await assert.rejects(work(), { code: 'key-record' }, what);
    assert.deepEqual([tools.calls().length, await saved(shop)], [calls, [false]], what);
  };
  for (const text of bad) { fs.writeFileSync(file, text); await refuses(text.slice(0, 40)); assert.equal(fs.readFileSync(file, 'utf8'), text); }
  fs.writeFileSync(file, JSON.stringify(good)); fs.chmodSync(file, 0);
  await refuses('no right to read it');
  fs.chmodSync(file, 0o600);
  assert.deepEqual(await saved(shop), [true]);
});

const typedService = (t, env, name) => {
  const project = makeProject({ withGit: true });
  const service = createCreditService({ name, root: project.root, repo: project.root, stateDir: project.stateDir, worktreesDir: path.join(project.root, 'worktrees'), base: 'main', language: 'en', env, claude: '',
    consoleKey: createConsoleKey({ root: project.root, name, env, platform: 'linux', programs: {} }), lookMs: 50, work: () => ({ agents: 1 }), findTasks: async () => ({ fit: [], unlabelled: 0 }), readTask: async () => null, post: () => {} });
  t.after(() => service.close());
  const ask = async (body) => { await service.handle('setting', body, { hasCookie: true }); return waitFor(() => waitingMonitors(env).find((waiting) => waiting.project === name), { what: 'the question' }); };
  const isReady = async () => (await service.state()).isReady;
  return { project, service, ask, isReady };
};
test('a key that is only typed: refused for a second project with that project\'s name, and the question goes on waiting', async (t) => {
  const { env } = setUp(); const shop = typedService(t, env, 'Shop'); const blog = typedService(t, env, 'Blog');
  assert.equal(await giveKey(await shop.ask({ enabled: true }), KEY), true);
  await waitFor(shop.isReady, { what: 'the yes' });
  const question = await blog.ask({ enabled: true });
  await assert.rejects(giveKey(question, KEY), used('Shop'));
  assert.equal(await giveKey(question, OTHER_KEY), true);
  await waitFor(blog.isReady, { what: 'the second yes' });
  // another key for a higher limit: that yes holds, and the first key is free
  assert.equal(await giveKey(await shop.ask({ capUsd: 50 }), `${KEY}x`), true);
  await waitFor(async () => (await shop.service.state()).capUsd === 50, { what: 'the limit' });
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  assert.equal(await shop.isReady(), true);
  // it stays the project's when its server ends, until it is deleted there
  blog.service.close();
  const third = typedService(t, env, 'Third'); const again = await third.ask({ enabled: true });
  await assert.rejects(giveKey(again, OTHER_KEY), used('Blog'));
  const deleted = runScript(blog.project, 'credit-key.js', ['delete'], { env });
  assert.deepEqual([deleted.status, deleted.stdout], [0, 'This project uses no key now. The key it had can be used in another project.\n']);
  assert.equal(await giveKey(again, OTHER_KEY), true);
  // deleted while its server works with it: that ends
  runScript(third.project, 'credit-key.js', ['delete'], { env });
  await waitFor(async () => !(await third.isReady()), { what: 'the end of the yes' });
});

test('credit-key: status and delete are about the project of the folder, and a worktree is its project', async () => {
  const { env, tools } = setUp(); const project = makeProject({ withGit: true, config: { name: 'Shop' } }); const other = makeProject({ config: { name: 'متجر' } });
  const given = { ...env, NODE_OPTIONS: `--require ${path.join(__dirname, 'support', 'credit-tools.js')}`, CREDIT_TOOLS: JSON.stringify({ platform: 'darwin', programs: tools.mac }) };
  const worktree = path.join(tmpDir(), 'tree'); git(project.root, 'worktree', 'add', '-q', worktree);
  await createConsoleKey({ root: project.root, name: 'Shop', env, platform: 'darwin', programs: tools.mac }).save(KEY);
  const run = (at, verb, cwd = at.root) => { const { status, stdout } = runScript(at, 'credit-key.js', [verb], { env: given, cwd }); return `${status} ${stdout}`; };
  assert.match(run(project, 'status', worktree), /^0 A Console key for this project is saved on this computer since \d{4}-/);
  assert.match(run(other, 'status'), /^0 No Console key is saved for this project\./);
  assert.match(run(other, 'delete'), /^0 This project uses no key now/);
  assert.match(run(project, 'status', tmpDir()), /^1 No AgentDesk project can be read in this folder/);
  assert.deepEqual(tools.items(), [KEY]);
  changeCredit(project.root, { enabled: true, capUsd: 50 }, env);
  assert.match(run(project, 'delete', worktree), /^0 This project uses no key now/);
  assert.deepEqual([readCredit(project.root, env).enabled, readCredit(project.root, env).capUsd], [false, 50], 'with no monitor running too, the work is off and the limit stays');
  assert.deepEqual(tools.items(), []);
  fs.writeFileSync(ownersFile(project.root, env), '{');
  for (const verb of ['status', 'delete']) assert.match(run(project, verb), /^1 The list of which project uses which key cannot be read[\s\S]*what was spent with it before no longer counts, in this project and in the others/);
});

const hasTerminal = require('child_process').spawnSync('python3', ['-c', 'import pty; pty.openpty()']).status === 0;
test('credit-key add in a real terminal says which project uses the key and what to do, in plain ASCII', { skip: !hasTerminal && 'no pseudo-terminal here' }, async () => {
  const { env, tools } = setUp(); const project = makeProject({ config: { name: 'Blog' } });
  const given = { ...projectEnv(project, env), NODE_OPTIONS: `${process.env.NODE_OPTIONS} --require ${path.join(__dirname, 'support', 'credit-tools.js')}`, CREDIT_TOOLS: JSON.stringify({ platform: 'darwin', programs: tools.mac }) };
  const add = (key) => new Promise((resolve) => {
    const child = spawn('python3', [path.join(__dirname, 'support', 'terminal.py'), JSON.stringify([['Key: ', `${key}\r`]]), process.execPath, path.join(__dirname, '..', 'plugin', 'monitor', 'credit-key.js'), 'add'], { cwd: project.root, env: given, timeout: 60000 });
    let out = ''; child.stdout.setEncoding('utf8').on('data', (chunk) => { out += chunk; }); child.on('close', (status) => resolve({ status, out }));
  });
  for (const [name, shown] of [['Shop', 'Shop'], ['متجر', 'shop-']]) {
    const owner = createConsoleKey({ root: tmpDir('shop-'), name, env, platform: 'darwin', programs: tools.mac });
    await owner.save(KEY);
    const { status, out } = await add(KEY);
    assert.equal(status, 1);
    assert.ok(out.includes(`Another project uses this key: ${shown}`), out);
    assert.match(out, /Make a new key for this project in Console, or first delete it in that project:[\s\S]*credit-key delete/);
    assert.equal(/[^\x00-\x7f]|Fake_Key/.test(out), false);
    await owner.remove();
  }
  assert.equal((await add(KEY)).status, 0);
});

test('the server\'s answer names the other project, and nothing of the record is in an answer', async (t) => {
  const { env, tools, shop, record } = setUp(); await shop.save(KEY); tools.plan({ typed: KEY });
  const project = makeProject();
  const service = createCreditService({ name: 'Blog', root: project.root, repo: project.root, stateDir: project.stateDir, worktreesDir: path.join(project.root, 'worktrees'), language: 'en', env, claude: '',
    consoleKey: createConsoleKey({ root: project.root, name: 'Blog', env, platform: 'darwin', programs: tools.mac }), work: () => ({ agents: 1 }), findTasks: async () => ({ fit: [], unlabelled: 0 }), readTask: async () => null, post: () => {} });
  t.after(() => service.close());
  assert.deepEqual(await service.handle('key', { do: 'add' }, { hasCookie: true }), [409, { error: 'key-used', project: 'Shop' }]);
  const said = JSON.stringify(await service.state()); const { salt, projects } = record();
  for (const secret of [salt, ...Object.values(projects).map(({ held }) => held.print)]) assert.equal(said.includes(secret), false);
});
