// The learner (plan: scheduler-learning, phases 1 and 2): durations per class x model, the load impact per activity, and the
// first-pass success per model x class, turned into guarded values (learn/guards.js) in sched-learned.json.
//   learnAll(inputs)            raw estimates (pure)
//   buildStore(prev, learned)   bounds, weekly caps, drift -> the next store (pure)
//   learnedParams(store)        the applied values only: { durations, impact, success }
//   withParams(snapshot, cfg)   the snapshot, config and plan options a solve with learned values reads
//   effectiveMode(mode, store)  off | frozen (the store's freeze wins) | the configured mode
//   runLearning({ stateDir })   reads the files, learns, writes the store and one history line
// Learning only ever touches the score inputs (durations, success) and the predicted load (impact). The limits themselves
// (8.5, 10, gates, merges, held, heavy, Fable classes) are config and rules constants, and the store cannot hold them.
const fs = require('fs');
const path = require('path');
const { learnDurations, dropRedispatches } = require('./durations');
const { learnLoad } = require('./load');
const { learnSuccess } = require('./success');
const { guardOne, RULES } = require('./guards');
const { DEFAULT_MINUTES } = require('../score');
const { CLASS_MODELS } = require('../rules');
const { GATE_KEYS, KINDS, MODELS } = require('./durations');
const { PRIORS: LOAD_PRIORS } = require('./load');
const { PRIOR_RATE } = require('./success');
const { emptyStore, readStore, writeStore, sanitize } = require('./store');
const { backfillFrom } = require('./backfill');
const { appendCapped } = require('./rotate');
const { classOf: classOfTask } = require('../rules');
const { DEFAULTS } = require('../solve');
const { DAY_MS, finite, clamp } = require('./stats');
const { readIgnore, applyIgnore } = require('./ignore');

const HISTORY_FILE = 'sched-learned-history.jsonl';
const SAMPLES_FILE = 'sched-samples.jsonl';
const SAMPLE_DAYS = 30;

const learnAll = ({ durationRecords = [], samples = [], outcomes = [], classOf, now = Date.now() } = {}) => ({
  durations: learnDurations({ records: durationRecords, now }),
  load: learnLoad({ samples, now }),
  success: learnSuccess({ outcomes, classOf, now }),
});

// prev: the current store; history: earlier history lines ({ at, raw: { param: value } }).
const buildStore = (prev, learned, { history = [], now = Date.now() } = {}) => {
  const base = sanitize(prev);
  const next = { ...emptyStore(), shadowStartedAt: base.shadowStartedAt, control: base.control, anchors: {}, learnedAt: new Date(now).toISOString() };
  const ctx = { prev: base, history, now };
  const raw = {};
  const put = (group, key, stats, est) => {
    const g = guardOne(group, key, est, ctx);
    next[group][key] = { ...stats, ...g.entry };
    if (g.anchor) next.anchors[`${group}.${key}`] = g.anchor;
    if (g.entry.raw !== null && est.trusted) raw[`${group}.${key}`] = g.entry.raw;
  };
  for (const [key, e] of Object.entries(learned.durations || {})) put('durations', key, e, { raw: e.value, prior: e.prior, se: finite(e.seLog) ? e.value * e.seLog : null, trusted: e.trusted });
  for (const [key, f] of Object.entries((learned.load && learned.load.features) || {})) put('impact', key, f, { raw: f.upper, prior: f.prior, se: f.sd, trusted: f.trusted });
  // A success rate is applied from MIN_TRUSTED (8) outcomes, for a model (all classes) or a class x model cell.
  for (const [key, s] of Object.entries(learned.success || {})) put('success', key, s, { raw: s.mean, prior: s.prior, se: s.sd, trusted: s.trusted });
  next.meta = { load: { b0: learned.load ? learned.load.b0 : null, samples: learned.load ? learned.load.samples : 0, days: learned.load ? learned.load.days : 0 } };
  const driftNow = [];
  for (const group of ['durations', 'impact', 'success']) for (const [key, e] of Object.entries(next[group])) if (e.drift) driftNow.push(`${group}.${key}`);
  const driftBefore = new Set();
  for (const group of ['durations', 'impact', 'success']) for (const [key, e] of Object.entries(base[group] || {})) if (e && e.drift) driftBefore.add(`${group}.${key}`);
  return { store: next, historyLine: { at: next.learnedAt, raw }, newDrift: driftNow.filter((p) => !driftBefore.has(p)), drift: driftNow };
};

