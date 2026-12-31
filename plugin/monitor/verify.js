// Automatic acceptance check: runs the project's gate command (gate.lanes in .claude/monitor.json) and records the result for a task.
// Usage: node monitor/verify.js <TASK-ID|MAIN> [checkoutPath]   (default checkout: the project's main repo)
// Exit code matches the check, so a task is only "done" when this passes.
// 5: the machine slept while the tests ran and the gate did not pass. That is no verdict on the code: run it again.
// Results are cached by git tree hash (HEAD^{tree}). A clean worktree whose tree already passed
// is recorded as passed without re-running (e.g. main right after a merge whose tree was gated on the branch).
// Only passes are cached; a dirty worktree (tracked changes or untracked files) always runs and never writes the cache.
// Set AGENTDESK_GATE_NO_CACHE=1 to force a run.
// The commit, tree and cache key are read AFTER the locks are held and checked again when the run ends: the record names exactly
// what was tested. If HEAD moved while the tests ran, the gate fails with a note instead of recording a pass for either commit.
// Event lines (0.2.2): besides its normal output the gate prints GATE-STEP / GATE-FAIL / GATE-DONE lines (lib/gate-events.js) so Claude
// Code's Monitor tool can hand each failure to the coordinator while the gate still runs. gate.streamEvents (default true) and
// --no-stream turn them off; --events-only prints nothing but those lines on stdout (the normal output goes to stderr).
// A gate that runs longer than gate.timeoutSeconds (default 3600; AGENTDESK_GATE_TIMEOUT_S overrides, 0 = no limit) is stopped and fails.
// One gate at a time per gate id and per target checkout (lib/gate-lock.js, lock files in state/locks/). A second gate for the same
// id or the same checkout waits for the first (AGENTDESK_GATE_LOCK_WAIT_S seconds, default 900; 0 = refuse at once), then looks at the cache
// again, so it usually returns the first gate's pass without running. If the wait runs out it exits 1 and leaves the other gate's
// record and log alone. A lock whose process is gone is taken over.
// A lane command that waits for another full test run (lines 'test lock: ...') is not running tests yet: that time counts neither
// against this gate's time limit nor against the lock waits of the gates behind it, up to as long again as the time limit.
// The machine lock (lib/machine-lock.js): one heavy run of any project at a time on this computer. A lane with machineLock (default:
// full yes, fast no) takes it after the id and checkout locks and the load wait, then takes `lane-full`:
//   id-<ID> -> dir-<checkout> -> load wait -> MACHINE -> lane-full -> browser-share drain -> spawn; released in reverse.
// Nobody waits for the machine while holding `lane-full` or a browser share, so there is no cycle. This process holds the lock itself;
// its descriptor never goes to a child. The wait never fails the gate: after AGENTDESK_GATE_MACHINE_WAIT_S (3600) or when the holder
// is past its own cap, the gate runs anyway and says so. While it waits the record says phase 'queued' (no startedAt yet), and
// state/locks/id-<ID>.queued tells the gates behind it with the same id or checkout that this wait does not count against theirs.
// The lane gets AGENTDESK_MACHINE_LOCK_TOKEN, so a gate or `npm test` inside it re-enters the lock and does not wait for this one;
// an `npm test` inside it still takes the old test-suite.lock, which the `npm test` of a branch cut earlier knows.
// Up to two lanes (gate.lanes in the config). A TASK-n gate runs the lane named by gate.taskLane, the fast one when the
// project has it; MAIN (and any other id) runs the full lane. AGENTDESK_GATE_LANE=full|fast overrides. A branch without the fast
// lane's npm script runs full. The cache is keyed by lane:
// a full pass is stored under `<tree>:node-N:cmd-<hash>` and also satisfies a fast gate; a fast pass is stored under
// `<tree>:node-N:cmd-<hash>:fast` and never satisfies a full (MAIN) gate. <hash> is the lane's command (0.2.42).
const fs = require('fs');
const path = require('path');
const { updateJson } = require('./lib/safe-write');
const { spawn, spawnSync, execFileSync } = require('child_process');
const gateLock = require('./lib/gate-lock');
const machineLock = require('./lib/machine-lock');
const gateEstimate = require('./lib/gate-estimate');
const { bumpGateTally } = require('./lib/gate-tally');
const gateEvents = require('./lib/gate-events');
const { envValue, envName, OLD_NAMES, withoutProjectPointers } = require('./lib/env-names');
// set for one gate (by `merge`, or by hand); its lane does not get them (see laneEnv)
const GATE_CHOICE_NAMES = ['AGENTDESK_GATE_LANE', OLD_NAMES.AGENTDESK_GATE_LANE, 'AGENTDESK_GATE_BATCH', 'AGENTDESK_GATE_MERGE', 'AGENTDESK_GATE_NO_TALLY'];
const backgroundJobs = require('./lib/background-jobs');
const { describePreflight, ensureNodeModules } = require('./lib/gate-preflight');
const gateSafety = require('./lib/gate-safety');
const { gitProblem } = require('./lib/system-tools');
const { cliCommand, shownPath, listedPath } = require('./lib/cli-command');
const { inQuotes, named, oneWord } = require('./lib/plain-name');
const { readPlainFile } = require('./lib/project-file');
const { checkWritable, endOnRefusal, isRefused, openStateFile, readStateJsonOr, sayRefused, emptyStateFile, openToAppend } = require('./lib/state-file');
endOnRefusal('gate');

const config = require('./lib/config').loadConfigOrExit('gate');
const STATE = config.stateDir;
const FILE = path.join(STATE, 'checks.json');
const LOGS = path.join(STATE, 'logs');
const CACHE = path.join(STATE, 'gate-cache.json');
const CACHE_KEEP_MS = 30 * 24 * 3600 * 1000; // older passes are dropped from the cache when it is next written

const FLAGS = ['--no-stream', '--events-only'];
const argv = process.argv.slice(2);
const flags = argv.filter((arg) => arg.startsWith('--'));
const unknownFlag = flags.find((flag) => !FLAGS.includes(flag));
const [given, target = config.repo] = argv.filter((arg) => !arg.startsWith('--'));
// `gate task-12` is TASK-12's gate: one record, one log and one lock, the ones the page and `merge` read
const task = /^TASK-\d+(?:\.\d+)*$/i.test(given || '') ? given.toUpperCase() : given;
if (!task || unknownFlag) { console.error(`${unknownFlag ? `gate: unknown option ${unknownFlag}\n` : ''}usage: ${cliCommand('gate <TASK-n|MAIN> [checkout] [--no-stream | --events-only]')}`); process.exit(2); }
if (flags.includes('--no-stream') && flags.includes('--events-only')) { console.error('verify: --events-only prints event lines only, so it cannot be combined with --no-stream'); process.exit(2); }
const eventsOnly = flags.includes('--events-only');
// A MAIN gate run inside the remote one (its recheck, or a distrusted runner): the outer run prints the GATE- lines, not this one.
const insideRemoteGate = task === 'MAIN' && envValue('AGENTDESK_GATE_MERGE') === '1';
const streamEvents = !insideRemoteGate && (eventsOnly || (config.gate.streamEvents && !flags.includes('--no-stream')));
// events-only: stdout is the event stream; everything else the gate says goes to stderr (the Monitor tool keeps stderr in a file)
if (eventsOnly) console.log = (...args) => console.error(...args);
const scriptStart = Date.now();
const emitEvent = (line) => { if (streamEvents) process.stdout.write(`${line}\n`); };
const { INTERRUPTED: EXIT_INTERRUPTED } = require('./lib/exit-codes');
const emitDone = (ok, word = ok ? 'passed' : 'failed') => emitEvent(`GATE-DONE ${word} ${((Date.now() - scriptStart) / 1000).toFixed(1)}`);
// The id names the log file and the lock file, so it must be a plain name: no path parts, no leading dot.
const GATE_ID = /^[A-Za-z0-9][\w.-]{0,63}$/;
if (!GATE_ID.test(task)) { console.error(`verify: invalid gate id ${JSON.stringify(task)} (use TASK-n, MAIN, or letters, digits, dot, dash, underscore)`); process.exit(2); }

// a gate that is stopped or runs out of time must take its tests with it
const { stopRefusal } = require('./lib/platform');
if (stopRefusal()) { console.error(`gate: not started: ${stopRefusal()}, and a gate must be able to stop its tests`); emitDone(false); process.exit(1); }

