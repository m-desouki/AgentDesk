// The automatic intervention when the machine load is in danger (lib/load-level.js: above 3 x the core count for 20 s). It acts on
// THIS project's test runs only, by itself, with no card and no waiting for anyone:
//   step 1, on entering danger: new agent launches are refused (hooks/record-agent.js), new gates and new `npm test` runs wait
//           (verify.js, scripts/test.js), all three by reading <stateDir>/load-guard.json; and this project's running test trees get
//           background priority (macOS `taskpolicy -b -p`, undone with -B; elsewhere nothing changes and the log says so).
//   step 2, still danger PAUSE_AFTER_MS (2 min) later: the trees are paused (SIGSTOP), and resumed (SIGCONT) on leaving.
//   step 3, still danger STOP_AFTER_MS (5 min) after entering: the heaviest TASK gate is stopped through verify.js's own SIGTERM path
//           and put back in the queue: it starts again, on its lane, when the danger ends.
//   steps 2 and 3 do not start while the load is under the leave line (0.8 x the danger line); one whose time has come runs when the
//           load is at or above that line again with the guard still active. What is paused stays paused until the guard lets go.
//   leaving danger: everything paused resumes, priorities come back, the stopped gates start again.
// NEVER touched: a MAIN gate (nor anything in its tree, such as the `npm test` its lane runs), a merge, a deploy, a credit run, an
// agent itself, anything outside this project. Only the runs in lib/test-runs.js are candidates, and each must prove itself: the
// recorded pid AND start time of its owner and of its root (like control.js), the root a child of the owner, the owner this project's
// verify.js (a gate) or scripts/test.js (`npm test`) by its command line and by project ancestry (lib/janitor-rules.js inProject), and
// its root inside no other gate's tree. Resuming needs less: every pid that was stopped is kept with its start time, so a tree whose
// owner died meanwhile still gets SIGCONT. The owners also resume their own tree when the guard file goes stale (healIfStale), so a
// server killed outright leaves nothing stopped for long. Every step writes one feed line. The process tools come in as `deps`.
const fs = require('fs');
const path = require('path');
const { limitsOf, createTracker, levelOf, SLEEP_GAP_MS, LEAVE_MS } = require('./load-level');
const testRuns = require('./test-runs');
const { sameStart } = require('./platform/posix');

const PAUSE_AFTER_MS = 2 * 60 * 1000;
const STOP_AFTER_MS = 5 * 60 * 1000;
const STALE_MS = 30 * 1000; // a guard file not refreshed for this long belongs to a server that is gone: it holds nothing
const TASK_GATE = /^TASK-\d+(?:\.\d+)*$/;
const LANES = ['full', 'fast'];
const OWNER_SCRIPT = { gate: /(?:^|[\s/])verify\.js(?:\s|$)/, 'npm-test': /(?:^|[\s/])scripts\/test\.js(?:\s|$)/ };

const guardFile = (stateDir) => path.join(stateDir, 'load-guard.json');
const readFileState = (stateDir) => { try { return JSON.parse(fs.readFileSync(guardFile(stateDir), 'utf8')) || {}; } catch { return {}; } };
// fresh: written less than STALE_MS ago, and not in the future (a time ahead of the clock would hold for ever)
// The gate id a verify.js command line names: the first argument after verify.js.
const gateIdOf = (command) => {
  const words = String(command || '').trim().split(/\s+/);
  const at = words.findIndex((word) => /(?:^|\/)verify\.js$/.test(word));
  return at >= 0 ? String(words[at + 1] || '') : '';
};

const isFresh = (updatedAt, now) => { const age = now - Date.parse(updatedAt || ''); return age >= 0 && age < STALE_MS; };

// For the readers (the agent hook, verify.js, scripts/test.js): { active, step, since } — active only while a live server keeps it fresh.
// releasesAt: set while the load is under the leave line, the time the guard lets go if it stays there; '' otherwise.
const readGuard = (stateDir, now = Date.now()) => {
  const state = readFileState(stateDir);
  return { active: Boolean(state.active && isFresh(state.updatedAt, now)), step: state.step || 0, since: state.since || '', one: state.one, danger: state.danger, releasesAt: state.releasesAt || '' };
};

