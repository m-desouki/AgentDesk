#!/usr/bin/env node
// Service janitor: finds services we started (simulators, emulator, QA fixture servers, headless Chrome, next dev/build/start,
// test Meilisearch, orphan `node --test`) and closes the leftovers. Rules: monitor/lib/janitor-rules.js, docs: docs/JANITOR.md.
//   node monitor/janitor.js            dry run, prints a table (never touches anything)
//   node monitor/janitor.js --apply    closes leftovers, posts one feed line, appends to state/janitor.jsonl
//   node monitor/janitor.js --watch    --apply every 5 minutes
//   One --apply round at a time in a project (state/run/janitor-round.lock): the watcher, the server's runs, a gate and a hand run.
//   --report adds a last line for the server (lib/janitor-runs.js): how the round ended and what waits on a decision (ASK)
//   Inside a git worktree --apply and --watch refuse, unless --from-worktree is given (lib/from-worktree.js): they act on the whole project
//   With janitor.enabled false in monitor.json, --apply and --watch say so and close nothing; the dry run and the claims still work.
//   Worktrees (worktrees/TASK-n, task-n, task-n-m = TASK-n.m, credit-TASK-n-<run>): merged + clean + idle 2h + no agent/gate -> `git worktree remove` and `git branch -d` (never forced; a task only guessed from the name keeps its branch);
//   unmerged or dirty and idle 24h -> one ASK line and one feed line; missing directories are pruned. Not run with --kinds.
//   The temporary worktree of a `merge` that died (lib/merge-owner.js: its recorded process is gone, or its folder is) is unlocked and
//   removed: git never prunes a locked worktree, and the auto gate would wait for it. One locked in another pid space (a dev container
//   on the same repository) is left alone until its merge started more than a day ago.
//   A gate killed outright (lib/dead-gates.js): its test processes are closed and the run is recorded as interrupted; looked at every 30 s.
//   --kinds=a,b  limit --apply to these kinds (used by verify.js before a gate: next-dev,fixture,chrome)
//   node monitor/janitor.js --claim <pid|simulator udid> [--note "who"]   record that THIS project started it
//   node monitor/janitor.js --unclaim <pid|udid>
// A headless Chrome, an emulator or a simulator is only closed with proof that this project started it (a live ancestor inside the
// project, or an entry in state/janitor-claims.json, see lib/janitor-claims.js). Without proof it is UNSURE: printed, never closed.
// An emulator or a simulator is never closed at all unless the project lists its kind in janitor.unscopedKinds.
const fs = require('fs');
const path = require('path');
const { isRefused, readStateJson } = require('./lib/state-file');
const { execFileSync } = require('child_process');
const config = require('./lib/config').loadConfigOrExit('janitor');
const { refusalFromWorktree } = require('./lib/from-worktree');
const rules = require('./lib/janitor-rules');
const { safeArgs } = require('./lib/credit-folder');
const claimsRegistry = require('./lib/janitor-claims');
const deadGates = require('./lib/dead-gates');
const { inspectPids, pidAlive } = require('./lib/file-lock');
const { redact } = require('./lib/redact');
const { programPath } = require('./lib/program-path');
const { toolProblem, stopRefusal, allProcesses, oneProcess, listeningPorts, workingDirsOf } = require('./lib/platform');
const { shownPath, listedPath } = require('./lib/cli-command');
const { inQuotes, named } = require('./lib/plain-name');
const { isSystemError, systemErrorText } = require('./lib/file-error');
const { realPath } = require('./lib/checkouts');
const { boundWorkOf } = require('./lib/bound-agents');
const { appendLine, updateJson } = require('./lib/safe-write');
const i18n = require('./lib/i18n-safe');
const reasons = require('./lib/janitor-reasons');
const { lostIgnored } = require('./lib/janitor-ignored');
const { taskFileOf, statusOf } = require('./lib/task-status-events');
const { sameTask } = require('./lib/task-id');
const { taskIdOfFile } = require('./lib/task-bases');
const gateLock = require('./lib/gate-lock');
const { envValue } = require('./lib/env-names');
const { REPORT_MARK, resultOf } = require('./lib/janitor-runs');
const mergeOwner = require('./lib/merge-owner');
// The node binary for child scripts: process.execPath disappears when Homebrew upgrades Node under a long-running process.
const nodeBinary = () => (require('fs').existsSync(process.execPath) ? process.execPath : 'node');
// Feed lines are stored, so they are written in the project's language (config `language`).
const text = (key, vars) => i18n.translate(config.language, `server.janitor.${key}`, vars);
const LIST_SEPARATOR = i18n.translate(config.language, 'list.sep');

const STATE = config.stateDir;
const OBSERVE_MS = 30 * 1000;
const CLAIMABLE_PROCESS_KINDS = ['chrome', 'emulator'].filter((kind) => rules.UNSCOPED_KINDS.includes(kind));
const LOG = path.join(STATE, 'janitor.jsonl');
const WATCH_MS = 5 * 60 * 1000;
const KILL_GRACE_MS = 10 * 1000;
// A "running" gate record older than this is a gate that died without closing it: usually run under `timeout 1800`, and verify.js
// stops itself after gate.timeoutSeconds.
// AGENTDESK_GATE_TIMEOUT_S overrides the config for the gate, so here too.
const GATE_MAX_SECONDS = rules.gateMaxSeconds(envValue('AGENTDESK_GATE_TIMEOUT_S') ?? config.gate.timeoutSeconds);
const WORKTREES_DIR = rules.WORKTREES_DIR;
const WORKTREE_ASKS_FILE = path.join(STATE, 'janitor-worktrees.json'); // which ASK worktrees were already reported

