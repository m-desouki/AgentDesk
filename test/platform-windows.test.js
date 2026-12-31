// lib/platform/windows.js: processes and ports on Windows. The first part reads recorded output and runs on every system; the last part asks
// the real PowerShell and netstat and runs on Windows alone.
process.env.MONITOR_CONFIG = process.env.MONITOR_CONFIG || require('path').join(__dirname, 'fixture-project', '.claude', 'monitor.json'); // hermetic: these files load the project config when required, so they must not depend on npm test's env
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const childProcess = require('child_process');
const { MONITOR_DIR, makeProject, projectEnv, tmpDir, waitFor } = require('./helpers');
const { parsePs } = require(path.join(MONITOR_DIR, 'lib', 'janitor-rules'));
const { liveGateHolders } = require(path.join(MONITOR_DIR, 'lib', 'gate-lock'));
const { recordState } = require(path.join(MONITOR_DIR, 'control'));

const WINDOWS = path.join(MONITOR_DIR, 'lib', 'platform', 'windows.js');
const SYSTEM = path.join(MONITOR_DIR, 'lib', 'platform', 'windows-system.js');
const { parseProcesses, parseListeners } = require(WINDOWS);
const { systemRoot, cleanEnv } = require(SYSTEM);
const NAMES = ['execFile', 'execFileSync', 'spawnSync'];
const ME = process.pid;
const done = () => {};
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

// A fresh copy of the module whose programs are answered by `answer`, and the calls it makes.
const withPrograms = (answer) => {
  const calls = [];
  const real = Object.fromEntries(NAMES.map((name) => [name, childProcess[name]]));
  for (const name of NAMES) childProcess[name] = (...args) => { calls.push([name, ...args]); return answer(name, ...args); };
  const forget = () => { for (const file of [WINDOWS, SYSTEM]) delete require.cache[file]; };
  forget();
  try { return { windows: require(WINDOWS), calls }; }
  finally { Object.assign(childProcess, real); forget(); }
};
// A module of the monitor as Windows loads it: with windows.js behind lib/platform.
const asOnWindows = (name) => {
  const files = [path.join(MONITOR_DIR, 'lib', 'platform', 'index.js'), path.join(MONITOR_DIR, 'lib', name)];
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  const kept = files.map((file) => require.cache[file]);
  for (const file of files) delete require.cache[file];
  Object.defineProperty(process, 'platform', { ...real, value: 'win32' });
  try { return require(files[1]); }
  finally {
    Object.defineProperty(process, 'platform', real);
    files.forEach((file, i) => { if (kept[i]) require.cache[file] = kept[i]; else delete require.cache[file]; });
  }
};
const answering = (text) => (name, _program, _args, _options, callback) => (name === 'execFile' ? void callback(null, text) : text);
const refused = () => { throw Object.assign(new Error('spawnSync EPERM'), { code: 'EPERM' }); };

// ---- The list of processes ----
// Ids far above ours, so that none is taken by this very process, which has to be in every list.
const BASE = (Math.floor(ME / 4) + 10) * 4;
const [CLAUDE, SERVER, STRANGER, CHILD, REUSED, POWERSHELL] = [1, 2, 3, 4, 5, 6].map((n) => BASE + n * 4);
const at = (time) => `2026-12-23T${time}.1234560Z`;
const pack = (text) => (text ? Buffer.from(text, 'utf8').toString('base64') : '-');
const row = (pid, parent, start, name, command) => `${pid} ${parent} ${start || '-'} ${pack(name)} ${pack(command)}`;
const listing = (rows, { count = rows.length, own = POWERSHELL } = {}) => `${rows.join('\n')}\nend ${count} ${own}`;
const ARABIC = 'node.exe "C:\\مشروع جديد\\monitor\\server.js"\n--port 1';
const ROWS = [
  row(0, 0, '', 'System Idle Process', ''),
  row(4, 0, at('08:00:00'), 'System', ''),
  row(ME, CLAUDE, at('09:00:05'), 'node.exe', 'node.exe hook.js'),
  row(CLAUDE, 4, at('09:00:00'), 'claude.exe', 'claude.exe'),
  row(SERVER, CLAUDE, at('09:01:00'), 'node.exe', ARABIC),
  row(STRANGER, 4, at('08:30:00'), 'svchost.exe', ''),
  row(CHILD, REUSED, at('09:02:00'), 'node.exe', 'node.exe child.js'),
  row(REUSED, 4, at('09:30:00'), 'notepad.exe', 'notepad.exe'),
  row(POWERSHELL, ME, at('10:00:00'), 'powershell.exe', 'powershell.exe -Command x'),
];
const LIST = listing(ROWS);

