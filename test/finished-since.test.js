// "Finished since your last message": which prompts are the owner's, what counts as finished, and what the page shows of it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { PLUGIN_DIR, makeStartedProject: makeProject, runScript, readJson } = require('./helpers');
const { isOwnerPrompt, finishedSince, SEEN_FILE } = require('../plugin/monitor/lib/finished-since');

const HTML = fs.readFileSync(path.join(PLUGIN_DIR, 'monitor', 'index.html'), 'utf8');
const NOW = Date.parse('2026-11-20T12:00:00Z');
const at = (minutes) => new Date(NOW + minutes * 60000).toISOString();

test('only what the owner typed counts as a message', () => {
  for (const prompt of ['ship it', '/agentdesk:status', '<system-reminder>a note</system-reminder>\nship it', '<system-reminder id="x1">a note</system-reminder>\nship it', 'why is <task-notification> shown?']) assert.equal(isOwnerPrompt(prompt), true, prompt);
  for (const prompt of ['', '  ', undefined, '<system-reminder>only a note</system-reminder>', '<task-notification>\n<task-id>b1</task-id>', '<system-reminder>\n[SYSTEM NOTIFICATION - NOT USER INPUT]\n</system-reminder>\n<task-notification>',
    '[SYSTEM NOTIFICATION - NOT USER INPUT]', 'Another Claude session sent a message:\n<agent-message from="a1">', '<cross-session-message from="x">', 'This session is being continued from a previous conversation', '[Request interrupted by user]', '<system-reminder>a note</system-reminder>\n\nThe app was quit while you were working. Please continue']) assert.equal(isOwnerPrompt(prompt), false, String(prompt));
});

test('the prompt hook saves the time of the message, never the text, also with the reminders off', () => {
  const project = makeProject();
  const seen = path.join(project.stateDir, SEEN_FILE);
  const fire = (prompt, env = {}) => assert.equal(runScript(project, path.join(PLUGIN_DIR, 'hooks', 'session-guard.js'), [], { input: JSON.stringify({ session_id: 's1', cwd: project.root, hook_event_name: 'UserPromptSubmit', prompt }), env: { CLAUDE_PROJECT_DIR: project.root, ...env } }).status, 0);
  fire('<task-notification>\n<task-id>b1</task-id>');
  assert.equal(fs.existsSync(seen), false);
  fire('a private sentence', { AGENTDESK_SESSION_GUARD: '0' });
  assert.deepEqual(Object.keys(readJson(seen)), ['at']);
  assert.ok(Date.now() - Date.parse(readJson(seen).at) < 60000);
});

test('agents, gates and deploys that ended after the message are listed, the newest first', () => {
  const agents = {
    a: { id: 'a', role: 'executor', status: 'done', task: 'TASK-1', note: 'build', startedAt: at(-30), endedAt: at(-10) },
    b: { id: 'b', role: 'reviewer', status: 'failed', task: '', note: 'review', startedAt: at(-20), updatedAt: at(-5) },
    before: { id: 'before', role: 'executor', status: 'done', startedAt: at(-90), endedAt: at(-61) },
    running: { id: 'running', role: 'executor', status: 'working', startedAt: at(-8), updatedAt: at(-1) },
    gate: { id: 'job-gate-task-1-x9', kind: 'job', role: 'executor', status: 'done', startedAt: at(-9), endedAt: at(-4) },
    tests: { id: 'job-gate-b77', kind: 'job', role: 'executor', status: 'done', note: 'tests', startedAt: at(-3), endedAt: at(-2) },
    wait: { id: 'main-wait', kind: 'job', role: 'executor', status: 'done', startedAt: at(-3), endedAt: at(-2) },
  };
  const checks = { 'TASK-1': { result: 'passed', finishedAt: at(-4), seconds: 60 }, MAIN: { result: 'failed', finishedAt: at(-70) } };
  const deploy = { release: 'r2', commit: 'abc1234', deployedAt: at(-1), history: [{ release: 'r1', commit: 'abc1233', deployedAt: at(-80) }] };
  const { since, items } = finishedSince({ seen: { at: at(-60) }, agents, checks, deploy, now: NOW });
  assert.equal(since, at(-60));
  assert.deepEqual(items.map((item) => [item.kind, item.id, item.result, item.ms]), [
    ['deploy', 'r2', 'done', null], ['agent', 'job-gate-b77', 'done', 60000], ['gate', 'TASK-1', 'done', 60000], ['agent', 'b', 'failed', 15 * 60000], ['agent', 'a', 'done', 20 * 60000]]);
  assert.equal(items[1].role, 'job');
});

test('a row the monitor closed late is listed, with the time it really ended', () => {
  for (const endedBy of ['monitor-silent', 'transcript-silent']) { // the second one was written by older versions
  const agents = {
    swept: { id: 'swept', role: 'executor', status: 'stopped', endedBy, startedAt: at(-90), endedAt: at(-65), updatedAt: at(-40) },
    edited: { id: 'edited', role: 'executor', status: 'done', startedAt: at(-90), endedAt: at(-65), updatedAt: at(-40) },
  };
  const { items } = finishedSince({ seen: { at: at(-60) }, agents, now: NOW });
  assert.deepEqual(items.map((item) => [item.id, item.at, item.endedAt, item.ms]), [['swept', at(-40), at(-65), 25 * 60000]]);
  }
});

