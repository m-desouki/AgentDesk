// The Gate cell of the health strip names the gate that runs. A gate that only waits for its turn (phase 'queued') is listed with the
// running ones, the one queued first even ahead of them, and is never called running.
const test = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, openPage } = require('./support/browser-page');
const i18n = require('../plugin/monitor/i18n');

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
  });
}
