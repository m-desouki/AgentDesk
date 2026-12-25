// Housekeeping: old state is moved to the archive (or compressed), never deleted, and nothing live is touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { tmpDir, makeProject, runScript, readJson } = require('./helpers');
const { archiveClosedRequests, addRequest, closeRequest, RequestError } = require('../plugin/monitor/lib/requests');
const { archiveOldChecks, archiveDoneUserActions, compressOldLogs } = require('../plugin/monitor/lib/archive-state');

const DAY = 24 * 3600 * 1000;
const NOW = Date.parse('2026-11-19T12:00:00Z');
const ago = (days) => new Date(NOW - days * DAY).toISOString();
const linesOf = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));

test('L8 requests: lines of requests closed 14+ days ago move to the month archive; open and recent ones stay', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'requests.jsonl');
  const archive = path.join(dir, 'archive');
  const rows = [
    { id: 'a1', type: 'start_task', target: 'TASK-1', createdAt: ago(40), status: 'pending' }, { id: 'a1', status: 'picked', at: ago(40) }, { id: 'a1', status: 'done', at: ago(39) },
    { id: 'b2', type: 'decide', target: 'decision-2', createdAt: ago(40), status: 'pending' }, // never answered: stays
    { id: 'c3', type: 'start_task', target: 'TASK-3', createdAt: ago(3), status: 'pending' }, { id: 'c3', status: 'rejected', at: ago(2) },
    { id: 'd4', type: 'defer_task', target: 'TASK-4', createdAt: ago(20), status: 'done' },
  ];
  fs.writeFileSync(file, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
  assert.deepEqual(archiveClosedRequests(file, archive, NOW), { archived: 4, live: 3 });
  assert.deepEqual(linesOf(file).map((row) => row.id), ['b2', 'c3', 'c3']);
  const archived = fs.readdirSync(archive).sort();
  assert.deepEqual(archived, ['requests-2026-10.jsonl']);
  assert.deepEqual(linesOf(path.join(archive, archived[0])).map((row) => row.id), ['a1', 'a1', 'a1', 'd4']);
  assert.deepEqual(archiveClosedRequests(file, archive, NOW), { archived: 0, live: 3 });
});

test('requests: a fresh open request blocks a new click; a stale one is superseded; closing follows the allowed steps', () => {
  const file = path.join(tmpDir(), 'requests.jsonl');
  const request = (id, createdAt) => ({ id, type: 'decide', target: 'decision-1', choice: 'accepted', note: '', createdAt, status: 'pending' });
  assert.equal(addRequest(file, request('r1', new Date(NOW - 7 * 3600 * 1000).toISOString()), { staleAfterHours: 6, now: NOW - 7 * 3600 * 1000 }).busy, null);
  assert.equal(addRequest(file, request('r2', new Date(NOW - 5 * 3600 * 1000).toISOString()), { staleAfterHours: 6, now: NOW - 5 * 3600 * 1000 }).busy.id, 'r1', 'two hours old: still busy');
  assert.deepEqual(addRequest(file, request('r3', new Date(NOW).toISOString()), { staleAfterHours: 6, now: NOW }).superseded, ['r1']);
  assert.throws(() => closeRequest(file, { id: 'r1', status: 'done' }), RequestError);
  assert.throws(() => closeRequest(file, { id: 'nope', status: 'done' }), /no request nope/);
  assert.equal(closeRequest(file, { id: 'r3', status: 'picked' }).appended, true);
  assert.throws(() => closeRequest(file, { id: 'r3', status: 'picked' }), /already picked/);
  assert.equal(closeRequest(file, { id: 'r3', status: 'rejected', message: 'no' }).appended, true);
  assert.equal(closeRequest(file, { id: 'r3', status: 'rejected' }).appended, false);
  assert.throws(() => closeRequest(file, { id: 'r3', status: 'done' }), /already rejected/);
});

test('L8 checks and user actions: only old, finished entries that the page no longer shows are moved', () => {
  const stateDir = tmpDir();
  const archive = path.join(stateDir, 'archive');
  fs.writeFileSync(path.join(stateDir, 'checks.json'), JSON.stringify({
    MAIN: { task: 'MAIN', result: 'passed', finishedAt: ago(60) },
    'TASK-1': { task: 'TASK-1', result: 'passed', finishedAt: ago(60) }, // still a live task
    'TASK-2': { task: 'TASK-2', result: 'failed', finishedAt: ago(45) },
    'TASK-3': { task: 'TASK-3', result: 'passed', finishedAt: ago(5) },
    'TASK-4': { task: 'TASK-4', result: 'running', startedAt: ago(45) },
  }));
  assert.equal(archiveOldChecks(stateDir, archive, new Set(['MAIN', 'TASK-1']), NOW), 1);
  assert.deepEqual(Object.keys(readJson(path.join(stateDir, 'checks.json'))).sort(), ['MAIN', 'TASK-1', 'TASK-3', 'TASK-4']);
  assert.deepEqual(Object.keys(readJson(path.join(archive, 'checks-before-20261119.json'))), ['TASK-2']);

  fs.writeFileSync(path.join(stateDir, 'user-actions.json'), JSON.stringify({
    old: { id: 'old', status: 'done', doneAt: ago(40) }, recent: { id: 'recent', status: 'done', doneAt: ago(2) }, open: { id: 'open', status: 'open', createdAt: ago(90) },
  }));
  assert.equal(archiveDoneUserActions(stateDir, archive, NOW), 1);
  assert.deepEqual(Object.keys(readJson(path.join(stateDir, 'user-actions.json'))).sort(), ['open', 'recent']);
  assert.deepEqual(Object.keys(readJson(path.join(archive, 'user-actions-before-20261119.json'))), ['old']);
});

