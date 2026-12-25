// What became of the work of the ended runs on Console credit (lib/credit-fate.js), what the record keeps of them (credit-spend.js), and
// what the service says and counts (credit-service.js). Stand-ins for claude and the key store, a made-up key, real git.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, waitFor, tmpDir, git, sleep, readsAttrSource } = require('./helpers');
const { makeTools } = require('./support/credit-tools');
const { createConsoleKey } = require('../plugin/monitor/lib/console-key');
const { createCreditService } = require('../plugin/monitor/lib/credit-service');
const { createFates, madeOn } = require('../plugin/monitor/lib/credit-fate');
const { safeArgs } = require('../plugin/monitor/lib/credit-folder');
const spend = require('../plugin/monitor/lib/credit-spend');

const KEY = `sk-ant-api03-${'Fake_Key-0123456789abcdef'.repeat(3)}`;
const homeEnv = () => ({ AGENTDESK_HOME: path.join(tmpDir('credit-home-'), 'desk') });
const BRANCH = 'credit/task-7-ab12cd34';

// A project with one ended run: its folder holds one new file that nobody has committed.
const withResult = ({ files = ['new file.txt'], ...more } = {}) => {
  const project = makeProject({ withGit: true });
  const at = (...args) => git(project.root, ...args);
  const worktree = path.join(project.root, 'worktrees', 'credit-TASK-7-ab12cd34');
  const base = at('rev-parse', 'main').trim();
  at('worktree', 'add', '-q', '-b', BRANCH, worktree, 'main');
  for (const file of files) fs.writeFileSync(path.join(worktree, file), 'work\n');
  const run = { id: 'ab12cd34', branch: BRANCH, worktree, base, tip: '', files, isTampered: false, ...more };
  const clock = { now: 0 };
  const fates = createFates({ repo: project.root, base: 'main', now: () => clock.now });
  const look = async (change = {}) => { Object.assign(run, change); const found = (await fates.look([run])).get(run.id); if (found) Object.assign(run, { tip: found.tip || run.tip, fate: found.fate || run.fate }); return found && [found.fate, found.isMerged]; };
  const commit = (dir = worktree) => { git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'The work'); return git(dir, 'rev-parse', 'HEAD').trim(); };
  const mainMoves = (file) => { fs.writeFileSync(path.join(project.root, file), 'x\n'); at('add', '--', file); at('commit', '-q', '-m', 'Other work'); };
  const remove = () => at('worktree', 'remove', '--force', worktree);
  return { project, at, worktree, base, run, clock, look, commit, mainMoves, remove };
};

test('merged: a commit made on the branch is in main; while the folder is there, only when nothing else is in it', async () => {
  const { at, worktree, run, look, commit, remove } = withResult();
  assert.deepEqual(await look(), ['', false], 'nobody looked at it yet');
  const made = commit();
  assert.deepEqual([await look(), run.tip], [['', false], made], 'committed, not merged');
  at('merge', '-q', '--no-ff', '-m', 'Merge it', BRANCH);
  assert.deepEqual(await look(), ['', true]);
  fs.writeFileSync(path.join(worktree, 'more.txt'), 'more');
  assert.deepEqual(await look(), ['', false], 'work that is not committed waits');
  fs.rmSync(path.join(worktree, 'more.txt'));
  fs.writeFileSync(path.join(worktree, '.gitignore'), 'hidden\n'); commit();
  assert.deepEqual(await look(), ['', false], 'a commit that is not in main waits');
  at('merge', '-q', '--no-ff', '-m', 'Merge the rest', BRANCH);
  fs.writeFileSync(path.join(worktree, 'hidden'), 'x');
  assert.deepEqual(await look(), ['', false], 'an ignored file waits too');
  remove(); at('branch', '-D', BRANCH);
  assert.deepEqual(await look(), ['merged', false], 'the noted commit proves it without the branch');
});

test('a branch that was only moved up to main is not merged work', async () => {
  const { worktree, look, mainMoves, remove, run } = withResult();
  mainMoves('other.txt');
  git(worktree, 'merge', '-q', '--ff-only', 'main');
  assert.deepEqual([await look(), run.tip], [['', false], '']);
  remove();
  assert.deepEqual(await look(), ['removed', false]);
});

