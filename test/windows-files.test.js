// Paths and private files on Windows (lib/platform/windows-files.js and the modules that use it). Most of it runs on every system, on a folder
// that plays a Windows disk (support/windows-disk.js). The tests at the end ask Windows itself and run only there.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { PLUGIN_DIR, makeProject, tmpDir, waitFor } = require('./helpers');
const { windowsDisk, ME, EVERYONE } = require('./support/windows-disk');

const windowsFiles = require('../plugin/monitor/lib/platform/windows-files');
const { SYSTEM } = require('../plugin/monitor/lib/platform/windows-system');
const ROOT = 'C:\\Work\\Proj';
const NO_ENV = { AGENTDESK_HOME: 'C:\\Users\\me\\.agentdesk' };
const CONFIG = { name: 'temp', port: 6400 };
const projectOn = (disk, config = {}, root = ROOT) => { disk.write(`${root}\\.claude\\monitor.json`, JSON.stringify({ ...CONFIG, ...config })); return root; };

test('two names of one place have one key; two places never have the same', () => {
  const { key } = windowsFiles;
  for (const [one, other] of [['C:\\Work\\Proj', 'c:/work/proj/'], ['\\\\?\\C:\\Work', 'C:\\work'], ['\\\\Srv\\Share\\x', '//srv/share/X'], ['\\\\?\\UNC\\srv\\share', '\\\\srv\\share\\'], ['C:\\', 'c:'], ['D:\\مشروع\\É', 'd:\\مشروع\\é']]) assert.equal(key(one), key(other), `${one} ${other}`);
  for (const [one, other] of [['C:\\a', 'D:\\a'], ['C:\\stra\u00dfe', 'C:\\strasse'], ['C:\\a b', 'C:\\ab'], ['C:\\\u212a', 'C:\\k']]) assert.notEqual(key(one), key(other), `${one} ${other}`);
  const posix = require('../plugin/monitor/lib/platform/posix-files');
  assert.equal(posix.key('/A/b/'), '/A/b/', 'elsewhere a path is compared as it is');
});

test('both systems answer the same questions', () => {
  const posix = require('../plugin/monitor/lib/platform/posix-files');
  assert.deepEqual(Object.keys(posix).filter((name) => !(name in windowsFiles)), []);
  assert.deepEqual(Object.keys(windowsFiles).filter((name) => !(name in posix)).sort(), ['isPrivate', 'parseOthers', 'privateFolder', 'writePrivate']);
});

test('a path on another computer is known, whatever it is written like', () => {
  const { leavesComputer } = windowsFiles;
  for (const to of ['\\\\evil\\share\\x', '//evil/share', '\\\\?\\UNC\\evil\\share\\x', '\\\\.\\pipe\\x', '\\\\?\\GLOBALROOT\\Device\\Mup\\evil\\x']) assert.equal(leavesComputer('C:\\a', to), true, to);
  for (const [from, to] of [['C:\\a', 'D:\\b'], ['C:\\a', '\\\\?\\C:\\b'], ['\\\\srv\\share\\a', '//SRV/Share/b']]) assert.equal(leavesComputer(from, to), false, to);
  assert.equal(leavesComputer('\\\\srv\\share\\a', '\\\\other\\share\\b'), true);
});

test('the config: folders in another letter case or with / are inside the project, others are refused', (t) => {
  const disk = windowsDisk(t);
  const { loadConfig, MonitorConfigError } = disk.load('lib/config.js');
  const load = (config, cwd = ROOT) => { projectOn(disk, config); return loadConfig({ cwd, env: NO_ENV }); };
  assert.equal(load({ stateDir: 'c:/work/PROJ/.monitor/State' }).stateDir, 'c:\\work\\PROJ\\.monitor\\State');
  disk.mkdir(`${ROOT}\\src`);
  assert.equal(load({}, 'c:/work/proj/SRC').name, 'temp');
  for (const stateDir of ['..\\elsewhere', 'D:\\elsewhere', 'C:\\Work\\Project2', '\\\\srv\\share\\x', '//srv/share/x', '\\elsewhere']) assert.throws(() => load({ stateDir }), (e) => e instanceof MonitorConfigError && /outside the project root/.test(e.message), stateDir);
  assert.deepEqual(disk.opened.filter((name) => /^[\\/]{2}/.test(name)), [], 'no share was looked at');
});

