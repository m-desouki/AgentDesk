// The server starts the next gate by itself (TASK-550): when no gate runs and reviewed branches wait for theirs, it runs the same
// command the coordinator would, `agentdesk merge TASK-a:<branch-a> TASK-b:<branch-b> …` (lib/merge-batch.js: one full gate, a fail
// bisects and names the failing task, a conflict leaves that task out). Off unless monitor.json says "autoGate": true; the switch is
// read again before each start, so turning it off needs no restart (a batch already running ends as it would by hand).
//
// A branch goes in only when all of these hold:
//   - «Ready now» lists its task with the step "task gate" (lib/scheduler: nothing holds it, no owner decision, no open dependency);
//   - its row on the Work tab waits for the gate (step 2, not queued, not stopped on purpose, not waiting on another task), the task has
//     no `hold` label, and the row names the branch;
//   - every review since the task's last build ended with the verdict `pass` (monitor_review_verdict): none still working, none with
//     `changes` or no verdict. Without that the branch is never gated from here;
//   - the branch has not moved since the first of those reviews began to look (its reflog's last entry names its tip, and the reflog
//     file was last written before: lastMove), or all it got since is merges of main with no hand edit, or with conflicts resolved in
//     the changelog and docs only (carriedVerdict, decision-353; the feed says so),
//     and the newest verdict is at least SETTLE_MS old, so a coordinator who acts on it at once goes first. The tips picked are handed
//     to `merge` (--tip), which merges those very commits in every round and leaves out a branch that moved meanwhile.
// And it starts nothing while: a gate of this project runs (its lock), a `merge` builds or tests in a temporary worktree, this server's
// own batch runs (or an earlier server's, by its pid), the load is not `safe` or the load guard acts (lib/load-guard.js), or the last
// gate ended less than SETTLE_MS ago. With the remote gate (gate.remote.enabled, lib/remote-gate.js) the load level is not looked at:
// the full suite runs on the server. The load guard still holds a start, for the macOS lane runs here.
// One try per set of branch tips: the set (task, branch, tip of each) is written down before the start and not started again; only a
// batch that stopped before it could say (interrupted, moved, no result, refused) gets one more try, RETRY_AFTER_MS after its end. Every start and every end is a feed line.
// While a batch runs, a tick reads one small file and returns: no git, no process list.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { stageRuns } = require('./task-stage');
const { tasksOf } = require('./agent-tasks');
const { hasLabel, LABEL } = require('./scheduler/rules');
const { isBranchName } = require('./branch-name');
const { waitingGates } = require('./gate-result');
const { holdingMerges } = require('./merge-owner');
const { START_FORMAT } = require('./platform');
const { MAX_UNVERIFIED_HOLD_MS } = require('./gate-lock');

const STATE_FILE = 'auto-gate.json';
const LOG_FILE = path.join('logs', 'auto-gate.log');
const TICK_MS = 30 * 1000;
const SETTLE_MS = 2 * 60 * 1000;
const MAX_BATCH = 6;
const MAX_TRIED = 50;
// A merge that holds the next start says so in the feed once, after this long: one whose process is not recorded (written before
// TASK-644) soon, since nothing ends it by itself; a live one after a gate's usual time limit.
const MERGE_TELL_UNKNOWN_MS = 10 * 60 * 1000;
const MERGE_TELL_LIVE_MS = 60 * 60 * 1000;
const SUMMARY = /^merge: (\d+) gate run\(s\); merged: (.*?); failing: (.*?); left out: (.*?)(?:; not tried: (.*?))?(?:; stopped: ([\w-]+))?$/;
// A set whose batch said nothing (stopped: interrupted, moved, no result, refused) is tried once more, this long after its end.
const RETRY_AFTER_MS = 10 * 60 * 1000;

const ms = (iso) => Date.parse(String(iso || '')) || 0;
const idOf = (value) => String(value || '').toUpperCase();
const listOf = (text) => (!text || text === 'none' ? [] : text.split(', ').filter(Boolean));

