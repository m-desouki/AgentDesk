// Secret masking (plugin/monitor/lib/redact.js) and the places that now run it: notes and steps written by agent.js, feed lines
// posted by feed.js (0.2.42). The fake tokens are built at run time so that no scanner takes this file for a leak.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, runScript, readJson, cpuMs } = require('./helpers');
const { redact } = require('../plugin/monitor/lib/redact');

const ANTHROPIC = `sk-ant-api03-${'a1B2'.repeat(10)}`;
const GITHUB = `ghp_${'Z9y8'.repeat(9)}`;
const GITHUB_PAT = `github_pat_11${'Q'.repeat(20)}_${'r'.repeat(30)}`;
const AWS = `AKIA${'X7'.repeat(8)}`;

test('bare tokens are masked by their shape, with no name before them; the prefix stays', () => {
  assert.equal(redact(`use ${ANTHROPIC} for the call`), 'use sk-ant-*** for the call');
  assert.equal(redact(`git push https://${GITHUB}@example.invalid/x`), 'git push https://ghp_***@example.invalid/x');
  assert.equal(redact(`pat ${GITHUB_PAT}.`), 'pat github_pat_***.');
  assert.equal(redact(`aws ${AWS} id`), 'aws AKIA*** id');
  assert.equal(redact(`GITHUB_TOKEN=${GITHUB} npm publish`), 'GITHUB_TOKEN=ghp_*** npm publish');
  assert.equal(redact('curl -u admin:hunter2 https://x'), 'curl -u admin:*** https://x');
  assert.equal(redact('curl --user="admin:hunter2" https://x'), 'curl --user="admin:***" https://x');
  // left alone: short look-alikes and ordinary words
  for (const text of ['sk-ant-x', 'ghp_short', 'AKIA is a prefix', 'mysql -u root', 'the key idea is simple', 'TASK-12 review the diff']) assert.equal(redact(text), text);
  // in prose a short name before ": " is a heading; = still counts, and so do the long secret names
  assert.equal(redact('auth: fixed the redirect', { prose: true }), 'auth: fixed the redirect');
  assert.equal(redact('auth=abc123', { prose: true }), 'auth=***');
  assert.equal(redact('password: hunter2', { prose: true }), 'password: ***');
});

test('more bare tokens: OpenAI, Slack, Google and npm keys and a JSON web token; look-alike words stay', () => {
  const body = 'a1B2'.repeat(10);
  const jwt = `eyJ${'hbGciOiJIUzI1NiJ9'}.eyJ${'zdWIiOiIxMjM0NTY3ODkwIn0'}.${'SflKxwRJSMeKKF2QT4fwpM'}`;
  const cases = [
    [`key sk-${body} here`, 'key sk-*** here'],
    [`key sk-proj-${body}_x-y`, 'key sk-proj-***'],
    [`slack xoxb-1234-5678-${body}`, 'slack xoxb-***'],
    [`slack xoxp-${body}`, 'slack xoxp-***'],
    [`maps AIza${'Sy'.repeat(18)}`, 'maps AIza***'],
    [`npm npm_${body}`, 'npm npm_***'],
    [`Bearer-less ${jwt} sent`, 'Bearer-less eyJ*** sent'],
    [`gh gho_${body}`, 'gh gho_***'],
  ];
  for (const [text, expected] of cases) assert.equal(redact(text), expected);
  assert.equal(redact(`sk-${'abcd1234'.repeat(4)}`), 'sk-***', 'a lower-case key with no dash is still a key');
  assert.equal(redact(`sk-proj-${'aB3d-eF6h_'.repeat(4)}`), 'sk-proj-***', 'a key may hold dashes when it has capitals');
  const hex = (n) => '0a1b2c3d4e5f6789'.repeat(8).slice(0, n);
  for (const key of [`sk-or-v1-${hex(64)}`, `sk-proj-${hex(20)}-${hex(20)}`, `sk-live-${hex(24)}`]) assert.equal(redact(`key ${key} end`).includes(hex(20)), false, key);
  for (const text of ['sk-learn-models-are-fine-here', 'sk-refactor-payment-flow-2', 'sk-test-fixtures-for-phase-2', 'task sk-fix-the-login-page-v3 done', 'sk-short1', 'xoxb-1', 'AIza is a prefix', 'npm_config_cache', 'eyJ.x.y', 'node_modules/eyJabc']) assert.equal(redact(text), text);
});

