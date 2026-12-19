// A click on a decision, user-action or suggestion card is bound to the card's text: /api/state gives each card a content
// fingerprint (fp), the page sends it back, and the server refuses a click whose card changed since, or that carries none.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { makeProject, startScript, waitFor, tmpDir, pageCookie } = require('./helpers');

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const decisionFile = (n, title = `Pick one ${n}`) => `---\nid: decision-${n}\ntitle: ${title}\ndate: '2026-11-19'\nstatus: proposed\n---\n\nbody\n`;
const draftFile = (n, summary) => `---\nid: DRAFT-${n}\ntitle: Idea ${n}\nstatus: To Do\nlabels:\n  - suggestion\ncreated_date: '2026-11-19 10:00'\npriority: medium\n---\n\n## Description\n\n<!-- SECTION:DESCRIPTION:BEGIN -->\n${summary}\n<!-- SECTION:DESCRIPTION:END -->\n`;
const step = (id, detail) => ({ id, title: `Step ${id}`, detail, status: 'open', createdAt: new Date(Date.now() - 60000).toISOString() });

const boot = async (t) => {
  const port = await freePort();
  const project = makeProject({ withGit: true, config: { port }, files: {
    'backlog/decisions/decision-1 - Pick-one-1.md': decisionFile(1),
    'backlog/decisions/decision-2 - Pick-one-2.md': decisionFile(2),
    'backlog/drafts/draft-1 - Idea-1.md': draftFile(1, 'first summary'),
  } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  const actionsFile = path.join(project.stateDir, 'user-actions.json');
  const detailsFile = path.join(project.stateDir, 'details.json');
  fs.writeFileSync(actionsFile, JSON.stringify({ 'step-a': step('step-a', 'open the panel'), 'step-b': step('step-b', 'copy the key') }));
  fs.writeFileSync(detailsFile, JSON.stringify({ 'decision-1': { summary: 'which one', options: [{ label: 'A', effect: 'ship A' }, { label: 'B', effect: 'ship B' }] } }));
  // the server settles a clicked decision through the backlog CLI: a stand-in (test/support/fake-backlog.js)
  const fakeBacklog = tmpDir('agentdesk-fake-backlog-');
  fs.writeFileSync(path.join(fakeBacklog, 'backlog'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(__dirname, 'support', 'fake-backlog.js')}" "$@"\n`, { mode: 0o755 });
  const server = startScript(project, 'server.js', [], { env: { PATH: `${fakeBacklog}${path.delimiter}${process.env.PATH}`, FAKE_BACKLOG_DIR: fakeBacklog } });
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  const state = async () => (await fetch(`${base}/api/state`)).json();
  const fpOf = async (id) => { const s = await state(); return [...s.decisions, ...s.userActions, ...s.suggestions].find((c) => c.id === id)?.fp; };
  const click = async (body) => {
    const res = await fetch(`${base}/api/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}`, 'X-AgentDesk': '1', Cookie: await pageCookie(base) }, body: JSON.stringify(body) });
    return [res.status, (await res.json()).error];
  };
  const requests = () => { try { return fs.readFileSync(path.join(project.stateDir, 'requests.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  return { project, state, fpOf, click, requests, actionsFile, detailsFile };
};

test('every clickable card carries a 16-hex content fingerprint that follows its text', async (t) => {
  const s = await boot(t);
  const st = await s.state();
  for (const card of [...st.decisions, ...st.userActions, ...st.suggestions]) assert.match(card.fp, /^[0-9a-f]{16}$/, card.id);
  assert.notEqual(st.decisions[0].fp, st.decisions[1].fp);
  const before = await s.fpOf('decision-1');
  // an option's effect is part of what the owner reads
  fs.writeFileSync(s.detailsFile, JSON.stringify({ 'decision-1': { summary: 'which one', options: [{ label: 'A', effect: 'ship A' }, { label: 'B', effect: 'delete B' }] } }));
  await waitFor(async () => (await s.fpOf('decision-1')) !== before, { what: 'a new fingerprint after the options changed' });
});

test('a click whose card changed after the page drew it is refused; one with the current fingerprint goes through', async (t) => {
  const s = await boot(t);
  const seen = await s.fpOf('decision-1');
  fs.writeFileSync(s.detailsFile, JSON.stringify({ 'decision-1': { summary: 'which one', options: [{ label: 'A', effect: 'ship A' }, { label: 'B', effect: 'delete everything' }] } }));
  assert.deepEqual(await s.click({ type: 'decide', target: 'decision-1', choice: 'accepted', note: 'B', fp: seen }), [400, 'card changed']);
  assert.deepEqual(await s.click({ type: 'note', target: 'decision-1', comment: 'hm', fp: seen }), [400, 'card changed']);
  assert.deepEqual(s.requests(), [], 'nothing recorded');
  // the next state the page gets carries the new fingerprint; a click made from it is taken
  const fresh = await waitFor(async () => { const fp = await s.fpOf('decision-1'); return fp !== seen && fp; }, { what: 'the new fingerprint in the state' });
  assert.deepEqual(await s.click({ type: 'decide', target: 'decision-1', choice: 'accepted', note: 'B', fp: fresh }), [200, undefined]);
});

test('a decision title edited on disk is caught at the click, before the watcher rebuilds', async (t) => {
  const s = await boot(t);
  const seen = await s.fpOf('decision-2');
  fs.writeFileSync(path.join(s.project.root, 'backlog/decisions/decision-2 - Pick-one-2.md'), decisionFile(2, 'Pick the other one'));
  assert.deepEqual(await s.click({ type: 'defer_decision', target: 'decision-2', fp: seen }), [400, 'card changed']);
});

test('user-action and suggestion cards are bound the same way', async (t) => {
  const s = await boot(t);
  const stepFp = await s.fpOf('step-a');
  const draftFp = await s.fpOf('DRAFT-1');
  fs.writeFileSync(s.actionsFile, JSON.stringify({ 'step-a': step('step-a', 'open the panel and delete the bucket'), 'step-b': step('step-b', 'copy the key') }));
  assert.deepEqual(await s.click({ type: 'user_done', target: 'step-a', fp: stepFp }), [400, 'card changed']);
  assert.deepEqual(await s.click({ type: 'user_done', target: 'step-b', fp: await s.fpOf('step-b') }), [200, undefined]);
  fs.writeFileSync(path.join(s.project.root, 'backlog/drafts/draft-1 - Idea-1.md'), draftFile(1, 'a different summary'));
  await waitFor(async () => (await s.fpOf('DRAFT-1')) !== draftFp, { what: 'the suggestion to be read again' });
  assert.deepEqual(await s.click({ type: 'accept_suggestion', target: 'DRAFT-1', fp: draftFp }), [400, 'card changed']);
  assert.deepEqual(await s.click({ type: 'accept_suggestion', target: 'DRAFT-1', fp: await s.fpOf('DRAFT-1') }), [200, undefined]);
});

test('a click with no fingerprint (a page from before) is refused with "reload the page"; a malformed one is invalid', async (t) => {
  const s = await boot(t);
  assert.deepEqual(await s.click({ type: 'decide', target: 'decision-1', choice: 'accepted' }), [400, 'reload the page']);
  assert.deepEqual(await s.click({ type: 'skip_step', target: 'step-a' }), [400, 'reload the page']);
  assert.deepEqual(await s.click({ type: 'dismiss_suggestion', target: 'DRAFT-1' }), [400, 'reload the page']);
  assert.deepEqual(await s.click({ type: 'decide', target: 'decision-1', choice: 'accepted', fp: 'nothex' }), [400, 'invalid fp']);
  assert.deepEqual(await s.click({ type: 'start_task', target: 'TASK-1', fp: '0123456789abcdef' }), [400, 'invalid fp'], 'only card clicks take one');
  assert.deepEqual(s.requests(), []);
});
