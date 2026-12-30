// The page's settings for starting work (lib/work-settings.js): where they are kept, what the server takes, what the watcher prints and what monitor_status says.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { makeProject, startScript, runScript, waitFor, tmpDir, pageCookie, readJson, sleep, PLUGIN_DIR, freshPort } = require('./helpers');
const { pushGuard } = require('../plugin/monitor/push-guard');
const { fileOf } = require('../plugin/monitor/lib/agent-beat');
const { DEFAULTS, changeOf, refusalOf, BLOCK_HELD, settingsFile, readWorkSettings, changeWorkSettings, agentLimitOf, countAgents, workFacts } = require('../plugin/monitor/lib/work-settings');

const newHome = (t) => { const parent = tmpDir('agentdesk-settings-'); t.after(() => { try { fs.chmodSync(path.join(parent, 'desk'), 0o700); } catch { /* not made */ } fs.rmSync(parent, { recursive: true, force: true }); }); return path.join(parent, 'desk'); };
const isRoot = Boolean(process.getuid) && process.getuid() === 0;

test('the defaults, a change, and the same change again; one file per project, by its real path, that only this user can read', (t) => {
  const env = { AGENTDESK_HOME: newHome(t) };
  const [root, other] = [tmpDir(), tmpDir()];
  assert.deepEqual(readWorkSettings(root, env), { parallel: false, agents: 2, paused: false, pushGuard: 'warn' });
  assert.equal(fs.existsSync(env.AGENTDESK_HOME), false, 'reading writes nothing');
  assert.equal(changeWorkSettings(root, { paused: false }, env).changed, false);
  assert.equal(fs.existsSync(env.AGENTDESK_HOME), false, 'nor does a change that changes nothing');
  assert.equal(changeWorkSettings(root, { agents: 4 }, env).changed, true);
  const pause = changeWorkSettings(root, { paused: true }, env);
  const link = path.join(tmpDir(), 'link');
  fs.symlinkSync(root, link);
  assert.deepEqual(readWorkSettings(link, env), { parallel: false, agents: 4, paused: true, pushGuard: 'warn', isSet: true });
  assert.deepEqual(readWorkSettings(other, env), { ...DEFAULTS }, 'another project keeps its own');
  const file = settingsFile(root, env);
  assert.deepEqual([fs.statSync(file).mode & 0o777, fs.statSync(path.dirname(file)).mode & 0o777], [0o600, 0o700]);
  pause.undo();
  assert.equal(readWorkSettings(root, env).paused, false);
});

test('a choice saved before the defaults changed stays as it is', (t) => {
  const env = { AGENTDESK_HOME: newHome(t) };
  const root = tmpDir();
  const file = settingsFile(root, env);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify({ project: fs.realpathSync.native(root), parallel: true, agents: 3, paused: false, at: '2026-12-23T10:00:00.000Z' }), { mode: 0o600 });
  assert.deepEqual(readWorkSettings(root, env), { parallel: true, agents: 3, paused: false, pushGuard: 'warn', isSet: true });
});

test('a file that cannot be trusted or read means the defaults, with the reason, and the next change replaces it', (t) => {
  const env = { AGENTDESK_HOME: newHome(t) };
  const root = tmpDir();
  changeWorkSettings(root, { agents: 4 }, env);
  const file = settingsFile(root, env);
  const good = readJson(file);
  const isDefault = (why) => { const { problem, ...rest } = readWorkSettings(root, env); assert.deepEqual(rest, { ...DEFAULTS }); assert.match(problem, why); };
  const put = (value) => { fs.rmSync(file, { force: true }); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 }); };
  put('{ broken'); isDefault(/not valid JSON/);
  for (const bad of [{ agents: 40 }, { agents: '4' }, { agents: 1 }, { parallel: 'yes' }, { paused: 1 }, { project: '/somewhere/else' }]) { put({ ...good, ...bad }); isDefault(/something else/); }
  put({ ...good, note: 'x'.repeat(70 * 1024) }); isDefault(/too large/);
  put(good); fs.chmodSync(file, 0o666); isDefault(/another user/);
  const copy = path.join(env.AGENTDESK_HOME, 'copy.json'); fs.writeFileSync(copy, JSON.stringify(good), { mode: 0o600 });
  fs.rmSync(file); fs.symlinkSync(copy, file); isDefault(/link/);
  changeWorkSettings(root, { agents: 2 }, env);
  assert.deepEqual([readWorkSettings(root, env).agents, fs.lstatSync(file).isSymbolicLink(), readJson(copy).agents], [2, false, 4], 'the link is replaced, not followed');
});