test('removed without merging: only while nothing in main touched its files; a squash and a copy say no more than reviewed', async () => {
  const gone = withResult();
  gone.mainMoves('other.txt'); gone.remove(); gone.at('branch', '-D', BRANCH);
  assert.deepEqual(await gone.look(), ['removed', false]);
  gone.mainMoves('new file.txt');
  assert.deepEqual(await gone.look(), ['reviewed', false], 'a copy that reached main a moment later');

  const late = withResult();
  late.remove(); assert.deepEqual(await late.look(), ['removed', false]);
  late.clock.now = 11 * 60 * 1000; late.mainMoves('new file.txt');
  assert.deepEqual([await late.look(), late.run.fate], [undefined, 'removed'], 'much later it is somebody else\'s work');

  const squashed = withResult();
  squashed.commit(); await squashed.look();
  squashed.at('merge', '-q', '--squash', BRANCH); squashed.at('commit', '-q', '-m', 'Squashed');
  squashed.remove();
  assert.deepEqual(await squashed.look(), ['', false], 'its branch is there: it can still be merged');
  squashed.at('branch', '-D', BRANCH);
  assert.deepEqual(await squashed.look(), ['', false]);

  const unknown = withResult();
  unknown.mainMoves('other.txt'); unknown.remove();
  assert.deepEqual(await unknown.look({ files: null }), ['reviewed', false], 'after a restart the files are not known');
});

test('git is asked nothing about a run that is settled or began at an unknown commit, and starts no program of the project\'s settings', async () => {
  const { project, at, worktree, run, look, commit } = withResult();
  const trace = path.join(tmpDir(), 'ran'); const program = path.join(tmpDir(), 'program');
  fs.writeFileSync(program, `#!/bin/sh\necho ran >> '${trace}'\nexit 1\n`, { mode: 0o755 });
  commit(); at('merge', '-q', '--no-ff', '-m', 'Merge it', BRANCH);
  for (const [name, value] of [['core.fsmonitor', program], ['gpg.program', program], ['log.showSignature', 'true'], ['core.pager', program], ['core.hooksPath', path.dirname(program)]]) at('config', name, value);
  assert.deepEqual([await look(), fs.existsSync(trace)], [['', true], false]);
  // a folder whose .git leads elsewhere is not entered
  const elsewhere = makeProject({ withGit: true });
  const pointer = path.join(worktree, '.git'); const right = fs.readFileSync(pointer, 'utf8');
  fs.writeFileSync(pointer, `gitdir: ${path.join(elsewhere.root, '.git')}\n`);
  assert.deepEqual(await look(), ['', false]);
  fs.writeFileSync(pointer, right);
  assert.deepEqual([await look({ isTampered: true }), await look({ isTampered: false })], [['', false], ['', true]]);
  assert.equal(await look({ base: '' }), undefined);
  assert.equal(await look({ base: run.tip, fate: 'reviewed' }), undefined);
  assert.equal((await createFates({ repo: tmpDir(), base: 'main' }).look([{ ...run, fate: '' }])).size, 0, 'no answer of git, no fate');
  assert.ok(project.root);
});

test('which commit was made on a branch: its newest own one, not one it was moved to', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((letter) => letter.repeat(40));
  const log = (...entries) => entries.map(([sha, action]) => `${sha}\x1f${action}`).join('\n');
  assert.deepEqual([
    madeOn(log([c, 'merge main: Fast-forward'], [b, 'commit (amend): x'], [a, 'commit: x'])), madeOn(log([c, 'reset: moving to main'], [a, 'branch: Created from main'])),
    madeOn(log([c, `rebase (finish): refs/heads/x onto ${b}`], [a, 'commit: x'])), madeOn(log([c, `rebase (finish): refs/heads/x onto ${c}`])), madeOn(''),
  ], [b, '', c, '', '']);
});

test('the record: what is known of a run later is kept, and a broken piece of it changes neither the money nor the record', () => {
  const env = homeEnv(); const root = tmpDir(); const start = Date.now() - 60000;
  spend.changeCredit(root, { enabled: true }, env);
  spend.reserve(root, { id: 'a', task: 'TASK-1', model: 'sonnet', reserveUsd: 1, agreedUsd: 100 }, env, start);
  spend.note(root, 'a', { base: 'a'.repeat(40) }, env);
  spend.settle(root, 'a', { spentUsd: 0.25, basis: 'reported', outcome: 'done', files: 2 }, env, start + 42000);
  spend.note(root, 'a', { tip: 'b'.repeat(40), fate: 'merged' }, env);
  const facts = () => { const { problem, spentUsd, runs: [run] } = spend.readCredit(root, env); return [problem, spentUsd, run.endedAt, run.files, run.base?.[0], run.tip?.[0], run.fate]; };
  assert.deepEqual(facts(), [undefined, 0.25, new Date(start + 42000).toISOString(), 2, 'a', 'b', 'merged']);
  for (const bad of [{}, { fate: 'x' }, { tip: '--output=x' }, { spentUsd: 0 }]) assert.throws(() => spend.note(root, 'a', bad, env), TypeError);
  const file = spend.creditFile(root, env); const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  const { endedAt, files, base, tip, fate, ...old } = record.runs[0];
  for (const broken of [{}, { endedAt: 'soon', files: -1, base: '--all', tip: 7, fate: 'lost' }, { endedAt: new Date(start - 1).toISOString(), files: '2', base: null, tip: {}, fate: ['merged'] }]) {
    fs.writeFileSync(file, JSON.stringify({ ...record, runs: [{ ...old, ...broken }] }));
    assert.deepEqual(facts(), [undefined, 0.25, undefined, undefined, undefined, undefined, undefined]);
  }
});

