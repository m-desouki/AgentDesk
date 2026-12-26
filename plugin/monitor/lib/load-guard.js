// The automatic intervention when the machine load is in danger (lib/load-level.js: above 3 x the core count for a minute). It acts on
// THIS project's test runs only, by itself, with no card and no waiting for anyone:
//   step 1, on entering danger: new agent launches are refused (hooks/record-agent.js), new gates and new `npm test` runs wait
//           (verify.js, scripts/test.js), all three by reading <stateDir>/load-guard.json; and this project's running test trees get
//           background priority (macOS `taskpolicy -b -p`, undone with -B; elsewhere nothing changes and the log says so).
//   step 2, still danger PAUSE_AFTER_MS (2 min) later: the trees are paused (SIGSTOP), and resumed (SIGCONT) on leaving.
//   step 3, still danger STOP_AFTER_MS (5 min) after entering: the heaviest TASK gate is stopped through verify.js's own SIGTERM path
//           and put back in the queue: it starts again when the danger ends.
//   leaving danger: everything paused resumes, priorities come back, the stopped gates start again.
// NEVER touched: a MAIN gate, a merge, a deploy, a credit run, an agent itself, anything outside this project. Only the runs in
// lib/test-runs.js are candidates; each is proven by its recorded pid AND start time (owner and root, like control.js) and by project
// ancestry (lib/janitor-rules.js inProject on the root or one of its ancestors). A run that fails a check is left alone.
// Every step writes one feed line. The process tools come in as `deps`, so the tests drive it with fakes or with their own processes.
const fs = require('fs');
const path = require('path');
const { limitsOf, createTracker, levelOf } = require('./load-level');
const testRuns = require('./test-runs');

const PAUSE_AFTER_MS = 2 * 60 * 1000;
const STOP_AFTER_MS = 5 * 60 * 1000;
const STALE_MS = 30 * 1000; // a guard file not refreshed for this long belongs to a server that is gone: it holds nothing
const TASK_GATE = /^TASK-\d+(?:\.\d+)*$/;

const guardFile = (stateDir) => path.join(stateDir, 'load-guard.json');
const readFileState = (stateDir) => { try { return JSON.parse(fs.readFileSync(guardFile(stateDir), 'utf8')) || {}; } catch { return {}; } };

