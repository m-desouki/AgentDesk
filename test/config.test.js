const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { git, makeProject, runScript, tmpDir } = require('./helpers');
const { loadConfig, findConfigFile, mainCheckoutOf, isTooWideRoot, MonitorConfigError } = require('../plugin/monitor/lib/config');

const NO_ENV = {};

test('a committed config copied into a linked worktree resolves to the main project, so state is not split', () => {
  const project = makeProject({ withGit: true }); // .claude/monitor.json is committed
  const worktree = path.join(project.root, 'worktrees', 'TASK-1');
  git(project.root, 'worktree', 'add', '-q', '-b', 'task-1', worktree);
  assert.equal(fs.existsSync(path.join(worktree, '.claude', 'monitor.json')), true, 'the worktree has its own copy of the config');
  assert.equal(mainCheckoutOf(worktree), project.root);
  assert.equal(findConfigFile(path.join(worktree, '.claude')), project.configFile);
  assert.equal(loadConfig({ cwd: worktree, env: NO_ENV }).stateDir, project.stateDir);
  // end to end: a feed line posted from inside the worktree lands in the project's feed
  const posted = runScript(project, 'feed.js', ['hello from the worktree'], { cwd: worktree });
  assert.equal(posted.status, 0, posted.stderr);
  assert.match(fs.readFileSync(path.join(project.stateDir, 'feed.jsonl'), 'utf8'), /hello from the worktree/);
  assert.equal(fs.existsSync(path.join(worktree, '.monitor')), false);
});

test('a worktree outside the project folder, and a config above the repo, still find the project', () => {
  const outer = makeProject({ config: { repo: 'app' } });
  const repo = path.join(outer.root, 'app');
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a');
  git(repo, 'init', '-q', '-b', 'main'); git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'first');
  const elsewhere = path.join(tmpDir(), 'TASK-2');
  git(repo, 'worktree', 'add', '-q', '-b', 'task-2', elsewhere);
  assert.equal(findConfigFile(elsewhere), outer.configFile);
  assert.equal(mainCheckoutOf(repo), '', 'a main checkout is not a linked worktree');
});

test('a folder that leaves the project through a symlink is refused; one that stays inside is not', () => {
  const refused = (project, pattern = /symlink/) => assert.throws(() => loadConfig({ cwd: project.root, env: NO_ENV }), (e) => e instanceof MonitorConfigError && pattern.test(e.message));
  const link = (project, to, name) => { fs.rmSync(path.join(project.root, name), { recursive: true, force: true }); fs.mkdirSync(path.dirname(path.join(project.root, name)), { recursive: true }); fs.symlinkSync(to, path.join(project.root, name)); };
  const outside = tmpDir();

  const whole = makeProject({}); link(whole, outside, '.monitor'); refused(whole);
  const dangling = makeProject({}); link(dangling, path.join(outside, 'not-there-yet'), '.monitor'); refused(dangling);
  const relative = makeProject({}); link(relative, `../${path.basename(outside)}`, '.monitor'); refused(relative);
  const loop = makeProject({}); link(loop, '.monitor', '.monitor'); refused(loop);
  const map = makeProject({ config: { pages: { map: 'map.html' } } }); link(map, path.join(outside, 'secret.txt'), 'map.html'); refused(map);
  const chain = makeProject({}); link(chain, outside, 'hop'); link(chain, 'hop', '.monitor'); refused(chain);

  // a link inside the state folder carries the writes out just the same
  const feed = makeProject({}); link(feed, path.join(outside, 'feed.jsonl'), '.monitor/state/feed.jsonl'); refused(feed, /feed\.jsonl.*symlink/);
  const log = makeProject({}); link(log, path.join(outside, 'victim.txt'), '.monitor/state/logs/hooks.log'); refused(log, /hooks\.log.*symlink/);
  // "link/.." is the parent of the link's target, not the folder that holds the link
  const dots = makeProject({}); fs.mkdirSync(path.join(outside, 'sub')); link(dots, path.join(outside, 'sub'), 'out'); link(dots, '../../out/../new.jsonl', '.monitor/state/feed.jsonl'); refused(dots, /feed\.jsonl.*symlink/);
  // a project's own subfolder of the state folder is not the monitor's to judge
  const own = makeProject({}); link(own, outside, '.monitor/state/reports/latest'); assert.doesNotThrow(() => loadConfig({ cwd: own.root, env: NO_ENV }));

  const inner = makeProject({}); fs.mkdirSync(path.join(inner.root, 'data')); link(inner, 'data', '.monitor');
  assert.equal(loadConfig({ cwd: inner.root, env: NO_ENV }).stateDir, path.join(inner.root, '.monitor', 'state'), 'the path is kept as configured');

  // the project itself may sit behind a link, and MONITOR_CONFIG is the user's own choice
  const real = makeProject({}); const alias = path.join(tmpDir(), 'alias'); fs.symlinkSync(real.root, alias);
  assert.doesNotThrow(() => loadConfig({ cwd: alias, env: NO_ENV }));
  assert.doesNotThrow(() => loadConfig({ cwd: whole.root, env: { MONITOR_CONFIG: whole.configFile } }));
});

