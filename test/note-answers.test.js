// The coordinator's answer to a note the owner sent alone: closing the note with it, the server's list of notes, "Read", and the
// card in a real browser (headless Chrome over the DevTools protocol; skipped where no Chrome is installed).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, runScript, startScript, waitFor, readJson, withCardFp, pageCookie, tmpDir, freshPort } = require('./helpers');
const { CHROME, startChrome, closeChrome } = require('./support/chrome');
const { latestNotes, CLOSED_CARD_MS } = require('../plugin/monitor/lib/note-answers');

const NOTE = 'aaaaaaaaaaaaaa01', CLICK = 'bbbbbbbbbbbbbb02';
const minutesAgo = (n) => new Date(Date.now() - n * 60000).toISOString();
const note = (over = {}) => ({ id: NOTE, type: 'note', target: 'decision-1', choice: null, note: '', comment: 'What is the difference?', createdAt: minutesAgo(10), status: 'pending', ...over });
const decisionPath = (n) => path.join('backlog', 'decisions', `decision-${n} - Choice.md`);
const decision = (n, status = 'proposed') => `---\nid: decision-${n}\ntitle: Choice ${n}\ndate: '2026-11-20 10:00'\nstatus: ${status}\n---\n\n## Context\n\nWhich one?\n`;
const projectWith = (rows, over = {}) => {
  const project = makeProject({ files: { [decisionPath(1)]: decision(1), [decisionPath(2)]: decision(2) }, ...over });
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'requests.jsonl'), rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
  return project;
};
const linesOf = (project) => fs.readFileSync(path.join(project.stateDir, 'requests.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const closing = (project) => (input) => runScript(project, 'card.js', ['request-close', JSON.stringify(input)]);

test('a note is closed with an answer: refused without one, up to 2000 characters, and a second close corrects it', () => {
  const project = projectWith([note(), { id: CLICK, type: 'start_task', target: 'TASK-1', note: '', createdAt: minutesAgo(5), status: 'pending' }]);
  const close = closing(project);
  assert.equal(close({ id: NOTE, status: 'picked' }).status, 0, 'a claim needs no answer');
  for (const [status, message] of [['done', undefined], ['done', ' \n '], ['rejected', '']]) {
    const refused = close({ id: NOTE, status, message });
    assert.deepEqual([refused.status, /is a note of the owner: close it with "message"/.test(refused.stderr)], [1, true], refused.stderr);
  }
  assert.equal(linesOf(project).length, 3, 'a refused close writes nothing');

  const first = close({ id: NOTE, status: 'done', message: 'I answered in the chat.' });
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /marked done\. This message is what the owner reads on the card\. If it only points to the chat, close the note again with the answer itself\. A note is never a yes: [^.]+\. If any part of it is still to do/);
  assert.match(close({ id: NOTE, status: 'done', message: 'I answered in the chat.' }).stdout, /was already done/);
  assert.equal(linesOf(project).length, 4, 'the same answer again changes nothing');
  assert.deepEqual(linesOf(project).map((row) => row.forCard), [undefined, undefined, undefined, true], 'the mark is on the answer, not on the claim');
  assert.match(close({ id: NOTE, status: 'done', message: 'x'.repeat(2000) }).stdout, /the answer to note aaaaaaaaaaaaaa01 was replaced; the owner sees it as new/);
  assert.equal(linesOf(project).at(-1).message.length, 2000);
  const long = close({ id: NOTE, status: 'done', message: 'x'.repeat(2001) });
  assert.deepEqual([long.status, /over 2000 characters/.test(long.stderr)], [2, true]);
  assert.equal(close({ id: NOTE, status: 'picked' }).status, 1, 'an answered note is not claimed again');

  const click = close({ id: CLICK, status: 'done', message: 'x'.repeat(301) });
  assert.deepEqual([click.status, /over 300 characters/.test(click.stderr)], [2, true], 'any other click keeps the short limit');
  const plain = close({ id: CLICK, status: 'done' });
  assert.equal(plain.status, 0, 'and needs no message');
  assert.doesNotMatch(plain.stdout, /reads on the card/);
  assert.equal(close({ id: CLICK, status: 'done', message: 'other words' }).status, 0);
  assert.deepEqual(linesOf(project).filter((row) => row.id === CLICK).map((row) => 'forCard' in row), [false, false], 'only a note is corrected, and only its answer has the mark');
});

test('which notes the page gets, and when an answer is new', () => {
  const now = Date.now();
  const answered = note({ status: 'done', message: 'The first is lighter.', at: minutesAgo(5), forCard: true });
  const list = ({ request = answered, open = true, decide, read = [], date = '', at = now } = {}) => latestNotes({ requests: [].concat(request), decisions: [{ id: 'decision-1', open, date }], decideClicks: new Map(decide ? [['decision-1', { createdAt: decide }]] : []), read: new Map(read), now: at });
  const [fresh] = list();
  assert.deepEqual([fresh.answer, fresh.isNew, fresh.stamp.length], ['The first is lighter.', true, 16]);
  assert.deepEqual(list({ request: note() }).map((n) => [n.comment, 'answer' in n]), [['What is the difference?', false]], 'waiting');
  assert.equal('answer' in list({ request: note({ status: 'picked', message: 'on it', at: minutesAgo(1) }) })[0], false, 'a claim is no answer');
  // decision-494: the words given with the claim reach the card as its progress, until the answer comes
  const claimedAt = minutesAgo(1);
  assert.deepEqual((({ progress, progressAt }) => [progress, progressAt])(list({ request: note({ status: 'picked', message: '  on it  ', at: claimedAt }) })[0]), ['on it', claimedAt]);
  assert.equal('progress' in list({ request: note({ status: 'picked', at: claimedAt }) })[0], false, 'a claim with no words has none');
  assert.equal('progress' in list({ request: note({ status: 'picked', message: ' ', at: claimedAt }) })[0], false);
  assert.equal('progress' in fresh, false, 'an answer replaces it');

  assert.equal(list({ read: [[NOTE, fresh.stamp]] })[0].isNew, false, 'read');
  assert.equal(list({ request: { ...answered, message: 'Corrected.' }, read: [[NOTE, fresh.stamp]] })[0].isNew, true, 'a corrected answer is new again');
  assert.equal(list({ decide: minutesAgo(1) })[0].isNew, false, 'an option taken after the answer');
  assert.equal(list({ decide: minutesAgo(8) })[0].isNew, true, 'an answer that came after the option');
  assert.equal('answer' in list({ request: [note({ id: 'cccccccccccccc03', createdAt: minutesAgo(1) }), answered] })[0], false, 'a newer note waits for its own answer');

  // written by a version that did not show answers: read where the card is open, and no closed card comes back
  const { forCard, ...older } = answered;
  assert.equal(forCard, true);
  assert.deepEqual(list({ request: older }).map((n) => [n.answer, n.isNew]), [['The first is lighter.', false]]);
  assert.equal(list({ request: older, open: false }).length, 0);

  assert.equal(list({ open: false }).length, 1, 'a closed card stays until its answer is read');
  assert.equal(list({ open: false, read: [[NOTE, fresh.stamp]] }).length, 0);
  assert.equal(list({ open: false, decide: minutesAgo(1) }).length, 0);
  assert.equal(list({ open: false, request: note() }).length, 0, 'nor is it kept for a note without an answer');
  assert.equal(list({ open: false, at: now + CLOSED_CARD_MS }).length, 0, 'seven days at most');
  assert.equal(list({ request: { ...answered, decisionDate: '2020-01-01 10:00' }, date: '2099-01-01 10:00' }).length, 0, 'a new decision with a used id has no old note');
});

test('a closed card says who closed it: the owner by their click, or somebody else with no choice of theirs', () => {
  const answered = note({ status: 'done', message: 'The first is lighter.', at: minutesAgo(5), forCard: true });
  const click = { id: CLICK, type: 'decide', target: 'decision-1', choice: 'accepted', note: 'Blue', createdAt: minutesAgo(8), status: 'done' };
  const closedOf = ({ status = 'accepted', open = false, decide } = {}) => latestNotes({ requests: [answered], decisions: [{ id: 'decision-1', open, status, date: '' }], decideClicks: new Map(decide ? [['decision-1', decide]] : []), read: new Map() })[0].closed;
  const mine = { choice: 'accepted', note: 'Blue' };
  assert.equal(closedOf({ open: true, status: 'proposed' }), undefined, 'an open card was not closed');
  assert.deepEqual(closedOf(), { status: 'accepted' }, 'no click');
  assert.deepEqual(closedOf({ decide: click }), { status: 'accepted', mine });
  assert.deepEqual(closedOf({ decide: click, status: 'accepted: Blue' }).mine, mine);
  assert.deepEqual(closedOf({ decide: click, status: 'proposed' }).mine, mine, 'closed by the click, the file not written yet');
  assert.deepEqual(closedOf({ decide: click, status: 'rejected' }), { status: 'rejected', clicked: true }, 'another status than the one they chose');
  assert.deepEqual(closedOf({ decide: click, status: 'superseded' }), { status: 'superseded', clicked: true });
  assert.deepEqual(closedOf({ decide: { ...click, status: 'superseded' } }), { status: 'accepted' }, 'a replaced click is none');
});

test('a click from before the note closed nothing: the card was open again when the owner wrote', () => {
  const answered = note({ status: 'done', message: 'The first is lighter.', at: minutesAgo(5), forCard: true });
  const old = { id: CLICK, type: 'decide', target: 'decision-1', choice: 'accepted', note: 'Blue', createdAt: minutesAgo(60), status: 'done' };
  const closed = latestNotes({ requests: [answered], decisions: [{ id: 'decision-1', open: false, status: 'accepted', date: '' }], decideClicks: new Map([['decision-1', old]]), read: new Map() })[0].closed;
  assert.deepEqual(closed, { status: 'accepted' });
});

test('a click for the other choice is not shown as theirs, nor as no click at all', () => {
  const answered = note({ status: 'done', message: 'The first is lighter.', at: minutesAgo(5), forCard: true });
  const click = { id: CLICK, type: 'decide', target: 'decision-1', choice: 'accepted', note: '', createdAt: minutesAgo(8), status: 'done' };
  const closed = latestNotes({ requests: [answered], decisions: [{ id: 'decision-1', open: false, status: 'rejected', date: '' }], decideClicks: new Map([['decision-1', click]]), read: new Map() })[0].closed;
  assert.deepEqual(closed, { status: 'rejected', clicked: true });
});

test('a choice no click can have is no choice, and nothing throws', () => {
  const answered = note({ status: 'done', message: 'The first is lighter.', at: minutesAgo(5), forCard: true });
  for (const choice of ['constructor', 'toString', '__proto__']) {
    const click = { id: CLICK, type: 'decide', target: 'decision-1', choice, note: '', createdAt: minutesAgo(8), status: 'done' };
    const closed = latestNotes({ requests: [answered], decisions: [{ id: 'decision-1', open: false, status: 'accepted', date: '' }], decideClicks: new Map([['decision-1', click]]), read: new Map() })[0].closed;
    assert.deepEqual(closed, { status: 'accepted' }, choice);
  }
});

test('a click with no choice is no click: it matches neither status', () => {
  const answered = note({ status: 'done', message: 'The first is lighter.', at: minutesAgo(5), forCard: true });
  const click = { id: CLICK, type: 'decide', target: 'decision-1', note: '', createdAt: minutesAgo(8), status: 'done' };
  for (const status of ['accepted', 'rejected']) {
    const closed = latestNotes({ requests: [answered], decisions: [{ id: 'decision-1', open: false, status, date: '' }], decideClicks: new Map([['decision-1', click]]), read: new Map() })[0].closed;
    assert.deepEqual(closed, { status }, status);
  }
});

test('after the card was opened again, an earlier click is not the owner\'s choice for a later status; a new click is', () => {
  const answered = note({ status: 'done', message: 'The first is lighter.', at: minutesAgo(5), forCard: true });
  const click = { id: CLICK, type: 'decide', target: 'decision-1', choice: 'accepted', note: '', createdAt: minutesAgo(8), status: 'done' };
  const closedOf = (decide, applied) => latestNotes({ requests: [answered], decisions: [{ id: 'decision-1', open: false, status: 'accepted', date: '' }], decideClicks: new Map([['decision-1', decide]]), read: new Map(), applied })[0].closed;
  const applied = { 'decision-1': CLICK, 'decision-1 reopened': CLICK };
  assert.deepEqual(closedOf(click, { 'decision-1': CLICK }), { status: 'accepted', mine: { choice: 'accepted', note: '' } });
  assert.deepEqual(closedOf(click, applied), { status: 'accepted' });
  assert.deepEqual(closedOf({ ...click, id: 'cccccccccccccc03', createdAt: minutesAgo(6) }, applied).mine, { choice: 'accepted', note: '' });
});

test('the server notes that a decision is open again after a click was applied', async (t) => {
  const click = { id: CLICK, type: 'decide', target: 'decision-1', choice: 'accepted', note: '', createdAt: minutesAgo(8), status: 'done' };
  const project = projectWith([note(), click], { config: { port: freshPort() }, files: { [decisionPath(1)]: decision(1) } });
  const file = path.join(project.stateDir, 'applied-decisions.json');
  fs.writeFileSync(file, JSON.stringify({ 'decision-1': CLICK }));
  const { state } = await serve(t, project);
  await state();
  assert.deepEqual(readJson(file), { 'decision-1': CLICK, 'decision-1 reopened': CLICK });
});

test('closing a note says so when the decision was set to accepted or rejected with no click of the owner', () => {
  const click = { id: CLICK, type: 'decide', target: 'decision-1', choice: 'accepted', note: '', createdAt: minutesAgo(8), status: 'done' };
  const said = (status, rows = []) => {
    const project = projectWith([note(), ...rows], { files: { [decisionPath(1)]: decision(1, status) } });
    const closed = closing(project)({ id: NOTE, status: 'done', message: 'The first is lighter.' });
    assert.equal(closed.status, 0, closed.stderr);
    assert.match(closed.stdout, /A note is never a yes/);
    return closed.stdout;
  };
  for (const status of ['accepted', 'rejected', 'approved']) assert.match(said(status), new RegExp(`WARNING: decision-1 is "${status}" and no click of the owner on its card says so[\\s\\S]*in the chat, that is fine; only if they did not[\\s\\S]*backlog decision edit decision-1 -s proposed`), status);
  for (const status of ['proposed', 'superseded']) assert.doesNotMatch(said(status), /WARNING/, status);
  assert.doesNotMatch(said('accepted', [click]), /WARNING/, 'their click');
  assert.match(said('accepted', [{ ...click, createdAt: minutesAgo(60) }]), /WARNING/, 'a click from before the note');
  assert.match(said('rejected', [click]), /WARNING/, 'a click for the other choice');
  assert.match(said('accepted', [{ ...click, createdAt: minutesAgo(9) }, { ...click, id: 'eeeeeeeeeeeeee05', choice: 'rejected' }]), /WARNING/, 'the newest click counts');
});

test('what Claude is told: a note is never a yes', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'plugin', file), 'utf8');
  for (const file of ['skills/coordinator/SKILL.md', 'monitor/lib/pending-clicks.js', 'monitor/lib/requests.js']) assert.match(read(file), /a note is never a yes/i, file);
  // a tool description states facts, without "never" (test/directory.test.js)
  assert.match(read('mcp/server.js'), /a note is not a yes: it leaves the decision open, and only an option/i);
});

