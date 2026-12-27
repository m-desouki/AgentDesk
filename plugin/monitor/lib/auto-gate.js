// The server starts the next gate by itself (TASK-550): when no gate runs and reviewed branches wait for theirs, it runs the same
// command the coordinator would, `agentdesk merge TASK-a:<branch-a> TASK-b:<branch-b> …` (lib/merge-batch.js: one full gate, a fail
// bisects and names the failing task, a conflict leaves that task out). Off unless monitor.json says "autoGate": true; the switch is
// read again before each start, so turning it off needs no restart (a batch already running ends as it would by hand).
//
// A branch goes in only when all of these hold:
//   - «Ready now» lists its task with the step "task gate" (lib/scheduler: nothing holds it, no owner decision, no open dependency);
//   - its row on the Work tab waits for the gate (step 2, not queued, not stopped on purpose, not waiting on another task), the task has
//     no `hold` label, and the row names the branch;
//   - the newest build or review run of the task is a reviewer that ended with the verdict `pass` (monitor_review_verdict). No verdict,
//     or `changes`, and the branch is never gated from here;
//   - nothing landed on the branch after that verdict (its tip's commit time is not later than the verdict), and the verdict is at
//     least SETTLE_MS old, so a coordinator who acts on it at once goes first.
// And it starts nothing while: a gate of this project runs (its lock), a `merge` builds or tests in a temporary worktree, this server's
// own batch runs (or an earlier server's, by its pid), the load is not `safe` or the load guard acts (lib/load-guard.js), or the last
// gate ended less than SETTLE_MS ago.
// One try per set of branch tips: the set (task, branch, tip of each) is written down before the start and never started again. A
// batch that failed or did not run comes back only when a branch moves or the set changes. Every start and every end is a feed line.
// While a batch runs, a tick reads one small file and returns: no git, no process list.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { stageRuns } = require('./task-stage');
const { tasksOf } = require('./agent-tasks');
const { hasLabel, LABEL } = require('./scheduler/rules');

const STATE_FILE = 'auto-gate.json';
const LOG_FILE = path.join('logs', 'auto-gate.log');
const TICK_MS = 30 * 1000;
const SETTLE_MS = 2 * 60 * 1000;
const MAX_BATCH = 6;
const MAX_TRIED = 50;
// the lock reasons of lib/merge-guarded.js and lib/merge-batch.js on their temporary worktrees
const MERGE_WORKTREE = /^locked .*\bmerges?\b.*\b(?:tested|built) here$/;
const SUMMARY = /^merge: (\d+) gate run\(s\); merged: (.*?); failing: (.*?); left out: (.*?)(?:; not tried: (.*))?$/;

const ms = (iso) => Date.parse(String(iso || '')) || 0;
const idOf = (value) => String(value || '').toUpperCase();
const listOf = (text) => (!text || text === 'none' ? [] : text.split(', ').filter(Boolean));

// A verdict on a reviewer that was resumed afterwards is from before (agent.js hasVerdict).
const hasVerdict = (row) => Boolean(row.verdict) && !(row.resumedAt && String(row.verdictAt || '') < row.resumedAt);
// The verdict of the run that says where the task stands: { verdict, at }, or null when that run is no finished review with one.
const verdictOf = (runs) => {
  const last = stageRuns(runs)[0];
  if (!last || last.role !== 'reviewer' || last.status !== 'done' || !hasVerdict(last)) return null;
  return { verdict: String(last.verdict), at: String(last.verdictAt || last.updatedAt || '') };
};

