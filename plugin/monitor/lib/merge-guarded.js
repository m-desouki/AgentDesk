// `merge TASK-n <branch>`: moves a protected branch only to a merge commit that passed the full gate.
//   1. the merge is built in a temporary worktree, so the main checkout and its branch are untouched while the tests run
//   2. the gate (verify.js, full lane) runs on that commit
//   3. its result is one line in <state>/gate-ledger.jsonl: { commit, tree, task, result: 'pass' | 'fail', at }, and the same line in
//      <git common dir>/agentdesk/gate-ledger.jsonl, the one the git guard reads (no checkout writes there)
//   4. on a pass the protected branch moves to that very commit, with `git merge --ff-only`
// The branch that moves is the one the main checkout is on; it must be in "protectedBranches" of .claude/monitor.json (default ["main"]).
// When a HEAD or the protected branch moved during the gate, nobody knows what the result stands for: no line, no move.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { isBranchName, protectedBranchesIn } = require('./branch-name');
const { cliCommand, shownPath } = require('./cli-command');
const { staleHookWarning } = require('./guard-install');
const { NO_DEBUGGER } = require('./no-debugger');
const { inQuotes } = require('./plain-name');
const { readPlainFile } = require('./project-file');
const { appendLine } = require('./safe-write');
const { endOnRefusal, readStateJsonOr } = require('./state-file');
const { ownedReason } = require('./merge-owner');
const mergeStop = require('./merge-stop');

const LEDGER = 'gate-ledger.jsonl';
const TASK_ID = /^TASK-\d+(?:\.\d+)*$/i;
const VERIFY = path.join(__dirname, '..', 'verify.js');

// A reason to stop before anything ran. usage: the arguments or the config are wrong (exit 2).
class MergeRefused extends Error {
  constructor(message, { usage = false } = {}) { super(message); this.usage = usage; }
}

// No variable of the caller (a git hook sets some) may point git, or the gate's own git calls, at another repository.
const REPO_VARIABLES = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_NAMESPACE', 'GIT_PREFIX'];
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !REPO_VARIABLES.includes(name)));
const git = (cwd, args) => execFileSync('git', args, { cwd, env: cleanEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024, windowsHide: true }).trim();
const orEmpty = (read) => { try { return read(); } catch { return ''; } };
const whyOf = (error) => inQuotes([error.stdout, error.stderr].map((text) => String(text || '').trim()).filter(Boolean).join(' ') || error.message, 400);

const commitOf = (cwd, ref) => orEmpty(() => git(cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]));
const currentBranch = (cwd) => orEmpty(() => git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']));

const protectedBranchesOf = (config) => {
  const raw = JSON.parse(readPlainFile(config.file));
  try { return protectedBranchesIn(raw); }
  catch (error) { throw new MergeRefused(`${shownPath(config.file)}: ${error.message}`, { usage: true }); }
};

// The gate exits 1 for a failed run and also for one that never ran (a busy lock, no node_modules). Only its record tells them apart, and
// only a record that names this commit is about this run.
const failedOn = (config, task, commit) => {
  const record = readStateJsonOr(path.join(config.stateDir, 'checks.json'), {})[task];
  return Boolean(record && record.result === 'failed' && record.commit && commit.startsWith(record.commit) && !/^not run/.test(record.note || ''));
};

// Runs the project's gate on the checkout `dir` -> 'pass' | 'fail' | 'none' (it did not run, or somebody stopped it).
// Always the full lane: a TASK-n gate would take the fast one where the project has it.
// batch: the tasks of `merge TASK-a:branch-a TASK-b:branch-b` whose merges the commit holds (lib/merge-batch.js); the gate's log and record name them.
// noTally: the gate is the remote gate's recheck, which counts the whole gate once itself (lib/gate-tally.js)
const runFullGate = ({ config, task, dir, commit, batch = [], noTally = false, stdio = 'inherit' }) => new Promise((resolve) => {
  const env = { ...cleanEnv(), AGENTDESK_GATE_LANE: 'full', AGENTDESK_GATE_MERGE: '1', ...(batch.length ? { AGENTDESK_GATE_BATCH: batch.join(',') } : {}), ...(noTally ? { AGENTDESK_GATE_NO_TALLY: '1' } : {}) };
  const child = spawn(process.execPath, [...NO_DEBUGGER, VERIFY, task, dir], { env, stdio, windowsHide: true });
  // a stop goes to the gate, which ends its tests; this process lives on to remove its worktree (lib/merge-stop.js)
  const release = mergeStop.forward(child);
  const settle = (result) => { release(); resolve(result); };
  child.on('error', () => settle('none'));
  child.on('close', (status) => settle(status === 0 ? 'pass' : status === 1 && failedOn(config, task, commit) ? 'fail' : 'none'));
});

// The gate `merge` runs when no test passes its own: the remote one (lib/remote-gate.js) only when gate.remote.enabled is a real true.
const gateFor = (config) => (config.gate?.remote?.enabled === true ? (run) => require('./remote-gate').runRemoteGate(run) : runFullGate);
// A runGate gives 'pass' | 'fail' | 'none', or { result, record } with more fields for the ledger line (the remote gate's runner, nonce...).
const gateOutcome = (given) => (given && typeof given === 'object' ? { result: given.result, extra: given.record || {} } : { result: given, extra: {} });

// What must stay as it is while the gate runs. The reflog too: a HEAD that moved and came back is a move.
const positions = (repo, dir, target) => JSON.stringify([
  commitOf(dir, 'HEAD'), orEmpty(() => git(dir, ['reflog', 'show', '--format=%H', 'HEAD'])),
  currentBranch(repo), commitOf(repo, `refs/heads/${target}`),
]);

// The worktree is this process's own: --force for what the tests left in it, a second one because it is locked.
const removeWorktree = (repo, parent, dir) => {
  try {
    if (fs.existsSync(dir)) git(repo, ['worktree', 'remove', '--force', '--force', '--', dir]);
    fs.rmSync(parent, { recursive: true, force: true });
  } catch (error) { console.error(`merge: the temporary worktree ${shownPath(dir)} could not be removed: ${whyOf(error)}`); }
};

// A temporary worktree of this process: <tmp>/agentdesk-merge-XXXX/tree, locked with a reason that names this process
// (lib/merge-owner.js), and removed by a stop that comes while no gate runs (lib/merge-stop.js). -> { dir, done() }: done removes it.
// add(dir, reason) makes the worktree; it may throw, and the folder is still removed by done().
const tempWorktree = (repo, reason, add) => {
  const parent = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'agentdesk-merge-'));
  const dir = path.join(parent, 'tree');
  const forget = mergeStop.onStop(() => removeWorktree(repo, parent, dir));
  const done = () => { forget(); removeWorktree(repo, parent, dir); };
  return { dir, done, make: () => add(dir, ownedReason(reason)) };
};