test('the config: a junction in the place of a folder or a file of the monitor is refused when it leads out', (t) => {
  const refused = (link, to, pattern) => {
    const disk = windowsDisk(t);
    projectOn(disk); disk.mkdir('D:\\Outside'); disk.mkdir(`${ROOT}\\data`);
    disk.link(link, to);
    const { loadConfig } = disk.load('lib/config.js');
    if (pattern) assert.throws(() => loadConfig({ cwd: ROOT, env: NO_ENV }), pattern, link); else assert.doesNotThrow(() => loadConfig({ cwd: ROOT, env: NO_ENV }), link);
  };
  refused(`${ROOT}\\.monitor`, 'D:\\Outside', /symlink/);
  refused(`${ROOT}\\.monitor`, 'D:\\Outside\\not-there-yet', /symlink/);
  refused(`${ROOT}\\.monitor\\state\\logs`, 'D:\\Outside', /symlink/);
  refused(`${ROOT}\\.monitor\\state\\feed.jsonl`, `${ROOT}\\.git\\config`, /in the place of a file/);
  refused(`${ROOT}\\.monitor`, 'c:\\WORK\\proj\\DATA', null);
});

test('the disk root and the home folder are no project root, in any letter case', (t) => {
  const disk = windowsDisk(t);
  disk.mkdir('C:\\Users\\me');
  const { isTooWideRoot } = disk.load('lib/config.js');
  for (const root of ['C:\\', 'c:\\']) assert.equal(isTooWideRoot(root), true, root);
  assert.equal(isTooWideRoot('C:\\Users\\me\\proj'), false);
});

test('a .git file: the main checkout is found with / and \\, and a share it names is never looked at', (t) => {
  const disk = windowsDisk(t);
  projectOn(disk);
  const { findConfigFile, mainCheckoutOf } = disk.load('lib/config.js');
  for (const gitDir of ['C:/Work/Proj/.git/worktrees/a', 'C:\\Work\\Proj\\.git\\worktrees\\a', '../../Work/Proj/.git/worktrees/a']) {
    disk.write('C:\\Trees\\a\\.git', `gitdir: ${gitDir}\n`);
    assert.equal(mainCheckoutOf('C:\\Trees\\a'), ROOT, gitDir);
    assert.equal(findConfigFile('c:\\trees\\A').replace(/^c/, 'C'), `${ROOT}\\.claude\\monitor.json`);
  }
  disk.write('C:\\Trees\\a\\.git', 'gitdir: //evil/share/.git/worktrees/a\n');
  disk.write('\\\\evil\\share\\.claude\\monitor.json', JSON.stringify(CONFIG));
  disk.opened.length = 0;
  assert.equal(findConfigFile('C:\\Trees\\a'), '');
  disk.load('lib/session-binding.js').homeOf({ AGENTDESK_HOME: 'C:\\Users\\me\\x', CLAUDE_PROJECT_DIR: 'C:\\Trees\\a' });
  assert.deepEqual(disk.opened.filter((name) => /evil/.test(name)), []);
  disk.write('\\\\evil\\share\\tree\\.git', 'gitdir: //evil/share/.git/worktrees/a\n');
  assert.equal(findConfigFile('\\\\evil\\share\\tree'), '\\\\evil\\share\\.claude\\monitor.json', 'a project that lies on a share is still one project');
});