const run = (cmd, args, timeout = 15000) => {
  try { return execFileSync(cmd, args, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 32 * 1024 * 1024, windowsHide: true }); } catch (e) { return e.stdout ? String(e.stdout) : null; }
};
// The message of an error, for a line of the output: one from the system can hold any path, the janitor's own quote what they name.
const whyOf = (e) => (isSystemError(e) ? systemErrorText(e) : e.message);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// What --report prints: what went wrong in this round, and the ASK rows found.
const problems = [];
const asks = [];
const problem = (line) => { problems.push(line); console.log(line); };
// a refused file ends the round: with no agents or gates in it, their processes and worktrees would look left over
const readJson = (file, fallback) => { try { return readStateJson(file); } catch (e) { if (isRefused(e)) throw e; return fallback; } };
// Who works, from agents.json. Only a missing file means nobody; any other failure (a syntax error, EMFILE, EIO, a folder, no object
// in it) would make every agent's services and worktree look left over, so the round stops before it closes or removes anything.
const readAgents = () => {
  const file = path.join(STATE, 'agents.json');
  let value;
  try { value = readStateJson(file); } catch (e) {
    if (isRefused(e)) throw e;
    if (e && e.code === 'ENOENT') return {};
    throw new Error(`agents.json could not be read (${whyOf(e)}): nothing was closed or removed`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('agents.json could not be read (it holds no object): nothing was closed or removed');
  return value;
};

// withDevices=false skips simctl/adb (slow, and `adb devices` starts an adb daemon): the pre-gate cleanup never needs them.
// withPorts=false skips the listening-port scan (the observe pass only needs who started what).
const inventory = ({ withDevices = true, withPorts = true } = {}) => {
  const psText = allProcesses();
  if (!psText) throw new Error(toolProblem('ps') || 'ps gave no answer');
  const procs = rules.parsePs(psText);
  const lsofProblem = withPorts ? toolProblem('lsof') : ''; // the observe pass closes nothing
  const ports = withPorts ? listeningPorts() : {};
  // cwd for every candidate and its ancestors (task attribution), only these: lsof on all processes is slow
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const wanted = new Set();
  for (const p of procs) {
    const kind = rules.classify(p);
    if (!kind || kind === 'gate') continue;
    wanted.add(p.pid);
    for (const a of rules.ancestorsOf(p.pid, byPid)) wanted.add(a);
  }
  const cwds = workingDirsOf([...wanted]);
  // adb only when an emulator process exists: a bare `adb devices` would leave an adb server running that nobody asked for
  const hasEmulator = withDevices && rules.UNSCOPED_KINDS.includes('emulator') && procs.some((p) => rules.classify(p) === 'emulator');
  const adb = hasEmulator ? (run('adb', ['devices']) || '').split('\n').slice(1).filter((l) => /\tdevice/.test(l)).map((l) => l.split('\t')[0]) : [];
  return { procs, ports, cwds, lsofProblem, sims: withDevices && rules.UNSCOPED_KINDS.includes('sim') ? bootedSims(procs) : [], adb };
};

const bootedSims = (procs) => {
  const json = run('xcrun', ['simctl', 'list', 'devices', 'booted', '-j']);
  let devices = [];
  try { devices = Object.values(JSON.parse(json).devices).flat().filter((d) => d.state === 'Booted'); } catch { /* no simctl: no simulators */ }
  return devices.map((d) => {
    const mine = procs.filter((p) => p.command.includes(`/Devices/${d.udid}/`));
    const age = mine.length ? Math.max(...mine.map((p) => p.etimeSec)) : 0; // age unknown -> 0 -> treated as young, never closed blindly
    const root = mine.find((p) => /(?:^|\/)launchd_sim(?:\s|$)/.test(p.command)) || mine[0]; // its start time is the boot time
    return { udid: d.udid, name: d.name, etimeSec: age, cpu: Number(mine.reduce((s, p) => s + p.cpu, 0).toFixed(1)), pid: root?.pid || 0, ppid: root?.ppid || 0 };
  });
};

const runningGateTasks = () => {
  const checks = readJson(path.join(STATE, 'checks.json'), {});
  return rules.runningGates(checks, { maxSeconds: GATE_MAX_SECONDS, machineWaitSeconds: rules.machineWaitSecondsOf(process.env.AGENTDESK_GATE_MACHINE_WAIT_S) });
};

// Proof of origin for the unscoped kinds. Looks at the candidates as they are now:
//   - one whose own cwd/command or a live ancestor is inside the project is recorded in the registry (record=true), so the proof
//     outlives the ancestor;
//   - the set of pids and simulator udids the registry proves (pid AND start time must match) is returned for the rules.
const originClaims = (inv, { record }) => {
  const candidates = rules.candidates(inv.procs, { cwds: inv.cwds, ports: inv.ports }).filter((p) => CLAIMABLE_PROCESS_KINDS.includes(p.kind));
  const starts = inspectPids([...new Set([...candidates.map((p) => p.pid), ...inv.sims.map((s) => s.pid)].filter(Boolean))]);
  const startOf = (pid) => starts.get(pid)?.start || '';
  if (record) {
    const seen = candidates.filter((p) => rules.inProject(p)).map((p) => ({ pid: p.pid, start: startOf(p.pid), kind: p.kind }));
    try {
      claimsRegistry.recordProcs(STATE, seen, 'observed');
      // a simulator claimed before it booted: pin the claim to this boot, so a later boot is not covered by it
      claimsRegistry.pinBootedSims(STATE, inv.sims.map((s) => ({ udid: s.udid, start: startOf(s.pid) })));
    } catch (e) { problem(`claims not recorded: ${whyOf(e)}`); }
  }
  const registry = claimsRegistry.readClaims(STATE);
  return {
    pids: new Set(candidates.filter((p) => claimsRegistry.isProcClaimed(registry, p.pid, startOf(p.pid))).map((p) => p.pid)),
    udids: new Set(inv.sims.filter((s) => claimsRegistry.isSimClaimed(registry, s.udid, startOf(s.pid))).map((s) => s.udid)),
  };
};

const makePlan = (options = {}, agents = readAgents()) => {
  const inv = inventory(options);
  const claims = originClaims(inv, { record: Boolean(options.record) });
  const items = rules.plan({ ...inv, agents, gateTasks: runningGateTasks(), selfPid: process.pid, currentUid: process.getuid(), claims, blind: Boolean(inv.lsofProblem), boundWork: boundWorkOf(config) });
  return { inv, items };
};

// Between two cleaning rounds of --watch: only record which browsers/emulators the project is running right now. A driver that
// starts a browser and dies within minutes would otherwise leave an orphan nobody can attribute.
const observe = () => {
  if (!CLAIMABLE_PROCESS_KINDS.length) return;
  originClaims(inventory({ withDevices: false, withPorts: false }), { record: true });
};

// --claim / --unclaim: the explicit way to say "this project started it" (a simulator has no parent process to prove it).
const usageError = (message) => Object.assign(new Error(message), { exitCode: 2 });
const claim = (id, note) => {
  if (claimsRegistry.UDID.test(id)) {
    const booted = rules.UNSCOPED_KINDS.includes('sim') ? bootedSims(rules.parsePs(allProcesses() || '')).find((s) => s.udid.toLowerCase() === id.toLowerCase()) : null;
    const start = booted && booted.pid ? inspectPids([booted.pid]).get(booted.pid)?.start || '' : '';
    claimsRegistry.claimSim(STATE, booted ? booted.udid : id.toUpperCase(), start, note);
    return `claimed simulator ${id} (${start ? `booted ${start}` : 'not booted yet: the claim covers its next boot'})`;
  }
  if (!/^\d+$/.test(id)) throw usageError(`--claim needs a process id or a simulator udid, got ${JSON.stringify(id)}`);
  const pid = Number(id);
  const info = inspectPids([pid]).get(pid);
  if (!info) throw new Error(toolProblem('ps') || `no process ${pid}`);
  const kind = rules.classify({ command: info.command });
  if (!rules.UNSCOPED_KINDS.includes(kind)) throw new Error(`process ${pid} is not a headless Chrome or emulator this project lists in janitor.unscopedKinds (it looks like: ${kind || 'no service'})`);
  claimsRegistry.recordProcs(STATE, [{ pid, start: info.start, kind }], `claimed${note ? `: ${note}` : ''}`);
  return `claimed ${kind} ${pid} (started ${info.start})`;
};

const unclaim = (id) => {
  if (!id) throw usageError('--unclaim needs a process id or a simulator udid');
  if (!claimsRegistry.unclaim(STATE, id)) throw new Error(`no claim for ${named(id)}`);
  return `unclaimed ${id}`;
};

// ---- Git worktrees ----
// Unlike run(): the caller needs to know whether git succeeded, and why not (in English, whatever the machine speaks).
const git = (cwd, args) => {
  try { return { ok: true, out: execFileSync(programPath('git'), ['-C', cwd, ...args], { windowsHide: true, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, LC_ALL: 'C' } }) }; }
  catch (e) { return { ok: false, out: '', error: String(e.stderr || e.message).trim().split('\n')[0] }; }
};

// The same for a question about one worktree. In that of a run on Console credit git starts nothing that the run's files choose, and
// where that cannot be promised it is not asked: the answer is then "not known", and the worktree is kept.
let commonDir = '';
const gitAbout = (dir, args, cwd = dir) => {
  if (!commonDir) commonDir = path.resolve(rules.MAIN_APP, git(rules.MAIN_APP, ['rev-parse', '--git-common-dir']).out.trim() || '.git');
  const safe = safeArgs(dir, commonDir, args);
  return safe ? git(cwd, safe) : { ok: false, out: '', error: 'its .git does not lead into this repository' };
};

// `git worktree list --porcelain`: blank-line separated blocks of "key value" lines
const parseWorktreeList = (text) => text.split('\n\n').map((block) => {
  const fields = {};
  for (const line of block.split('\n').filter(Boolean)) { const [key, ...rest] = line.split(' '); fields[key] = rest.join(' ') || true; }
  return fields;
}).filter((fields) => typeof fields.worktree === 'string');

const mtimeMs = (file) => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } };

