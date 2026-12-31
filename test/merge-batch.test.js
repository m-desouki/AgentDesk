// `merge TASK-a:branch-a TASK-b:branch-b ...` (lib/merge-batch.js): one full gate for several merges, bisect on a fail, a conflict left
// out, the git guard satisfied; and the single form `merge TASK-n <branch>` as it was.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { CLI_FILE, git, makeProject, projectEnv } = require('./helpers');
const { loadConfig } = require('../plugin/monitor/lib/config');
const { LEDGER, guardLedgerOf } = require('../plugin/monitor/lib/merge-guarded');
const { mergeBatch, pairOf } = require('../plugin/monitor/lib/merge-batch');
const { closableTaskIds } = require('../plugin/monitor/lib/merged-tasks');
const { claimMerges, taskMergeOf } = require('../plugin/monitor/lib/task-refs');
const { mergeFacts } = require('../plugin/monitor/lib/state-claims');

// main, and one branch per task, each adding the file <task>.txt (or `files[task]`). bad: tasks whose file makes the stub gate fail.
const setUp = ({ tasks = ['TASK-1', 'TASK-2', 'TASK-3'], files = {}, config: extra = {}, guard = false } = {}) => {
  const project = makeProject({ withGit: true, config: { language: 'en', ...extra }, files: guard ? { 'package.json': '{"type":"module"}\n' } : {} });
  const { root } = project;
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'user.email', 't@example.invalid');
  const commitFile = (name, text) => { fs.writeFileSync(path.join(root, name), text); git(root, 'add', '--', name); git(root, 'commit', '-q', '-m', name); };
  for (const task of tasks) {
    git(root, 'checkout', '-q', '-b', task.toLowerCase(), 'main');
    commitFile(files[task] || `${task}.txt`, `${task}\n`);
  }
  git(root, 'checkout', '-q', 'main');
  commitFile('main.txt', 'from main\n');
  if (guard) {
    const out = spawnSync(process.execPath, [CLI_FILE, 'guard', 'install'], { cwd: root, encoding: 'utf8', env: projectEnv(project), timeout: 30000 });
    assert.equal(out.status, 0, out.stderr);
  }
  const ledgerAt = (file) => { try { return fs.readFileSync(file, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line)); } catch (e) { if (e.code === 'ENOENT') return []; throw e; } };
  const config = loadConfig({ cwd: root, env: {} });
  return {
    ...project, config, base: git(root, 'rev-parse', 'main'),
    head: () => git(root, 'rev-parse', 'refs/heads/main'),
    pairs: (list = tasks) => list.map((task) => ({ task, branch: task.toLowerCase() })),
    ledger: () => ledgerAt(path.join(project.stateDir, LEDGER)),
    guardLedger: () => ledgerAt(guardLedgerOf(root)),
    checks: () => JSON.parse(fs.readFileSync(path.join(project.stateDir, 'checks.json'), 'utf8')),
    subjects: (from) => git(root, 'log', '--first-parent', '--format=%s', `${from}..main`).split('\n').filter(Boolean).reverse(),
    worktrees: () => git(root, 'worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ')).length,
  };
};

// A gate stub that fails when the checkout holds a file of a `bad` task, and writes the checks.json record verify.js would.
const gateStub = (project, bad = []) => {
  const calls = [];
  const run = async ({ task, dir, commit, batch }) => {
    const files = fs.readdirSync(dir);
    calls.push({ task, batch, head: git(dir, 'rev-parse', 'HEAD'), commit });
    const result = bad.some((one) => files.includes(`${one}.txt`)) ? 'fail' : 'pass';
    const file = path.join(project.stateDir, 'checks.json');
    fs.mkdirSync(project.stateDir, { recursive: true });
    const checks = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    checks[task] = { task, result: result === 'pass' ? 'passed' : 'failed', commit, lane: 'full', batch, finishedAt: new Date().toISOString() };
    fs.writeFileSync(file, JSON.stringify(checks));
    return result;
  };
  return { calls, run };
};