test('checkouts: what git writes with / is the same folder, also in another letter case', (t) => {
  const disk = windowsDisk(t);
  for (const dir of [ROOT, `${ROOT}\\worktrees\\a`, 'C:\\Else\\b']) disk.mkdir(dir);
  const { ownCheckouts, isRootOf, realTarget } = disk.load('lib/checkouts.js');
  const listing = [`worktree C:/Work/Proj\nHEAD ${'1'.repeat(40)}\nbranch refs/heads/main\n`, `worktree c:/work/proj/worktrees/a\nHEAD ${'2'.repeat(40)}\nbranch refs/heads/a\n`, `worktree C:/Else/b\nHEAD ${'3'.repeat(40)}\nbranch refs/heads/b\n`].join('\n');
  const trees = ownCheckouts(listing, { repo: 'c:\\work\\proj', worktreesDir: 'c:\\work\\proj\\WorkTrees' });
  assert.deepEqual(trees.map(({ path: dir, branch, inside }) => [dir, branch, inside]), [['c:\\work\\proj', 'main', ''], ['c:\\work\\proj\\worktrees\\a', 'a', '']]);
  assert.equal(isRootOf('c:/work/PROJ', ROOT), true);
  assert.equal(isRootOf('C:\\Work\\Proj2', ROOT), false);
  assert.equal(realTarget('c:\\work\\PROJ\\New\\file'), 'C:\\Work\\Proj\\New\\file', 'the case the disk has, and the rest as written');
  assert.equal(realTarget('c:\\work\\x\\..\\PROJ'), ROOT);
});

test('a direct edit is known in any letter case; the backlog and CLAUDE.md are not one', (t) => {
  const disk = windowsDisk(t);
  projectOn(disk);
  for (const file of ['src\\a.js', 'backlog\\tasks\\t.md', 'CLAUDE.md', '.claude\\x']) disk.write(`${ROOT}\\${file}`);
  const config = disk.load('lib/config.js').loadConfig({ cwd: ROOT, env: NO_ENV });
  const { directEditOf } = disk.load('lib/direct-edit.js');
  const edit = (file) => directEditOf(config, { tool_name: 'Edit', cwd: ROOT, tool_input: { file_path: file } });
  assert.deepEqual(['c:\\work\\proj\\SRC\\A.js', 'C:/Work/Proj/src/a.js', 'c:/work/proj/Backlog/tasks/t.md', 'c:\\work\\proj\\claude.md', 'C:\\Work\\Project2\\a.js', 'D:\\a.js'].map(edit), ['src\\a.js', 'src\\a.js', '', '', '', '']);
});

test('a line is not added through a link, and what a link leads to is not emptied', (t) => {
  const disk = windowsDisk(t);
  const { appendStateText, emptyStateFile, isRefused } = disk.load('lib/state-file.js');
  disk.write('D:\\victim.txt', 'whole');
  disk.link('C:\\s\\feed.jsonl', 'D:\\victim.txt');
  assert.throws(() => appendStateText('C:\\s\\feed.jsonl', 'x\n'), (e) => isRefused(e) && e.code === 'ELOOP' && /is a link/.test(e.message));
  emptyStateFile('C:\\s\\feed.jsonl');
  assert.deepEqual([disk.read('D:\\victim.txt'), disk.read('C:\\s\\feed.jsonl')], ['whole', '']);
  appendStateText('C:\\s\\feed.jsonl', 'a\n'); appendStateText('C:\\s\\feed.jsonl', 'b\n');
  assert.equal(disk.read('C:\\s\\feed.jsonl'), 'a\nb\n');
  emptyStateFile('C:\\s\\feed.jsonl');
  assert.equal(disk.read('C:\\s\\feed.jsonl'), '');
});

test('a link put there between the look and the opening is seen before anything is written or emptied', (t) => {
  const disk = windowsDisk(t);
  const { openNoFollow } = disk.load('lib/platform/files.js');
  disk.write('D:\\victim.txt', 'whole'); disk.write('C:\\s\\log.txt', 'old');
  const { openSync } = disk.fs;
  disk.fs.openSync = (...args) => { disk.fs.rmSync('C:\\s\\log.txt', { force: true }); disk.link('C:\\s\\log.txt', 'D:\\victim.txt'); return openSync(...args); };
  const { O_WRONLY, O_CREAT, O_TRUNC } = fs.constants;
  assert.throws(() => openNoFollow('C:\\s\\log.txt', O_WRONLY | O_CREAT | O_TRUNC, 0o600), { code: 'ELOOP' });
  assert.equal(disk.read('D:\\victim.txt'), 'whole');
  // another plain file has the name in between: opened again. The first one is moved away, because Windows does not replace a file that is open.
  let times = 0;
  disk.fs.openSync = (...args) => { const fd = openSync(...args); if (times++ === 0) { disk.fs.renameSync('C:\\s\\plain.txt', 'C:\\s\\before.txt'); disk.write('C:\\s\\plain.txt', 'new'); } return fd; };
  disk.write('C:\\s\\plain.txt', 'old');
  const fd = openNoFollow('C:\\s\\plain.txt', fs.constants.O_RDONLY);
  assert.equal(fs.readFileSync(fd, 'utf8'), 'new');
  fs.closeSync(fd);
});