// A verdict on a reviewer that was resumed afterwards is from before (agent.js hasVerdict).
const hasVerdict = (row) => Boolean(row.verdict) && !(row.resumedAt && String(row.verdictAt || '') < row.resumedAt);
// When a review began to look: its start, or its resume when that is later (a resumed reviewer may look at a newer tip).
const lookedFrom = (row) => Math.max(ms(row.startedAt), ms(row.resumedAt));
// The reviews since the last build, all of them: { from (ms, the earliest look), at (ms, the newest verdict) }, or { why }. Every review
// after the newest build must have ended with `pass`; one still working, one with `changes` or with none, or no build before them, and
// there is nothing to gate.
const reviewedOf = (runs) => {
  const sorted = stageRuns(runs);
  const build = sorted.findIndex((run) => run.role === 'executor');
  const reviews = build < 0 ? sorted : sorted.slice(0, build);
  if (!reviews.length) return { why: 'no review after its last build' };
  if (build < 0) return { why: 'no build before its review' };
  if (reviews.some((run) => run.status !== 'done' || !hasVerdict(run))) return { why: 'no recorded review verdict' };
  const other = reviews.find((run) => run.verdict !== 'pass');
  if (other) return { why: `a review verdict is ${other.verdict}` };
  return { from: Math.min(...reviews.map(lookedFrom)), at: Math.max(...reviews.map((run) => ms(run.verdictAt))) };
};
// The newest one only, for whoever asks what it said: { verdict, at } or null.
const verdictOf = (runs) => {
  const last = stageRuns(runs)[0];
  return last && last.role === 'reviewer' && last.status === 'done' && hasVerdict(last) ? { verdict: String(last.verdict), at: String(last.verdictAt || '') } : null;
};

// Why a reviewed task's row or labels keep it from a gate now, '' when nothing does: a gate of it waits for the machine, its last gate
// was stopped on purpose, it waits on another task, or it is held. pickBatch and the Stop hook's facts (lib/scheduler/service.js stopFacts) share it.
const gateHoldOf = (row = {}, task) => {
  if (row.queued) return 'a gate of it waits for the machine';
  if (row.stopped) return 'its last gate was stopped on purpose';
  if (row.waitingOn) return `it waits on ${row.waitingOn}`;
  return hasLabel(task, LABEL.hold) ? 'it is held' : '';
};

// lines: «Ready now» lines, ready first (each { item, action }); rows: the Work tab's rows; tasks: backlog tasks; agents: agents.json rows;
// refs: Map branch -> { tip }; moves: Map branch -> { tip, at (ms) }, the branch's last move from its reflog (none: not known, never
// gated). The branch must not have moved since the first review after its last build began to look: a commit during the review, a
// reset to an older commit, all count, whatever date the commit carries. Only a move that carriedVerdict accepted does not: carried is
// a Map task -> { tip, from, merges, docs }, good for that tip and that review alone.
// -> { pairs: [{ task, branch, tip, carried? }], skipped: [{ task, why }] }. Pure.
const pickBatch = ({ lines = [], rows = [], tasks = [], agents = [], refs = new Map(), moves = new Map(), carried = new Map(), protectedBranches = ['main'], now = Date.now(), settleMs = SETTLE_MS, maxBatch = MAX_BATCH }) => {
  const rowOf = new Map(rows.map((row) => [idOf(row.id), row]));
  const taskOf = new Map(tasks.map((task) => [idOf(task.id), task]));
  const pairs = [], skipped = [];
  const seen = new Set();
  for (const line of lines) {
    const task = idOf(line.item);
    if (line.action !== 'task-gate' || seen.has(task)) continue;
    seen.add(task);
    const skip = (why) => { skipped.push({ task, why }); };
    const row = rowOf.get(task);
    if (!row || row.step !== 2 || row.state !== 'wait' || row.local) { skip('its row does not wait for a gate'); continue; }
    const held = gateHoldOf(row, taskOf.get(task));
    if (held) { skip(held); continue; }
    const branch = String(row.branch || '');
    if (!branch || protectedBranches.includes(branch)) { skip('no branch of its own'); continue; }
    const ref = refs.get(branch);
    if (!ref || !ref.tip) { skip(`no branch ${branch}`); continue; }
    const reviewed = reviewedOf(agents.filter((agent) => agent && tasksOf(agent).includes(task)));
    if (reviewed.why) { skip(reviewed.why); continue; }
    const move = moves.get(branch);
    if (!move || move.tip !== ref.tip || !(move.at > 0)) { skip(`no reflog of ${branch} that names its tip`); continue; }
    const kept = carried.get(task);
    const stands = Boolean(kept) && kept.tip === ref.tip && kept.from === reviewed.from;
    if (!reviewed.from || (move.at > reviewed.from && !stands)) { skip(`${branch} moved after its review began`); continue; }
    // a time ahead of the clock (written while it was wrong) is not known: it would hold the start until the clock passes it
    if (!reviewed.at || (now >= reviewed.at && now - reviewed.at < settleMs)) { skip('reviewed a moment ago'); continue; }
    if (pairs.some((pair) => pair.branch === branch)) { skip(`${branch} is in the batch already`); continue; }
    if (pairs.length >= maxBatch) { skip('the batch is full'); continue; }
    pairs.push({ task, branch, tip: ref.tip, ...(move.at > reviewed.from ? { carried: { merges: kept.merges, docs: kept.docs } } : {}) });
  }
  return { pairs, skipped };
};