test('TASK-n:branch pairs are read; anything else is not', () => {
  assert.deepEqual(pairOf('task-4:feature/x'), { task: 'TASK-4', branch: 'feature/x' });
  for (const arg of ['TASK-4', ':x', 'TASK-4:', 'foo:bar', 'TASK-4:a..b', 'TASK-4:-x', 'TASK-4:--upload-pack=touch x']) assert.equal(pairOf(arg), null, arg);
});

test('a branch git could read as an option is refused before any git call, on the command line and when called directly', async () => {
  const project = setUp();
  for (const branch of ['-x', '--upload-pack=touch pwned']) {
    const calls = [];
    await assert.rejects(mergeBatch({ config: project.config, pairs: [{ task: 'TASK-1', branch }], runGate: async () => { calls.push(1); return 'pass'; } }), /not a TASK-n and a git branch name/);
    assert.equal(calls.length, 0);
    const out = spawnSync(process.execPath, [CLI_FILE, 'merge', 'TASK-1:task-1', `TASK-2:${branch}`], { cwd: project.root, encoding: 'utf8', env: projectEnv(project), timeout: 30000 });
    assert.equal(out.status, 2, out.stderr);
    assert.match(out.stderr, /usage: /);
  }
  assert.deepEqual([project.head(), project.worktrees(), fs.existsSync(path.join(project.root, 'pwned'))], [project.base, 1, false]);
});

test('all pass: one gate on the last merge, main moves there, one merge commit per task, every task gets a record', async () => {
  const project = setUp();
  const gate = gateStub(project);
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(), runGate: gate.run });
  assert.equal(result.outcome, 'merged', result.lines.join('\n'));
  assert.deepEqual([result.merged, result.failed, result.gates], [['TASK-1', 'TASK-2', 'TASK-3'], [], 1]);
  assert.deepEqual(gate.calls.map(({ task, batch }) => [task, batch]), [['TASK-3', ['TASK-1', 'TASK-2', 'TASK-3']]]);
  assert.equal(project.head(), gate.calls[0].commit);
  assert.equal(gate.calls[0].head, gate.calls[0].commit, 'the gate ran on the commit main moved to');
  assert.deepEqual(project.subjects(project.base), ['Merge TASK-1: branch task-1', 'Merge TASK-2: branch task-2', 'Merge TASK-3: branch task-3']);
  for (const ledger of [project.ledger(), project.guardLedger()]) {
    assert.deepEqual(ledger.map(({ commit, task, result: r, batch }) => [commit, task, r, batch]), [[project.head(), 'TASK-3', 'pass', ['TASK-1', 'TASK-2', 'TASK-3']]]);
  }
  const checks = project.checks();
  for (const task of ['TASK-1', 'TASK-2', 'TASK-3']) assert.deepEqual([checks[task].result, checks[task].commit, checks[task].task], ['passed', project.head(), task], task);
  assert.equal(checks['TASK-1'].batchGate, 'TASK-3');
  assert.equal(project.worktrees(), 1, 'the temporary worktree is gone');
});

