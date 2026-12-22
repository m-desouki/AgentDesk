// stop, restart and janitor --apply act on the main folder's monitor and project: inside a git worktree they refuse (lib/from-worktree.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { git, makeProject, quietPort, runScript } = require('./helpers');
const { inspectPids } = require('../plugin/monitor/lib/file-lock');
const { worktreeOf, refusalFromWorktree } = require('../plugin/monitor/lib/from-worktree');
const { loadConfig } = require('../plugin/monitor/lib/config');

const psWorks = inspectPids([process.pid]).size > 0;
const setUp = (t) => {
  const port = quietPort();
  const project = makeProject({ withGit: true, config: { port, net: false } });
  const worktree = path.join(project.root, 'worktrees', 'TASK-1');
  git(project.root, 'worktree', 'add', '-q', '-b', 'task/TASK-1', worktree);
  const run = (cwd, script, ...args) => runScript(project, script, args, { cwd });
  t.after(() => { run(project.root, 'control.js', 'stop'); fs.rmSync(project.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const answers = async () => { try { return (await fetch(`http://127.0.0.1:${port}/api/whoami`)).ok; } catch { return false; } };
  return { project, port, worktree, run, answers };
};

test('stop and restart in a worktree leave the main folder\'s monitor alone and say whose it is; start works there', { skip: !psWorks && 'ps is blocked here (sandbox)' }, async (t) => {
  const { project, port, worktree, run, answers } = setUp(t);
  assert.equal(run(worktree, 'control.js', 'start').status, 0, 'nothing runs: a start from a worktree starts the project\'s monitor');
  const pid = () => JSON.parse(fs.readFileSync(path.join(project.stateDir, 'run', 'server.json'), 'utf8')).pid;
  const before = pid();
  fs.mkdirSync(path.join(worktree, 'src'));
  for (const [verb, cwd] of [['stop', worktree], ['restart', worktree], ['stop', path.join(worktree, 'src')]]) {
    const refused = run(cwd, 'control.js', verb);
    assert.equal(refused.status, 1);
    for (const part of [`this would ${verb} the monitor of its main folder`, 'project "temp"', `port ${port}`, project.root, '--from-worktree']) assert.ok(refused.stderr.includes(part), `${verb}: "${part}" in ${refused.stderr}`);
    assert.equal(refused.stdout, '');
  }
  assert.ok(await answers());
  assert.equal(pid(), before);

  assert.match(run(worktree, 'control.js', 'restart', '--from-worktree').stdout, /server: stopped[\s\S]*server: ready/);
  assert.notEqual(pid(), before);
  assert.match(run(project.root, 'control.js', 'stop').stdout, /server: stopped[\s\S]*janitor: stopped/, 'from the main folder nothing changed');
  assert.equal(await answers(), false);
});

test('janitor --apply in a worktree refuses, its dry run does not', { skip: !psWorks && 'ps is blocked here (sandbox)' }, (t) => {
  const { project, worktree, run } = setUp(t);
  const dangling = path.join(project.root, 'worktrees', 'TASK-9');
  fs.symlinkSync(path.join(project.root, 'gone'), dangling);
  const linkThere = () => { try { fs.lstatSync(dangling); return true; } catch { return false; } };
  const refused = run(worktree, 'janitor.js', '--apply');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /close leftover processes and remove merged worktrees of its main folder: project "temp", port \d+/);
  assert.ok(linkThere());
  assert.match(run(worktree, 'janitor.js').stdout, /Dry run/);
  assert.equal(run(worktree, 'janitor.js', '--apply', '--from-worktree').status, 0);
  assert.equal(linkThere(), false);
});

test('which folder counts as a worktree of the project', (t) => {
  const { project, worktree } = setUp(t);
  const config = loadConfig({ cwd: worktree, env: {} });
  assert.equal(worktreeOf(config, { cwd: worktree, env: {} }), worktree);
  assert.equal(worktreeOf(config, { cwd: path.join(project.root, 'worktrees'), env: {} }), '', 'a plain folder of the project');
  assert.equal(worktreeOf(config, { cwd: worktree, env: { MONITOR_CONFIG: project.configFile } }), '', 'the project was named on purpose');
});

test('the refusal shows the project name as one plain phrase', (t) => {
  const { project, worktree } = setUp(t);
  const config = { ...loadConfig({ cwd: worktree, env: {} }), name: 'shop"\u001b[31m\nrun `this`' };
  const text = refusalFromWorktree(config, { what: 'stop the monitor of', cwd: worktree, env: {} });
  assert.ok(text.includes('project "shop [31m run this", port'), text);
  assert.ok(project.root);
});