test('the page gets at most 2000 characters of a note and of its answer', () => {
  const requests = [note({ comment: 'c'.repeat(2001), status: 'done', message: 'a'.repeat(2001), at: minutesAgo(5), forCard: true })];
  const [shown] = latestNotes({ requests, decisions: [{ id: 'decision-1', open: true, date: '' }], decideClicks: new Map(), read: new Map() });
  assert.deepEqual([shown.comment, shown.answer], ['c'.repeat(2000), 'a'.repeat(2000)]);
});

test('a note whose comment or times are not text is shown without them, and the list is still made', () => {
  for (const comment of [{ toString: 1 }, { a: 1 }, ['x'], 7, null]) {
    const [shown] = latestNotes({ requests: [note({ comment })], decisions: [{ id: 'decision-1', open: true, date: '' }], decideClicks: new Map(), read: new Map() });
    assert.equal(shown.comment, '', JSON.stringify(comment));
  }
  const broken = { toString: 1 };
  const requests = [note({ status: 'done', message: 'The first is lighter.', at: broken, createdAt: broken, forCard: true })];
  const [shown] = latestNotes({ requests, decisions: [{ id: 'decision-1', open: true, date: '' }], decideClicks: new Map([['decision-1', { createdAt: broken }]]), read: new Map() });
  assert.deepEqual([shown.answer, shown.answeredAt, shown.createdAt], ['The first is lighter.', '', ''], 'nor do times that are not text');
  const list = (requests) => latestNotes({ requests, decisions: [{ id: 'decision-1', open: true, date: '' }], decideClicks: new Map(), read: new Map() });
  assert.equal(list([note({ status: broken })])[0].status, '');
  assert.deepEqual(list([note({ id: broken, comment: 'x' }), note({ comment: 'the one before' })]).map(({ comment }) => comment), ['the one before'], 'a note without an id is none');
});