test('L8 logs: gate logs untouched for 14 days are gzipped in place with their content intact; fresh and daemon logs stay', () => {
  const stateDir = tmpDir(); const logs = path.join(stateDir, 'logs'); fs.mkdirSync(logs);
  const old = new Date(NOW - 20 * DAY);
  for (const name of ['TASK-1.log', 'server.log', 'janitor-watch.log']) { fs.writeFileSync(path.join(logs, name), `gate lane: full (${name})\n`); fs.utimesSync(path.join(logs, name), old, old); }
  fs.writeFileSync(path.join(logs, 'TASK-2.log'), 'fresh\n');
  fs.utimesSync(path.join(logs, 'TASK-2.log'), new Date(NOW - DAY), new Date(NOW - DAY));
  assert.equal(compressOldLogs(stateDir, { now: NOW }), 1);
  assert.deepEqual(fs.readdirSync(logs).sort(), ['TASK-1.log.gz', 'TASK-2.log', 'janitor-watch.log', 'server.log']);
  assert.equal(zlib.gunzipSync(fs.readFileSync(path.join(logs, 'TASK-1.log.gz'))).toString(), 'gate lane: full (TASK-1.log)\n');
});

test('L8 agents: done rows after a day, failed/stopped/silent rows after a week, a fresh working row never', () => {
  const project = makeProject();
  fs.mkdirSync(project.stateDir, { recursive: true });
  const at = (days) => new Date(Date.now() - days * DAY).toISOString();
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({
    done2d: { id: 'done2d', status: 'done', updatedAt: at(2) }, doneNow: { id: 'doneNow', status: 'done', updatedAt: at(0.1) },
    failed3d: { id: 'failed3d', status: 'failed', updatedAt: at(3) }, failed9d: { id: 'failed9d', status: 'failed', updatedAt: at(9) },
    lost9d: { id: 'lost9d', status: 'working', updatedAt: at(9) }, working: { id: 'working', status: 'working', updatedAt: at(0.01) }, broken: null,
    // a done row that waits on another task keeps the week, counted from when the wait was said; "none" is no wait
    waits2d: { id: 'waits2d', status: 'done', updatedAt: at(3), waitingOn: 'TASK-9', waitingAt: at(2) },
    waits8d: { id: 'waits8d', status: 'done', updatedAt: at(10), waitingOn: 'TASK-9', waitingAt: at(8) },
    none2d: { id: 'none2d', status: 'done', updatedAt: at(2), waitingOn: 'none', waitingAt: at(2) },
  }));
  const result = runScript(project, path.join('lib', 'archive-agents.js'));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(Object.keys(readJson(path.join(project.stateDir, 'agents.json'))).sort(), ['broken', 'doneNow', 'failed3d', 'waits2d', 'working']);
  const [archiveName] = fs.readdirSync(path.join(project.stateDir, 'archive'));
  assert.deepEqual(Object.keys(readJson(path.join(project.stateDir, 'archive', archiveName))).sort(), ['done2d', 'failed9d', 'lost9d', 'none2d', 'waits8d']);
});

test('agents: a day archive that does not parse is moved aside, not overwritten', () => {
  const project = makeProject();
  fs.mkdirSync(path.join(project.stateDir, 'archive'), { recursive: true });
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const dayFile = path.join(project.stateDir, 'archive', `agents-before-${stamp}.json`);
  fs.writeFileSync(dayFile, '{"earlier": {"id": "earlier", "status": "done"'); // cut off mid-write
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({ old: { id: 'old', status: 'done', updatedAt: new Date(Date.now() - 2 * DAY).toISOString() } }));
  const result = runScript(project, path.join('lib', 'archive-agents.js'));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /did not parse: kept as/);
  assert.deepEqual(Object.keys(readJson(dayFile)), ['old']);
  const aside = fs.readdirSync(path.join(project.stateDir, 'archive')).filter((name) => name.includes('.corrupt-'));
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(path.join(project.stateDir, 'archive', aside[0]), 'utf8'), '{"earlier": {"id": "earlier", "status": "done"');
});

test('requests: the issued ledger drops the ids whose lines went to the archive', () => {
  const { pruneIssued } = require('../plugin/monitor/lib/issued-ledger');
  const issued = new Map([['old', { type: 'decide' }], ['live', { type: 'start_task' }]]);
  assert.equal(pruneIssued(issued, [{ id: 'live' }, { id: 'live', status: 'done' }]), 1);
  assert.deepEqual([...issued.keys()], ['live']);
  assert.equal(pruneIssued(issued, [{ id: 'live' }]), 0);
});

test('a day archive that does not parse is moved aside whole, not overwritten; one that holds no object starts again', () => {
  const dir = tmpDir();
  const archive = path.join(dir, 'archive');
  const day = path.join(archive, 'user-actions-before-20261119.json');
  const put = (id) => fs.writeFileSync(path.join(dir, 'user-actions.json'), JSON.stringify({ [id]: { id, status: 'done', doneAt: ago(40) } }));
  fs.mkdirSync(archive);
  fs.writeFileSync(day, '{ "earlier": {');
  put('a');
  assert.equal(archiveDoneUserActions(dir, archive, NOW), 1);
  const aside = fs.readdirSync(archive).filter((name) => name.includes('.corrupt-'));
  assert.deepEqual(aside.map((name) => fs.readFileSync(path.join(archive, name), 'utf8')), ['{ "earlier": {']);
  assert.deepEqual(Object.keys(readJson(day)), ['a']);
  put('b');
  assert.equal(archiveDoneUserActions(dir, archive, NOW), 1);
  assert.deepEqual([Object.keys(readJson(day)), fs.readdirSync(archive).length], [['a', 'b'], 2], 'a whole one is added to');
});