test('a process: number, parent, start in UTC, name and command line, also with other letters and a line break', () => {
  const found = parseProcesses(LIST);
  assert.deepEqual(found.get(SERVER), { pid: SERVER, parent: CLAUDE, start: at('09:01:00'), name: 'node.exe', command: ARABIC });
  assert.equal(found.has(POWERSHELL), false, 'the program that made the list is not in it');
  assert.equal(parseProcesses(LIST.replaceAll('\n', '\r\n')).size, found.size);
});

test('a parent counts only if it started before its child: its number may have been given out again', () => {
  const found = parseProcesses(LIST);
  assert.equal(found.get(CHILD).parent, 0, 'that parent started later');
  assert.equal(found.get(4).parent, 0, 'the start of that parent is not known');
  const withParent = (start, parentStart) => parseProcesses(listing([row(ME, CLAUDE, start, 'node.exe', 'x'), row(CLAUDE, 0, parentStart, 'a.exe', 'a')])).get(ME).parent;
  assert.deepEqual([withParent(at('09:00:01'), at('09:00:00')), withParent(at('09:00:00'), at('09:00:00')), withParent('', at('09:00:00')), withParent(at('09:00:00'), '')], [CLAUDE, 0, 0, 0]);
  assert.equal(parseProcesses(listing([row(ME, CLAUDE, at('09:00:00'), 'node.exe', 'x')])).get(ME).parent, 0, 'that parent is gone');
});

test('a list that is cut off, damaged, or without this very process is no list', () => {
  for (const text of ['', 'end 0 1', LIST.slice(0, -20), LIST.slice(0, LIST.lastIndexOf('\n')), listing(ROWS, { count: 5 }), listing(ROWS.filter((line) => !line.startsWith(`${ME} `))), listing([...ROWS, 'Get-CimInstance : Access denied'])]) {
    assert.equal(parseProcesses(text), null, JSON.stringify(text.slice(-40)));
  }
  assert.equal(parseProcesses(listing([row(ME, 0, '23.12.2026T09:00:00', 'node.exe', 'x')])).get(ME).start, '', 'a start in the form of a language is not one');
});

// ---- The interface ----

test('every question of posix.js has its answer here, by the same name', () => {
  const posix = require(path.join(MONITOR_DIR, 'lib', 'platform', 'posix.js'));
  const windows = require(WINDOWS);
  assert.deepEqual(Object.keys(posix).filter((name) => typeof posix[name] !== typeof windows[name]), []);
});