const newService = (t, { project = makeProject({ withGit: true }), env = homeEnv(), plan = 'done', tasks = ['TASK-1'], ...options } = {}) => {
  const tools = makeTools(tmpDir()); const now = { FAKE_PLAN: plan };
  const consoleKey = createConsoleKey({ root: project.root, env, platform: 'darwin', programs: tools.mac });
  const service = createCreditService({ root: project.root, repo: project.root, stateDir: project.stateDir, worktreesDir: path.join(project.root, 'worktrees'), base: 'main', language: 'en', env, consoleKey, claude: tools.claude, extraEnv: now, lookMs: 50, reach: async () => 'yes',
    work: () => ({ parallel: false, agents: 2, paused: false }), findTasks: async () => ({ fit: [...tasks], unlabelled: 0, builds: tasks.length }),
    readTask: async (id) => ({ id, title: `Fix ${id}`, description: 'x', acceptanceCriteria: [], status: 'To Do', labels: ['credit-ok'] }), post: () => {}, ...options });
  t.after(() => service.close());
  const turnOn = async () => { await consoleKey.save(KEY); assert.equal((await service.handle('setting', { enabled: true }, { hasCookie: true }))[0], 200); };
  const reviews = async () => (await service.state()).runs.map((run) => [run.task, run.review]);
  const until = (review) => waitFor(async () => (await service.state()).runs[0]?.review === review, { what: `the review '${review}'` });
  return { project, env, tools, service, turnOn, reviews, until, tasks, now };
};

test('the service: a merged result holds no new run back, says so after a restart too, and its folder is no more in the answer once it is gone', async (t) => {
  const { project, env, service, turnOn, until, tasks } = newService(t);
  await turnOn(); await until('waits');
  const [run] = (await service.state()).runs;
  assert.deepEqual([run.files, Date.parse(run.endedAt) >= Date.parse(run.at), (await service.state()).results, service.beside().left.length], [1, true, 1, 1]);
  assert.equal(run.paths, undefined, 'the raw names stay in the server');
  git(run.worktree, 'commit', '-q', '--allow-empty', '-m', 'More work'); // on top of ours
  await waitFor(() => spend.readCredit(project.root, env).runs[0].tip === git(run.worktree, 'rev-parse', 'HEAD').trim(), { what: 'the noted commit' });
  git(project.root, 'merge', '-q', '--no-ff', '-m', 'Merge it', run.branch);
  await until('merged');
  assert.deepEqual([(await service.state()).results, service.beside().left.length, fs.existsSync(run.worktree)], [0, 0, true]);
  git(project.root, 'worktree', 'remove', '--force', run.worktree); git(project.root, 'branch', '-D', run.branch);
  await waitFor(() => spend.readCredit(project.root, env).runs[0].fate === 'merged', { what: 'the noted fate' });
  const { worktree, branch, review } = (await service.state()).runs[0];
  assert.deepEqual([worktree, branch, review], [undefined, undefined, 'merged']);
  service.close();
  const next = newService(t, { project, env, tasks });
  assert.deepEqual(await next.reviews(), [['TASK-1', 'merged']]);
});

test('the service: nothing changed, an old run, and a record that is broken', async (t) => {
  const { project, env, service, turnOn, until } = newService(t, { plan: 'nothing' });
  await turnOn(); await until('unchanged');
  service.close();
  const file = spend.creditFile(project.root, env); const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  const { endedAt, files, base, ...old } = record.runs[0];
  fs.writeFileSync(file, JSON.stringify({ ...record, runs: [{ ...old, task: 7 }, { ...old, id: 'b', base, endedAt }, old] }));
  const next = newService(t, { project, env, tasks: [] });
  await sleep(300);
  assert.deepEqual(await next.reviews(), [['TASK-1', undefined], ['TASK-1', 'reviewed'], ['7', undefined]], 'only what is known is said');
  assert.equal((await next.service.state()).spentUsd, 0.09);
});

