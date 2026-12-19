// The scheduler inside the monitor server: reads the inputs, runs the solver, writes the suggest-only log and the load
// samples, and answers the two GET endpoints. It never starts, merges or deploys anything.
//   every 60 s            one load sample        -> sched-samples.jsonl
//   every intervalSeconds one cycle (2-5 min)    -> sched-suggestions.jsonl
//   with every cycle      areas learned from new merges into main -> sched-areas.json
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { writeJsonAtomic, appendFeedLine } = require('../safe-write');
const { buildSnapshot, learnAreas, dirOf, durationsOf } = require('./inputs');
const { plan, checkPlan, introducedViolations } = require('./solve');
const { areasOf } = require('./rules');
const { createExplainer } = require('./explain');
const log = require('./log');
const learnStore = require('./learn/store');
const { snapshotRecord } = require('./learn/snapshot');
const { outcomesOf } = require('./learn/outcomes');
const { appendDaily, pruneDaily, dayStamp } = require('./learn/rotate');
const { pruneJsonlByAge } = require('../retention');
const learner = require('./learn');
const { learnedView } = require('./learn/view');
const { readOverrides } = require('./learn/overrides');
const { computeEta } = require('../eta');
const i18n = require('../i18n-safe');

const TASK_BRANCH = /^(?:task\/)?(TASK-\d+)$/i;
const CURRENT_TTL_MS = 10 * 1000;
const COMPARE_TTL_MS = 30 * 1000;
const FIRST_LEARN_MERGES = 100;
const LEARN_PER_RUN = 30;
const MAX_FILES = 2000;
const OUTCOMES_EVERY_MS = 10 * 60 * 1000;
const SNAPSHOT_KEEP_DAYS = 30;
const SNAPSHOT_DAY_MAX_BYTES = 4 * 1024 * 1024;
const DIFF_TTL_MS = 60 * 1000;
const LEARNED_TTL_MS = 60 * 1000;
const LEARNED_DAYS = 7;
const DAY_MS = 86400000;
const CONTROL_TYPES = ['freeze', 'unfreeze', 'reset'];

const readJsonFile = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };

