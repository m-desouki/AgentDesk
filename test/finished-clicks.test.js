// A picked click on a decision closes by itself only when its resulting tasks are proven all Done (TASK-274).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, startScript, waitFor, sleep } = require('./helpers');
const { finishedClicks } = require('../plugin/monitor/lib/finished-clicks');

const CLICKED = '2026-01-02T10:00:30.000Z';
const AFTER = '2026-01-02T10:05:00Z';
const BEFORE = '2026-01-01T09:00:00Z';
const decision = ({ status = "'accepted: Go'", decided = '', consequences = '', context = '' } = {}) => `---\nid: decision-15\ntitle: Start?\ndate: '2026-01-01T10:00:00Z'\nstatus: ${status}\n---\n## Context\n\n${context}\n\n## Decision\n\n${decided}\n\n## Consequences\n\n${consequences}\n`;
const task = (id, { status = 'Done', created = AFTER, updated = created, title = 'T', description = '', notes = '', label = '' } = {}) => `---\nid: ${id}\ntitle: '${title}'\nstatus: ${status}\n${label ? `labels:\n  - ${label}\n` : ''}created_date: '${created}'\nupdated_date: '${updated}'\n---\n\n## Description\n\n<!-- SECTION:DESCRIPTION:BEGIN -->\n${description}\n<!-- SECTION:DESCRIPTION:END -->\n\n## Implementation Notes\n\n${notes}\n`;
const request = (more = {}) => ({ id: 'aaaaaaaaaaaaaaaa', type: 'decide', target: 'decision-15', choice: 'accepted', note: 'Go', decisionDate: '2026-01-01T10:00:00Z', createdAt: CLICKED, status: 'picked', ...more });
const files = (tasks, decisionText = decision()) => Object.fromEntries([['backlog/decisions/decision-15 - Start.md', decisionText], ...tasks.map((text, i) => [`backlog/tasks/task-${i} - t.md`, text])]);
const closed = (tasks, { decisionText, click = request(), statuses = new Map(), extra = {} } = {}) => {
  const project = makeProject({ files: { ...files(tasks, decisionText), ...extra } });
  return finishedClicks({ backlogDir: path.join(project.root, 'backlog'), clicks: [click], statuses }).flatMap((each) => each.taskIds);
};
const OWN = { label: 'decision-15' };
const LINE = { description: 'Phase 0.\nDecision: decision-15' };

test('closes: tasks made after the click, labelled with the decision or saying it on their own line, all Done', () => {
  assert.deepEqual(closed([task('TASK-10', OWN), task('TASK-2', LINE)]), ['TASK-2', 'TASK-10']);
});

test('closes: a task file saved with CRLF line ends says its decision on its own line just the same', () => {
  const crlf = (text) => text.replace(/\n/g, '\r\n');
  assert.deepEqual(closed([crlf(task('TASK-2', LINE))]), ['TASK-2']);
});

test('closes: a finished task moved to completed/ counts', () => {
  assert.deepEqual(closed([], { extra: { 'backlog/completed/task-10 - t.md': task('TASK-10', OWN) } }), ['TASK-10']);
});

test('stays open: one linked task or sub-task is not Done', () => {
  const open = { status: 'In Progress' };
  assert.deepEqual(closed([task('TASK-10', OWN), task('TASK-11', { ...LINE, ...open })]), []);
  assert.deepEqual(closed([task('TASK-10', OWN), task('TASK-10.1', open)]), []);
  assert.deepEqual(closed([task('TASK-10', OWN), task('TASK-11', { ...open, notes: 'left from decision-15' })]), [], 'named in the notes of a new task');
  assert.deepEqual(closed([task('TASK-10', OWN), task('TASK-3', { ...open, created: BEFORE, description: 'waits for decision-15' })]), []);
  assert.deepEqual(closed([task('TASK-10', OWN)], { decisionText: decision({ decided: 'also TASK-99' }) }), [], 'a named task that is not there');
  assert.deepEqual(closed([task('TASK-10', OWN)], { statuses: new Map([['TASK-10', 'In Progress']]) }), [], 'a branch says otherwise');
});