// AGENTDESK_GATE_BATCH=TASK-a,TASK-b: `merge TASK-a:<branch> TASK-b:<branch>` (lib/merge-batch.js) runs this one gate for the merges of
// all these tasks; the record and the log name them.
const batch = (envValue('AGENTDESK_GATE_BATCH') || '').split(',').filter(Boolean);
if (batch.some((id) => !/^TASK-\d+(?:\.\d+)*$/i.test(id))) { console.error(`${envName('AGENTDESK_GATE_BATCH')} must be TASK-n ids separated by commas`); process.exit(2); }
const batchLine = batch.length ? `batch: one gate for the merges of ${batch.join(', ')}` : '';
const now = () => new Date().toISOString();
const record = (entry) => updateJson(FILE, (c) => { c[task] = { task, ...entry, ...(batch.length ? { batch } : {}) }; });

fs.mkdirSync(LOGS, { recursive: true });
const log = path.join(LOGS, `${task}.log`);
// before any lock, and before the record says that the gate runs
try { checkWritable(log, { maxBytes: Infinity }); } catch (e) { console.error(`gate: ${e.message}`); emitDone(false); process.exit(1); }

const isTaskGate = /^TASK-\d+(?:\.\d+)*$/i.test(task);
const requestedLane = envValue('AGENTDESK_GATE_LANE') || (isTaskGate ? config.gate.taskLane : 'full');
if (!['fast', 'full'].includes(requestedLane)) { console.error(`${envName('AGENTDESK_GATE_LANE')} must be fast or full, not ${named(requestedLane)}`); process.exit(2); }
const timeoutSeconds = Number(envValue('AGENTDESK_GATE_TIMEOUT_S') ?? config.gate.timeoutSeconds);
if (!Number.isFinite(timeoutSeconds) || timeoutSeconds < 0) { console.error(`${envName('AGENTDESK_GATE_TIMEOUT_S')} must be a number of seconds, not ${named(envValue('AGENTDESK_GATE_TIMEOUT_S'))}`); process.exit(2); }

// Why there is no commit to record ('' when there is one). Said once, in words; git's own "fatal: ..." lines, one per call, are not shown.
const noCommitWhy = fs.existsSync(target) ? gitProblem(target) : '';
const git = (...args) => { try { return execFileSync('git', args, { cwd: target, encoding: 'utf8', stdio: ['ignore', 'pipe', noCommitWhy ? 'ignore' : 'inherit'], windowsHide: true }).trim(); } catch { return ''; } };
const commandHash = (command) => require('crypto').createHash('sha256').update(String(command).trim()).digest('hex').slice(0, 8);
const readCache = () => readStateJsonOr(CACHE, {});

// What is in the checkout right now: commit, tree, clean or not, and the lane and cache keys that follow from them.
// Read more than once on purpose: while this gate waits for a lock, a merge can move HEAD, and the record and the cache must name
// the commit that was really tested, never the one seen before the wait.
const readCheckout = () => {
  const commit = git('rev-parse', '--short', 'HEAD');
  const tree = git('rev-parse', 'HEAD^{tree}');
  // a `git status` that fails says nothing about the checkout: that is "not known to be clean", never "clean"
  let clean = false;
  try { clean = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: target, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim() === ''; } catch { clean = false; }
  let scripts = {};
  try { scripts = JSON.parse(readPlainFile(path.join(target, 'package.json'))).scripts || {}; } catch {}
  const requested = config.gate.lanes[requestedLane];
  const laneUnavailable = !requested || (requested.requiresScript && !scripts[requested.requiresScript]);
  const lane = laneUnavailable ? 'full' : requestedLane;
  const laneNote = lane === requestedLane ? '' : requested ? ` (no ${named(requested.requiresScript)} script on this branch)` : ' (this project has no fast lane)';
  const laneCommand = config.gate.lanes[lane].command;
  // (0.2.42) Each key carries a short hash of the lane command that produced the pass: a pass of `npm run verify` says nothing
  // about `npm run verify:strict`, so changing gate.lanes.*.command runs the gate again instead of reusing old passes.
  // planCommand is left out on purpose: it only decides the browser lock, never what the tests run.
  const nodeKey = `${tree}:node-${process.versions.node.split('.')[0]}`;
  const fullKey = `${nodeKey}:cmd-${commandHash(config.gate.lanes.full.command)}`;
  const cacheKey = lane === 'fast' ? `${nodeKey}:cmd-${commandHash(laneCommand)}:fast` : fullKey;
  return {
    commit, tree, clean, lane, laneCommand, fullKey, cacheKey,
    laneLine: `gate lane: ${lane} (${inQuotes(laneCommand)})${laneNote}`,
    acceptedKeys: lane === 'fast' ? [cacheKey, fullKey] : [fullKey], // a full pass covers fast, never the reverse
    cacheable: Boolean(tree) && clean && !envValue('AGENTDESK_GATE_NO_CACHE'),
  };
};

const held = [];
// The machine lock sits in `held` under this name, so the order of release stays the reverse of the order of taking.
const MACHINE = 'machine';
let machine = null;
const releaseOne = (name) => { if (name === MACHINE) machine?.release(); else gateLock.release(name); };
const releaseLocks = () => { for (const name of held.splice(0).reverse()) { try { releaseOne(name); } catch { /* a leftover lock of a dead pid is taken over by the next gate */ } } };
const releaseHeld = (name) => { const at = held.lastIndexOf(name); if (at >= 0) { held.splice(at, 1); try { releaseOne(name); } catch { /* taken over */ } } };
process.on('exit', releaseLocks);
const ID_LOCK = `id-${task}`;
const FULL_LANE_LOCK = 'lane-full';

// Exits 0 when the tree in the checkout already passed. Called before the locks (the common case needs no wait) and again once they
// are held. The checks.json record of an id belongs to whoever holds that id's lock: without it (another gate with this id is
// running) the cached pass is only printed, so a running gate's record is never overwritten.
const exitIfCached = (checkout) => {
  const cache = checkout.cacheable ? readCache() : {};
  const hitKey = checkout.acceptedKeys.find((key) => cache[key]);
  const hit = hitKey && cache[hitKey];
  if (!hit) return;
  const hitLane = hitKey === checkout.fullKey ? 'full' : 'fast';
  const locksHeld = held.includes(ID_LOCK);
  const mayRecord = locksHeld || gateLock.acquire(ID_LOCK, { info: { task, target } }).ok;
  if (mayRecord && !locksHeld) held.push(ID_LOCK);
  // before the checkout lock, look once more under the id lock: the record must name the commit that is in the checkout now
  const head = locksHeld || !mayRecord ? checkout : readCheckout();
  if (head.tree !== checkout.tree || !head.clean) { releaseLocks(); return; }
  if (mayRecord) record({ result: 'passed', exitCode: 0, commit: head.commit, tree: head.tree, lane: head.lane, cached: true, cachedLane: hitLane, cachedFrom: hit.commit, finishedAt: now(), log: hit.log });
  emitEvent('GATE-STEP cached');
  console.log(`${task}: passed (commit ${head.commit}) from the gate cache: tree ${head.tree.slice(0, 12)} already passed the ${hitLane} lane at ${named(hit.commit)} on ${named(hit.at)}; ${head.laneLine}${mayRecord ? '' : ' (record left to the gate that is running for this id)'}`);
  releaseLocks();
  emitDone(true);
  process.exit(0);
};
// the full MAIN gate goes to the runner (below)
const goesRemote = task === 'MAIN' && requestedLane === 'full' && config.gate.remote?.enabled === true && !insideRemoteGate;
if (noCommitWhy && !goesRemote) console.log(`${task}: ${noCommitWhy}: the tests run, but the result names no commit and is not kept for the next gate`);
exitIfCached(readCheckout());

