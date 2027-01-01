// The Gate cell of the health strip names the gate that runs. A gate that only waits for its turn (phase 'queued') is listed with the
// running ones, the one queued first even ahead of them, and is never called running.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, startScript, waitFor, freshPort } = require('./helpers');
const { SKIP, openPage } = require('./support/browser-page');
const { forScript } = require('./support/for-script');
const i18n = require('../plugin/monitor/i18n');
const gateLock = require('../plugin/monitor/lib/gate-lock');


test('the machine reading names the live gates that only wait for their turn', async (t) => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port, net: false } });
  const locks = path.join(project.stateDir, 'locks');
  for (const id of ['TASK-48', 'TASK-49']) assert.equal(gateLock.acquire(`id-${id}`, { dir: locks, info: { task: id } }).ok, true);
  fs.writeFileSync(path.join(project.stateDir, 'checks.json'), JSON.stringify({ 'TASK-48': { task: 'TASK-48', result: 'running' }, 'TASK-49': { task: 'TASK-49', result: 'running', phase: 'queued' } }));
  const server = startScript(project, 'server.js', []);
  t.after(() => server.child.kill('SIGKILL'));
  const machine = await waitFor(async () => { try { return (await (await fetch(`http://127.0.0.1:${port}/api/state`, { signal: AbortSignal.timeout(3000) })).json()).machine; } catch { return null; } }, { what: 'the state', timeoutMs: 30000 });
  assert.deepEqual([[...machine.gateIds].sort(), machine.gateWaitIds, machine.gates], [['TASK-48', 'TASK-49'], ['TASK-49'], 2]);
});

const CELL = `document.querySelector('#hcells .hc[data-jump="tests-sec"]')`;
const queued = { id: 'TASK-49', lane: 'full', phase: 'queued', queuedAt: '2026-11-19T11:00:00Z', wait: { layer: 'machine', holder: null } };
const active = { id: 'TASK-48', lane: 'fast', startedAt: '2026-11-19T11:05:00Z', usualMs: 0 };
const last = { id: 'TASK-47', lane: 'fast', result: 'passed', finishedAt: '2026-11-19T10:00:00Z' };
// Drawn and read in one evaluation: the page's own reads of the gates would put the server's answer back in between.
const DRAW = (running) => `(() => {
  gates = ${JSON.stringify({ lanes: {}, running, recent: [last] })};
  renderHealth();
  const cell = ${CELL};
  return [cell.querySelector('.gid').textContent, cell.querySelector('.kst').textContent, cell.querySelector('.bdg').className, cell.title];
})()`;
// The Load cell's tooltip and the header's where chip, from the machine reading (no gate list yet) and from the gate list.
const ELSEWHERE = (running) => `(() => {
  gates = ${JSON.stringify({ lanes: {}, running, recent: [] })};
  lastState.machine = { ...lastState.machine, gateIds: ['TASK-49', 'TASK-48'], gateWaitIds: ['TASK-49'], heavyLocalWork: {} };
  renderHealth();
  updateWherePill();
  return [document.querySelector('#hcells .hc[data-jump="tiles"]').title, document.getElementById('sp-where').dataset.tip];
})()`;

for (const language of ['ar', 'en']) {
  test(`the gate cell: the running gate, else a waiting one, else the last finished (${language})`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const { run, load } = await openPage(t, { language });
    await load();
    const tx = (name, vars) => i18n.translate(language, name, vars);
    const words = tx('ops');
    assert.equal(words.gateWait, { ar: 'ينتظر', en: 'waiting' }[language]);
    const running = tx('gate.tipOn', { ids: 'TASK-48', pct: '' });
    const waiting = tx('gate.tipWait', { ids: 'TASK-49' });
    assert.deepEqual(await run(DRAW([queued, active])), ['TASK-48', ` · ${words.gateRun}`, 'bdg run', `${running} · ${waiting}`]);
    assert.deepEqual(await run(DRAW([queued])), ['TASK-49', ` · ${words.gateWait}`, 'bdg wait', waiting]);
    const [id, word, square] = await run(DRAW([]));
    assert.deepEqual([id, word, square], ['TASK-47', ` · ${words.gateOk}`, 'bdg ok']);
    const job = (gate) => tx('where.gate', { id: gate });
    for (const list of [[queued, active], []]) {
      const [loadTip, whereTip] = await run(ELSEWHERE(list));
      const ran = tx('load.tip', { name: '', state: '', one: '', five: '', fifteen: '', cores: '', gates: 'TASK-48' }).split(' · ').pop();
      assert.ok(loadTip.endsWith(`${ran} · ${waiting}`), loadTip);
      assert.ok(whereTip.includes(`${job('TASK-49')} (${words.gateWait})`), whereTip);
      assert.ok(whereTip.includes(job('TASK-48')) && !whereTip.includes(`${job('TASK-48')} (`), whereTip);
    }
    const tagOf = (check) => `(() => { const box = document.createElement('div'); box.innerHTML = checkTag(${forScript(check)}); const tag = box.firstChild; const drawn = (name) => { const icon = document.createElement('span'); icon.innerHTML = ico(name); return tag.innerHTML === icon.innerHTML; }; return [tag.getAttribute('aria-label'), drawn('hourglass'), drawn('flask')]; })()`;
    assert.deepEqual(await run(tagOf({ task: 'TASK-49', result: 'running', phase: 'queued' })), [waiting, true, false]);
    assert.deepEqual((await run(tagOf({ task: 'TASK-48', result: 'running' }))).slice(1), [false, true]);
  });
}