// lines: «Ready now» lines, ready first (each { item, action }); rows: the Work tab's rows; tasks: backlog tasks; agents: agents.json rows;
// refs: Map branch -> { tip, at (ms, the tip's commit time) }. -> { pairs: [{ task, branch, tip }], skipped: [{ task, why }] }. Pure.
const pickBatch = ({ lines = [], rows = [], tasks = [], agents = [], refs = new Map(), protectedBranches = ['main'], now = Date.now(), settleMs = SETTLE_MS, maxBatch = MAX_BATCH }) => {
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
    if (row.queued) { skip('a gate of it waits for the machine'); continue; }
    if (row.stopped) { skip('its last gate was stopped on purpose'); continue; }
    if (row.waitingOn) { skip(`it waits on ${row.waitingOn}`); continue; }
    if (hasLabel(taskOf.get(task), LABEL.hold)) { skip('it is held'); continue; }
    const branch = String(row.branch || '');
    if (!branch || protectedBranches.includes(branch)) { skip('no branch of its own'); continue; }
    const ref = refs.get(branch);
    if (!ref || !ref.tip) { skip(`no branch ${branch}`); continue; }
    const verdict = verdictOf(agents.filter((agent) => agent && tasksOf(agent).includes(task)));
    if (!verdict) { skip('no recorded review verdict'); continue; }
    if (verdict.verdict !== 'pass') { skip(`the review verdict is ${verdict.verdict}`); continue; }
    const verdictAt = ms(verdict.at);
    if (!verdictAt || !(ref.at > 0) || ref.at > verdictAt) { skip('commits after the review'); continue; }
    if (now - verdictAt < settleMs) { skip('reviewed a moment ago'); continue; }
    if (pairs.some((pair) => pair.branch === branch)) { skip(`${branch} is in the batch already`); continue; }
    if (pairs.length >= maxBatch) { skip('the batch is full'); continue; }
    pairs.push({ task, branch, tip: ref.tip });
  }
  return { pairs, skipped };
};

