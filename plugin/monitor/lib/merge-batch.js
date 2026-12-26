// `merge TASK-a:branch-a TASK-b:branch-b ...`: several reviewed branches in ONE full gate (decision-225). The single form, `merge TASK-n
// <branch>`, is lib/merge-guarded.js and stays as it is; this file uses its pieces.
//   1. in a temporary worktree, on the protected branch's commit, each branch is merged in the order given: one merge commit per task,
//      "Merge TASK-n: branch <branch>" (what lib/merged-tasks.js reads). A branch that conflicts is left out (the merge is aborted) and
//      named; the others go on. A branch the protected branch already holds is left out too.
//   2. the full gate runs once, on the last merge commit. Its gate id is the last task of the batch; AGENTDESK_GATE_BATCH names all of
//      them, so the gate's log and its checks.json record say which tasks the run was for.
//   3. a pass: the protected branch moves there (`git merge --ff-only`). A fail: bisect. The merge commits are a chain, so each prefix
//      of the batch is a commit; the gate runs on the middle one until the longest passing prefix and the first task after it are known.
//      The protected branch moves to that prefix (when it is not empty), the task after it is reported as failing, and the tasks after
//      that one are tried again as a new batch on the protected branch's new commit (they are not known to be good or bad).
// Every gate run is one line in both ledgers (as lib/merge-guarded.js writes it, plus "batch"), so the git guard sees a pass for the very
// commit the branch moves to. When the branch moves, each task in the passing prefix gets the checks.json record of the gate that passed
// it (a record of a gate that runs for that task right now is left alone). A HEAD or the protected branch that moved during a gate, a
// gate without a result, or a move git refused: everything stops there; what already moved stays.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isBranchName } = require('./branch-name');
const { cliCommand } = require('./cli-command');
const { staleHookWarning } = require('./guard-install');
const { inQuotes } = require('./plain-name');
const { appendLine, updateJson } = require('./safe-write');
const {
  LEDGER, TASK_ID, MergeRefused, guardLedgerOf, protectedBranchesOf, git, commitOf, currentBranch, positions, removeWorktree, runFullGate, whyOf,
} = require('./merge-guarded');

// "TASK-n:branch" -> { task, branch }, or null. A branch name may hold no ':' (git refuses it), so the first one splits.
const pairOf = (arg) => {
  const at = String(arg || '').indexOf(':');
  const task = arg.slice(0, at), branch = arg.slice(at + 1);
  return at > 0 && TASK_ID.test(task) && isBranchName(branch) ? { task: task.toUpperCase(), branch } : null;
};

// Checks before anything is built -> the target branch. Throws MergeRefused.
const checkBatch = ({ config, pairs }) => {
  if (!pairs.length) throw new MergeRefused('no TASK-n:<branch> given', { usage: true });
  const seen = new Set();
  for (const { task } of pairs) {
    if (seen.has(task)) throw new MergeRefused(`${task} is named twice`, { usage: true });
    seen.add(task);
  }
  const branches = protectedBranchesOf(config);
  const target = currentBranch(config.repo);
  if (!branches.includes(target)) throw new MergeRefused(`the main checkout is on ${target ? inQuotes(target) : 'no branch'}, not on a protected branch (${branches.join(', ')}; "protectedBranches" in monitor.json)`);
  const own = pairs.find(({ branch }) => branches.includes(branch));
  if (own) throw new MergeRefused(`${own.branch} is itself a protected branch`);
  const missing = pairs.find(({ branch }) => !commitOf(config.repo, `refs/heads/${branch}`));
  if (missing) throw new MergeRefused(`there is no commit on the branch ${missing.branch}`);
  if (!commitOf(config.repo, `refs/heads/${target}`)) throw new MergeRefused(`there is no commit on the branch ${target}`);
  return target;
};

// Merges each pair onto HEAD of `dir` -> { steps: [{ task, branch, commit }], left: [{ task, branch, why }] }.
const buildChain = (dir, pairs, repo) => {
  const steps = [], left = [];
  for (const { task, branch } of pairs) {
    const before = commitOf(dir, 'HEAD');
    try { git(dir, ['merge', '-q', '--no-ff', '--no-edit', '-m', `Merge ${task}: branch ${branch}`, commitOf(repo, `refs/heads/${branch}`)]); }
    catch (error) {
      try { git(dir, ['merge', '--abort']); } catch { git(dir, ['reset', '-q', '--hard', before]); }
      left.push({ task, branch, why: `conflict: ${whyOf(error)}` });
      continue;
    }
    const commit = commitOf(dir, 'HEAD');
    if (commit === before) left.push({ task, branch, why: 'already in the protected branch' });
    else steps.push({ task, branch, commit });
  }
  return { steps, left };
};

// The checks.json record of the gate that passed `gated` becomes the record of each task in `tasks` too.
const shareRecord = (config, gated, tasks, commit) => {
  const file = path.join(config.stateDir, 'checks.json');
  if (!fs.existsSync(file)) return;
  updateJson(file, (checks) => {
    const record = checks[gated];
    if (!record || record.result !== 'passed' || !record.commit || !commit.startsWith(record.commit)) return;
    for (const task of tasks) {
      if (task === gated || (checks[task] && checks[task].result === 'running')) continue;
      checks[task] = { ...record, task, batchGate: gated };
    }
  });
};