test('a folder that hides the file is said, not taken for "nothing saved": a pause does not disappear without a word', { skip: isRoot && 'root sees everything' }, (t) => {
  const env = { AGENTDESK_HOME: newHome(t) };
  const root = tmpDir();
  changeWorkSettings(root, { paused: true }, env);
  for (const folder of [path.dirname(settingsFile(root, env)), env.AGENTDESK_HOME]) {
    fs.chmodSync(folder, 0o000);
    const read = readWorkSettings(root, env);
    fs.chmodSync(folder, 0o700);
    assert.deepEqual(read, { ...DEFAULTS, problem: 'it cannot be seen from here' }, folder);
    assert.match(workFacts(read, 0).settings, /it cannot be seen from here/);
  }
  assert.equal(readWorkSettings(root, env).paused, true, 'the pause is still there');
});

test('a change, and taking one back, are refused while the saved settings cannot be seen: nothing is written over them', { skip: isRoot && 'root sees everything' }, (t) => {
  const env = { AGENTDESK_HOME: newHome(t) };
  const root = tmpDir();
  changeWorkSettings(root, { paused: true }, env);
  const { undo } = changeWorkSettings(root, { agents: 4 }, env);
  const file = settingsFile(root, env);
  const saved = fs.readFileSync(file, 'utf8');
  for (const folder of [path.dirname(file), env.AGENTDESK_HOME]) {
    for (const act of [() => changeWorkSettings(root, { agents: 2 }, env), () => changeWorkSettings(root, { paused: false }, env), undo]) {
      fs.chmodSync(folder, 0o000);
      try { assert.throws(act, (e) => e.code === 'EACCES' && /cannot be seen from here, so nothing was changed/.test(e.message)); } finally { fs.chmodSync(folder, 0o700); }
      assert.equal(fs.readFileSync(file, 'utf8'), saved);
    }
  }
  undo();
  assert.deepEqual(readWorkSettings(root, env), { parallel: false, agents: 2, paused: true, pushGuard: 'warn', isSet: true });
});

test('undo puts back only what the change set: a change made since stays', (t) => {
  const env = { AGENTDESK_HOME: newHome(t) };
  const root = tmpDir();
  const settings = () => { const { parallel, agents, paused } = readWorkSettings(root, env); return [parallel, agents, paused]; };
  const agents = changeWorkSettings(root, { agents: 4 }, env); // the first change makes the file
  const pause = changeWorkSettings(root, { paused: true }, env);
  agents.undo();
  assert.deepEqual(settings(), [false, 2, true], 'the pause stays');
  pause.undo();
  assert.deepEqual(settings(), [false, 2, false]);
  const first = changeWorkSettings(root, { agents: 3 }, env);
  changeWorkSettings(root, { agents: 4 }, env);
  first.undo();
  assert.deepEqual(settings(), [false, 4, false], 'nor is a newer value of the same setting taken back');
});

test('undo of the very first change leaves no file', (t) => {
  const env = { AGENTDESK_HOME: newHome(t) };
  const root = tmpDir();
  changeWorkSettings(root, { paused: true }, env).undo();
  assert.equal(fs.existsSync(settingsFile(root, env)), false);
});

test('a project cannot bring its own settings: a home inside it does not count', () => {
  const root = tmpDir();
  assert.ok(!settingsFile(root, { AGENTDESK_HOME: path.join(root, 'desk') }).startsWith(root));
});

test('7 agents: kept as 7, and written so that 1.5.0, which knows no 7, reads 6 and keeps the pause', () => {
  const root = tmpDir();
  const env = { AGENTDESK_HOME: path.join(tmpDir(), 'desk') };
  const inFile = () => { const { agents, isSeven, paused } = JSON.parse(fs.readFileSync(settingsFile(root, env), 'utf8')); return [agents, isSeven, paused]; };
  changeWorkSettings(root, { paused: true }, env);
  const { undo } = changeWorkSettings(root, { agents: 7 }, env);
  assert.deepEqual([readWorkSettings(root, env).agents, inFile()], [7, [6, true, true]]);
  changeWorkSettings(root, { parallel: true }, env);
  assert.equal(readWorkSettings(root, env).agents, 7, 'another change leaves it');
  assert.equal(changeWorkSettings(root, { agents: 7 }, env).changed, false);
  undo();
  assert.deepEqual([readWorkSettings(root, env).agents, readWorkSettings(root, env).parallel], [2, true]);
  changeWorkSettings(root, { agents: 6 }, env);
  assert.deepEqual([readWorkSettings(root, env).agents, inFile()], [6, [6, undefined, true]]);
});