const serve = async (t, project) => {
  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${readJson(project.configFile).port}`;
  const state = async () => (await fetch(`${base}/api/state`)).json();
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server', timeoutMs: 20000 });
  const post = async (body, headers = {}) => { const res = await fetch(`${base}/api/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'X-AgentDesk': '1', Cookie: await pageCookie(base), ...headers }, body: JSON.stringify(body) }); return [res.status, await res.json()]; };
  const noteOf = async (target) => (await state()).notes.find((n) => n.target === target);
  return { base, state, post, noteOf, act: async (body) => post(await withCardFp(base, body)) };
};

test('"Read" is a click with the same proof as the others, names the answer it was pressed on, and is kept by the server', async (t) => {
  const project = projectWith([note()], { config: { port: freshPort() } });
  const { state, post, act, noteOf } = await serve(t, project);
  assert.equal(closing(project)({ id: NOTE, status: 'done', message: 'The first is lighter.' }).status, 0);
  const shown = await waitFor(async () => { const n = await noteOf('decision-1'); return n?.answer ? n : null; }, { what: 'the answer' });
  const read = { type: 'read_answer', target: 'decision-1', fp: shown.stamp };
  const before = linesOf(project).length;

  for (const headers of [{ Cookie: '' }, { 'X-AgentDesk': '' }, { Origin: 'http://example.com' }]) assert.equal((await post(read, headers))[0], 403, JSON.stringify(headers));
  assert.deepEqual(await post({ ...read, fp: undefined }), [400, { error: 'read_answer takes type, target and fp' }]);
  assert.deepEqual(await post({ ...read, note: 'x' }), [400, { error: 'read_answer takes type, target and fp' }]);
  assert.deepEqual(await post({ ...read, target: '../decision-1' }), [400, { error: 'invalid decision id' }]);
  assert.deepEqual(await post({ ...read, target: 'decision-2' }), [400, { error: 'no answer to mark as read' }]);
  assert.equal((await noteOf('decision-1')).isNew, true, 'none of them marked it');

  // corrected after the page drew it: the press does not count for the new words
  assert.equal(closing(project)({ id: NOTE, status: 'done', message: 'The second is lighter.' }).status, 0);
  const corrected = await waitFor(async () => { const n = await noteOf('decision-1'); return n.stamp !== shown.stamp ? n : null; }, { what: 'the corrected answer' });
  assert.deepEqual(await post(read), [400, { error: 'card changed' }]);
  const waiting = (await state()).ownerWaiting.count;
  assert.equal((await post({ ...read, fp: corrected.stamp }))[0], 200);
  assert.equal((await post({ ...read, fp: corrected.stamp }))[0], 200, 'pressed twice');
  assert.deepEqual([(await noteOf('decision-1')).isNew, (await state()).ownerWaiting.count], [false, waiting]);
  assert.equal(linesOf(project).length, before + 1, 'no request for the session: only the corrected answer was added');
  assert.deepEqual(readJson(path.join(project.stateDir, 'read-answers.json')), { [NOTE]: corrected.stamp });

  // a new note takes the place of the answer
  assert.equal((await act({ type: 'note', target: 'decision-1', comment: 'And the third?' }))[0], 200);
  assert.deepEqual([(await noteOf('decision-1')).comment, 'answer' in (await noteOf('decision-1'))], ['And the third?', false]);
});

