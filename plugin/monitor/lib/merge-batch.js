// `merge TASK-a:branch-a TASK-b:branch-b ...`: several reviewed branches in ONE full gate (decision-225). The single form, `merge TASK-n
// <branch>`, is lib/merge-guarded.js and stays as it is; this file uses its pieces.
//   1. in a temporary worktree, on the protected branch's commit, each branch is merged in the order given: one merge commit per task,
//      "Merge TASK-n: branch <branch>" (what lib/merged-tasks.js reads). A branch that conflicts is left out (the merge is aborted) and
//      named; the others go on. A branch the protected branch already holds is left out too.
//      Each branch's tip is read once, at the start (or given: `--tip=TASK-n:<sha>`, a branch now elsewhere is left out), and every
//      round of the bisect merges that very commit: a branch that moves meanwhile changes nothing of this run.
//   2. the full gate runs once, on the last merge commit. Its gate id is the last task of the batch; AGENTDESK_GATE_BATCH names all of
//      them, so the gate's log and its checks.json record say which tasks the run was for.
//   3. a pass: the protected branch moves there (`git merge --ff-only`). A fail: bisect. The merge commits are a chain, so each prefix
//      of the batch is a commit; the gate runs on the middle one until the longest passing prefix and the first task after it are known.
//      The protected branch moves to that prefix (when it is not empty), the task after it is reported as failing, and the tasks after
//      that one are tried again as a new batch on the protected branch's new commit (they are not known to be good or bad).
// Every gate run is one line in both ledgers (as lib/merge-guarded.js writes it, plus "batch"), so the git guard sees a pass for the very
// commit the branch moves to. When the branch moves, each task in the passing prefix gets the checks.json record of the gate that passed
// it (a record of a gate that runs for that task right now is left alone, and the copies carry "batchGate"). A failed record under the id
// of a task the bisect did not blame goes back to what it was. Each gate runs in a fresh worktree; a gate whose record says the checkout
// was not clean writes no line. A HEAD or the protected branch that moved during a gate, a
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
  LEDGER, TASK_ID, MergeRefused, guardLedgerOf, protectedBranchesOf, git, commitOf, currentBranch, positions, removeWorktree, whyOf, gateFor, gateOutcome,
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
  // a name that git could take for an option ("-x", "--upload-pack=…") never reaches a git call
  const bad = pairs.find(({ task, branch }) => !TASK_ID.test(task || '') || !isBranchName(branch));
  if (bad) throw new MergeRefused(`not a TASK-n and a git branch name: ${inQuotes(`${bad.task}:${bad.branch}`)}`, { usage: true });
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
// pairs carry the tip pinned at the start (mergeBatch).
const buildChain = (dir, pairs) => {
  const steps = [], left = [];
  for (const { task, branch, tip } of pairs) {
    const before = commitOf(dir, 'HEAD');
    const message = `Merge ${task}: branch ${branch}`;
    try { git(dir, ['merge', '-q', '--no-ff', '--no-edit', '-m', message, tip]); }
    catch (error) {
      try { git(dir, ['merge', '--abort']); } catch { git(dir, ['reset', '-q', '--hard', before]); }
      left.push({ task, branch, why: `conflict: ${whyOf(error)}` });
      continue;
    }
    const commit = commitOf(dir, 'HEAD');
    if (commit === before) left.push({ task, branch, why: 'already in the protected branch' });
    else steps.push({ task, branch, tip, commit });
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

// A temporary worktree on `commit` for fn(dir); removed afterwards, whatever fn does. -> fn's result, or { stop } when it cannot be made.
const inWorktree = async (repo, commit, reason, fn) => {
  const parent = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'agentdesk-merge-'));
  const dir = path.join(parent, 'tree');
  try {
    try { git(repo, ['worktree', 'add', '-q', '--lock', '--reason', reason, '--detach', '--', dir, commit]); }
    catch (error) { return { stop: 'not-run', line: `a temporary worktree could not be made: ${whyOf(error)}` }; }
    return await fn(dir);
  } finally { removeWorktree(repo, parent, dir); }
};

const checksFile = (config) => path.join(config.stateDir, 'checks.json');
const readChecks = (config) => { try { return JSON.parse(fs.readFileSync(checksFile(config), 'utf8')) || {}; } catch { return {}; } };

