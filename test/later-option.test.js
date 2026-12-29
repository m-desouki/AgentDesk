// A click on a decision option that only puts the choice off ("Later") defers the card: it stays open, is listed as deferred and
// can be restored. It is never written into the decision file as a rejection.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, startScript, waitFor, tmpDir, pageCookie, sleep, freshPort } = require('./helpers');

const decisionFile = (n) => `---\nid: decision-${n}\ntitle: Pick one ${n}\ndate: '2026-11-19'\nstatus: proposed\n---\n\nbody\n`;

const boot = async (t, options, extra = {}) => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port }, files: { 'backlog/decisions/decision-1 - Pick-one-1.md': decisionFile(1) } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'details.json'), JSON.stringify({ 'decision-1': { summary: 'which one', options, ...extra } }));
  const fakeBacklog = tmpDir('agentdesk-fake-backlog-');
  fs.writeFileSync(path.join(fakeBacklog, 'backlog'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(__dirname, 'support', 'fake-backlog.js')}" "$@"\n`, { mode: 0o755 });
  const server = startScript(project, 'server.js', [], { env: { PATH: `${fakeBacklog}${path.delimiter}${process.env.PATH}`, FAKE_BACKLOG_DIR: fakeBacklog } });
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  const card = async () => (await (await fetch(`${base}/api/state`)).json()).decisions.find((d) => d.id === 'decision-1');
  const click = async (body) => {
    const res = await fetch(`${base}/api/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'X-AgentDesk': '1', Cookie: await pageCookie(base) }, body: JSON.stringify({ target: 'decision-1', fp: (await card()).fp, ...body }) });
    return { ...(await res.json()), status: res.status };
  };
  const file = () => fs.readFileSync(path.join(project.root, 'backlog/decisions/decision-1 - Pick-one-1.md'), 'utf8');
  return { card, click, file, project };
};

for (const [name, later] of [['kind "later"', { label: 'Ask me again', kind: 'later' }], ['no kind, the word says it', { label: 'لاحقًا' }]]) {
  test(`a later option (${name}) defers the card and can be restored`, async (t) => {
    const s = await boot(t, [{ label: 'Ship it', kind: 'yes' }, later]);
    const sent = await s.click({ type: 'decide', choice: 'rejected', note: later.label, comment: 'after the release' });
    assert.deepEqual([sent.status, sent.type, sent.note, sent.comment], [200, 'defer_decision', later.label, 'after the release']);
    const deferred = await s.card();
    assert.deepEqual([deferred.deferred, deferred.open], [true, true]);
    assert.match(s.file(), /^status: proposed$/m, 'the decision file is not answered');
    assert.equal((await s.click({ type: 'undefer_decision' })).status, 200);
    const restored = await s.card();
    assert.deepEqual([restored.deferred, restored.open], [false, true]);
  });
}

const LATER = [{ label: 'Ship it', kind: 'yes' }, { label: 'Ask me again', kind: 'later' }];
const WATCH = { MONITOR_WATCH_POLL_MS: '200', MONITOR_WATCH_SETTLE_MS: '500' };
const clickLater = (s, comment) => s.click({ type: 'decide', choice: 'rejected', note: 'Ask me again', ...(comment ? { comment } : {}) });
const watch = (t, s) => {
  const watcher = startScript(s.project, 'watch-buttons.js', ['--once'], { env: WATCH });
  t.after(async () => { watcher.child.kill('SIGTERM'); await watcher.exited; });
  return watcher;
};

test('a note typed with "later" is a pending note of its own: a watcher started later, with no heartbeat, prints it, and the next one again', async (t) => {
  const s = await boot(t, LATER);
  assert.equal((await clickLater(s, 'after the release\nsay "when"')).status, 200);
  assert.equal(fs.existsSync(path.join(s.project.stateDir, 'run', 'button-watcher.json')), false);
  const line = /^OPEN [0-9a-f]{16} note decision-1 "after the release\\nsay \\"when\\""$/m;
  for (let run = 0; run < 2; run++) {
    const ended = await watch(t, s).exited;
    assert.equal(ended.status, 0);
    assert.match(ended.stdout, line);
  }
  assert.equal((await s.card()).deferred, true, 'the card stays deferred');
  assert.equal((await s.click({ type: 'undefer_decision' })).status, 200, 'the open note blocks no click');
});

test('a note typed with "later" while a watcher waits ends the wait as a NEW line', async (t) => {
  const s = await boot(t, LATER);
  const watcher = watch(t, s);
  await waitFor(() => fs.existsSync(path.join(s.project.stateDir, 'run', 'button-watcher.json')), { what: 'the heartbeat' });
  await sleep(500); // past the first look
  await clickLater(s, 'now');
  const ended = await watcher.exited;
  assert.equal(ended.status, 0);
  assert.match(ended.stdout, /^NEW [0-9a-f]{16} note decision-1 "now"$/m);
});

test('"later" with no note leaves nothing to answer and does not end the wait', async (t) => {
  const s = await boot(t, LATER);
  const watcher = watch(t, s);
  await waitFor(() => fs.existsSync(path.join(s.project.stateDir, 'run', 'button-watcher.json')), { what: 'the heartbeat' });
  await sleep(500);
  await clickLater(s);
  await waitFor(() => watcher.output().includes('defer_decision decision-1'), { what: 'the DONE line', timeoutMs: 15000 });
  await sleep(1500);
  assert.equal(watcher.child.exitCode, null, 'still waiting');
  assert.doesNotMatch(watcher.output(), / note /);
});

const COMBINABLE = [{ label: 'Ship it', kind: 'yes' }, { label: 'Ask me again', kind: 'later' }];

test('on a combinable card, ticking only the later option defers the card', async (t) => {
  const s = await boot(t, COMBINABLE, { combinable: true });
  const sent = await s.click({ type: 'decide', choice: 'accepted', note: 'Selected: Ask me again' });
  assert.deepEqual([sent.status, sent.type], [200, 'defer_decision']);
  const deferred = await s.card();
  assert.deepEqual([deferred.deferred, deferred.open], [true, true]);
  assert.match(s.file(), /^status: proposed$/m);
});

test('on a combinable card, a later option taken with another one still answers the card', async (t) => {
  const s = await boot(t, COMBINABLE, { combinable: true });
  const sent = await s.click({ type: 'decide', choice: 'accepted', note: 'All: Ship it, Ask me again' });
  assert.deepEqual([sent.status, sent.type], [200, 'decide']);
  const answered = await s.card();
  assert.deepEqual([answered.open, answered.deferred], [false, false]);
});

test('an option that refuses still answers the card', async (t) => {
  const s = await boot(t, [{ label: 'Ship it', kind: 'yes' }, { label: 'Not at all', kind: 'no' }]);
  const sent = await s.click({ type: 'decide', choice: 'rejected', note: 'Not at all' });
  assert.deepEqual([sent.status, sent.type], [200, 'decide']);
  const answered = await s.card();
  assert.deepEqual([answered.open, answered.deferred], [false, false]);
});