test('"Read" only marks the answer as read: no decision changes and no request is written, on an open or a closed card', async (t) => {
  const project = projectWith([note(), note({ id: CLICK, target: 'decision-2' })], { config: { port: freshPort() } });
  const { state, post, noteOf } = await serve(t, project);
  for (const id of [NOTE, CLICK]) assert.equal(closing(project)({ id, status: 'done', message: 'The first is lighter.' }).status, 0);
  fs.writeFileSync(path.join(project.root, decisionPath(2)), decision(2, 'accepted'));
  await waitFor(async () => (await state()).decisions.find((d) => d.id === 'decision-2')?.open === false && Boolean((await noteOf('decision-2'))?.isNew), { what: 'the closed card' });
  assert.deepEqual((await noteOf('decision-2')).closed, { status: 'accepted' });
  const files = () => [1, 2].map((n) => fs.readFileSync(path.join(project.root, decisionPath(n)), 'utf8'));
  const before = [files(), linesOf(project)];
  for (const target of ['decision-1', 'decision-2']) assert.equal((await post({ type: 'read_answer', target, fp: (await noteOf(target)).stamp }))[0], 200, target);
  assert.deepEqual([files(), linesOf(project)], before);
  const decisions = (await state()).decisions;
  assert.deepEqual(decisions.map((d) => [d.id, d.open, d.status]).sort(), [['decision-1', true, 'proposed'], ['decision-2', false, 'accepted']]);
});