test('one fails: bisect finds it, main moves to the longest passing prefix, the tasks after it go again on the new main', async () => {
  const project = setUp({ tasks: ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4'] });
  const gate = gateStub(project, ['TASK-3']);
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(), runGate: gate.run });
  assert.equal(result.outcome, 'partly', result.lines.join('\n'));
  assert.deepEqual([result.merged, result.failed], [['TASK-1', 'TASK-2', 'TASK-4'], ['TASK-3']]);
  // 4 tasks fail -> the first 2 pass -> the first 3 fail: TASK-3. Then TASK-4 alone on main.
  assert.deepEqual(gate.calls.map(({ batch }) => batch.join(' ')), ['TASK-1 TASK-2 TASK-3 TASK-4', 'TASK-1 TASK-2', 'TASK-1 TASK-2 TASK-3', 'TASK-4']);
  assert.deepEqual(project.subjects(project.base), ['Merge TASK-1: branch task-1', 'Merge TASK-2: branch task-2', 'Merge TASK-4: branch task-4']);
  assert.equal(fs.existsSync(path.join(project.root, 'TASK-3.txt')), false);
  // main only ever stood on commits with a pass line (its reflog, newest first, down to where it was)
  const passed = new Set(project.guardLedger().filter(({ result: r }) => r === 'pass').map(({ commit }) => commit));
  const stood = git(project.root, 'reflog', 'show', '--format=%H', 'refs/heads/main').split('\n');
  const moves = stood.slice(0, stood.indexOf(project.base));
  assert.equal(moves.length, 2);
  for (const commit of moves) assert.ok(passed.has(commit), commit);
  const checks = project.checks();
  assert.deepEqual(['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4'].map((task) => checks[task].result), ['passed', 'passed', 'failed', 'passed']);
  assert.equal(project.worktrees(), 1);
});

test('each tip is read once: a branch that moves during the bisect is merged as it was, and a given tip that is not the branch\'s is left out', async () => {
  const project = setUp({ tasks: ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4'] });
  const picked = git(project.root, 'rev-parse', 'task-4');
  // a commit on task-4 made while the first gate runs: the next rounds must still merge the tip picked at the start
  const late = git(project.root, 'commit-tree', `${picked}^{tree}`, '-p', picked, '-m', 'late');
  const gate = gateStub(project, ['TASK-3']);
  const run = async (args) => { if (gate.calls.length === 0) git(project.root, 'update-ref', 'refs/heads/task-4', late); return gate.run(args); };
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(), runGate: run });
  assert.deepEqual([result.merged, result.failed], [['TASK-1', 'TASK-2', 'TASK-4'], ['TASK-3']], result.lines.join('\n'));
  assert.equal(fs.existsSync(path.join(project.root, 'TASK-4.txt')), true);
  assert.equal(git(project.root, 'rev-parse', 'task-4'), late, 'the branch did move');
  assert.equal(spawnSync('git', ['merge-base', '--is-ancestor', late, 'main'], { cwd: project.root }).status, 1, 'the commit made during the run is not merged');
  assert.equal(spawnSync('git', ['merge-base', '--is-ancestor', picked, 'main'], { cwd: project.root }).status, 0);

  const again = setUp({ tasks: ['TASK-1', 'TASK-2'] });
  const stale = git(again.root, 'rev-parse', 'main');
  const given = [{ task: 'TASK-1', branch: 'task-1', tip: git(again.root, 'rev-parse', 'task-1') }, { task: 'TASK-2', branch: 'task-2', tip: stale }];
  const out = await mergeBatch({ config: again.config, pairs: given, runGate: gateStub(again).run });
  assert.deepEqual([out.merged, out.left.map(({ task }) => task)], [['TASK-1'], ['TASK-2']]);
  assert.match(out.left[0].why, /^task-2 moved since it was picked/);
  const cli = spawnSync(process.execPath, [CLI_FILE, 'merge', 'TASK-1:task-1', `--tip=TASK-9:${stale}`], { cwd: again.root, encoding: 'utf8', env: projectEnv(again), timeout: 30000 });
  assert.equal(cli.status, 2, 'a tip for a task that is not named');
  assert.equal(spawnSync(process.execPath, [CLI_FILE, 'merge', 'TASK-1:task-1', '--tip=TASK-1:abc'], { cwd: again.root, encoding: 'utf8', env: projectEnv(again), timeout: 30000 }).status, 2, 'not a full sha');
});