// TASK-580: a gate on the gate server has no process here; the gates answer says so, and the where chip does not call it local work.
test('the gates answer names the gate that runs on the gate server, not one whose remote run is on this computer now', async (t) => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port, net: false } });
  const remote = { result: 'running', lane: 'remote', startedAt: new Date().toISOString(), owner: process.pid };
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'checks.json'), JSON.stringify({ 'TASK-51': { task: 'TASK-51', ...remote }, 'TASK-52': { task: 'TASK-52', ...remote, here: true } }));
  const server = startScript(project, 'server.js', []);
  t.after(() => server.child.kill('SIGKILL'));
  const running = await waitFor(async () => { try { return (await (await fetch(`http://127.0.0.1:${port}/api/gates`, { signal: AbortSignal.timeout(3000) })).json()).running; } catch { return null; } }, { what: 'the gates', timeoutMs: 30000 });
  assert.deepEqual(running.map((g) => [g.id, g.lane, g.server]).sort(), [['TASK-51', 'full', true], ['TASK-52', 'full', undefined]]);
});

// The where chip from a gate list and an idle machine: what it lights and what it says.
const CHIP = (running, machine = {}) => `(() => {
  gates = ${JSON.stringify({ lanes: {}, running, recent: [] })};
  lastState.machine = { ...lastState.machine, platform: 'darwin', level: 'ok', gateIds: [], gateWaitIds: [], heavyLocalWork: {}, ...${JSON.stringify(machine)} };
  lastState.workers = [];
  updateWherePill();
  const pill = document.getElementById('sp-where');
  return [pill.dataset.where, pill.dataset.tip];
})()`;

for (const language of ['ar', 'en']) {
  test(`the where chip: a server gate is said to be on the server, a waiting one is not in use (${language})`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const { run, load } = await openPage(t, { language });
    await load();
    const tx = (name, vars) => i18n.translate(language, name, vars);
    const on = (text) => tx('where.on', { text });
    const job = (id) => tx('where.gate', { id });
    const machine = tx('where.machineOs', { os: 'macOS' });
    const tip = (...parts) => tx('where.tip', { text: [...parts, tx('where.modelOff')].join(' · ') });
    const onServer = { ...active, id: 'TASK-51', server: true };
    const off = tx('where.localOff', { machine });
    const server = on(tx('where.server', { jobs: job('TASK-51') }));
    assert.deepEqual(await run(CHIP([onServer])), ['idle', tip(off, server)]);
    assert.deepEqual(await run(CHIP([onServer, active])), ['local', tip(on(tx('where.local', { machine, jobs: job('TASK-48') })), server)]);
    assert.deepEqual(await run(CHIP([queued])), ['idle', tip(off, tx('gate.tipWait', { ids: 'TASK-49' }))]);
    assert.deepEqual(await run(CHIP([queued, onServer])), ['idle', tip(off, tx('gate.tipWait', { ids: 'TASK-49' }), server)]);
    // the load has fallen and the guard waits out its hold: high only from the line where the Load tile says high
    const held = (one, releasesAt) => ({ one, level: 'danger', limits: { high: 10, danger: 30 }, guard: { active: true, step: 1, since: '2026-11-19T11:00:00Z', releasesAt } });
    const highLoad = (one) => ['local', tip(on(tx('where.highLoad', { load: one })))];
    assert.deepEqual(await run(CHIP([], held(8.5, '2026-11-19T11:05:00Z'))), ['idle', tip(off)], 'fallen under the line');
    assert.deepEqual(await run(CHIP([], held(10, '2026-11-19T11:05:00Z'))), highLoad(10), 'fallen, still high');
    assert.deepEqual(await run(CHIP([], held(40, ''))), highLoad(40), 'in danger');
  });
}

for (const language of ['ar', 'en']) {
  test(`the gates table: a server gate says where it runs, only an older local gate that it predates the update (${language})`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const { run, load } = await openPage(t, { language });
    await load();
    const tx = (name) => i18n.translate(language, name);
    const under = (gate) => run(`(() => { const box = document.createElement('div'); box.innerHTML = runningGate(${forScript({ ...active, ...gate })}); return [...box.querySelectorAll('.ox-under')].map((line) => line.textContent); })()`);
    assert.deepEqual(await under({ server: true }), [tx('gate.onServer')]);
    assert.deepEqual(await under({ here: true }), []);
    assert.deepEqual(await under({}), [tx('gate.oldRun')]);
  });
}