test('a hook writes nothing outside a project whose state folder is a symlink out', () => {
  const project = makeProject({}); const outside = tmpDir();
  fs.rmSync(path.join(project.root, '.monitor'), { recursive: true, force: true });
  fs.symlinkSync(outside, path.join(project.root, '.monitor'));
  const input = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'toolu_1', session_id: 's1', cwd: project.root, tool_input: { description: 'TASK-9 try', prompt: 'x', subagent_type: 'general-purpose' } });
  for (const hook of ['record-agent.js', 'session-guard.js']) {
    require('child_process').spawnSync(process.execPath, [path.join(__dirname, '..', 'plugin', 'hooks', hook)], { input, cwd: project.root, encoding: 'utf8', env: { ...process.env, MONITOR_CONFIG: '', CLAUDE_PROJECT_DIR: project.root } });
  }
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('the launch.json entry is not written through a symlink that leaves the project', () => {
  const { ensureLaunchEntry } = require('../plugin/monitor/lib/launch-config');
  const project = makeProject({}); const target = path.join(tmpDir(), 'launch.json');
  fs.writeFileSync(target, '{}');
  fs.symlinkSync(target, path.join(project.root, '.claude', 'launch.json'));
  assert.match(ensureLaunchEntry({ root: project.root, port: 6400 }).skipped, /symlink/);
  assert.equal(fs.readFileSync(target, 'utf8'), '{}');
});

test('a project config cannot point its folders outside the project; a file named by MONITOR_CONFIG can', () => {
  for (const config of [{ stateDir: '../elsewhere' }, { stateDir: '/tmp/elsewhere' }, { archiveDir: '../x' }, { backlogDir: '../../x' }, { pages: { map: '/etc/hosts' } }, { gate: { testNames: '../names.json' } }, { repo: '..' }, { repo: '/tmp' }, { worktreesDir: '../wt' }]) {
    const project = makeProject({ config });
    assert.throws(() => loadConfig({ cwd: project.root, env: NO_ENV }), (e) => e instanceof MonitorConfigError && /outside the project root/.test(e.message), JSON.stringify(config));
    assert.doesNotThrow(() => loadConfig({ cwd: os.tmpdir(), env: { MONITOR_CONFIG: project.configFile } }));
  }
});

test('the home folder is known by its real path, however HOME or the project root is written', (t) => {
  const dir = fs.realpathSync(tmpDir());
  const [home, link] = [path.join(dir, 'home'), path.join(dir, 'link')];
  fs.mkdirSync(path.join(home, 'shop'), { recursive: true });
  fs.symlinkSync(home, link);
  const before = process.env.HOME;
  t.after(() => { if (before === undefined) delete process.env.HOME; else process.env.HOME = before; });
  for (const written of [home, link, `/${home}`, `${home}/`]) {
    process.env.HOME = written;
    assert.deepEqual([home, link, path.join(home, 'shop'), path.join(link, 'shop'), dir].map(isTooWideRoot), [true, true, false, false, false], written);
  }
  // macOS has a second name for every folder of the data volume, with no link between the two
  const second = `/System/Volumes/Data${home}`;
  if (fs.existsSync(second)) {
    process.env.HOME = home;
    assert.deepEqual([second, path.join(second, 'shop')].map(isTooWideRoot), [true, false]);
  }
  const gone = path.join(dir, 'gone');
  process.env.HOME = gone;
  assert.deepEqual([gone, path.join(gone, 'shop'), home].map(isTooWideRoot), [true, false, false], 'a folder that is not there is compared as written');
});