test('stays open: a mention or a named id proves nothing', () => {
  assert.deepEqual(closed([task('TASK-358', { title: 'build what decision-15 asked' })]), [], 'only the title names it');
  assert.deepEqual(closed([task('TASK-486', { description: 'Bug: seen while doing decision-15.' })]), [], 'a bug report citing it in passing');
  assert.deepEqual(closed([task('TASK-91', { description: 'Study for decision-15.' })], { decisionText: decision({ decided: 'See TASK-91.' }) }), [], 'a study the decision names');
  assert.deepEqual(closed([task('TASK-7', { created: BEFORE, updated: AFTER })], { decisionText: decision({ consequences: 'TASK-7 is built.' }) }), []);
  assert.deepEqual(closed([task('TASK-10', { description: 'the line "Decision: decision-15" goes here' })]), [], 'not a line of its own');
  assert.deepEqual(closed([task('TASK-10', { label: 'decision-156' })]), [], 'another label');
});

test('stays open: no link, or a link only by words or by a guess', () => {
  assert.deepEqual(closed([task('TASK-10')]), [], 'nothing names anything');
  assert.deepEqual(closed([task('TASK-10', { title: 'Start?', description: 'Go: start phase 0' })]), [], 'the same words');
  assert.deepEqual(closed([task('TASK-10', { description: 'see decision-156 and xdecision-15' })]), [], 'another id');
  assert.deepEqual(closed([task('TASK-10', { notes: 'after decision-15' })]), [], 'only in the notes');
  assert.deepEqual(closed([task('TASK-10', { ...OWN, created: BEFORE })]), [], 'made before the click: not its result');
  assert.deepEqual(closed([task('TASK-7', { created: BEFORE, updated: AFTER })], { decisionText: decision({ context: 'about TASK-7' }) }), [], 'the context is background');
  assert.deepEqual(closed([task('TASK-7', { created: BEFORE })], { decisionText: decision({ decided: 'keep TASK-7' }) }), [], 'finished before the click');
});

test('stays open: not picked, not accepted, the decision open or newer than the click', () => {
  const tasks = [task('TASK-10', OWN)];
  for (const more of [{ status: 'pending' }, { status: 'done' }, { choice: 'rejected' }]) assert.deepEqual(closed(tasks, { click: request(more) }), []);
  assert.deepEqual(closed(tasks, { decisionText: decision({ status: 'proposed' }) }), []);
  assert.deepEqual(closed(tasks, { click: request({ decisionDate: '2025-01-01', createdAt: '2025-12-01T10:00:00Z' }) }), []);
});

test('the server closes the click and the card says which tasks finished', async (t) => {
  const project = makeProject({ withGit: true, config: { language: 'en' }, files: files([task('TASK-10', OWN)]) });
  fs.mkdirSync(project.stateDir, { recursive: true });
  const file = path.join(project.stateDir, 'requests.jsonl');
  fs.writeFileSync(file, `${JSON.stringify(request())}\n`);
  const base = `http://127.0.0.1:${JSON.parse(fs.readFileSync(project.configFile, 'utf8')).port}`;
  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const state = await waitFor(async () => { try { const s = await (await fetch(`${base}/api/state`)).json(); return s.requests?.some((r) => r.status === 'done') && s; } catch { return false; } }, { what: 'the close', timeoutMs: 15000 });
  assert.match(state.requests[0].message, /tasks of this decision are Done \(TASK-10\)/);
  await sleep(500);
  assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').length, 2, 'closed once');
});

