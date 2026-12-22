// Names that got a newer spelling, with the old one still working, and the session id a picked request records.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, runScript, tmpDir } = require('./helpers');
const { loadConfig } = require('../plugin/monitor/lib/config');

test('AGENTDESK_CONFIG names the config file, wins over MONITOR_CONFIG, and MONITOR_CONFIG still works', () => {
  const first = makeProject({ config: { name: 'first' } });
  const second = makeProject({ config: { name: 'second' } });
  const load = (env) => loadConfig({ cwd: tmpDir(), env }).name;
  assert.equal(load({ MONITOR_CONFIG: first.configFile }), 'first');
  assert.equal(load({ AGENTDESK_CONFIG: second.configFile }), 'second');
  assert.equal(load({ AGENTDESK_CONFIG: second.configFile, MONITOR_CONFIG: first.configFile }), 'second');
});

test('closingCheck is ownerSteps under its newer name, and wins when both are there', () => {
  const of = (config) => loadConfig({ cwd: makeProject({ config }).root, env: {} }).ownerSteps;
  assert.equal(of({ ownerSteps: false }).enabled, false);
  assert.equal(of({ closingCheck: false }).enabled, false);
  assert.equal(of({ closingCheck: true, ownerSteps: false }).enabled, true);
  assert.deepEqual(of({ closingCheck: { verbs: { en: ['reboot'] } } }).verbs, { en: ['reboot'] });
  assert.throws(() => of({ closingCheck: 'no' }), /"closingCheck" must be true, false or an object/);
});

test('a picked request records the session: CLAUDE_CODE_SESSION_ID, else the name read before', () => {
  const byOf = (env) => {
    const project = makeProject();
    const file = path.join(project.stateDir, 'requests.jsonl');
    fs.mkdirSync(project.stateDir, { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ id: 'aabbccdd', type: 'decide', target: 'decision-1', status: 'pending' })}\n`);
    const done = runScript(project, 'card.js', ['request-close', '{"id":"aabbccdd","status":"picked"}'], { env });
    assert.equal(done.status, 0, done.stderr);
    return JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\n').pop()).by;
  };
  const id = '11111111-2222-3333-4444-555555555555';
  assert.equal(byOf({ CLAUDE_CODE_SESSION_ID: id, CLAUDE_SESSION_ID: 'older' }), id);
  assert.equal(byOf({ CLAUDE_CODE_SESSION_ID: '', CLAUDE_SESSION_ID: 'older' }), 'older');
});
