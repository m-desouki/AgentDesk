// «To decisions» on an idea (TASK-594): the click is a request for the coordinator (suggestion_to_decision), who opens a decision card
// from the idea (card.js decision with "idea"). The idea is off the suggestions list while the click is open and while that card is open.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { makeProject, startScript, runScript, waitFor, tmpDir, pageCookie, withCardFp, readJson } = require('./helpers');
const { SKIP, openPage } = require('./support/browser-page');
const { ideaOf, ideaDecisions, inDecisionOf } = require('../plugin/monitor/lib/idea-decision');
const { settledByOwner, ownerWaiting } = require('../plugin/monitor/lib/owner-wait');

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const draft = (n) => `---\nid: DRAFT-${n}\ntitle: Idea ${n}\nstatus: Draft\ncreated_date: '2026-11-19T10:00:00Z'\nlabels:\n  - suggestion\npriority: medium\n---\n\nsummary ${n}\n`;
const DRAFTS = { 'backlog/drafts/draft-1 - Idea-1.md': draft(1), 'backlog/drafts/draft-2 - Idea-2.md': draft(2) };
const HOUR = 3600 * 1000;

test('a decision holds its idea while it is open, or answered and its click still open; the title must match (draft ids are reused)', () => {
  const now = Date.parse('2026-12-28T12:00:00Z');
  const details = { 'decision-1': { idea: { id: 'DRAFT-1', title: 'Idea  1' } }, 'decision-2': { idea: { id: 'DRAFT-2', title: 'Idea 2' } }, 'decision-3': { idea: { id: 'nope', title: 'x' } } };
  const decisions = [{ id: 'decision-1', open: true }, { id: 'decision-2', open: false }, { id: 'decision-3', open: true }];
  const fresh = new Date(now - 60000).toISOString();
  const held = (requests) => ideaDecisions({ decisions, details, requestsByTarget: new Map(requests), now, staleAfterMs: 24 * HOUR });
  assert.equal(inDecisionOf({ id: 'DRAFT-1', title: 'Idea 1' }, held([])), 'decision-1');
  assert.equal(inDecisionOf({ id: 'DRAFT-1', title: 'Another idea' }, held([])), '', 'a reused draft id is another idea');
  assert.equal(inDecisionOf({ id: 'DRAFT-2', title: 'Idea 2' }, held([])), '', 'a closed decision holds nothing');
  assert.equal(inDecisionOf({ id: 'DRAFT-2', title: 'Idea 2' }, held([['decision-2', { type: 'decide', status: 'picked', createdAt: fresh }]])), 'decision-2', 'answered, the coordinator acts on it');
  assert.equal(inDecisionOf({ id: 'DRAFT-2', title: 'Idea 2' }, held([['decision-2', { type: 'decide', status: 'done', createdAt: fresh }]])), '');
  assert.equal(ideaOf(details['decision-3']), null);
  assert.equal(ideaOf(undefined), null);
});

test('the click settles the idea while it is open; a rejected or done click brings it back unless a decision holds it', () => {
  const at = new Date().toISOString();
  const staleAfterMs = 24 * HOUR;
  for (const [status, settled] of [['pending', true], ['picked', true], ['done', false], ['rejected', false]]) {
    assert.equal(settledByOwner({ type: 'suggestion_to_decision', status, createdAt: at }, { staleAfterMs }), settled, status);
  }
  const old = new Date(Date.now() - 25 * HOUR).toISOString();
  assert.equal(settledByOwner({ type: 'suggestion_to_decision', status: 'pending', createdAt: old }, { staleAfterMs }), false, 'a stale click no longer hides it');
  const waiting = ownerWaiting({ suggestions: [{ id: 'DRAFT-1', created_date: '2026-11-19' }, { id: 'DRAFT-2', created_date: '2026-11-19', inDecision: 'decision-4' }], requestsByTarget: new Map(), staleAfterMs });
  assert.deepEqual([waiting.ideas, waiting.ideaIds], [1, ['DRAFT-1']]);
});