test('after the update: an old answer is no news, on an open or a closed card, until the coordinator corrects it', async (t) => {
  const old = (id, target) => [note({ id, target }), { id, status: 'done', at: minutesAgo(5), message: 'Answered in the chat.', by: 'session' }];
  const project = projectWith([...old(NOTE, 'decision-1'), ...old(CLICK, 'decision-2')], { config: { port: freshPort() }, files: { [decisionPath(1)]: decision(1), [decisionPath(2)]: decision(2, 'superseded') } });
  const { state, noteOf } = await serve(t, project);
  assert.deepEqual((await state()).notes.map((n) => [n.target, n.answer, n.isNew]), [['decision-1', 'Answered in the chat.', false]]);
  assert.equal(closing(project)({ id: NOTE, status: 'done', message: 'The first is lighter.' }).status, 0);
  await waitFor(async () => (await noteOf('decision-1')).isNew, { what: 'the corrected answer to be new' });
});

const SKIP = !CHROME && 'no Chrome here';
const openPage = async (t, base) => {
  const dir = tmpDir('agentdesk-answers-'), profile = path.join(dir, 'profile');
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
  ws.onmessage = (event) => { const msg = JSON.parse(event.data); const done = waiting.get(msg.id); if (typeof done === 'function') done(msg); waiting.delete(msg.id); };
  const send = (method, params = {}) => new Promise((done) => { const id = ++next; waiting.set(id, done); ws.send(JSON.stringify({ id, method, params })); });
  const run = async (expression) => { const { result } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (result?.exceptionDetails) throw new Error(`${expression}: ${result.exceptionDetails.exception?.description}`); return result?.result?.value; };
  await send('Emulation.setDeviceMetricsOverride', { width: 570, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: base });
  await waitFor(() => run("typeof lastState !== 'undefined' && !!lastState").catch(() => false), { what: 'the page', timeoutMs: 20000 });
  return { run, eventually: (expression, what) => waitFor(() => run(expression), { what, timeoutMs: 15000, retryThrows: true }) };
};