test('9 and 10 agents: kept, and written so that 1.8.0, which stops at 8, reads 8 and keeps the pause', () => {
  const root = tmpDir();
  const env = { AGENTDESK_HOME: path.join(tmpDir(), 'desk') };
  const inFile = () => { const { agents, above, paused } = JSON.parse(fs.readFileSync(settingsFile(root, env), 'utf8')); return [agents, above, paused]; };
  changeWorkSettings(root, { paused: true }, env);
  changeWorkSettings(root, { parallel: true }, env);
  for (const agents of [9, 10]) {
    changeWorkSettings(root, { agents }, env);
    assert.deepEqual([readWorkSettings(root, env).agents, inFile(), agentLimitOf(root, env)], [agents, [8, agents, true], agents]);
    assert.equal(changeWorkSettings(root, { agents }, env).changed, false);
  }
  assert.equal(workFacts(readWorkSettings(root, env), 3).agents, '3 of 10 (set on the page)');
  changeWorkSettings(root, { agents: 8 }, env);
  assert.deepEqual([readWorkSettings(root, env).agents, inFile()], [8, [8, undefined, true]]);
});

test('only the listed values are a change', () => {
  assert.deepEqual(['2', '3', '4', '5', '6', '7', '8', '9', '10'].map((target) => changeOf('set_agents', target).agents), [2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual([changeOf('set_agents', '2'), changeOf('set_parallel', 'off'), changeOf('set_pause', 'on')], [{ agents: 2 }, { parallel: false }, { paused: true }]);
  for (const [type, target] of [['set_agents', '1'], ['set_agents', '11'], ['set_agents', '02'], ['set_agents', 3], ['set_pause', 'yes'], ['set_parallel', 'constructor'], ['set_x', 'on'], ['constructor', 'on']]) assert.equal(changeOf(type, target), undefined, `${type} ${target}`);
});

test('what counts: every agent at work, not background jobs, gates or a worktree; and the facts for the coordinator', () => {
  const at = (name, extra) => ({ name, active: true, ...extra });
  const workers = [at('exec-1'), at('rev-1', { role: 'reviewer' }), at('side', { sideOf: 'exec-1' }), at('job-gate-1', { kind: 'job' }), at('deploy-1'), at('gate-wait'), at('task/TASK-3', { fromWorktree: true }), at('exec-2', { active: false }), at('exec-3', { handedBack: true })];
  assert.equal(countAgents(workers), 3);
  assert.equal(countAgents(undefined), 0);
  assert.deepEqual(workFacts({ ...DEFAULTS }, 1), { agents: '1 working; parallel work is off, one task after another (the default)' });
  assert.deepEqual(workFacts({ parallel: true, agents: 4, paused: true, isSet: true }, 3), { agents: '3 of 4 (set on the page)', paused: true });
  assert.match(workFacts({ ...DEFAULTS, isSet: true }, 2).agents, /^2 working; parallel work is off, one task after another \(set on the page\)/);
  assert.match(workFacts({ ...DEFAULTS, problem: 'it is a link' }, 0).settings, /could not be used/);
});

const startServer = async (t, { config = {} } = {}) => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port, ...config } });
  const env = { AGENTDESK_HOME: newHome(t) };
  const server = startScript(project, 'server.js', [], { env });
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server', timeoutMs: 15000 });
  const cookie = await pageCookie(base);
  const post = async (body, headers = {}) => {
    const res = await fetch(`${base}/api/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'X-AgentDesk': '1', Cookie: cookie, ...headers }, body: JSON.stringify(body) });
    return [res.status, await res.json()];
  };
  const get = async (route) => (await fetch(`${base}${route}`)).json();
  const rows = () => { try { return fs.readFileSync(path.join(project.stateDir, 'requests.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)); } catch { return []; } };
  return { project, env, server, base, post, get, rows };
};

test('the server: an agent that handed its report back and only waits on its background command keeps its row and is not counted', async (t) => {
  const { project, get } = await startServer(t);
  const at = new Date().toISOString();
  const row = (id, agentId) => ({ id, role: 'executor', status: 'working', task: '', note: id, startedAt: at, updatedAt: at, agentId, waitingBackground: 1, recordedBy: 'hook' });
  const trail = (agentId, lines) => { const file = fileOf(project.stateDir, agentId); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${lines}\n`); };
  trail('agent-done01', 'j bjob1\n+ SubagentHandback m\n- SubagentHandback m\n=');
  trail('agent-wait01', 'j bjob2\n+ Bash m\n- Bash m\n=');
  trail('agent-woke01', 'j bjob3\n+ SubagentHandback m\n- SubagentHandback m\n=\n+ Bash m'); // at work again, before the sweep says so
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({ handed: row('handed', 'agent-done01'), waits: row('waits', 'agent-wait01'), woke: row('woke', 'agent-woke01') }));
  await waitFor(async () => (await get('/api/state')).workers.length === 3, { what: 'the two rows', timeoutMs: 15000 });
  const state = await get('/api/state');
  const facts = (list, key) => Object.fromEntries(list.map((a) => [a[key], [Boolean(a.handedBack), Boolean(a.active ?? a.live)]]));
  assert.deepEqual(facts(state.workers, 'name'), { handed: [true, true], waits: [false, true], woke: [false, true] });
  assert.deepEqual(facts(state.pipeline.loose, 'id'), { handed: [true, true], waits: [false, true], woke: [false, true] });
  assert.equal(state.work.running, 2);
});