// -> { outcome: 'merged' | 'partly' | 'none' | 'moved' | 'not-run' | 'not-moved', merged: [task], failed: [task], left: [{ task, branch, why }],
//      gates: n, lines: [text] }. Throws MergeRefused before anything was built. runGate: as in lib/merge-guarded.js (tests pass a stub).
const mergeBatch = async ({ config, pairs, runGate = runFullGate }) => {
  const target = checkBatch({ config, pairs });
  const { repo } = config;
  const report = { merged: [], failed: [], left: [], gates: 0, lines: [] };
  const end = (outcome, line) => {
    if (line) report.lines.push(line);
    const all = report.failed.length + report.left.length === 0;
    return { ...report, outcome: outcome || (all ? 'merged' : report.merged.length ? 'partly' : 'none') };
  };
  let queue = pairs;
  while (queue.length) {
    const parent = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'agentdesk-merge-'));
    const dir = path.join(parent, 'tree');
    try {
      const base = commitOf(repo, `refs/heads/${target}`);
      try { git(repo, ['worktree', 'add', '-q', '--lock', '--reason', 'a batch of merges is tested here', '--detach', '--', dir, base]); }
      catch (error) { return end('not-run', `the temporary worktree could not be made: ${whyOf(error)}`); }
      const { steps, left } = buildChain(dir, queue, repo);
      report.left.push(...left);
      for (const { task, why } of left) report.lines.push(`${task} left out: ${why}`);
      if (!steps.length) break;

      // gate on the first k merges -> 'pass' | 'fail', or { stop } when nothing can be said
      const gateOn = async (k) => {
        const { task, commit } = steps[k - 1];
        const batch = steps.slice(0, k).map((step) => step.task);
        git(dir, ['checkout', '-q', '--detach', commit]);
        const before = positions(repo, dir, target);
        report.gates += 1;
        const result = await runGate({ config, task, dir, commit, batch });
        if (positions(repo, dir, target) !== before) return { stop: 'moved', line: `a HEAD or ${target} moved during the gate on ${batch.join(', ')}: nothing recorded, ${target} not moved by this run; run it again` };
        if (!['pass', 'fail'].includes(result)) return { stop: 'not-run', line: `the gate on ${batch.join(', ')} gave no result: nothing recorded` };
        const entry = { commit, tree: git(dir, ['rev-parse', '--verify', 'HEAD^{tree}']), task, result, at: new Date().toISOString(), batch };
        appendLine(path.join(config.stateDir, LEDGER), entry);
        appendLine(guardLedgerOf(repo), entry);
        report.lines.push(`gate ${result === 'pass' ? 'passed' : 'failed'} on ${commit.slice(0, 12)} (${batch.join(', ')})`);
        return result;
      };

      let pass = 0, fail = 0; // the longest prefix known to pass, the shortest known to fail (0: none)
      const first = await gateOn(steps.length);
      if (first.stop) return end(first.stop, first.line);
      if (first === 'pass') pass = steps.length; else fail = steps.length;
      while (fail && fail - pass > 1) {
        const middle = Math.floor((pass + fail) / 2);
        const result = await gateOn(middle);
        if (result.stop) return end(result.stop, result.line);
        if (result === 'pass') pass = middle; else fail = middle;
      }
      if (pass) {
        const { commit, task } = steps[pass - 1];
        const tasks = steps.slice(0, pass).map((step) => step.task);
        try { git(repo, ['merge', '-q', '--ff-only', commit]); }
        catch (error) { return end('not-moved', `the gate passed on ${commit.slice(0, 12)}, but git did not move ${target}: ${whyOf(error)}`); }
        shareRecord(config, task, tasks, commit);
        report.merged.push(...tasks);
        report.lines.push(`${target} is now at ${commit.slice(0, 12)}, which passed the full gate: ${tasks.join(', ')}`);
      }
      if (!fail) break;
      report.failed.push(steps[fail - 1].task);
      report.lines.push(`${steps[fail - 1].task} fails the gate${pass ? ` on top of ${steps[pass - 1].task}` : ''}: not merged`);
      queue = steps.slice(fail).map(({ task, branch }) => ({ task, branch }));
      if (queue.length) report.lines.push(`again, on the new ${target}: ${queue.map(({ task }) => task).join(', ')}`);
    } finally { removeWorktree(repo, parent, dir); }
  }
  return end();
};

// Exit codes: 0 all merged, 1 some or none merged, 2 wrong arguments or config.
const main = async (args) => {
  const pairs = args.map(pairOf);
  if (pairs.some((pair) => !pair)) {
    console.error(`usage: ${cliCommand('merge TASK-a:<branch-a> TASK-b:<branch-b> ...')} (or ${cliCommand('merge TASK-n <branch>')} for one)`);
    process.exit(2);
  }
  const config = require('./config').loadConfigOrExit('merge');
  const stale = staleHookWarning(config);
  if (stale) console.error(stale);
  try {
    const result = await mergeBatch({ config, pairs });
    const say = result.outcome === 'merged' ? console.log : console.error;
    for (const line of result.lines) say(`merge: ${line}`);
    say(`merge: ${result.gates} gate run(s); merged: ${result.merged.join(', ') || 'none'}; failing: ${result.failed.join(', ') || 'none'}; left out: ${result.left.map(({ task }) => task).join(', ') || 'none'}`);
    process.exitCode = result.outcome === 'merged' ? 0 : 1;
  } catch (error) {
    if (!(error instanceof MergeRefused)) throw error;
    console.error(`merge: ${error.message}`);
    process.exitCode = error.usage ? 2 : 1;
  }
};

module.exports = { mergeBatch, pairOf, main };