// Why nothing may start now, or ''. machine: the server's reading (gateIds, level, guard); checks: checks.json.
const holdOf = ({ machine = {}, checks = {}, mergeBusy = false, now = Date.now(), settleMs = SETTLE_MS }) => {
  if ((machine.gateIds || []).length) return `a gate runs (${machine.gateIds.join(', ')})`;
  if (mergeBusy) return 'a merge is under way';
  if (machine.guard && machine.guard.active) return 'the load guard acts';
  if (machine.level && machine.level !== 'safe') return `the load is ${machine.level}`;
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

// `git for-each-ref --format=%(refname:short)%00%(objectname)%00%(committerdate:unix) refs/heads` -> Map branch -> { tip, at }.
const refsOf = (text) => new Map(String(text || '').split('\n').filter(Boolean).map((line) => {
  const [name, tip, unix] = line.split('\0');
  return [name, { tip, at: Number(unix) * 1000 || 0 }];
}));

// What `merge` printed -> { outcome: 'merged' | 'partly' | 'none' | 'not-run', merged, failed, left, pending, why }.
const resultOf = (output, code) => {
  const lines = String(output || '').split('\n').map((line) => line.trim()).filter((line) => line.startsWith('merge: '));
  const summary = lines.map((line) => SUMMARY.exec(line)).filter(Boolean).pop();
  if (!summary) return { outcome: 'not-run', merged: [], failed: [], left: [], pending: [], why: (lines.pop() || `merge ended with code ${code}`).replace(/^merge: /, '').slice(0, 160) };
  const [, , merged, failed, left, pending] = summary;
  const result = { merged: listOf(merged), failed: listOf(failed), left: listOf(left), pending: listOf(pending), why: '' };
  const outcome = code === 0 && !result.failed.length && !result.left.length && !result.pending.length ? 'merged' : result.merged.length ? 'partly' : 'none';
  return { outcome, ...result };
};

// deps: { stateDir, enabled() -> bool, readState() -> { machine, pipeline, tasks }, readLines() -> «Ready now» lines, readAgents() -> rows,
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
    const tried = (state.tried || []).map((entry) => (entry.key === run.key ? { ...entry, outcome: result.outcome, endedAt: new Date(now()).toISOString() } : entry));
    write({ ...state, running: null, tried });
    deps.feed(kind, run.tasks.length === 1 ? run.tasks[0] : '', text);
    last = { at: new Date(now()).toISOString(), why: `ended: ${result.outcome}` };
  };

  const start = (pairs, key) => {
    const tasks = pairs.map(({ task }) => task);
    const state = read();
    const startedAt = new Date(now()).toISOString();
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    const fd = fs.openSync(logFile, 'w');
    let spawned;
    try { spawned = deps.spawnMerge(pairs.map(({ task, branch }) => `${task}:${branch}`), fd); } finally { fs.closeSync(fd); }
    const run = { pid: spawned.pid, procStart: spawned.pid ? deps.startOf(spawned.pid) || '' : '', key, tasks, startedAt };
    // written before anything can end: a set that was started is never started again, whatever becomes of this server
    write({ ...state, running: run, tried: [...(state.tried || []), { key, tasks, at: startedAt }].slice(-MAX_TRIED) });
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
      write({ ...state, running: null });
      deps.feed('warn', '', deps.translate(deps.language, 'autogate.feed.unknown', { tasks: (state.running.tasks || []).join(', ') || '-', log: LOG_FILE }));
    }
    const snapshot = await deps.readState();
    const machine = (snapshot && snapshot.machine) || {};
    const checks = deps.readChecks() || {};
    const early = holdOf({ machine, checks, now: now() });
    if (early) return early;
    const lines = (await deps.readLines()).filter((line) => line && line.action === 'task-gate');
    if (!lines.length) return 'no branch waits for a gate';
    if (mergeUnderWay(await deps.git(['worktree', 'list', '--porcelain']))) return 'a merge is under way';
    const refs = refsOf(await deps.git(['for-each-ref', '--format=%(refname:short)%00%(objectname)%00%(committerdate:unix)', 'refs/heads']));
    const { pairs, skipped } = pickBatch({
      lines, rows: (snapshot.pipeline && snapshot.pipeline.rows) || [], tasks: snapshot.tasks || [], agents: deps.readAgents() || [],
      refs, protectedBranches: deps.protectedBranches(), now: now(),
    });
    if (!pairs.length) return skipped.length ? `nothing to gate: ${skipped.map(({ task, why }) => `${task} ${why}`).join('; ')}` : 'no branch waits for a gate';
    const key = keyOf(pairs);
    if ((read().tried || []).some((entry) => entry.key === key)) return `tried already: ${pairs.map(({ task }) => task).join(', ')}`;
    if (!deps.enabled()) return 'off';
    start(pairs, key);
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
    stateDir,
    enabled: () => { try { return readSwitch(configFile, 'autoGate', false).enabled; } catch { return false; } }, // half written: off until it reads
    readAgents: () => Object.values(readStateJsonOr(path.join(stateDir, 'agents.json'), {})),
    readChecks: () => readStateJsonOr(path.join(stateDir, 'checks.json'), {}),
    protectedBranches: () => { try { return protectedBranchesIn(JSON.parse(readPlainFile(configFile))); } catch { return ['main']; } },
    spawnMerge: mergeSpawner({ repo, configFile, env }),
    feed: (kind, ref, text) => appendFeedLine(path.join(stateDir, 'feed.jsonl'), { id: crypto.randomBytes(6).toString('hex'), at: new Date().toISOString(), kind, ref, text }),
    translate, language,
    startOf: (pid) => { try { return startOf(pid) || ''; } catch { return ''; } },
    // a pid that now belongs to another process (its start time differs) is no batch of ours
    alive: (pid, start) => pidAlive(pid) && (!start || startOf(pid) === start),
    log: (text) => console.error(text),
  };
};

module.exports = { createAutoGate, serverDeps, mergeSpawner, pickBatch, holdOf, keyOf, verdictOf, mergeUnderWay, refsOf, resultOf, STATE_FILE, LOG_FILE, SETTLE_MS, MAX_BATCH };