test('the first task fails: main does not move for it, the rest go again', async () => {
  const project = setUp();
  const gate = gateStub(project, ['TASK-1']);
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(), runGate: gate.run });
  assert.deepEqual([result.merged, result.failed], [['TASK-2', 'TASK-3'], ['TASK-1']]);
  assert.deepEqual(project.subjects(project.base), ['Merge TASK-2: branch task-2', 'Merge TASK-3: branch task-3']);
});

test('a conflict leaves that task out and names it; the others go in', async () => {
  const project = setUp({ files: { 'TASK-2': 'main.txt' } });
  const gate = gateStub(project);
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(), runGate: gate.run });
  assert.equal(result.outcome, 'partly');
  assert.deepEqual([result.merged, result.left.map(({ task }) => task), result.gates], [['TASK-1', 'TASK-3'], ['TASK-2'], 1]);
  assert.match(result.left[0].why, /^conflict: /);
  assert.ok(result.lines.some((line) => /^TASK-2 left out: conflict/.test(line)));
  assert.deepEqual(project.subjects(project.base), ['Merge TASK-1: branch task-1', 'Merge TASK-3: branch task-3']);
  assert.equal(fs.readFileSync(path.join(project.root, 'main.txt'), 'utf8'), 'from main\n');
});

test('a gate without a result stops it all: nothing recorded, main where it was', async () => {
  const project = setUp();
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(), runGate: async () => 'none' });
  assert.equal(result.outcome, 'not-run');
  assert.deepEqual([project.head(), project.ledger(), project.worktrees()], [project.base, [], 1]);
});

test('refused before anything is built: a task twice, a protected branch, a missing branch', async () => {
  const project = setUp();
  const cases = [
    [[{ task: 'TASK-1', branch: 'task-1' }, { task: 'TASK-1', branch: 'task-2' }], /named twice/],
    [[{ task: 'TASK-1', branch: 'main' }], /itself a protected branch/],
    [[{ task: 'TASK-1', branch: 'gone' }], /no commit on the branch gone/],
  ];
  for (const [pairs, message] of cases) await assert.rejects(mergeBatch({ config: project.config, pairs, runGate: async () => 'pass' }), message);
  assert.deepEqual([project.head(), project.worktrees()], [project.base, 1]);
});

test('the git guard accepts every move of the batch, also after a bisect', async () => {
  const project = setUp({ guard: true, tasks: ['TASK-1', 'TASK-2', 'TASK-3'] });
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(), runGate: gateStub(project, ['TASK-2']).run });
  assert.deepEqual([result.outcome, result.merged, result.failed], ['partly', ['TASK-1', 'TASK-3'], ['TASK-2']], result.lines.join('\n'));
  assert.deepEqual(project.subjects(project.base), ['Merge TASK-1: branch task-1', 'Merge TASK-3: branch task-3']);
  // and it still refuses a commit that no gate passed
  const out = spawnSync('git', ['update-ref', 'refs/heads/main', git(project.root, 'rev-parse', 'task-2')], { cwd: project.root, encoding: 'utf8', env: projectEnv(project), timeout: 30000 });
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /has no passed check/);
});

// The whole command, with the real gate (verify.js) and a gate command from the config's full lane: it fails when bad.txt is there.
const GATE = "process.exit(require('fs').existsSync('bad.txt') ? 1 : 0)\n";
const cli = (project, ...args) => spawnSync(process.execPath, [CLI_FILE, 'merge', ...args], {
  cwd: project.root, encoding: 'utf8', timeout: 120000,
  env: projectEnv(project, { AGENTDESK_GATE_NO_PREFLIGHT: '1', AGENTDESK_GATE_NO_CAFFEINATE: '1', AGENTDESK_MACHINE_LOCK: 'off', AGENTDESK_GATE_LOCK_WAIT_S: '0' }),
});
const realProject = (files) => {
  const project = setUp({ tasks: Object.keys(files), files, config: { gate: { lanes: { full: { command: 'node gate.js' } } } } });
  fs.writeFileSync(path.join(project.root, 'gate.js'), GATE);
  git(project.root, 'add', 'gate.js');
  git(project.root, 'commit', '-q', '-m', 'gate');
  return { ...project, base: project.head() };
};