// deps: { stateDir, config (the scheduler block), mainBranch, project, getState, git, listWorktrees, mainMerges,
//         deployRecords, writeEnabled, now }
const createScheduler = (deps) => {
  const cfg = deps.config;
  const now = deps.now || (() => Date.now());
  const file = (name) => path.join(deps.stateDir, name);
  const suggestionsFile = file(log.SUGGESTIONS_FILE);
  const samplesFile = file(log.SAMPLES_FILE);
  const areasFile = file(log.AREAS_FILE);
  let currentCache = { at: 0, value: null };
  const compareCache = new Map();
  let lastLoggedAt = null;
  let cycleRunning = false;
  const timers = [];
  // Learning (plan: scheduler-learning): data is collected in every mode but `off`. Only `on` (the owner's click) lets the
  // learned values change a suggestion; `shadow` and `frozen` compute the learned plan next to the fixed one and log both.
  const learningMode = () => (learnStore.isMode(cfg.learning && cfg.learning.mode) ? cfg.learning.mode : learnStore.DEFAULT_MODE);
  const learningStatus = (store = learnStore.readStore(deps.stateDir)) => {
    const impact = Object.values(store.impact || {});
    const drift = [];
    for (const g of ['durations', 'impact', 'success']) for (const [k, e] of Object.entries(store[g] || {})) if (e && e.drift) drift.push(`${g}.${k}`);
    return {
      mode: learningMode(),
      effectiveMode: learner.effectiveMode(learningMode(), store),
      learnedAt: store.learnedAt,
      frozen: (store.control && store.control.frozen) || null,
      drift,
      ...learnStore.readiness({ shadowStartedAt: store.shadowStartedAt, now: now(), shadowHours: (cfg.learning && cfg.learning.shadowHours) || 24 }),
      loadImpactConfidence: impact.some((f) => f && f.confidence === 'high') ? 'high' : impact.some((f) => f && f.confidence === 'medium') ? 'medium' : 'low',
    };
  };
  const postFeed = (text) => {
    if (!deps.writeEnabled) return;
    // (0.2.42) under the feed lock, like every other feed writer (lib/archive-feed.js rewrites the file under it)
    try { appendFeedLine(file('feed.jsonl'), { id: crypto.randomBytes(6).toString('hex'), at: new Date(now()).toISOString(), kind: 'warn', ref: 'scheduler', text }); } catch { /* the feed is best effort */ }
  };
  // A suggestion made with learned values broke a hard rule (should be impossible): learning is frozen and the owner told.
  const freezeOnViolation = (count) => {
    if (!deps.writeEnabled) return;
    const store = learnStore.readStore(deps.stateDir);
    if (store.control && store.control.frozen) return;
    learnStore.freeze(deps.stateDir, `violations: ${count}`, now());
    postFeed(i18n.translate(deps.language, 'sched.learn.frozen', { n: count }));
  };
  const brief = (r) => (r.suggestions || []).map((x) => ({ rank: x.rank, action: x.action, item: x.item, model: x.model || null }));
  const inputsOf = new WeakMap(); // a computed result -> the snapshot the solver read (never sent to the page)
  let lastOutcomesAt = 0;
  let lastPrunedDay = '';
  const diffCache = new Map(); // worktree path -> { at, files }

  // Files each open task's worktree changed since it left main (committed or not); cached for a minute.
  const filesByTask = async (state) => {
    const open = new Set((state.tasks || []).filter((t) => t.status !== 'Done').map((t) => String(t.id).toUpperCase()));
    const out = new Map();
    let worktrees = [];
    try { worktrees = await deps.listWorktrees(); } catch { return out; }
    for (const wt of worktrees) {
      const m = String(wt.branch || '').match(TASK_BRANCH) || String(path.basename(wt.path || '')).match(/^(TASK-\d+)$/i);
      if (!m) continue;
      const id = m[1].toUpperCase();
      if (!open.has(id)) continue;
      const cached = diffCache.get(wt.path);
      if (cached && now() - cached.at < DIFF_TTL_MS) { out.set(id, cached.files); continue; }
      // committed and uncommitted changes since the branch left main, plus new files not yet added
      const base = (await deps.git(wt.path, ['merge-base', deps.mainBranch, 'HEAD'])).trim();
      if (!base) continue;
      const lines = (text) => text.split('\n').map((f) => f.trim()).filter(Boolean);
      const changed = lines(await deps.git(wt.path, ['diff', '--name-only', base]));
      const added = lines(await deps.git(wt.path, ['ls-files', '--others', '--exclude-standard']));
      const files = [...new Set([...changed, ...added])].slice(0, MAX_FILES);
      diffCache.set(wt.path, { at: now(), files });
      out.set(id, files);
    }
    for (const p of diffCache.keys()) if (!worktrees.some((w) => w.path === p)) diffCache.delete(p);
    return out;
  };

  const readAreas = () => readJsonFile(areasFile, null);

  // Learns which folders each area label touches, from the merges into main of labelled tasks.
  const learnFromMerges = async (state) => {
    if (!deps.writeEnabled) return;
    let merges = [];
    try { merges = await deps.mainMerges(); } catch { return; }
    const data = readAreas() || { version: 1, seen: [], areas: {}, byTask: {} };
    const seen = new Set(data.seen || []);
    const firstRun = !seen.size;
    const tasks = new Map((state.tasks || []).map((t) => [String(t.id).toUpperCase(), t]));
    const fresh = merges.filter((m) => m.backlogId && !seen.has(m.sha)).slice(0, firstRun ? FIRST_LEARN_MERGES : LEARN_PER_RUN);
    if (!fresh.length) { if (firstRun) writeJsonAtomic(areasFile, { ...data, seen: merges.map((m) => m.sha).slice(0, 2000) }); return; }
    for (const m of fresh) {
      const files = (await deps.git(deps.project, ['diff', '--name-only', `${m.sha}^1`, m.sha])).split('\n').map((f) => f.trim()).filter(Boolean).slice(0, MAX_FILES);
      const task = tasks.get(m.backlogId);
      const areas = task ? areasOf(task) : [];
      if (areas.length) data.areas = learnAreas(data.areas, areas, files);
      data.byTask = { ...(data.byTask || {}), [m.backlogId]: { at: m.date, areas, dirs: [...new Set(files.map(dirOf).filter(Boolean))].slice(0, 50) } };
      seen.add(m.sha);
    }
    if (firstRun) merges.forEach((m) => seen.add(m.sha)); // the rest of the history is not read again
    const byTask = Object.entries(data.byTask || {}).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at))).slice(0, 300);
    writeJsonAtomic(areasFile, { version: 1, updatedAt: new Date(now()).toISOString(), seen: [...seen].slice(-2000), areas: data.areas || {}, byTask: Object.fromEntries(byTask) });
  };

  // The expected finish of the running work (lib/eta.js). Learned durations count only while learning is on and applied.
  const etaOf = (state, durations, learned) => computeEta({ rows: (state.pipeline && state.pipeline.rows) || [], durations, timing: state.timing, now: now(), load: state.machine, highLoad: cfg.loadStart, learned });

  const compute = async () => {
    const state = await deps.getState();
    const t = now();
    if (cfg.mode === 'off') {
      return { at: new Date(t).toISOString(), mode: 'off', status: 'off', learning: learningStatus(), headline: createExplainer(deps.language).headlineFor('off'), suggestions: [], deferred: [], violations: [], intervalSeconds: cfg.intervalSeconds, lastLoggedAt,
        eta: etaOf(state, durationsOf({ timing: state.timing, gateRuns: readJsonFile(file('gate-runs.json'), {}) }), false) };
    }
    const snapshot = buildSnapshot(state, {
      now: t,
      checks: readJsonFile(file('checks.json'), {}),
      gateRuns: readJsonFile(file('gate-runs.json'), {}),
      filesByTask: await filesByTask(state),
      areaPaths: cfg.areaPaths,
      learned: (readAreas() || {}).areas || {},
    });
    const fixed = plan(snapshot, cfg, { language: deps.language });
    const fixedViolations = checkPlan(snapshot, fixed, cfg);
    let result = fixed;
    let violations = fixedViolations;
    let compared = null;
    let etaDurations = snapshot.durations;
    let etaLearned = false;
    const store = learnStore.readStore(deps.stateDir);
    const mode = learner.effectiveMode(learningMode(), store);
    const params = mode === 'off' ? null : learner.learnedParams(store);
    if (learner.hasParams(params)) {
      // The same snapshot solved with the learned values. Hard limits come from cfg either way.
      const L = learner.withParams(snapshot, cfg, params);
      const learned = plan(L.snapshot, L.cfg, { language: deps.language, ...L.options });
      const learnedViolations = checkPlan(L.snapshot, learned, L.cfg);
      // Only violations the learned values introduce count: one the plan with the fixed defaults carries too is not theirs.
      const introduced = introducedViolations(fixedViolations, learnedViolations);
      // ...and the learned plan must not carry more of them than the fixed one: not worse, same constraint or not.
      const applied = mode === 'on' && introduced.length === 0 && learnedViolations.length <= fixedViolations.length;
      if (applied) { result = learned; violations = learnedViolations; etaDurations = L.snapshot.durations; etaLearned = true; }
      if (introduced.length) freezeOnViolation(introduced.length);
      const a = brief(fixed);
      const b = brief(learned);
      compared = { mode, applied, learnedAt: store.learnedAt, differs: JSON.stringify(a) !== JSON.stringify(b), fixed: a, learned: b, violations: learnedViolations.length };
    }
    const value = {
      ...result, violations, intervalSeconds: cfg.intervalSeconds, lastLoggedAt, learning: learningStatus(store), ...(compared ? { learnedCompare: compared } : {}),
      inputs: {
        running: snapshot.running.map((r) => ({ item: r.item, action: r.action, model: r.model, areas: r.areas, files: r.files.length })),
        durations: snapshot.durations,
        labels: labelCoverage(state),
      },
      eta: etaOf(state, etaDurations, etaLearned),
    };
    inputsOf.set(value, { snapshot });
    return value;
  };

  // How many open tasks carry each label the scheduler reads (so the page can say what is still a default).
  const labelCoverage = (state) => {
    const open = (state.tasks || []).filter((t) => t.status !== 'Done');
    const has = (fn) => open.filter(fn).length;
    const labels = (t) => (t.labels || []).map((l) => String(l).toLowerCase());
    return {
      open: open.length,
      priority: has((t) => !!t.priority || labels(t).some((l) => l.startsWith('priority:'))),
      area: has((t) => labels(t).some((l) => l.startsWith('area:'))),
      class: has((t) => labels(t).some((l) => l.startsWith('class:'))),
    };
  };

  const current = async ({ fresh = false } = {}) => {
    if (!fresh && currentCache.value && now() - currentCache.at < CURRENT_TTL_MS) return currentCache.value;
    const value = await compute();
    currentCache = { at: now(), value };
    return value;
  };

  // The learning data of one cycle: the solver's input snapshot, and (every 10 minutes) the task outcomes.
  const collectLearning = (value, state) => {
    const mode = learningMode();
    if (!learnStore.collecting(mode)) return;
    const t = now();
    const input = inputsOf.get(value);
    if (input) {
      if (dayStamp(t) !== lastPrunedDay) { pruneDaily(deps.stateDir, 'sched-snapshots', t, SNAPSHOT_KEEP_DAYS); lastPrunedDay = dayStamp(t); }
      appendDaily(deps.stateDir, 'sched-snapshots', t, snapshotRecord({ snapshot: input.snapshot, result: value, cfg, mode, violations: value.violations || [], compared: value.learnedCompare }), { maxBytes: SNAPSHOT_DAY_MAX_BYTES });
    }
    if (t - lastOutcomesAt >= OUTCOMES_EVERY_MS) { lastOutcomesAt = t; recordOutcomes(); }
    const existing = learnStore.readStore(deps.stateDir);
    if (!fs.existsSync(file(learnStore.STORE_FILE)) || !existing.shadowStartedAt) learnStore.writeStore(deps.stateDir, { ...existing, shadowStartedAt: existing.shadowStartedAt || new Date(t).toISOString() }, t);
    const main = readJsonFile(file('checks.json'), {}).MAIN;
    if (learner.learningDue({ store: learnStore.readStore(deps.stateDir), now: t, mainFinishedAt: main && main.finishedAt })) learn(state, t);
  };
  // A learned value's key ("success.opus|big", "durations.build|opus", "impact.gateFast") said in words for the feed line.
  const learnedName = (param) => {
    const t = (key, vars) => i18n.translate(deps.language, key, vars);
    const [group, ...rest] = String(param).split('.');
    const [a, b, c] = rest.join('.').split('|');
    const model = (m) => (m ? m.charAt(0).toUpperCase() + m.slice(1) : '');
    const cls = (v) => (v ? (i18n.translate(deps.language, 'sched.learn.cls')[v] || ` ${v}`) : '');
    const names = i18n.translate(deps.language, 'sched.learn.name');
    const act = (x, y) => (x === 'agent' ? t('sched.lrn.actAgent', { model: model(y) }) : (t('sched.lrn.actGate')[x] || x));
    if (group === 'success') return names.success.replace('{model}', model(a)).replace('{cls}', cls(b));
    if (group === 'impact') return names.impact.replace('{act}', act(a, b));
    if (group === 'durations' && !b) return names.gate.replace('{act}', act(a, b));
    if (group === 'durations') return names.durations.replace('{kind}', t('sched.lrn.kind')[a] || a).replace('{model}', model(b)).replace('{cls}', cls(c));
    return String(param);
  };
  // One learning run: new values (bounded, capped, drift-checked) into sched-learned.json and one history line.
  const learn = (state, t = now()) => {
    const r = learner.runLearning({ stateDir: deps.stateDir, tasks: (state && state.tasks) || [], now: t });
    if (r.newDrift.length) postFeed(i18n.translate(deps.language, 'sched.learn.drift', { list: r.newDrift.slice(0, 6).map((param) => `${learnedName(param)} (${param})`).join(i18n.translate(deps.language, 'list.sep')) }));
    currentCache = { at: 0, value: null };
    return r;
  };
  const recordOutcomes = () => {
    const outFile = file('sched-outcomes.json');
    const previous = readJsonFile(outFile, {});
    const next = outcomesOf({ agents: Object.values(readJsonFile(file('agents.json'), {})), checks: readJsonFile(file('checks.json'), {}), previous, now: now() });
    const strip = (o) => JSON.stringify(Object.values(o).map(({ updatedAt, ...r }) => r).sort((a, b) => a.task.localeCompare(b.task)));
    if (strip(next) !== strip(previous)) writeJsonAtomic(outFile, next);
  };

  const cycle = async () => {
    if (cycleRunning || cfg.mode === 'off') return null;
    cycleRunning = true;
    try {
      const state = await deps.getState();
      try { await learnFromMerges(state); } catch (e) { console.error('scheduler: area learning failed', e && e.message); }
      const value = await current({ fresh: true });
      if (deps.writeEnabled) {
        log.appendLine(suggestionsFile, log.cycleRecord(value, value.violations || []));
        lastLoggedAt = value.at;
        value.lastLoggedAt = lastLoggedAt;
        try { collectLearning(value, state); } catch (e) { console.error('scheduler: learning data failed', e && e.message); }
      }
      return value;
    } catch (e) { console.error('scheduler cycle failed', e && e.message); return null; }
    finally { cycleRunning = false; }
  };

  const sample = async () => {
    if (!deps.writeEnabled) return;
    try {
      const state = await deps.getState();
      log.appendLine(samplesFile, log.sampleRecord({ now: now(), machine: state.machine, workers: state.workers }));
    } catch (e) { console.error('scheduler sample failed', e && e.message); }
  };

  const archivedAgents = (sinceMs) => {
    const dir = file('archive');
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => /^agents-before-\d{8}\.json$/.test(n)).sort().slice(-10); } catch { return []; }
    const out = [];
    for (const n of names) for (const a of Object.values(readJsonFile(path.join(dir, n), {}))) if (a && Date.parse(a.startedAt || 0) >= sinceMs) out.push(a);
    return out;
  };

  const comparison = async ({ days = 7 } = {}) => {
    const d = Math.min(30, Math.max(1, Math.floor(Number(days) || 7)));
    const cached = compareCache.get(d);
    if (cached && now() - cached.at < COMPARE_TTL_MS) return cached.value;
    const since = now() - d * 86400000;
    const state = await deps.getState();
    let merges = [];
    try { merges = await deps.mainMerges(); } catch { /* no git: no merge events */ }
    const events = log.actualEvents({
      agents: [...Object.values(readJsonFile(file('agents.json'), {})), ...archivedAgents(since)],
      launches: Object.values(readJsonFile(file('hook-launches.json'), {})),
      gateRuns: readJsonFile(file('gate-runs.json'), {}),
      checks: readJsonFile(file('checks.json'), {}),
      merges: merges.filter((m) => Date.parse(m.date || 0) >= since),
      deploys: deps.deployRecords(readJsonFile(file('deploy.json'), {})),
    }).filter((e) => e.at >= since);
    const value = {
      days: d,
      mode: cfg.mode,
      ...log.compare({ cycles: log.readLines(suggestionsFile, since), events, samples: log.readLines(samplesFile, since), tasks: state.tasks || [] }, { now: now(), intervalMs: cfg.intervalSeconds * 1000, loadHard: cfg.loadHard }),
    };
    compareCache.set(d, { at: now(), value });
    return value;
  };

  // The drawer tab «what it learned» (GET /api/schedule/learned): the store as rows, the effect on the current suggestion,
  // and the shadow summary of the last week's snapshots. Cached for a minute; a freeze or a reset clears the cache.
  let learnedCache = { at: 0, value: null };
  const recentSnapshotLines = () => {
    const since = now() - LEARNED_DAYS * DAY_MS;
    let names = [];
    try { names = fs.readdirSync(deps.stateDir).filter((n) => /^sched-snapshots-\d{8}\.jsonl$/.test(n)).sort().slice(-(LEARNED_DAYS + 1)); } catch { return []; }
    const out = [];
    for (const n of names) {
      let text = '';
      try { text = fs.readFileSync(file(n), 'utf8'); } catch { continue; }
      for (const line of text.split('\n')) {
        if (!line.includes('"learned":{')) continue;
        try { const o = JSON.parse(line); if ((Date.parse(o.at) || 0) >= since) out.push({ at: o.at, learned: o.learned }); } catch { /* a broken line */ }
      }
    }
    return out;
  };
  const learnedSummary = async ({ fresh = false } = {}) => {
    if (!fresh && learnedCache.value && now() - learnedCache.at < LEARNED_TTL_MS) return learnedCache.value;
    const store = learnStore.readStore(deps.stateDir);
    let compared = null;
    try { compared = (await current()).learnedCompare || null; } catch (e) { console.error('scheduler: learned effect unavailable', e && e.message); }
    const value = learnedView({
      store,
      status: learningStatus(store),
      compared,
      snapshotLines: recentSnapshotLines(),
      overrides: readOverrides(deps.stateDir, now() - LEARNED_DAYS * DAY_MS),
      samples: log.readLines(samplesFile, now() - 30 * DAY_MS),
      cfg,
      now: now(),
      tzOffsetMin: new Date(now()).getTimezoneOffset(),
    });
    learnedCache = { at: now(), value };
    return value;
  };
  // The owner's freeze / unfreeze / reset from the drawer (after the page asked to confirm). The learned values change; the
  // history files (sched-learned-history.jsonl, samples, snapshots, outcomes) are never touched, and a reset first archives the
  // store as sched-learned-<date>.json. A click that does not fit the current state throws an Error marked learningState.
  const learningControl = (type, { reason = '' } = {}) => {
    if (!CONTROL_TYPES.includes(type)) throw new Error('unknown learning control');
    const store = learnStore.readStore(deps.stateDir);
    const frozen = !!(store.control && store.control.frozen);
    let result = { type };
    const stateError = (message) => Object.assign(new Error(message), { learningState: true });
    if (type === 'freeze') {
      if (frozen) throw stateError('learning is already frozen');
      learnStore.freeze(deps.stateDir, reason || 'owner', now());
    } else if (type === 'unfreeze') {
      if (!frozen) throw stateError('learning is not frozen');
      learnStore.unfreeze(deps.stateDir, now());
    } else {
      result = { type, archived: learnStore.reset(deps.stateDir, '', now()) };
    }
    currentCache = { at: 0, value: null };
    learnedCache = { at: 0, value: null };
    return result;
  };

  // Retention: the two logs that only grow keep 35 days, more than the 30 days learning and the comparison read.
  const pruneLogs = () => {
    if (!deps.writeEnabled) return;
    for (const f of [suggestionsFile, samplesFile]) { try { pruneJsonlByAge(f, { now: now() }); } catch (e) { console.error('scheduler log retention failed', e && e.message); } }
  };
  const start = () => {
    if (cfg.mode === 'off') return;
    pruneLogs();
    timers.push(setInterval(pruneLogs, 6 * 60 * 60 * 1000));
    timers.push(setInterval(sample, cfg.sampleSeconds * 1000));
    timers.push(setInterval(cycle, cfg.intervalSeconds * 1000));
    timers.push(setTimeout(() => { sample(); cycle(); }, 20 * 1000));
    timers.forEach((t) => t.unref?.());
  };
  const stop = () => { timers.forEach((t) => { clearInterval(t); clearTimeout(t); }); timers.length = 0; };

  return { pruneLogs, current, cycle, sample, comparison, learnedSummary, learningControl, start, stop, filesByTask, learnFromMerges, recordOutcomes, learn };
};

module.exports = { createScheduler };