test('a state file somebody has open is replaced a moment later; one that stays open keeps its content, and nothing is left behind', (t) => {
  const disk = windowsDisk(t);
  const { updateJson } = disk.load('lib/safe-write.js');
  const file = 'C:\\s\\agents.json';
  updateJson(file, () => ({ a: 1 }));
  disk.hold(file, 3);
  updateJson(file, (data) => { data.b = 2; });
  assert.deepEqual(JSON.parse(disk.read(file)), { a: 1, b: 2 });
  const { writeJsonAtomic } = disk.load('lib/safe-write.js');
  disk.hold(file, Infinity);
  const started = Date.now();
  assert.throws(() => writeJsonAtomic(file, {}), { code: 'EPERM' });
  assert.ok(Date.now() - started < 2500, 'the wait has an end');
  assert.deepEqual(JSON.parse(disk.read(file)), { a: 1, b: 2 });
  assert.deepEqual(fs.readdirSync(disk.real('C:\\s')).filter((name) => name.endsWith('.tmp')), []);
});

test('a change is not lost when another program holds the file, or our own lock, for longer than a reader waits', (t) => {
  const disk = windowsDisk(t);
  const { updateJson, appendFeedLine } = disk.load('lib/safe-write.js');
  const file = 'C:\\s\\agents.json';
  updateJson(file, () => ({ a: 1 }));
  disk.hold(file, 9);
  updateJson(file, (data) => { data.b = 2; });
  assert.deepEqual(JSON.parse(disk.read(file)), { a: 1, b: 2 });
  // the process is paused for longer than the whole time, twice
  const { openSync } = disk.fs;
  let pauses = 0;
  disk.fs.openSync = (name, ...args) => {
    if (name !== file || pauses === 2) return openSync(name, ...args);
    pauses += 1;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100);
    throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
  };
  updateJson(file, (data) => { data.c = 3; });
  disk.fs.openSync = openSync;
  assert.deepEqual([pauses, JSON.parse(disk.read(file))], [2, { a: 1, b: 2, c: 3 }]);
  const feed = 'C:\\s\\feed.jsonl';
  disk.write(feed, '');
  disk.hold(feed, 9);
  appendFeedLine(feed, { text: 'x' });
  assert.equal(disk.read(feed), '{"text":"x"}\n');
  updateJson(file, () => { disk.hold(`${file}.lock`, 9); });
  assert.equal(fs.existsSync(disk.real(`${file}.lock`)), false, 'our own lock does not stay behind');
});

test('a lock that is being deleted is waited for, not an error', (t) => {
  const disk = windowsDisk(t);
  const { withFileLock } = disk.load('lib/file-lock.js');
  disk.mkdir('C:\\s');
  disk.hold('C:\\s\\x.lock', 6);
  assert.equal(withFileLock('C:\\s\\x.lock', () => 'done'), 'done');
  assert.equal(fs.existsSync(disk.real('C:\\s\\x.lock')), false);
});

test('a private file: this user alone, proven before the text is written, and the old one stays when it is not proven', (t) => {
  const disk = windowsDisk(t);
  const { writePrivate } = disk.load('lib/platform/files.js');
  const file = 'C:\\Work\\Proj\\.monitor\\state\\action-token';
  disk.mkdir(path.win32.dirname(file));
  writePrivate(file, 'one\n');
  assert.deepEqual([disk.read(file), disk.usersOf(file)], ['one\n', [ME]]);
  assert.deepEqual(disk.usersOf(path.win32.dirname(file)), [ME, EVERYONE], 'the folder of the project is not touched');
  assert.ok(disk.programs.every(([program]) => /^[A-Z]:\\[^\\]+\\System32\\/i.test(program)), 'by their full path');
  for (const broken of ['looksWork', 'icaclsWorks']) {
    disk.state[broken] = false;
    const written = [];
    const { writeSync } = disk.fs;
    disk.fs.writeSync = (...args) => { written.push(args[1]); return writeSync(...args); };
    assert.throws(() => writePrivate(file, 'two\n'), { code: 'ENOTPRIVATE' }, broken);
    disk.fs.writeSync = writeSync;
    disk.state[broken] = true;
    assert.deepEqual([written, disk.read(file), fs.readdirSync(disk.real(path.win32.dirname(file)))], [[], 'one\n', ['action-token']], broken);
  }
});

