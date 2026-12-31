// A card whose options can be combined, in a real browser: tick boxes that stay on the card, one send with exactly the ticked
// ones, and the server's room for such a note. The browser tests are skipped where no Chrome is installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, pageCookie, startScript, waitFor, withCardFp, freshPort } = require('./helpers');
const { SKIP, openPage } = require('./support/browser-page');
const { answeredStatus } = require('../plugin/monitor/lib/decisions');

const LABELS = ['One alpha', 'Two beta', 'Three gamma', 'Four delta', 'Five epsilon', 'Six zeta', 'Seven eta', 'Eight theta'];
const decision = (id) => `---\nid: ${id}\ntitle: Pick for ${id}\ndate: '2026-01-01 10:00'\nstatus: proposed\n---\n\n## Context\n\nx\n`;
const FILES = { 'backlog/decisions/decision-1 - a.md': decision('decision-1'), 'backlog/decisions/decision-2 - b.md': decision('decision-2') };
const options = (labels) => labels.map((label) => ({ label, effect: '' }));
const writeCards = (project, cards) => fs.writeFileSync(path.join(project.stateDir, 'details.json'), JSON.stringify(cards));
const open = async (t) => {
  const page = await openPage(t, {}, { files: FILES });
  writeCards(page.project, { 'decision-1': { options: options(LABELS), combinable: true }, 'decision-2': { options: options(['Red', 'Blue']) } });
  return page;
};

test('tick three of eight, redraw, send: one request with exactly those three; a single-choice card is unchanged', { skip: SKIP, timeout: 90000 }, async (t) => {
  const { load, run, key, eventually } = await open(t);
  await load();
  await eventually("document.querySelectorAll('#decisions .ny-it').length === 2", 'the two lines of the «Needs you» box');
  await run("document.querySelectorAll('#decisions .ny-it').forEach((it) => setNeedOpen(it, true))");
  const row = '#decisions [data-item="decision-1"]';
  await eventually(`document.querySelectorAll('${row} [role="checkbox"]').length === 8`, 'the tick boxes');
  await run(`window.sent = []; { const real = window.fetch; window.fetch = (url, init) => { if (url === '/api/action') window.sent.push(JSON.parse(init.body)); return real(url, init); }; }`);
  const send = `document.querySelector('${row} [data-tick-send]')`;
  assert.deepEqual(await run(`[${send}.disabled, ${send}.textContent]`), [true, 'Send selected (0)']);
  const box = (i) => `document.querySelectorAll('${row} [role="checkbox"]')[${i}]`;
  const checked = () => run(`[...document.querySelectorAll('${row} [role="checkbox"]')].map((b, i) => (b.getAttribute('aria-checked') === 'true' ? i : -1)).filter((i) => i >= 0)`);
  // the keyboard: Space ticks, and the focus stays on the box through the redraw
  await run(`${box(6)}.focus()`);
  await key(' ', 32, { text: ' ' });
  await eventually(`${box(6)}.getAttribute('aria-checked') === 'true'`, 'the tick from the keyboard');
  assert.equal(await run(`document.activeElement === ${box(6)}`), true, 'the focus is still on the box');
  for (const i of [0, 1, 2, 2]) await run(`${box(i)}.click()`);
  await run('drawnHtml.clear(); render(rawState)');
  assert.deepEqual(await checked(), [0, 1, 6], 'a redraw keeps the ticks');
  assert.deepEqual(await run(`[window.sent.length, ${send}.disabled, ${send}.textContent]`), [0, false, 'Send selected (3)'], 'a tick sends nothing');
  // one option per card elsewhere: plain buttons, no boxes
  assert.deepEqual(await run(`[...document.querySelectorAll('#decisions [data-item="decision-2"] .opts .act')].map((b) => [b.textContent, b.getAttribute('role'), b.dataset.note || ''])`),
    [['Red', null, 'Red'], ['Blue', null, 'Blue'], ['Reject', null, ''], ['Defer', null, '']]);
  await run(`${send}.click()`);
  await eventually('window.sent.length === 1', 'the request');
  const [body] = await run('window.sent');
  assert.deepEqual([body.type, body.target, body.choice, body.note], ['decide', 'decision-1', 'accepted', 'Selected: One alpha, Two beta, Seven eta']);
  await eventually("requestsByTarget.get('decision-1')?.note === 'Selected: One alpha, Two beta, Seven eta'", 'the request in the state');
  await run("openDrawer('decision-1')");
  await eventually("document.getElementById('drawer-acts').textContent.includes('You picked:')", 'the drawer line');
  assert.ok(!(await run("document.getElementById('drawer-acts').textContent")).includes('Selected:'), 'no second heading before the list');
  assert.equal(answeredStatus({ choice: 'accepted', note: body.note }, { combinable: true, options: options(LABELS) }), 'accepted: One alpha; Two beta; Seven eta');
});

