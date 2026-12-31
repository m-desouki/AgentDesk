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
//      With gate.quickCommand / gate.filesCommand (TASK-652) quick checks come first, and a fail is narrowed by its failing test files:
//      see the note above mergeBatch.
// Every gate run is one line in both ledgers (as lib/merge-guarded.js writes it, plus "batch"), so the git guard sees a pass for the very
// commit the branch moves to. When the branch moves, each task in the passing prefix gets the checks.json record of the gate that passed
// it (a record of a gate that runs for that task right now is left alone, and the copies carry "batchGate"). A failed record under the id
// of a task the bisect did not blame goes back to what it was. Each gate runs in a fresh worktree; a gate whose record says the checkout
// had files of its own before its tests (dirtyAtStart) writes no line, as in the single form. A HEAD or the protected branch that moved during a gate, a
// gate without a result, or a move git refused: everything stops there; what already moved stays.
const fs = require('fs');
const path = require('path');
const { isBranchName } = require('./branch-name');
const { cliCommand } = require('./cli-command');
const { staleHookWarning } = require('./guard-install');
const { inQuotes } = require('./plain-name');
const { appendLine, updateJson } = require('./safe-write');
const {
  LEDGER, TASK_ID, MergeRefused, guardLedgerOf, protectedBranchesOf, git, commitOf, currentBranch, positions, tempWorktree, fastForward, dirtyBeforeRun, whyOf, gateFor, gateOutcome,
} = require('./merge-guarded');
const mergeStop = require('./merge-stop');
const mergeChecks = require('./merge-checks');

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

// Merges each pair onto HEAD of `dir` -> { steps: [{ task, branch, commit, also? }], left: [{ task, branch, why }] }. also: the pairs whose
// tip an earlier merge of this chain brought in (a stacked branch): they go with that merge.
// pairs carry the tip pinned at the start (mergeBatch).
const isAncestor = (dir, commit, of) => { try { git(dir, ['merge-base', '--is-ancestor', commit, of]); return true; } catch { return false; } };
// Every task a list of merges brings in, and the pairs to merge again for one.
const tasksIn = (steps) => steps.flatMap((step) => [step.task, ...(step.also || []).map(({ task }) => task)]);