test('the command with the real gate: a batch with a failing task, and the single form', { skip: process.platform === 'win32' && 'the gate does not start on Windows' }, () => {
  const project = realProject({ 'TASK-1': 'one.txt', 'TASK-2': 'bad.txt', 'TASK-3': 'three.txt' });
  const out = cli(project, 'TASK-1:task-1', 'TASK-2:task-2', 'TASK-3:task-3');
  assert.equal(out.status, 1, out.stderr);
  assert.match(out.stderr, /merge: TASK-2 fails the gate on top of TASK-1: not merged/);
  assert.match(out.stderr, /merge: 4 gate run\(s\); merged: TASK-1, TASK-3; failing: TASK-2; left out: none/);
  assert.deepEqual(project.subjects(project.base), ['Merge TASK-1: branch task-1', 'Merge TASK-3: branch task-3']);
  const checks = project.checks();
  assert.deepEqual(['TASK-1', 'TASK-2', 'TASK-3'].map((task) => checks[task].result), ['passed', 'failed', 'passed']);
  assert.deepEqual(checks['TASK-2'].batch, ['TASK-1', 'TASK-2']);
  assert.match(fs.readFileSync(checks['TASK-2'].log, 'utf8'), /batch: one gate for the merges of TASK-1, TASK-2/);

  git(project.root, 'checkout', '-q', '-b', 'task-9', 'main');
  fs.writeFileSync(path.join(project.root, 'nine.txt'), '9\n');
  git(project.root, 'add', 'nine.txt');
  git(project.root, 'commit', '-q', '-m', 'nine');
  git(project.root, 'checkout', '-q', 'main');
  const before = project.head();
  const single = cli(project, 'TASK-9', 'task-9');
  assert.equal(single.status, 0, single.stderr);
  assert.match(single.stdout, /merge: main is now at [0-9a-f]{12}, which passed the full gate/);
  assert.deepEqual(project.subjects(before), ['Merge TASK-9: branch task-9']);
  assert.equal(project.checks()['TASK-9'].batch, undefined, 'the single form names no batch');
  const usage = cli(project, 'TASK-9');
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /usage: .*merge TASK-n <branch>/);
});

// TASK-511b: the batch gate ran test/browser-lock.test.js for 30 min and more. `merge` gives its gate AGENTDESK_GATE_LANE=full and
// AGENTDESK_GATE_BATCH; verify.js handed both on to its lane, so each TASK-n gate a test started there ran the full lane, not its own.
// Here the full lane starts a TASK-n gate in a checkout of its own, as browser-lock.test.js does: that gate must run its fast lane,
// without the outer gate's lane or batch, and the merge must end.
const OUTER = `const { spawnSync, execFileSync } = require('child_process'); const path = require('path');
if (process.env.NESTED_GATE) { console.error('the full lane ran inside a task gate'); process.exit(1); }
const inner = path.join(process.cwd(), '..', 'inner');
execFileSync('git', ['worktree', 'add', '-q', '--detach', inner, 'HEAD']);
const run = spawnSync(process.execPath, [process.env.VERIFY_FILE, 'TASK-50', inner], { cwd: inner, stdio: 'inherit', timeout: 60000, env: { ...process.env, NESTED_GATE: '1' } });
execFileSync('git', ['worktree', 'remove', '--force', inner]);
process.exit(run.status === 0 ? 0 : 1);
`;
const INNER = "require('fs').appendFileSync(process.env.LANE_REPORT, JSON.stringify({ lane: process.env.AGENTDESK_GATE_LANE || null, batch: process.env.AGENTDESK_GATE_BATCH || null }) + '\\n');\n";

