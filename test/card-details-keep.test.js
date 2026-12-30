// card.js on what a call leaves out or spells its own way: a decision's explanation written again without "options" keeps its buttons,
// an id spelled draft-3 is stored as DRAFT-3, names every object has (__proto__, constructor) are no card ids, a step's "task" that is
// not one task id is refused, a decision is not created while its explanation cannot be written, and a hanging backlog is stopped.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, runScript, readJson } = require('./helpers');

const card = (project, verb, input, env = {}) => runScript(project, 'card.js', [verb, JSON.stringify(input)], { env });
const details = (project) => readJson(path.join(project.stateDir, 'details.json'));
const fakeBacklog = (project, script) => {
  const bin = path.join(project.root, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'backlog'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return { PATH: `${bin}${path.delimiter}${process.env.PATH}` };
};

test('a decision\'s explanation written again without options keeps its options, its combinable mark and its recommendation', () => {
  const project = makeProject({ files: { 'backlog/decisions/decision-12 - Pick.md': '---\nid: decision-12\ntitle: Pick\nstatus: proposed\n---\n' } });
  const first = card(project, 'details', { id: 'decision-12', summary: 'Pick one.', options: [{ label: 'Blue', effect: 'b' }, { label: 'Red', effect: 'r' }], combinable: true, recommend: 'Blue' });
  assert.equal(first.status, 0, first.stderr);
  const again = card(project, 'details', { id: 'decision-12', summary: 'Pick one, please.' });
  assert.equal(again.status, 0, again.stderr);
  const kept = details(project)['decision-12'];
  assert.deepEqual([kept.summary, kept.options.map((o) => o.label), kept.combinable, kept.recommendation], ['Pick one, please.', ['Blue', 'Red'], true, 'Blue']);
  assert.equal(card(project, 'details', { id: 'decision-12', summary: 'One only.', options: [{ label: 'Blue' }], recommend: '' }).status, 0);
  const replaced = details(project)['decision-12'];
  assert.deepEqual([replaced.options.map((o) => o.label), replaced.combinable, replaced.recommendation], [['Blue'], undefined, ''], 'given: replaced');
  assert.equal(card(project, 'details', { id: 'decision-12', summary: 'One only.', recommend: 'Blue' }).status, 0);
  assert.equal(card(project, 'details', { id: 'decision-12', summary: 'Two again.', options: [{ label: 'Blue' }, { label: 'Green' }] }).status, 0);
  assert.equal(details(project)['decision-12'].recommendation, '', 'new options without recommend: no old recommendation');
});

test('a decision\'s "removes" changed or taken off without options keeps the options, and the old line leaves the recommended one', () => {
  const project = makeProject({ files: { 'backlog/decisions/decision-12 - Pick.md': '---\nid: decision-12\ntitle: Pick\nstatus: proposed\n---\n' } });
  const write = (input) => { const run = card(project, 'details', { id: 'decision-12', ...input }); assert.equal(run.status, 0, run.stderr); return details(project)['decision-12']; };
  write({ summary: 'Pick one.', options: [{ label: 'Blue', effect: 'b' }, { label: 'Red', effect: 'r' }], recommend: 'Blue', removes: ['the old page'] });
  const changed = write({ summary: 'Pick one.', removes: ['the new page'] });
  assert.deepEqual(changed.options.map((o) => o.label), ['Blue', 'Red']);
  assert.match(changed.options[0].effect, /the new page/);
  assert.doesNotMatch(changed.options[0].effect, /the old page/);
  const off = write({ summary: 'Pick one.', removes: [] });
  assert.deepEqual([off.options.map((o) => o.label), off.options[0].effect, off.recommendation, off.removes], [['Blue', 'Red'], 'b', 'Blue', undefined]);
});

test('an id spelled in lower case is stored as the page spells it, and a DRAFT still needs its title', () => {
  const project = makeProject();
  const saved = card(project, 'details', { id: 'task-12', summary: 'What it does.' });
  assert.equal(saved.stdout.trim(), 'card: details saved for TASK-12');
  assert.ok(details(project)['TASK-12']);
  const draft = card(project, 'details', { id: 'draft-3', summary: 'An idea.' });
  assert.equal(draft.status, 2);
  assert.match(draft.stderr, /DRAFT explanation needs "title"/);
});

test('__proto__, constructor and prototype are no card ids', () => {
  const project = makeProject();
  for (const id of ['__proto__', 'constructor', 'prototype']) {
    assert.equal(card(project, 'details', { id, summary: 's' }).status, 2, `details ${id}`);
    assert.equal(card(project, 'action-open', { id, title: 'Do it' }).status, 2, `action-open ${id}`);
  }
  assert.equal(card(project, 'action-open', { id: 'renew-cert', title: 'Renew' }).status, 0);
  const done = card(project, 'action-done', { id: 'constructor' });
  assert.equal(done.status, 1);
  assert.match(done.stderr, /no user action constructor/);
  assert.deepEqual(Object.keys(readJson(path.join(project.stateDir, 'user-actions.json'))), ['renew-cert']);
});

test('a step\'s "task" that is not one task id is refused, not dropped', () => {
  const project = makeProject();
  const many = card(project, 'action-open', { id: 'renew-cert', title: 'Renew', task: 'TASK-12, TASK-13' });
  assert.equal(many.status, 2);
  assert.match(many.stderr, /"task" of a step must be one task id/);
  assert.equal(card(project, 'action-open', { id: 'renew-cert', title: 'Renew', task: 'task-12 ' }).status, 0);
  assert.equal(readJson(path.join(project.stateDir, 'user-actions.json'))['renew-cert'].task, 'TASK-12');
});

test('no decision is created while its explanation cannot be written', { skip: process.platform === 'win32' }, () => {
  const project = makeProject();
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'details.json'), '{ broken');
  const marker = path.join(project.root, 'backlog-was-called');
  const env = fakeBacklog(project, `touch "${marker}"\necho "Created decision-1"`);
  const made = card(project, 'decision', { title: 'Which one', summary: 's', options: [{ label: 'A' }, { label: 'B' }] }, env);
  assert.equal(made.status, 1, made.stdout);
  assert.equal(fs.existsSync(marker), false, 'the backlog was not asked');
});

test('a backlog that gives no answer is stopped, and the call says so', { skip: process.platform === 'win32' }, () => {
  const project = makeProject();
  const env = { ...fakeBacklog(project, 'sleep 30'), MONITOR_BACKLOG_TIMEOUT_MS: '500' };
  const started = Date.now();
  const made = card(project, 'decision', { title: 'Which one', summary: 's' }, env);
  assert.equal(made.status, 1);
  assert.match(made.stderr, /gave no answer in/);
  assert.ok(Date.now() - started < 15000);
});