test('agent.js masks a token in the note and the step; feed.js masks it in the line', () => {
  const project = makeProject();
  const set = runScript(project, 'agent.js', ['exec-1', 'executor', 'working', 'TASK-7', `deploy with ${ANTHROPIC}`]);
  assert.equal(set.status, 0, set.stderr);
  const step = runScript(project, 'agent.js', ['exec-1', '--progress', '20', '--step', `pushing with ${GITHUB}`]);
  assert.equal(step.status, 0, step.stderr);
  const saved = fs.readFileSync(path.join(project.stateDir, 'agents.json'), 'utf8');
  assert.ok(!saved.includes(ANTHROPIC) && !saved.includes(GITHUB));
  const row = readJson(path.join(project.stateDir, 'agents.json'))['exec-1'];
  assert.deepEqual([row.note, row.step], ['deploy with sk-ant-***', 'pushing with ghp_***']);
  const posted = runScript(project, 'feed.js', ['--kind', 'warn', '--', `key ${AWS} leaked; auth: rotated`]);
  assert.equal(posted.status, 0, posted.stderr);
  const feed = fs.readFileSync(path.join(project.stateDir, 'feed.jsonl'), 'utf8');
  assert.ok(!feed.includes(AWS));
  assert.equal(JSON.parse(feed.trim().split('\n').pop()).text, 'key AKIA*** leaked; auth: rotated');
});

test('(0.2.42) in prose a plain value after "name: " stays readable; a value shaped like a secret is still masked; uid:gid is not a password', () => {
  for (const text of ['tokens: 1200 used', 'token: refresh works now', 'secret: the plan', 'credentials: updated the docs']) assert.equal(redact(text, { prose: true }), text);
  assert.equal(redact('password: "hunter2"', { prose: true }), 'password: ***');
  assert.equal(redact('api_key: sk9Xa83kLmQ2', { prose: true }), 'api_key: ***');
  assert.equal(redact('token=abc', { prose: true }), 'token=***');
  assert.equal(redact('docker run -u 1000:1000 img'), 'docker run -u 1000:1000 img');
  assert.equal(redact('curl -u bob:pw1 x'), 'curl -u bob:*** x');
});

test('masking takes time in proportion to the text: one unbroken run of 400,000 characters is quick', () => {
  const runs = ['a', '-', 'a-', '-a', 'a.', 'secret-', 'token', 'key ', 'a://', 'key="', ' -u ', '/abc', ' ', 'sk-', 'sk-a', 'eyJ', 'eyJaaaaaaaaa.', '-eyJ', '-eyJaaaaaaaa', '-sk-a1', 'xoxb-', 'AIza', 'npm_'];
  const ms = cpuMs(() => { for (const run of runs) for (const prose of [false, true]) redact(run.repeat(Math.floor(400000 / run.length)), { prose }); });
  assert.ok(ms < 3000, '80,000 characters used to take up to 18 s');
  // the names are still found wherever the word stands in them
  assert.equal(redact('MY-long_token-name=abc --db-password x1 the my-key=v'), 'MY-long_token-name=*** --db-password *** the my-key=***');
  assert.equal(redact('see .https://bob:pw@host and git+ssh://bob:pw@host'), 'see .https://bob:***@host and git+ssh://bob:***@host');
});

test('a secret is masked before the text is cut, so half of one never shows', () => {
  const project = makeProject();
  const half = `${'x'.repeat(3990)} ${ANTHROPIC}`; // the cut at 4000 falls inside it
  assert.equal(runScript(project, 'agent.js', ['exec-1', 'executor', 'working', 'TASK-7', half]).status, 0);
  assert.ok(!readJson(path.join(project.stateDir, 'agents.json'))['exec-1'].note.includes('api03'));
  const { describePreflight } = require('../plugin/monitor/lib/gate-preflight');
  const said = describePreflight({ status: 1, stderr: `password=${'hunter2'.repeat(20)} ${'y'.repeat(560)}` }); // the start of the line is cut off
  assert.doesNotMatch(said, /hunter2/);
});
