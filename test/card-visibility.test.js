// What a card verb answers when the page would not show the card as waiting (plugin/monitor/lib/card-visibility.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, runScript, readJson } = require('./helpers');
const { spentCheck } = require('../plugin/monitor/lib/card-visibility');

const setUp = () => {
  const project = makeProject();
  fs.mkdirSync(project.stateDir, { recursive: true });
  const write = (name, text) => fs.writeFileSync(path.join(project.stateDir, name), text);
  const open = (id) => runScript(project, 'card.js', ['action-open', JSON.stringify({ id, title: `Step ${id}` })]).stdout.trim();
  return { project, write, open };
};
const click = (extra) => `${JSON.stringify({ id: 'aaaaaaaa', type: 'delegate_step', target: 'renew-cert', status: 'done', createdAt: new Date().toISOString(), ...extra })}\n`;

test('a step the page shows is just open, also when it is opened again after a finished click', () => {
  const { write, open } = setUp();
  assert.equal(open('renew-cert'), 'card: user action renew-cert is open');
  write('requests.jsonl', click());
  assert.equal(open('renew-cert'), 'card: user action renew-cert is open');
});

test('a deferred step is said to be deferred', () => {
  const { write, open } = setUp();
  open('renew-cert');
  write('deferred-user-actions.json', JSON.stringify(['renew-cert']));
  assert.equal(open('renew-cert'), 'card: user action renew-cert is open, but deferred: the owner set renew-cert aside, so it is listed as deferred and not counted as waiting. They can bring it back on the page.');
});

test('a deferral ends with its card: a step that was closed and is opened again is not born deferred; other deferrals stay', () => {
  const { project, write, open } = setUp();
  open('renew-cert');
  write('deferred-user-actions.json', JSON.stringify(['other', 'renew-cert']));
  runScript(project, 'card.js', ['action-done', '{"id":"renew-cert"}']);
  assert.equal(open('renew-cert'), 'card: user action renew-cert is open');
  assert.deepEqual(readJson(path.join(project.stateDir, 'deferred-user-actions.json')), ['other']);
});

test('a closed step opened again is newer than its last click, also when the clock moved back', () => {
  const { project, write, open } = setUp();
  open('renew-cert');
  const clicked = Date.now() + 3600 * 1000;
  write('requests.jsonl', click({ createdAt: new Date(clicked).toISOString() }));
  runScript(project, 'card.js', ['action-done', '{"id":"renew-cert"}']);
  assert.equal(open('renew-cert'), 'card: user action renew-cert is open');
  assert.equal(Date.parse(readJson(path.join(project.stateDir, 'user-actions.json'))['renew-cert'].createdAt), clicked + 1);
});

test('a click on a decision whose id is used again is spent; one that answered the decision never is', () => {
  const answers = ({ date, at, on, status = 'proposed' }) => {
    const request = { id: 'aaaaaaaa', type: 'decide', target: 'decision-1', createdAt: at, ...(on === undefined ? {} : { decisionDate: on }) };
    return !spentCheck({ clicks: new Map([['decision-1', request]]), applied: {}, steps: [], decisionOf: () => (date === null ? null : { status, date }) })(request);
  };
  // clicks of older versions: the times decide
  assert.equal(answers({ date: '2026-12-02T10:00:00Z', at: '2026-12-01T09:00:00Z' }), false, 'made before the decision');
  assert.equal(answers({ date: '2026-12-02 10:00', at: '2026-12-02T09:59:59Z' }), false, 'a date without a zone is UTC');
  assert.equal(answers({ date: '2026-12-02T10:00:00Z', at: '2026-12-02T10:00:20Z' }), true, 'the date is cut to the minute');
  assert.equal(answers({ date: '2026-12-02', at: '2026-12-02T00:00:00Z' }), true, 'a day alone');
  for (const date of ['', 'soon', null]) assert.equal(answers({ date, at: '2026-12-01T09:00:00Z' }), true, `no time to compare: ${date}`);
  assert.equal(answers({ date: '2026-12-02T10:00:00Z', at: '2026-12-01T09:00:00Z', status: 'accepted' }), true, 'a closed decision has nothing to hide');
  // a click keeps the date of its decision: a date written by hand in local time, or a wrong year, drops no answer
  assert.equal(answers({ date: '2026-12-02 13:00', on: '2026-12-02 13:00', at: '2026-12-02T10:05:00Z' }), true);
  assert.equal(answers({ date: '2099-01-01', on: '2099-01-01', at: '2026-12-02T10:05:00Z' }), true);
  assert.equal(answers({ date: '2026-12-02T10:00:00Z', on: '2026-11-01T10:00:00Z', at: '2026-11-01T11:00:00Z' }), false);
});

test('a step a click still answers is not called open alone', () => {
  const { project, write, open } = setUp();
  write('requests.jsonl', click({ createdAt: new Date(Date.now() + 3600 * 1000).toISOString() })); // a clock that moved back
  assert.equal(open('renew-cert'), 'card: user action renew-cert is open, but the page does NOT show it: the owner\'s earlier "delegate_step" click (request aaaaaaaa, done) still answers renew-cert. Open it again under a new id.');
  assert.equal(readJson(path.join(project.stateDir, 'user-actions.json'))['renew-cert'].status, 'open');
});

test('a new decision that takes the id of an answered one is not called created alone', { skip: process.platform === 'win32' }, () => {
  const { project, write } = setUp();
  const bin = path.join(project.root, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'backlog'), '#!/bin/sh\necho "Created decision-1"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'backlog.cmd'), '@node "%~dp0\\cli.js" %*\r\n'); // what Windows takes
  fs.writeFileSync(path.join(bin, 'cli.js'), 'console.log("Created decision-1");\n');
  const create = () => runScript(project, 'card.js', ['decision', JSON.stringify({ title: 'Which one', summary: 's' })], { env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` } }).stdout.trim();
  assert.equal(create(), 'card: decision decision-1 created with its explanation');
  write('requests.jsonl', click({ type: 'decide', target: 'decision-1', choice: 'accepted' }));
  assert.equal(create(), 'card: decision decision-1 created with its explanation, but the page does NOT show it: the owner\'s earlier "decide" click (request aaaaaaaa, done) still answers decision-1. Ask again with a new decision.');
});