// ---- TASK-664 (A): a labelled task made before the click whose merge on main came after it ------------------------------------
const { clickWaits, mergeTimesOf } = require('../plugin/monitor/lib/finished-clicks');
const MERGED_AFTER = new Map([['TASK-10', Date.parse('2026-01-02T10:40:00Z')]]);
const MERGED_BEFORE = new Map([['TASK-10', Date.parse('2026-01-02T10:00:00Z')]]);
const closedWith = (tasks, mergedAt, more = {}) => {
  const project = makeProject({ files: files(tasks) });
  return finishedClicks({ backlogDir: path.join(project.root, 'backlog'), clicks: [request()], statuses: new Map(), mergedAt, ...more }).flatMap((each) => each.taskIds);
};

test('(A) closes: a labelled task made before the click, Done, merged on main after the click', () => {
  assert.deepEqual(closedWith([task('TASK-10', { ...OWN, created: BEFORE })], MERGED_AFTER), ['TASK-10']);
  assert.deepEqual(closedWith([task('TASK-10', { ...LINE, created: BEFORE })], MERGED_AFTER), ['TASK-10'], 'its own Decision: line counts too');
});

test('(A) stays open: merged before the click, not merged, not Done, another task still open, or only a mention', () => {
  assert.deepEqual(closedWith([task('TASK-10', { ...OWN, created: BEFORE })], MERGED_BEFORE), [], 'merged before the click: never at the moment of picking');
  assert.deepEqual(closedWith([task('TASK-10', { ...OWN, created: BEFORE })], new Map()), [], 'a research task Done before the click');
  assert.deepEqual(closedWith([task('TASK-10', { ...OWN, created: BEFORE, status: 'In Progress' })], MERGED_AFTER), [], 'merged, not Done yet');
  assert.deepEqual(closedWith([task('TASK-10', { ...OWN, created: BEFORE }), task('TASK-11', { ...OWN, status: 'To Do' })], MERGED_AFTER), [], 'a second labelled task is open');
  assert.deepEqual(closedWith([task('TASK-10', { created: BEFORE, description: 'about decision-15' })], MERGED_AFTER), [], 'a mention is no label');
  // the merge is compared to the second, not cut to the minute like the backlog's dates
  assert.deepEqual(closedWith([task('TASK-10', { ...OWN, created: BEFORE })], new Map([['TASK-10', Date.parse(CLICKED) - 1000]])), [], 'merged in the same minute, before the click');
});

test('merge times on main: the subject\'s task, the backlog id marker, the newest merge, undone merges left out', () => {
  const times = mergeTimesOf([
    { subject: 'Merge TASK-659: branch task-659', date: '2026-12-29T20:46:00Z' },
    { subject: 'Merge TASK-659: again', date: '2026-12-29T21:00:00Z' },
    { subject: 'Merge task/TASK-70 (backlog id TASK-71)', date: '2026-12-29T19:00:00Z' },
    { subject: 'Merge TASK-80: x', date: '2026-12-29T19:00:00Z', undone: true },
    { subject: 'Merge branch main', date: '2026-12-29T19:00:00Z' },
    { backlogId: 'TASK-90', subject: 'Merge branch credit/x', date: '2026-12-29T18:00:00Z' },
  ]);
  assert.deepEqual([...times.keys()].sort(), ['TASK-659', 'TASK-71', 'TASK-90']);
  assert.equal(times.get('TASK-659'), Date.parse('2026-12-29T21:00:00Z'));
});

// ---- TASK-664 (B): what a picked click still waits on, for the coordinator's reminder ---------------------------------------
const NOW = Date.parse('2026-01-02T12:00:00Z');
const waitsOf = (tasks, { click = request(), mergedAt = new Map(), about = {}, now = NOW, extra = {} } = {}) => {
  const project = makeProject({ files: { ...files(tasks), ...extra } });
  return clickWaits({ backlogDir: path.join(project.root, 'backlog'), clicks: [click], mergedAt, about, now })
    .map((wait) => ({ state: wait.state, tasks: wait.tasks.map((one) => `${one.id}:${one.status}${one.mergedAt ? ':merged' : ''}`) }));
};

