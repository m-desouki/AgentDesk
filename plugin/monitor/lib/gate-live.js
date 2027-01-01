// Live test view for the monitor: which gate (verify.js) is running, its lane, counts so far, the test that just
// finished, the test files running right now and any failure by name. No dependencies.
// verify.js streams the lane command's output into state/logs/<ID>.log; this module tails each log by byte offset (never
// re-reads what it already parsed) and keeps one small parser state per run. `node --test` (spec reporter) is read test by
// test; Vitest and pytest by their summary and failure lines (lib/test-summary.js, 0.2.1).
const fs = require('fs');
const path = require('path');
const { StringDecoder } = require('string_decoder');
const { describeTest } = require('./test-names');
const gateEstimate = require('./gate-estimate');
const { readChecks: asRead, isLiveRemote } = require('./gate-result');
const { parseRunnerLine, inClosingList } = require('./test-summary');
const { readSmallFile } = require('./project-file');
const { listCommands } = require('./platform');
const { isRefused, openStateFile, readStateJson, sayRefused } = require('./state-file');

// MONITOR_STATE_DIR / MONITOR_REPLAY: a replay instance on a test port only (see server.js).
const config = require('./config').loadConfig();
const { liveGateHoldersAsync } = require('./gate-lock');
const STATE_DIR = process.env.MONITOR_STATE_DIR ? path.resolve(process.env.MONITOR_STATE_DIR) : config.stateDir;
const REPLAY = (() => { try { return process.env.MONITOR_REPLAY ? JSON.parse(process.env.MONITOR_REPLAY) : null; } catch { return null; } })();
const TEST_DIR = config.gate.testDir;
const LOCKS_DIR = path.join(config.stateDir, 'locks');
const LOGS_DIR = path.join(STATE_DIR, 'logs');
const CHECKS_FILE = path.join(STATE_DIR, 'checks.json');
const MAX_READ = 2 * 1024 * 1024; // per call; a whole log is ~300KB
const MAX_FAILURES = 40;
const RECENT_SHOWN = 6;

const LANES = Object.fromEntries(Object.entries(config.gate.lanes).map(([name, lane]) => [name, { usualMs: lane.usualSeconds * 1000, usualSet: lane.usualSecondsSet, explain: lane.explain }]));

// checks.json is re-parsed only when it changed (the page asks every 2s while a gate runs).
let checksCache = { mtimeMs: -1, size: -1, value: {} };
const readChecks = () => {
  try {
    const st = fs.statSync(CHECKS_FILE);
    if (st.mtimeMs !== checksCache.mtimeMs || st.size !== checksCache.size) {
      const value = readStateJson(CHECKS_FILE);
      checksCache = { mtimeMs: st.mtimeMs, size: st.size, value: value && typeof value === 'object' ? value : {} };
    }
  } catch (e) { if (isRefused(e)) sayRefused(e); if (e && e.code === 'ENOENT') checksCache = { mtimeMs: -1, size: -1, value: {} }; }
  return asRead(checksCache.value);
};