// A failed record that a gate of this run wrote under the id of a task the bisect did not blame goes back to what was there before.
const restoreRecords = (config, saved, ids, failedCommits) => {
  if (!ids.length || !fs.existsSync(checksFile(config))) return;
  updateJson(checksFile(config), (checks) => {
    for (const id of ids) {
      const record = checks[id];
      if (!record || record.result !== 'failed' || !failedCommits.some((commit) => record.commit && commit.startsWith(record.commit))) continue;
      if (saved.get(id)) checks[id] = saved.get(id); else delete checks[id];
    }
  });
};

// -> { outcome: 'merged' | 'partly' | 'none' | 'moved' | 'not-run' | 'not-moved', merged: [task], failed: [task], left: [{ task, branch, why }],
//      pending: [task] (not tried, after a stop), gates: n, lines: [text] }. Throws MergeRefused before anything was built.
// runGate: as in lib/merge-guarded.js (tests pass a stub). Each gate runs in a fresh worktree of its own, as in the single form: what
// one gate's tests leave behind never reaches the next.
const mergeBatch = async ({ config, pairs, runGate = gateFor(config) }) => {
  const target = checkBatch({ config, pairs });
  const { repo } = config;
  const report = { merged: [], failed: [], left: [], pending: [], gates: 0, lines: [] };
  const saved = new Map(); // gate id -> its checks.json record before this run's first gate with that id
  // each tip once: a tip given by the caller must still be the branch's, else that branch is left out
  let queue = [];
  for (const pair of pairs) {
    const now = commitOf(repo, `refs/heads/${pair.branch}`);
    if (pair.tip && pair.tip !== now) {
      report.left.push({ task: pair.task, branch: pair.branch, why: `${pair.branch} moved since it was picked (it is at ${now.slice(0, 12)}, not ${pair.tip.slice(0, 12)})` });
      report.lines.push(`${pair.task} left out: ${pair.branch} moved since it was picked`);
    } else queue.push({ task: pair.task, branch: pair.branch, tip: now });
  }
  const end = (outcome, line) => {
    if (line) report.lines.push(line);
    if (outcome) {
      const settled = new Set([...report.merged, ...report.failed, ...report.left.map(({ task }) => task)]);
      report.pending = queue.map(({ task }) => task).filter((task) => !settled.has(task));
      if (report.pending.length) report.lines.push(`not tried: ${report.pending.join(', ')}`);
    }
    const all = report.failed.length + report.left.length + report.pending.length === 0;
    return { ...report, outcome: outcome || (all ? 'merged' : report.merged.length ? 'partly' : 'none'), ...(outcome ? { stopped: outcome } : {}) };
  };

  // gate on `commit`, the first merges up to `task` -> 'pass' | 'fail', or { stop, line } when nothing can be said
  const gateOn = (task, commit, batch) => inWorktree(repo, commit, 'a merge of a batch is tested here', async (dir) => {
    const before = positions(repo, dir, target);
    if (!saved.has(task)) saved.set(task, readChecks(config)[task] || null);
    report.gates += 1;
    const { result, extra } = gateOutcome(await runGate({ config, task, dir, commit, batch }));
    const named = batch.join(', ');
    if (positions(repo, dir, target) !== before) return { stop: 'moved', line: `a HEAD or ${target} moved during the gate on ${named}: nothing recorded, ${target} not moved by this run; run it again` };
    if (!['pass', 'fail'].includes(result)) return { stop: 'not-run', line: `the gate on ${named} gave no result: nothing recorded` };
    const record = readChecks(config)[task];
    if (record && record.dirty && record.commit && commit.startsWith(record.commit)) return { stop: 'not-run', line: `the gate on ${named} ran on a checkout that was not clean: nothing recorded` };
    const entry = { ...extra, commit, tree: git(dir, ['rev-parse', '--verify', 'HEAD^{tree}']), task, result, at: new Date().toISOString(), batch };
    appendLine(path.join(config.stateDir, LEDGER), entry);
    appendLine(guardLedgerOf(repo), entry);
    report.lines.push(`gate ${result === 'pass' ? 'passed' : 'failed'} on ${commit.slice(0, 12)} (${named})`);
    return result;
  });

  while (queue.length) {
    const base = commitOf(repo, `refs/heads/${target}`);
    // the build worktree stays while its gates run: its HEAD keeps the chain of merge commits reachable
    const round = await inWorktree(repo, base, 'a batch of merges is built here', async (dir) => {
      const { steps, left } = buildChain(dir, queue);
      report.left.push(...left);
      for (const { task, why } of left) report.lines.push(`${task} left out: ${why}`);
      if (!steps.length) return { next: [] };
      const gateAt = (k) => gateOn(steps[k - 1].task, steps[k - 1].commit, steps.slice(0, k).map((step) => step.task));

      let pass = 0, fail = 0; // the longest prefix known to pass, the shortest known to fail (0: none)
      const failedAt = [];
      const first = await gateAt(steps.length);
      if (first.stop) return first;
      if (first === 'pass') pass = steps.length; else { fail = steps.length; failedAt.push(fail); }
      while (fail && fail - pass > 1) {
        const middle = Math.floor((pass + fail) / 2);
        const result = await gateAt(middle);
        if (result.stop) return result;
        if (result === 'pass') pass = middle; else { fail = middle; failedAt.push(fail); }
      }
      if (fail) {
        const unblamed = failedAt.filter((k) => k !== fail);
        restoreRecords(config, saved, unblamed.map((k) => steps[k - 1].task), unblamed.map((k) => steps[k - 1].commit));
      }
      if (pass) {
        const { commit, task } = steps[pass - 1];
        const tasks = steps.slice(0, pass).map((step) => step.task);
        try { git(repo, ['merge', '-q', '--ff-only', commit]); }
        catch (error) { return { stop: 'not-moved', line: `the gate passed on ${commit.slice(0, 12)}, but git did not move ${target}: ${whyOf(error)}` }; }
        shareRecord(config, task, tasks, commit);
        report.merged.push(...tasks);
        report.lines.push(`${target} is now at ${commit.slice(0, 12)}, which passed the full gate: ${tasks.join(', ')}`);
      }
      if (!fail) return { next: [] };
      report.failed.push(steps[fail - 1].task);
      report.lines.push(`${steps[fail - 1].task} fails the gate${pass ? ` on top of ${steps[pass - 1].task}` : ''}: not merged`);
      const next = steps.slice(fail).map(({ task, branch, tip }) => ({ task, branch, tip }));
      if (next.length) report.lines.push(`again, on the new ${target}: ${next.map(({ task }) => task).join(', ')}`);
      return { next };
    });
    if (round.stop) return end(round.stop, round.line);
    queue = round.next;
  }
  return end();
};

