// A card whose note the coordinator closed waits on the coordinator, not on the owner: the rule, the server's counts, and the card in
// a real browser (headless Chrome over the DevTools protocol; skipped where no Chrome is installed).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, runScript, startScript, waitFor, readJson, withCardFp, pageCookie, tmpDir, freshPort } = require('./helpers');
const { CHROME, startChrome, closeChrome } = require('./support/chrome');
const { archiveClosedRequests } = require('../plugin/monitor/lib/requests');
const { isWithCoordinator, ownerWaiting, askedByDecision } = require('../plugin/monitor/lib/owner-wait');

const HOUR = 3600 * 1000;
const NOW = Date.parse('2026-11-20T12:00:00Z');
const card = (n, over = {}) => ({ id: `decision-${n}`, title: `Mockup for TASK-1 (${n})`, open: true, date: '2026-11-20 10:00', ...over });
const note = (over = {}) => ({ id: 'n', type: 'note', target: 'decision-1', createdAt: '2026-11-20T11:00:00Z', at: '2026-11-20T11:05:00Z', status: 'done', cardFp: 'aaaa', asks: false, ...over });
const held = (over = {}) => isWithCoordinator({ decision: card(1), note: note(), fp: 'aaaa', now: NOW, staleAfterMs: 6 * HOUR, ...over });

test('when a card waits on the coordinator, and when it is the owner\'s again', () => {
  assert.equal(held(), true, 'closed as done');
  assert.equal(held({ note: note({ status: 'picked' }) }), true, 'claimed');
  assert.equal(held({ note: note({ status: 'picked' }), now: NOW + 7 * HOUR }), false, 'claimed and left for too long');
  assert.equal(held({ now: NOW + 1000 * HOUR }), true, 'a done note does not get old');
  for (const status of ['pending', 'rejected', 'superseded']) assert.equal(held({ note: note({ status }) }), false, status);
  assert.equal(held({ note: note({ asks: true }) }), false, 'the answer is a question');
  assert.equal(held({ fp: 'bbbb' }), false, 'the card was rewritten after the note');
  assert.equal(held({ note: note({ cardFp: undefined }) }), false, 'a note from before the fingerprint was kept');
  assert.equal(held({ note: note({ asks: undefined }) }), false, 'closed by a version that wrote no asks');
  assert.equal(held({ decision: card(1, { deferred: true }) }), false, 'deferred is deferred');
  assert.equal(held({ note: undefined }), false);
  assert.equal(held({ decision: card(1, { open: false }) }), false);
  assert.equal(held({ clickedAt: '2026-11-20T11:30:00Z' }), false, 'a click newer than the note');
  assert.equal(held({ clickedAt: '2026-11-20T10:30:00Z' }), true, 'an older one');
});

test('the newest note of an open decision is not archived', (t) => {
  const dir = tmpDir('agentdesk-archive-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'requests.jsonl');
  const old = (id, target) => ({ ...note({ id, target, createdAt: '2026-01-01T00:00:00Z', at: '2026-01-02T00:00:00Z' }) });
  fs.writeFileSync(file, [old('a', 'decision-1'), old('b', 'decision-1'), old('c', 'decision-2')].map((row) => `${JSON.stringify(row)}\n`).join(''));
  assert.deepEqual(archiveClosedRequests(file, path.join(dir, 'archive'), NOW, { isOpenDecision: (id) => id === 'decision-1' }), { archived: 2, live: 1 });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).id, 'b');
});