test('the answer about access: only a whole one counts, and only this user, the system and its administrators', () => {
  const { parseOthers } = windowsFiles;
  const [me, other] = ['S-1-5-21-1-2-3-1001', 'S-1-5-21-1-2-3-1002'];
  const answer = (...lines) => [`me ${me}`, ...lines].join('\r\n');
  assert.deepEqual(parseOthers(answer(`owner ${me}`, `Allow ${me}`, 'Allow S-1-5-18', 'Allow S-1-5-32-544', 'end'), 1), [[]]);
  assert.deepEqual(parseOthers(answer(`owner ${other}`, `Allow ${me}`, 'end', `owner ${me}`, 'Allow S-1-1-0', `Deny ${other}`, 'end'), 2), [[other], ['S-1-1-0']]);
  for (const text of ['', answer(), answer(`owner ${me}`, 'end'), answer(`owner ${me}`, `Allow ${me}`), answer(`Allow ${me}`, 'end'), `owner ${me}\nAllow ${me}\nend`, answer(`owner ${me}`, `Allow ${me}`, 'Allow someone', 'end'), answer(`owner ${me}`, `Allow ${me}`, 'end', `owner ${me}`, `Allow ${me}`, 'end')]) assert.deepEqual(parseOthers(text, 1), [null], JSON.stringify(text));
});

test('the records of ~/.agentdesk: written for this user alone, asked once while nothing changes, refused when somebody else has a way in', (t) => {
  const disk = windowsDisk(t);
  const { writeOwn, readOwn, BindingError } = disk.load('lib/session-binding.js');
  const file = 'C:\\Users\\me\\.agentdesk\\settings\\x.json';
  disk.mkdir(path.win32.dirname(file));
  disk.allow(path.win32.dirname(file), { allow: [ME], explicit: [EVERYONE] });
  assert.equal(readOwn(file), null, 'no file, no question');
  assert.deepEqual(disk.programs, []);
  writeOwn(file, { a: 1 });
  assert.deepEqual([disk.usersOf(path.win32.dirname(file)), disk.usersOf(file)], [[ME], [ME]], 'an entry of its own is taken away too');
  assert.deepEqual(readOwn(file), { a: 1 });
  disk.programs.length = 0;
  assert.deepEqual(readOwn(file), { a: 1 });
  assert.deepEqual(disk.programs, []);
  disk.allow(file, { allow: [ME, EVERYONE] });
  assert.throws(() => readOwn(file), BindingError);
  disk.allow(file, { owner: 'S-1-5-21-1-2-3-1002' });
  assert.throws(() => readOwn(file), BindingError);
  disk.allow(file); disk.state.looksWork = false;
  assert.throws(() => readOwn(file), BindingError, 'no answer is not a yes');
});

const HOME = NO_ENV.AGENTDESK_HOME;
const folderOf = path.win32.dirname;
const mine = (disk, file) => [disk.usersOf(folderOf(file)), disk.usersOf(file)];

test('the gear\'s settings: for this user alone, one file for every way to write the project, and the defaults when somebody else can write them', (t) => {
  const disk = windowsDisk(t);
  disk.mkdir(ROOT);
  const { changeWorkSettings, readWorkSettings, settingsFile } = disk.load('lib/work-settings.js');
  changeWorkSettings(ROOT, { paused: true }, NO_ENV);
  const file = settingsFile(ROOT, NO_ENV);
  assert.deepEqual(mine(disk, file), [[ME], [ME]]);
  for (const name of ['c:\\work\\proj', 'C:/Work/Proj/']) assert.deepEqual([settingsFile(name, NO_ENV), readWorkSettings(name, NO_ENV).paused], [file, true], name);
  disk.allow(file, { allow: [ME, EVERYONE] });
  assert.match(readWorkSettings(ROOT, NO_ENV).problem, /another user/);
  assert.equal(readWorkSettings(ROOT, NO_ENV).paused, false);
});