test('a gate inside the batch gate\'s lane runs its own lane: the lane and the batch of `merge` do not reach it, and the merge ends', { skip: process.platform === 'win32' && 'the gate does not start on Windows' }, () => {
  const project = setUp({ tasks: ['TASK-1', 'TASK-2'], config: { gate: { lanes: { full: { command: 'node outer.js' }, fast: { command: 'node inner.js' } } } } });
  fs.writeFileSync(path.join(project.root, 'outer.js'), OUTER);
  fs.writeFileSync(path.join(project.root, 'inner.js'), INNER);
  git(project.root, 'add', 'outer.js', 'inner.js');
  git(project.root, 'commit', '-q', '-m', 'gates');
  const report = path.join(path.dirname(project.root), `${path.basename(project.root)}-lanes.jsonl`);
  const out = spawnSync(process.execPath, [CLI_FILE, 'merge', 'TASK-1:task-1', 'TASK-2:task-2'], {
    cwd: project.root, encoding: 'utf8', timeout: 120000,
    env: projectEnv(project, {
      AGENTDESK_GATE_NO_PREFLIGHT: '1', AGENTDESK_GATE_NO_CAFFEINATE: '1', AGENTDESK_MACHINE_LOCK: 'off', AGENTDESK_GATE_LOCK_WAIT_S: '0',
      VERIFY_FILE: path.join(__dirname, '..', 'plugin', 'monitor', 'verify.js'), LANE_REPORT: report,
    }),
  });
  assert.equal(out.error, undefined, 'the merge ended');
  assert.equal(out.status, 0, `${out.stdout}\n${out.stderr}`);
  assert.match(out.stdout, /merge: 1 gate run\(s\); merged: TASK-1, TASK-2/);
  const lanes = fs.readFileSync(report, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(lanes, [{ lane: null, batch: null }], 'the inner gate ran its fast lane once, with neither variable');
  const record = project.checks()['TASK-2'];
  assert.equal(record.lane, 'full', 'the batch gate itself still runs full');
  assert.deepEqual(record.batch, ['TASK-1', 'TASK-2']);
});

// TASK-599: the auto gate runs `merge` with AGENTDESK_CONFIG of the monitor's own project (lib/auto-gate.js mergeSpawner), and verify.js
// handed it on to `npm test`: test/linux.test.js ran `control.js stop` with it and stopped the owner's real monitor. Here the server's env
// also names another "real" project by every other pointer: the lane must get none of them, so a test in it finds only its own project.
const POINTER_REPORT = "const names = require(process.env.POINTERS_FILE).PROJECT_POINTERS; require('fs').writeFileSync(process.env.LANE_REPORT, JSON.stringify(Object.fromEntries(names.map((name) => [name, process.env[name] ?? null]))));\n";

test('the auto gate\'s `merge` gives its lane no name that points at a project or a state folder (TASK-599)', async () => {
  const project = setUp({ tasks: ['TASK-1'], config: { gate: { lanes: { full: { command: 'node report.js' } } } } });
  fs.writeFileSync(path.join(project.root, 'report.js'), POINTER_REPORT);
  git(project.root, 'add', 'report.js');
  git(project.root, 'commit', '-q', '-m', 'gate');
  const before = project.head();
  const real = makeProject({ config: { language: 'en' } }); // the owner's project, which no test may reach
  const report = path.join(path.dirname(project.root), `${path.basename(project.root)}-pointers.json`);
  const log = path.join(path.dirname(project.root), `${path.basename(project.root)}-merge.log`);
  const { mergeSpawner } = require('../plugin/monitor/lib/auto-gate');
  const { PROJECT_POINTERS } = require('../plugin/monitor/lib/env-names');
  const serverEnv = projectEnv(project, {
    AGENTDESK_GATE_NO_PREFLIGHT: '1', AGENTDESK_GATE_NO_CAFFEINATE: '1', AGENTDESK_MACHINE_LOCK: 'off', AGENTDESK_GATE_LOCK_WAIT_S: '0',
    MONITOR_CONFIG: real.configFile, MONITOR_STATE_DIR: real.stateDir, MONITOR_REPLAY: '{}', CLAUDE_PROJECT_DIR: real.root,
    AGENTDESK_TRANSCRIPTS_DIR: real.root, MONITOR_TRANSCRIPTS_DIR: real.root,
    POINTERS_FILE: path.join(__dirname, '..', 'plugin', 'monitor', 'lib', 'env-names.js'), LANE_REPORT: report,
  });
  const fd = fs.openSync(log, 'a');
  const child = mergeSpawner({ repo: project.root, configFile: project.configFile, env: serverEnv })(['TASK-1:task-1'], fd);
  fs.closeSync(fd);
  const status = await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(status, 0, fs.readFileSync(log, 'utf8'));
  assert.deepEqual(JSON.parse(fs.readFileSync(report, 'utf8')), Object.fromEntries(PROJECT_POINTERS.map((name) => [name, null])));
  assert.deepEqual(project.subjects(before), ['Merge TASK-1: branch task-1'], 'the gate ran on the project the server named');
});

test('each gate runs in a clean worktree of its own: what a gate\'s tests leave behind never reaches the next', async () => {
  const project = setUp({ tasks: ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4'] });
  const seen = [];
  const runGate = async ({ dir }) => {
    seen.push(git(dir, 'status', '--porcelain', '--untracked-files=all', '--ignored'));
    fs.writeFileSync(path.join(dir, 'leftover.txt'), 'from a test\n');
    fs.appendFileSync(path.join(dir, 'main.txt'), 'edited by a test\n');
    fs.writeFileSync(path.join(dir, 'TASK-4.txt'), 'edited by a test\n'); // in the way of a checkout of an earlier merge
    return seen.length === 1 ? 'fail' : 'pass';
  };
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(), runGate });
  assert.ok(seen.length > 1);
  assert.deepEqual(seen, seen.map(() => ''), 'every gate saw a clean checkout');
  assert.equal(result.failed.length, 1, result.lines.join('\n'));
  assert.equal(project.worktrees(), 1);
});

test('a gate whose record says the checkout was not clean before its tests writes no line and moves nothing', async () => {
  const project = setUp();
  const runGate = async ({ task, commit }) => {
    fs.mkdirSync(project.stateDir, { recursive: true });
    fs.writeFileSync(path.join(project.stateDir, 'checks.json'), JSON.stringify({ [task]: { task, result: 'passed', commit, dirty: true, dirtyAtStart: true } }));
    return 'pass';
  };
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(), runGate });
  assert.equal(result.outcome, 'not-run');
  assert.match(result.lines.join('\n'), /not clean before its tests: nothing recorded/);
  assert.deepEqual([project.head(), project.ledger(), result.pending], [project.base, [], ['TASK-1', 'TASK-2', 'TASK-3']]);
});