const lastWorktreeActivityMs = (dir, tasks, checks) => {
  const gitDir = gitAbout(dir, ['rev-parse', '--absolute-git-dir']).out.trim();
  const commitSec = Number(gitAbout(dir, ['log', '-1', '--format=%ct']).out.trim()) || 0;
  const gitFiles = gitDir ? ['HEAD', 'index', 'logs/HEAD'].map((name) => mtimeMs(path.join(gitDir, name))) : [];
  const gateTimes = Object.values(checks).filter((c) => tasks.includes(c.task)).map((c) => Date.parse(c.finishedAt || c.startedAt || 0) || 0);
  return Math.max(mtimeMs(dir), commitSec * 1000, ...gitFiles, ...gateTimes);
};

// null: the project is not in a git repository, a normal way to work, so there are no worktrees and nothing to report.
// The status of a task by its file in the backlog: the tasks folder, or Done for one under completed/. null: no file for it.
// Read again each round: the watcher lives for days.
const makeTaskStatus = () => {
  const known = new Map();
  const completed = (id) => {
    try { return fs.readdirSync(path.join(config.backlogDir, 'completed')).some((name) => sameTask(taskIdOfFile(name), id)); } catch { return false; } // task-007 is TASK-7
  };
  return (id) => {
    if (!id) return null;
    if (!known.has(id)) {
      const file = taskFileOf(config.backlogDir, id);
      let status = null;
      if (file) { try { status = statusOf(fs.readFileSync(file, 'utf8')); } catch { status = ''; } }
      else if (completed(id)) status = 'Done';
      known.set(id, status);
    }
    return known.get(id);
  };
};
let taskStatus = makeTaskStatus();