test('the server: takes the listed values only, with the checks of every click, applies them at once, and tells the page and the coordinator', async (t) => {
  const { env, base, post, get, rows } = await startServer(t);
  assert.deepEqual((await get('/api/state')).work, { ...DEFAULTS, running: 0 });
  for (const headers of [{ Cookie: 'x=1' }, { Origin: 'http://evil.invalid' }, { 'X-AgentDesk': '' }]) assert.equal((await post({ type: 'set_agents', target: '4' }, headers))[0], 403);
  for (const target of ['1', '11', 'on', '4 ', '__proto__']) assert.deepEqual(await post({ type: 'set_agents', target }), [400, { error: 'invalid setting' }], target);
  assert.equal((await post({ type: 'set_agents', target: 4 }))[0], 400);
  assert.deepEqual(await post({ type: 'set_pause', target: 'on', note: 'x' }), [400, { error: 'a setting takes only type and target' }]);
  assert.equal(fs.existsSync(env.AGENTDESK_HOME), false, 'nothing written yet');

  assert.equal((await post({ type: 'set_parallel', target: 'on' }))[0], 200);
  const [status, request] = await post({ type: 'set_agents', target: '4', clientId: 'click-0001' });
  assert.deepEqual([status, request.type, request.target, request.status], [200, 'set_agents', '4', 'done']);
  assert.equal((await post({ type: 'set_agents', target: '4', clientId: 'click-0001' }))[1].id, request.id, 'a retry is the same click');
  assert.equal((await post({ type: 'set_agents', target: '4' }))[1].unchanged, true);
  assert.equal((await post({ type: 'set_pause', target: 'on' }))[0], 200);
  const state = await get('/api/state');
  assert.deepEqual(state.work, { parallel: true, agents: 4, paused: true, pushGuard: 'warn', isSet: true, running: 0 });
  assert.deepEqual(state.requests, [], 'a setting is no card');
  assert.deepEqual(rows().map((row) => `${row.type} ${row.target} ${row.status}`), ['set_parallel on done', 'set_agents 4 done', 'set_pause on done']);
  const { room } = await get('/api/schedule/next');
  assert.deepEqual([room.agents, room.paused], ['0 of 4 (set on the page)', true]);
  assert.equal((await fetch(`${base}/api/state`)).ok, true);
});

test('the facts are there with the list turned off too', async (t) => {
  const { get, post } = await startServer(t, { config: { scheduler: { mode: 'off' } } });
  assert.match((await get('/api/schedule/next')).room.agents, /parallel work is off, one task after another \(the default\)/);
  await post({ type: 'set_parallel', target: 'on' });
  assert.equal((await get('/api/schedule/next')).room.agents, '0 of 2 (set on the page)');
});