test('a folder around the account\'s home is no project root either, whatever HOME says; the projects in it and beside it are', (t) => {
  const dir = fs.realpathSync(tmpDir());
  const [users, home] = [path.join(dir, 'users'), path.join(dir, 'users', 'casey')];
  const [shop, beside, scratch] = [path.join(home, 'shop'), path.join(dir, 'srv'), path.join(dir, 'srv', '.home')];
  for (const folder of [shop, scratch]) fs.mkdirSync(folder, { recursive: true });
  fs.symlinkSync(home, path.join(beside, 'casey')); // a link to the home does not put the home in the project
  const before = process.env.HOME;
  t.after(() => { if (before === undefined) delete process.env.HOME; else process.env.HOME = before; });
  let accountIs = home;
  t.mock.method(os, 'userInfo', () => { if (!accountIs) throw new Error('no such user'); return { homedir: accountIs }; });
  const tooWide = (...folders) => folders.map(isTooWideRoot);

  process.env.HOME = scratch;
  assert.deepEqual(tooWide(home, users, dir, scratch), [true, true, true, true]);
  assert.deepEqual(tooWide(shop, beside, path.join(dir, 'user')), [false, false, false], 'also with HOME inside the project');
  const second = '/System/Volumes/Data';
  if (fs.existsSync(second + dir)) assert.deepEqual(tooWide(second, second + users, second + home, second + shop, second + beside), [true, true, true, false, false]);

  accountIs = ''; // an account without an entry, as in some containers: HOME alone is left, and only that folder itself is refused
  process.env.HOME = home;
  assert.deepEqual(tooWide(home, users, shop, beside), [true, false, false, false]);
  process.env.HOME = scratch;
  assert.deepEqual(tooWide('/', scratch, beside, dir), [true, true, false, false], 'HOME inside the project: the project and what is around it stay allowed');

  accountIs = '/';
  process.env.HOME = '/';
  assert.deepEqual(tooWide('/', home, shop, beside, os.tmpdir(), '/opt', '/srv'), [true, false, false, false, false, false, false], 'a home of "/"');
});

test('the home folder or the disk root cannot be a project root', () => {
  assert.equal(isTooWideRoot(os.homedir()), true);
  assert.equal(isTooWideRoot(path.parse(os.homedir()).root), true);
  assert.equal(isTooWideRoot(path.join(os.homedir(), 'some-project')), false);
  const project = makeProject({ config: { root: os.homedir() } });
  assert.throws(() => loadConfig({ cwd: os.tmpdir(), env: { MONITOR_CONFIG: project.configFile } }), /cannot be the home folder/);
});

test('hooks use the session project first and ignore a leftover MONITOR_CONFIG', () => {
  const session = makeProject({ config: { name: 'session-project' } });
  const other = makeProject({ config: { name: 'other-project' } });
  const env = { CLAUDE_PROJECT_DIR: session.root, MONITOR_CONFIG: other.configFile };
  assert.equal(loadConfig({ cwd: other.root, env, forHook: true }).name, 'session-project');
  assert.equal(loadConfig({ cwd: other.root, env: { ...env, AGENTDESK_HOOKS_USE_MONITOR_CONFIG: '1' }, forHook: true }).name, 'other-project');
  assert.equal(loadConfig({ cwd: other.root, env: { ...env, DOCKSTRATOR_HOOKS_USE_MONITOR_CONFIG: '1' }, forHook: true }).name, 'other-project', 'the old variable name is still read');
  assert.equal(loadConfig({ cwd: session.root, env }).name, 'other-project', 'CLI scripts still obey MONITOR_CONFIG');
  assert.equal(loadConfig({ cwd: other.root, env: {}, forHook: true }).name, 'other-project', 'no project dir: the event cwd decides');
});

