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
//     file was last written before: lastMove),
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

const STATE_FILE = 'auto-gate.json';
const LOG_FILE = path.join('logs', 'auto-gate.log');
const TICK_MS = 30 * 1000;
const SETTLE_MS = 2 * 60 * 1000;
const MAX_BATCH = 6;
const MAX_TRIED = 50;
// the lock reasons of lib/merge-guarded.js and lib/merge-batch.js on their temporary worktrees
const MERGE_WORKTREE = /^locked .*\bmerges?\b.*\b(?:tested|built) here$/;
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
// reset to an older commit, all count, whatever date the commit carries. -> { pairs: [{ task, branch, tip }], skipped: [{ task, why }] }. Pure.
const pickBatch = ({ lines = [], rows = [], tasks = [], agents = [], refs = new Map(), moves = new Map(), protectedBranches = ['main'], now = Date.now(), settleMs = SETTLE_MS, maxBatch = MAX_BATCH }) => {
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
    if (!reviewed.from || move.at > reviewed.from) { skip(`${branch} moved after its review began`); continue; }
    if (!reviewed.at || now - reviewed.at < settleMs) { skip('reviewed a moment ago'); continue; }
    if (pairs.some((pair) => pair.branch === branch)) { skip(`${branch} is in the batch already`); continue; }
    if (pairs.length >= maxBatch) { skip('the batch is full'); continue; }
    pairs.push({ task, branch, tip: ref.tip });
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
  const lastEnd = Math.max(0, ...Object.values(checks).map((check) => ms(check && check.finishedAt)));
  if (now - lastEnd < settleMs) return 'a gate ended a moment ago';
  return '';
};

const keyOf = (pairs) => pairs.map(({ task, branch, tip }) => `${task}:${branch}@${tip}`).sort().join(' ');

// `git worktree list --porcelain` -> a temporary worktree of `merge` is there (one whose folder is gone does not count).
const mergeUnderWay = (porcelain) => String(porcelain || '').split(/\n\s*\n/).some((block) => {
  const lines = block.split('\n');
  return lines.some((line) => MERGE_WORKTREE.test(line)) && !lines.some((line) => line.startsWith('prunable'));
});

// `git for-each-ref --format=%(refname:short)%00%(objectname) refs/heads` -> Map branch -> { tip }.
const refsOf = (text) => new Map(String(text || '').split('\n').filter(Boolean).map((line) => {
  const [name, tip] = line.split('\0');
  return [name, { tip }];
}));

// What `merge` printed -> { outcome: 'merged' | 'partly' | 'none' | 'not-run', merged, failed, left, pending, why }. 'not-run': it refused,
// or stopped before it could say (a HEAD that moved, a gate with no result, a sleep): nothing is known of the tasks it did not settle.
const resultOf = (output, code) => {
  const lines = String(output || '').split('\n').map((line) => line.trim()).filter((line) => line.startsWith('merge: '));
  const summary = lines.map((line) => SUMMARY.exec(line)).filter(Boolean).pop();
  if (!summary) return { outcome: 'not-run', merged: [], failed: [], left: [], pending: [], why: (lines.pop() || `merge ended with code ${code}`).replace(/^merge: /, '').slice(0, 160) };
  const [, , merged, failed, left, pending, stopped] = summary;
  // why each branch was left out, from its own line ("TASK-n left out: conflict: …"), for the coordinator's wake line (lib/work-events.js)
  const leftWhy = Object.fromEntries(lines.map((line) => /^merge: (TASK-\d+(?:\.\d+)*) left out: (.*)$/.exec(line)).filter(Boolean).map(([, task, why]) => [task, why.slice(0, 160)]));
  const result = { merged: listOf(merged), failed: listOf(failed), left: listOf(left), pending: listOf(pending), why: stopped ? `stopped: ${stopped}` : '', leftWhy };
  if (stopped) return { outcome: 'not-run', ...result };
  const outcome = code === 0 && !result.failed.length && !result.left.length && !result.pending.length ? 'merged' : result.merged.length ? 'partly' : 'none';
  return { outcome, ...result };
};