test('such a card is not counted, and its task says why', () => {
  const decisions = [card(1, { withCoordinator: true })];
  const counts = ownerWaiting({ decisions, requestsByTarget: new Map(), staleAfterMs: HOUR });
  assert.deepEqual([counts.count, counts.ids], [0, []]);
  assert.equal(askedByDecision({ decisions, staleAfterMs: HOUR }).get('TASK-1'), 'coordinator');
  assert.equal(ownerWaiting({ decisions: [card(1), card(2)], requestsByTarget: new Map(), staleAfterMs: HOUR }).count, 2, 'two unanswered cards on one task both count');
  const both = [...decisions, card(2)];
  assert.deepEqual(ownerWaiting({ decisions: both, requestsByTarget: new Map(), staleAfterMs: HOUR }).ids, ['decision-2'], 'a newer card on the same task: only it counts');
  assert.equal(askedByDecision({ decisions: both, staleAfterMs: HOUR }).get('TASK-1'), 'open', 'another card still asks');
});

const decisionFile = `---\nid: decision-1\ntitle: Which mockup for TASK-1\ndate: '2026-11-20 10:00'\nstatus: proposed\n---\n\n## Context\n\nWhich one?\n`;
const serve = async (t) => {
  const port = freshPort();
  const project = makeProject({ config: { port }, files: { [path.join('backlog', 'decisions', 'decision-1 - Mockup.md')]: decisionFile } });
  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  const state = async () => (await fetch(`${base}/api/state`)).json();
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server', timeoutMs: 20000 });
  const act = async (body) => (await fetch(`${base}/api/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'X-AgentDesk': '1', Cookie: await pageCookie(base) }, body: JSON.stringify(await withCardFp(base, body)) })).json();
  const sendNote = async (comment) => { const sent = await act({ type: 'note', target: 'decision-1', comment }); assert.ok(sent.id, JSON.stringify(sent)); return sent; };
  const run = (verb, input) => { const done = runScript(project, 'card.js', [verb, JSON.stringify(input)]); assert.equal(done.status, 0, done.stderr); };
  const counted = async (count, what) => waitFor(async () => (await state()).ownerWaiting.count === count, { what });
  const writeCard = (summary) => run('details', { id: 'decision-1', summary, options: [{ label: 'Table', effect: 'Rows' }, { label: 'Cards', effect: 'Tiles' }] });
  // a note names the card as it reads, so the server must have the options before one is sent
  const written = async () => waitFor(async () => (await state()).decisions[0]?.options?.length === 2, { what: 'the options' });
  return { base, state, sendNote, run, counted, writeCard, written };
};

test('the server: a closed note takes the card off the owner\'s count until something asks them again', async (t) => {
  const { state, sendNote, run, counted, writeCard, written } = await serve(t);
  writeCard('Two layouts.');
  await written();
  await counted(1, 'the open card');
  const sent = await sendNote('Neither. Ask for a mockup elsewhere.');
  await counted(1, 'an unanswered note still counts');

  run('request-close', { id: sent.id, status: 'picked' });
  await counted(0, 'claimed');
  run('request-close', { id: sent.id, status: 'done', message: 'The work is under way.' });
  const now = await state();
  assert.deepEqual([now.ownerWaiting.count, now.decisions[0].withCoordinator, now.decisions[0].open], [0, true, true]);

  run('request-close', { id: sent.id, status: 'done', message: 'The work is under way.', asks: true });
  await counted(1, 'closed as a question');
  run('request-close', { id: sent.id, status: 'done', message: 'The work is under way.' });
  await counted(0, 'no question after all');
  writeCard('Three layouts.');
  await counted(1, 'the card was rewritten');
});

test('the card in the page: in its place with «Your note is with the coordinator», the coordinator\'s words, its options, and not counted', { skip: !CHROME }, async (t) => {
  const { base, sendNote, run, counted, writeCard, written } = await serve(t);
  writeCard('Two layouts.');
  await written();
  const sent = await sendNote('لا يعجبني، اكتب وصفا لأداة رسم تجهز لنا النموذج');
  run('request-close', { id: sent.id, status: 'picked', message: 'أجهز صورتين أوضح للخيارين' });
  await counted(0, 'the held card');

  const dir = tmpDir('agentdesk-chrome-');
  const profile = path.join(dir, 'profile');
  const chrome = startChrome(profile);
  let ws;
  t.after(async () => {
    ws?.close();
    await closeChrome(chrome, dir);
  });
  const devtools = await waitFor(() => { try { return fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim() || null; } catch { return null; } }, { what: 'Chrome to start', timeoutMs: 30000 });
  const target = await waitFor(async () => { try { return (await (await fetch(`http://127.0.0.1:${devtools}/json/list`)).json()).find((x) => x.type === 'page'); } catch { return null; } }, { what: 'a page target' });
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let next = 0; const waiting = new Map();
  ws.onmessage = (event) => { const msg = JSON.parse(event.data); const handler = waiting.get(msg.id); if (typeof handler === 'function') handler(msg); waiting.delete(msg.id); };
  const send = (method, params = {}) => new Promise((done) => { const id = ++next; waiting.set(id, done); ws.send(JSON.stringify({ id, method, params })); });
  const run_ = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result?.result?.value;
  await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: base });
  // decision-494: picked up with a message, the card keeps its place among «Waits on your reply», marked, and is counted nowhere
  const line = `document.querySelector('#decisions .ny-it[data-item="decision-1"]')`;
  await waitFor(() => run_(`!!${line}?.querySelector('.ny-coord')`), { what: 'the held card in its place', timeoutMs: 20000 });
  const held = await run_(`(() => { const it = ${line}; const head = it.previousElementSibling; return [it.querySelector('.ny-coord').textContent, it.querySelector('.ny-s').textContent.includes('المنسق: أجهز صورتين أوضح للخيارين'), head.dataset.group, head.querySelector('.num')?.textContent ?? 'no number', head.querySelector('.gh-coord')?.textContent, document.getElementById('dec-cnt').textContent, !!document.querySelector('#working [data-item="decision-1"]'), /^\\(\\d+\\)/.test(document.title)]; })()`);
  assert.deepEqual(held, ['ملاحظتك عند المنسق', true, 'reply', 'no number', '· 1 عند المنسق', '0', false, false], 'a group of held cards alone says no «0»');
  await run_(`setNeedOpen(${line}, true)`);
  const opened = await run_(`(() => { const row = ${line}.querySelector('.row'); return [row.querySelector('.qa-progress .pill')?.textContent, row.querySelector('.qa-progress .qa-t')?.textContent, !!row.querySelector('.qa-wait, .rtag'), row.querySelectorAll('[data-type="decide"], .opts button').length > 1]; })()`);
  assert.deepEqual(opened, ['يعمل عليها', 'أجهز صورتين أوضح للخيارين', false, true], 'the coordinator\'s words in place of «its answer shows here»; the buttons stay live');
  if (process.env.SHOT) {
    await run_(`document.getElementById('waitbox').scrollIntoView()`);
    await new Promise((resolve) => setTimeout(resolve, 600));
    fs.writeFileSync(process.env.SHOT.replace(/\.png$/, '-held.png'), Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64'));
  }

  run('request-close', { id: sent.id, status: 'done', message: 'العمل جار على الوصف.' });
  await waitFor(() => run_(`${line}?.querySelector('.row .qa-t')?.textContent === 'العمل جار على الوصف.'`), { what: 'the answer', timeoutMs: 20000 });
  const seen = await run_(`(() => { const it = ${line}; const row = it.querySelector('.row'); return [!!it.querySelector('.ny-coord'), row.querySelectorAll('[data-type="decide"], .opts button').length > 1, /^\\(\\d+\\)/.test(document.title)]; })()`);
  // with its new answer it is a plain line of the «Needs you» box (Read the answer); the tab title does not count it
  assert.deepEqual(seen, [false, true, false]);
  if (process.env.SHOT) {
    await run_(`document.querySelectorAll('#decisions .ny-it').forEach((it) => setNeedOpen(it, true)); document.getElementById('waitbox').scrollIntoView()`);
    await new Promise((resolve) => setTimeout(resolve, 600));
    fs.writeFileSync(process.env.SHOT, Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64'));
  }
});