// decision-273: block is lowered only with agentdesk push-guard in the owner's own terminal, never by a click or the action token.
test('block holds against the page: warn and off are refused with the command to use, the file is untouched; the command still lowers it', async (t) => {
  const { project, env, post, get, rows } = await startServer(t);
  assert.equal(refusalOf('set_push_guard', 'off', { pushGuard: 'warn' }), '');
  assert.equal(refusalOf('set_pause', 'on', { pushGuard: 'block' }), '');
  assert.equal(refusalOf('set_push_guard', 'block', { pushGuard: 'block' }), '');
  assert.equal((await post({ type: 'set_push_guard', target: 'off' }))[0], 200, 'warn -> off from the page, as before');
  assert.equal((await post({ type: 'set_push_guard', target: 'warn' }))[0], 200, 'and back');
  changeWorkSettings(project.root, { pushGuard: 'block' }, env); // what agentdesk push-guard block writes
  const file = settingsFile(project.root, env);
  const saved = fs.readFileSync(file, 'utf8');
  const before = rows().length;
  for (const target of ['off', 'warn']) {
    assert.deepEqual(await post({ type: 'set_push_guard', target }), [400, { error: BLOCK_HELD }], target);
    assert.deepEqual(await post({ type: 'set_push_guard', target, clientId: `held-${target}-01` }), [400, { error: BLOCK_HELD }], `${target} with a clientId`);
  }
  assert.match(BLOCK_HELD, /agentdesk push-guard warn \(or off\) in your own terminal/);
  assert.equal(fs.readFileSync(file, 'utf8'), saved, 'the file is not written');
  assert.equal(rows().length, before, 'nothing told to the session');
  assert.equal((await get('/api/state')).work.pushGuard, 'block', 'a refused click builds the state again: the page shows block at once');
  assert.equal((await post({ type: 'set_push_guard', target: 'block' }))[1].unchanged, true, 'block again changes nothing');
  assert.equal((await post({ type: 'set_pause', target: 'on' }))[0], 200, 'the other settings are still the page\'s');
  assert.equal(readWorkSettings(project.root, env).pushGuard, 'block', 'and they keep block');

  const terminal = [{ pid: 40, ppid: 30, name: 'node', command: 'node agentdesk.js push-guard warn' }, { pid: 30, ppid: 1, name: 'zsh', command: '-zsh' }, { pid: 1, ppid: 0, name: 'launchd', command: '/sbin/launchd' }];
  const status = pushGuard({ args: ['warn'], config: { root: project.root, name: 'temp' }, env, isTTY: true, ppid: 40, listProcesses: () => terminal, say: () => {}, warn: () => {} });
  assert.equal(status, 0, 'the owner\'s command lowers it');
  assert.equal(readWorkSettings(project.root, env).pushGuard, 'warn');
  assert.equal((await post({ type: 'set_push_guard', target: 'off' }))[0], 200, 'and below block the page works again');
  assert.equal(readWorkSettings(project.root, env).pushGuard, 'off');
});

test('a folder that cannot be written: a clear error, nothing changed, nothing told to the session', { skip: isRoot && 'root writes everywhere' }, async (t) => {
  const { env, post, get, rows } = await startServer(t);
  fs.mkdirSync(env.AGENTDESK_HOME, { mode: 0o500 });
  const [status, body] = await post({ type: 'set_pause', target: 'on' });
  assert.deepEqual([status, body.error, body.code], [500, 'setting not saved', 'EACCES']);
  assert.match(body.hint, /outside the sandbox/);
  assert.deepEqual([(await get('/api/state')).work.paused, rows()], [false, []]);
  fs.chmodSync(env.AGENTDESK_HOME, 0o700);
  assert.equal((await post({ type: 'set_pause', target: 'on' }))[0], 200, 'and it works once the folder can be written');
});

test('a click that cannot be recorded is taken back, and the settings saved before it stay', async (t) => {
  const { project, env, post } = await startServer(t);
  await post({ type: 'set_pause', target: 'on' });
  const requests = path.join(project.stateDir, 'requests.jsonl');
  fs.rmSync(requests); fs.mkdirSync(requests); // no line can be added to a folder
  assert.deepEqual(await post({ type: 'set_agents', target: '4' }), [500, { error: 'could not record request' }]);
  assert.deepEqual(readWorkSettings(project.root, env), { parallel: false, agents: 2, paused: true, pushGuard: 'warn', isSet: true });
});