test('(B) ended: the labelled tasks are all Done, or merged after the click', () => {
  assert.deepEqual(waitsOf([task('TASK-10', OWN)]), [{ state: 'ended', tasks: ['TASK-10:Done'] }]);
  assert.deepEqual(waitsOf([task('TASK-10', { ...OWN, created: BEFORE, status: 'In Progress' })], { mergedAt: MERGED_AFTER }), [{ state: 'ended', tasks: ['TASK-10:In Progress:merged'] }], 'merged after the click, its status not moved yet');
  assert.deepEqual(waitsOf([task('TASK-10', { ...OWN, created: BEFORE })], { mergedAt: MERGED_AFTER }), [{ state: 'ended', tasks: ['TASK-10:Done:merged'] }]);
});

test('(B) a task named only on the card (about), made and Done before the click, is the research behind it: changed later or not, only a merge after the click ends it', () => {
  const about = { 'decision-15': ['TASK-7'] };
  assert.deepEqual(waitsOf([task('TASK-7', { created: BEFORE, updated: AFTER })], { about }), [{ state: 'unlinked', tasks: [] }], 'notes added after the pick move updated_date');
  assert.deepEqual(waitsOf([task('TASK-7', { created: BEFORE, updated: AFTER })], { about, mergedAt: new Map([['TASK-7', Date.parse('2026-01-02T10:40:00Z')]]) }), [{ state: 'ended', tasks: ['TASK-7:Done:merged'] }]);
  assert.deepEqual(waitsOf([task('TASK-7', { created: AFTER })], { about }), [{ state: 'ended', tasks: ['TASK-7:Done'] }], 'one made after the click is its work');
});

test('clicksByTask: each task names the picked clicks that wait on it, as the batch-end line gets them', () => {
  const { clicksByTask } = require('../plugin/monitor/lib/finished-clicks');
  const project = makeProject({ files: files([task('TASK-10', { ...OWN, status: 'In Progress' }), task('TASK-10.1', { status: 'To Do' }), task('TASK-20', { status: 'In Progress' }), task('TASK-30', { status: 'To Do' })]) });
  const clicks = [
    request(), request({ id: 'bbbbbbbbbbbbbbbb', type: 'start_task', target: 'TASK-20', choice: undefined }),
    request({ id: 'cccccccccccccccc', target: 'decision-16', status: 'pending' }), request({ id: 'dddddddddddddddd', type: 'start_task', target: 'TASK-30', status: 'done' }),
  ];
  const byTask = clicksByTask({ backlogDir: path.join(project.root, 'backlog'), clicks, about: { 'decision-15': ['TASK-30'] } });
  const shown = Object.fromEntries([...byTask].map(([id, list]) => [id, list.map((click) => `${click.id} ${click.type} ${click.target}`)]));
  assert.deepEqual(shown, {
    'TASK-10': ['aaaaaaaaaaaaaaaa decide decision-15'], 'TASK-10.1': ['aaaaaaaaaaaaaaaa decide decision-15'], 'TASK-30': ['aaaaaaaaaaaaaaaa decide decision-15'],
    'TASK-20': ['bbbbbbbbbbbbbbbb start_task TASK-20'],
  });
});

test('(B) nothing to say: a linked task still works, or a sub-task is open', () => {
  assert.deepEqual(waitsOf([task('TASK-10', { ...OWN, status: 'In Progress' })]), []);
  assert.deepEqual(waitsOf([task('TASK-10', OWN), task('TASK-10.1', { status: 'To Do' })]), []);
  assert.deepEqual(waitsOf([task('TASK-7', { created: BEFORE, status: 'To Do' })], { about: { 'decision-15': ['TASK-7'] } }), []);
});