test('in a browser: the waiting line, the new answer on its line of the box, the full text, "Read", and a card closed before it was read', { skip: SKIP, timeout: 120000 }, async (t) => {
  // no internet probe: where ping gets no reply (GitHub's Linux runners), its «Needs you» line arrives late and is counted with the cards
  const project = projectWith([note({ target: 'decision-2' })], { config: { port: freshPort(), language: 'en', net: false } });
  const { base } = await serve(t, project);
  const { run, eventually } = await openPage(t, base);
  const row = (n) => `document.querySelector('#decisions .row[data-item="decision-${n}"]')`;
  const order = "[...document.querySelectorAll('#decisions .row')].map((r) => r.dataset.item).join()";
  // a new answer: the main button of the card's line says «Read» (the hand button and its dot are gone, decision-452)
  const dot = `${row(2)}?.closest('.ny-it')?.querySelector('.ny-main').textContent === 'Read the answer'`;
  await eventually(`!!${row(2)}`, 'the card in the «Needs you» box');
  await run("document.querySelectorAll('#decisions .ny-it').forEach((it) => setNeedOpen(it, true))");
  assert.match(await run(`${row(2)}.querySelector('.qa').innerText`), /What is the difference\?[\s\S]*The answer will appear here/);
  assert.equal(await run(dot), false);
  const count = await run("document.getElementById('dec-cnt').textContent");
  const orderBefore = await run(order);

  const markup = '<img src=x onerror="window.hacked=1"> **bold** [link](https://example.com)';
  const long = [markup, ...Array.from({ length: 12 }, (_, i) => `Line ${i + 1} of the answer.`)].join('\n');
  assert.equal(closing(project)({ id: NOTE, status: 'done', message: long }).status, 0);
  await eventually(`!!${row(2)}.querySelector('.qa.new')`, 'the new answer');
  assert.equal(await run(order), orderBefore, 'the box keeps its order, the oldest first (decision-445)');
  assert.equal(await run(dot), true);
  assert.equal(await run(`!${row(2)}.closest('.ny-d').hidden`), true, 'the line stays open');
  assert.equal(await run("document.getElementById('dec-cnt').textContent"), count, 'an answer is not one more thing that waits');
  assert.deepEqual(await run(`(() => { const t = ${row(2)}.querySelector('.qa-t'); return [t.textContent.startsWith('<img src=x'), t.children.length, window.hacked === undefined]; })()`), [true, 0, true], 'the answer is text, never markup');
  assert.equal(await run(`${row(2)}.querySelectorAll('.opts, textarea.dnote, .act[data-type]').length > 0`), true, 'the card keeps its buttons');

  // the full text, and a click in the answer does not open the details
  const more = `${row(2)}.querySelector('[data-answer-more]')`;
  const isCut = `(() => { const t = ${row(2)}.querySelector('.qa-t'); return t.scrollHeight > t.clientHeight + 1; })()`;
  assert.deepEqual(await run(`[${more}.hidden, ${more}.textContent, ${isCut}]`), [false, 'Full answer', true]);
  await run(`${more}.click()`);
  assert.deepEqual(await run(`[${more}.textContent, ${isCut}]`), ['Less', false]);
  await run('render(rawState)');
  assert.deepEqual(await run(`[${more}.textContent, ${more}.hidden, ${isCut}]`), ['Less', false, false], 'a redraw keeps it open');
  await run(`${row(2)}.querySelector('.qa-t').click()`);
  assert.equal(await run("document.getElementById('drawer').classList.contains('open')"), false);

  // the details show all of it, with the same button
  await run("openDrawer('decision-2')");
  await eventually("!!document.querySelector('#drawer-qa .qa.new [data-read-answer]')", 'the answer in the details');
  assert.deepEqual(await run("[document.querySelector('#drawer-qa .qa-t').classList.contains('cut'), document.querySelectorAll('#drawer-qa [data-answer-more], #drawer-qa img').length]"), [false, 0]);

  // a failed "Read" is taken back, the next one is kept over a reload
  await run("(() => { const real = window.fetch; window.fetch = (url, o) => (String(url).includes('/api/action') ? Promise.reject(new Error('down')) : real(url, o)); window.restoreFetch = () => { window.fetch = real; }; })()");
  await run("document.querySelector('#drawer-qa [data-read-answer]').click()");
  await eventually("!!document.getElementById('toast') && !!document.querySelector('#drawer-qa .qa.new')", 'the mark to come back');
  const listOpen = `!document.getElementById('waitbox').hidden && !${row(2)}.closest('.ny-d').hidden`;
  await run("closeDrawer(); document.getElementById('toast').remove()");
  await run(`${row(2)}.querySelector('[data-read-answer]').click()`);
  await eventually(`!!document.getElementById('toast') && !!${row(2)}.querySelector('.qa.new')`, 'the mark to come back in the list');
  assert.equal(await run(listOpen), true, 'a failed "Read" leaves the line open');
  await run('restoreFetch()');
  // as from the keyboard: the focus is on the button that goes away
  await run(`(() => { const b = ${row(2)}.querySelector('[data-read-answer]'); b.focus(); b.click(); })()`);
  assert.deepEqual(await run(`[!!${row(2)}.querySelector('.qa.new'), ${dot}, ${row(2)}.querySelector('.qa-t').classList.contains('cut')]`), [false, false, true], 'at once, and short again');
  assert.equal(await run(`document.activeElement === ${row(2)}.closest('.ny-it').querySelector('.ny-chev')`), true, 'the focus stays on the line of the card');
  assert.equal(await run(order), orderBefore, 'the card is back in its place');
  const options = `[...${row(2)}.querySelectorAll('.act[data-type="decide"]')].map((b) => b.textContent + (b.disabled ? ' (off)' : ''))`;
  assert.deepEqual(await run(options), ['Approve', 'Reject'], 'an open card keeps its options after "Read"');
  await run("openDrawer('decision-2')");
  await eventually("!!document.querySelector('#drawer-acts .act[data-type=\"decide\"]') && !!document.querySelector('#drawer-qa .qa')", 'and so do its details');
  assert.equal(await run("document.querySelectorAll('#drawer-qa .qa-closed').length"), 0);
  await run('closeDrawer()');
  await waitFor(() => fs.existsSync(path.join(project.stateDir, 'read-answers.json')), { what: 'the server to keep it' });

  // corrected, and the card closed before the owner read it
  assert.equal(closing(project)({ id: NOTE, status: 'done', message: 'Short and corrected.' }).status, 0);
  await eventually(`!!${row(2)}.querySelector('.qa.new')`, 'the corrected answer');
  assert.equal(await run(`${more}.hidden`), true, 'nothing is cut');
  fs.writeFileSync(path.join(project.root, decisionPath(2)), decision(2, 'superseded'));
  await eventually(`!!${row(2)}?.querySelector('.qa-closed')`, 'the closed card');
  assert.equal(await run(`${row(2)}.querySelector('.qa-closed').textContent`), 'The coordinator closed this card: replaced');
  assert.equal(await run(`${row(2)}.querySelector('[data-read-answer]').textContent`), 'Hide card');
  assert.equal(await run(`${row(2)}.querySelectorAll('.act[data-type], textarea').length`), 0, 'nothing to answer on it');
  fs.writeFileSync(path.join(project.root, decisionPath(2)), decision(2, 'accepted'));
  await eventually(`${row(2)}?.querySelector('.qa-closed')?.textContent === 'The coordinator closed this card without a choice of yours on the card: accepted'`, 'accepted with no click');
  await run("openDrawer('decision-2')");
  await eventually("!!document.querySelector('#drawer-qa .qa-closed') && !!document.querySelector('#drawer-qa [data-read-answer]')", 'the details say it too');
  assert.deepEqual(await run("[document.querySelector('#drawer-qa [data-read-answer]').textContent, document.querySelectorAll('#drawer-acts .act').length]"), ['Hide card', 0]);
  await run('closeDrawer()');
  await run(`${row(2)}.closest('.ny-it').querySelectorAll('.ny-d:not(:empty)').forEach((d) => { d.hidden = false; })`);
  await run(`${row(2)}.querySelector('[data-read-answer]').click()`);
  assert.deepEqual(await run(`[${row(2)} === null, !!(${dot})]`), [true, false], 'gone once read');
  await eventually("!lastState.notes.some((n) => n.target === 'decision-2')", 'the server to let it go');
  assert.equal(await run("!document.getElementById('waitbox').hidden"), true, '"Hide card" leaves the box');

  // an option taken clears the mark
  fs.appendFileSync(path.join(project.stateDir, 'requests.jsonl'), `${JSON.stringify(note({ id: 'dddddddddddddd04' }))}\n`);
  assert.equal(closing(project)({ id: 'dddddddddddddd04', status: 'done', message: 'Either works.' }).status, 0);
  const dot1 = `${row(1)}?.closest('.ny-it')?.querySelector('.ny-main').textContent === 'Read the answer'`;
  await eventually(dot1, 'the answer on the other card');
  await run(`optimistic.set('decision-1', { type: 'decide', choice: 'accepted', at: Date.now() }); render(rawState)`);
  assert.deepEqual(await run(`[!!(${dot1}), ${row(1)} === null]`), [false, true]);
});