test('janitor.disposableIgnored adds to the built-in list, it does not replace it', () => {
  const builtIn = ['node_modules', '.next', 'dist', 'build', 'out', 'coverage', '.turbo', '.cache', '.DS_Store'];
  assert.deepEqual(loadConfig({ cwd: makeProject().root, env: NO_ENV }).janitor.disposableIgnored, builtIn);
  const withRuntime = loadConfig({ cwd: makeProject({ config: { janitor: { disposableIgnored: ['runtime', 'node_modules'] } } }).root, env: NO_ENV });
  assert.deepEqual(withRuntime.janitor.disposableIgnored, [...builtIn, 'runtime']);
  assert.throws(() => loadConfig({ cwd: makeProject({ config: { janitor: { disposableIgnored: 'runtime' } } }).root, env: NO_ENV }), /must be a list/);
});

test('janitor.enabled: on by default, off only with a real false; anything else is an error', () => {
  const load = (janitor) => loadConfig({ cwd: makeProject({ config: janitor === undefined ? {} : { janitor } }).root, env: NO_ENV }).janitor.enabled;
  assert.equal(load(undefined), true);
  assert.equal(load({}), true);
  assert.equal(load({ enabled: true }), true);
  assert.equal(load({ enabled: false }), false);
  for (const wrong of ['false', 0, 'off']) assert.throws(() => load({ enabled: wrong }), /janitor\.enabled must be true or false/);
});

test('deploy.backupPattern: a string with {stamp}, or none; anything else is an error', () => {
  const load = (backupPattern) => loadConfig({ cwd: makeProject({ config: { deploy: { backupPattern } } }).root, env: NO_ENV });
  assert.equal(load(undefined).deploy.backupPattern, '');
  assert.equal(load('').deploy.backupPattern, '');
  assert.equal(load('b/{stamp}.gz').deploy.backupPattern, 'b/{stamp}.gz');
  for (const wrong of ['backup.sql', '{Stamp}', 1, true, null, ['{stamp}']]) assert.throws(() => load(wrong), /"deploy\.backupPattern" must be a string that holds \{stamp\}/);
});

test('a full lane given without a command keeps the built-in one', () => {
  const load = (full) => loadConfig({ cwd: makeProject({ config: { gate: { lanes: { full } } } }).root, env: NO_ENV }).gate;
  const partial = load({ usualSeconds: 90 });
  assert.deepEqual([partial.lanes.full.command, partial.lanes.full.usualSeconds, partial.hasOwnLanes], ['npm run verify', 90, false]);
  assert.equal(load({ explain: 'x' }).lanes.full.usualSeconds, 360);
  assert.equal(load({ command: 'make check' }).hasOwnLanes, true);
  for (const wrong of [{ command: '' }, { command: 1 }, 'npm test', null]) assert.throws(() => load(wrong), /gate\.lanes\.full\.command must be/);
});

test('janitor and gate defaults', () => {
  const config = loadConfig({ cwd: makeProject().root, env: NO_ENV });
  assert.equal(config.janitor.mainCheckoutGateOnly, false);
  assert.deepEqual(config.janitor.fixtureScripts, ['scripts/qa-fixture-server.js']);
  assert.equal(config.gate.timeoutSeconds, 3600);
});

test('gate.loadStartPerCore: the load line of a gate per core, 1 (the core count) unless set', () => {
  const per = (gate) => loadConfig({ cwd: makeProject({ config: { gate } }).root, env: NO_ENV }).gate.loadStartPerCore;
  assert.equal(per({}), 1);
  assert.equal(per({ loadStartPerCore: 1.5 }), 1.5);
  assert.equal(per({ loadStartPerCore: '2' }), 2);
  assert.equal(per({ loadStartPerCore: 0 }), 1, 'out of range: the default');
});

test('numbers written as strings in the config count as those numbers', () => {
  const project = makeProject({ config: { scheduler: { loadStart: '9.5', maxHeavy: '2' }, requests: { staleAfterHours: '3' } } });
  const config = loadConfig({ cwd: project.root, env: NO_ENV });
  assert.deepEqual([config.scheduler.loadStart, config.scheduler.maxHeavy], [9.5, 2]);
  assert.equal(config.requests.staleAfterHours, 3);
  const words = makeProject({ config: { scheduler: { maxHeavy: 'two' } } });
  assert.equal(loadConfig({ cwd: words.root, env: NO_ENV }).scheduler.maxHeavy, 3, 'not a number: the default');
});
