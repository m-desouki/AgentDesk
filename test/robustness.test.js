// Damaged or unusual input that must not switch a check off or crash a reader.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { MONITOR_DIR, PLUGIN_DIR, git, makeProject, projectEnv, runScript, tmpDir, cpuMs } = require('./helpers');

const lib = (name) => require(path.join(MONITOR_DIR, 'lib', name));
const { startingLaunches } = lib('agent-limit');
const { readStateJsonOr } = lib('state-file');
const { updateJson, CorruptStateError } = lib('safe-write');
const { createHealth } = lib('health');
const { jobOf, rowIdOf } = lib('background-jobs');
const { cardsOf } = lib('question-cards');
const { parseFrontmatter } = lib('frontmatter');
const { offLanguage } = lib('reply-language');
const { recordUsage } = lib('usage');
const { outputOf } = lib('find-claude');

test('a null launch on record does not break the agent limit', () => {
  const launches = { gone: null, one: { session: 's', at: new Date().toISOString(), claimedBy: '' } };
  assert.equal(startingLaunches(launches, { n: null }, { session_id: 's' }, Date.now()).length, 1);
});

test('a state file that holds null, or another shape, reads as the fallback', () => {
  const file = path.join(tmpDir(), 'health.json');
  for (const text of ['null', '7', '"x"', '[]']) {
    fs.writeFileSync(file, text);
    assert.deepEqual(readStateJsonOr(file, {}), {}, text);
  }
  fs.writeFileSync(file, 'null');
  assert.equal(readStateJsonOr(file, null), null);
  assert.deepEqual(readStateJsonOr(file, []), []);
  fs.writeFileSync(file, '["a"]');
  assert.deepEqual(readStateJsonOr(file, []), ['a'], 'a list is a list where one is asked for');
  fs.writeFileSync(file, 'null');
  createHealth({ stateDir: path.dirname(file), language: 'en', everyMs: 1000 });
});

test('a write never starts from null: the good copy before it, or the broken-file rules', () => {
  const file = path.join(tmpDir(), 'agents.json');
  fs.writeFileSync(file, 'null');
  assert.throws(() => updateJson(file, (data) => { data.a = 1; }), CorruptStateError);
  fs.writeFileSync(`${file}.prev`, '{"kept":1}');
  updateJson(file, (data) => { data.a = 1; });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { kept: 1, a: 1 });
  fs.rmSync(`${file}.prev`);
  fs.writeFileSync(file, 'null');
  updateJson(file, (data) => { data.b = 1; }, {}, { onCorrupt: 'reset' });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { b: 1 });
});

test('a subtask id keeps its digits', () => {
  const at = (folder) => jobOf('npm test', 'en', ['npm test'], [], `/repo/worktrees/${folder}`).task;
  assert.deepEqual([at('task-12.10'), at('task-012'), at('task-1.2.3')], ['TASK-12.10', 'TASK-12', 'TASK-1.2.3']);
});

test('survey credits a merge of TASK-12.10 to that subtask, not to TASK-12.1', (t) => {
  const project = makeProject({ withGit: true });
  const { root } = project;
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const task = (id) => `---\nid: ${id}\ntitle: ${id} work\nstatus: In Progress\n---\n`;
  git(root, 'checkout', '-q', '-b', 'side');
  fs.writeFileSync(path.join(root, 'side.txt'), 'x');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'work');
  git(root, 'checkout', '-q', 'main');
  git(root, 'merge', '-q', '--no-ff', '-m', 'Merge TASK-12.10: side', 'side');
  git(root, 'branch', '-q', '-d', 'side');
  fs.mkdirSync(path.join(root, 'backlog', 'tasks'), { recursive: true });
  for (const [name, id] of [['task-12.1 - a.md', 'TASK-12.1'], ['task-12.10 - b.md', 'TASK-12.10']]) fs.writeFileSync(path.join(root, 'backlog', 'tasks', name), task(id));
  const out = runScript(project, 'survey.js', ['--json']);
  assert.equal(out.status, 0, out.stderr);
  const said = Object.fromEntries(JSON.parse(out.stdout).contradictions.map((row) => [row.id, row.git]));
  assert.match(said['TASK-12.10'] || '', /^merged into the main branch/);
  assert.doesNotMatch(said['TASK-12.1'] || '', /merged/);
});

