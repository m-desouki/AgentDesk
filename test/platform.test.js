// lib/platform: the only place of the plugin that starts `ps` and `lsof`. Which process is stopped depends on these calls, so each one is
// written out here in full, with its time limit, its answer when the tool says nothing, and its answer when the tool cannot be started.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const { PLUGIN_DIR } = require('./helpers');

const POSIX = path.join(PLUGIN_DIR, 'monitor', 'lib', 'platform', 'posix.js');
const NAMES = ['execFile', 'execFileSync', 'spawnSync'];
const MB = 1024 * 1024;
const QUIET = ['ignore', 'pipe', 'ignore'];
const NOBODY = 2 ** 22 + 99; // a pid that no process has: on Linux its folder is asked of /proc first
const ME = String(process.pid);
// Every start time is read in one language and time zone, whoever asks: two processes compare what they read.
const STABLE = () => ({ ...process.env, LC_ALL: 'C', TZ: 'UTC0' });

// A fresh copy of the module whose programs are answered by `answer`, and the calls it makes.
const withPrograms = (answer) => {
  const calls = [];
  const real = Object.fromEntries(NAMES.map((name) => [name, childProcess[name]]));
  for (const name of NAMES) childProcess[name] = (...args) => { calls.push([name, ...args]); return answer(name, ...args); };
  delete require.cache[POSIX];
  try { return { posix: require(POSIX), calls }; }
  finally { Object.assign(childProcess, real); delete require.cache[POSIX]; }
};
const refused = () => { throw Object.assign(new Error('spawnSync ps EPERM'), { code: 'EPERM' }); };
const done = () => {};
const COLUMNS = 'pid=,ppid=,etime=,%cpu=,uid=,command=';

const QUESTIONS = [
  ['processListRefused', [], [['execFileSync', 'ps', ['-p', ME], { timeout: 5000, stdio: 'ignore', windowsHide: true }]], false, true],
  ['oneProcess', [42, 3000], [['execFileSync', 'ps', ['-ww', '-o', COLUMNS, '-p', '42'], { encoding: 'utf8', timeout: 3000, stdio: QUIET, maxBuffer: 32 * MB, killSignal: 'SIGKILL', windowsHide: true }]], '', null],
  ['startOf', [42], [['execFileSync', 'ps', ['-o', 'lstart=', '-p', '42'], { encoding: 'utf8', timeout: 5000, stdio: QUIET, env: STABLE(), windowsHide: true }]], '', ''],
  ['inspectPids', [[42, 43]], [['execFileSync', 'ps', ['-ww', '-o', 'pid=,lstart=,command=', '-p', '42,43'], { encoding: 'utf8', timeout: 5000, stdio: QUIET, env: STABLE(), windowsHide: true }]], new Map(), new Map()],
  ['parentOf', [42], [['execFileSync', 'ps', ['-o', 'ppid=', '-p', '42'], { encoding: 'utf8', timeout: 5000, stdio: QUIET, windowsHide: true }]], 0, 0],
  ['workingDirOf', [NOBODY], [['execFileSync', 'lsof', ['-a', '-d', 'cwd', '-Fn', '-p', String(NOBODY)], { encoding: 'utf8', timeout: 5000, stdio: QUIET, windowsHide: true }]], '', ''],
  ['listenersOn', [6400], [['execFileSync', 'lsof', ['-nP', '-iTCP:6400', '-sTCP:LISTEN', '-t'], { encoding: 'utf8', timeout: 5000, stdio: QUIET, windowsHide: true }]], [], []],
  ['allProcesses', [], [['execFileSync', 'ps', ['-axww', '-o', COLUMNS], { encoding: 'utf8', timeout: 15000, stdio: QUIET, maxBuffer: 32 * MB, windowsHide: true }]], '', null],
  ['oneProcess', [42], [['execFileSync', 'ps', ['-ww', '-o', COLUMNS, '-p', '42'], { encoding: 'utf8', timeout: 15000, stdio: QUIET, maxBuffer: 32 * MB, killSignal: 'SIGKILL', windowsHide: true }]], '', null],
  ['processGroups', [], [['execFileSync', 'ps', ['-ax', '-o', 'pid=,pgid='], { encoding: 'utf8', timeout: 15000, stdio: QUIET, maxBuffer: 32 * MB, windowsHide: true }]], null, null],
  ['listeningPorts', [], [['execFileSync', 'lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn'], { encoding: 'utf8', timeout: 30000, stdio: QUIET, maxBuffer: 32 * MB, windowsHide: true }]], {}, {}],
  ['workingDirsOf', [[42, 43]], [['execFileSync', 'lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', '42,43'], { encoding: 'utf8', timeout: 30000, stdio: QUIET, maxBuffer: 32 * MB, windowsHide: true }]], {}, {}],
  ['listWithAge', [], [['execFileSync', 'ps', ['-axww', '-o', 'pid=,ppid=,etime=,command='], { encoding: 'utf8', timeout: 3000, maxBuffer: 32 * MB, stdio: QUIET, windowsHide: true }]], '', null],
  ['namedProcesses', [], ['pid=,ppid=,comm=', 'pid=,command='].map((format) => ['execFileSync', 'ps', ['-axww', '-o', format], { encoding: 'utf8', timeout: 4000, maxBuffer: 32 * MB, stdio: QUIET, windowsHide: true }]), [], []],
];
const LISTS = [
  ['allProcessesAsync', ['-axo', COLUMNS], { timeout: 3000, maxBuffer: 16 * MB, windowsHide: true }],
  ['listStates', ['-ax', '-o', 'pid=,ppid=,stat=,etime='], { timeout: 10000, maxBuffer: 32 * MB, windowsHide: true }],
  ['listCommands', ['-axww', '-o', 'pid=,ppid=,command='], { timeout: 4000, maxBuffer: 16 * MB, windowsHide: true }],
  ['listWithStart', ['-axww', '-o', 'pid=,ppid=,lstart=,command='], { timeout: 5000, maxBuffer: 32 * MB, env: STABLE(), windowsHide: true }],
];