test('(B) unlinked: no task, or only one finished before the click, after 30 minutes; not before', () => {
  assert.deepEqual(waitsOf([]), [{ state: 'unlinked', tasks: [] }]);
  assert.deepEqual(waitsOf([task('TASK-9', { ...OWN, created: BEFORE })]), [{ state: 'unlinked', tasks: [] }], 'the research task Done before the click is not its work');
  assert.deepEqual(waitsOf([task('TASK-9', { created: BEFORE })], { about: { 'decision-15': ['TASK-9'] } }), [{ state: 'unlinked', tasks: [] }]);
  assert.deepEqual(waitsOf([], { now: Date.parse(CLICKED) + 29 * 60000 }), [], 'under 30 minutes');
});

test('(B) a click on a task is linked to that task; one on anything else has no task', () => {
  const start = request({ type: 'start_task', target: 'TASK-10', choice: undefined });
  assert.deepEqual(waitsOf([task('TASK-10', { created: BEFORE, status: 'In Progress' })], { click: start }), []);
  assert.deepEqual(waitsOf([task('TASK-10', { created: BEFORE, updated: AFTER })], { click: start }), [{ state: 'ended', tasks: ['TASK-10:Done'] }]);
  assert.deepEqual(waitsOf([], { click: request({ type: 'user_done', target: 'push-1.8.2', choice: undefined }) }), [{ state: 'unlinked', tasks: [] }]);
});

test('(B) only picked clicks', () => {
  for (const status of ['pending', 'done', 'rejected', 'superseded']) assert.deepEqual(waitsOf([task('TASK-10', OWN)], { click: request({ status }) }), []);
});

test('the coordinator\'s own message wins: closing first keeps it; closing after the monitor replaces the generated one', () => {
  const { closeRequest } = require('../plugin/monitor/lib/requests');
  const { tmpDir } = require('./helpers');
  const lines = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const first = path.join(tmpDir(), 'requests.jsonl');
  fs.writeFileSync(first, `${JSON.stringify(request())}\n`);
  closeRequest(first, { id: request().id, status: 'done', message: 'merged, works after the next release', by: 's1' });
  assert.equal(closeRequest(first, { id: request().id, status: 'done', message: 'generated', by: 'monitor' }).appended, false);
  assert.equal(lines(first).at(-1).message, 'merged, works after the next release');
  const second = path.join(tmpDir(), 'requests.jsonl');
  fs.writeFileSync(second, `${JSON.stringify(request())}\n`);
  closeRequest(second, { id: request().id, status: 'done', message: 'generated', by: 'monitor' });
  assert.equal(closeRequest(second, { id: request().id, status: 'done', message: 'merged, works after the next release', by: 's1' }).appended, true);
  assert.equal(lines(second).at(-1).message, 'merged, works after the next release');
  assert.equal(closeRequest(second, { id: request().id, status: 'done', message: 'once more', by: 's1' }).appended, false, 'only the generated message is replaced');
  assert.throws(() => closeRequest(second, { id: request().id, status: 'rejected', message: 'no', by: 's1' }), /already done/);
});

test('card.js refuses "by": "monitor" from a caller: only the server writes that name', () => {
  const { runScript } = require('./helpers');
  const project = makeProject({ files: files([]) });
  fs.mkdirSync(project.stateDir, { recursive: true });
  const file = path.join(project.stateDir, 'requests.jsonl');
  fs.writeFileSync(file, `${JSON.stringify(request())}\n`);
  for (const by of ['monitor', ' Monitor ']) {
    const result = runScript(project, 'card.js', ['request-close', JSON.stringify({ id: request().id, status: 'done', message: 'x', by })]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr + result.stdout, /"by" cannot be "monitor"/);
  }
  assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').length, 1, 'nothing written');
  assert.equal(runScript(project, 'card.js', ['request-close', JSON.stringify({ id: request().id, status: 'done', message: 'x', by: 's1' })]).status, 0);
});
