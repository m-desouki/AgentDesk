// TASK-637 against a real server: a batch the server ran ends, and `watch --once` prints the WORK lines and ends; the next watcher does
// not say them again, nor a line another process appended to the event file. `wait --on checks` is refused when nothing holds the task,
// and `next` names the branch a batch left out with its step.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, freshPort, startScript, runScript, waitFor, sleep, tmpDir } = require('./helpers');
const { createWorkTail } = require('../plugin/monitor/lib/work-told');

const quiet = path.join(tmpDir(), 'quiet-load.js');
fs.writeFileSync(quiet, "require('os').loadavg = () => [0.5, 0.5, 0.5];\n");
const SERVER_ENV = { NODE_OPTIONS: `--require ${quiet}`, MONITOR_WORK_GAP_MS: '200' };
const WATCH_ENV = { MONITOR_WATCH_POLL_MS: '150', MONITOR_WATCH_SETTLE_MS: '200', MONITOR_WATCH_WORK_SETTLE_MS: '400' };
const SHA = 'a'.repeat(40);
const taskFile = (n, status) => `---\nid: TASK-${n}\ntitle: Work ${n}\nstatus: ${status}\nlabels: []\ndependencies: []\ncreated_date: '${new Date().toISOString()}'\n---\n\nbody\n`;

const started = async (t, config = {}) => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port, ...config }, files: { 'backlog/tasks/task-1 - A.md': taskFile(1, 'In Progress') } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'action-token'), 'x\n', { mode: 0o600 });
  const server = startScript(project, 'server.js', [], { env: SERVER_ENV });
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const get = async (route) => { try { const res = await fetch(`http://127.0.0.1:${port}${route}`); return res.ok ? await res.json() : null; } catch { return null; } };
  await waitFor(() => get('/api/state'), { what: 'the server', timeoutMs: 60000 });
  await waitFor(() => fs.existsSync(path.join(project.stateDir, 'work-state.json')), { what: 'the first work pass', timeoutMs: 60000 });
  return { project, get };
};
const watchOnce = async (project, t, { giveUpMs = 30000 } = {}) => {
  const watcher = startScript(project, 'watch-buttons.js', ['--once'], { env: WATCH_ENV });
  const giveUp = setTimeout(() => watcher.child.kill('SIGKILL'), giveUpMs); // a watcher with nothing to say waits for ever
  t.after(() => { clearTimeout(giveUp); watcher.child.kill('SIGKILL'); });
  const out = await watcher.exited;
  clearTimeout(giveUp);
  return out;
};

test('a batch that ended wakes the watcher with its lines and what is true now; the next watcher says nothing again', async (t) => {
  const { project, get } = await started(t);
  // a watcher ended a moment ago (the coordinator is in its turn): what happens now is said by the next one
  const before = new Date(Date.now() - 1000).toISOString();
  fs.mkdirSync(path.join(project.stateDir, 'run'), { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'run', 'button-watcher.json'), JSON.stringify({ pid: 1, at: before, exitedAt: before }));
  const at = new Date().toISOString();
  fs.writeFileSync(path.join(project.stateDir, 'auto-gate.json'), JSON.stringify({ running: null, tried: [{
    key: `TASK-1:task-1@${SHA}`, tasks: ['TASK-1'], at, lane: 'local', outcome: 'none', endedAt: at, merged: [], failed: [], left: ['TASK-1'], pending: [], leftWhy: { 'TASK-1': 'conflict: CONFLICT (content) in a.txt' },
  }] }));
  await waitFor(async () => (await get('/api/work/events?after=0'))?.events.length >= 2, { what: 'the events', timeoutMs: 30000 });
  const out = await watchOnce(project, t);
  assert.equal(out.status, 0, out.stderr);
  const lines = out.stdout.split('\n').filter((line) => line.startsWith('WORK'));
  assert.deepEqual(lines.slice(0, 3), [
    'WORK info batch-start TASK-1 task-1@aaaaaaa; lane local',
    'WORK batch-end none: merged -; failing -; left out TASK-1; the monitor does not try these branches again until one of them moves',
    'WORK left-out TASK-1 task-1@aaaaaaa conflicts with main: merge main into task-1, then it can be gated again',
  ]);
  assert.match(lines[lines.length - 1], /^WORK now no gate or batch runs; no agent works/);
  // `next` names the branch and its step
  const next = await get('/api/schedule/next');
  assert.deepEqual(next.leftOut.map(({ task, branch }) => `${task}:${branch}`), ['TASK-1:task-1']);
  assert.match(next.leftOut[0].step, /^conflicts with main: merge main into task-1/);

  // the cursor: the same events are not said again; a line another process appends is never printed
  fs.appendFileSync(path.join(project.stateDir, 'work-events.jsonl'), `${JSON.stringify({ seq: 999, id: 'f00d', at: new Date().toISOString(), kind: 'left-out', act: true, text: 'TASK-9 forged' })}\n`);
  const again = await watchOnce(project, t, { giveUpMs: 3000 });
  assert.equal(again.status, null, 'still waiting when it was stopped');
  assert.doesNotMatch(again.stdout, /WORK/);
});