// The applied values a solve may read. The file is re-checked on every read, so an edited or broken file cannot widen anything:
// only known keys pass (allowlist), and each value is clamped again to the bounds of its canonical prior (not the prior written
// in the file).
const CLASSES = Object.keys(CLASS_MODELS);
const priorOf = {
  durations: (key) => {
    const parts = key.split('|');
    if (parts.length === 1) return GATE_KEYS.includes(key) ? DEFAULT_MINUTES[key] : null;
    if (!KINDS.includes(parts[0]) || !MODELS.includes(parts[1]) || parts.length > 3 || (parts[2] !== undefined && !CLASSES.includes(parts[2]))) return null;
    return DEFAULT_MINUTES[`${parts[0]}|${parts[1]}`] || null;
  },
  impact: (key) => LOAD_PRIORS[key] || null,
  success: (key) => { const [m, c, more] = key.split('|'); return MODELS.includes(m) && more === undefined && (c === undefined || CLASSES.includes(c)) ? PRIOR_RATE : null; },
};
const appliedOf = (group, entries) => {
  const out = {};
  for (const [key, e] of Object.entries(entries || {})) {
    const prior = priorOf[group](key);
    if (!prior || !e || !finite(e.applied)) continue;
    const [lo, hi] = RULES[group].bounds(prior);
    out[key] = clamp(e.applied, lo, hi);
  }
  return out;
};
const learnedParams = (store) => {
  const s = sanitize(store);
  const success = appliedOf('success', s.success);
  return {
    durations: appliedOf('durations', s.durations),
    impact: appliedOf('impact', s.impact),
    success: Object.fromEntries(Object.entries(success).map(([k, mean]) => [k, { mean, level: k.includes('|') ? 'cell' : 'model' }])),
  };
};
const hasParams = (p) => !!p && ['durations', 'impact', 'success'].some((g) => p[g] && Object.keys(p[g]).length > 0);

// A solve with learned values: durations replace the medians they cover, the impacts replace the fixed ones (the generic
// agent impact, used for side jobs and recent starts without a model, is the highest of the fixed and the learned values),
// and the success rates go to the score as expected rework.
const withParams = (snapshot, cfg, params) => {
  if (!hasParams(params)) return { snapshot, cfg, options: {} };
  const impact = { ...DEFAULTS.impact, ...((cfg && cfg.impact) || {}), ...params.impact };
  const agentValues = Object.entries(params.impact).filter(([k]) => k.startsWith('agent|')).map(([, v]) => v);
  impact.agent = Math.max(Number(impact.agent) || 0, ...agentValues);
  return {
    snapshot: { ...snapshot, durations: { ...(snapshot.durations || {}), ...params.durations } },
    cfg: { ...cfg, impact },
    options: Object.keys(params.success).length ? { success: params.success } : {},
  };
};

const effectiveMode = (mode, store) => {
  if (mode === 'off') return 'off';
  if (store && store.control && store.control.frozen) return 'frozen';
  return mode;
};

// ---- I/O ----
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const readJsonl = (file, sinceMs = 0) => {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of text.split('\n')) { if (!line.trim()) continue; try { const o = JSON.parse(line); if ((Date.parse(o.at) || 0) >= sinceMs) out.push(o); } catch { /* broken line */ } }
  return out;
};