test('the recommended option of a tick card is tagged, never filled, so it does not look ticked', { skip: SKIP, timeout: 90000 }, async (t) => {
  const { project, load, run, eventually } = await open(t);
  writeCards(project, { 'decision-1': { options: options(LABELS), combinable: true, recommendation: 'Take Four delta' }, 'decision-2': { options: options(['Red', 'Blue']), recommendation: 'Red' } });
  await load();
  await eventually("document.querySelectorAll('#decisions .ny-it').length === 2", 'the two lines of the «Needs you» box');
  await run("document.querySelectorAll('#decisions .ny-it').forEach((it) => setNeedOpen(it, true))");
  const boxes = "document.querySelectorAll('#decisions [data-item=\"decision-1\"] [data-tick]')";
  await eventually(`${boxes}[3]?.classList.contains('rectick') && !!document.querySelector('#decisions [data-item="decision-2"] .act.recd')`, 'the recommendation marks');
  assert.equal(await run('hasDrafts()'), false);
  const look = (i) => run(`(() => { const b = ${boxes}[${i}]; const s = getComputedStyle(b); return [s.backgroundColor, s.color, b.classList.contains('recd'), getComputedStyle(b, '::after').content]; })()`);
  const same = async (tag) => {
    const [plain, recommended] = [await look(2), await look(3)];
    assert.deepEqual(recommended.slice(0, 3), plain.slice(0, 3), 'the box looks like its neighbour');
    assert.ok([tag, 'attr(data-tag)'].includes(recommended[3]), recommended[3]);
    assert.equal(await run(`${boxes}[3].dataset.tag`), tag.slice(1, -1));
  };
  await same('"Suggested"');
  await run(`${boxes}[2].click(); ${boxes}[3].click()`);
  assert.equal(await run('hasDrafts()'), true, 'ticks keep the page from reloading itself');
  await new Promise((done) => setTimeout(done, 300)); // the colours' transition
  await same('"Suggested"');
});

test('the drawer has the same tick boxes', { skip: SKIP, timeout: 90000 }, async (t) => {
  const { load, run, eventually } = await open(t);
  await load();
  await run("openDrawer('decision-1')");
  await eventually("document.querySelectorAll('#drawer-acts [role=\"checkbox\"]').length === 8", 'the tick boxes');
  await run("document.querySelectorAll('#drawer-acts [role=\"checkbox\"]')[3].click()");
  assert.deepEqual(await run("[document.querySelectorAll('#drawer-acts [aria-checked=\"true\"]').length, document.querySelector('#drawer-acts [data-tick-send]').dataset.note]"), [1, 'Selected: Four delta']);
});

test('the note has room for the list only on a card whose options can be combined; no chosen option is cut from the status', { timeout: 60000 }, async (t) => {
  const port = freshPort();
  const project = makeProject({ config: { port, language: 'en' }, files: FILES });
  const long = Array.from({ length: 8 }, (_, i) => `Q${i + 1} ${'x'.repeat(60)}`);
  fs.mkdirSync(project.stateDir, { recursive: true });
  writeCards(project, { 'decision-1': { options: options(long), combinable: true }, 'decision-2': { options: options(long) } });
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await (await fetch(`${base}/api/state`)).json()).decisions.length === 2; } catch { return false; } }, { what: 'the server', timeoutMs: 20000 });
  const click = async (target, note) => {
    const res = await fetch(`${base}/api/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'X-AgentDesk': '1', Cookie: await pageCookie(base) }, body: JSON.stringify(await withCardFp(base, { type: 'decide', target, choice: 'accepted', note })) });
    return [res.status, (await res.json()).error];
  };
  const note = `Selected: ${long.join(', ')}`;
  assert.ok(note.length > 300);
  assert.deepEqual(await click('decision-2', note), [400, 'note must be a string up to 300 chars']);
  assert.deepEqual(await click('decision-1', 'y'.repeat(4001)), [400, 'note must be a string up to 4000 chars']);
  assert.deepEqual(await click('decision-1', note), [200, undefined]);
  assert.equal(answeredStatus({ choice: 'accepted', note }, { combinable: true, options: options(long) }), `accepted: ${long.join('; ')}`);
});