const worktreeInventory = () => {
  taskStatus = makeTaskStatus();
  const listed = git(rules.MAIN_APP, ['worktree', 'list', '--porcelain']);
  if (!listed.ok && /not a git repository/i.test(listed.error) && !fs.existsSync(path.join(rules.MAIN_APP, '.git'))) return null;
  if (!listed.ok) throw new Error(`git worktree list failed: ${inQuotes(listed.error)}`);
  const checks = readJson(path.join(STATE, 'checks.json'), {});
  const countOf = (result, count) => (result.ok ? count(result.out) : null);
  const home = realPath(WORKTREES_DIR); // git names real paths, the config may reach the folder through a link
  const main = realPath(rules.MAIN_APP);
  // Every worktree git lists for this repository, wherever it lives (an older folder beside the
  // checkout, from before worktrees/, too), except the main checkout and the temporary ones of a running merge (their own rule, below). One directly in
  // worktrees/ is named by its folder, as before; one elsewhere by its path from the project, so two of the same folder name differ.
  const worktrees = parseWorktreeList(listed.out)
    .filter((fields) => fs.existsSync(fields.worktree) && realPath(fields.worktree) !== main && !mergeOwner.isMergeFolder(fields.worktree))
    .map((fields) => {
      const dir = fields.worktree;
      const folder = path.basename(dir);
      const gateTasks = rules.worktreeTasks(folder, (id) => taskStatus(id) !== null).all; // a guessed task's gates count too (TASK-725)
      const name = path.dirname(realPath(dir)) === home ? folder : path.relative(rules.PROJECT_ROOT, dir) || folder;
      return {
        name, dir, branch: typeof fields.branch === 'string' ? fields.branch.replace('refs/heads/', '') : '', locked: Boolean(fields.locked),
        unmergedCount: countOf(gitAbout(dir, ['rev-list', '--count', `${rules.MAIN_BRANCH}..HEAD`]), (out) => Number(out.trim())),
        changedCount: countOf(gitAbout(dir, ['status', '--porcelain']), (out) => out.split('\n').filter(Boolean).length),
        // `git worktree remove` refuses modified and untracked files but deletes ignored ones without a word (.env.local, local reports).
        // (0.2.42) A status that fails is null ("not known"), never [] ("nothing to lose"): its empty output once let a worktree be removed.
        // an ignored file whose very bytes the main checkout has at the same path is not lost (the pictures of a card, TASK-667)
        ignoredFiles: countOf(gitAbout(dir, ['status', '--porcelain', '--ignored', '-z']), (out) => lostIgnored(rules.keepWorthyIgnored(out, folder), dir, rules.MAIN_APP)),
        lastActivityMs: lastWorktreeActivityMs(dir, gateTasks, checks),
      };
    });
  // a symlink in worktrees/ whose target is gone (`ls` shows it, `cd` fails); git does not know about it, so prune cannot fix it
  let entries = [];
  try { entries = fs.readdirSync(WORKTREES_DIR, { withFileTypes: true }); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const danglingLinks = entries.filter((entry) => entry.isSymbolicLink() && !fs.existsSync(path.join(WORKTREES_DIR, entry.name)))
    .map((entry) => ({ name: entry.name, file: path.join(WORKTREES_DIR, entry.name), target: fs.readlinkSync(path.join(WORKTREES_DIR, entry.name)) }));
  return { worktrees, danglingLinks };
};

const makeWorktreePlan = (agents = readAgents()) => {
  const found = worktreeInventory();
  if (!found) return null;
  const { worktrees, danglingLinks } = found;
  const gateProcTasks = rules.parsePs(allProcesses() || '').filter((p) => rules.GATE_MENTION.test(p.command)).map((p) => (/\b(TASK-\d+(?:\.\d+)*)\b/.exec(p.command) || [])[1]).filter(Boolean);
  return { items: rules.planWorktrees(worktrees, { agents, runningGateTasks: [...new Set([...gateProcTasks, ...runningGateTasks()])], boundWork: boundWorkOf(config), taskStatus }), danglingLinks };
};

const printWorktreeTable = ({ items, danglingLinks }) => {
  // as wide as the longest name, up to 40: one outside worktrees/ is named by its path (../my-app-wt/task-12)
  const width = Math.min(40, Math.max(14, ...items.map((w) => String(w.name).length)));
  console.log(`\n${[pad('ACTION', 9), pad('WORKTREE', width), pad('BRANCH', 12), pad('AHEAD', 5), pad('DIRTY', 5), pad('IDLE', 7), 'WHY'].join(' ')}`);
  for (const w of items) console.log([pad(w.action, 9), cell(w.name, width), w.branch ? cell(w.branch, 12) : pad('(detached)', 12), pad(w.unmergedCount ?? '?', 5), pad(w.changedCount ?? '?', 5), pad(fmtAge(w.idleSec), 7), w.why].join(' '));
  for (const link of danglingLinks) console.log([pad('UNLINK', 9), cell(link.name, 14), `dangling symlink -> ${shownPath(link.target)}`].join(' '));
};

const askReason = (w) => reasons.askReason(w, text, LIST_SEPARATOR);

const postFeed = (line, kind = 'info') => {
  try { execFileSync(nodeBinary(), [path.join(__dirname, 'feed.js'), line, '--kind', kind, '--auto'], { stdio: 'inherit', windowsHide: true }); } catch { /* feed is best effort */ }
};

// Returns { how, tip }: tip is the commit the branch pointed at, logged so a removed branch can always be recreated.
const MAX_REMOVALS_PER_ROUND = 25;
const REMOVAL_AWAKE_MS = 2 * 60 * 1000;
const removeWorktree = (w) => {
  const tip = git(rules.MAIN_APP, ['rev-parse', `refs/heads/${w.branch}`]).out.trim();
  const removed = gitAbout(w.dir, ['worktree', 'remove', '--', w.dir], rules.MAIN_APP); // no --force: git refuses if anything is modified or untracked
  if (!removed.ok) throw new Error(`git worktree remove refused: ${inQuotes(removed.error)}`);
  // a task guessed from the name removes the folder and keeps the branch (TASK-725)
  if (w.keepBranch) return { tip, how: 'worktree removed, branch kept (its task is guessed from the name)' };
  const branch = git(rules.MAIN_APP, ['branch', '-d', '--', w.branch]); // -d, never -D: git refuses an unmerged branch
  return { tip, how: branch.ok ? 'worktree and branch removed' : `worktree removed, branch kept (${branch.error})` };
};

// An ASK worktree is announced once. It is forgotten only after a day in which no round asked about it, not by one round that does
// not: the server's runs and the watcher share this file and may judge a worktree differently, and each such round made the same line
// come back. A real relapse is after new work and then more than a day idle, so it is announced again.
const announceNewAsks = (asks) => {
  let fresh = [];
  updateJson(WORKTREE_ASKS_FILE, (state) => {
    const now = Date.now();
    const at = new Date(now).toISOString();
    // the expired entries go first, so one that is asked about again is news. An entry of an earlier version has no `seen`: it counts
    // as seen now, so the update does not repeat its line
    const kept = Object.fromEntries(Object.entries(state.reported || {}).map(([name, was]) => [name, { ...was, seen: was.seen || at }])
      .filter(([, was]) => now - Date.parse(was.seen) < rules.WORKTREE_ASK_IDLE_SECONDS * 1000));
    fresh = asks.filter((w) => !kept[w.name]);
    return { reported: { ...kept, ...Object.fromEntries(asks.map((w) => [w.name, { at: kept[w.name]?.at || at, why: kept[w.name]?.why || w.why, seen: at }])) } };
  });
  if (!fresh.length) return;
  for (const w of fresh) console.log(`ASK worktree ${listedPath(w.name)}  (${w.why}; idle ${fmtAge(w.idleSec)})`);
  postFeed(text('ask', { list: fresh.map((w) => `${w.name} (${askReason(w)})`).join(LIST_SEPARATOR) }).slice(0, 290), 'warn');
};

// The temporary worktrees of merges that died: unlocked, removed with what their tests left in them, and their <tmp>/agentdesk-merge-XXXX
// folder with them. Only a folder `merge` made itself (…/agentdesk-merge-XXXX/tree), never one on a volume that is not mounted.
const deadMergeWorktrees = (porcelain) => mergeOwner.deadMerges(porcelain).filter((w) => mergeOwner.isMergeFolder(w.path) && !rules.onMissingVolume(w.path));
const removeDeadMerges = (porcelain) => {
  const done = [];
  for (const w of deadMergeWorktrees(porcelain)) {
    const unlocked = git(rules.MAIN_APP, ['worktree', 'unlock', '--', w.path]);
    if (!unlocked.ok) { problem(`failed merge worktree ${shownPath(w.path)}: git worktree unlock: ${inQuotes(unlocked.error)}`); continue; }
    if (fs.existsSync(w.path)) {
      const removed = git(rules.MAIN_APP, ['worktree', 'remove', '--force', '--force', '--', w.path]);
      if (!removed.ok) { problem(`failed merge worktree ${shownPath(w.path)}: git worktree remove: ${inQuotes(removed.error)}`); continue; }
    }
    try { fs.rmSync(path.dirname(w.path), { recursive: true, force: true }); } catch { /* the registration is gone, which is what held the auto gate */ }
    done.push({ name: path.basename(path.dirname(w.path)), why: `merge worktree of pid ${w.pid || '?'}, which is gone`, how: 'unlocked and removed' });
  }
  return done;
};

const applyWorktreePlan = () => {
  const listedBefore = git(rules.MAIN_APP, ['worktree', 'list', '--porcelain']);
  const deadMerges = listedBefore.ok ? removeDeadMerges(listedBefore.out) : [];
  const registered = deadMerges.length ? git(rules.MAIN_APP, ['worktree', 'list', '--porcelain']) : listedBefore;
  const unreachable = registered.ok ? parseWorktreeList(registered.out).map((fields) => fields.worktree).filter((dir) => rules.onMissingVolume(dir)) : [];
  let pruned = { ok: true, out: '' };
  if (unreachable.length) console.log(`worktree prune skipped: ${unreachable.map(shownPath).join(', ')} is on a volume that is not mounted`);
  else pruned = git(rules.MAIN_APP, ['worktree', 'prune', '-v']);
  if (!pruned.ok) problem(`worktree prune failed: ${inQuotes(pruned.error)}`);
  // planned after the prune and right before removing, so an agent or gate that just started keeps its worktree
  const { items, danglingLinks } = makeWorktreePlan() || { items: [], danglingLinks: [] };
  const done = [...deadMerges];
  // A big backlog of worktrees (TASK-667: 160 at once) goes over several rounds: at most MAX_REMOVALS_PER_ROUND, and none after
  // REMOVAL_AWAKE_MS of removing (a step longer than a minute counts as a minute: the machine slept). Each removal is written to the
  // log, with its branch tip, the moment it is done, so a round stopped half-way loses no record.
  const toRemove = items.filter((i) => i.action === 'REMOVE');
  let removed = 0, awakeMs = 0;
  for (const w of toRemove) {
    if (removed >= MAX_REMOVALS_PER_ROUND || awakeMs >= REMOVAL_AWAKE_MS) break;
    const began = Date.now();
    try {
      const entry = { name: w.name, branch: w.branch, idleSec: w.idleSec, why: w.why, ...removeWorktree(w) };
      appendLine(LOG, { at: new Date().toISOString(), worktrees: [entry] });
      done.push({ ...entry, logged: true });
      removed += 1;
    } catch (e) { problem(`failed worktree ${listedPath(w.name)}: ${whyOf(e)}`); }
    awakeMs += Math.min(Date.now() - began, 60 * 1000);
  }
  if (removed < toRemove.length) console.log(`worktrees: ${removed} removed in this round; ${toRemove.length - removed} more in a later round`);
  for (const link of danglingLinks) {
    if (rules.onMissingVolume(path.resolve(WORKTREES_DIR, link.target))) { console.log(`symlink ${listedPath(link.name)} kept: its volume is not mounted`); continue; }
    try { fs.unlinkSync(link.file); done.push({ name: link.name, why: `dangling symlink -> ${link.target}`, how: 'symlink removed' }); }
    catch (e) { problem(`failed symlink ${listedPath(link.name)}: ${whyOf(e)}`); }
  }
  const prunedText = (pruned.out || '').trim();
  if (done.length || prunedText) {
    const line = done.length ? i18n.plural(config.language, 'server.janitor.removed', done.length, { list: done.map((d) => d.name).join(LIST_SEPARATOR) }).slice(0, 290) : '';
    if (line) postFeed(line);
    appendLine(LOG, { at: new Date().toISOString(), worktrees: done.filter((d) => !d.logged), pruned: prunedText, line });
  }
  const asked = items.filter((i) => i.action === 'ASK');
  for (const w of asked) asks.push({ key: `worktree:${w.name}`, kind: 'worktree', name: w.name, why: askReason(w), blockers: (w.blockers || []).map((b) => b.kind) });
  announceNewAsks(asked);
  return done;
};

const fmtAge = (s) => (s >= 86400 ? `${Math.floor(s / 86400)}d${Math.floor((s % 86400) / 3600)}h` : s >= 3600 ? `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m` : `${Math.floor(s / 60)}m`);
const pad = (v, n) => String(v).padEnd(n).slice(0, n);
// A cell with text the project can set: a name with no space in it is cut like any other cell, anything else keeps its closing quote.
const cell = (v, n) => {
  if (!named(v, 1000).startsWith('"')) return pad(v, n);
  let max = n - 2;
  while (max > 1 && inQuotes(v, max).length > n) max -= 1; // the backslashes in it take room too
  return pad(inQuotes(v, max), n);
};
const quoteIsOpen = (text) => text.replace(/\\./g, '').split('"').length % 2 === 0;
const whyCell = (why, n) => {
  const text = pad(why, n);
  if (!quoteIsOpen(text)) return text;
  const shorter = text.slice(0, -1).replace(/(\\\\)*\\?$/, (tail) => (tail.length % 2 ? tail.slice(1) : tail)); // no half of a pair at the end
  return quoteIsOpen(shorter) ? `${shorter}"`.padEnd(n) : shorter.padEnd(n);
};

const printTable = (items) => {
  if (!items.length) { console.log('No services found (no simulators, emulators, fixtures, headless Chrome, next dev/build/start, Meilisearch or node --test).'); return; }
  console.log([pad('ACTION', 9), pad('KIND', 11), pad('PID', 7), pad('PPID', 7), pad('AGE', 7), pad('CPU%', 6), pad('TASK', 9), pad('WHY', 40), 'COMMAND'].join(' '));
  for (const s of items) {
    console.log([pad(s.action, 9), pad(s.kind, 11), pad(s.pid || '-', 7), pad(s.ppid || '-', 7), pad(fmtAge(s.etimeSec), 7), pad(s.cpu, 6), cell(s.task || '-', 9), whyCell(s.why, 40), inQuotes(redact(s.command), 90)].join(' '));
    if (s.ports.length) console.log(`          ports: ${s.ports.join(',')}`);
  }
};

// The pid still is the process we planned for: same command, and at least as old as it was in the plan.
// A recycled pid is a brand-new process, so its age is near zero even if the command happens to be identical (two `next-server` rows).
const samePid = (svc) => {
  const [now] = rules.parsePs(oneProcess(svc.pid) || '');
  return Boolean(now) && now.command.trim() === svc.command.trim() && now.etimeSec + 2 >= svc.etimeSec;
};

const terminate = async (svc) => {
  if (svc.kind === 'sim') return rules.shutdownSim(svc.udid, run);
  if (svc.kind === 'emulator') {
    const port = /-port\s+(\d+)/.exec(svc.command)?.[1];
    run('adb', port ? ['-s', `emulator-${port}`, 'emu', 'kill'] : ['emu', 'kill'], 30000);
    await sleep(3000);
    if (!svc.pid || !pidAlive(svc.pid)) return 'adb emu kill';
  }
  if (!samePid(svc)) return 'gone';
  try { process.kill(svc.pid, 'SIGTERM'); } catch (e) { if (e.code === 'ESRCH') return 'gone'; throw e; }
  const end = Date.now() + KILL_GRACE_MS;
  while (Date.now() < end && pidAlive(svc.pid)) await sleep(500);
  if (pidAlive(svc.pid) && samePid(svc)) { try { process.kill(svc.pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') throw e; } return 'SIGKILL'; }
  return 'SIGTERM';
};

const feedLine = (closed, cpu) => {
  const counts = {};
  for (const s of closed) counts[s.kind] = (counts[s.kind] || 0) + 1;
  const parts = Object.entries(counts).map(([k, n]) => `${text('kinds')[k] || k} x${n}`).join(LIST_SEPARATOR);
  return text('closed', { n: closed.length, parts, cpu: Math.round(cpu) });
};

const apply = async (items, kinds = null, options = undefined) => {
  const closed = [];
  // re-plan right before killing: a row is only closed if it is still a CLOSE now (a gate or agent may have started since the table)
  const key = (s) => `${s.kind}:${s.pid}:${s.udid || ''}`;
  const stillClose = new Set(makePlan({ ...options, record: false }).items.filter((i) => i.action === 'CLOSE').map(key));
  for (const s of items.filter((i) => i.action === 'CLOSE' && stillClose.has(key(i)) && (!kinds || kinds.includes(i.kind)))) {
    // 'gone' = it exited by itself (its parent was closed a moment ago, or another janitor run got there first): not ours to report
    try { const how = await terminate(s); if (how !== 'gone') closed.push({ ...s, how }); } catch (e) { problem(`failed ${s.kind} ${s.pid || s.udid}: ${whyOf(e)}`); }
  }
  if (!closed.length) return closed;
  const cpu = closed.reduce((sum, s) => sum + s.cpu, 0);
  const line = feedLine(closed, cpu);
  try { execFileSync(nodeBinary(), [path.join(__dirname, 'feed.js'), line, '--auto'], { stdio: 'inherit', windowsHide: true }); } catch { /* feed is best effort */ }
  appendLine(LOG, { at: new Date().toISOString(), closed: closed.map(({ kind, pid, udid, task, cpu: c, etimeSec, why, how, command }) => ({ kind, pid, udid, task, cpu: c, ageSec: etimeSec, why, how, command: redact(command).slice(0, 200) })), cpuFreed: Number(cpu.toFixed(1)), line });
  return closed;
};

const DEVICE_KINDS = ['sim', 'emulator'];

// Gates killed outright (lib/dead-gates.js): their test processes are closed and the run is recorded as interrupted.
const reapDeadGates = async (doApply) => {
  const found = await deadGates.reap({ stateDir: STATE, protectedPorts: rules.PROTECTED_PORTS, apply: doApply, feedText: (gate) => text('deadGate', { id: gate.task, n: gate.closed }) });
  for (const gate of found) {
    if (doApply && !gate.closed && !gate.marked) continue;
    const what = doApply ? `closed ${gate.closed} test processes${gate.marked ? ', recorded as interrupted' : ''}` : `would close ${gate.closing.map((p) => p.pid).join(', ') || 'nothing'}`;
    console.log(`dead gate ${named(gate.task)} (pid ${gate.owner} is gone): ${what}${gate.left ? `; ${gate.left} processes of its group are not provably its own and are left alone` : ''}`);
  }
};

// What a round found, without the parts that change every time (age, CPU): --watch prints the tables only when this changes,
// so janitor-watch.log does not grow by a full table every 5 minutes.
let lastSignature = '';
const signatureOf = (inv, items, worktreePlan) => JSON.stringify([
  inv.lsofProblem,
  items.map((s) => [s.action, s.kind, s.pid, s.udid || '', s.why]),
  worktreePlan ? worktreePlan.items.map((w) => [w.action, w.name, w.why]) : null,
  worktreePlan ? worktreePlan.danglingLinks.map((l) => l.name) : null,
]);

const once = async (doApply, kinds = null, { quietWhenUnchanged = false } = {}) => {
  const agents = readAgents(); // before anything is closed: a round that cannot know who works does nothing
  // first, so the rules below see the machine without the dead gate's processes; also in a gate's pre-flight (--kinds)
  try { await reapDeadGates(doApply); } catch (e) { problem(`dead gates skipped: ${whyOf(e)}`); }
  // the dry run never writes: only --apply records what it saw into the claims registry
  const options = { withDevices: !kinds || kinds.some((k) => DEVICE_KINDS.includes(k)), record: doApply };
  const { inv, items } = makePlan(options, agents);
  // worktrees are not part of the pre-gate cleanup (--kinds); a git failure there must not stop the service cleanup
  let worktreePlan = null;
  let worktreeError = '';
  if (!kinds) { try { worktreePlan = makeWorktreePlan(agents); } catch (e) { worktreeError = whyOf(e); } }
  const signature = signatureOf(inv, items, worktreePlan) + worktreeError;
  const unchanged = quietWhenUnchanged && signature === lastSignature;
  lastSignature = signature;
  const header = `janitor ${new Date().toISOString()} ${doApply ? '(apply)' : '(dry run)'} | emulators on adb: ${inv.adb.map((name) => named(name)).join(',') || 'none'}`;
  if (unchanged) console.log(`${header} | no change: ${items.length} services, ${worktreePlan ? worktreePlan.items.length : 0} worktrees`);
  else {
    console.log(header);
    if (inv.lsofProblem) console.log(`no service is closed: ${inv.lsofProblem}`);
    printTable(items);
    for (const s of items.filter((i) => i.action === 'ASK')) console.log(`ASK ${s.pid || s.udid} ${s.task ? named(s.task) : '-'}  (${s.kind}: ${s.why})`);
    for (const s of items.filter((i) => i.action === 'UNSURE')) console.log(`UNSURE ${s.pid || s.udid}  (${s.kind}: ${s.why}${inv.lsofProblem ? '' : `; if it is this project's: janitor --claim ${s.pid || s.udid}`})`);
    if (worktreePlan) printWorktreeTable(worktreePlan);
    if (worktreeError) console.log(`worktrees skipped: ${worktreeError}`);
  }
  const todo = items.filter((i) => i.action === 'CLOSE');
  if (!doApply) {
    console.log(`\nDry run: ${todo.length} would be closed, ${items.filter((i) => i.action === 'ASK').length} need a decision, ${items.filter((i) => i.action === 'UNSURE').length} left alone (not provably this project's). Use --apply to close.`);
    if (worktreePlan) {
      const names = (action) => worktreePlan.items.filter((w) => w.action === action).map((w) => listedPath(w.name)).join(', ') || 'none';
      const listed = git(rules.MAIN_APP, ['worktree', 'list', '--porcelain']);
      const merges = listed.ok ? deadMergeWorktrees(listed.out).map((w) => shownPath(w.path)).join(', ') : '';
      console.log(`Worktrees: would remove ${names('REMOVE')}; would report (ASK) ${names('ASK')}; dangling symlinks to unlink: ${worktreePlan.danglingLinks.map((l) => listedPath(l.name)).join(', ') || 'none'}; merge worktrees whose merge is gone, to unlock and remove: ${merges || 'none'}; plus git worktree prune.`);
    }
    return;
  }
  if (inv.lsofProblem) problems.push(`no service is closed: ${inv.lsofProblem}`);
  if (worktreeError) problems.push(`worktrees skipped: ${worktreeError}`);
  for (const s of items.filter((i) => i.action === 'ASK')) asks.push({ key: `service:${s.kind}:${s.udid || s.pid}`, kind: 'service', name: s.kind, id: String(s.udid || s.pid), why: reasons.serviceReason(s, text) });
  const closed = await apply(items, kinds, options);
  const removedWorktrees = worktreePlan ? (() => { try { return applyWorktreePlan().length; } catch (e) { problem(`worktrees skipped: ${whyOf(e)}`); return 0; } })() : 0;
  if (!unchanged || closed.length || removedWorktrees) console.log(`closed ${closed.length}${worktreePlan ? `, worktrees removed ${removedWorktrees}` : ''}`);
};

// One --apply round at a time in this project. False when another one is still at work after waitMs.
const inTurn = async (waitMs, work) => {
  const dir = path.join(STATE, 'run');
  if (!gateLock.acquire('janitor-round', { dir, waitMs, pollMs: 200 }).ok) return false;
  try { await work(); return true; } finally { gateLock.release('janitor-round', { dir }); }
};
const printReport = (extra) => {
  if (!process.argv.includes('--report')) return;
  const all = [...problems, ...(extra ? [extra] : [])];
  console.log(`${REPORT_MARK}${JSON.stringify({ result: resultOf(all), reason: redact(all.join('; ')).slice(0, 300), asks })}`);
};

const main = async () => {
  const flags = process.argv.slice(2);
  const watch = flags.includes('--watch');
  const doApply = flags.includes('--apply') || watch;
  const kindsFlag = flags.find((f) => f.startsWith('--kinds='));
  const kinds = kindsFlag ? kindsFlag.slice(8).split(',').filter(Boolean) : null;
  const unknown = (kinds || []).filter((k) => !rules.SERVICE_KINDS.includes(k));
  if (unknown.length) throw usageError(`unknown --kinds value: ${unknown.join(',')} (known: ${rules.SERVICE_KINDS.join(',')})`);
  const valueOf = (flag) => { const at = flags.indexOf(flag); return at >= 0 ? flags[at + 1] || '' : null; };
  if (valueOf('--claim') !== null) { console.log(claim(valueOf('--claim'), valueOf('--note') || '')); return undefined; }
  if (valueOf('--unclaim') !== null) { console.log(unclaim(valueOf('--unclaim'))); return undefined; }
  if (doApply && !config.janitor.enabled) { console.log('janitor: off (janitor.enabled is false in monitor.json): nothing was closed or removed'); printReport('refused: janitor.enabled is false'); return undefined; }
  if (doApply && stopRefusal()) throw new Error(`nothing was closed or removed: ${stopRefusal()}`);
  const refusal = doApply && refusalFromWorktree(config, { what: 'close leftover processes and remove merged worktrees of', args: flags });
  if (refusal) throw new Error(refusal);
  if (!watch) {
    if (!doApply) return once(false, kinds);
    // a gate's pre-flight (--kinds) has 90 s in all
    const waitMs = Number(envValue('AGENTDESK_JANITOR_LOCK_WAIT_S') ?? (kinds ? 30 : 120)) * 1000;
    const ran = await inTurn(waitMs, () => once(true, kinds));
    if (!ran) console.log('janitor: another run is at work: nothing was done');
    return printReport(ran ? '' : 'refused: another janitor run is at work');
  }
  // the same failure (no `ps`, say) comes back every 30 seconds: it is written again only when it changes
  let lastFailure = '';
  const failed = (message) => { if (message !== lastFailure) console.error(`janitor: ${message}`); lastFailure = message; };
  // a line each round, whatever happened: where this process cannot be looked at, a quiet log means it is gone (control.js JANITOR_QUIET_MS)
  const still = (what) => console.log(`janitor ${new Date().toISOString()} ${what}`);
  for (;;) {
    problems.length = 0; asks.length = 0; // --report is not for --watch
    try {
      if (await inTurn(0, () => once(true, null, { quietWhenUnchanged: true }))) lastFailure = '';
      else still('another run is at work: this round did nothing');
    } catch (e) {
      if (whyOf(e) === lastFailure) still('this round failed as the one before');
      else failed(whyOf(e));
    }
    // between cleaning rounds: only note which browsers/emulators the project is running, so their origin stays provable
    for (let waited = OBSERVE_MS; waited < WATCH_MS; waited += OBSERVE_MS) {
      await sleep(OBSERVE_MS);
      // also between the rounds: the next gate waits only 120 s for a dead gate's tests before it starts beside them
      try { await inTurn(0, () => reapDeadGates(true)); } catch (e) { failed(whyOf(e)); }
      try { observe(); } catch (e) { failed(whyOf(e)); }
    }
    await sleep(OBSERVE_MS);
  }
};

main().catch((e) => { console.error(`janitor: ${whyOf(e)}`); printReport(whyOf(e)); process.exitCode = e.exitCode || 1; });