// TASK-644 (A4-9): a suite that leaves an untracked file behind made every batch "not clean", while the single form merged
test('files the tests left behind (dirty at the end only) do not stop a batch, as they do not stop the single form', async () => {
  const project = setUp();
  const runGate = async ({ task, commit }) => {
    fs.mkdirSync(project.stateDir, { recursive: true });
    fs.writeFileSync(path.join(project.stateDir, 'checks.json'), JSON.stringify({ [task]: { task, result: 'passed', commit, dirty: true } }));
    return 'pass';
  };
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(), runGate });
  assert.equal(result.outcome, 'merged', result.lines.join('\n'));
  assert.equal(project.ledger().length, 1);
});

test('a task the bisect did not blame loses the failed record of the whole batch; a stop lists the tasks not tried', async () => {
  const project = setUp();
  const stub = gateStub(project, ['TASK-2']);
  // the 4th gate (TASK-3 again, on the new main) gives no result
  const runGate = async (given) => (stub.calls.length === 3 ? 'none' : stub.run(given));
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(), runGate });
  assert.equal(result.outcome, 'not-run', result.lines.join('\n'));
  assert.deepEqual([result.merged, result.failed, result.pending], [['TASK-1'], ['TASK-2'], ['TASK-3']]);
  assert.match(result.lines.at(-1), /^not tried: TASK-3$/);
  const checks = project.checks();
  assert.equal(checks['TASK-3'], undefined, 'TASK-3 was in the failing batch, but not to blame');
  assert.equal(checks['TASK-2'].result, 'failed');
});