// Which file a test title belongs to: the spec reporter prints titles only, so the titles are read once from the
// test sources (refreshed every 5 minutes, and only while the panel needs them). A title used in two files is unknown.
const TITLE_RE = /\b(?:test|it)(?:\.(?:only|skip|todo))?\(\s*(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g;
let titles = { at: 0, map: new Map() };
const titleIndex = () => {
  if (Date.now() - titles.at < 5 * 60 * 1000) return titles.map;
  const map = new Map();
  try {
    for (const f of fs.readdirSync(TEST_DIR)) {
      if (!f.endsWith('.test.js')) continue;
      let text = null;
      try { text = readSmallFile(path.join(TEST_DIR, f)); } catch { /* unreadable */ }
      if (text === null) continue; // its titles stay without a file name
      TITLE_RE.lastIndex = 0;
      for (let m; (m = TITLE_RE.exec(text));) {
        if (m[1] === '`' && m[2].includes('${')) continue;
        const title = m[2].replace(/\\(['"`\\])/g, '$1');
        map.set(title, map.has(title) && map.get(title) !== f ? '' : f);
      }
    }
  } catch { /* no test folder: every title is unknown */ }
  titles = { at: Date.now(), map };
  return map;
};
const fileOfTitle = (title) => (title ? titleIndex().get(title) || '' : '');
const named = (file) => { const d = describeTest(file); return { file: d.file, label: d.label }; };

const RE_PASS = /^\s*✔ (.+?) \([\d.]+ms\)/;
const RE_FAIL = /^\s*✖ (.+?) \([\d.]+ms\)/;
const RE_SKIP = /^\s*﹣ (.+?) \([\d.]+ms\)/;
const RE_SUMMARY = /^ℹ (tests|pass|fail|cancelled|skipped|todo|duration_ms) ([\d.]+)/;
const RE_EXIT = /^gate lane: (fast|full) .*: exit (\S+) in ([\d.]+)s/;
const RE_LANE = /^gate lane: (fast|full)\b/;
const RE_LOCATION = /^test at (\S+?):\d+:\d+/;

const newStats = () => ({ lane: '', lint: false, pass: 0, fail: 0, skipped: 0, last: '', failures: [], inSummary: false, location: '', summary: null, exit: null, seconds: null });

const addFailure = (st, name, file = '') => {
  const prev = st.failures.find((f) => f.name === name);
  if (prev) { if (file && !prev.file) prev.file = file; return; }
  if (st.failures.length < MAX_FAILURES) st.failures.push({ name, file });
};

// Vitest / pytest: no line per passing test, so the counts come from the summary (a project may run several runners: added up).
const applyRunnerLine = (st, runner) => {
  if (runner.kind === 'failure') { addFailure(st, runner.name, runner.file); return; }
  if (runner.kind === 'duration') { st.summary = { ...(st.summary || {}), duration_ms: runner.ms }; return; }
  const before = st.summary || {};
  const add = (key) => (before[key] || 0) + (runner.summary[key] || 0);
  st.summary = { ...before, tests: add('tests'), pass: add('pass'), fail: add('fail'), skipped: add('skipped'), ...(runner.summary.duration_ms !== undefined ? { duration_ms: add('duration_ms') } : {}) };
  st.pass += runner.summary.pass; st.fail += runner.summary.fail; st.skipped += runner.summary.skipped;
};

// How many tests a finished log reports, from its tail: node's "ℹ tests n", else a Vitest / pytest summary. 0 when none.
const testsInTail = (text) => {
  const node = text.match(/ℹ tests (\d+)/);
  if (node) return Number(node[1]);
  const st = newStats();
  for (const line of text.split('\n')) { const runner = parseRunnerLine(line); if (runner && runner.kind === 'summary') applyRunnerLine(st, runner); }
  return (st.summary && st.summary.tests) || 0;
};

// A record stamped a moment ago whose process is not seen yet. One stamped ahead of the clock is not "a moment ago".
const isJustStarted = (check) => {
  const age = Date.now() - Date.parse(check.startedAt || check.queuedAt || 0);
  return age >= 0 && age < 20000;
};

const parseLine = (st, line) => {
  let m;
  if ((m = line.match(RE_EXIT))) { st.lane = m[1]; st.exit = m[2] === 'null' ? null : Number(m[2]); st.seconds = Number(m[3]); st.finished = true; return; }
  if (!st.lane && (m = line.match(RE_LANE))) { st.lane = m[1]; return; }
  if (/^Biome lint.* passed/.test(line)) { st.lint = true; return; }
  if (/^✖ failing tests:/.test(line)) { st.inSummary = true; return; }
  // the closing list is over at the first line that is none of its own: what follows is the next runner of the same lane
  if (st.inSummary && !inClosingList(line)) { st.inSummary = false; st.location = ''; }
  if ((m = line.match(RE_SUMMARY))) { st.summary = st.summary || {}; st.summary[m[1]] = (st.summary[m[1]] || 0) + Number(m[2]); return; }
  const runner = st.inSummary ? null : parseRunnerLine(line);
  if (runner) { applyRunnerLine(st, runner); return; }
  if (st.inSummary) {
    // The closing list repeats every failure, each under a "test at <file>:<line>" line: use it for the file name.
    if ((m = line.match(RE_LOCATION))) { st.location = m[1]; return; }
    if ((m = line.match(RE_FAIL))) { addFailure(st, m[1], st.location); st.location = ''; }
    return;
  }
  if ((m = line.match(RE_PASS))) { st.pass++; st.last = m[1]; return; }
  if ((m = line.match(RE_FAIL))) { st.fail++; st.last = m[1]; addFailure(st, m[1]); return; }
  if ((m = line.match(RE_SKIP))) st.skipped++;
};

// One tail per log file. A new run (different key) or a file that shrank starts again from byte 0.
const tails = new Map();
const tailLog = (id, key) => {
  const file = path.join(LOGS_DIR, `${id}.log`);
  let size;
  try { size = fs.statSync(file).size; } catch { return null; }
  let t = tails.get(id);
  if (!t || t.key !== key || size < t.offset) { t = { key, offset: 0, carry: '', dec: new StringDecoder('utf8'), st: newStats() }; tails.set(id, t); }
  if (size > t.offset) {
    const len = Math.min(size - t.offset, MAX_READ);
    const buf = Buffer.alloc(len);
    let fd;
    try { ({ fd } = openStateFile(file)); const got = fs.readSync(fd, buf, 0, len, t.offset); t.offset += got; t.carry += t.dec.write(buf.subarray(0, got)); }
    catch { return t.st; }
    finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
    const lines = t.carry.split('\n');
    t.carry = lines.pop(); // partial last line waits for the next read
    for (const line of lines) parseLine(t.st, line);
  }
  return t.st;
};

// Test files running right now, per gate: children of a `node --test` process whose command ends with one test file,
// attributed to the verify.js that is their ancestor. Refreshed only while a gate is running.
let procFiles = {};
let procDone = {}; // gate -> the test file that most recently left the process list (it just finished)
let procAt = 0;
let procBusy = false;
const refreshProcs = () => {
  if (procBusy || Date.now() - procAt < 2500) return;
  procBusy = true;
  const free = () => { procBusy = false; procAt = Date.now(); };
  const read = async (out) => {
    const procs = new Map();
    for (const line of String(out).split('\n')) {
      const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
      if (m) procs.set(Number(m[1]), { ppid: Number(m[2]), cmd: m[3] });
    }
    // Only this project's gates: a test process belongs to a gate when one of its ancestors holds that gate's id lock here.
    let gateIdByPid = new Map();
    try { gateIdByPid = new Map((await liveGateHoldersAsync(LOCKS_DIR)).filter((holder) => !holder.elsewhere).map((holder) => [holder.pid, holder.id])); } catch { /* unreadable locks: no attribution this round */ }
    const gateOf = (pid) => {
      for (let i = 0, cur = pid, p = procs.get(pid); p && i < 12; i++, cur = p.ppid, p = procs.get(p.ppid)) {
        if (gateIdByPid.has(cur)) return gateIdByPid.get(cur);
      }
      return '';
    };
    const next = {};
    for (const [pid, p] of procs) {
      const f = p.cmd.match(/\s(?:\S*\/)?test\/([\w.-]+\.test\.js)$/);
      if (!f || !/\s--test\b/.test(procs.get(p.ppid)?.cmd || '')) continue;
      const gate = gateOf(pid);
      if (gate) (next[gate] = next[gate] || []).push(f[1]);
    }
    for (const [gate, files] of Object.entries(procFiles)) {
      const gone = files.filter((f) => !(next[gate] || []).includes(f));
      if (gone.length) procDone[gate] = gone[gone.length - 1];
    }
    procFiles = next;
  };
  const done = (err, out) => {
    if (err || !out) { free(); return; }
    read(out).catch((e) => console.error('could not read the running test files', e && e.message)).finally(free);
  };
  // where no child process can be started (a sandbox) it throws at once: no running test files this round
  try { listCommands(done); }
  catch (e) { done(e); }
};

// gate-runs.json (the passed runs verify.js records) is re-parsed only when it changed.
const RUNS_FILE = gateEstimate.runsFile(STATE_DIR);
let runsCache = { mtimeMs: -1, size: -1, value: {} };
const readRuns = () => {
  try {
    const st = fs.statSync(RUNS_FILE);
    if (st.mtimeMs !== runsCache.mtimeMs || st.size !== runsCache.size) runsCache = { mtimeMs: st.mtimeMs, size: st.size, value: gateEstimate.readRuns(STATE_DIR) };
  } catch { runsCache = { mtimeMs: -1, size: -1, value: {} }; }
  return runsCache.value;
};
const isFallbackRun = gateEstimate.fallbackRunTest(config.gate.taskLane);

// Usual duration and test count per lane, from the latest real (not cached) passes.
// usualMs: the median of the lane's last passed runs (lib/gate-estimate.js); usualSource says where it came from
// ('runs' with usualSamples of them; while fewer than 3 runs are recorded, 'config' = the lane's own usualSeconds, or 'default' = a first
// estimate, when the config sets none).
let laneCache = { at: 0, value: null };
const lastTests = {};
const laneStats = (checks) => {
  if (laneCache.value && Date.now() - laneCache.at < 60000) return laneCache.value;
  const value = {};
  for (const lane of Object.keys(LANES)) {
    // For the test count only: runs far from the lane's configured time are another suite (old branches, forced lanes).
    const lo = LANES[lane].usualMs * 0.4 / 1000, hi = LANES[lane].usualMs * 3 / 1000;
    const runs = Object.values(checks).filter((c) => c && c.lane === lane && c.result === 'passed' && !c.cached && c.seconds > lo && c.seconds < hi && (lane !== 'full' || c.task === 'MAIN'))
      .sort((a, b) => String(b.finishedAt).localeCompare(String(a.finishedAt)));
    let tests = 0;
    for (const c of runs.slice(0, 2)) {
      try {
        const file = path.join(LOGS_DIR, `${c.task}.log`);
        const size = fs.statSync(file).size;
        const len = Math.min(size, 2500);
        const buf = Buffer.alloc(len);
        const { fd } = openStateFile(file);
        try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
        const text = buf.toString('utf8');
        const count = testsInTail(text);
        if (count && new RegExp(`gate lane: ${lane}\\b`).test(text)) { tests = count; break; }
      } catch { /* log gone */ }
    }
    const usual = gateEstimate.estimate(lane, { usualSeconds: LANES[lane].usualMs / 1000, history: readRuns(), checks, isFallbackRun });
    if (tests) lastTests[lane] = tests;
    value[lane] = { usualMs: usual.seconds * 1000, usualSource: usual.source === 'config' && !LANES[lane].usualSet ? 'default' : usual.source, usualSamples: usual.samples, configUsualMs: LANES[lane].usualMs, tests: lastTests[lane] || tests, explain: LANES[lane].explain };
  }
  if (value.full && !value.full.tests && value.fast) value.full.tests = value.fast.tests; // approximate until a full run has been read
  laneCache = { at: Date.now(), value };
  return value;
};

// Every test is shown by its file's readable name (the project's own map, else made from the file name in the project's language): `label` on a failure, `lastFile` for the test that just finished.
// The test's title and its file name stay in the answer for tooltips.
const shape = (st, justDone = '') => {
  if (!st) return null;
  const lastFile = fileOfTitle(st.last) || justDone;
  return {
    lint: st.lint, pass: st.pass, fail: st.fail, skipped: st.skipped, last: st.last,
    lastFile: lastFile ? named(lastFile) : null,
    failures: st.failures.map((f) => {
      const file = f.file ? path.basename(f.file) : fileOfTitle(f.name);
      return { name: f.name, file: f.file, label: file ? describeTest(file).label : '' };
    }),
    summary: st.summary,
  };
};

// What a waiting gate's record says about the machine lock, in plain fields only (it is shown on the page).
const plain = (value) => (typeof value === 'string' ? value.slice(0, 200) : '');
const holderOf = (holder) => (holder && typeof holder === 'object' ? { project: plain(holder.project), task: plain(holder.task), lane: plain(holder.lane), since: plain(holder.since), leftSeconds: Number.isFinite(holder.leftSeconds) ? holder.leftSeconds : null, heldSeconds: Number.isFinite(holder.heldSeconds) ? holder.heldSeconds : null } : null);
const waitOf = (wait) => {
  if (!wait || typeof wait !== 'object') return { layer: 'machine', holder: null };
  // waiting for the load to fall (verify.js): the reading and the line, or held by the load guard in danger
  if (wait.layer === 'load') return { layer: 'load', load: Number.isFinite(wait.load) ? wait.load : null, limit: Number.isFinite(wait.limit) ? wait.limit : null, held: Boolean(wait.held), holder: null };
  return { layer: wait.layer === 'local' ? 'local' : 'machine', holder: holderOf(wait.holder) };
};
const machineOf = (machine) => (machine && ['gave-up', 'none', 'off'].includes(machine.state) ? { state: machine.state, missing: Boolean(machine.missing), holder: holderOf(machine.holder) } : null);

// The counts of a gate's record ({ tests, pass, fail, skipped, ... }), or null when it does not hold all three the table shows.
const countsOf = (counts) => (counts && ['pass', 'fail', 'skipped'].every((name) => Number.isInteger(counts[name]) && counts[name] >= 0) ? { tests: counts.tests, pass: counts.pass, fail: counts.fail, skipped: counts.skipped } : null);

// liveIds: gate ids with a verify.js process right now (from pgrep). A "running" record with no process and older
// than 20s is a gate that was killed; it is not shown as running.
const snapshot = (liveIds = [], limit = RECENT_SHOWN) => {
  const checks = readChecks();
  const lanes = laneStats(checks);
  const live = new Set(liveIds);
  const all = Object.values(checks).filter((c) => c && typeof c.task === 'string' && /^(TASK-\d+(?:\.\d+)*|MAIN)$/.test(c.task));
  // a gate that waits for the machine lock (phase 'queued') has no startedAt yet: it is listed while its process runs, by queuedAt
  const running = all.filter((c) => c.result === 'running' && (live.has(c.task) || isLiveRemote(c) || isJustStarted(c)))
    .sort((a, b) => String(a.startedAt || a.queuedAt).localeCompare(String(b.startedAt || b.queuedAt)))
    .map((c) => {
      const startedMs = Date.parse(c.startedAt || 0) || Date.now();
      const lane = LANES[c.lane] ? c.lane : 'full';
      // of a remote gate (lib/remote-gate.js), whose lane still reads 'full': server, it runs on the gate server now; here, a part of it
      // runs on this computer
      const server = c.lane !== 'remote' ? {} : c.here ? { here: true } : { server: true };
      let mtime = 0;
      try { mtime = fs.statSync(path.join(LOGS_DIR, `${c.task}.log`)).mtimeMs; } catch {}
      // A gate started by the older verify.js writes its log only at the end: the file on disk is the previous run.
      const streaming = mtime >= startedMs - 2000;
      const st = streaming ? tailLog(c.task, `run:${c.startedAt}`) : null;
      const files = procFiles[c.task] || [];
      // files: plain names (kept for older pages); fileLabels: the same files with their readable names.
      if (c.phase === 'queued') return { id: c.task, lane, commit: c.commit || '', phase: 'queued', queuedAt: c.queuedAt || '', wait: waitOf(c.wait), usualMs: lanes[lane].usualMs };
      return { id: c.task, lane, ...server, commit: c.commit || '', startedAt: c.startedAt, ...(machineOf(c.machine) ? { machine: machineOf(c.machine) } : {}), usualMs: lanes[lane].usualMs, usualSource: lanes[lane].usualSource, usualSamples: lanes[lane].usualSamples, expectedTests: lanes[lane].tests, streaming, files, fileLabels: files.map(named), ...shape(st, procDone[c.task]) };
    });
  if (REPLAY && REPLAY.files) procFiles = REPLAY.files;
  else if (running.length) refreshProcs();
  else { procFiles = {}; procDone = {}; }
  const recent = all.filter((c) => (c.result === 'passed' || c.result === 'failed' || c.result === 'stopped') && c.finishedAt)
    .sort((a, b) => String(b.finishedAt).localeCompare(String(a.finishedAt))).filter((c, i) => i < limit || c.task === 'MAIN') // the last full gate stays, however many task gates ran since
    .map((c) => {
      const own = path.join(LOGS_DIR, `${c.task}.log`);
      let st = null;
      // Only the gate's own log, and only while no newer run of the same id is overwriting it.
      if (!c.cached && c.log === own && !running.some((r) => r.id === c.task)) {
        try { const s = fs.statSync(own); st = tailLog(c.task, `done:${c.finishedAt}:${s.size}`); } catch {}
      }
      // a signal that arrived after real test failures never hides them: the gate stays failed
      const result = c.result === 'stopped' && st && (st.fail > 0 || (st.summary && st.summary.fail > 0)) && !c.interrupted ? 'failed' : c.result;
      // a gate on the server (and a task's copy of a batch gate) has no log of its own here: its record holds the counts it was answered with
      const shaped = shape(st);
      const counted = !shaped?.summary && countsOf(c.counts);
      return { id: c.task, lane: LANES[c.lane] ? c.lane : 'full', result, commit: c.commit || '', finishedAt: c.finishedAt, seconds: typeof c.seconds === 'number' ? c.seconds : null, cached: !!c.cached, cachedFrom: c.cachedFrom || '', exitCode: c.exitCode ?? null, ...(c.interrupted ? { interrupted: c.interrupted === 'killed' ? 'killed' : true } : {}), ...shaped, ...(counted ? { summary: counted } : {}) };
    });
  // Parser states of gates that left both lists are dropped.
  const shown = new Set([...running, ...recent].map((g) => g.id));
  for (const id of tails.keys()) if (!shown.has(id)) tails.delete(id);
  return { at: new Date().toISOString(), lanes, running, recent };
};

module.exports = { snapshot, parseLine, newStats, testsInTail, waitOf, LANES };