const buildChain = (dir, pairs) => {
  const steps = [], left = [];
  const base = commitOf(dir, 'HEAD');
  for (const [at, { task, branch, tip }] of pairs.entries()) {
    const before = commitOf(dir, 'HEAD');
    // the later branches this merge brings in along with its own get no merge of theirs: its subject names them (lib/task-refs.js)
    const carried = pairs.slice(at + 1).filter((later) => isAncestor(dir, later.tip, tip) && !isAncestor(dir, later.tip, before)).map((later) => later.task);
    const message = `Merge ${task}: branch ${branch}${carried.length ? ` (with ${carried.join(', ')})` : ''}`;
    try { git(dir, ['merge', '-q', '--no-ff', '--no-edit', '-m', message, tip]); }
    catch (error) {
      try { git(dir, ['merge', '--abort']); } catch { git(dir, ['reset', '-q', '--hard', before]); }
      left.push({ task, branch, why: `conflict: ${whyOf(error)}` });
      continue;
    }
    const commit = commitOf(dir, 'HEAD');
    if (commit !== before) { steps.push({ task, branch, tip, commit }); continue; }
    const carrier = isAncestor(dir, tip, base) ? null : steps.find((step) => isAncestor(dir, tip, step.commit));
    if (carrier) (carrier.also ||= []).push({ task, branch, tip });
    else left.push({ task, branch, why: 'already in the protected branch' });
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
// Its lock reason names this process (lib/merge-owner.js), so one left behind by a merge that died is known as such.
const inWorktree = async (repo, commit, reason, fn) => {
  const temp = tempWorktree(repo, reason, (dir, owned) => git(repo, ['worktree', 'add', '-q', '--lock', '--reason', owned, '--detach', '--', dir, commit]));
  try {
    try { temp.make(); }
    catch (error) { return { stop: 'not-run', line: `a temporary worktree could not be made: ${whyOf(error)}` }; }
    return await fn(temp.dir);
  } finally { temp.done(); }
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

// A merge the quick checks name failing gets the checks.json record a failed gate would give it (lane 'quick', no ledger line).
const recordQuickFail = (config, task, commit, batch, log) => {
  try {
    updateJson(checksFile(config), (checks) => {
      if (checks[task] && checks[task].result === 'running') return;
      checks[task] = { task, result: 'failed', exitCode: 1, commit, lane: 'quick', batch, finishedAt: new Date().toISOString(), note: `the quick checks (${config.gate.quickCommand}) fail on this merge, and pass on the protected branch`, ...(log ? { log } : {}) };
    });
  } catch (error) { console.error(`merge: the record in checks.json could not be written: ${error.message}`); }
};

// A merge the bisect of the failing files blames, with no full gate of its own that failed, gets the failed record that gate would give
// it (lane 'files'), as recordQuickFail does for the quick checks: else its row still waited for a gate (TASK-672, audit P4-F31).
const recordFilesFail = (config, task, commit, batch, files) => {
  try {
    updateJson(checksFile(config), (checks) => {
      if (checks[task] && checks[task].result === 'running') return;
      checks[task] = { task, result: 'failed', exitCode: 1, commit, lane: 'files', batch, finishedAt: new Date().toISOString(), note: `its merge brings a failure in ${files.join(', ')} that the protected branch does not have (found by running those files)` };
    });
  } catch (error) { console.error(`merge: the record in checks.json could not be written: ${error.message}`); }
};

// fn() runs a gate under `task`'s id that is not that task's own (the protected branch's commit): its record is put back afterwards.
const keepRecord = async (config, task, fn) => {
  const before = readChecks(config)[task];
  try { return await fn(); } finally {
    try { updateJson(checksFile(config), (checks) => { if (before) checks[task] = before; else delete checks[task]; }); }
    catch (error) { console.error(`merge: the record in checks.json could not be put back: ${error.message}`); }
  }
};

// The failed record of the full gate that `merge` moves on by the main-also-fails rule becomes a passed one that says so.
const passOnException = (config, task, commit, names) => {
  try {
    updateJson(checksFile(config), (checks) => {
      const record = checks[task];
      if (!record || !record.commit || !commit.startsWith(record.commit)) return;
      checks[task] = { ...record, result: 'passed', exitCode: 0, mainAlsoFails: names, note: `the full gate failed only in tests that fail on the protected branch too: ${names.slice(0, 5).join(' | ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''}` };
    });
  } catch (error) { console.error(`merge: the record in checks.json could not be written: ${error.message}`); }
};

// -> { outcome: 'merged' | 'partly' | 'none' | 'moved' | 'not-run' | 'not-moved', merged: [task], failed: [task], left: [{ task, branch, why }],
//      pending: [task] (not tried, after a stop), gates: n (full gates), quick: n, fileRuns: n, mainAlsoFails: [test names], lines: [text] }.
//      Throws MergeRefused before anything was built.
// runGate: as in lib/merge-guarded.js (tests pass a stub). Each gate runs in a fresh worktree of its own, as in the single form: what
// one gate's tests leave behind never reaches the next.
// runQuick, runFiles, failuresOf, runMac: the short runs of lib/merge-checks.js (TASK-652); tests pass stubs. runQuick is used only with
// gate.quickCommand, runFiles only with gate.filesCommand.
//   quick checks: before the full gate of a round, on its last merge. Red there and green on the protected branch: the first merge that
//     turns them red (a bisect of quick runs) is named failing with no full gate; the others go again, rebuilt without it. Red on the
//     protected branch too, or no result: not used, the full gate runs.
//   a failed full gate whose failures are tests of known files: those files run once more on the same commit (all green: a second full
//     gate, whose result stands), then on the protected branch's commit. When every test that failed (in the full gate and in the rerun)
//     fails there too, by the same name, the merge is not blamed for them: it moves with a ledger line { result: 'pass', mainAlsoFails }
//     beside the line of the failed gate (and, with the remote gate, only after the macOS lane passed here). Else the batch is bisected
//     by those files alone (a failure not seen on the protected branch is the merge's), and the one full gate runs on the prefix before
//     the first merge that brings one: it must pass (or fail only in those tests, as above) for anything to move.
//   Anything a short run cannot say (no result, a failure that is no test, a file not known) falls back to the bisect by full gates.
const mergeBatch = (options) => mergeStop.guard(() => mergeChain(options));
const defaultFailures = (config) => ({ task, commit, dir }) => mergeChecks.failuresOfGate({ config, task, commit, testDir: path.join(dir, path.relative(config.repo, config.gate.testDir)) });
const defaultMac = (config) => ({ dir }) => require('./remote-gate').runMacLane({ dir, command: config.gate.remote.macLane, timeoutSeconds: config.gate.timeoutSeconds, mainRepo: config.repo });
const mergeChain = async ({
  config, pairs, runGate = gateFor(config),
  runQuick = config.gate?.quickCommand ? mergeChecks.runQuick : null,
  runFiles = config.gate?.filesCommand ? mergeChecks.runFiles : null,
  failuresOf = defaultFailures(config), runMac = defaultMac(config),
  // told at once of each task this run puts out (left out, or failing), while the run goes on: the monitor's rows (lib/gate-members.js)
  onOut = () => {},
}) => {
  const target = checkBatch({ config, pairs });
  const { repo } = config;
  const report = { merged: [], failed: [], left: [], pending: [], gates: 0, quick: 0, fileRuns: 0, mainAlsoFails: [], lines: [] };
  const saved = new Map(); // gate id -> its checks.json record before this run's first gate with that id
  // each tip once: a tip given by the caller must still be the branch's, else that branch is left out
  let queue = [];
  for (const pair of pairs) {
    const now = commitOf(repo, `refs/heads/${pair.branch}`);
    if (pair.tip && pair.tip !== now) {
      report.left.push({ task: pair.task, branch: pair.branch, why: `${pair.branch} moved since it was picked (it is at ${now.slice(0, 12)}, not ${pair.tip.slice(0, 12)})` });
      report.lines.push(`${pair.task} left out: ${pair.branch} moved since it was picked`);
      onOut(pair.task);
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

  const failures = new Map(); // commit -> the failures of its failed full gate ({ names, files }), when they are known
  const lanes = new Map(); // commit -> the lane of its full gate's ledger line ('remote' or none)
  const trees = new Map(); // commit -> its tree, as its full gate's ledger line names it
  // gate on `commit`, the first merges up to `task` -> 'pass' | 'fail', or { stop, line } when nothing can be said
  const gateOn = (task, commit, batch) => inWorktree(repo, commit, 'a merge of a batch is tested here', async (dir) => {
    const before = positions(repo, dir, target);
    if (!saved.has(task)) saved.set(task, readChecks(config)[task] || null);
    report.gates += 1;
    const { result, extra } = gateOutcome(await runGate({ config, task, dir, commit, batch }));
    const named = batch.join(', ') || target;
    if (positions(repo, dir, target) !== before) return { stop: 'moved', line: `a HEAD or ${target} moved during the gate on ${named}: nothing recorded, ${target} not moved by this run; run it again` };
    if (!['pass', 'fail'].includes(result)) return { stop: 'not-run', line: `the gate on ${named} gave no result: nothing recorded` };
    if (dirtyBeforeRun(config, task, commit)) return { stop: 'not-run', line: `the gate on ${named} ran on a checkout that was not clean before its tests: nothing recorded` };
    const entry = { ...extra, commit, tree: git(dir, ['rev-parse', '--verify', 'HEAD^{tree}']), task, result, at: new Date().toISOString(), batch };
    appendLine(path.join(config.stateDir, LEDGER), entry);
    appendLine(guardLedgerOf(repo), entry);
    report.lines.push(`gate ${result === 'pass' ? 'passed' : 'failed'} on ${commit.slice(0, 12)} (${named})`);
    lanes.set(commit, extra.lane || '');
    trees.set(commit, entry.tree);
    const found = result === 'fail' && runFiles ? failuresOf({ task, commit, dir }) : null;
    if (found) failures.set(commit, found); else failures.delete(commit); // a pass, or failures not known: nothing of an older gate stays
    return result;
  });

  // One round on the chain `steps`, built on `base` in the build worktree -> { next: [pair] } or { stop, line }.
  const round = async (steps, base) => {
    const n = steps.length;
    const commitAt = (k) => (k ? steps[k - 1].commit : base);
    const short = (k) => commitAt(k).slice(0, 12);
    const at = (k) => (k ? steps[k - 1].task : target);
    const onCommit = (k, reason, fn) => inWorktree(repo, commitAt(k), reason, fn);
    const pairsOf = (list) => list.flatMap((step) => [step, ...(step.also || [])]).map(({ task, branch, tip }) => ({ task, branch, tip }));
    const again = (next) => { if (next.length) report.lines.push(`again, on the new ${target}: ${pairsOf(next).map(({ task }) => task).join(', ')}`); return { next: pairsOf(next) }; };

    // 1. the quick checks
    if (runQuick) {
      const quickAt = async (k) => { report.quick += 1; return onCommit(k, 'the quick checks of a merge run here', (dir) => runQuick({ config, dir, commit: commitAt(k) })); };
      const top = await quickAt(n);
      if (top.stop) return top;
      if (top.result === 'none') report.lines.push(`the quick checks gave no result on ${short(n)}: the full gate runs`);
      else if (top.result === 'fail') {
        const atBase = await quickAt(0);
        if (atBase.stop) return atBase;
        if (atBase.result !== 'pass') report.lines.push(`the quick checks are ${atBase.result === 'fail' ? 'red' : 'without a result'} on ${target} (${short(0)}) too: not used, the full gate runs`);
        else {
          let pass = 0, fail = n, log = top.log, open = true;
          while (open && fail - pass > 1) {
            const middle = Math.floor((pass + fail) / 2);
            const found = await quickAt(middle);
            if (found.stop) return found;
            if (found.result === 'none') { open = false; break; }
            if (found.result === 'pass') pass = middle; else { fail = middle; log = found.log; }
          }
          if (!open) report.lines.push('the quick checks gave no result during their bisect: the full gate runs');
          else {
            const bad = steps[fail - 1];
            recordQuickFail(config, bad.task, bad.commit, steps.slice(0, fail).map((step) => step.task), log);
            report.failed.push(bad.task);
            onOut(bad.task);
            report.lines.push(`${bad.task} fails the quick checks (${config.gate.quickCommand})${fail > 1 ? ` on top of ${at(fail - 1)}` : ''}: not merged, no full gate run${log ? `; log ${log}` : ''}`);
            // a branch the bad merge brought in along with its own goes again by itself
            const rest = steps.flatMap((step) => (step === bad ? bad.also || [] : [step]));
            if (rest.length) report.lines.push(`again, without ${bad.task}: ${pairsOf(rest).map(({ task }) => task).join(', ')}`);
            return { next: pairsOf(rest) };
          }
        }
      }
    }

    // 2. the full gate, and what follows a fail
    const failedAt = [];
    let known = null; // what fails on the protected branch: { names: Set, files: [file] (learned from these files) | null (a full gate) }
    const full = async (k) => {
      // a stacked branch (step.also) is in this commit too: the gate's record names it, so its row shows the gate (TASK-698)
      const result = await gateOn(steps[k - 1].task, steps[k - 1].commit, tasksIn(steps.slice(0, k)));
      if (result === 'fail') failedAt.push(k);
      return result;
    };
    const first = await full(n);
    if (first.stop) return first;
    let plan = first === 'pass' ? { merge: n } : await narrow(n);
    if (plan.stop) return plan;
    if (plan.fallback) {
      if (plan.why) report.lines.push(`${plan.why}: the bisect runs full gates`);
      // the longest prefix known to pass (or to fail only in tests the protected branch fails too), the shortest known to fail
      let { pass, fail } = plan.fallback;
      let exception = null;
      while (fail - pass > 1) {
        const middle = Math.floor((pass + fail) / 2);
        const result = await full(middle);
        if (result.stop) return result;
        const exempt = result === 'fail' ? exemptNames(middle) : null;
        if (result === 'pass' || exempt) { pass = middle; exception = exempt; } else fail = middle;
      }
      plan = { merge: pass, blame: fail, ...(pass && exception ? { exception } : {}) };
    }
    // the failed record of a gate that moves main by the main-also-fails rule is kept: it becomes the passed one that says so
    const unblamed = failedAt.filter((k) => k !== plan.blame && !(plan.exception && k === plan.merge));
    restoreRecords(config, saved, unblamed.map((k) => steps[k - 1].task), unblamed.map((k) => steps[k - 1].commit));
    if (plan.merge) {
      const moved = await moveTo(steps.slice(0, plan.merge), base, plan.exception);
      if (moved) return moved;
    }
    if (!plan.blame) return { next: [] };
    if (plan.byFiles && !failedAt.includes(plan.blame)) recordFilesFail(config, steps[plan.blame - 1].task, steps[plan.blame - 1].commit, steps.slice(0, plan.blame).map((step) => step.task), plan.byFiles);
    report.failed.push(steps[plan.blame - 1].task);
    onOut(steps[plan.blame - 1].task);
    report.lines.push(`${steps[plan.blame - 1].task} fails the gate${plan.blame > 1 ? ` on top of ${at(plan.blame - 1)}` : ''}: not merged`);
    return again([...(steps[plan.blame - 1].also || []), ...steps.slice(plan.blame)]);

    // After a failed full gate on the whole chain -> { merge: k, blame?: k, exception?: [names] } | { fallback: { pass, fail }, why } | { stop }.
    async function narrow(top) {
      const fallback = (pass, fail, why = '') => ({ fallback: { pass, fail }, why });
      if (!runFiles) return fallback(0, top);
      const filesOn = async (k, files) => {
        report.fileRuns += 1;
        return onCommit(k, 'test files of a merge run here', (dir) => runFiles({ config, dir, commit: commitAt(k), files }));
      };
      let failure = failures.get(commitAt(top));
      if (!failure) return fallback(0, top, 'the failures of the full gate are not all tests of known files');
      // the remote gate ran on another system: a failure this computer does not see says nothing of flakiness, so no second full gate
      const remote = lanes.get(commitAt(top)) === 'remote';
      let rerun = await filesOn(top, failure.files);
      if (rerun.stop) return rerun;
      if (rerun.result === 'pass' && !remote) {
        report.lines.push(`the failing files (${failure.files.join(', ')}) pass when run again on ${short(top)}: one more full gate there`);
        const second = await full(top);
        if (second.stop) return second;
        if (second === 'pass') return { merge: top };
        failure = failures.get(commitAt(top));
        if (!failure) return fallback(0, top, 'the failures of the second full gate are not all tests of known files');
        rerun = await filesOn(top, failure.files);
        if (rerun.stop) return rerun;
        if (rerun.result === 'pass') return fallback(0, top, 'the failing files pass again when run alone');
      }
      if (rerun.result === 'none') return fallback(0, top, 'the failing files gave no result when run again');
      const onBase = await filesOn(0, failure.files);
      if (onBase.stop) return onBase;
      if (onBase.result === 'none') return fallback(0, top, `the failing files gave no result on ${target}`);
      known = { names: new Set(onBase.result === 'fail' ? onBase.names : []), files: failure.files };
      report.lines.push(`the failing files on ${target} (${short(0)}): ${known.names.size ? `${known.names.size} test(s) fail there too` : 'they pass'}`);
      const unseen = failure.names.filter((name) => !known.names.has(name) && !rerun.names.includes(name));
      if (remote && unseen.length) {
        // failures of the runner this computer does not see: the runner's own full gate on the protected branch says whether it has them
        report.lines.push(`${unseen.length} failure(s) of the runner do not show here: the full gate runs on ${target} (${short(0)}) too`);
        const atBase = await keepRecord(config, steps[0].task, () => gateOn(steps[0].task, base, []));
        if (atBase.stop) return atBase;
        const found = atBase === 'fail' ? failures.get(base) : null;
        if (found) known = { names: new Set([...known.names, ...found.names]), files: null };
      }
      const isNew = (name) => !known.names.has(name);
      if (exemptNames(top) && !rerun.names.some(isNew)) return { merge: top, exception: failure.names };
      if (!rerun.names.some(isNew)) return fallback(0, top, `what fails in the full gate does not fail here when its files run alone, and not on ${target}`);
      let pass = 0, fail = top;
      while (fail - pass > 1) {
        const middle = Math.floor((pass + fail) / 2);
        const found = await filesOn(middle, failure.files);
        if (found.stop) return found;
        if (found.result === 'none') return fallback(0, top, 'the failing files gave no result during the bisect');
        if (found.result === 'fail' && found.names.some(isNew)) fail = middle; else pass = middle;
      }
      report.lines.push(`by the failing files alone, ${at(fail)} is the first merge that brings a failure not seen on ${target}`);
      const byFiles = failure.files;
      if (!pass) return { merge: 0, blame: fail, byFiles };
      const before = await full(pass);
      if (before.stop) return before;
      if (before === 'pass') return { merge: pass, blame: fail, byFiles };
      const exception = exemptNames(pass);
      if (exception) return { merge: pass, blame: fail, exception, byFiles };
      return fallback(0, pass, `the full gate on ${short(pass)} fails too`);
    }

    // The failures of the failed full gate on prefix k, when every one of them fails on the protected branch too by the same name
    // (and, when that was learned from some files only, is in those files) -> [names], else null.
    function exemptNames(k) {
      const found = failures.get(commitAt(k));
      if (!found || !found.names.length || !known) return null;
      if (known.files && !found.files.every((file) => known.files.includes(file))) return null;
      return found.names.every((name) => known.names.has(name)) ? found.names : null;
    }

    // The protected branch moves to the last of `merged` -> null, or { stop, line } when it did not.
    async function moveTo(merged, from, exception) {
      const k = merged.length;
      const { commit, task } = merged[k - 1];
      const tasks = tasksIn(merged);
      if (exception) {
        if (lanes.get(commit) === 'remote' && config.gate.remote?.macLane) {
          const mac = await onCommit(k, 'the macOS lane of a merge runs here', (dir) => runMac({ config, dir, commit }));
          if (mac.stop) return mac;
          if (mac !== 'pass') return { stop: 'not-run', line: `the tests that fail on ${commitAt(k).slice(0, 12)} fail on ${target} too, but the macOS lane is ${mac} there: nothing merged` };
        }
        const entry = { commit, tree: trees.get(commit), task, result: 'pass', at: new Date().toISOString(), batch: tasks, mainAlsoFails: exception, fullGate: 'fail' };
        appendLine(path.join(config.stateDir, LEDGER), entry);
        appendLine(guardLedgerOf(repo), entry);
        passOnException(config, task, commit, exception);
      }
      const refused = fastForward(repo, target, from, commit);
      if (refused) return { stop: 'not-moved', line: `the gate passed on ${commit.slice(0, 12)}, but git did not move ${target}: ${refused}` };
      shareRecord(config, task, tasks, commit);
      report.merged.push(...tasks);
      if (exception) {
        report.mainAlsoFails.push(...exception.filter((name) => !report.mainAlsoFails.includes(name)));
        report.lines.push(`also fails on ${target}: ${exception.join(' | ')} (not counted against ${tasks.join(', ')})`);
        report.lines.push(`${target} is now at ${commit.slice(0, 12)}: its full gate failed only in tests that fail on ${target} too: ${tasks.join(', ')}`);
      } else report.lines.push(`${target} is now at ${commit.slice(0, 12)}, which passed the full gate: ${tasks.join(', ')}`);
      return null;
    }
  };

  while (queue.length) {
    const base = commitOf(repo, `refs/heads/${target}`);
    // the build worktree stays while its gates run: its HEAD keeps the chain of merge commits reachable
    const next = await inWorktree(repo, base, 'a batch of merges is built here', async (dir) => {
      const { steps, left } = buildChain(dir, queue);
      report.left.push(...left);
      for (const { task, why } of left) { report.lines.push(`${task} left out: ${why}`); onOut(task); }
      for (const step of steps) for (const { task } of step.also || []) report.lines.push(`${task} is already in the merge of ${step.task}: it goes with it`);
      return steps.length ? round(steps, base) : { next: [] };
    });
    if (next.stop) return end(next.stop, next.line);
    queue = next.next;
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
    // said at once, while the run goes on: the monitor reads it from the batch's log (lib/gate-members.js outOfRun)
    const result = await mergeBatch({ config, pairs, onOut: (task) => console.error(`merge: out of this run: ${task}`) });
    const say = result.outcome === 'merged' ? console.log : console.error;
    for (const line of result.lines) say(`merge: ${line}`);
    if (result.quick || result.fileRuns) say(`merge: short runs: ${result.quick} of the quick checks, ${result.fileRuns} of failing test files`);
    say(`merge: ${result.gates} gate run(s); merged: ${result.merged.join(', ') || 'none'}; failing: ${result.failed.join(', ') || 'none'}; left out: ${result.left.map(({ task }) => task).join(', ') || 'none'}${result.pending.length ? `; not tried: ${result.pending.join(', ')}` : ''}${result.stopped ? `; stopped: ${result.stopped}` : ''}`);
    process.exitCode = result.outcome === 'merged' ? 0 : 1;
  } catch (error) {
    if (!(error instanceof MergeRefused)) throw error;
    console.error(`merge: ${error.message}`);
    process.exitCode = error.usage ? 2 : 1;
  }
};

module.exports = { mergeBatch, pairOf, tipOf, main };