test('the record of Console credit: the folder is private before anything is in it, and a record that is not proven private is off', (t) => {
  const unproven = windowsDisk(t);
  unproven.mkdir(ROOT);
  unproven.state.looksWork = false;
  const file = unproven.load('lib/credit-spend.js').creditFile(ROOT, NO_ENV);
  assert.throws(() => unproven.load('lib/credit-spend.js').changeCredit(ROOT, { enabled: true }, NO_ENV), (e) => e.code === 'unusable');
  assert.deepEqual(unproven.fs.readdirSync(folderOf(file)), [], 'no lock and no record');

  const disk = windowsDisk(t);
  disk.mkdir(ROOT);
  const { changeCredit, readCredit, reserve } = disk.load('lib/credit-spend.js');
  assert.equal(changeCredit(ROOT, { enabled: true }, NO_ENV).enabled, true);
  reserve(ROOT, { id: 'r1', task: 'TASK-1', model: 'sonnet', reserveUsd: 2, agreedUsd: 10 }, NO_ENV);
  assert.deepEqual([mine(disk, file), readCredit('c:/work/PROJ', NO_ENV).reservedUsd], [[[ME], [ME]], 2], 'another way to write the folder is no second limit');
  disk.allow(file, { allow: [ME, EVERYONE] });
  const { enabled, leftUsd, problem } = readCredit(ROOT, NO_ENV);
  assert.deepEqual([enabled, leftUsd], [false, 0]);
  assert.match(problem, /another user/);
  assert.throws(() => reserve(ROOT, { id: 'r2', task: 'TASK-2', model: 'sonnet', reserveUsd: 2, agreedUsd: 10 }, NO_ENV), (e) => e.code === 'unusable');
});

test('which project uses which key: the folder is private before anything is in it, and a record that others may use is refused', (t) => {
  const unproven = windowsDisk(t);
  unproven.mkdir(ROOT);
  unproven.state.looksWork = false;
  const { createKeyOwner, ownersFile } = unproven.load('lib/key-owners.js');
  const file = ownersFile(ROOT, NO_ENV);
  assert.throws(() => createKeyOwner({ root: ROOT, env: NO_ENV }).take('a-key'), (e) => e.code === 'not-saved');
  assert.deepEqual(unproven.fs.readdirSync(folderOf(file)), [], 'no lock and no record');

  const disk = windowsDisk(t);
  disk.mkdir(ROOT);
  disk.mkdir('C:\\work\\other');
  const owners = disk.load('lib/key-owners.js');
  const ownerOf = (root) => owners.createKeyOwner({ root, env: NO_ENV });
  const since = ownerOf(ROOT).takeTyped('a-key');
  assert.deepEqual([mine(disk, file), ownerOf('c:/work/PROJ/').held()?.since], [[[ME], [ME]], since], 'another way to write the folder is the same project');
  assert.throws(() => ownerOf('C:\\work\\other').take('a-key'), (e) => e.code === 'key-used');
  disk.allow(file, { allow: [ME, EVERYONE] });
  assert.throws(() => ownerOf(ROOT).held(), (e) => e.code === 'key-record');
  assert.throws(() => ownerOf('C:\\work\\other').take('another-key'), (e) => e.code === 'key-record');
});

test('no key is asked for or handed over: a socket has no private folder on Windows', async (t) => {
  const disk = windowsDisk(t);
  const { waitForKey, giveKey, waitingMonitors } = disk.load('lib/key-hand-over.js');
  assert.throws(() => waitForKey({ id: '0a1b2c3d', project: 'temp', usd: '$10', ms: 1000, env: NO_ENV }), (e) => e.code === 'no-window');
  assert.equal(await giveKey({ socket: '\\\\.\\pipe\\agentdesk' }, 'x'), false);
  assert.deepEqual([waitingMonitors(NO_ENV), disk.programs, disk.fs.existsSync(HOME)], [[], [], false]);
});

