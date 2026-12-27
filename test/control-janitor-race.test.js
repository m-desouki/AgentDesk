// Two `start` at the same moment must begin one janitor watcher. The janitor here is a stand-in that only waits: the only processes
// looked at or signalled are the ones this test starts (and the server of its throwaway project).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { makeProject, runScript, tmpDir, readJson, projectEnv, PLUGIN_DIR } = require('./helpers');
const { inspectPids, pidSpace } = require('../plugin/monitor/lib/file-lock');

const psWorks = inspectPids([process.pid]).has(process.pid);
const skip = !psWorks && 'ps is blocked here (sandbox)';
const CONTROL = path.join(PLUGIN_DIR, 'monitor', 'control.js');
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

// A project whose server runs already, and a preload for `control.js` that starts the stand-in in place of the janitor. Before it
// does, it waits (at most 3 s) for `expected` starts to get there, so that starts which can both get there do. `lockWaitMs` shortens the
// wait for the janitor's lock. The preload's text is fixed: the paths and numbers reach it by the environment.
const setUp = async (t, expected, { lockWaitMs = '' } = {}) => {
  const project = makeProject({ config: { port: await freePort(), net: false, openInBrowser: false, janitor: { enabled: false } } });
  const dir = tmpDir('agentdesk-race-');
  const standIn = path.join(dir, 'janitor.js');
  const begun = path.join(dir, 'begun');
  const preload = path.join(dir, 'preload.js');
  fs.writeFileSync(standIn, 'setTimeout(() => {}, 60000);\n');
  fs.writeFileSync(preload, `const fs = require('fs');
const path = require('path');
const { RACE_DIR, RACE_EXPECTED, RACE_FILE_LOCK, RACE_LOCK_WAIT_MS } = process.env;
if (RACE_LOCK_WAIT_MS) {
  const locks = require(RACE_FILE_LOCK);
  const { withFileLock } = locks;
  locks.withFileLock = (file, work, options) => withFileLock(file, work, file.endsWith('janitor.json.lock') ? { ...options, waitMs: Number(RACE_LOCK_WAIT_MS) } : options);
}
const childProcess = require('child_process');
const real = childProcess.spawn;
childProcess.spawn = (command, args, options) => {
  if (!args.some((arg) => arg.endsWith('janitor.js'))) return real(command, args, options);
  fs.writeFileSync(path.join(RACE_DIR, 'here-' + process.pid), '');
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && fs.readdirSync(RACE_DIR).filter((name) => name.startsWith('here-')).length < Number(RACE_EXPECTED)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  const child = real(command, args.map((arg) => (arg.endsWith('janitor.js') ? path.join(RACE_DIR, 'janitor.js') : arg)), options);
  fs.appendFileSync(path.join(RACE_DIR, 'begun'), child.pid + '\\n');
  return child;
};
`);
  const pids = () => (fs.existsSync(begun) ? fs.readFileSync(begun, 'utf8').split('\n').filter(Boolean).map(Number) : []);
  t.after(() => {
    runScript(project, 'control.js', ['stop']);
    for (const pid of pids()) { try { process.kill(pid, 'SIGKILL'); } catch { /* stopped already */ } }
  });
  const first = runScript(project, 'control.js', ['start']);
  assert.equal(first.status, 0, first.stderr);
  fs.writeFileSync(project.configFile, JSON.stringify({ ...readJson(project.configFile), janitor: { enabled: true } }));
  const env = { ...projectEnv(project), RACE_DIR: dir, RACE_EXPECTED: String(expected), RACE_LOCK_WAIT_MS: String(lockWaitMs), RACE_FILE_LOCK: path.join(PLUGIN_DIR, 'monitor', 'lib', 'file-lock.js') };
  const start = () => new Promise((resolve) => {
    const child = spawn(process.execPath, ['-r', preload, CONTROL, 'start'], { cwd: project.root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
  return { project, start, pids, record: path.join(project.stateDir, 'run', 'janitor.json') };
};

test('start twice at the same moment: one janitor watcher, and the other start says it runs already', { skip }, async (t) => {
  const { start, pids, record } = await setUp(t, 2);
  const outs = await Promise.all([start(), start()]);
  assert.deepEqual(outs.map(({ status }) => status), [0, 0], outs.map(({ stderr }) => stderr).join('\n'));
  assert.equal(pids().length, 1, 'one janitor was begun');
  const [pid] = pids();
  assert.equal(readJson(record).pid, pid);
  const said = outs.map(({ stdout }) => /janitor watcher [^\n]*/.exec(stdout)?.[0]).sort();
  assert.deepEqual(said, [`janitor watcher already running (pid ${pid})`, `janitor watcher started (pid ${pid})`]);
});

test('a janitor lock left by a dead process does not block a start', { skip }, async (t) => {
  const { start, pids, record } = await setUp(t, 1);
  const { pid: dead } = spawnSync(process.execPath, ['-e', '']);
  fs.mkdirSync(path.dirname(record), { recursive: true });
  fs.writeFileSync(`${record}.lock`, `${JSON.stringify({ pid: dead, space: pidSpace(), at: new Date().toISOString() })}\n`);
  const out = await start();
  assert.equal(out.status, 0, out.stderr);
  assert.equal(pids().length, 1);
  assert.match(out.stdout, new RegExp(`janitor watcher started \\(pid ${pids()[0]}\\)`));
  assert.equal(fs.existsSync(`${record}.lock`), false);
});

test('a janitor lock that stays taken: the start succeeds and says that the janitor was not started', { skip }, async (t) => {
  const { start, pids, record } = await setUp(t, 1, { lockWaitMs: 200 });
  fs.mkdirSync(path.dirname(record), { recursive: true });
  const held = `${JSON.stringify({ pid: process.pid, space: pidSpace(), at: new Date().toISOString() })}\n`;
  fs.writeFileSync(`${record}.lock`, held);
  const out = await start();
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(pids(), []);
  assert.match(out.stdout, /janitor watcher not started: could not lock [^\n]*janitor\.json\.lock[^\n]*\nwarning: the monitor runs WITHOUT its janitor/);
  assert.equal(fs.readFileSync(`${record}.lock`, 'utf8'), held, 'the lock of another is left');
});