// The branches pickBatch may need a reflog for: those of the rows «Ready now» lists for a task gate.
const branchesToRead = (lines, rows) => {
  const listed = new Set(lines.filter((line) => line.action === 'task-gate').map((line) => idOf(line.item)));
  return [...new Set(rows.filter((row) => listed.has(idOf(row.id)) && row.branch).map((row) => String(row.branch)))];
};
// A branch's last move: { tip (its reflog's last entry), at (ms, when git last wrote that reflog) } or null. The time is the reflog
// file's own, not the date in its entry: that one is the committer date, which GIT_COMMITTER_DATE sets to anything. A reflog that gc
// rewrote looks newer, which only keeps a branch out. commonDir: `git rev-parse --git-common-dir`, resolved.
const lastMove = async ({ git, commonDir, branch }) => {
  const tip = String((await git(['reflog', 'show', '--format=%H', '-n', '1', `refs/heads/${branch}`])) || '').trim();
  if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(tip)) return null;
  try { return { tip, at: fs.statSync(path.join(commonDir, 'logs', 'refs', 'heads', ...branch.split('/'))).mtimeMs }; } catch { return null; }
};

// TASK-653 (decision-353): a branch that moved after its review began keeps its verdict when all that was added is merges of the main
// branch, each as git makes it by itself, or with conflicts resolved in the changelog and the docs only.
// The commit the review began on is the newest reflog entry of a whole second before `from` (ms). An entry's date can be set to
// anything, so that commit's own object file must be from before the review too; a packed one has no time of its own and is not known.
// Entries whose dates go back (a reset to an older commit under a set date) are not trusted either.
const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const MAX_CARRIED = 20;
const DOC_FILE = /^(?:CHANGELOG(?:\.(?:md|markdown|txt|rst|adoc))?|(?:backlog\/)?docs\/.+\.(?:md|markdown|txt|rst|adoc))$/i;
const reviewedTip = ({ commonDir, branch, tip, from }) => {
  try {
    const entries = fs.readFileSync(path.join(commonDir, 'logs', 'refs', 'heads', ...branch.split('/')), 'utf8').split('\n').filter(Boolean)
      .map((line) => /^[0-9a-f]+ ([0-9a-f]+) [^\t]*> (\d+) [+-]\d+(?:\t|$)/.exec(line));
    if (!entries.length || entries.some((entry) => !entry) || entries.at(-1)[1] !== tip) return '';
    if (entries.some((entry, i) => i > 0 && Number(entry[2]) < Number(entries[i - 1][2]))) return '';
    const found = entries.reverse().find((entry) => (Number(entry[2]) + 1) * 1000 <= from);
    if (!found || !SHA.test(found[1])) return '';
    return fs.statSync(path.join(commonDir, 'objects', found[1].slice(0, 2), found[1].slice(2))).mtimeMs <= from ? found[1] : '';
  } catch { return ''; }
};
// What a person changed in a merge beyond git's own result -> [] (nothing), the doc files whose conflicts were resolved, or null: a
// change elsewhere, one in a doc that had no conflict, or no answer. --format=%H: git's answer names the merge even when the diff is
// empty, so a failed command (an old git without --remerge-diff) is never read as a clean merge.
const handEdits = async (git, merge) => {
  const show = (...format) => git(['show', '--no-show-signature', '--no-notes', '--remerge-diff', '--format=%H', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=none', ...format, merge, '--']);
  const patch = (await show('--patch')).trim();
  if (patch === merge) return [];
  if (!patch.startsWith(`${merge}\n`)) return null;
  const parts = patch.split(/^diff --git /m).slice(1);
  if (!parts.length || !parts.every((part) => /^remerge CONFLICT /m.test(part))) return null;
  const names = (await show('--name-only', '-z')).split(/[\0\n]/).filter(Boolean);
  if (names.shift() !== merge || names.length !== parts.length || !names.every((name) => DOC_FILE.test(name))) return null;
  return names;
};
// -> { tip, merges (how many), docs: [files] } when the verdict stands for `tip`, else null. main: the branch `merge` merges into.
const carriedVerdict = async ({ git: ask, commonDir, branch, tip, from, main }) => {
  const git = async (args) => { try { return String((await ask(args)) || ''); } catch { return ''; } };
  const reviewed = main && from > 0 ? reviewedTip({ commonDir, branch, tip, from }) : '';
  if (!reviewed) return null;
  const docs = new Set();
  let at = tip, merges = 0;
  while (at !== reviewed) {
    if (merges === MAX_CARRIED) return null;
    const [self, first, second, ...more] = (await git(['rev-list', '--parents', '-n', '1', at, '--'])).trim().split(' ');
    if (self !== at || !second || more.length) return null; // a commit of its own, or a merge of several branches
    if ((await git(['merge-base', second, `refs/heads/${main}`])).trim() !== second) return null; // not a commit of main
    const edits = await handEdits(git, at);
    if (!edits) return null;
    edits.forEach((name) => docs.add(name));
    merges += 1;
    at = first;
  }
  return merges ? { tip, merges, docs: [...docs].sort() } : null;
};

// Why nothing may start now, or ''. machine: the server's reading (gateIds, level, guard); checks: checks.json; remote: the gate runs
// on the server, so only the guard (the load in danger) speaks for this computer. A full gate that falls to this computer anyway (a
// recheck, a distrusted runner) waits for the load itself (verify.js).
const holdOf = ({ machine = {}, checks = {}, mergeBusy = false, remote = false, now = Date.now(), settleMs = SETTLE_MS }) => {
  const gateIds = machine.gateIds || [];
  if (gateIds.length) {
    const waiting = waitingGates(gateIds, checks);
    const running = gateIds.filter((id) => !waiting.includes(id));
    return [running.length ? `a gate runs (${running.join(', ')})` : '', waiting.length ? `a gate waits for its turn (${waiting.join(', ')})` : ''].filter(Boolean).join(', ');
  }
  if (mergeBusy) return 'a merge is under way';
  if (machine.guard && machine.guard.active) return 'the load guard acts';
  // no reading yet counts as not safe: a gate missed now starts at the next look, a false start cannot be taken back
  if (!remote && machine.level !== 'safe') return `the load is ${machine.level || 'not known yet'}`;
  const lastEnd = Math.max(0, ...Object.values(checks).map((check) => ms(check && check.finishedAt)).filter((at) => at <= now));
  if (now - lastEnd < settleMs) return 'a gate ended a moment ago';
  return '';
};

const keyOf = (pairs) => pairs.map(({ task, branch, tip }) => `${task}:${branch}@${tip}`).sort().join(' ');

// `git worktree list --porcelain` -> a temporary worktree of `merge` is in use (lib/merge-owner.js): its process runs, or is not recorded.
// One whose folder is gone, or whose merge died (killed outside its gate), does not count: git never prunes a locked worktree, so it
// held every start for ever (TASK-644). probes: { alive(pid, start), exists(path) } for tests.
const mergeUnderWay = (porcelain, probes) => holdingMerges(porcelain, probes).length > 0;

// `git for-each-ref --format=%(refname:short)%00%(objectname) refs/heads` -> Map branch -> { tip }.
const refsOf = (text) => new Map(String(text || '').split('\n').filter(Boolean).map((line) => {
  const [name, tip] = line.split('\0');
  return [name, { tip }];
}));

// What `merge` printed -> { outcome: 'merged' | 'partly' | 'none' | 'not-run', merged, failed, left, pending, why, mainAlsoFails }. 'not-run': it refused,
// or stopped before it could say (a HEAD that moved, a gate with no result, a sleep): nothing is known of the tasks it did not settle.
const resultOf = (output, code) => {
  const lines = String(output || '').split('\n').map((line) => line.trim()).filter((line) => line.startsWith('merge: '));
  const summary = lines.map((line) => SUMMARY.exec(line)).filter(Boolean).pop();
  if (!summary) return { outcome: 'not-run', merged: [], failed: [], left: [], pending: [], mainAlsoFails: [], why: (lines.pop() || `merge ended with code ${code}`).replace(/^merge: /, '').slice(0, 160) };
  const [, , merged, failed, left, pending, stopped] = summary;
  // why each branch was left out, from its own line ("TASK-n left out: conflict: …"), for the coordinator's wake line (lib/work-events.js)
  const leftWhy = Object.fromEntries(lines.map((line) => /^merge: (TASK-\d+(?:\.\d+)*) left out: (.*)$/.exec(line)).filter(Boolean).map(([, task, why]) => [task, why.slice(0, 160)]));
  // tests a merge was not blamed for, because they fail on the protected branch too (lib/merge-batch.js, TASK-652)
  const mainAlsoFails = [...new Set(lines.map((line) => /^merge: also fails on \S+: (.*) \(not counted against .*\)$/.exec(line)).filter(Boolean).flatMap(([, names]) => names.split(' | ')))];
  const result = { merged: listOf(merged), failed: listOf(failed), left: listOf(left), pending: listOf(pending), why: stopped ? `stopped: ${stopped}` : '', leftWhy, mainAlsoFails };
  if (stopped) return { outcome: 'not-run', ...result };
  const outcome = code === 0 && !result.failed.length && !result.left.length && !result.pending.length ? 'merged' : result.merged.length ? 'partly' : 'none';
  return { outcome, ...result };
};

// deps: { stateDir, repo, enabled() -> bool, readState() -> { machine, pipeline, tasks }, readLines() -> «Ready now» lines, readAgents() -> rows,
//   remoteGate() -> the gate `merge` runs is the remote one,
//   readChecks() -> checks.json, git(args) -> stdout or null, protectedBranches() -> names, spawnMerge(args, logFd) -> child process,
//   feed(kind, ref, text), translate(language, key, vars) -> text, language, startOf(pid) -> its start time or '',
//   markMerged(runs, at) -> the rows of these builds now say that they only merged main (false: none was marked),
//   alive(pid, start) -> the same process still runs, now() -> ms, log(text),
//   mergeProbes -> { alive, exists } for the owners of merge worktrees (lib/merge-owner.js; default: the real process list and disk) }
const createAutoGate = (deps) => {
  const now = deps.now || (() => Date.now());
  const file = path.join(deps.stateDir, STATE_FILE);
  const logFile = path.join(deps.stateDir, LOG_FILE);
  const read = () => { try { const value = JSON.parse(fs.readFileSync(file, 'utf8')); return value && typeof value === 'object' ? value : {}; } catch { return {}; } };
  const write = (value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(value)}\n`);
    fs.renameSync(temp, file);
  };
  let child = null;
  let busy = false;
  let timer = null;
  let last = { at: '', why: 'not looked yet' };

  // The merges that hold the next start, as found now ([] when none): one feed line per set of them, once it held long enough.
  const noteMergeHold = (merges) => {
    const state = read();
    const key = merges.map(({ path: where, pid }) => `${where}@${pid}`).sort().join(' ');
    const held = state.mergeHold || null;
    if (!merges.length) { if (held) write({ ...state, mergeHold: null }); return; }
    if (!held || held.key !== key) { write({ ...state, mergeHold: { key, since: new Date(now()).toISOString() } }); return; }
    const unknown = merges.find((merge) => merge.state === 'unknown');
    const heldMs = now() - ms(held.since);
    if (held.told || heldMs < (unknown ? MERGE_TELL_UNKNOWN_MS : MERGE_TELL_LIVE_MS)) return;
    write({ ...state, mergeHold: { ...held, told: new Date(now()).toISOString() } });
    const minutes = Math.round(heldMs / 60000);
    const shown = unknown || merges[0];
    const vars = { minutes, pid: shown.pid, path: shown.path };
    if (unknown) deps.feed('warn', '', deps.translate(deps.language, 'autogate.feed.mergeUnknown', vars));
    else deps.feed('info', '', deps.translate(deps.language, 'autogate.feed.mergeHeld', vars));
  };

  const finish = (run, output, code) => {
    const result = resultOf(output, code);
    const named = (list) => list.join(', ') || '-';
    const kind = result.outcome === 'merged' ? 'done' : 'warn';
    const text = result.outcome === 'not-run'
      ? deps.translate(deps.language, 'autogate.feed.notRun', { tasks: named(run.tasks), why: result.why })
      : result.outcome === 'merged'
        ? deps.translate(deps.language, 'autogate.feed.merged', { tasks: named(result.merged) })
        : deps.translate(deps.language, 'autogate.feed.partly', { merged: named(result.merged), failed: named(result.failed), left: named(result.left), pending: named(result.pending) });
    const state = read();
    // the whole result is kept, so the coordinator's wake line (lib/work-events.js) says what ended without reading the feed's words
    const ended = { outcome: result.outcome, endedAt: new Date(now()).toISOString(), merged: result.merged, failed: result.failed, left: result.left, pending: result.pending, leftWhy: result.leftWhy, ...(result.why ? { why: result.why } : {}) };
    const tried = (state.tried || []).map((entry) => (entry.key === run.key && entry.at === run.startedAt ? { ...entry, ...ended } : entry));
    write({ ...state, running: null, tried });
    deps.feed(kind, run.tasks.length === 1 ? run.tasks[0] : '', text);
    if (result.mainAlsoFails.length) deps.feed('warn', '', deps.translate(deps.language, 'autogate.feed.mainAlsoFails', { tests: result.mainAlsoFails.slice(0, 5).join(' | ') + (result.mainAlsoFails.length > 5 ? ` (+${result.mainAlsoFails.length - 5})` : ''), tasks: named(result.merged) }));
    last = { at: new Date(now()).toISOString(), why: `ended: ${result.outcome}` };
  };

  // skipped: the reviewed tasks pickBatch left out of this batch, with why; kept with the set tried, so a start line can say it
  const start = (pairs, key, retry, skipped = []) => {
    const tasks = pairs.map(({ task }) => task);
    const state = read();
    const startedAt = new Date(now()).toISOString();
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    const fd = fs.openSync(logFile, 'w');
    let spawned;
    // the tips it picked: a branch that moved since is left out by `merge` itself
    try { spawned = deps.spawnMerge([...pairs.map(({ task, branch }) => `${task}:${branch}`), ...pairs.map(({ task, tip }) => `--tip=${task}:${tip}`)], fd); } finally { fs.closeSync(fd); }
    const run = { pid: spawned.pid, procStart: spawned.pid ? deps.startOf(spawned.pid) || '' : '', startFormat: START_FORMAT, key, tasks, startedAt };
    // listened to before anything else can throw: a spawn error with no listener would end the server (TASK-672, audit P4-F2)
    let settled = false;
    const end = (code) => {
      if (settled) return;
      settled = true;
      child = null;
      let output = '';
      try { output = fs.readFileSync(logFile, 'utf8'); } catch { /* nothing printed */ }
      try { finish(run, output, code); } catch (e) { deps.log(`auto gate failed: ${e && e.message}`); }
    };
    spawned.on('error', () => end(-1));
    spawned.on('close', (code) => end(code));
    child = spawned;
    // written before anything can end: a set that was started is never started again, whatever becomes of this server. A state that
    // cannot be written (a full disk) stops the batch: one nobody records would be started again at each look
    const lane = deps.remoteGate && deps.remoteGate() ? 'remote' : 'local';
    try {
      write({ ...state, running: run, tried: [...(state.tried || []), { key, tasks, at: startedAt, lane, ...(skipped.length ? { skipped: skipped.slice(0, 20) } : {}), ...(retry ? { retry: true } : {}) }].slice(-MAX_TRIED) });
    } catch (error) {
      try { spawned.kill(); } catch { /* ended already */ }
      throw error;
    }
    deps.feed('info', tasks.length === 1 ? tasks[0] : '', deps.translate(deps.language, 'autogate.feed.start', { tasks: tasks.join(', ') }));
    // a verdict that stands although the branch moved is said once, at the set's first start
    for (const { task, branch, carried } of retry ? [] : pairs.filter((pair) => pair.carried)) {
      const vars = { task, branch, merges: carried.merges, files: carried.docs.join(', ') };
      deps.feed('info', task, carried.docs.length ? deps.translate(deps.language, 'autogate.feed.carriedDocs', vars) : deps.translate(deps.language, 'autogate.feed.carried', vars));
    }
    last = { at: startedAt, why: `started: ${tasks.join(', ')}` };
  };

  // An agent that merged main into a reviewed branch is recorded as a build, which sends the task back to its review. When git says the
  // branch got nothing but such merges since that review (carriedVerdict), its row is marked, and the task waits for its gate again
  // (lib/task-stage.js onlyMergedMain). An agent on several tasks is not marked: its other branches were not looked at. -> tasks marked.
  const keepReviews = async (snapshot) => {
    const rows = ((snapshot && snapshot.pipeline && snapshot.pipeline.rows) || []).filter((row) => row.step === 1 && row.state === 'wait' && !row.local && isBranchName(String(row.branch || '')));
    if (!rows.length || !deps.markMerged) return [];
    const agents = deps.readAgents() || [], protectedBranches = deps.protectedBranches(), kept = [];
    let main = null, commonDir = '';
    for (const row of rows) {
      const task = idOf(row.id), branch = String(row.branch);
      const sorted = stageRuns(agents.filter((agent) => agent && tasksOf(agent).includes(task)));
      const builds = sorted.slice(0, Math.max(0, sorted.findIndex((run) => run.role === 'reviewer')));
      if (!builds.length || protectedBranches.includes(branch) || builds.some((run) => run.status !== 'done' || tasksOf(run).length !== 1)) continue;
      const { from } = reviewedOf(sorted.slice(builds.length));
      if (!from) continue;
      if (main === null) {
        main = String((await deps.git(['symbolic-ref', '--short', 'HEAD'])) || '').trim();
        commonDir = path.resolve(deps.repo, String((await deps.git(['rev-parse', '--git-common-dir'])) || '').trim() || '.git');
      }
      if (!protectedBranches.includes(main)) break;
      const move = await lastMove({ git: deps.git, commonDir, branch });
      if (!move || !(await carriedVerdict({ git: deps.git, commonDir, branch, tip: move.tip, from, main }))) continue;
      if (deps.markMerged(builds, new Date(now()).toISOString())) kept.push(task);
    }
    return kept;
  };

  // git >= 2.45 can keep the refs as reftable: then a branch has no reflog file of its own, lastMove knows no time, and nothing would
  // ever be gated. Said once in the feed (again after it was switched back and again).
  const usesReftable = async () => {
    const is = String((await deps.git(['rev-parse', '--show-ref-format'])) || '').trim() === 'reftable';
    const state = read();
    if (is === Boolean(state.reftableTold)) return is;
    write({ ...state, reftableTold: is });
    if (is) deps.feed('warn', '', deps.translate(deps.language, 'autogate.feed.reftable', {}));
    return is;
  };

  const look = async () => {
    if (!deps.enabled()) return 'off';
    if (child) return 'its batch runs';
    const state = read();
    if (state.running && state.running.pid) {
      const alive = deps.alive(state.running.pid, state.running.procStart, state.running.startFormat); // null: cannot be told
      const unverified = alive === null;
      // never a second merge on a guess, but not for ever: no batch is older than any gate can be (as gate-lock's holderAlive)
      if (alive === true || (unverified && !(now() - Date.parse(state.running.startedAt) > MAX_UNVERIFIED_HOLD_MS))) return 'a batch of an earlier server runs';
      const endedAt = new Date(now()).toISOString();
      const tried = (state.tried || []).map((entry) => (entry.key === state.running.key && entry.at === state.running.startedAt && !entry.outcome ? { ...entry, outcome: 'unknown', endedAt } : entry));
      write({ ...state, running: null, tried });
      const vars = { tasks: (state.running.tasks || []).join(', ') || '-', log: LOG_FILE };
      deps.feed('warn', '', unverified
        ? deps.translate(deps.language, 'autogate.feed.unverified', { pid: state.running.pid, hours: MAX_UNVERIFIED_HOLD_MS / 3600000, ...vars })
        : deps.translate(deps.language, 'autogate.feed.unknown', vars));
    }
    const snapshot = await deps.readState();
    const machine = (snapshot && snapshot.machine) || {};
    const checks = deps.readChecks() || {};
    const kept = await keepReviews(snapshot);
    // the snapshot is from before the marks: the next look sees these tasks at their gate
    if (kept.length) return `only main was merged after the review: ${kept.join(', ')}`;
    const early = holdOf({ machine, checks, remote: Boolean(deps.remoteGate && deps.remoteGate()), now: now() });
    if (early) return early;
    const lines = (await deps.readLines()).filter((line) => line && line.action === 'task-gate');
    if (!lines.length) return 'no branch waits for a gate';
    if (await usesReftable()) return 'the repository keeps its refs as reftable: a branch\'s last move cannot be read';
    const merges = holdingMerges(await deps.git(['worktree', 'list', '--porcelain']), deps.mergeProbes);
    noteMergeHold(merges);
    if (merges.length) return 'a merge is under way';
    const refs = refsOf(await deps.git(['for-each-ref', '--format=%(refname:short)%00%(objectname)', 'refs/heads']));
    const rows = (snapshot.pipeline && snapshot.pipeline.rows) || [];
    const moves = new Map();
    const commonDir = path.resolve(deps.repo, String((await deps.git(['rev-parse', '--git-common-dir'])) || '').trim() || '.git');
    for (const branch of branchesToRead(lines, rows).filter((name) => refs.has(name) && isBranchName(name))) {
      const move = await lastMove({ git: deps.git, commonDir, branch });
      if (move) moves.set(branch, move);
    }
    const agents = deps.readAgents() || [], protectedBranches = deps.protectedBranches();
    const listed = new Set(lines.map((line) => idOf(line.item)));
    const carried = new Map();
    let main = null; // the main checkout's branch, which `merge` merges into; asked only when a branch moved after its review
    for (const row of rows.filter((one) => listed.has(idOf(one.id)) && moves.has(String(one.branch)))) {
      const task = idOf(row.id), branch = String(row.branch), move = moves.get(branch);
      const { from } = reviewedOf(agents.filter((agent) => agent && tasksOf(agent).includes(task)));
      if (!from || move.at <= from) continue;
      if (main === null) main = String((await deps.git(['symbolic-ref', '--short', 'HEAD'])) || '').trim();
      if (!protectedBranches.includes(main)) break;
      const kept = await carriedVerdict({ git: deps.git, commonDir, branch, tip: move.tip, from, main });
      if (kept) carried.set(task, { ...kept, from });
    }
    const { pairs, skipped } = pickBatch({
      lines, rows, tasks: snapshot.tasks || [], agents, refs, moves, carried, protectedBranches, now: now(),
    });
    if (!pairs.length) return skipped.length ? `nothing to gate: ${skipped.map(({ task, why }) => `${task} ${why}`).join('; ')}` : 'no branch waits for a gate';
    const key = keyOf(pairs);
    const before = (read().tried || []).filter((entry) => entry.key === key);
    const sinceEnd = before.length === 1 ? now() - ms(before[0].endedAt) : 0;
    const retry = before.length === 1 && before[0].outcome === 'not-run' && (sinceEnd < 0 || sinceEnd >= RETRY_AFTER_MS);
    if (before.length && !retry) return `tried already: ${pairs.map(({ task }) => task).join(', ')}`;
    if (!deps.enabled()) return 'off';
    start(pairs, key, retry, skipped);
    return 'started';
  };

  // -> what it found, in a few words (also kept for status()). Never two looks at once.
  const tick = async () => {
    if (busy) return 'busy';
    busy = true;
    try {
      const why = await look();
      if (why !== 'started') last = { at: new Date(now()).toISOString(), why };
      return why;
    } catch (e) { deps.log(`auto gate failed: ${e && e.message}`); return 'failed'; }
    finally { busy = false; }
  };
  const begin = (everyMs = TICK_MS) => { timer = setInterval(() => { tick(); }, everyMs); timer.unref?.(); };
  const stop = () => clearInterval(timer);
  const status = () => ({ ...last, running: Boolean(child) });
  return { tick, begin, stop, status, running: () => child };
};

// The command itself, as the coordinator runs it, with the server's own config file. Its output (and its gate's) goes to the log file fd.
// detached: a Ctrl-C to the server's terminal does not reach a gate; a batch that outlives its server is found again by its pid.
const CLI_FILE = path.join(__dirname, '..', '..', 'cli', 'agentdesk.js');
const mergeSpawner = ({ repo, configFile, env = process.env }) => (args, fd) => spawn(process.execPath, [...require('./no-debugger').NO_DEBUGGER, CLI_FILE, 'merge', ...args], {
  cwd: repo, env: { ...env, AGENTDESK_CONFIG: configFile }, stdio: ['ignore', fd, fd], detached: true, windowsHide: true,
});

// The live agents.json rows, and the recently archived ones that are not live any more: a done reviewer row is archived 24 h after its
// last update, each row by its own time, so an older review with `changes` could leave while a newer `pass` on the same tip stayed, and
// the branch became gateable (TASK-644, audit A4-15). A live row wins over an archived one with the same id. archived(): may throw.
const withArchived = (live, archived) => {
  let old = [];
  try { old = archived() || []; } catch { /* no archive to read: the live rows alone, as before */ }
  const ids = new Set(live.map((row) => row && row.id).filter(Boolean));
  return [...live, ...old.filter((row) => row && row.id && !ids.has(row.id))];
};

// Marks finished builds in agents.json as merges of main only. A row that changed since it was read (resumed, archived) is left alone.
const markMerged = (stateDir, runs, at) => {
  let marked = 0;
  require('./safe-write').updateJson(path.join(stateDir, 'agents.json'), (agents) => {
    for (const { id, updatedAt } of runs) {
      const row = agents[id];
      if (row && row.status === 'done' && row.updatedAt === updatedAt) { row.mainMergeOnly = at; marked += 1; }
    }
  });
  return marked > 0;
};

// The server's parts that need no state of its own: the switch (read again each time), the records, the branches, the feed.
const serverDeps = ({ stateDir, configFile, repo, language, translate, env, startTime }) => {
  const { readSwitch } = require('./config');
  const { protectedBranchesIn } = require('./branch-name');
  const { readPlainFile } = require('./project-file');
  const { readStateJsonOr } = require('./state-file');
  const { appendFeedLine } = require('./safe-write');
  const { pidAlive } = require('./pid-alive');
  const { startOf, sameStart } = require('./platform');
  const crypto = require('crypto');
  return {
    stateDir, repo,
    enabled: () => { try { return readSwitch(configFile, 'autoGate', false).enabled; } catch { return false; } }, // half written: off until it reads
    // as lib/merge-guarded.js gateFor picks the gate: a real true only
    remoteGate: () => { try { return JSON.parse(readPlainFile(configFile)).gate?.remote?.enabled === true; } catch { return false; } },
    readAgents: () => withArchived(Object.values(readStateJsonOr(path.join(stateDir, 'agents.json'), {})), () => require('./archive-agents').recentRows()),
    markMerged: (runs, at) => markMerged(stateDir, runs, at),
    readChecks: () => readStateJsonOr(path.join(stateDir, 'checks.json'), {}),
    protectedBranches: () => { try { return protectedBranchesIn(JSON.parse(readPlainFile(configFile))); } catch { return ['main']; } },
    spawnMerge: mergeSpawner({ repo, configFile, env }),
    feed: (kind, ref, text) => appendFeedLine(path.join(stateDir, 'feed.jsonl'), { id: crypto.randomBytes(6).toString('hex'), at: new Date().toISOString(), kind, ref, text, auto: true, ...(kind === 'info' ? { routine: true } : {}) }),
    translate, language,
    startOf: (pid) => { try { return startOf(pid) || ''; } catch { return ''; } },
    // a pid that now belongs to another process (its start time differs) is no batch of ours; null: not known (no start time, or sameStart)
    alive: (pid, start, format) => (pidAlive(pid) ? sameStart(start, (startTime || startOf)(pid), format) : false),
    log: (text) => console.error(text),
  };
};

module.exports = { createAutoGate, serverDeps, withArchived, mergeSpawner, pickBatch, gateHoldOf, reviewedOf, lastMove, carriedVerdict, markMerged, branchesToRead, RETRY_AFTER_MS, holdOf, keyOf, verdictOf, mergeUnderWay, refsOf, resultOf, STATE_FILE, LOG_FILE, SETTLE_MS, MAX_BATCH };