test('a question kept for the end of the turn: for this user alone, or not kept at all; what a cut-off write left goes after a day', (t) => {
  const disk = windowsDisk(t);
  const state = `${ROOT}\\.monitor\\state`;
  disk.mkdir(state);
  const { noteAsked, readAsked, dropAsked, pruneAsked } = disk.load('lib/asked-question.js');
  const file = `${state}\\run\\asked\\s1.json`;
  noteAsked(state, 's1', { asked: 'Blue or green?' });
  noteAsked(state, 's1', { wrapUp: 'Go on?' });
  assert.deepEqual([readAsked(state, 's1'), disk.usersOf(file)], [{ asked: 'Blue or green?', wrapUps: ['Go on?'] }, [ME]]);
  disk.hold(file, 2);
  dropAsked(state, 's1');
  assert.deepEqual(disk.fs.readdirSync(folderOf(file)), [], 'also when somebody had it open for a moment');
  dropAsked(state, 's1');
  disk.state.icaclsWorks = false;
  assert.throws(() => noteAsked(state, 's1', { asked: 'Blue or green?' }), (e) => e.code === 'ENOTPRIVATE');
  assert.deepEqual(disk.fs.readdirSync(folderOf(file)), []);
  const left = `${file}.123.0a1b2c3d.tmp`;
  disk.write(`${left}\\new`, 'text');
  disk.mkdir(`${folderOf(file)}\\other`);
  pruneAsked(state, { root: ROOT, now: Date.now() + 23 * 3600 * 1000 });
  assert.equal(disk.fs.existsSync(left), true);
  pruneAsked(state, { root: ROOT, now: Date.now() + 25 * 3600 * 1000 });
  assert.deepEqual(disk.fs.readdirSync(folderOf(file)), ['other']);
});

test('the plan\'s limit, the answers read and the claim on a task: replaced a moment later when somebody has the file open', (t) => {
  const disk = windowsDisk(t);
  const state = `${ROOT}\\.monitor\\state`;
  disk.mkdir(state);
  const json = (name) => JSON.parse(disk.read(`${state}\\${name}`));
  const { noteFailure } = disk.load('lib/plan-limit.js');
  const { markAnswerRead } = disk.load('lib/note-answers.js');
  const { takeTask, endTask } = disk.load('lib/credit-claims.js');
  const writes = {
    'plan-limit.json': () => noteFailure({ stateDir: state, language: 'en' }, { error: 'rate_limit', last_assistant_message: "You've hit your weekly limit" }),
    'read-answers.json': () => markAnswerRead(state, { id: 'n1', stamp: 'x' }, new Set(['n1'])),
    'agents.json': () => { assert.equal(takeTask(state, { id: 'r1', task: 'TASK-1', model: 'sonnet' }), true); endTask(state, 'r1', 'done'); },
  };
  for (const [name, write] of Object.entries(writes)) {
    disk.write(`${state}\\${name}`, '{}');
    disk.hold(`${state}\\${name}`, 3);
    write();
    assert.notDeepEqual(json(name), {}, name);
  }
  assert.deepEqual([Boolean(json('plan-limit.json').limits.weekly), json('read-answers.json'), json('agents.json')['credit-r1'].status], [true, { n1: 'x' }, 'done']);
  assert.deepEqual(disk.fs.readdirSync(state).filter((name) => /\.tmp|\.lock/.test(name)), []);
});