for (const [name, args, expected, whenSilent, whenRefused] of QUESTIONS) {
  test(`${name}: the exact call, and its answer when nothing is known`, () => {
    const silent = withPrograms(() => '');
    assert.deepEqual(silent.posix[name](...args), whenSilent);
    assert.deepEqual(silent.calls, expected);
    const blocked = withPrograms(refused);
    assert.deepEqual(blocked.posix[name](...args), whenRefused);
    assert.deepEqual(blocked.calls, expected);
  });
}

test('the lists that do not wait: the exact call, the child is returned, and what execFile throws goes to the caller', () => {
  for (const [name, args, options] of LISTS) {
    const { posix, calls } = withPrograms(() => 'the child');
    assert.equal(posix[name](done), 'the child', name);
    assert.deepEqual(calls, [['execFile', 'ps', args, options, done]], name);
    if (name !== 'allProcessesAsync') assert.throws(() => withPrograms(refused).posix[name](done), { code: 'EPERM' }, name);
  }
});

test('the server\'s own questions never throw: a refused ps is told to the one who asked', async () => {
  const heard = [];
  withPrograms(refused).posix.allProcessesAsync((error) => heard.push(error.code));
  assert.deepEqual(heard, ['EPERM']);
  assert.deepEqual(await withPrograms(refused).posix.inspectPidsAsync([42]), new Map());
  const { posix, calls } = withPrograms((_name, _tool, _args, _options, answer) => answer(null, '  42 Wed Nov 18 22:00:00 2026 node x.js\n'));
  assert.deepEqual(await posix.inspectPidsAsync([42]), new Map([[42, { start: 'Wed Nov 18 22:00:00 2026', command: 'node x.js' }]]));
  assert.deepEqual(calls.map((call) => call.slice(0, 4)), [['execFile', 'ps', ['-ww', '-o', 'pid=,lstart=,command=', '-p', '42'], { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL', env: STABLE(), windowsHide: true }]]);
  assert.equal(await withPrograms(refused).posix.oneProcessAsync(42), '');
  const one = withPrograms((_name, _tool, _args, _options, answer) => answer(null, ' 42 1 00:05 0.0 501 node x.js\n'));
  assert.equal(await one.posix.oneProcessAsync(42), ' 42 1 00:05 0.0 501 node x.js\n');
  assert.deepEqual(one.calls.map((call) => call.slice(0, 4)), [['execFile', 'ps', ['-ww', '-o', COLUMNS, '-p', '42'], { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL', windowsHide: true }]]);
  // is ps refused here (the health list's sandbox line): true, false, or null when not known
  assert.equal(await withPrograms(refused).posix.processListRefusedAsync(), true);
  assert.equal(await withPrograms((_name, _tool, _args, _options, answer) => answer(Object.assign(new Error('spawn ps EPERM'), { code: 'EPERM' }))).posix.processListRefusedAsync(), true);
  const asked = withPrograms((_name, _tool, _args, _options, answer) => answer(null));
  assert.equal(await asked.posix.processListRefusedAsync(), false);
  assert.deepEqual(asked.calls.map((call) => call.slice(0, 4)), [['execFile', 'ps', ['-p', ME], { timeout: 3000, killSignal: 'SIGKILL', stdio: 'ignore', windowsHide: true }]]);
  assert.equal(await withPrograms((_name, _tool, _args, _options, answer) => answer(Object.assign(new Error('killed'), { killed: true, signal: 'SIGKILL' }))).posix.processListRefusedAsync(), null, 'a ps that hung is not a sandbox');
  assert.equal(await withPrograms((_name, _tool, _args, _options, answer) => answer(Object.assign(new Error('exit 1'), { code: 1 }))).posix.processListRefusedAsync(), false);
});

test('the server\'s own questions end also when a ps cannot be ended', async () => {
  const { posix } = withPrograms(() => 'a child that never says it is over');
  const began = Date.now();
  assert.deepEqual(await Promise.all([posix.oneProcessAsync(42), posix.inspectPidsAsync([42]), posix.processListRefusedAsync()]), ['', new Map(), null]);
  assert.ok(Date.now() - began < 8000);
});

test('no pids, no call; every question is in the lists above', () => {
  const { posix, calls } = withPrograms(refused);
  assert.deepEqual([posix.inspectPids([]), posix.workingDirsOf([])], [new Map(), {}]);
  assert.deepEqual(calls, []);
  const functions = Object.keys(posix).filter((name) => typeof posix[name] === 'function');
  assert.deepEqual(functions.sort(), ['toolProblem', 'ageSeconds', 'sameStart', 'stableEnv', 'startMs', 'stopRefusal', ...new Set(QUESTIONS.map(([name]) => name)), ...LISTS.map(([name]) => name), 'inspectPidsAsync', 'oneProcessAsync', 'processListRefusedAsync'].sort());
});

test('what ps and lsof print is read as it is, also when they end with an error', () => {
  const answering = (text) => () => text;
  const failing = (stdout) => () => { throw Object.assign(new Error('exit 1'), { stdout }); };
  const line = '  42 Wed Nov 18 22:00:00 2026 node /a b/server.js\n';
  for (const answer of [answering(line), failing(line)]) assert.deepEqual(withPrograms(answer).posix.inspectPids([42]), new Map([[42, { start: 'Wed Nov 18 22:00:00 2026', command: 'node /a b/server.js' }]]));
  const groups = 'p42\nf12\nn127.0.0.1:6400\nn[::1]:6401\np43\nn*:80\n';
  for (const answer of [answering(groups), failing(groups)]) assert.deepEqual(withPrograms(answer).posix.listeningPorts(), { 42: [6400, 6401], 43: [80] });
  assert.deepEqual(withPrograms(answering('p42\nfcwd\nn/a b\n')).posix.workingDirsOf([42, 43]), { 42: '/a b' });
  assert.equal(withPrograms(answering('p42\nfcwd\nn/a b\n')).posix.workingDirOf(NOBODY), '/a b');
  assert.deepEqual(withPrograms(answering('42\n42\n43\n')).posix.listenersOn(6400), [42, 43]);
  assert.equal(withPrograms(failing(' 1 0 x\n')).posix.allProcesses(), ' 1 0 x\n');
  const { posix } = withPrograms((_name, _tool, args) => (args[2] === 'pid=,command=' ? ' 42 /a b/node x.js\n 44 late\n' : ' 42 1 /a b/node\n'));
  assert.deepEqual(posix.namedProcesses(), [{ pid: 42, ppid: 1, name: 'node', command: '/a b/node x.js' }]);
});

test('a start time ends where its date ends, not at a width: a longer or multibyte one keeps the command whole', () => {
  const lines = [
    ['  42 Wed Nov 18 22:00:00 2026 node x.js\n', 'Wed Nov 18 22:00:00 2026'],
    ['  42 Wed Nov  8 22:00:00 2026 node x.js\n', 'Wed Nov  8 22:00:00 2026'],
    ['  42 Di. 29 Dez. 14:27:03 2026 node x.js\n', 'Di. 29 Dez. 14:27:03 2026'], // 25 characters, a caller's own env
    ['  42 الثلاثاء ديسمبر 29 14:27:03 2026 node x.js\n', 'الثلاثاء ديسمبر 29 14:27:03 2026'],
  ];
  for (const [line, start] of lines) assert.deepEqual(withPrograms(() => line).posix.inspectPids([42]), new Map([[42, { start, command: 'node x.js' }]]), start);
  // a command that itself holds a time and a year is not taken for the date
  assert.deepEqual(withPrograms(() => '  42 Wed Nov 18 22:00:00 2026 sleep 10:00:00 2027\n').posix.inspectPids([42]).get(42), { start: 'Wed Nov 18 22:00:00 2026', command: 'sleep 10:00:00 2027' });
  // the same text as startOf for the same process
  const one = withPrograms(() => 'Di. 29 Dez. 14:27:03 2026\n').posix.startOf(42);
  assert.equal(one, 'Di. 29 Dez. 14:27:03 2026');
});

test('sameStart: equal text is the same process; a record of an older version, read in another zone or language, is not taken for another', () => {
  const { sameStart } = require(POSIX);
  const now = 'Tue Dec 29 12:27:03 2026'; // as read now: C, UTC
  assert.equal(sameStart(now, now), true);
  assert.equal(sameStart('Tue Dec 29 12:27:04 2026', now), false, 'another process on the same pid');
  assert.equal(sameStart('Mon Dec 28 12:27:03 2026', now), false);
  assert.equal(sameStart('Tue Dec 29 14:27:03 2026', now), true, 'written by an older version in UTC+2');
  assert.equal(sameStart('Tue Dec 29 17:57:03 2026', now), true, 'UTC+5:30');
  assert.equal(sameStart('Wed Dec 30 02:27:03 2026', now), true, 'UTC+14, the next day');
  assert.equal(sameStart('Tue 29 Dec 14:27:03 2026', now), true, 'en_GB order');
  assert.equal(sameStart('Tue Dec 29 14:27:03 2026', 'Wed Dec 30 06:27:03 2026'), false, 'further apart than any zone');
  assert.equal(sameStart('Tue Dec 29 12:47:03 2026', now), false, '20 minutes is no zone');
  assert.equal(sameStart('Di. 29 Dez. 14:27:03 2026', now), null, 'another language: cannot be told');
  assert.equal(sameStart('الثلاثاء ديسمبر 29 14:27', now), null, 'cut at 24 characters by an older version');
  assert.equal(sameStart('Tue Dec 29 14:27:03 2026', now, 'C UTC'), false, 'a record read here too is the same text or another process');
  assert.equal(sameStart(now, now, 'C UTC'), true);
  assert.equal(sameStart('another start time', now), false, 'no digit: no start time at all');
  assert.equal(sameStart('B', now), false);
  assert.equal(sameStart('2026년 12월 29일 화요일 18시 04분 25초', now), null, 'ko_KR: a date with no H:MM');
  assert.equal(sameStart('вторник, 29 декабря 2026', now), null, 'ru_RU cut at 24 characters by 1.8.x');
  assert.equal(sameStart('A', now), false);
  assert.equal(sameStart('', now), null);
  assert.equal(sameStart(now, ''), null);
});

test('an age is read in every length; the impossible one procps prints for a process born during the look is 0', () => {
  const { ageSeconds } = require(POSIX);
  assert.deepEqual(['00:05', '02:00:01', ' 01-07:43:06 ', '441077234-00:18:40', '?', '', undefined].map(ageSeconds), [5, 7201, 114186, 0, NaN, NaN, NaN]);
});

test('no other file of the plugin starts ps or lsof, but the shell filter that runs when node cannot', () => {
  const files = fs.readdirSync(PLUGIN_DIR, { recursive: true }).filter((file) => /\.(?:js|mjs|sh)$/.test(file)).map((file) => file.replaceAll('\\', '/'));
  const inNode = /\b(?:spawn|exec|execFile|fork|run)(?:Sync)?\(\s*['"`](?:\/\S*\/)?(?:ps|lsof)\b/;
  const inShell = /(?:^|\$\(|[|;&]\s*)(?:ps|lsof)\s/m;
  const starts = (file) => (file.endsWith('.sh') ? inShell : inNode).test(fs.readFileSync(path.join(PLUGIN_DIR, file), 'utf8'));
  assert.deepEqual(files.filter(starts).sort(), ['hooks/on-bash.sh', 'monitor/lib/platform/posix.js']);
});