// The last step of a merge: the protected branch moves to `commit`, only when the main checkout is still on it and it still points at
// `base` (both read again right before: the owner may have switched branch since the gate ended). -> '' or why it did not move.
const fastForward = (repo, target, base, commit) => {
  const now = currentBranch(repo);
  if (now !== target) return `the main checkout is now on ${now ? inQuotes(now) : 'no branch'}, not ${target}`;
  if (commitOf(repo, `refs/heads/${target}`) !== base) return `${target} moved since the gate began`;
  try { git(repo, ['merge', '-q', '--ff-only', commit]); } catch (error) { return whyOf(error); }
  const moved = commitOf(repo, `refs/heads/${target}`);
  if (moved !== commit) return `${target} is at ${moved.slice(0, 12) || 'no commit'} after git merge, not at ${commit.slice(0, 12)} (the main checkout is on ${inQuotes(currentBranch(repo) || 'no branch')})`;
  return '';
};

// A gate whose checkout had files of its own before the tests began did not test `commit` alone: its record says dirtyAtStart (verify.js).
// Files the tests left behind (dirty at the end only) say nothing about what was tested. One rule for the single and the batch form.
const dirtyBeforeRun = (config, task, commit) => {
  const record = readStateJsonOr(path.join(config.stateDir, 'checks.json'), {})[task];
  return Boolean(record && record.dirtyAtStart && record.commit && commit.startsWith(record.commit));
};