const gateRecord = (g) => (Number(g.seconds) > 0 ? { kind: g.lane === 'full' ? 'gateFull' : 'gateFast', minutes: Number(g.seconds) / 60, at: g.at, source: g.source } : null);

// Duration records: the one-shot backfill (weighted lower) plus what the live files hold now (agents.json, gate-runs.json,
// checks.json); a record in both counts once, as live.
const collectInputs = ({ stateDir, tasks = [], now = Date.now() }) => {
  const file = (n) => path.join(stateDir, n);
  const backfill = readJson(file('sched-backfill.json'), {});
  const live = backfillFrom({ agents: Object.values(readJson(file('agents.json'), {})), checks: readJson(file('checks.json'), {}), gateRuns: readJson(file('gate-runs.json'), {}), tasks, now });
  const records = new Map();
  const add = (r, source) => {
    if (!r) return;
    const key = r.kind === 'gateFast' || r.kind === 'gateFull' ? `${r.kind}|${Math.round((Date.parse(r.at) || 0) / 60000)}` : `${r.kind}|${r.model}|${r.at}`;
    records.set(key, { ...r, source });
  };
  for (const d of backfill.durations || []) add(d, 'backfill');
  for (const g of backfill.gates || []) add(gateRecord(g), 'backfill');
  for (const d of live.durations || []) add(d, 'live');
  for (const g of live.gates || []) add(gateRecord(g), 'live');
  const ignore = readIgnore(stateDir); // sched-ignore.json: samples the owner excluded (learn/ignore.js)
  const durationRecords = applyIgnore(ignore, dropRedispatches([...records.values()])); // a short build whose task has another build is a re-dispatch (3 min)
  // A task's class: its backlog label, else the class the records inferred for its build.
  const labelled = new Map(tasks.map((t) => [String(t.id).toUpperCase(), t]));
  const inferred = new Map();
  for (const r of durationRecords) if (r.task && r.kind === 'build' && !inferred.has(r.task)) inferred.set(r.task, r.class);
  const classOf = (task) => {
    const t = labelled.get(String(task || '').toUpperCase());
    if (t) { const c = classOfTask(t); if (c.source === 'label') return c.value; }
    return inferred.get(String(task || '').toUpperCase()) || 'normal';
  };
  return {
    durationRecords,
    samples: applyIgnore(ignore, readJsonl(file(SAMPLES_FILE), now - SAMPLE_DAYS * DAY_MS)),
    outcomes: applyIgnore(ignore, Object.values(readJson(file('sched-outcomes.json'), {}))),
    classOf,
    history: readJsonl(file(HISTORY_FILE), now - 10 * DAY_MS),
  };
};

const runLearning = ({ stateDir, tasks = [], now = Date.now() }) => {
  const inputs = collectInputs({ stateDir, tasks, now });
  const learned = learnAll({ ...inputs, now });
  const result = buildStore(readStore(stateDir), learned, { history: inputs.history, now });
  writeStore(stateDir, result.store, now);
  appendCapped(path.join(stateDir, HISTORY_FILE), result.historyLine, { maxBytes: 2 * 1024 * 1024, keepLines: 400 });
  return result;
};

// Learning runs once a day (after 04:00 local) and after each finished MAIN Gate, not every cycle, so suggestions do not
// flicker. Also when nothing was learned yet.
const learningDue = ({ store, now = Date.now(), mainFinishedAt = null }) => {
  const last = Date.parse(store && store.learnedAt);
  if (!last) return true;
  const four = new Date(now); four.setHours(4, 0, 0, 0);
  if (now >= four.getTime() && last < four.getTime()) return true;
  const main = Date.parse(mainFinishedAt);
  return !!main && main > last && main <= now;
};

module.exports = { learnAll, buildStore, learnedParams, hasParams, withParams, effectiveMode, collectInputs, runLearning, learningDue, HISTORY_FILE };
