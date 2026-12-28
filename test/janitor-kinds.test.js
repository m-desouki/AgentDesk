// janitor.js --kinds: the flag the gate's pre-flight passes. Once broken: the list of
// known kinds it checked against had been deleted, so every pre-flight died with a ReferenceError and the gate hid why.
delete process.env.AGENTDESK_CONFIG; // it beats MONITOR_CONFIG: one from the shell or a gate would replace the fixture (TASK-599)
process.env.MONITOR_CONFIG = process.env.MONITOR_CONFIG || require('path').join(__dirname, 'fixture-project', '.claude', 'monitor.json'); // hermetic: these files load the project config when required, so they must not depend on npm test's env
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, runScript } = require('./helpers');
const { inspectPids } = require('../plugin/monitor/lib/file-lock');

const psWorks = inspectPids([process.pid]).size > 0;

test('janitor --kinds accepts the kinds the gate pre-flight passes', () => {
  const project = makeProject();
  const result = runScript(project, 'janitor.js', ['--kinds=next-dev,fixture,chrome']);
  assert.doesNotMatch(result.stderr, /KIND_AR|ReferenceError|unknown --kinds/);
  assert.equal(result.status, 0, result.stderr);
});

test('janitor --kinds refuses an unknown kind and names the known ones', () => {
  const project = makeProject();
  const result = runScript(project, 'janitor.js', ['--kinds=next-dev,teapot']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unknown --kinds value: teapot \(known: .*next-dev.*\)/);
});

test('every kind the dictionary names is a kind --kinds accepts, and back', () => {
  const rules = require('../plugin/monitor/lib/janitor-rules');
  const i18n = require('../plugin/monitor/i18n');
  for (const language of i18n.languages) assert.deepEqual(Object.keys(i18n.translate(language, 'server.janitor.kinds')).sort(), [...rules.SERVICE_KINDS].sort(), language);
});

// verify.js runs the janitor before the gate; when it fails, the gate line says why (it used to say only "exit 1").
const { describePreflight } = require('../plugin/monitor/lib/gate-preflight');

test('pre-flight line: what was closed on success', () => {
  assert.equal(describePreflight({ status: 0, stdout: 'closed 2\nsomething else\n', stderr: '' }), 'janitor pre-flight: closed 2');
  assert.equal(describePreflight({ status: 0, stdout: '', stderr: '' }), 'janitor pre-flight: nothing to close');
});

test('pre-flight line: a failed janitor shows its stderr, not only the exit code', () => {
  const line = describePreflight({ status: 1, stdout: '', stderr: 'janitor: KIND_AR is not defined\n' });
  assert.equal(line, 'janitor pre-flight failed (exit 1): "janitor: KIND_AR is not defined"');
});

test('pre-flight line: a janitor that could not start or timed out says so', () => {
  assert.equal(describePreflight({ status: null, signal: 'SIGTERM', stdout: '', stderr: '', error: new Error('spawnSync node ETIMEDOUT') }), 'janitor pre-flight failed ("spawnSync node ETIMEDOUT")');
});

test('pre-flight line: long stderr is cut to its last lines and secrets are masked', () => {
  const stderr = `${Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n')}\nError: token=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789`;
  const line = describePreflight({ status: 2, stdout: '', stderr });
  assert.doesNotMatch(line, /line 1\b/);
  assert.match(line, /line 29/);
  assert.doesNotMatch(line, /abcdefghijklmnopqrstuvwxyz0123456789/);
});

test('janitor.enabled false: --apply and --watch close and remove nothing, the dry run still works, and a gate skips its cleanup', () => {
  const project = makeProject({ withGit: true, config: { janitor: { enabled: false }, gate: { lanes: { full: { command: 'node -e 0' } } } } });
  // a symlink with no target in the worktrees folder: the one leftover a round always removes, whatever its age
  const worktrees = path.join(project.root, 'worktrees');
  fs.mkdirSync(worktrees, { recursive: true });
  const link = path.join(worktrees, 'TASK-9');
  fs.symlinkSync(path.join(project.root, 'nowhere'), link);
  const isThere = () => fs.lstatSync(link, { throwIfNoEntry: false }) !== undefined;
  for (const args of [['--apply'], ['--watch'], ['--apply', '--kinds=next-dev,fixture,chrome']]) {
    const result = runScript(project, 'janitor.js', args);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^janitor: off \(janitor\.enabled is false in monitor\.json\): nothing was closed or removed\n$/);
    assert.ok(isThere());
  }
  const gate = runScript(project, 'verify.js', ['MAIN']);
  assert.equal(gate.status, 0, gate.stderr + gate.stdout);
  assert.match(fs.readFileSync(path.join(project.stateDir, 'logs', 'MAIN.log'), 'utf8'), /janitor pre-flight skipped \(janitor\.enabled is false\)/);
  if (!psWorks) return;
  assert.match(runScript(project, 'janitor.js', []).stdout, /Dry run[\s\S]*dangling symlinks to unlink: TASK-9/);
  assert.ok(isThere());
  // the same project with the janitor on: --apply does remove it
  const config = JSON.parse(fs.readFileSync(project.configFile, 'utf8'));
  fs.writeFileSync(project.configFile, JSON.stringify({ ...config, janitor: {} }));
  assert.equal(runScript(project, 'janitor.js', ['--apply']).status, 0);
  assert.equal(isThere(), false);
});