// Exit codes: 0 all merged, 1 some or none merged, 2 wrong arguments or config.
// "--tip=TASK-n:<full sha>" -> { task, tip }, or null.
const TIP = /^--tip=(TASK-\d+(?:\.\d+)*):([0-9a-f]{40}|[0-9a-f]{64})$/i;
const tipOf = (arg) => { const found = TIP.exec(arg); return found ? { task: found[1].toUpperCase(), tip: found[2].toLowerCase() } : null; };

const main = async (args) => {
  const tips = args.filter((arg) => arg.startsWith('--tip=')).map(tipOf);
  const pairs = args.filter((arg) => !arg.startsWith('--tip=')).map(pairOf);
  const named = new Set(pairs.filter(Boolean).map(({ task }) => task));
  if (!pairs.length || pairs.some((pair) => !pair) || tips.some((tip) => !tip || !named.has(tip.task))) {
    console.error(`usage: ${cliCommand('merge TASK-a:<branch-a> TASK-b:<branch-b> ... [--tip=TASK-a:<sha>]')} (or ${cliCommand('merge TASK-n <branch>')} for one)`);
    process.exit(2);
  }
  for (const { task, tip } of tips) pairs.find((pair) => pair.task === task).tip = tip;
  const config = require('./config').loadConfigOrExit('merge');
  const stale = staleHookWarning(config);
  if (stale) console.error(stale);
  try {
    const result = await mergeBatch({ config, pairs });
    const say = result.outcome === 'merged' ? console.log : console.error;
    for (const line of result.lines) say(`merge: ${line}`);
    say(`merge: ${result.gates} gate run(s); merged: ${result.merged.join(', ') || 'none'}; failing: ${result.failed.join(', ') || 'none'}; left out: ${result.left.map(({ task }) => task).join(', ') || 'none'}${result.pending.length ? `; not tried: ${result.pending.join(', ')}` : ''}${result.stopped ? `; stopped: ${result.stopped}` : ''}`);
    process.exitCode = result.outcome === 'merged' ? 0 : 1;
  } catch (error) {
    if (!(error instanceof MergeRefused)) throw error;
    console.error(`merge: ${error.message}`);
    process.exitCode = error.usage ? 2 : 1;
  }
};

module.exports = { mergeBatch, pairOf, tipOf, main };