// A watcher that looks every 200 ms and gathers a batch for 500 ms, not 2 s and 3 s: the waits below are longer than both.
const QUICK_WATCH = { MONITOR_WATCH_POLL_MS: '200', MONITOR_WATCH_SETTLE_MS: '500' };

test('watch --once: a change ends the wait with a plain fact; one between two watchers is printed by the next, an older one is not; a forged one never ends it', async (t) => {
  const { project, env, post } = await startServer(t);
  await post({ type: 'set_agents', target: '3' }); // before any watcher: monitor_status says it
  const watch = () => startScript(project, 'watch-buttons.js', ['--once'], { env: { ...env, ...QUICK_WATCH } });
  const first = watch();
  await waitFor(() => fs.existsSync(path.join(project.stateDir, 'run', 'button-watcher.json')), { what: 'the heartbeat' });
  await sleep(300);
  fs.appendFileSync(path.join(project.stateDir, 'requests.jsonl'), `${JSON.stringify({ id: 'f0f0f0f0f0f0f0f0', type: 'set_pause', target: 'on', status: 'done', createdAt: new Date(Date.now() + 1000).toISOString() })}\n`);
  await waitFor(() => /^UNVERIFIED f0f0f0f0f0f0f0f0/m.test(first.output()), { what: 'the forged line' });
  await sleep(700);
  assert.equal(first.child.exitCode, null, 'still waiting');
  await post({ type: 'set_pause', target: 'on' });
  const ended = await first.exited;
  assert.equal(ended.status, 0);
  assert.match(ended.stdout, /^DONE [0-9a-f]{16} set_pause on \(paused: no new task starts, those under way go on; set on the page, nothing to close\)$/m);
  assert.doesNotMatch(ended.stdout, /set_agents/);

  await post({ type: 'set_pause', target: 'off' });
  const second = await watch().exited;
  assert.match(second.stdout, /^DONE [0-9a-f]{16} set_pause off \(the pause is lifted;/m);
  assert.doesNotMatch(second.stdout, /set_pause on|set_agents/);
  const third = watch();
  await sleep(1200);
  assert.deepEqual([third.child.exitCode, third.output()], [null, ''], 'what was told once is not told again');
  third.child.kill('SIGTERM');
  await third.exited;
});

test('watch --once: a defer made between two watchers is printed with the next batch and does not end the wait', async (t) => {
  const { project, env, post } = await startServer(t);
  const requests = path.join(project.stateDir, 'requests.jsonl');
  const add = (id, type, createdAt) => fs.appendFileSync(requests, `${JSON.stringify({ id, type, target: 'TASK-1', status: 'done', createdAt })}\n`);
  add('1111111111111111', 'defer_task', new Date(Date.now() - 60000).toISOString()); // before any watcher
  const watch = () => startScript(project, 'watch-buttons.js', ['--once'], { env: { ...env, ...QUICK_WATCH } });
  const first = watch();
  await waitFor(() => fs.existsSync(path.join(project.stateDir, 'run', 'button-watcher.json')), { what: 'the heartbeat' });
  await sleep(300);
  await post({ type: 'set_pause', target: 'on' });
  assert.doesNotMatch((await first.exited).stdout, /1111111111111111/);
  await sleep(20);
  add('2222222222222222', 'undefer_task', new Date().toISOString());
  const second = watch();
  await waitFor(() => /^DONE 2222222222222222 undefer_task TASK-1$/m.test(second.output()), { what: 'the restore made in between' });
  await sleep(700);
  assert.equal(second.child.exitCode, null, 'it does not end the wait');
  await post({ type: 'set_pause', target: 'off' });
  assert.doesNotMatch((await second.exited).stdout, /1111111111111111/);
});

test('a change makes no session records: those start with the first bind', (t) => {
  const env = { AGENTDESK_HOME: newHome(t) };
  const project = makeProject();
  changeWorkSettings(project.root, { agents: 3 }, env);
  runScript(project, path.join(PLUGIN_DIR, 'hooks', 'record-agent.js'), [], { env: { ...env, CLAUDE_PROJECT_DIR: project.root, CLAUDE_PID: String(process.pid) }, input: JSON.stringify({ session_id: 's1', cwd: project.root, hook_event_name: 'SessionStart' }) });
  assert.deepEqual(fs.readdirSync(env.AGENTDESK_HOME), ['settings']);
});

test('the skill and the tool say the same: a limit and a pause for tasks not yet started, and no approval', () => {
  const read = (file) => fs.readFileSync(path.join(PLUGIN_DIR, file), 'utf8');
  const skill = read('skills/coordinator/SKILL.md');
  assert.match(skill, /^### How much at once$/m);
  assert.match(skill, /start no new task until it is gone\. A task already under way goes on through its review, fixes, gate and merge as usual; only tasks not yet started wait/);
  assert.match(skill, /A free place is no approval/);
  assert.match(skill, /The owner's settings are in `next\.room`/);
  assert.match(read('mcp/server.js'), /tasks not yet started wait, while a task under way goes on through its review, fixes, gate and merge/);
});

test('a test file that writes into the account\'s own folder fails, also when the error is swallowed', () => {
  const own = path.join(tmpDir('agentdesk-own-'), '.agentdesk'); // stands for ~/.agentdesk
  const file = path.join(tmpDir(), 'careless.js');
  fs.writeFileSync(file, `require(${JSON.stringify(path.join(__dirname, 'helpers'))});
try { require('fs').mkdirSync(${JSON.stringify(path.join(own, 'settings'))}, { recursive: true }); } catch { /* as code that only logs it */ }
`);
  const run = spawnSync(process.execPath, [file], { encoding: 'utf8', env: { ...process.env, AGENTDESK_GUARDED_FOLDER: own }, timeout: 30000 });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /a test without a home of its own: mkdirSync on /);
  assert.equal(fs.existsSync(own), false);
});

// TASK-647 (R8): one reader of the push guard's mode, a locked write, and block lowered only by the owner's own command.
test('a settings file with a problem keeps its block, and a click on another setting keeps it too', (t) => {
  const env = { AGENTDESK_HOME: newHome(t) };
  const root = tmpDir();
  changeWorkSettings(root, { pushGuard: 'block' }, env);
  const file = settingsFile(root, env);
  fs.writeFileSync(file, JSON.stringify({ ...readJson(file), agents: 40 }), { mode: 0o600 });
  const read = readWorkSettings(root, env);
  assert.ok(read.problem);
  assert.equal(read.pushGuard, 'block');
  assert.equal(refusalOf('set_push_guard', 'warn', read), BLOCK_HELD);
  changeWorkSettings(root, { paused: true }, env);
  assert.deepEqual([readWorkSettings(root, env).pushGuard, readWorkSettings(root, env).paused], ['block', true]);
});

test('block is lowered only with byOwner; any other write of a lower mode is refused and changes nothing', (t) => {
  const env = { AGENTDESK_HOME: newHome(t) };
  const root = tmpDir();
  changeWorkSettings(root, { pushGuard: 'block' }, env);
  const before = fs.readFileSync(settingsFile(root, env), 'utf8');
  for (const pushGuard of ['warn', 'off']) assert.throws(() => changeWorkSettings(root, { pushGuard }, env), { message: BLOCK_HELD });
  assert.equal(fs.readFileSync(settingsFile(root, env), 'utf8'), before);
  assert.equal(changeWorkSettings(root, { pushGuard: 'warn' }, env, { byOwner: true }).changed, true);
  assert.equal(readWorkSettings(root, env).pushGuard, 'warn');
});

test('a change waits for the one that holds the settings lock', async (t) => {
  const env = { AGENTDESK_HOME: newHome(t) };
  const root = tmpDir();
  changeWorkSettings(root, { agents: 4 }, env);
  const lock = `${settingsFile(root, env)}.lock`;
  const module = path.join(PLUGIN_DIR, 'monitor', 'lib', 'work-settings.js');
  fs.writeFileSync(lock, `${JSON.stringify({ pid: process.pid, space: '', at: new Date().toISOString() })}\n`);
  const child = require('child_process').spawn(process.execPath, ['-e', `require(${JSON.stringify(module)}).changeWorkSettings(${JSON.stringify(root)}, { paused: true })`], { env: { ...process.env, ...env }, stdio: 'ignore' });
  const exited = new Promise((resolve) => child.on('close', resolve));
  await sleep(700);
  assert.equal(readWorkSettings(root, env).paused, false, 'still waiting');
  fs.rmSync(lock);
  assert.equal(await exited, 0);
  assert.equal(readWorkSettings(root, env).paused, true);
});