// deps: { stateDir, repo, enabled() -> bool, readState() -> { machine, pipeline, tasks }, readLines() -> «Ready now» lines, readAgents() -> rows,
//   remoteGate() -> the gate `merge` runs is the remote one,
//   readChecks() -> checks.json, git(args) -> stdout or null, protectedBranches() -> names, spawnMerge(args, logFd) -> child process,
//   feed(kind, ref, text), translate(language, key, vars) -> text, language, startOf(pid) -> its start time or '',
//   alive(pid, start) -> the same process still runs, now() -> ms, log(text) }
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
    const run = { pid: spawned.pid, procStart: spawned.pid ? deps.startOf(spawned.pid) || '' : '', key, tasks, startedAt };
    // written before anything can end: a set that was started is never started again, whatever becomes of this server
    const lane = deps.remoteGate && deps.remoteGate() ? 'remote' : 'local';
    write({ ...state, running: run, tried: [...(state.tried || []), { key, tasks, at: startedAt, lane, ...(skipped.length ? { skipped: skipped.slice(0, 20) } : {}), ...(retry ? { retry: true } : {}) }].slice(-MAX_TRIED) });
    child = spawned;
    deps.feed('info', tasks.length === 1 ? tasks[0] : '', deps.translate(deps.language, 'autogate.feed.start', { tasks: tasks.join(', ') }));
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
    last = { at: startedAt, why: `started: ${tasks.join(', ')}` };
  };

  const look = async () => {
    if (!deps.enabled()) return 'off';
    if (child) return 'its batch runs';
    const state = read();
    if (state.running && state.running.pid) {
      if (deps.alive(state.running.pid, state.running.procStart)) return 'a batch of an earlier server runs';
      const endedAt = new Date(now()).toISOString();
      const tried = (state.tried || []).map((entry) => (entry.key === state.running.key && entry.at === state.running.startedAt && !entry.outcome ? { ...entry, outcome: 'unknown', endedAt } : entry));
      write({ ...state, running: null, tried });
      deps.feed('warn', '', deps.translate(deps.language, 'autogate.feed.unknown', { tasks: (state.running.tasks || []).join(', ') || '-', log: LOG_FILE }));
    }
    const snapshot = await deps.readState();
    const machine = (snapshot && snapshot.machine) || {};
    const checks = deps.readChecks() || {};
    const early = holdOf({ machine, checks, remote: Boolean(deps.remoteGate && deps.remoteGate()), now: now() });
    if (early) return early;
    const lines = (await deps.readLines()).filter((line) => line && line.action === 'task-gate');
    if (!lines.length) return 'no branch waits for a gate';
    if (mergeUnderWay(await deps.git(['worktree', 'list', '--porcelain']))) return 'a merge is under way';
    const refs = refsOf(await deps.git(['for-each-ref', '--format=%(refname:short)%00%(objectname)', 'refs/heads']));
    const rows = (snapshot.pipeline && snapshot.pipeline.rows) || [];
    const moves = new Map();
    const commonDir = path.resolve(deps.repo, String((await deps.git(['rev-parse', '--git-common-dir'])) || '').trim() || '.git');
    for (const branch of branchesToRead(lines, rows).filter((name) => refs.has(name) && isBranchName(name))) {
      const move = await lastMove({ git: deps.git, commonDir, branch });
      if (move) moves.set(branch, move);
    }
    const { pairs, skipped } = pickBatch({
      lines, rows, tasks: snapshot.tasks || [], agents: deps.readAgents() || [], refs, moves, protectedBranches: deps.protectedBranches(), now: now(),
    });
    if (!pairs.length) return skipped.length ? `nothing to gate: ${skipped.map(({ task, why }) => `${task} ${why}`).join('; ')}` : 'no branch waits for a gate';
    const key = keyOf(pairs);
    const before = (read().tried || []).filter((entry) => entry.key === key);
    const retry = before.length === 1 && before[0].outcome === 'not-run' && now() - ms(before[0].endedAt) >= RETRY_AFTER_MS;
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
  cwd: repo, env: { ...env, AGENTDESK_CONFIG: configFile }, stdio: ['ignore', fd, fd], detached: true,
});

// The server's parts that need no state of its own: the switch (read again each time), the records, the branches, the feed.
const serverDeps = ({ stateDir, configFile, repo, language, translate, env }) => {
  const { readSwitch } = require('./config');
  const { protectedBranchesIn } = require('./branch-name');
  const { readPlainFile } = require('./project-file');
  const { readStateJsonOr } = require('./state-file');
  const { appendFeedLine } = require('./safe-write');
  const { pidAlive } = require('./pid-alive');
  const { startOf } = require('./platform');
  const crypto = require('crypto');
  return {
    stateDir, repo,
    enabled: () => { try { return readSwitch(configFile, 'autoGate', false).enabled; } catch { return false; } }, // half written: off until it reads
    // as lib/merge-guarded.js gateFor picks the gate: a real true only
    remoteGate: () => { try { return JSON.parse(readPlainFile(configFile)).gate?.remote?.enabled === true; } catch { return false; } },
    readAgents: () => Object.values(readStateJsonOr(path.join(stateDir, 'agents.json'), {})),
    readChecks: () => readStateJsonOr(path.join(stateDir, 'checks.json'), {}),
    protectedBranches: () => { try { return protectedBranchesIn(JSON.parse(readPlainFile(configFile))); } catch { return ['main']; } },
    spawnMerge: mergeSpawner({ repo, configFile, env }),
    feed: (kind, ref, text) => appendFeedLine(path.join(stateDir, 'feed.jsonl'), { id: crypto.randomBytes(6).toString('hex'), at: new Date().toISOString(), kind, ref, text, auto: true, ...(kind === 'info' ? { routine: true } : {}) }),
    translate, language,
    startOf: (pid) => { try { return startOf(pid) || ''; } catch { return ''; } },
    // a pid that now belongs to another process (its start time differs) is no batch of ours
    alive: (pid, start) => pidAlive(pid) && (!start || startOf(pid) === start),
    log: (text) => console.error(text),
  };
};

module.exports = { createAutoGate, serverDeps, mergeSpawner, pickBatch, gateHoldOf, reviewedOf, lastMove, branchesToRead, RETRY_AFTER_MS, holdOf, keyOf, verdictOf, mergeUnderWay, refsOf, resultOf, STATE_FILE, LOG_FILE, SETTLE_MS, MAX_BATCH };