test('two background jobs named only by their tool call get rows of their own', () => {
  const job = { kind: 'gate' };
  assert.notEqual(rowIdOf(job, 'toolu_01XyAAAAAAAAAAAAAAAAAA'), rowIdOf(job, 'toolu_01XyBBBBBBBBBBBBBBBBBB'));
  assert.equal(rowIdOf(job, 'b1x2y3z4a'), 'job-gate-b1x2y3z4a');
});

test('an open decision card is read however many newer files there are', () => {
  const backlogDir = tmpDir('cards-');
  const dir = path.join(backlogDir, 'decisions');
  fs.mkdirSync(dir);
  const write = (name, id, status) => fs.writeFileSync(path.join(dir, name), `---\nid: ${id}\ntitle: ${name}\nstatus: ${status}\n---\n`);
  write('a-first.md', 'decision-1', 'proposed');
  for (let n = 0; n < 401; n++) write(`decision-${1000 + n}.md`, `decision-${1000 + n}`, 'accepted');
  assert.deepEqual(cardsOf({ backlogDir }).map((card) => card.id), ['decision-1']);
});

test('front matter with CRLF line ends or a byte order mark is read', () => {
  const text = '---\nid: TASK-1\nlabels:\n  - a\n---\nbody\n';
  const expected = { id: 'TASK-1', labels: ['a'] };
  for (const variant of [text.replace(/\n/g, '\r\n'), `\uFEFF${text}`, `\uFEFF${text.replace(/\n/g, '\r\n')}`]) assert.deepEqual(parseFrontmatter(variant), expected);
});

test('the reply-language check stays quick on a long run of letters', () => {
  const before = process.cpuUsage();
  for (const letter of ['a', 'ا']) offLanguage(letter.repeat(60000), 'ar');
  const used = process.cpuUsage(before);
  assert.ok((used.user + used.system) / 1000 < 1500, `${Math.round((used.user + used.system) / 1000)} ms`);
  assert.equal(offLanguage(`${'x'.repeat(5000)} this reply is written in plain english words and not in the other language`, 'ar'), true);
});

test('the MCP server passes over a line that is no object, and knows only its own methods', () => {
  const project = makeProject();
  const lines = ['null', '7', '"x"', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'constructor' }), JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' })];
  const out = spawnSync(process.execPath, [path.join(PLUGIN_DIR, 'mcp', 'server.js')], { cwd: project.root, encoding: 'utf8', input: `${lines.join('\n')}\n`, timeout: 20000, env: projectEnv(project) });
  assert.equal(out.status, 0, out.stderr);
  const answers = out.stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(answers.map((a) => [a.id, a.error?.code, a.result]), [[1, -32601, undefined], [2, undefined, {}]]);
});

test('a model named like an object\'s own member is counted', () => {
  const stateDir = tmpDir('usage-');
  const at = Date.now();
  const index = recordUsage({ stateDir, root: stateDir, repo: stateDir, language: 'en' }, [{ id: 'msg_1', at, model: 'constructor', counts: [1, 2, 3, 4] }], { now: at });
  const counted = Object.values(index.days).map((models) => Object.hasOwn(models, 'constructor') && models.constructor.input);
  assert.deepEqual(counted, [1]);
});

test('a program that is ended for taking too long is signalled once', { skip: process.platform === 'win32' && 'process groups' }, async (t) => {
  const real = process.kill;
  let sent = 0;
  process.kill = (pid, signal) => { if (signal === 'SIGKILL') sent++; return real.call(process, pid, signal); };
  t.after(() => { process.kill = real; });
  await outputOf('/bin/sleep', ['5'], { cwd: tmpDir(), env: {}, ms: 100 });
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(sent, 1);
});