test('a page poll asks git nothing, and a server that only shows recorded state writes nothing', async (t) => {
  const { project, env, service, turnOn, until } = newService(t);
  await turnOn(); await until('waits');
  service.close();
  await service.settled(); // a look that had begun still calls git, which it would find in the PATH set below
  const bin = tmpDir(); const calls = path.join(bin, 'calls');
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho "$*" >> '${calls}'\nexit 1\n`, { mode: 0o755 });
  const before = process.env.PATH; t.after(() => { process.env.PATH = before; });
  const file = spend.creditFile(project.root, env); const written = fs.readFileSync(file, 'utf8');
  process.env.PATH = `${bin}:${before}`;
  const watcher = newService(t, { project, env, isReadOnly: true });
  for (let i = 0; i < 20; i += 1) assert.deepEqual(await watcher.reviews(), [['TASK-1', 'waits']]);
  await sleep(300);
  assert.deepEqual([fs.existsSync(calls), fs.readFileSync(file, 'utf8') === written], [false, true]);
  const slow = newService(t, { project, env, tasks: [], lookMs: 60000 });
  await waitFor(() => fs.existsSync(calls), { what: 'the one look at the start' });
  await slow.service.settled(); const asked = fs.readFileSync(calls, 'utf8');
  for (let i = 0; i < 20; i += 1) await slow.service.state();
  assert.equal(fs.readFileSync(calls, 'utf8'), asked);
});

test('git asked about the folder of a run does not go into a repository that lies in the place of a submodule', () => {
  const { worktree, project } = withResult({ files: [] }); const ran = path.join(tmpDir(), 'ran');
  git(worktree, 'update-index', '--add', '--cacheinfo', `160000,${git(worktree, 'rev-parse', 'HEAD').trim()},sub`); git(worktree, 'commit', '-q', '-m', 'A submodule');
  const sub = path.join(worktree, 'sub'); fs.mkdirSync(sub, { recursive: true }); git(sub, 'init', '-q'); fs.writeFileSync(path.join(sub, 'a.txt'), 'a\n'); fs.writeFileSync(path.join(sub, '.gitattributes'), '* filter=own\n');
  git(sub, 'add', '-A'); git(sub, 'commit', '-q', '-m', 'x'); git(sub, 'config', 'filter.own.clean', `touch '${ran}'; cat`); fs.writeFileSync(path.join(sub, 'a.txt'), 'b\n');
  const common = path.join(project.root, '.git'); const args = safeArgs(worktree, common, ['status', '--porcelain']);
  if (readsAttrSource) {
    git(worktree, ...args); assert.equal(fs.existsSync(ran), false);
    git(worktree, ...args.filter((arg) => !arg.startsWith('--ignore-submodules'))); assert.equal(fs.existsSync(ran), true, 'the trap is real');
  } else {
    assert.throws(() => git(worktree, ...args), /attr-source/, 'an older git gives no answer');
    assert.equal(fs.existsSync(ran), false);
  }
  assert.deepEqual(safeArgs(project.root, common, ['status']), ['status'], 'any other folder is asked as before');
  assert.deepEqual([safeArgs(worktree, '', ['status']), safeArgs(worktree, sub, ['status'])], [null, null]);
});

test('a relative gitdir pointer is read against the run\'s folder, as git reads it, not against the folder the server runs in', (t) => {
  const root = tmpDir(); const app = path.join(root, 'app'); const worktree = path.join(root, 'worktrees', 'credit-TASK-7-ab12cd34');
  fs.mkdirSync(app); git(app, 'init', '-q', '-b', 'main'); git(app, 'commit', '-q', '--allow-empty', '-m', 'first'); git(app, 'worktree', 'add', '-q', '-b', BRANCH, worktree);
  const common = path.join(app, '.git'); const point = (to) => fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${to}\n`);
  const from = process.cwd(); t.after(() => process.chdir(from)); process.chdir(root);
  point(`app/.git/worktrees/${path.basename(worktree)}`); // from here it names the real folder; git looks for it inside the run's folder
  assert.equal(safeArgs(worktree, common, ['status']), null);
  point(`../../app/.git/worktrees/${path.basename(worktree)}`);
  assert.notEqual(safeArgs(worktree, common, ['status']), null, 'a relative pointer that git follows to this repository');
});