test('whoami, icacls and PowerShell come from the system folder, wherever the session says that Windows is', (t) => {
  const real = process.env.SystemRoot;
  process.env.SystemRoot = 'D:\\planted';
  t.after(() => { if (real === undefined) delete process.env.SystemRoot; else process.env.SystemRoot = real; });
  const disk = windowsDisk(t);
  disk.mkdir(ROOT);
  disk.load('lib/platform/files.js').writePrivate(`${ROOT}\\token`, 'x');
  assert.deepEqual([...new Set(disk.programs.map(([program]) => program))].sort(), ['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'C:\\Windows\\System32\\icacls.exe', 'C:\\Windows\\System32\\whoami.exe']);
});

// ---- Windows itself ----

const onWindows = { skip: process.platform !== 'win32' && 'only on Windows' }; // the reason the remote gate's gate.remote.allowedSkips names
const icaclsList = (file) => execFileSync(path.join(SYSTEM, 'icacls.exe'), [file], { encoding: 'latin1', windowsHide: true });

test('Windows: a private file and a private folder are proven, a file that Everyone may read is not', onWindows, () => {
  const dir = tmpDir('خاص private-');
  const file = path.join(dir, 'action-token');
  windowsFiles.writePrivate(file, 'one\n');
  windowsFiles.writePrivate(file, 'two\n');
  assert.equal(fs.readFileSync(file, 'utf8'), 'two\n');
  assert.equal(windowsFiles.isPrivate([file]), true);
  assert.equal(icaclsList(file).split(/\r?\n/).filter((line) => /:\(/.test(line)).length, 1, 'one entry');
  assert.deepEqual(fs.readdirSync(dir), ['action-token']);
  const own = path.join(dir, 'own');
  windowsFiles.privateFolder(own);
  fs.writeFileSync(path.join(own, 'x'), 'x');
  assert.equal(windowsFiles.isPrivate([own, path.join(own, 'x')]), true, 'what is created in it is private too');
  execFileSync(path.join(SYSTEM, 'icacls.exe'), [path.join(own, 'x'), '/grant', '*S-1-1-0:R'], { windowsHide: true, stdio: 'ignore' });
  assert.equal(windowsFiles.isPrivate([path.join(own, 'x')]), false, 'the change is noticed');
});

test('Windows: a junction is a link, and nothing is written through it', onWindows, () => {
  const { loadConfig } = require('../plugin/monitor/lib/config');
  const project = makeProject(); const outside = tmpDir();
  fs.symlinkSync(outside, path.join(project.root, '.monitor'), 'junction');
  assert.throws(() => loadConfig({ cwd: project.root, env: NO_ENV }), /symlink/);
  const at = path.join(project.root, 'log.txt');
  fs.symlinkSync(outside, at, 'junction');
  assert.throws(() => windowsFiles.openNoFollow(at, fs.constants.O_WRONLY | fs.constants.O_CREAT), { code: 'ELOOP' });
});

test('Windows: a file is found in another letter case, with / and by its real name', onWindows, () => {
  const { findConfigFile } = require('../plugin/monitor/lib/config');
  const { realPlace, isRootOf } = require('../plugin/monitor/lib/checkouts');
  const project = makeProject();
  const typed = project.root.toLowerCase().replaceAll('\\', '/');
  assert.equal(windowsFiles.key(findConfigFile(typed)), windowsFiles.key(project.configFile));
  assert.equal(realPlace(typed), fs.realpathSync.native(project.root));
  assert.equal(isRootOf(typed, project.root), true);
});

test('Windows: a file another program holds open for a moment is replaced, and is never lost', onWindows, async () => {
  const { writeJsonAtomic } = require('../plugin/monitor/lib/safe-write');
  const dir = tmpDir(); const file = path.join(dir, 'agents.json');
  writeJsonAtomic(file, { a: 1 });
  // opened by .NET with no sharing at all: node's own open lets others rename
  const holder = spawn(path.join(SYSTEM, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', "$f=[IO.File]::Open($env:HELD,'Open','Read','None');[IO.File]::WriteAllText($env:HELD+'.held','');Start-Sleep -Milliseconds 400;$f.Close();Start-Sleep -Milliseconds 100"], { windowsHide: true, stdio: 'ignore', env: { ...process.env, HELD: file } });
  const ended = new Promise((resolve) => holder.on('close', resolve));
  await waitFor(() => fs.existsSync(`${file}.held`), { timeoutMs: 20000, what: 'the holder' });
  fs.writeFileSync(`${file}.new`, '{"a":2}');
  windowsFiles.replace(`${file}.new`, file);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { a: 2 });
  await ended;
});

test('only the platform folder names icacls, whoami and PowerShell', () => {
  const files = fs.readdirSync(PLUGIN_DIR, { recursive: true }).filter((file) => /\.(?:js|mjs)$/.test(file)).map((file) => file.replaceAll('\\', '/'));
  const starting = files.filter((file) => /['"](?:icacls|whoami|powershell)(?:\.exe)?['"]/i.test(fs.readFileSync(path.join(PLUGIN_DIR, file), 'utf8')));
  assert.deepEqual(starting.filter((file) => !file.startsWith('monitor/lib/platform/')), []);
});