// gate.remote.enabled: the full MAIN gate runs on the runner, as a merge's does (lib/remote-gate.js). No load or machine lock wait:
// the tests do not run here. A runner that gives no result is a failed command, never a local run in its place.
if (goesRemote) {
  const finishRemote = (result) => {
    const ok = result === 'pass';
    const check = readStateJsonOr(FILE, {})[task];
    if (result === 'fail') for (const name of (check && check.failedTests) || []) emitEvent(`GATE-FAIL full ${gateEvents.UNKNOWN_LOCATION} ${inQuotes(String(name), 200)}`);
    if (result === 'none') console.error(`${task}: not passed: the remote gate gave no result, and nothing was run on this computer in its place. Fix the runner (${cliCommand('remote-gate info')}), or set gate.remote.enabled to false to gate here`);
    // a record of another lane is the local gate's: the runner is not trusted, or a recheck here differed
    else console.log(`${task}: ${ok ? 'passed' : 'failed'} (${check && check.lane !== 'remote' ? 'ran on this computer: the runner is not trusted' : 'remote gate'})`);
    try { backgroundJobs.closeGateJobs(config, task, ok, Date.now(), false); } catch { /* the page row is a convenience: a gate never fails over it */ }
    emitDone(ok);
    process.exitCode = ok ? 0 : 1;
  };
  if (noCommitWhy) { console.error(`${task}: not run: ${noCommitWhy}: the remote gate tests a commit`); emitDone(false); process.exitCode = 1; return; }
  emitEvent('GATE-STEP started remote gate');
  require('./lib/remote-gate').runRemoteMain({ config, target, quiet: eventsOnly, print: (line) => console.log(line) })
    .then(finishRemote, (error) => { console.error(`${task}: ${error.message}`); finishRemote('none'); });
  return;
}