// TASK-676 (audit P4-F11): TASK-2's branch is an ancestor of TASK-1's (a stacked branch)
const stacked = () => {
  const project = setUp({ tasks: ['TASK-2'] });
  const { root } = project;
  git(root, 'checkout', '-q', '-b', 'task-1', 'task-2');
  fs.writeFileSync(path.join(root, 'TASK-1.txt'), 'TASK-1\n');
  git(root, 'add', '--', 'TASK-1.txt');
  git(root, 'commit', '-q', '-m', 'TASK-1.txt');
  git(root, 'checkout', '-q', 'main');
  return project;
};

test('a branch an earlier merge of the batch brought in goes with that merge, not "already in the protected branch"', async () => {
  const project = stacked();
  const stub = gateStub(project);
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(['TASK-1', 'TASK-2']), runGate: stub.run });
  assert.deepEqual([result.outcome, result.merged, result.left], ['merged', ['TASK-1', 'TASK-2'], []]);
  assert.deepEqual(stub.calls.map((call) => call.batch), [['TASK-1', 'TASK-2']], 'the gate\'s record names the stacked branch too, so its row shows the gate (TASK-698)');
  assert.equal(project.checks()['TASK-2'].result, 'passed');
  // TASK-2 has no merge commit of its own: the carrier's subject names it, and every reader of merges finds it there
  const subject = 'Merge TASK-1: branch task-1 (with TASK-2)';
  assert.deepEqual(project.subjects(project.base), [subject]);
  assert.deepEqual(closableTaskIds([{ subject, date: '2026-12-30T10:00:00Z' }]).ids, ['2', '1']);
  const rows = claimMerges([{ sha: 'a'.repeat(40), tip: 'b'.repeat(40), subject, date: '2026-12-30T10:00:00Z', backlogId: 'TASK-1', branchId: 'TASK-1' }], [{ id: 'TASK-1' }, { id: 'TASK-2' }]);
  assert.deepEqual(rows.map((row) => row.backlogId), ['TASK-1', 'TASK-2']);
  assert.equal(mergeFacts(project.config, 'TASK-2').merged, true);
  // its branch is still there, at a tip that is no merge's second parent
  const asked = (id, tipMerged) => taskMergeOf({ id, branch: id.toLowerCase(), tip: 'c'.repeat(40), merges: rows, tipMerged });
  assert.equal(asked('TASK-2', true)?.subject, subject);
  assert.equal(asked('TASK-2', false), null, 'a new tip that is not in main is work not merged');
  assert.equal(asked('TASK-3', true), null);
  const server = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'server.js'), 'utf8');
  assert.equal(server.match(/tipMerged: !!branch && isBranchMerged\(branch\)/g)?.length, 2, 'the pipeline row and the task detail say it');
});

test('when that merge fails its gate, the branch inside it is tried again by itself', async () => {
  const project = stacked();
  const out = [];
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(['TASK-1', 'TASK-2']), runGate: gateStub(project, ['TASK-1']).run, onOut: (task) => out.push(task) });
  assert.deepEqual([result.failed, result.merged, result.left, result.pending], [['TASK-1'], ['TASK-2'], [], []]);
  assert.deepEqual(out, ['TASK-1'], 'the failing task is said out of the run at once, the one inside it is not');
  assert.deepEqual(project.subjects(project.base), ['Merge TASK-2: branch task-2']);
});