// -> { outcome, line, commit }. outcome: 'merged' | 'failed' | 'not-run' | 'moved' (during the gate) | 'not-moved' (passed, but git refused
// the last step). Throws MergeRefused before a gate ran. runGate: for tests, the same shape as runFullGate.
const mergeGuarded = (options) => mergeStop.guard(() => mergeOnce(options));
const mergeOnce = async ({ config, task: givenTask, branch, runGate = gateFor(config) }) => {
  if (!TASK_ID.test(givenTask || '')) throw new MergeRefused('the task must be written as TASK-n', { usage: true });
  if (!isBranchName(branch)) throw new MergeRefused('the branch must be the name of a git branch', { usage: true });
  const task = givenTask.toUpperCase();
  const { repo } = config;
  const branches = protectedBranchesOf(config);
  const target = currentBranch(repo);
  if (!branches.includes(target)) throw new MergeRefused(`the main checkout is on ${target ? inQuotes(target) : 'no branch'}, not on a protected branch (${branches.join(', ')}; "protectedBranches" in monitor.json)`);
  if (branches.includes(branch)) throw new MergeRefused(`${branch} is itself a protected branch`);
  const base = commitOf(repo, `refs/heads/${target}`);
  const tip = commitOf(repo, `refs/heads/${branch}`);
  if (!base || !tip) throw new MergeRefused(`there is no commit on the branch ${base ? branch : target}`);

  const temp = tempWorktree(repo, 'a merge is tested here', (dir, reason) => git(repo, ['worktree', 'add', '-q', '--lock', '--reason', reason, '--detach', '--', dir, base]));
  const { dir } = temp;
  try {
    const message = `Merge ${task}: branch ${branch}`; // "Merge TASK-n" is what lib/merged-tasks.js reads
    try {
      temp.make();
      git(dir, ['merge', '-q', '--no-ff', '--no-edit', '-m', message, tip]);
    } catch (error) { throw new MergeRefused(`the merge of ${branch} into ${target} could not be built: ${whyOf(error)}`); }
    const commit = commitOf(dir, 'HEAD');
    if (!commit || commit === base) throw new MergeRefused(`${target} already holds everything on ${branch}`);
    const tree = git(dir, ['rev-parse', '--verify', 'HEAD^{tree}']);
    const short = commit.slice(0, 12);

    const before = positions(repo, dir, target);
    const { result, extra } = gateOutcome(await runGate({ config, task, dir, commit }));
    if (positions(repo, dir, target) !== before) return { outcome: 'moved', commit, line: `a HEAD or ${target} moved during the gate: nothing recorded, ${target} not moved by this command; run it again` };
    if (!['pass', 'fail'].includes(result)) return { outcome: 'not-run', commit, line: `the gate gave no result: nothing recorded, ${target} not moved` };
    if (dirtyBeforeRun(config, task, commit)) return { outcome: 'not-run', commit, line: `the gate ran on a checkout that was not clean before its tests: nothing recorded, ${target} not moved` };
    const entry = { ...extra, commit, tree, task, result, at: new Date().toISOString() };
    appendLine(path.join(config.stateDir, LEDGER), entry);
    appendLine(guardLedgerOf(repo), entry);
    if (result === 'fail') return { outcome: 'failed', commit, line: `the gate failed on ${short}: ${target} not moved` };
    const refused = fastForward(repo, target, base, commit);
    if (refused) return { outcome: 'not-moved', commit, line: `the gate passed on ${short}, but git did not move ${target}: ${refused}` };
    return { outcome: 'merged', commit, line: `${target} is now at ${short}, which passed the full gate${extra.lane === 'remote' ? ` on ${extra.runner}` : ''}` };
  } finally { temp.done(); }
};

// The ledger the git guard reads: in the git folder, where git never writes the files of a commit.
const guardLedgerOf = (repo) => path.join(path.resolve(repo, git(repo, ['rev-parse', '--git-common-dir'])), 'agentdesk', LEDGER);

// A gate must be able to stop its tests, and where it cannot (Windows: stopRefusal in lib/platform/windows.js) no gate runs, local or
// remote (verify.js refuses the local one; this refuses gate.remote and a batch too). The auto-gate's merge comes through here as well.
const mergeRefusal = () => { const why = require('./platform').stopRefusal(); return why ? `not started: ${why}, and a gate must be able to stop its tests` : ''; };

// Exit codes: 0 merged, 1 not merged, 2 wrong arguments or config.
const main = async () => {
  endOnRefusal('merge');
  if (mergeRefusal()) { console.error(`merge: ${mergeRefusal()}`); process.exitCode = 1; return; }
  const args = process.argv.slice(2);
  if (args.length && args.every((arg) => arg.includes(':'))) { await require('./merge-batch').main(args); return; }
  if (args.length !== 2 || !TASK_ID.test(args[0]) || !isBranchName(args[1])) { console.error(`usage: ${cliCommand('merge TASK-n <branch>')}, or several in one gate: ${cliCommand('merge TASK-a:<branch-a> TASK-b:<branch-b> ...')}`); process.exit(2); }
  const config = require('./config').loadConfigOrExit('merge');
  const stale = staleHookWarning(config);
  if (stale) console.error(stale);
  try {
    const { outcome, line } = await mergeGuarded({ config, task: args[0], branch: args[1] });
    (outcome === 'merged' ? console.log : console.error)(`merge: ${line}`);
    process.exitCode = outcome === 'merged' ? 0 : 1;
  } catch (error) {
    if (!(error instanceof MergeRefused)) throw error;
    console.error(`merge: ${error.message}`);
    process.exitCode = error.usage ? 2 : 1;
  }
};

module.exports = {
  LEDGER, TASK_ID, MergeRefused, guardLedgerOf, mergeGuarded, mergeRefusal, protectedBranchesOf,
  // for lib/merge-batch.js
  git, commitOf, currentBranch, positions, removeWorktree, tempWorktree, fastForward, dirtyBeforeRun, runFullGate, whyOf, gateFor, gateOutcome,
};
if (require.main === module) main();