// Locks, always in the same order (id, then checkout) so two gates can never wait on each other.
const waitSeconds = Number(envValue('AGENTDESK_GATE_LOCK_WAIT_S') ?? 900);
if (!Number.isFinite(waitSeconds) || waitSeconds < 0) { console.error(`${envName('AGENTDESK_GATE_LOCK_WAIT_S')} must be a number of seconds, not ${named(envValue('AGENTDESK_GATE_LOCK_WAIT_S'))}`); process.exit(2); }
const lockDeadline = Date.now() + waitSeconds * 1000;
// Browser waits (the full lane and the browser lock) have their own budget, AGENTDESK_GATE_BROWSER_WAIT_S (default 2700), counted
// from when that wait starts: a task gate may wait out a whole MAIN gate (~10 min plus its load wait), which the id/checkout budget
// counted from process start did not allow (healthy gates failed "not run: ... browser lock").
const browserWaitSeconds = Number(envValue('AGENTDESK_GATE_BROWSER_WAIT_S') ?? 2700);
if (!Number.isFinite(browserWaitSeconds) || browserWaitSeconds < 0) { console.error(`${envName('AGENTDESK_GATE_BROWSER_WAIT_S')} must be a number of seconds, not ${named(envValue('AGENTDESK_GATE_BROWSER_WAIT_S'))}`); process.exit(2); }
// The load settings only matter to a MAIN gate, but a bad value is refused by every gate, like the waits above.
const setting = (name, fallback, what = 'a number of seconds') => {
  const value = Number(envValue(name) ?? fallback);
  if (!Number.isFinite(value) || value < 0) { console.error(`${envName(name)} must be ${what}, not ${named(envValue(name))}`); process.exit(2); }
  return value;
};
// The load line: gate.loadStartPerCore (default 1) x the core count (lib/load-level.js, the one definition the page and the guard use).
const loadLine = Math.round(config.gate.loadStartPerCore * require('./lib/load-level').coreCount() * 10) / 10;
const loadMax = setting('AGENTDESK_GATE_LOAD_MAX', loadLine, 'a load average of 0 or more');
// No limit by default: a gate never starts its tests on a busy machine. A number set here is a limit after which it runs anyway.
const loadWaitSeconds = envValue('AGENTDESK_GATE_LOAD_WAIT_S') === undefined ? Infinity : setting('AGENTDESK_GATE_LOAD_WAIT_S', 0);
const LOAD_REMIND_MS = 10 * 60 * 1000; // a waiting gate says so in the feed again every 10 minutes
const loadPollSeconds = setting('AGENTDESK_GATE_LOAD_POLL_S', 30);
const machineWaitSeconds = setting('AGENTDESK_GATE_MACHINE_WAIT_S', machineLock.DEFAULT_WAIT_S);
// What a lane command says about a wait for another full test run (AgentDesk's own scripts/test-lock.js), near the top of its log.
// `npm test` may wait twice (the machine lock, then the old test-suite.lock): every wait line and every end line, in order.
const TEST_LOCK_LINE = /^test lock: (?:waiting |(?:taken|gave up) after (\d+)s)/gm;
const testLockLines = (head) => [...head.matchAll(TEST_LOCK_LINE)];
// A gate of this project that waits for the machine lock holds its id and checkout locks meanwhile, but runs nothing: this file says so,
// for the gates behind it (their wait does not count) and for the checkout guard.
const queuedMark = (id) => path.join(gateLock.defaultLocksDir(), `id-${id}.queued`);
const isQueued = (id) => GATE_ID.test(String(id)) && fs.existsSync(queuedMark(id));
const logHead = (file) => {
  let fd;
  try {
    ({ fd } = openStateFile(file));
    const head = Buffer.alloc(64 * 1024);
    return head.toString('utf8', 0, fs.readSync(fd, head, 0, head.length, 0));
  } catch { return ''; }
  finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* closed */ } }
};
// Waiting now: the last of those lines says it waits (a second wait after the first one ended counts too).
const waitsForTestLock = (file) => { const lines = testLockLines(logHead(file)); return lines.length > 0 && lines.at(-1)[1] === undefined; };
// Bounded, so a test run that hangs cannot keep gates waiting for ever.
const maxUncountedMs = (timeoutSeconds || Infinity) * 1000;
// The machine wait of the gate ahead is not counted, up to as long as it can last (two levels of the machine lock and the orphan wait).
const maxQueuedMs = (2 * machineWaitSeconds + 300) * 1000;
const budgetUntil = (deadline, setting) => ({ deadline, setting, uncountedMs: maxUncountedMs, queuedMs: maxQueuedMs });
// How much of the last `ms` behind this holder does not count, because its gate waits for the test lock or for the machine lock.
// Moves the budget's end by it.
const uncounted = (budget) => (holder, ms) => {
  if (isQueued(holder.task)) {
    const free = Math.min(ms, budget.queuedMs);
    budget.queuedMs -= free;
    budget.deadline += free;
    return free;
  }
  if (!GATE_ID.test(String(holder.task)) || !waitsForTestLock(path.join(LOGS, `${holder.task}.log`))) return 0;
  const free = Math.min(ms, budget.uncountedMs);
  budget.uncountedMs -= free;
  budget.deadline += free;
  return free;
};
const LOCK_BUDGET = budgetUntil(lockDeadline, 'AGENTDESK_GATE_LOCK_WAIT_S');
const browserBudget = () => budgetUntil(Date.now() + browserWaitSeconds * 1000, 'AGENTDESK_GATE_BROWSER_WAIT_S');
const msLeft = (budget) => Math.max(0, budget.deadline - Date.now());
// A holder in another container or sandbox cannot be checked from here (its pid means nothing), so its lock only goes stale with age.
const whereHeld = (holder) => (gateLock.pidIsLocal(holder) ? `pid ${holder.pid}` : `pid ${holder.pid} in another container or sandbox`);
// The local time of a recorded moment, for a waiting line; '' when it is not a time.
const clockOf = (iso) => { const at = new Date(iso); return Number.isNaN(at.getTime()) ? '' : `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`; };
const takeLock = (name, what, budget = LOCK_BUDGET) => {
  const got = gateLock.acquire(name, {
    info: { task, target },
    waitMs: msLeft(budget),
    notCounted: uncounted(budget),
    onWait: (holder) => { emitEvent('GATE-STEP waiting-for-lock'); console.log(`${task}: waiting, another gate is running for ${what} (${oneWord(holder.task, '?')}, ${whereHeld(holder)}, since ${clockOf(holder.at) || '?'})`); },
  });
  if (got.ok) { held.push(name); return; }
  notRunAfterWait(what, got.holder, got.waitedMs, budget);
};
const notRunAfterWait = (what, holder, waitedMs, budget = LOCK_BUDGET) => {
  const who = holder ? `${oneWord(holder.task, '?')}, ${whereHeld(holder)}` : 'unknown holder';
  console.error(`${task}: not run: another gate is still running for ${what} (${who}) after ${Math.round(waitedMs / 1000)}s. Wait for it, or raise ${budget.setting}.${holder && !gateLock.pidIsLocal(holder) ? ` If that container or sandbox is gone, delete its lock file in ${shownPath(gateLock.defaultLocksDir())}.` : ''}`);
  // With the id lock in hand the record and the log are ours, so say why this gate did not run. Without it they belong to the other gate.
  if (held.length) { const seen = readCheckout(); record({ result: 'failed', exitCode: 1, commit: seen.commit, tree: seen.tree, lane: seen.lane, ...(seen.clean ? {} : { dirty: true }), finishedAt: now(), note: `not run: checkout busy with ${who}` }); }
  emitDone(false);
  process.exit(1);
};
takeLock(ID_LOCK, `the same id ${task}`);
// a mark left by a gate with this id that was killed while it waited: the id is ours now
try { fs.rmSync(queuedMark(task), { force: true }); } catch { /* a sandbox: the mark of a dead gate only frees time */ }
takeLock(gateLock.dirLockName(target), `the same checkout ${shownPath(target)}`);
// One full gate at a time in this project: two full suites at once each take far longer than one after the other and
// their slow tests fail on time limits. Taken last, so the order id, checkout, full lane never changes.
// The browser lock: a MAIN gate fails when a TASK gate runs its browser files beside it (both need the same fixture server). A full gate holds `lane-full` and then waits until no task gate holds a browser-<id> share. A task gate whose plan
// (gate.lanes.<lane>.planCommand) has browser files takes `lane-full` only for a moment, to leave its share: it waits for a running
// full gate, and a full gate waits for it. Task gates with browser files still run side by side; task gates without any take nothing.
const BROWSER_SHARE = 'browser-';
const browserPlan = (checkout) => {
  if (checkout.lane === 'full') return { browser: true, line: '' };
  const command = config.gate.lanes[checkout.lane].planCommand;
  if (!command) return { browser: false, line: '' };
  const run = spawnSync(command, { cwd: target, env: withoutProjectPointers(), shell: true, encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let files = null;
  if (run.status === 0) {
    try { const plan = JSON.parse(String(run.stdout).trim().split('\n').pop()); if (Array.isArray(plan.browserFiles)) files = plan.browserFiles.map(String); } catch { /* not a plan line */ }
  }
  if (!files) {
    const why = run.error ? inQuotes(run.error.message) : run.status !== 0 ? `exit ${run.status ?? run.signal}` : 'no {"browserFiles": [...]} line on stdout';
    return { browser: true, line: `browser plan: ${inQuotes(command)} could not be read (${why}), so this gate takes the browser lock` };
  }
  if (!files.length) return { browser: false, line: 'browser plan: no browser files, so this gate runs without the browser lock' };
  const firstFiles = `${files.slice(0, 5).map((file) => listedPath(file)).join(', ')}${files.length > 5 ? ', ...' : ''}`;
  return { browser: true, line: `browser plan: ${files.length} browser file(s) (${firstFiles}), so this gate takes the browser lock` };
};
const tellBrowserWait = (running) => { emitEvent('GATE-STEP waiting-for-browser-lock'); console.log(`${task}: waiting for browser lock (${running} running)`); };
const takeBrowserShare = () => {
  const info = { task, target, browserShare: true };
  const budget = browserBudget();
  const gate = gateLock.acquire(FULL_LANE_LOCK, {
    info, pollMs: 250, waitMs: msLeft(budget), notCounted: uncounted(budget),
    // another task gate leaving its share holds the lock for a moment only: say nothing about that one. acquire calls this again
    // when the holder changes, so a full gate that takes the lock after such a moment is still reported.
    onWait: (holder) => { if (!holder.browserShare) tellBrowserWait(oneWord(holder.task, 'a full gate')); },
  });
  if (!gate.ok) return notRunAfterWait('the browser lock', gate.holder, gate.waitedMs, budget);
  held.push(FULL_LANE_LOCK);
  const share = gateLock.acquire(`${BROWSER_SHARE}${task}`, { info, waitMs: msLeft(budget), notCounted: uncounted(budget) });
  gateLock.release(FULL_LANE_LOCK);
  held.splice(held.indexOf(FULL_LANE_LOCK), 1);
  if (!share.ok) return notRunAfterWait('the browser lock', share.holder, share.waitedMs, budget);
  held.push(`${BROWSER_SHARE}${task}`);
};
// True when no task gate holds a browser share. With softMs it gives up after that long and returns false instead of failing the gate.
const waitForBrowserShares = (budget, softMs = Infinity) => {
  const started = Date.now();
  let toldFor = '';
  let looked = started;
  for (;;) {
    const running = gateLock.liveHolders(BROWSER_SHARE).filter((holder) => holder.pid !== process.pid || !gateLock.pidIsLocal(holder));
    if (!running.length) return true;
    if (Date.now() - started >= softMs) return false;
    const names = running.map((holder) => oneWord(holder.task, '?')).join(', ');
    if (names !== toldFor) { toldFor = names; tellBrowserWait(`${names} with browser files`); }
    // one share that waits for the test lock is enough: its gate cannot end before that wait does
    const waiting = running.find((holder) => GATE_ID.test(String(holder.task)) && waitsForTestLock(path.join(LOGS, `${holder.task}.log`)));
    if (waiting) uncounted(budget)(waiting, Date.now() - looked);
    looked = Date.now();
    if (Date.now() >= budget.deadline) return notRunAfterWait('the browser lock', running[0], Date.now() - started, budget);
    require('./lib/file-lock').sleep(Math.min(1000, Math.max(20, msLeft(budget))));
  }
};

// Keep the machine awake while this process lives: one that sleeps mid-gate fails it. The helper ends by itself when the gate exits.
const keepAwakeLine = gateSafety.keepAwake(process.pid);

// Expected duration: the median of this lane's last passed runs (lib/gate-estimate.js); the configured usualSeconds until there are enough.
const estimateFor = (lane) => {
  const usualSeconds = config.gate.lanes[lane].usualSeconds;
  try {
    const checks = readStateJsonOr(FILE, {});
    return gateEstimate.estimate(lane, { usualSeconds, history: gateEstimate.readRuns(STATE), checks, isFallbackRun: gateEstimate.fallbackRunTest(config.gate.taskLane) });
  } catch { return { seconds: usualSeconds, source: 'config', samples: 0 }; }
};

// ---- The machine lock (see the top of this file and lib/machine-lock.js).
// The cap a waiter judges this holder by: the gate's own limit plus a margin once the tests run (runAt); before that, the waits a
// holder may still have to do (load, full lane, browser shares, pre-flight) on top, so a healthy holder is never taken for a hung one.
const runCapSeconds = timeoutSeconds > 0 ? timeoutSeconds + 300 : 14400;
const preRunCapSeconds = runCapSeconds + (Number.isFinite(loadWaitSeconds) ? loadWaitSeconds : 0) + 2 * browserWaitSeconds + 300; // an endless load wait moves the cap as it goes (below)
const machineLines = [];
let machineWaitedMs = 0;
let machineRecord = null; // what the running record says about a gate that runs without the machine lock
let queuedAt = '';
const minutesText = (seconds) => require('./lib/i18n-safe').plural(config.language, 'mwait.minutes', Math.round(seconds / 60));
const translate = (...args) => require('./lib/i18n-safe').translate(...args);
const feedMachine = (kind, text) => {
  try { require('./lib/safe-write').appendFeedLine(path.join(STATE, 'feed.jsonl'), { id: require('crypto').randomBytes(6).toString('hex'), at: now(), kind, ref: task, text, auto: true, ...(kind === 'info' ? { routine: true } : {}) }); } // auto: the owner was told nothing (lib/result-delivery.js)
  catch { /* the feed is best effort */ }
};
const markQueued = (on) => { try { if (on) fs.writeFileSync(queuedMark(task), `${process.pid}\n`); else fs.rmSync(queuedMark(task), { force: true }); } catch { /* a sandbox: the gates behind only lose the free time */ } };
process.on('exit', () => { if (queuedAt) markQueued(false); });
const holderLine = (view) => (view ? `${view.project || '?'} (${view.task || view.kind || '?'}${view.lane ? `, ${view.lane} lane` : ''}) runs since ${clockOf(view.since) || '?'}${view.leftSeconds !== null ? `, about ${view.leftSeconds}s left` : ''}` : 'another heavy run is under way (holder unknown)');
// owner, ownerStartC: this process, its start time in one language and time zone (lib/merge-owner.js stableStart). The waits block the
// event loop, so no signal handler could run in them: a gate killed while it waits writes nothing more, and the janitor tells such a
// record from a live one by these two (lib/janitor-rules.js runningGates, TASK-644 audit A4-11).
let ownStartC = null;
const recordQueued = (wait) => {
  const seen = readCheckout();
  if (ownStartC === null) ownStartC = require('./lib/merge-owner').stableStart(process.pid);
  record({ result: 'running', phase: 'queued', queuedAt, commit: seen.commit, tree: seen.tree, lane: seen.lane, ...(seen.clean ? {} : { dirty: true }), wait, owner: process.pid, ...(ownStartC ? { ownerStartC: ownStartC } : {}) });
};
const takeMachine = (lane) => {
  let lastKey = null;
  const got = machineLock.take({
    kind: 'gate',
    info: { project: config.name, task, lane, expectedSeconds: estimateFor(lane).seconds, maxSeconds: preRunCapSeconds },
    say: (line) => console.log(`${task}: ${line}`),
    onWait: (view, { level }) => {
      if (!queuedAt) { queuedAt = now(); markQueued(true); emitEvent('GATE-STEP waiting-for-machine-lock'); }
      const key = view ? `${view.project}|${view.task}|${view.since}` : '';
      if (key === lastKey) return;
      lastKey = key;
      console.log(`${task}: waiting for the machine: ${holderLine(view)}${level ? ' (second-level lock: runs that gave up go one at a time)' : ''}`);
      recordQueued({ layer: 'machine', holder: view ? { project: view.project, task: view.task, lane: view.lane, since: view.since, leftSeconds: view.leftSeconds } : null });
      if (view) feedMachine('info', translate(config.language, 'mwait.feed.waiting', { id: task, project: view.project || '?', task: view.task || view.kind || '?', since: clockOf(view.since) }));
      else feedMachine('info', translate(config.language, 'mwait.feed.waitingUnknown', { id: task }));
    },
  });
  if (queuedAt) markQueued(false);
  if (got.waited) machineWaitedMs += got.waitedMs;
  machineLines.push(...got.lines);
  if (got.gaveUp) {
    const view = got.gaveUp.holder;
    machineRecord = { state: 'gave-up', reason: got.gaveUp.reason, holder: view ? { project: view.project, task: view.task, lane: view.lane, since: view.since, heldSeconds: view.heldSeconds } : null };
    if (view) feedMachine('warn', translate(config.language, 'mwait.feed.gaveUp', { id: task, project: view.project || '?', task: view.task || view.kind || '?', held: minutesText(view.heldSeconds || 0) }));
    else feedMachine('warn', translate(config.language, 'mwait.feed.gaveUpUnknown', { id: task }));
  } else if (got.state === 'off') {
    // switched off for this run: the page and the feed say so, not only the log
    machineRecord = { state: 'off' };
    feedMachine('warn', translate(config.language, 'mwait.feed.off', { id: task }));
  } else if (got.state === 'none') {
    machineRecord = { state: 'none', missing: Boolean(got.missing) };
    feedMachine('warn', got.missing ? translate(config.language, 'mwait.feed.none', { id: task }) : translate(config.language, 'mwait.feed.noneOther', { id: task }));
  } else if (got.state === 'held' && got.waited) feedMachine('info', translate(config.language, 'mwait.feed.taken', { id: task, waited: minutesText(got.waitedMs / 1000) }));
  // after the wait the gate may still wait in this project (load, full lane): the page says that, not "waiting for the machine"
  if (queuedAt) recordQueued({ layer: 'local' });
  held.push(MACHINE);
  return got;
};

const laneBefore = readCheckout().lane;
const laneSettings = config.gate.lanes[laneBefore] || {};
const wantsMachine = laneSettings.machineLock === true;
if (!wantsMachine) machineLines.push(`machine lock: not taken (gate.lanes.${laneBefore}.machineLock is off)`);
// The gate waits while the machine is busy (at load 40 the MAIN gate took twice as long and slow tests timed out): every gate, task or
// MAIN, waits while the 1-minute load average is above the core count (AGENTDESK_GATE_LOAD_MAX overrides), checking every
// AGENTDESK_GATE_LOAD_POLL_S (30) seconds, with no time limit unless AGENTDESK_GATE_LOAD_WAIT_S sets one. A TASK gate also waits while the
// monitor's load guard holds this project (lib/load-guard.js: the danger level). It keeps its place meanwhile: the id and checkout locks
// stay held, the record says 'queued' with the reason, the gates behind it do not count the wait, and the feed says why, again every
// 10 minutes. It waits BEFORE the machine lock, so a gate waiting for the load never keeps another gate off the machine. A gate that
// wants the machine lock does claim its next turn meanwhile (TASK-630): new `npm test` runs wait, so they cannot keep the load up
// (not while the load guard holds the gate, and for the first 10 minutes of the wait only).
// A merge during the wait is still seen by the read below.
const loadWaitLine = (() => {
  const guardHolds = () => task !== 'MAIN' && require('./lib/load-guard').readGuard(STATE).active;
  let guardHeld = false;
  const startedWait = Date.now();
  // after 30 minutes over the line, one card asks the owner whether this gate starts now (lib/load-card.js, decision-220)
  const loadCard = require('./lib/load-card');
  const cardTools = loadCard.systemCard({ config, task, translate, minutesText });
  // a card an earlier run of this gate left open (it was killed while it waited) is closed first
  const proven = (card, id, start) => loadCard.isLoadCard({ backlogDir: config.backlogDir, stateDir: STATE, card, task: id, gateStart: start, translate, language: config.language });
  loadCard.sweepOrphans({ stateDir: STATE, alive: loadCard.gateRuns, supersede: cardTools.supersede, proven, feed: feedMachine, translate, language: config.language, only: task });
  const card = loadCard.createLoadCard({
    ...cardTools, task, language: config.language, translate, feed: feedMachine,
    remember: (id) => loadCard.rememberCard(STATE, { card: id, task, pid: process.pid, start: gateLock.procStart(process.pid) }),
    forget: () => loadCard.forgetCard(STATE, task),
    afterMs: Number(envValue('AGENTDESK_GATE_LOAD_CARD_S') ?? 1800) * 1000,
  });
  // waitedMs: awake time, as waitForLoad counts it (a closed lid is no time waited for the 30-minute card; TASK-672, audit P4-F22)
  const busy = (load, waitedMs = 0) => {
    guardHeld = guardHolds();
    if (guardHeld) return true; // the danger level: the monitor holds every new gate, and no card can start one
    const over = loadMax > 0 && load > loadMax;
    return over && !card.poll({ over, waitedMs, load, limit: loadMax });
  };
  const say = (load) => ({ load: load.toFixed(1), limit: loadMax });
  const turn = wantsMachine ? machineLock.claimTurn({ info: { project: config.name, task, lane: laneBefore } }) : null;
  const { sleep } = require('./lib/file-lock');
  // No claim while the load guard holds this gate (it cannot take the lock then), and none after 10 minutes of waiting: the load may
  // come from something else than tests, and a card may wait for the owner (30 minutes), so test runs are not held back for that.
  const claimed = machineLock.awakeClock(); // awake time: a closed lid is no time of the claim
  // the poll is as long as the mark stays fresh (30 s), so the mark is beaten in shorter steps
  const sleepClaiming = (ms) => {
    for (let left = ms; left > 0; left -= 1000) {
      if (claimed() >= machineLock.CLAIM_MS || guardHeld) turn?.drop(); else turn?.beat();
      sleep(Math.min(left, 1000));
    }
  };
  const result = gateSafety.waitForLoad({
    max: loadMax, busy, canGiveUp: () => !guardHeld, waitMs: loadWaitSeconds * 1000, // AGENTDESK_GATE_LOAD_WAIT_S limits the wait for the load, never the guard's hold (P4-F21)
    pollMs: loadPollSeconds * 1000, sleep: sleepClaiming, remindMs: LOAD_REMIND_MS,
    onWait: (load) => {
      emitEvent('GATE-STEP waiting-for-load');
      console.log(`${task}: waiting, ${guardHeld ? 'the monitor holds new gates while the load is in danger' : `load average ${load.toFixed(1)} is above ${loadMax}`} (checking every ${loadPollSeconds}s${Number.isFinite(loadWaitSeconds) && !guardHeld ? `, at most ${loadWaitSeconds}s` : ', until it falls'})`);
      if (!queuedAt) queuedAt = now();
      markQueued(true);
      recordQueued({ layer: 'load', load: Number(load.toFixed(1)), limit: loadMax, held: guardHeld });
      feedMachine('info', guardHeld ? translate(config.language, 'lguard.feed.gateHeld', { id: task }) : translate(config.language, 'lguard.feed.gateWait', { id: task, ...say(load) }));
    },
    onPoll: (load) => {
      recordQueued({ layer: 'load', load: Number(load.toFixed(1)), limit: loadMax, held: guardHeld });
    },
    onStill: (load, waitedMs) => feedMachine('info', translate(config.language, 'lguard.feed.gateStill', { id: task, ...say(load), minutes: minutesText(waitedMs / 1000) })),
  });
  turn?.drop(); // takeMachine marks it again if the lock is not free
  card.settle();
  if (queuedAt && result.waited) { markQueued(false); recordQueued({ layer: 'local' }); }
  const seconds = Math.round((Date.now() - startedWait) / 1000);
  if (result.gaveUp) return `load wait: load average ${result.load.toFixed(1)} still above ${loadMax}, ran anyway after ${seconds}s (AGENTDESK_GATE_LOAD_WAIT_S)`;
  return result.waited ? `load wait: waited ${seconds}s for the load average to fall to ${result.load.toFixed(1)}` : '';
})();

// Idle hold: a full gate first waits, without any lane lock, until this project's task gates have left their browser files, so it
// does not sit on the machine lock while they finish.
if (wantsMachine && laneBefore === 'full') waitForBrowserShares(browserBudget());
if (wantsMachine) machine = takeMachine(laneBefore);


// The full lane and the browser lock come AFTER the load wait: a MAIN gate waiting for the load must not hold `lane-full` (task gates
// with browser files would wait behind its load wait as well as its run).
const browserPlanLine = (() => {
  const locked = readCheckout();
  const plan = browserPlan(locked);
  if (plan.line) console.log(`${task}: ${plan.line}`);
  if (locked.lane === 'full') {
    const budget = browserBudget();
    takeLock(FULL_LANE_LOCK, 'the full lane (one full gate at a time)', budget);
    // a task gate with browser files that started after the idle hold: not worth the machine lock sitting idle for long
    if (!waitForBrowserShares(budget, machine && machine.state === 'held' ? 10000 : Infinity)) {
      console.log(`${task}: task gates still run browser files after 10s: the machine lock goes back until they end`);
      releaseHeld(FULL_LANE_LOCK);
      releaseHeld(MACHINE);
      waitForBrowserShares(budget);
      machine = takeMachine(locked.lane);
      takeLock(FULL_LANE_LOCK, 'the full lane (one full gate at a time)', budget);
      waitForBrowserShares(budget);
    }
  } else if (plan.browser) takeBrowserShare();
  return plan.line;
})();

// From here on nobody else gates this checkout. THIS is the state that gets tested, recorded and cached.
const tested = readCheckout();
exitIfCached(tested); // the gate we waited for may have just passed this very tree
const { commit, tree, lane, laneCommand, laneLine } = tested;
// HEAD's reflog now: compared at the end, so a checkout that moved and came back during the run is seen too
const reflogAtStart = gateSafety.readReflog(git);

// Janitor pre-flight: close leftover `next dev` / qa-fixture / headless Chrome that the janitor rules mark CLOSE, so they cannot block this
// gate (e.g. "Another next dev server is already running"). Rules live in lib/janitor-rules.js; janitor.js never touches a running gate's
// process tree or a fresh working agent's services. Best effort: any failure is only logged, the gate still runs.
// AGENTDESK_GATE_NO_PREFLIGHT=1 skips it (tests), and so does a project whose janitor is off.
const preflight = () => {
  if (envValue('AGENTDESK_GATE_NO_PREFLIGHT')) return 'janitor pre-flight skipped (AGENTDESK_GATE_NO_PREFLIGHT)';
  if (!config.janitor.enabled) return 'janitor pre-flight skipped (janitor.enabled is false)';
  try {
    // a failed janitor says why in the gate log (lib/gate-preflight.js); it used to say only "exit 1" and hid a crash for ten days
    return describePreflight(spawnSync(process.execPath, [path.join(__dirname, 'janitor.js'), '--apply', '--from-worktree', '--kinds=next-dev,fixture,chrome'], { encoding: 'utf8', timeout: 90000, windowsHide: true }));
  } catch (e) { return describePreflight({ error: e }); }
};
const preflightLine = preflight();

// A fresh worktree has no node_modules: link the main checkout's, or fail now with what to run (lib/gate-preflight.js)
// AGENTDESK_GATE_MERGE: set by `merge` (lib/merge-guarded.js): its node_modules must be for its own package-lock.json
const modules = ensureNodeModules({ target, mainRepo: config.repo, merge: envValue('AGENTDESK_GATE_MERGE') === '1' });
if (!modules.ok) {
  console.error(`${task}: not run: ${modules.line}`);
  record({ result: 'failed', exitCode: 1, commit, tree, lane, ...(tested.clean ? {} : { dirty: true }), finishedAt: now(), note: `not run: ${modules.line}` });
  emitDone(false);
  process.exit(1);
}

// dirty: the checkout had uncommitted or untracked files, so the tests covered more than `commit`. The record says so. dirtyAtStart: it
// had them before the tests began; files the tests left behind make it dirty only (`merge` judges a gate by dirtyAtStart).
const dirtyFlag = (dirty) => (dirty ? { dirty: true } : {});
const fellBack = lane !== requestedLane; // a branch without the fast script ran the full lane: an older suite, not a sample
const batteryLine = gateSafety.batteryWarning();
const expected = estimateFor(lane);
const expectedLine = `expected about ${expected.seconds}s (${expected.source === 'runs' ? `median of the last ${expected.samples} passed ${lane} runs` : `${config.gate.lanes[lane].usualSecondsSet ? 'the time set for this check in the settings' : 'a first estimate'}, until ${gateEstimate.MIN_SAMPLES} passed ${lane} runs are recorded`})`;
// startedAt is the real start of the run, so the janitor and the page judge a running gate by it; the machine wait is in queuedAt
record({ result: 'running', commit, tree, lane, ...dirtyFlag(!tested.clean), startedAt: now(), ...(queuedAt ? { queuedAt } : {}), ...(machineRecord ? { machine: machineRecord } : {}) });
for (const line of machineLines) console.log(`${task}: ${line}`);
console.log(`${task}: ${laneLine}`);
if (batchLine) console.log(`${task}: ${batchLine}`);
console.log(`${task}: ${expectedLine}`);
console.log(`${task}: ${preflightLine}`);
if (batteryLine) console.log(`${task}: ${batteryLine}`);
if (loadWaitLine) console.log(`${task}: ${loadWaitLine}`);
if (modules.line) console.log(`${task}: ${modules.line}`);
emitEvent(`GATE-STEP started ${lane} lane`);

const started = Date.now();
// The child writes straight into the per-task log as it runs (single writer), so the monitor's live test view can
// tail it by byte offset. Same content as before: lane line, npm output, then the exit line.
// Background priority for the whole test tree (children, Chrome and Next inherit it). A shell command goes through
// `bash -o pipefail -c` (0.2.42): under plain `sh -c`, `npm test | tee out.txt` exits with tee's 0 and a failing suite passed the gate.
// Without bash it falls back to `sh -c` and the log says that a pipe then only fails when its last command does.
const needsShell = /[|&;<>()$`"'\\*?~]/.test(laneCommand);
const [laneExecutable, ...laneArgs] = laneCommand.split(/\s+/);
const BASH = ['/bin/bash', '/usr/bin/bash', '/usr/local/bin/bash'].find((file) => fs.existsSync(file));
const shellLine = !needsShell ? '' : BASH ? 'shell: bash -o pipefail -c (a pipe fails when any command in it fails)' : 'shell: sh -c (no bash here: a pipe fails only when its last command fails)';
const launch = !needsShell ? gateSafety.backgroundPriority(laneExecutable, laneArgs)
  : BASH ? gateSafety.backgroundPriority(BASH, ['-o', 'pipefail', '-c', laneCommand]) : gateSafety.backgroundPriority('sh', ['-c', laneCommand]);
emptyStateFile(log);
const logFd = openToAppend(log);
// The lane of a gate that holds the machine lock (or runs inside a run that holds it) gets the token: a gate or `npm test` inside it
// is part of this run and re-enters the lock by it (machine.laneEnv is AGENTDESK_MACHINE_LOCK=off where there is no lock to re-enter).
// No AGENTDESK_TEST_LOCK=off: an `npm test` inside the lane still takes the old test-suite.lock, so the `npm test` of a branch cut
// before the machine lock, which knows only that one, does not run beside this gate's tests. AGENTDESK_TEST_TIMEOUT_S=0 (only for a lane that
// takes the machine lock): the lane has this gate's limit, not the one of `npm test`. The lock's descriptor is never in this stdio (nor in any other child's): a dev server
// the lane leaves behind must not keep the lock.
const machineEnv = machine ? { ...machine.laneEnv, AGENTDESK_TEST_TIMEOUT_S: '0' } : {};
// a test that runs AgentDesk itself must find its own project, not the monitor this session is bound to
const baseEnv = config.bound ? require('./lib/session-binding').withoutSession() : process.env;
// The lane and the batch are this gate's own choice, never its lane's: a gate inside the lane (a test that runs one) picks its own.
// `merge` sets both; left in, the inner TASK-n gates of test/browser-lock.test.js ran full and one waited for ever (TASK-511b).
// AGENTDESK_GATE_RUN: a test run inside this lane is this gate's (scripts/test.js does not record it for the load guard on its own)
// No name that points at a project or a state folder (lib/env-names.js PROJECT_POINTERS): `merge` runs this gate with the monitor's own
// AGENTDESK_CONFIG, and a test that runs AgentDesk with it reached the owner's real monitor and stopped it (TASK-599).
const laneEnv = Object.fromEntries(Object.entries(withoutProjectPointers({ ...baseEnv, ...machineEnv })).filter(([name]) => !GATE_CHOICE_NAMES.includes(name)));
const spawnOptions = { cwd: target, env: { ...laneEnv, AGENTDESK_GATE_RUN: task }, stdio: ['ignore', logFd, logFd], detached: true };
fs.writeSync(logFd, `${laneLine}\n${preflightLine}\n${[batchLine, browserPlanLine, keepAwakeLine, batteryLine, ...machineLines, launch.line, shellLine, loadWaitLine, modules.line].filter(Boolean).map((line) => `${line}\n`).join('')}`);

let timedOut = false;

// Follows the log the child writes (single writer) and turns it into event lines as it grows.
const emitter = gateEvents.createEmitter({ lane, locate: (() => { let index = null; return (name) => { index = index || gateEvents.titleIndex(config.gate.testDir); return index.get(name) || ''; }; })(), write: emitEvent });
const splitter = gateEvents.createLineSplitter((line) => emitter.push(line));
const decoder = new (require('string_decoder').StringDecoder)('utf8');
let logOffset = 0;
const readNewLog = () => {
  let fd;
  try {
    ({ fd } = openStateFile(log));
    const size = fs.fstatSync(fd).size;
    if (size <= logOffset) return;
    const buf = Buffer.alloc(Math.min(size - logOffset, 1024 * 1024));
    const got = fs.readSync(fd, buf, 0, buf.length, logOffset);
    logOffset += got;
    splitter.write(decoder.write(buf.subarray(0, got)));
  } catch { /* the stream is a convenience: a log that cannot be read now is read at the next tick */ }
  finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* closed */ } }
};
const logWatch = streamEvents ? setInterval(readNewLog, 400) : null;

// Why a run that exited 0 still cannot count as a pass of `commit`, or ''. The checkout lock keeps other gates out, but a merge,
// a checkout or a reset can still move HEAD while the tests run; then nobody knows which commit they covered.
const movedDuringRun = (after) => {
  if (after.commit !== commit || after.tree !== tree) return `the checkout moved during the gate (from ${commit} to ${after.commit || '?'}): run it again`;
  const moves = gateSafety.reflogSince(reflogAtStart, gateSafety.readReflog(git));
  if (moves.length) return `HEAD was moved during the gate (${inQuotes(gateSafety.describeReflog(moves), 300)}), so the tests may have run on other code: run it again`;
  return '';
};

// A gate faster than 0.05 s is printed as 0.0 s; as a sample it counts as 0.1 s, since a 0 is not a duration (lib/gate-estimate.js isSample).
const MIN_SAMPLE_SECONDS = 0.1;
const sampleSeconds = (seconds) => Math.max(MIN_SAMPLE_SECONDS, Number(seconds));

// Seconds the lane command waited for another full test run before its tests began ('test lock: taken after <n>s ...'). That wait is
// not the suite's time: it is left out of the recorded seconds, so the usual time does not grow with it.
const testLockWaitSeconds = () => testLockLines(logHead(log)).reduce((sum, line) => sum + Number(line[1] || 0), 0);

const finish = (status, signal) => {
  sleep.sample(); // the tests may end right after a wake, before the next tick
  if (stopSignal) reapGroup(); // before the record and the locks: the next gate must not start into a port the old tree still holds
  if (logWatch) { clearInterval(logWatch); for (let before = -1; before !== logOffset;) { before = logOffset; readNewLog(); } splitter.flush(); }
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  fs.writeSync(logFd, `\n${laneLine}: exit ${status} in ${seconds}s\n`);
  const after = readCheckout();
  const moved = status === 0 && !signal ? movedDuringRun(after) : '';
  if (moved) fs.writeSync(logFd, `not recorded as passed: ${moved}\n`);
  // a gate that someone stopped stays "stopped", and one that passed despite a sleep stays a pass
  const interrupted = (status !== 0 || Boolean(signal)) && !moved && !(signal && !timedOut) && sleep.sleptMs() > 0;
  const sleptSeconds = Math.round(sleep.sleptMs() / 1000);
  const sleptNote = `interrupted: the Mac slept (about ${sleptSeconds}s) during the gate; not a verdict on the code, run it again`;
  if (interrupted) fs.writeSync(logFd, `${sleptNote}\n`);
  fs.closeSync(logFd);
  const waitedSeconds = testLockWaitSeconds();
  const pausedSeconds = Math.round(pausedTotalMs / 100) / 10; // paused by the load guard: no part of the suite's time
  const ranSeconds = Math.max(0, Number(seconds) - waitedSeconds - pausedSeconds).toFixed(1);
  const ok = status === 0 && !signal && !moved;
  const note = interrupted ? sleptNote : timedOut ? `stopped: ran longer than ${timeoutSeconds}s (gate.timeoutSeconds / AGENTDESK_GATE_TIMEOUT_S)` : signal ? `stopped by ${signal}` : moved;
  // a pass is only reusable when the tree was committed and untouched from the first line to the last
  const cached = ok && tested.cacheable && after.clean;
  const dirty = !tested.clean || !after.clean;
  const finishedAt = now();
  const stopped = !ok && !moved && (!timedOut && !!signal) || interrupted; // a time-limit failure stays failed; a gate someone stopped, or one the machine slept through, is not a failed gate
  const verdict = ok ? 'passed' : interrupted ? 'interrupted' : stopped ? 'stopped' : 'failed';
  record({ result: ok ? 'passed' : stopped ? 'stopped' : 'failed', ...(interrupted ? { interrupted: 'sleep', sleptSeconds } : {}), exitCode: interrupted ? EXIT_INTERRUPTED : moved ? 1 : status, commit, tree, lane, ...dirtyFlag(dirty), ...(tested.clean ? {} : { dirtyAtStart: true }), seconds: Number(ranSeconds), ...(waitedSeconds ? { waitedSeconds } : {}), ...(pausedSeconds ? { pausedSeconds } : {}), ...(machineWaitedMs > 0 ? { machineWaitedSeconds: Number((machineWaitedMs / 1000).toFixed(1)) } : {}), ...(machineRecord ? { machine: machineRecord } : {}), finishedAt, log, ...(note ? { note } : {}) });
  // the project's gate count (lib/gate-tally.js): a gate that ran and passed or failed; a stopped one and a sleep are no verdict.
  // Not for the remote gate's recheck (AGENTDESK_GATE_NO_TALLY): that gate counts once, with its final result.
  if ((ok || !stopped) && process.env.AGENTDESK_GATE_NO_TALLY !== '1') { try { bumpGateTally(STATE, ok ? 'passed' : 'failed'); } catch { /* the count is a convenience: a gate never fails over it */ } }
  // every pass that really ran is a sample for the lane's usual time (lib/gate-estimate.js), clean checkout or not;
  // `at` is the record's finishedAt, so the same run is never counted twice
  if (ok && !fellBack) {
    try { updateJson(gateEstimate.runsFile(STATE), (runs) => { gateEstimate.addRun(runs, lane, { seconds: sampleSeconds(ranSeconds), at: finishedAt, task, commit }); }, {}, { onCorrupt: 'reset' }); }
    catch { /* the estimate is a convenience: a gate never fails over it */ }
  }
  if (cached) {
    try { updateJson(CACHE, (entries) => {
      for (const [key, entry] of Object.entries(entries)) if (Date.now() - (Date.parse(entry && entry.at) || 0) > CACHE_KEEP_MS) delete entries[key];
      entries[tested.cacheKey] = { commit, at: now(), log, task, lane };
    }, {}, { onCorrupt: 'reset' }); }
    catch (e) { if (!isRefused(e)) throw e; sayRefused(e); } // the pass is recorded; only its reuse is lost
  }
  console.log(`${task}: ${verdict} (${commit ? `commit ${commit}${dirty ? ' + uncommitted changes' : ''}` : 'no commit'}, ${lane} lane, ${ranSeconds}s${waitedSeconds ? ` after ${waitedSeconds}s of waiting for another test run` : ''})${note ? ` ${note};` : ''} log: ${shownPath(log)}`);
  releaseLocks();
  try { backgroundJobs.closeGateJobs(config, task, ok, Date.now(), interrupted); } catch { /* the page row is a convenience: a gate never fails over it */ }
  if (interrupted) feedMachine('warn', translate(config.language, 'gate.feed.slept', { id: task }));
  emitDone(ok, verdict === 'stopped' ? 'failed' : verdict);
  // stopped by a signal: die by the same signal, as before, so `timeout` and shells see what they always saw
  if (signal && !timedOut) { process.removeAllListeners(signal); process.kill(process.pid, signal); return; }
  process.exit(ok ? 0 : interrupted ? EXIT_INTERRUPTED : 1);
};

// npm runs in its own process group, so that when this gate is stopped (`timeout 1800`, Ctrl-C, a kill) the whole test tree goes with
// it instead of living on as orphans: node --test, next, fixture servers, headless Chrome.
// A plain command (`npm run verify`) is started directly, exactly as before; one that needs a shell (pipes, &&, quotes) goes through sh.
// Running it through a shell is intended: it is the project owner's own gate command, from .claude/monitor.json on this computer
// (or the file AGENTDESK_CONFIG names; `npm run verify` when none is set), never from the page or a request.
const sleepSampleMs = Number(process.env.MONITOR_SLEEP_SAMPLE_MS) || gateSafety.SLEEP_SAMPLE_MS; // the variables: tests
const sleep = gateSafety.sleepWatch({ sampleMs: sleepSampleMs, jumpMs: Number(process.env.MONITOR_SLEEP_JUMP_MS) || undefined });
const sleepTimer = setInterval(sleep.sample, sleepSampleMs);
sleepTimer.unref();
const child = spawn(launch.command, launch.args, { ...spawnOptions, windowsHide: true });
// the holder file now names the test group (a gate killed outright leaves it running: the next holder waits for it) and the real start,
// from which the cap a waiter judges this gate by is counted
if (child.pid) machine?.update({ pgid: child.pid, runAt: now(), maxSeconds: runCapSeconds });
// The test group on record for the monitor's load guard (lib/test-runs.js): found by this pid and start time, never by name. A MAIN gate
// is recorded too, and the guard never touches it. While the guard holds the group paused, that time does not count (below).
const testRuns = require('./lib/test-runs');
// ownerStartC, rootStartC: the same two read in one language and time zone, for the janitor of another process (lib/dead-gates.js)
const stableStart = (pid) => require('./lib/platform').startOf(pid, { env: testRuns.stableEnv() });
const testRun = child.pid ? testRuns.register(STATE, { kind: 'gate', task, owner: process.pid, ownerStart: gateLock.procStart(process.pid), ownerStartC: stableStart(process.pid), root: child.pid, rootStart: gateLock.procStart(child.pid), rootStartC: stableStart(child.pid), group: true, background: /taskpolicy/.test(launch.line), target, lane }) : '';
process.on('exit', () => testRuns.unregister(testRun));
// Paused time, kept apart: it counts neither against the limit nor in the recorded seconds. A mark left by a server that is gone (its
// guard file stale) is no pause: the gate resumes its own group then and counts on.
const loadGuard = require('./lib/load-guard');
let pausedTotalMs = 0;
const pausedTick = testRuns.pausedClock(testRun, Date.now, () => loadGuard.readGuard(STATE).active);
const pauseWatch = setInterval(() => {
  if (done || !child.pid) return;
  if (loadGuard.healIfStale({ file: testRun, stateDir: STATE, resume: () => process.kill(-child.pid, 'SIGCONT') })) {
    try { fs.writeSync(logFd, '\nload guard: the monitor that paused these tests is gone; they go on\n'); } catch { /* log closed */ }
  }
  pausedTotalMs += pausedTick();
}, 500);
pauseWatch.unref();
let stopSignal = null;
let done = false;
const killTree = (signal) => { try { process.kill(-child.pid, signal); } catch { /* group already gone */ } };
// A stopped or timed-out gate exits as soon as npm does, so the 8-second SIGKILL timer below (unref'd) never fired: a child that
// traps SIGTERM, or a slow `next dev`, outlived the gate and kept its port (0.2.41). Before exiting, wait up to 8 s for the group to
// empty, then kill what is left.
const groupAlive = () => { try { process.kill(-child.pid, 0); return true; } catch { return false; } }; // EPERM: what is left is not ours to kill, so waiting for it helps nobody
const reapGroup = () => {
  if (!child.pid) return;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (const until = Date.now() + 8000; groupAlive() && Date.now() < until;) Atomics.wait(pause, 0, 0, 200);
  if (groupAlive()) killTree('SIGKILL');
};
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(signal, () => {
    if (stopSignal) return;
    stopSignal = signal;
    if (!child.pid) return;
    killTree(signal);
    setTimeout(() => killTree('SIGKILL'), 8000).unref();
  });
}
// Built-in time limit: a hung test must not keep the checkout lock for ever when nobody wrapped the gate in `timeout`.
if (timeoutSeconds > 0) {
  const budget = budgetUntil(Date.now() + timeoutSeconds * 1000, 'AGENTDESK_GATE_TIMEOUT_S');
  let looked = Date.now();
  let testLockFreeMs = 0;
  let shownCap = runCapSeconds;
  let pausedSeen = 0;
  const limit = setInterval(() => {
    if (done || stopSignal) return;
    const pausedMs = pausedTotalMs - pausedSeen;
    pausedSeen = pausedTotalMs;
    if (waitsForTestLock(log)) {
      // the wait does not count against this gate's limit, nor against the cap the waiters for the machine judge it by
      testLockFreeMs += uncounted(budget)({ task }, Date.now() - looked);
    }
    if (pausedMs) { budget.deadline += pausedMs; testLockFreeMs += pausedMs; } // paused by the load guard: not this gate's time either
    const cap = runCapSeconds + Math.round(testLockFreeMs / 1000);
    if (cap !== shownCap) { shownCap = cap; machine?.update({ maxSeconds: cap }); }
    looked = Date.now();
    if (looked < budget.deadline) return;
    clearInterval(limit);
    timedOut = true;
    stopSignal = 'SIGTERM';
    try { fs.writeSync(logFd, `\ngate stopped: ran longer than ${timeoutSeconds}s\n`); } catch { /* log closed */ }
    killTree('SIGTERM');
    setTimeout(() => killTree('SIGKILL'), 8000).unref();
  }, 250);
  limit.unref();
}
// While the gate runs, note which headless browsers / emulators are in its own process tree (lib/janitor-claims.js). If the gate is
// killed and one is left behind, the janitor can then prove it was this project's and close it; without the note it is left alone.
const observeOwnTree = () => {
  if (done || !child.pid) return;
  try {
    const rules = require('./lib/janitor-rules');
    const kinds = ['chrome', 'emulator'].filter((kind) => rules.UNSCOPED_KINDS.includes(kind));
    require('./lib/janitor-claims').observeTree(STATE, child.pid, { classify: rules.classify, kinds }).catch(() => {});
  } catch { /* best effort */ }
};
if (!envValue('AGENTDESK_GATE_NO_PREFLIGHT')) {
  setTimeout(observeOwnTree, 3000).unref();
  setInterval(observeOwnTree, 10000).unref();
}
const settle = (status) => { if (done) return; done = true; finish(status, stopSignal); };
child.on('error', (e) => {
  const why = `could not start the gate command: ${e.message}`;
  console.log(`${task}: ${why}`); // the reason in the terminal too, not only in the log
  try { fs.writeSync(logFd, `\n${why}\n`); } catch { /* log closed */ }
  settle(null);
});
child.on('close', (status) => settle(status));