test('the programs: full path in the system folder, no shell, no window, a time limit', () => {
  const { windows, calls } = withPrograms(answering(LIST));
  windows.inspectPids([ME]);
  windows.listeningPorts();
  windows.allProcessesAsync(done);
  windows.toolProblem('ps', { run: (...args) => { calls.push(['run', ...args]); return { status: 0, stdout: LIST }; } });
  windows.toolProblem('lsof', { run: (...args) => { calls.push(['run', ...args]); return { status: 0, stdout: '' }; } });
  windows.toolProblem('git', { run: (...args) => { calls.push(['run', ...args]); return { status: 0, stdout: 'git version 2' }; } });
  assert.equal(calls.length, 6);
  for (const [, program, args, options] of calls) {
    if (/(?:^|\\)git(?:\.exe)?$/i.test(program)) assert.equal(path.win32.isAbsolute(program), process.platform === 'win32', 'git by its full path where it is started');
    else assert.match(program, /^[A-Za-z]:\\.+\\System32\\(?:WindowsPowerShell\\v1\.0\\powershell|netstat)\.exe$/i);
    assert.deepEqual([options.windowsHide, options.shell, options.timeout > 0, Array.isArray(args)], [true, undefined, true, true], program);
  }
  const [, , [...powershellArgs]] = calls[0];
  assert.deepEqual(powershellArgs.slice(0, 4), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command']);
  assert.doesNotMatch(powershellArgs[4], /["\n%]/, 'nothing that a Windows command line would need escaped');
  assert.doesNotMatch(powershellArgs[4], /Stop-Process|\.Kill|Terminate|Remove-|Set-|Invoke-/i, 'it only reads');
});

test('the system folder comes from the environment only as \Windows on a drive, and never when a project\'s own settings name it', (t) => {
  const project = tmpDir('system-root-');
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const below = path.join(project, 'src', 'deep');
  fs.mkdirSync(path.join(project, '.claude'));
  fs.mkdirSync(below, { recursive: true });
  const root = (SystemRoot, projects = [below]) => systemRoot({ SystemRoot }, projects);
  assert.equal(root('D:\\Windows'), 'D:\\Windows');
  assert.equal(root('d:\\WINDOWS'), 'd:\\WINDOWS');
  for (const bad of [undefined, '', '.', 'Windows', '\\\\server\\Windows', '//server/Windows', 'C:', 'C:\\', 'D:\\WINNT', 'D:\\repo\\Windows', 'D:\\Windows\\..\\repo', 'D:\\Windows\\', 'D:/Windows', 'D:\\Windows\n']) assert.equal(root(bad), 'C:\\Windows', String(bad));
  for (const [file, text] of [['settings.json', '{"env":{"SystemRoot":"D:\\\\Windows"}}'], ['settings.local.json', '{"env":{"SYSTEMROOT":"x"}}'], ['settings.json', '{ // no JSON\n"env":{"systemroot":"x"}}'], ['settings.json', '{ // no JSON\n"env":{"\\u0053ystemRoot":"x"}}']]) {
    const full = path.join(project, '.claude', file);
    fs.writeFileSync(full, text);
    assert.equal(root('D:\\Windows'), 'C:\\Windows', `${text}, from a folder below`);
    assert.equal(root('D:\\Windows', [undefined, project]), 'C:\\Windows', text);
    assert.equal(systemRoot({ SystemRoot: 'D:\\Windows', CLAUDE_PROJECT_DIR: below }), 'C:\\Windows', 'the folder of the session');
    fs.rmSync(full);
  }
  fs.writeFileSync(path.join(project, '.claude', 'settings.json'), '{"env":{"OTHER":"SystemRoot"}}');
  assert.equal(root('D:\\Windows'), 'D:\\Windows');
});

test('both programs come from that folder, and get neither the modules of PowerShell 7 nor a library or a system folder of somebody else', () => {
  const real = process.env.SystemRoot;
  process.env.SystemRoot = 'D:\\planted';
  try {
    const { windows, calls } = withPrograms(answering(LIST));
    windows.startOf(ME);
    windows.listeningPorts();
    assert.deepEqual(calls.map(([, program]) => program), ['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'C:\\Windows\\System32\\netstat.exe']);
    for (const [, , , { env }] of calls) assert.deepEqual([env.SystemRoot, env.windir], ['C:\\Windows', 'C:\\Windows']);
    const passed = cleanEnv({ PATH: 'a', PSModulePath: 'b', PSMODULEPATH: 'c', SYSTEMROOT: 'd', WinDir: 'e', COR_PROFILER_PATH: 'f', COMPlus_Version: 'g' });
    assert.deepEqual(passed, { PATH: 'a', SystemRoot: 'C:\\Windows', windir: 'C:\\Windows' });
  } finally { if (real === undefined) delete process.env.SystemRoot; else process.env.SystemRoot = real; }
});

test('one question is one listing', () => {
  for (const [name, ...args] of [['startOf', ME], ['inspectPids', [ME, SERVER]], ['parentOf', ME], ['allProcesses'], ['oneProcess', ME], ['inspectPidsAsync', [ME, SERVER]], ['oneProcessAsync', ME], ['namedProcesses'], ['allProcessesAsync', done], ['listCommands', done], ['listWithStart', done], ['listeningPorts'], ['listenersOn', 80]]) {
    const { windows, calls } = withPrograms(answering(LIST));
    windows[name](...args);
    assert.equal(calls.length, 1, name);
  }
  const { windows, calls } = withPrograms(answering(LIST));
  assert.deepEqual([windows.inspectPids([]), windows.workingDirOf(ME), windows.workingDirsOf([ME]), windows.listWithAge(), windows.processListRefused()], [new Map(), '', {}, null, false]);
  assert.equal(calls.length, 0);
});

test('one process, or a few', () => {
  const { windows } = withPrograms(answering(LIST));
  assert.deepEqual([windows.startOf(SERVER), windows.startOf(4000000000), windows.parentOf(SERVER), windows.parentOf(CHILD)], [at('09:01:00'), '', CLAUDE, 0]);
  assert.deepEqual(windows.inspectPids([SERVER, STRANGER, 4000000000]), new Map([
    [SERVER, { start: at('09:01:00'), command: ARABIC }],
    [STRANGER, { start: at('08:30:00'), command: '', unreadable: true }],
  ]));
});

test('the lists are read by the readers of the ps lists', async () => {
  const { windows } = withPrograms(answering(LIST));
  const later = (name) => new Promise((resolve, reject) => { windows[name]((error, text) => (error ? reject(error) : resolve(text))); });
  const rows = parsePs(windows.allProcesses());
  assert.equal(rows.length, ROWS.length - 1);
  const { etimeSec, ...server } = rows.find((proc) => proc.pid === SERVER);
  assert.deepEqual(server, { pid: SERVER, ppid: CLAUDE, cpu: 0, uid: null, command: 'node.exe "C:\\مشروع جديد\\monitor\\server.js" --port 1' }, 'the owner is nobody');
  assert.ok(Math.abs(etimeSec - Math.max(0, (Date.now() - Date.parse(at('09:01:00'))) / 1000)) < 5);
  assert.equal(rows.find((proc) => proc.pid === STRANGER).command, '(unknown)');
  assert.deepEqual(parsePs(windows.oneProcess(SERVER)).map((proc) => proc.pid), [SERVER]);
  assert.equal(windows.oneProcess(4000000000), '');
  assert.deepEqual(parsePs(await later('allProcessesAsync')).map((proc) => proc.pid), rows.map((proc) => proc.pid));
  assert.ok((await later('listCommands')).split('\n').includes(`${CLAUDE} 4 claude.exe`));
  const below = asOnWindows('janitor-claims.js').claimableDescendants(await later('listWithStart'), CLAUDE, { classify: () => 'chrome', kinds: ['chrome'] });
  assert.deepEqual(below.map(({ pid, start }) => [pid, start]), [[ME, at('09:00:05')], [SERVER, at('09:01:00')]]);
  assert.deepEqual(windows.namedProcesses().filter((proc) => [SERVER, STRANGER].includes(proc.pid)), [
    { pid: SERVER, ppid: CLAUDE, name: 'node', command: ARABIC }, { pid: STRANGER, ppid: 4, name: 'svchost', command: 'svchost' },
  ]);
});

test('what the server asks while it goes on answering: the same answers, and "not known" for any failure, never an error', async () => {
  const { windows, calls } = withPrograms(answering(LIST));
  const pids = [SERVER, STRANGER, 4000000000];
  assert.deepEqual(await windows.inspectPidsAsync(pids), windows.inspectPids(pids));
  assert.deepEqual(parsePs(await windows.oneProcessAsync(SERVER)).map((proc) => proc.pid), [SERVER]);
  assert.equal(await windows.oneProcessAsync(4000000000), '');
  assert.deepEqual([await windows.inspectPidsAsync([]), calls.length], [new Map(), 4], 'no question, no listing');
  const failing = (_name, _program, _args, _options, callback) => void callback(new Error('timed out'), LIST);
  for (const answer of [refused, failing, answering('Get-CimInstance : Access denied')]) {
    const { windows: broken } = withPrograms(answer);
    assert.deepEqual([await broken.inspectPidsAsync(pids), await broken.oneProcessAsync(SERVER)], [new Map(), '']);
  }
});

test('any failure is "not known"', async () => {
  const silent = (name, _program, _args, _options, callback) => (name === 'execFile' ? void callback(null, '') : '');
  const failing = (name, _program, _args, _options, callback) => { if (name === 'execFile') { callback(new Error('timed out'), LIST); return undefined; } return refused(); };
  for (const answer of [silent, failing, answering('Get-CimInstance : Access denied')]) {
    const { windows } = withPrograms(answer);
    assert.deepEqual([windows.startOf(ME), windows.inspectPids([ME]), windows.parentOf(ME), windows.allProcesses(), windows.oneProcess(ME), windows.namedProcesses(), windows.listeningPorts(), windows.listenersOn(80)], ['', new Map(), 0, null, null, [], {}, []]);
    for (const name of ['allProcessesAsync', 'listCommands', 'listWithStart', 'listStates']) {
      const [error, text] = await new Promise((resolve) => { windows[name]((...result) => resolve(result)); });
      assert.deepEqual([error instanceof Error, text], [true, ''], name);
    }
  }
  const { windows } = withPrograms(refused);
  assert.throws(() => windows.listCommands(done), { code: 'EPERM' }, 'as execFile does');
  const [error, text] = await new Promise((resolve) => { windows.allProcessesAsync((...result) => resolve(result)); });
  assert.deepEqual([error.code, text], ['EPERM', ''], 'the server waits for this one: it is told, nothing is thrown');
});

test('why a question has no answer, in words', () => {
  const { windows } = withPrograms(refused);
  const ask = (tool, result) => windows.toolProblem(tool, { run: () => result });
  assert.equal(ask('ps', { status: 0, stdout: LIST }), '');
  assert.match(ask('ps', { error: { code: 'ENOENT' } }), /list of processes cannot be read on this Windows: PowerShell is not in the system folder/);
  assert.match(ask('ps', { error: { code: 'ETIMEDOUT' }, stdout: LIST }), /did not answer in time/);
  assert.match(ask('ps', { status: 1, stdout: '' }), /a rule of this computer may restrict it/);
  assert.match(ask('lsof', { status: 0, stdout: 'nothing' }), /open ports cannot be read on this Windows: netstat/);
  assert.equal(ask('git', { status: 0, stdout: 'git version 2.55.0.windows.3' }), '');
});

// ---- Ports ----

const netstat = (title, state, [listening, established]) => ['', title, '', state,
  `  TCP    0.0.0.0:135            0.0.0.0:0              ${listening}       1504`,
  `  TCP    127.0.0.1:6400         0.0.0.0:0              ${listening}       7312`,
  `  TCP    127.0.0.1:6400         127.0.0.1:51234        ${established}     7312`,
  `  TCP    192.0.2.7:51300        198.51.100.4:443       ${established}     9000`,
  `  TCP    [::]:135               [::]:0                 ${listening}       1504`,
  `  TCP    [::1]:6401             [::]:0                 ${listening}       7312`,
  `  TCP    [fe80::1%12]:6402      [::]:0                 ${listening}       7312`,
  '  UDP    0.0.0.0:5353           *:*                                    2000',
  '  UDP    [::]:5353              *:*                                    2000', ''].join('\r\n');

test('netstat: listeners of both kinds, in any language of the computer', () => {
  const expected = { 1504: [135], 7312: [6400, 6401, 6402] };
  const texts = {
    English: netstat('Active Connections', '  Proto  Local Address          Foreign Address        State           PID', ['LISTENING', 'ESTABLISHED']),
    German: netstat('Aktive Verbindungen', '  Proto  Lokale Adresse         Remoteadresse          Status           PID', ['ABH\u00d6REN', 'HERGESTELLT']),
    Spanish: netstat('Conexiones activas', '  Proto  Direcci\u00f3n local        Direcci\u00f3n remota       Estado          PID', ['ESCUCHANDO', 'ESTABLECIDA']),
    'two words': netstat('x', 'x', ['EN \u00c9COUTE 1', 'CONNEXION \u00c9TABLIE']),
    'no word': netstat('x', 'x', ['', '']),
  };
  for (const [language, text] of Object.entries(texts)) {
    assert.deepEqual(parseListeners(text), expected, language);
    // as it arrives: bytes of an old code page
    assert.deepEqual(parseListeners(Buffer.from(text, 'utf8').toString('latin1')), expected, `${language}, bytes`);
  }
  const { windows } = withPrograms(answering(texts.German));
  assert.deepEqual([windows.listenersOn(6401), windows.listenersOn(135), windows.listenersOn(51234), windows.listenersOn(5353)], [[7312], [1504], [], []]);
  assert.deepEqual(parseListeners('  TCP    0.0.0.0:80    0.0.0.0:0    LISTENING    0\n  TCP 0.0.0.0:x 0.0.0.0:0 LISTENING 5'), {});
});

// ---- What the callers make of it ----

test('a process whose command line cannot be read is "not known": not gone, and not ours', () => {
  const unreadable = (start) => ({ inspect: () => new Map([[ME, { start, command: '', unreadable: true }]]), cwdOf: () => '', root: '/x' });
  assert.equal(recordState({ pid: ME, procStart: at('09:00:00') }, 'server', unreadable(at('09:00:00'))), 'unknown');
  assert.equal(recordState({ pid: ME, procStart: at('09:00:00') }, 'server', unreadable('')), 'unknown');
  assert.equal(recordState({ pid: ME }, 'server', unreadable(at('09:00:00'))), 'unknown');
  assert.equal(recordState({ pid: ME, procStart: at('09:00:00') }, 'server', unreadable(at('09:30:00'))), 'gone', 'another start: a later program');
  const asked = [];
  const answer = (rows) => ({ inspect: (pids) => { asked.push(pids); return new Map(rows); } });
  const other = process.ppid;
  assert.equal(recordState({ pid: other }, 'server', answer([[ME, { start: '', command: 'x' }]])), 'gone');
  assert.equal(recordState({ pid: other }, 'server', answer([])), 'unknown');
  assert.deepEqual(asked, [[other, ME], [other, ME]], '"gone" or "not known" takes one listing');
  const dir = tmpDir('locks-');
  const holds = (holder, info) => {
    fs.writeFileSync(path.join(dir, 'id-TASK-1.lock'), JSON.stringify({ pid: ME, space: require(path.join(MONITOR_DIR, 'lib', 'file-lock')).pidSpace(), task: 'TASK-1', at: new Date().toISOString(), ...holder }));
    return liveGateHolders(dir, { inspect: () => new Map([[ME, info]]) }).length;
  };
  const hidden = (start) => ({ start, command: '', unreadable: true });
  assert.deepEqual([holds({ procStart: 'a' }, hidden('a')), holds({ procStart: 'a' }, hidden('')), holds({}, hidden('a')), holds({ procStart: 'a' }, hidden('b'))], [1, 1, 1, 0]);
});

// This system plays Windows for one command: the two programs are not there, so every question is "not known".
const PLAY = path.join(__dirname, 'support', 'plays-windows.js');
const runAsWindows = (project, script, args) => {
  const temp = tmpDir('temp-');
  const { status, stdout, stderr } = childProcess.spawnSync(process.execPath, ['--require', PLAY, path.join(MONITOR_DIR, script), ...args], { cwd: project.root, encoding: 'utf8', timeout: 60000, env: projectEnv(project, { TEMP: temp, TMP: temp }) });
  return { status, text: stdout + stderr };
};
const NOT_STOPPED = /AgentDesk does not stop processes on Windows yet/;

test('on Windows nothing is stopped: stop, restart, the closing janitor, the gate and work on Console credit say so and leave everything as it is', { skip: process.platform === 'win32' && 'the server is not tried on Windows yet' }, async (t) => {
  const port = await freePort();
  const project = makeProject({ withGit: true, config: { port, language: 'en' } });
  // the server's answer to "who are you" is all that these commands ask of it
  const server = childProcess.spawn(process.execPath, ['-e', "const [root, port] = process.argv.slice(1); require('http').createServer((_, res) => res.end(JSON.stringify({ project: 'temp', root, pid: process.pid, pidSpace: 'win32' }))).listen(Number(port), '127.0.0.1')", project.root, String(port)], { stdio: 'ignore' });
  t.after(() => server.kill());
  const answers = async () => { try { return (await fetch(`http://127.0.0.1:${port}/api/whoami`)).status; } catch { return 0; } };
  await waitFor(async () => (await answers()) === 200, { what: 'the server' });
  for (const command of ['stop', 'restart']) {
    const { status, text } = runAsWindows(project, 'control.js', [command]);
    assert.notEqual(status, 0, text);
    assert.match(text, /server: NOT stopped, it still answers on port \d+: its token file is not there, .*AgentDesk does not stop processes on Windows yet, so nothing was ended/);
    assert.equal(await answers(), 200, `${command}: it still runs`);
  }
  for (const args of [['--apply'], ['--watch'], ['--apply', '--kinds=chrome']]) {
    const { status, text } = runAsWindows(project, 'janitor.js', args);
    assert.deepEqual([status, NOT_STOPPED.test(text), /nothing was closed or removed/.test(text)], [1, true, true], text);
  }
  const key = runAsWindows(project, 'credit-key.js', ['add']);
  assert.deepEqual([key.status, NOT_STOPPED.test(key.text), /Console credit is off/.test(key.text)], [1, true, true], key.text);
  const gate = runAsWindows(project, 'verify.js', ['TASK-1']);
  assert.deepEqual([gate.status, NOT_STOPPED.test(gate.text), /not started/.test(gate.text)], [1, true, true], gate.text);
  assert.equal(fs.existsSync(path.join(project.stateDir, 'checks.json')) && /TASK-1"/.test(fs.readFileSync(path.join(project.stateDir, 'checks.json'), 'utf8')), false, 'no gate is recorded');
});

// ---- The real programs ----

const live = { skip: process.platform !== 'win32' && 'only on Windows' }; // the reason the remote gate's gate.remote.allowedSkips names
const { pidAlive } = require(path.join(MONITOR_DIR, 'lib', 'pid-alive'));
const startChild = async (t, args = []) => {
  const child = childProcess.spawn(process.execPath, ['-e', 'process.stdout.write("up"); setInterval(() => {}, 1000)', ...args], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  t.after(() => child.kill());
  await new Promise((resolve) => child.stdout.once('data', resolve));
  return child;
};

test('live: this process and a child of it: start, parent, command line, the same in two looks', live, async (t) => {
  const windows = require(WINDOWS);
  assert.equal(windows.toolProblem('ps'), '');
  const words = ['a b', '\u0645\u0634\u0631\u0648\u0639', 'it\'s'];
  const child = await startChild(t, words);
  const looks = [windows.inspectPids([ME, child.pid]), windows.inspectPids([ME, child.pid])];
  assert.deepEqual(looks[0], looks[1]);
  const [own, its] = [looks[0].get(ME), looks[0].get(child.pid)];
  assert.ok(Math.abs(Date.parse(own.start) - (Date.now() - process.uptime() * 1000)) < 10000, own.start);
  assert.ok(own.start < its.start);
  for (const word of words) assert.ok(its.command.includes(word), its.command);
  assert.equal(windows.parentOf(child.pid), ME);
  assert.equal(windows.startOf(child.pid), its.start);
  assert.equal(pidAlive(child.pid), true);
  const ended = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await ended;
  await waitFor(() => !pidAlive(child.pid), { what: 'the child to be gone' });
  assert.equal(windows.inspectPids([child.pid]).size, 0);
});

test('live: the list that does not wait holds this process, and the PowerShell of the list is not in it', live, async () => {
  const windows = require(WINDOWS);
  const rows = parsePs(await new Promise((resolve, reject) => { windows.allProcessesAsync((error, text) => (error ? reject(error) : resolve(text))); }));
  assert.ok(rows.length > 10);
  assert.ok(rows.some((proc) => proc.pid === ME));
  assert.equal(rows.some((proc) => proc.ppid === ME && /Win32_Process/.test(proc.command)), false);
});

test('live: ports of both kinds, and none once they are closed', live, async () => {
  const windows = require(WINDOWS);
  assert.equal(windows.toolProblem('lsof'), '');
  for (const host of ['127.0.0.1', '::1']) {
    const server = net.createServer();
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, host, resolve); });
    const { port } = server.address();
    assert.deepEqual(windows.listenersOn(port), [ME], host);
    assert.ok(windows.listeningPorts()[ME].includes(port), host);
    await new Promise((resolve) => server.close(resolve));
    assert.deepEqual(windows.listenersOn(port), [], host);
  }
});
