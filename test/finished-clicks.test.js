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