const boot = async (t) => {
  const port = await freePort();
  const project = makeProject({ withGit: true, config: { port }, files: DRAFTS });
  const stand = tmpDir('agentdesk-fake-backlog-');
  fs.writeFileSync(path.join(stand, 'backlog'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(__dirname, 'support', 'fake-backlog.js')}" "$@"\n`, { mode: 0o755 });
  const env = { PATH: `${stand}${path.delimiter}${process.env.PATH}`, FAKE_BACKLOG_DIR: stand };
  const server = startScript(project, 'server.js', [], { env });
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  const state = async () => (await fetch(`${base}/api/state`)).json();
  const click = async (body, { fp = true } = {}) => {
    const res = await fetch(`${base}/api/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'X-AgentDesk': '1', Cookie: await pageCookie(base) }, body: JSON.stringify(fp ? await withCardFp(base, body) : body) });
    const answer = await res.json();
    return [res.status, answer.error || answer.status, answer];
  };
  const card = (verb, input) => runScript(project, 'card.js', [verb, JSON.stringify(input)], { env });
  const idea = async (id) => (await state()).suggestions.find((sg) => sg.id === id);
  return { project, env, state, click, card, idea };
};

test('«To decisions»: a request for the coordinator with the draft\'s title, on the watch line; the idea is off the list until its card closes', { skip: process.platform === 'win32' }, async (t) => {
  const s = await boot(t);
  const watcher = startScript(s.project, 'watch-buttons.js', [], { env: s.env });
  t.after(async () => { watcher.child.kill('SIGTERM'); await watcher.exited; });
  await new Promise((resolve) => setTimeout(resolve, 500));

  assert.deepEqual((await s.click({ type: 'suggestion_to_decision', target: 'DRAFT-1' }, { fp: false })).slice(0, 2), [400, 'reload the page'], 'a card click carries its fingerprint');
  assert.deepEqual((await s.click({ type: 'suggestion_to_decision', target: 'DRAFT-1', note: 'x' })).slice(0, 2), [400, 'suggestion_to_decision takes no note']);
  assert.deepEqual((await s.click({ type: 'suggestion_to_decision', target: 'DRAFT-9' })).slice(0, 2), [400, 'unknown suggestion']);
  const [status, pending, request] = await s.click({ type: 'suggestion_to_decision', target: 'DRAFT-1' });
  assert.deepEqual([status, pending, request.note], [200, 'pending', 'Idea 1']);
  assert.deepEqual((await s.click({ type: 'suggestion_to_decision', target: 'DRAFT-1' })).slice(0, 2), [400, 'a request for this target is already pending']);
  await waitFor(() => new RegExp(`^NEW ${request.id} suggestion_to_decision DRAFT-1 {2}"Idea 1"$`, 'm').test(watcher.output()), { what: `the NEW line in ${watcher.output()}` });

  let now = await s.state();
  assert.equal(now.suggestions.find((sg) => sg.id === 'DRAFT-1').ownerSettled, true);
  assert.deepEqual(now.ownerWaiting.ideaIds, ['DRAFT-2']);

  // the coordinator opens the card from the idea, then closes the click
  const refused = s.card('decision', { title: 'Do idea 9?', summary: 's', idea: 'DRAFT-9' });
  assert.match(refused.stderr, /DRAFT-9/); // the stand-in fails on a missing draft; Backlog.md 1 prints nothing, and card.js says "no draft"
  assert.equal(refused.status, 1);
  assert.equal(fs.existsSync(path.join(s.project.root, 'backlog/decisions')), false, 'no card was made');
  const made = s.card('decision', { title: 'Idea 1?', summary: 'summary 1', task: 'none', options: [{ label: 'Do it', kind: 'yes' }, { label: 'No', kind: 'no' }], idea: 'draft-1' });
  assert.match(made.stdout, /^card: decision decision-1 created with its explanation, made from DRAFT-1 /, made.stderr);
  assert.deepEqual(readJson(path.join(s.project.stateDir, 'details.json'))['decision-1'].idea, { id: 'DRAFT-1', title: 'Idea 1' });
  assert.match(s.card('decision', { title: 'Idea 1 again?', summary: 's', idea: 'DRAFT-1' }).stderr, /decision-1 is already open for DRAFT-1/);
  // the summary written again keeps the link
  s.card('details', { id: 'decision-1', summary: 'summary 1, longer', options: [{ label: 'Do it', kind: 'yes' }, { label: 'No', kind: 'no' }] });
  assert.deepEqual(readJson(path.join(s.project.stateDir, 'details.json'))['decision-1'].idea, { id: 'DRAFT-1', title: 'Idea 1' });
  assert.match(s.card('request-close', { id: request.id, status: 'done', message: 'card decision-1' }).stdout, /done/);

  await waitFor(async () => (await s.idea('DRAFT-1'))?.inDecision === 'decision-1', { what: 'the idea held by decision-1' });
  now = await s.state();
  assert.equal(now.suggestions.find((sg) => sg.id === 'DRAFT-1').ownerSettled, true);
  assert.deepEqual(now.ownerWaiting.ideaIds, ['DRAFT-2'], 'not counted while its card is open');
  assert.deepEqual((await s.click({ type: 'suggestion_to_decision', target: 'DRAFT-1' })).slice(0, 2), [400, 'suggestion already has a decision card']);

  // «No» on the card: answered, the coordinator archives the draft; until it closes the click the idea stays off the list
  // (clicked once the page's copy of the card has the new summary: a click on the old text is refused as changed)
  const [, , answer] = await waitFor(async () => { const sent = await s.click({ type: 'decide', target: 'decision-1', choice: 'rejected', note: 'No' }); return sent[0] === 200 && sent; }, { what: 'the click on decision-1' });
  assert.equal((await s.idea('DRAFT-1')).inDecision, 'decision-1');
  // the pick names the draft and what to do with it, so it is not forgotten after the suggestion_to_decision click is closed
  assert.match(s.card('request-close', { id: answer.id, status: 'picked' }).stdout, /decision-1 was made from idea DRAFT-1 "Idea 1": on no: backlog draft archive DRAFT-1/);
  // a decision closed for good, its draft still there (the coordinator did not archive it): the idea comes back
  assert.match(s.card('request-close', { id: answer.id, status: 'done', message: 'kept' }).stdout, /made from idea DRAFT-1/);
  await waitFor(async () => { const sg = await s.idea('DRAFT-1'); return sg && !sg.inDecision && sg.ownerSettled === false; }, { what: 'the idea back on the list' });
  assert.deepEqual((await s.state()).ownerWaiting.ideaIds.sort(), ['DRAFT-1', 'DRAFT-2']);
});

test('the page: «To decisions» on an idea card and in its drawer, no «Do it»; the idea leaves the panel at the click and is listed with the coordinator', { skip: SKIP }, async (t) => {
  const page = await openPage(t, {}, { files: DRAFTS });
  await page.load();
  await page.eventually("document.querySelectorAll('#ideas .row').length === 2", 'two ideas');
  const buttons = await page.run("[...document.querySelectorAll('#ideas .row[data-item=\"DRAFT-1\"] .act')].map((b) => [b.dataset.type, b.textContent.trim()])");
  assert.deepEqual(buttons, [['suggestion_to_decision', 'To decisions'], ['defer_suggestion', 'Later'], ['dismiss_suggestion', 'Dismiss']]);
  assert.equal(await page.run("document.querySelectorAll('[data-type=\"accept_suggestion\"]').length"), 0, 'no «Do it» anywhere');
  const drawer = await page.run("drawerButtons('DRAFT-1')");
  assert.match(drawer, /data-type="suggestion_to_decision"/);
  assert.doesNotMatch(drawer, /accept_suggestion/);

  await page.run("document.querySelector('#ideas .act[data-type=\"suggestion_to_decision\"][data-target=\"DRAFT-1\"]').click()");
  await page.eventually("!document.querySelector('#ideas .row[data-item=\"DRAFT-1\"]') && !!document.querySelector('#wait-working .row[data-item=\"DRAFT-1\"]')", 'DRAFT-1 with the coordinator');
  assert.equal(await page.run("document.querySelector('#wait-working .row[data-item=\"DRAFT-1\"] .rtag').textContent"), 'Suggestion');
  assert.equal(await page.run("document.querySelectorAll('#ideas .row').length"), 1);
});

test('the page hides an idea a decision card holds, a parked one too', { skip: SKIP }, async (t) => {
  const page = await openPage(t, {}, { files: DRAFTS });
  await page.load();
  await page.eventually("document.querySelectorAll('#ideas .row').length === 2", 'two ideas');
  const shown = await page.run(`(() => {
    const s = structuredClone(lastState);
    s.suggestions = s.suggestions.map((sg) => sg.id === 'DRAFT-1' ? { ...sg, inDecision: 'decision-7', ownerSettled: true } : { ...sg, deferred: true, inDecision: 'decision-8' });
    renderState(s);
    lastState = s;
    return [document.querySelectorAll('#ideas .row').length, !!document.getElementById('sugg-later'), drawerButtons('DRAFT-1')];
  })()`);
  assert.deepEqual(shown.slice(0, 2), [0, false]);
  // its drawer has no buttons that would be refused: it says where to answer
  assert.equal(shown[2], '<span class="sub">A decision card is open for this idea (\u2068decision-7\u2069); answer it there</span>');
});

test('a yes on a card made from an idea: its pick says to start the draft, with its title', () => {
  const project = makeProject({});
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'details.json'), JSON.stringify({ 'decision-3': { summary: 's', options: [], idea: { id: 'DRAFT-4', title: 'Idea "4"' } } }));
  fs.writeFileSync(path.join(project.stateDir, 'requests.jsonl'), `${JSON.stringify({ id: 'aaaaaaaa11', type: 'decide', target: 'decision-3', choice: 'accepted', note: 'Do it', status: 'pending', createdAt: new Date().toISOString() })}\n`);
  const out = runScript(project, 'card.js', ['request-close', JSON.stringify({ id: 'aaaaaaaa11', status: 'picked' })]);
  assert.match(out.stdout, /decision-3 was made from idea DRAFT-4 .*: on yes: monitor_suggestion_start \{"id":"DRAFT-4","title":"Idea \\"4\\""\}/, out.stderr);
});