// For the readers (the agent hook, verify.js, scripts/test.js): { active, step, since } — active only while a live server keeps it fresh.
const readGuard = (stateDir, now = Date.now()) => {
  const state = readFileState(stateDir);
  const fresh = now - Date.parse(state.updatedAt || 0) < STALE_MS;
  return { active: Boolean(state.active && fresh), step: state.step || 0, since: state.since || '', one: state.one, danger: state.danger };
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

const createGuard = ({ stateDir, deps, pauseAfterMs = PAUSE_AFTER_MS, stopAfterMs = STOP_AFTER_MS, tracker = createTracker() }) => {
  const d = { log: () => {}, feed: () => {}, translate: (_language, key) => key, language: 'en', spawnGate: () => {}, selfPids: new Set([process.pid]), ...deps };
  const saved = readFileState(stateDir);
  let state = { active: false, step: 0, since: null, paused: [], lowered: [], weights: {}, stopped: [], requeue: Array.isArray(saved.requeue) ? saved.requeue : [] };
  const applied = new Map(); // file -> Set of pids already given background priority / already stopped in this danger
  let toldNoPriority = false;
  let recovering = Boolean(saved.paused?.length || saved.lowered?.length || state.requeue.length);

  // The run proven to be this project's test tree, or null. Never MAIN, never anything whose pid or start time does not match the record.
  const verify = (entry, procs) => {
    if (entry.kind === 'gate' && !TASK_GATE.test(String(entry.task || ''))) return null;
    if (entry.kind !== 'gate' && entry.kind !== 'npm-test') return null;
    const pids = [entry.root, ...(Number.isInteger(entry.owner) ? [entry.owner] : [])];
    const starts = d.starts(pids);
    if (!entry.rootStart || starts.get(entry.root) !== entry.rootStart) return null;
    if (Number.isInteger(entry.owner) && (!entry.ownerStart || starts.get(entry.owner) !== entry.ownerStart)) return null;
    const byPid = new Map(procs.map((p) => [p.pid, p]));
    if (!byPid.has(entry.root)) return null;
    const line = [entry.root, ...ancestorsOf(entry.root, byPid)];
    const ours = line.some((pid) => { const p = byPid.get(pid); return p && (d.inProject({ cwd: '', command: p.command }) || d.inProject({ cwd: d.cwdOf(pid) || '', command: p.command })); });
    if (!ours) return null;
    const tree = treeOf(entry.root, procs).filter((pid) => pid > 1 && !d.selfPids.has(pid));
    const cpu = tree.reduce((sum, pid) => sum + (Number(byPid.get(pid)?.cpu) || 0), 0);
    return { entry, tree, cpu };
  };
  const targets = (files = null) => {
    const procs = d.processes();
    return d.list().filter((e) => !files || files.includes(e.file)).map((e) => verify(e, procs)).filter(Boolean);
  };
  const lower = (t, background) => {
    if (t.entry.background) return; // the gate already runs in the background by its own setting: not ours to change back
    const done = applied.get(`p:${t.entry.file}`) || new Set();
    const pids = background ? t.tree.filter((pid) => !done.has(pid)) : t.tree;
    if (!pids.length) return;
    const answer = d.priority(pids, background);
    if (!answer.ok) { if (!toldNoPriority) { toldNoPriority = true; d.log(`load guard: priority not changed: ${answer.line}`); } return; }
    if (background) { pids.forEach((pid) => done.add(pid)); applied.set(`p:${t.entry.file}`, done); } else applied.delete(`p:${t.entry.file}`);
  };
  const pause = (t) => {
    const done = applied.get(`s:${t.entry.file}`) || new Set();
    for (const pid of t.tree) if (!done.has(pid)) { try { d.signal(pid, 'SIGSTOP'); done.add(pid); } catch { /* gone */ } }
    applied.set(`s:${t.entry.file}`, done);
    testRuns.setPaused(t.entry.file, true);
  };
  const resume = (t) => {
    for (const pid of t.tree) { try { d.signal(pid, 'SIGCONT'); } catch { /* gone */ } }
    applied.delete(`s:${t.entry.file}`);
    testRuns.setPaused(t.entry.file, false);
  };
  const add = (list, file) => (list.includes(file) ? list : [...list, file]);

  const step1 = (one, limits) => {
    const found = targets();
    for (const t of found) { lower(t, true); state.lowered = add(state.lowered, t.entry.file); }
    d.feed('warn', d.translate(d.language, 'lguard.feed.step1', { load: one.toFixed(1), limit: limits.danger, n: found.length }));
  };
  const step2 = () => {
    const found = targets();
    for (const t of found) { state.weights[t.entry.file] = t.cpu; pause(t); state.paused = add(state.paused, t.entry.file); }
    d.feed('warn', d.translate(d.language, 'lguard.feed.step2', { n: found.length }));
  };
  const step3 = () => {
    const gates = targets().filter((t) => t.entry.kind === 'gate');
    const weight = (t) => state.weights[t.entry.file] ?? t.cpu;
    const heaviest = gates.sort((a, b) => weight(b) - weight(a) || b.tree.length - a.tree.length)[0];
    if (!heaviest) { d.feed('warn', d.translate(d.language, 'lguard.feed.step3none', {})); return; }
    resume(heaviest); // its tests must be able to end cleanly
    state.paused = state.paused.filter((f) => f !== heaviest.entry.file);
    state.stopped = add(state.stopped, heaviest.entry.file); // ending now: never paused again
    try { d.signal(heaviest.entry.owner, 'SIGTERM'); } catch { /* ended by itself meanwhile */ }
    if (!state.requeue.some((r) => r.task === heaviest.entry.task)) state.requeue.push({ task: heaviest.entry.task, target: heaviest.entry.target || '' });
    d.feed('warn', d.translate(d.language, 'lguard.feed.step3', { id: heaviest.entry.task }));
  };
  // While in danger: a run that appeared, or a process a paused tree started, gets the same treatment as the rest.
  const maintain = () => {
    for (const t of targets().filter((x) => !state.stopped.includes(x.entry.file))) {
      lower(t, true);
      state.lowered = add(state.lowered, t.entry.file);
      if (state.step >= 2) { pause(t); state.paused = add(state.paused, t.entry.file); }
    }
  };
  // Resumes and restores; returns how many runs it resumed.
  const undo = () => {
    const files = [...new Set([...state.paused, ...state.lowered, ...(saved.paused || []), ...(saved.lowered || [])])];
    const found = files.length ? targets(files) : [];
    let resumed = 0;
    for (const t of found) {
      if (state.paused.includes(t.entry.file) || (saved.paused || []).includes(t.entry.file)) { resume(t); resumed += 1; }
      lower(t, false);
    }
    for (const file of files) testRuns.setPaused(file, false);
    saved.paused = []; saved.lowered = [];
    applied.clear();
    return resumed;
  };
  const restartQueued = () => {
    const ids = state.requeue.map((r) => r.task);
    for (const r of state.requeue) { try { d.spawnGate(r); } catch (e) { d.log(`load guard: could not start ${r.task} again: ${e && e.message}`); } }
    state.requeue = [];
    return ids;
  };
  const leave = () => {
    const resumed = undo();
    const ids = restartQueued();
    state = { ...state, active: false, step: 0, since: null, paused: [], lowered: [], weights: {}, stopped: [] };
    d.feed('info', ids.length ? d.translate(d.language, 'lguard.feed.leaveGates', { n: resumed, ids: ids.join(', ') }) : d.translate(d.language, 'lguard.feed.leave', { n: resumed }));
  };

  let lastOne = 0;
  const persist = (at, danger) => writeFileState(stateDir, { v: 1, active: state.active, step: state.step, since: state.since ? new Date(state.since).toISOString() : '', updatedAt: new Date(at).toISOString(), one: lastOne, danger, paused: state.paused, lowered: state.lowered, requeue: state.requeue });

  const tick = ({ one, cores, loadStart = null, at = Date.now() }) => {
    const limits = limitsOf({ cores, loadStart });
    const load = Number(one) || 0;
    lastOne = load;
    if (recovering) {
      // a server that stopped during a danger left runs paused: they resume now; its stopped gates start once the load is under 3n
      recovering = false;
      const resumed = undo();
      if (resumed) d.log(`load guard: resumed ${resumed} test run(s) a previous server had paused`);
      if (state.requeue.length && levelOf(load, limits) !== 'danger') restartQueued();
    }
    const r = tracker.step({ one: load, at, limits });
    if (r.change === 'enter') { state = { ...state, active: true, step: 1, since: at }; step1(load, limits); }
    if (state.active) {
      if (state.step < 2 && at - state.since >= pauseAfterMs) { state.step = 2; step2(); }
      if (state.step < 3 && at - state.since >= stopAfterMs) { state.step = 3; step3(); }
      if (r.change !== 'enter') maintain();
    }
    if (r.change === 'leave') leave();
    if (state.active || r.change === 'leave' || state.requeue.length) persist(at, limits.danger);
    return { level: r.level, limits, guard: { active: state.active, step: state.step, since: state.since ? new Date(state.since).toISOString() : '' } };
  };

  // The server is stopping: nothing it paused may stay paused. The gates waiting for their restart stay in the file for the next server.
  const release = () => {
    if (!state.active && !saved.paused?.length) return;
    undo();
    state = { ...state, active: false, step: 0, since: null, paused: [], lowered: [] };
    persist(Date.now(), 0);
  };

  return { tick, release, state: () => state };
};

// The real process tools, for the server. Only what lib/test-runs.js recorded is ever passed to them.
const systemDeps = ({ stateDir, root, language = 'en', translate = require('./i18n-safe').translate, monitorDir = path.join(__dirname, '..'), log = console.log, feed = () => {} }) => {
  const { execFileSync, spawn } = require('child_process');
  const platform = require('./platform');
  const rules = require('./janitor-rules');
  const TASKPOLICY = '/usr/sbin/taskpolicy';
  // Asked only in danger, never at start (a `ps` that hangs must not hold the server up): this server and the process that started it.
  const selfPids = new Set([process.pid, process.ppid]);
  const cwds = new Map(); // pid -> folder, for one danger at a time: lsof is slow, and an ancestor's folder does not change
  const inWorktrees = (cwd) => Boolean(cwd) && [rules.WORKTREES_DIR].filter(Boolean).some((dir) => cwd === dir || cwd.startsWith(`${dir}/`));
  return {
    list: () => testRuns.list(stateDir),
    starts: (pids) => new Map([...platform.inspectPids(pids)].map(([pid, info]) => [pid, info.start])),
    processes: () => { if (cwds.size > 500) cwds.clear(); return rules.parsePs(platform.allProcesses() || ''); },
    cwdOf: (pid) => { if (!cwds.has(pid)) cwds.set(pid, platform.workingDirOf(pid)); return cwds.get(pid); },
    inProject: (proc) => rules.inProject(proc) || inWorktrees(proc.cwd),
    signal: (pid, sig) => process.kill(pid, sig),
    priority: (pids, background) => {
      if (process.platform !== 'darwin' || !fs.existsSync(TASKPOLICY)) return { ok: false, line: `no taskpolicy on ${process.platform}` };
      for (const pid of pids) { try { execFileSync(TASKPOLICY, [background ? '-b' : '-B', '-p', String(pid)], { stdio: 'ignore', timeout: 5000 }); } catch { /* gone */ } }
      return { ok: true, line: '' };
    },
    spawnGate: ({ task, target }) => {
      const args = [path.join(monitorDir, 'verify.js'), task, ...(target ? [target] : [])];
      spawn(process.execPath, args, { cwd: root, detached: true, stdio: 'ignore' }).unref();
      log(`load guard: started ${task} again`);
    },
    selfPids,
    log,
    feed,
    translate,
    language,
  };
};

module.exports = { createGuard, systemDeps, readGuard, guardFile, PAUSE_AFTER_MS, STOP_AFTER_MS, STALE_MS };