test('a job that ended without its result says so and who gets it; it is no failure, and a stopped one says nothing of it', () => {
  const row = (id, extra) => ({ [id]: { id, kind: 'job', role: 'executor', status: 'stopped', note: 'tests', startedAt: at(-20), endedAt: at(-9), updatedAt: at(-9), ...extra } });
  const { items } = finishedSince({ seen: { at: at(-60) }, now: NOW, agents: { ...row('job-gate-b1', { noResult: true, startedByAgent: true }), ...row('job-gate-b2', { noResult: true }), ...row('job-gate-b3') } });
  assert.deepEqual(items.map((item) => [item.id, item.result, item.noResult]).sort(), [['job-gate-b1', 'stopped', 'agent'], ['job-gate-b2', 'stopped', 'session'], ['job-gate-b3', 'stopped', undefined]]);
  const view = vm.runInNewContext(`${HTML.slice(HTML.indexOf('/* since:begin */'), HTML.indexOf('/* since:end */'))}; sinceView`, { Date });
  assert.equal(view({ since: at(-60), items }, null).failed, 0);
});

test('one run is listed once: a deploy seen by the hook, a gate with its job row; a job that died before its result stays', () => {
  const row = (id, status, extra) => ({ [id]: { id, kind: 'job', role: 'executor', status, startedAt: at(-20), endedAt: at(-9), updatedAt: at(-9), ...extra } });
  const ids = (input) => finishedSince({ seen: { at: at(-60) }, now: NOW, ...input }).items.map((item) => `${item.kind}:${item.id}`);
  const deploy = { release: 'r2', commit: 'abc1234', deployedAt: at(-9) };
  assert.deepEqual(ids({ agents: row('deploy-abc1234', 'done'), deploy }), ['deploy:r2']);
  assert.deepEqual(ids({ agents: row('deploy-abc1234', 'done'), deploy: { ...deploy, commit: 'abc1234def5678', deployedAt: at(-4) } }), ['deploy:r2'], 'recorded late, with the full sha');
  assert.deepEqual(ids({ agents: row('deploy-abc1234', 'done'), deploy: { ...deploy, deployedAt: at(-900) } }), ['agent:deploy-abc1234'], 'the same commit again, not recorded yet');
  assert.deepEqual(ids({ agents: row('deploy-abc1235', 'failed'), deploy }).sort(), ['agent:deploy-abc1235', 'deploy:r2']);
  assert.deepEqual(ids({ agents: row('job-gate-main-b1', 'failed', { jobKind: 'gate-main' }), checks: { MAIN: { result: 'passed', finishedAt: at(-600) } } }), ['agent:job-gate-main-b1']);
  assert.deepEqual(ids({ agents: row('job-gate-b2', 'done', { jobKind: 'gate', task: 'TASK-3' }), checks: { 'TASK-3': { result: 'passed', finishedAt: at(-9) } } }), ['gate:TASK-3']);
});

test('a long list keeps the failed ones', () => {
  const agents = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`a${i}`, { id: `a${i}`, role: 'executor', status: i < 5 ? 'failed' : 'done', endedAt: at(-50 + i / 10) }]));
  const { items } = finishedSince({ seen: { at: at(-60) }, agents, now: NOW });
  assert.deepEqual([items.length, items.filter((item) => item.result === 'failed').length, items[0].id], [100, 5, 'a249']);
});

test('no message seen, an unreadable time or one in the future: nothing to compare with', () => {
  for (const seen of [undefined, {}, { at: 'x' }, { at: at(60) }]) assert.equal(finishedSince({ seen, now: NOW }), null);
  assert.deepEqual(finishedSince({ seen: { at: at(-1) }, now: NOW }).items, []);
});

test('the page shows the failed ones first, and "Read" leaves only what ended later', () => {
  const context = vm.createContext({ Date });
  vm.runInContext(`${HTML.slice(HTML.indexOf('/* since:begin */'), HTML.indexOf('/* since:end */'))}; this.view = sinceView;`, context);
  const finished = { since: at(-60), items: [{ id: 'c', result: 'done', at: at(-1) }, { id: 'b', result: 'failed', at: at(-5) }, { id: 'a', result: 'done', at: at(-10) }] };
  const show = (list, read) => { const view = context.view(list, read); return [Array.from(view.items, (item) => item.id).join(''), view.failed, view.afterRead, view.at]; };
  assert.deepEqual(show(finished, null), ['bca', 1, false, at(-60)]);
  assert.deepEqual(show(finished, at(-5)), ['c', 0, true, at(-5)]);
  assert.deepEqual(show(finished, at(-1)), ['', 0, true, at(-1)]);
  assert.deepEqual(show(finished, at(-90)), ['bca', 1, false, at(-60)], 'a new message starts a new list');
  assert.equal(context.view(null, null).items.length, 0);
});