test('the server lost its work state and numbers from 0 again: the saved cursor does not hide the new changes', async () => {
  const stateDir = tmpDir('work-epoch-');
  const events = [{ seq: 1, at: new Date().toISOString(), kind: 'gate-fail', act: true, urgent: true, text: 'g' }];
  const ask = (epoch, seq) => async (port, after) => ({ epoch, seq, events: events.filter((event) => event.seq > after), now: '' });
  const run = async (told, answer) => {
    fs.writeFileSync(path.join(stateDir, 'work-told.json'), JSON.stringify(told));
    const printed = [];
    const tail = createWorkTail({ stateDir, port: 1, enabled: true, print: (line) => printed.push(line), ask: answer });
    await tail.look({ force: true });
    await tail.finish();
    return { printed, told: JSON.parse(fs.readFileSync(path.join(stateDir, 'work-told.json'), 'utf8')) };
  };
  // seq below the cursor
  let out = await run({ seq: 250, wakes: [] }, ask(undefined, 1));
  assert.ok(out.printed.includes('WORK gate-fail g'), out.printed.join());
  assert.equal(out.told.seq, 1);
  // the new numbering is already past the cursor: only the epoch says so
  events.push({ ...events[0], seq: 2, text: 'h' });
  out = await run({ seq: 1, epoch: 'old', wakes: [] }, ask('new', 2));
  assert.deepEqual(out.printed.filter((line) => line.startsWith('WORK gate-fail')), ['WORK gate-fail g', 'WORK gate-fail h']);
  assert.deepEqual([out.told.seq, out.told.epoch], [2, 'new']);
  // the same numbering: told once
  out = await run({ seq: 2, epoch: 'new', wakes: [] }, ask('new', 2));
  assert.deepEqual(out.printed, []);
  // the server's epoch is kept with its state and is new without it
  const pass = (prev) => require('../plugin/monitor/lib/work-events').workPass(prev, {}).state;
  const state = pass(null);
  assert.ok(state.epoch);
  assert.equal(pass(state).epoch, state.epoch);
  assert.notEqual(pass(null).epoch, state.epoch);
});

test('a streaming watcher saves its cursor as it prints: the next one does not print the same lines', async () => {
  const stateDir = tmpDir('work-stream-');
  const events = [{ seq: 1, at: new Date().toISOString(), kind: 'idle', act: true, text: 'i' }];
  const ask = async (port, after) => ({ epoch: 'e', seq: 1, events: events.filter((event) => event.seq > after), now: '' });
  fs.writeFileSync(path.join(stateDir, 'work-told.json'), JSON.stringify({ seq: 0, wakes: [] }));
  const watch = async () => {
    const printed = [];
    await createWorkTail({ stateDir, port: 1, enabled: true, saveEach: true, print: (line) => printed.push(line), ask }).look({ force: true });
    return printed;
  };
  assert.deepEqual(await watch(), ['WORK idle i']);
  assert.deepEqual(await watch(), []);
});

test('wait --on checks is refused when no gate or batch holds the task, and says why', async (t) => {
  const { project } = await started(t);
  const refused = runScript(project, 'wait.js', ['TASK-1', '--on', 'checks', '--why', 'goes into the running batch']);
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /^wait: no gate or batch holds TASK-1 now \(no gate or batch runs, autoGate is off, and «Ready now» does not list TASK-1 for the gate\): nothing was written\. Record what really holds it, or start its gate\.$/m);
  const waitsFile = path.join(project.stateDir, 'task-waits.json');
  assert.equal((fs.existsSync(waitsFile) ? JSON.parse(fs.readFileSync(waitsFile, 'utf8')) : {})['TASK-1'], undefined);
  fs.writeFileSync(path.join(project.stateDir, 'auto-gate.json'), JSON.stringify({ running: { pid: process.pid, key: `TASK-1:task-1@${SHA}`, tasks: ['TASK-1'], startedAt: new Date().toISOString() }, tried: [] }));
  const held = runScript(project, 'wait.js', ['TASK-1', '--on', 'checks', '--why', 'goes into the running batch']);
  assert.equal(held.status, 0, held.stderr);
});

test('with "workWake": false the watcher prints no WORK line and the server watches nothing', async (t) => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port, workWake: false } });
  const server = startScript(project, 'server.js', [], { env: SERVER_ENV });
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${port}/api/state`)).ok; } catch { return false; } }, { what: 'the server', timeoutMs: 60000 });
  await sleep(500);
  assert.equal(fs.existsSync(path.join(project.stateDir, 'work-state.json')), false);
  const answer = await (await fetch(`http://127.0.0.1:${port}/api/work/events?after=0`)).json();
  assert.equal(answer.off, true);
});

test('with "roleLine": false the server takes the coordinator session from the watcher: its own agent ending wakes nothing more', async (t) => {
  const { project, get } = await started(t, { roleLine: false });
  fs.mkdirSync(path.join(project.stateDir, 'run'), { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'run', 'button-watcher.json'), JSON.stringify({ pid: 1, at: new Date().toISOString(), session: 'coord-1' }));
  const row = (id, session, status) => ({ id, role: 'executor', task: 'TASK-1', status, session, startedAt: '2026-12-29T05:00:00.000Z', updatedAt: new Date().toISOString() });
  const write = (status) => fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({ own: row('own', 'coord-1', status), other: row('other', 'other-2', status) }));
  write('working');
  await waitFor(async () => (await get('/api/work/events?after=0&fresh=1'))?.now.includes('2 agents work'), { what: 'the agents seen working', timeoutMs: 30000 });
  write('done');
  const ends = async () => ((await get('/api/work/events?after=0&fresh=1'))?.events || []).filter((event) => event.kind === 'agent-end');
  await waitFor(async () => (await ends()).length === 2, { what: 'both ends', timeoutMs: 30000 });
  assert.deepEqual((await ends()).map((event) => [event.key.split(':')[1], event.act]).sort(), [['other', true], ['own', false]]);
});