// For a run's owner: its tree is marked paused but no live server holds it any more (killed outright): resume it now and stop leaving
// time out of the limit. Returns true when it did.
const healIfStale = ({ file, stateDir, resume, now = Date.now() }) => {
  if (!file || !testRuns.isPaused(file) || readGuard(stateDir, now).active) return false;
  try { resume(); } catch { /* the tree ended meanwhile */ }
  testRuns.setPaused(file, false);
  return true;
};

const validRequeue = (r) => Boolean(r) && TASK_GATE.test(String(r.task)) && typeof r.target === 'string' && (r.target === '' || (path.isAbsolute(r.target) && !/[\0\r\n]/.test(r.target)))
  && (r.lane === undefined || r.lane === '' || LANES.includes(r.lane));
// Is this the process the record names? Its start time read in C and UTC (startC) is compared as it is; a record without one (an older
// version, scripts/test.js) is read by sameStart. Acting on a run needs proof: what cannot be told counts as not.
const isRecorded = (now, start, startC) => Boolean(now) && (startC ? now === startC : sameStart(start, now) === true);
const pidPairs = (list) => (Array.isArray(list) ? list.filter((p) => Array.isArray(p) && Number.isInteger(p[0]) && p[0] > 1 && typeof p[1] === 'string' && p[1]) : []);
const heldOf = (raw) => {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [file, h] of Object.entries(raw)) {
    if (!h || !Number.isInteger(h.root) || typeof h.rootStart !== 'string') continue;
    out[file] = { root: h.root, rootStart: h.rootStart, group: h.group === true, paused: Boolean(h.paused), stopped: pidPairs(h.stopped), lowered: pidPairs(h.lowered) };
  }
  return out;
};

const writeFileState = (stateDir, state) => {
  try {
    const file = guardFile(stateDir);
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(state)}\n`);
    fs.renameSync(temp, file);
  } catch { /* a guard that cannot write still acts; the readers then hold nothing */ }
};

const ancestorsOf = (pid, byPid) => {
  const out = [];
  for (let cur = byPid.get(pid); cur && cur.ppid > 1 && !out.includes(cur.ppid); cur = byPid.get(cur.ppid)) out.push(cur.ppid);
  return out;
};
const treeOf = (root, procs) => {
  const order = [root];
  const seen = new Set(order);
  for (let grew = true; grew;) {
    grew = false;
    for (const p of procs) if (seen.has(p.ppid) && !seen.has(p.pid)) { seen.add(p.pid); order.push(p.pid); grew = true; }
  }
  return order;
};
const realAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

const createGuard = ({ stateDir, deps, pauseAfterMs = PAUSE_AFTER_MS, stopAfterMs = STOP_AFTER_MS, tracker = createTracker() }) => {
  const d = { log: () => {}, feed: () => {}, translate: (_language, key) => key, language: 'en', spawnGate: () => {}, alive: realAlive, forget: () => {}, selfPids: new Set([process.pid]), isGateTarget: () => true, ...deps };
  const saved = readFileState(stateDir);
  // held: file -> { root, rootStart, paused, stopped: [[pid, start]], lowered: [[pid, start]] }: what this guard did, enough to undo it
  // without the owner and without the record file
  let state = { active: false, step: 0, since: null, held: heldOf(saved.held), weights: {}, stopped: [], requeue: Array.isArray(saved.requeue) ? saved.requeue.filter(validRequeue) : [] };
  let toldNoPriority = false;
  let recovering = Boolean(Object.keys(state.held).length || state.requeue.length);

  // The run proven to be this project's test tree, or null.
  const verify = (entry, procs, byPid, starts, gateTrees) => {
    if (!OWNER_SCRIPT[entry.kind]) return null;
    if (entry.kind === 'gate' && !TASK_GATE.test(String(entry.task || ''))) return null;
    if (!Number.isInteger(entry.owner) || entry.owner <= 1 || !entry.ownerStart || !entry.rootStart) return null;
    if (!isRecorded(starts.get(entry.root), entry.rootStart, entry.rootStartC) || !isRecorded(starts.get(entry.owner), entry.ownerStart, entry.ownerStartC)) return null;
    // a merge runs `verify.js TASK-n` in a temporary worktree of its own: that gate is the merge's, never touched (the header)
    if (entry.kind === 'gate' && !d.isGateTarget(String(entry.target || ''))) return null;
    const root = byPid.get(entry.root);
    const owner = byPid.get(entry.owner);
    if (!root || !owner || root.ppid !== entry.owner) return null;
    if (!OWNER_SCRIPT[entry.kind].test(owner.command)) return null;
    // a gate's owner is `verify.js <ID> ...`: its id must be the record's, so a record rewritten from MAIN to a TASK id is not believed
    if (entry.kind === 'gate' && gateIdOf(owner.command) !== entry.task) return null;
    const line = [entry.owner, ...ancestorsOf(entry.owner, byPid)];
    const ours = line.some((pid) => { const p = byPid.get(pid); return p && (d.inProject({ cwd: '', command: p.command }) || d.inProject({ cwd: d.cwdOf(pid) || '', command: p.command })); });
    if (!ours) return null;
    // inside another gate's tree (the `npm test` of a MAIN gate's lane, say): that gate decides, and a MAIN gate is never touched
    if (gateTrees.some((g) => g.file !== entry.file && g.tree.has(entry.root))) return null;
    const tree = treeOf(entry.root, procs).filter((pid) => pid > 1 && !d.selfPids.has(pid));
    const cpu = tree.reduce((sum, pid) => sum + (Number(byPid.get(pid)?.cpu) || 0), 0);
    return { entry, tree, cpu };
  };
  const targets = () => {
    const records = d.list();
    // a record whose processes are all gone is dropped (their pids are not even alive: nothing to judge)
    const live = records.filter((e) => {
      if (d.alive(e.root) || (Number.isInteger(e.owner) && d.alive(e.owner))) return true;
      testRuns.unregister(e.file);
      return false;
    });
    if (!live.length) return [];
    const procs = d.processes();
    const byPid = new Map(procs.map((p) => [p.pid, p]));
    const starts = d.starts([...new Set(live.flatMap((e) => [e.root, ...(Number.isInteger(e.owner) ? [e.owner] : [])]))]);
    const gateTrees = live.filter((e) => e.kind === 'gate' && isRecorded(starts.get(e.root), e.rootStart, e.rootStartC)).map((e) => ({ file: e.file, tree: new Set(treeOf(e.root, procs)) }));
    return live.map((e) => verify(e, procs, byPid, starts, gateTrees)).filter(Boolean);
  };
  const holdOf = (t) => (state.held[t.entry.file] ||= { root: t.entry.root, rootStart: t.entry.rootStart, group: t.entry.group === true, paused: false, stopped: [], lowered: [] });
  const startsOf = (pids) => (pids.length ? d.starts(pids) : new Map());
  const remember = (list, pids) => {
    const known = new Set(list.map((p) => p[0]));
    const fresh = pids.filter((pid) => !known.has(pid));
    const starts = startsOf(fresh);
    for (const pid of fresh) if (starts.get(pid)) list.push([pid, starts.get(pid)]);
    return fresh.filter((pid) => starts.get(pid));
  };
  // the pids of a list that are still the same processes (same start time; one a previous server wrote in its own language counts);
  // null when `ps` gave no answer while some of them are still alive
  const stillSame = (list) => {
    const starts = startsOf(list.map((p) => p[0]));
    if (list.length && !starts.size && list.some(([pid]) => d.alive(pid))) return null;
    return list.filter(([pid, start]) => starts.has(pid) && sameStart(start, starts.get(pid)) !== false).map(([pid]) => pid);
  };

  const lower = (t) => {
    if (t.entry.background) return; // the gate already runs in the background by its own setting: not ours to change back
    const h = holdOf(t);
    const before = h.lowered.length;
    const pids = remember(h.lowered, t.tree);
    if (!pids.length) return;
    const answer = d.priority(pids, true);
    if (!answer.ok) { h.lowered.length = before; if (!toldNoPriority) { toldNoPriority = true; d.log(`load guard: priority not changed: ${answer.line}`); } }
  };
  const pause = (t) => {
    const h = holdOf(t);
    // the owner resumed its own tree (healIfStale: the guard file went stale, after a machine sleep say) and took the mark away: what was
    // stopped is stopped again, or the tests ran in the danger with the record saying paused and no time limit (TASK-672, audit P4-F33)
    if (h.paused && !testRuns.isPaused(t.entry.file)) for (const pid of stillSame(h.stopped) || []) { try { d.signal(pid, 'SIGSTOP'); } catch { /* gone */ } }
    for (const pid of remember(h.stopped, t.tree)) { try { d.signal(pid, 'SIGSTOP'); } catch { /* gone */ } }
    h.paused = true;
    testRuns.setPaused(t.entry.file, true);
  };
  // SIGCONT to every pid that was stopped and is still the same process: no owner and no record needed. When `ps` gives no answer, the
  // gate's own test group gets SIGCONT (harmless to a running one) and everything stays on record, mark included, for the next tick and
  // for the owner (healIfStale): forgotten here, the tests stayed stopped until the gate's time limit failed it.
  const resumeFile = (file) => {
    const h = state.held[file];
    if (!h) return false;
    const was = h.paused;
    const same = stillSame(h.stopped);
    if (same === null) {
      if (h.group) { try { d.signal(-h.root, 'SIGCONT'); } catch { /* gone */ } }
      return false;
    }
    for (const pid of same) { try { d.signal(pid, 'SIGCONT'); } catch { /* gone */ } }
    h.stopped = [];
    h.paused = false;
    testRuns.setPaused(file, false);
    return was;
  };
  const lowerBack = (file) => {
    const h = state.held[file];
    if (!h || !h.lowered.length) return;
    const pids = stillSame(h.lowered) || [];
    if (pids.length) d.priority(pids, false);
    h.lowered = [];
  };

  const step1 = (one, limits) => {
    const found = targets();
    for (const t of found) lower(t);
    d.feed('warn', d.translate(d.language, 'lguard.feed.step1', { load: one.toFixed(1), limit: limits.danger, n: found.length }));
  };
  // when the guard lets go if the load stays under the leave line (the tracker's own count), or ''
  const releasesAt = () => {
    const { belowSince } = tracker.state();
    return state.active && belowSince !== null ? new Date(belowSince + LEAVE_MS).toISOString() : '';
  };
  const step2 = () => {
    const found = targets();
    for (const t of found) { state.weights[t.entry.file] = t.cpu; pause(t); }
    d.feed('warn', d.translate(d.language, 'lguard.feed.step2', { load: lastOne.toFixed(1), n: found.length }));
  };
  const step3 = () => {
    const gates = targets().filter((t) => t.entry.kind === 'gate');
    const weight = (t) => state.weights[t.entry.file] ?? t.cpu;
    const heaviest = gates.sort((a, b) => weight(b) - weight(a) || b.tree.length - a.tree.length)[0];
    if (!heaviest) { d.feed('warn', d.translate(d.language, 'lguard.feed.step3none', { load: lastOne.toFixed(1) })); return; }
    const { file, task, target, lane, owner } = heaviest.entry;
    resumeFile(file); // its tests must be able to end cleanly
    state.stopped.push(file); // ending now: never paused again
    try { d.signal(owner, 'SIGTERM'); } catch { /* ended by itself meanwhile */ }
    const again = { task, target: target || '', ...(LANES.includes(lane) ? { lane } : {}) };
    if (validRequeue(again) && !state.requeue.some((r) => r.task === task)) state.requeue.push(again);
    d.feed('warn', d.translate(d.language, 'lguard.feed.step3', { load: lastOne.toFixed(1), id: task }));
  };
  // While in danger: a run that appeared, or a process a paused tree started, gets the same treatment as the rest. With the load under
  // the leave line (hasFallen) no run is newly paused; one already paused is kept paused.
  const maintain = (hasFallen) => {
    for (const t of targets().filter((x) => !state.stopped.includes(x.entry.file))) {
      lower(t);
      if (state.step >= 2 && (!hasFallen || state.held[t.entry.file]?.paused)) pause(t);
    }
  };
  // Resumes and restores; returns how many runs it resumed. A run `ps` could not answer for stays held, and the next tick tries again.
  const undo = () => {
    let resumed = 0;
    for (const file of Object.keys(state.held)) {
      if (resumeFile(file)) resumed += 1;
      lowerBack(file);
      if (state.held[file].stopped.length) continue;
      testRuns.setPaused(file, false);
      delete state.held[file];
    }
    if (Object.keys(state.held).length) recovering = true;
    return resumed;
  };
  const restartQueued = () => {
    const ids = [];
    for (const r of state.requeue.filter(validRequeue)) {
      if (!d.isGateTarget(r.target)) { d.log(`load guard: ${r.task} not started again: its folder ${r.target} is gone`); continue; }
      try { d.spawnGate(r); ids.push(r.task); } catch (e) { d.log(`load guard: could not start ${r.task} again: ${e && e.message}`); }
    }
    state.requeue = [];
    return ids;
  };
  const leave = () => {
    const resumed = undo();
    const ids = restartQueued();
    state = { ...state, active: false, step: 0, since: null, weights: {}, stopped: [] };
    d.forget();
    d.feed('info', ids.length ? d.translate(d.language, 'lguard.feed.leaveGates', { n: resumed, ids: ids.join(', ') }) : d.translate(d.language, 'lguard.feed.leave', { n: resumed }));
  };

  let lastOne = 0;
  let lastTickAt = null;
  const persist = (at, danger) => writeFileState(stateDir, { v: 2, active: state.active, step: state.step, since: state.since ? new Date(state.since).toISOString() : '', updatedAt: new Date(at).toISOString(), one: lastOne, danger, releasesAt: releasesAt(), held: state.held, requeue: state.requeue });

  const tick = ({ one, cores, loadStart = null, at = Date.now() }) => {
    const limits = limitsOf({ cores, loadStart });
    const load = Number(one) || 0;
    lastOne = load;
    const hasFallen = load < limits.leave;
    if (recovering) {
      // a server that stopped during a danger left runs paused: they resume now; its stopped gates start once the load is under 3n
      recovering = false;
      const resumed = undo();
      if (resumed) d.log(`load guard: resumed ${resumed} test run(s) a previous server had paused`);
      persist(at, limits.danger);
    }
    // a machine sleep is no time in danger: the steps count awake time only (TASK-672, audit P4-F9)
    const gap = lastTickAt === null ? 0 : at - lastTickAt;
    lastTickAt = at;
    if (gap > SLEEP_GAP_MS && state.since !== null) state.since += gap;
    const r = tracker.step({ one: load, at, limits });
    // gates a previous server stopped wait in the file: they start once the load is under 3n with no danger state, also when this server
    // never entered one (restarted during the danger, the load fell within its first minute; TASK-672, audit P4-F32)
    if (!state.active && !r.danger && state.requeue.length && levelOf(load, limits) !== 'danger') { restartQueued(); persist(at, limits.danger); }
    if (r.change === 'enter') { state = { ...state, active: true, step: 1, since: at }; step1(load, limits); }
    if (state.active) {
      if (!hasFallen && state.step < 2 && at - state.since >= pauseAfterMs) { state.step = 2; step2(); }
      if (!hasFallen && state.step < 3 && at - state.since >= stopAfterMs) { state.step = 3; step3(); }
      if (r.change !== 'enter') maintain(hasFallen);
    }
    if (r.change === 'leave') leave();
    if (state.active || r.change === 'leave' || state.requeue.length) persist(at, limits.danger);
    return { level: r.level, limits, guard: { active: state.active, step: state.step, since: state.since ? new Date(state.since).toISOString() : '', releasesAt: releasesAt() } };
  };

  // The server is stopping: nothing it paused may stay paused. The gates waiting for their restart stay in the file for the next server.
  const release = () => {
    if (!state.active && !Object.keys(state.held).length) return;
    undo();
    state = { ...state, active: false, step: 0, since: null };
    persist(Date.now(), 0);
  };

  return { tick, release, state: () => state };
};

// The real process tools, for the server. Only what lib/test-runs.js recorded is ever passed to them.
const systemDeps = ({ stateDir, root, worktreesDir, language = 'en', translate = require('./i18n-safe').translate, monitorDir = path.join(__dirname, '..'), log = console.log, feed = () => {} }) => {
  const { execFileSync, spawn } = require('child_process');
  const platform = require('./platform');
  const rules = require('./janitor-rules');
  const TASKPOLICY = '/usr/sbin/taskpolicy';
  // Asked only in danger, never at start (a `ps` that hangs must not hold the server up): this server and the process that started it.
  const selfPids = new Set([process.pid, process.ppid]);
  const cwds = new Map(); // pid -> folder, for one danger at a time: lsof is slow, and an ancestor's folder does not change
  const worktrees = () => worktreesDir || rules.WORKTREES_DIR;
  const inWorktrees = (cwd) => Boolean(cwd) && [worktrees()].filter(Boolean).some((dir) => cwd === dir || cwd.startsWith(`${dir}${path.sep}`));
  return {
    list: () => testRuns.list(stateDir),
    starts: (pids) => new Map([...platform.inspectPids(pids)].map(([pid, info]) => [pid, info.start])),
    processes: () => { if (cwds.size > 500) cwds.clear(); return rules.parsePs(platform.allProcesses() || ''); },
    cwdOf: (pid) => { if (!cwds.has(pid)) cwds.set(pid, platform.workingDirOf(pid)); return cwds.get(pid); },
    forget: () => cwds.clear(),
    // a task gate runs in the project or in one of its worktrees; a merge's runs in a temporary one elsewhere. Gone: nothing to run again
    isGateTarget: (target) => !target || ((target === root || inWorktrees(target)) && fs.existsSync(target)),
    inProject: (proc) => rules.inProject(proc) || inWorktrees(proc.cwd),
    signal: (pid, sig) => process.kill(pid, sig),
    priority: (pids, background) => {
      if (process.platform !== 'darwin' || !fs.existsSync(TASKPOLICY)) return { ok: false, line: `no taskpolicy on ${process.platform}` };
      for (const pid of pids) { try { execFileSync(TASKPOLICY, [background ? '-b' : '-B', '-p', String(pid)], { stdio: 'ignore', timeout: 5000, windowsHide: true }); } catch { /* gone */ } }
      return { ok: true, line: '' };
    },
    // checked again here: only a TASK id, an absolute folder and a known lane ever reach the command line (no shell)
    spawnGate: (r) => {
      if (!validRequeue(r)) throw new Error('not a gate to start again');
      const args = [path.join(monitorDir, 'verify.js'), r.task, ...(r.target ? [r.target] : [])];
      spawn(process.execPath, args, { cwd: root, detached: true, stdio: 'ignore', env: { ...process.env, ...(r.lane ? { AGENTDESK_GATE_LANE: r.lane } : {}) }, windowsHide: true }).unref();
      log(`load guard: started ${r.task} again${r.lane ? ` (${r.lane} lane)` : ''}`);
    },
    selfPids,
    log,
    feed,
    translate,
    language,
  };
};

module.exports = { gateIdOf, createGuard, systemDeps, readGuard, healIfStale, validRequeue, guardFile, PAUSE_AFTER_MS, STOP_AFTER_MS, STALE_MS };
