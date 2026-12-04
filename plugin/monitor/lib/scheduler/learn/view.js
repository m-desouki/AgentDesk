// What the drawer tab «what it learned» shows (plan: scheduler-learning, section 6), as one object for
// GET /api/schedule/learned. Pure: the store, the latest comparison, the snapshots' learned lines, the overrides and the load
// samples go in; rows for the page come out. Nothing here changes a value: freeze and reset live in learn/store.js.
const { CLASS_MODELS, PRIORITY_WEIGHT, OWNER_WAIT_FACTOR } = require('../rules');
const { AGE_SCALE_MIN, DEPENDENT_BONUS, FALLBACK_MODEL_FACTOR } = require('../score');
const { MODELS } = require('./durations');
const { CODES, tally } = require('./overrides');
const { finite, round } = require('./stats');

const EFFECT_MAX = 3;
const TOD_MIN_DAYS = 7;
const CLASSES = Object.keys(CLASS_MODELS);
const KIND_ORDER = { build: 0, review: 1 };

// The WSJF parameters and their allowed ranges (plan 3.4). Learning them is phase 5: until then the value is the prior.
const WEIGHTS = [
  { key: 'priorityHigh', prior: PRIORITY_WEIGHT.high, lo: 3, hi: 6 },
  { key: 'priorityLow', prior: PRIORITY_WEIGHT.low, lo: 0.5, hi: 1.5 },
  { key: 'ownerWait', prior: OWNER_WAIT_FACTOR, lo: 1.5, hi: 3 },
  { key: 'ageScale', prior: AGE_SCALE_MIN, lo: 60, hi: 240 },
  { key: 'dependentBonus', prior: DEPENDENT_BONUS, lo: 0.1, hi: 0.5 },
  { key: 'fallbackFactor', prior: FALLBACK_MODEL_FACTOR, lo: 0.35, hi: 0.7 },
];

const num = (v, digits = 3) => (finite(v) ? round(v, digits) : null);
const flags = (e) => ({ trusted: !!e.trusted, confidence: e.confidence || 'low', drift: Array.isArray(e.drift) && e.drift.length ? e.drift : null, clamped: e.clamped || null });

// Durations: one row per key with data, model level before its classes, builds before reviews, the gates last.
const durationRows = (entries = {}) => Object.entries(entries)
  .filter(([, e]) => e && Number(e.n) > 0)
  .map(([key, e]) => {
    const [kind, model = null, cls = null] = key.split('|');
    const gate = !model;
    return { key, kind: gate ? 'gate' : kind, model, cls, lane: gate ? (key === 'gateFull' ? 'main' : 'task') : null, value: num(e.value), applied: num(e.applied), prior: num(e.prior), p90: num(e.p90), n: Number(e.n) || 0, ...flags(e) };
  })
  .sort((a, b) => (a.kind === 'gate') - (b.kind === 'gate') || (KIND_ORDER[a.kind] ?? 2) - (KIND_ORDER[b.kind] ?? 2)
    || MODELS.indexOf(a.model) - MODELS.indexOf(b.model) || (a.cls ? 1 : 0) - (b.cls ? 1 : 0) || String(a.cls).localeCompare(String(b.cls)) || a.key.localeCompare(b.key));

const IMPACT_ORDER = ['gateFast', 'gateFull', 'agent|sonnet', 'agent|opus', 'agent|fable', 'agent|haiku'];
const impactRank = (key) => { const i = IMPACT_ORDER.indexOf(key); return i < 0 ? IMPACT_ORDER.length : i; };
const impactRows = (entries = {}) => Object.entries(entries)
  .filter(([, e]) => e && Number(e.n) > 0)
  .map(([key, e]) => ({ key, mean: num(e.mean), sd: num(e.sd), upper: num(e.upper), applied: num(e.applied), prior: num(e.prior), n: Number(e.n) || 0, ...flags(e) }))
  .sort((a, b) => impactRank(a.key) - impactRank(b.key) || a.key.localeCompare(b.key));

// First-pass success: a class x model grid. A cell outside the class's allowed models is locked (the Fable guard is visible).
const successGrid = (entries = {}) => {
  const cell = (e) => (e ? { mean: num(e.mean), applied: num(e.applied), n: Number(e.n) || 0, ...flags(e) } : null);
  return {
    models: MODELS.slice(),
    classes: CLASSES.slice(),
    rows: CLASSES.map((cls) => ({ cls, cells: MODELS.map((model) => ({ model, allowed: CLASS_MODELS[cls].includes(model), ...(cell(entries[`${model}|${cls}`]) || { n: 0 }) })) })),
    byModel: Object.fromEntries(MODELS.map((m) => [m, cell(entries[m])])),
  };
};

// How the learned values change the current suggestion: up to three lines from the service's fixed-vs-learned comparison.
const effectOf = (compared) => {
  if (!compared || !Array.isArray(compared.learned) || !Array.isArray(compared.fixed)) return [];
  const key = (s) => `${s.action}|${s.item}`;
  const fixed = new Map(compared.fixed.map((s) => [key(s), s]));
  const learned = new Map(compared.learned.map((s) => [key(s), s]));
  const out = [];
  for (const s of compared.learned) {
    const f = fixed.get(key(s));
    if (!f) out.push({ kind: 'added', action: s.action, item: s.item, model: s.model, rank: s.rank });
    else if ((f.model || null) !== (s.model || null)) out.push({ kind: 'model', action: s.action, item: s.item, from: f.model || null, to: s.model || null });
    else if (f.rank !== s.rank) out.push({ kind: 'rank', action: s.action, item: s.item, from: f.rank, to: s.rank });
  }
  for (const f of compared.fixed) if (!learned.has(key(f))) out.push({ kind: 'dropped', action: f.action, item: f.item, model: f.model || null });
  return out.slice(0, EFFECT_MAX);
};

// The snapshots' learned lines of the last days: how often the learned plan differed, and any rule it broke.
const shadowSummary = (lines = []) => {
  let cycles = 0; let differs = 0; let violations = 0;
  for (const l of lines) { if (!l || !l.learned) continue; cycles += 1; if (l.learned.differs) differs += 1; violations += Number(l.learned.violations) || 0; }
  return { cycles, differs, violations };
};

// Load per hour of day (display only, plan 3.5): the median load1 of the samples in each local hour, once 7 days exist.
const timeOfDay = (samples = [], { tzOffsetMin = 0 } = {}) => {
  const byHour = Array.from({ length: 24 }, () => []);
  const days = new Set();
  for (const s of samples) {
    const at = Date.parse(s && s.at);
    if (!at || !finite(s.one)) continue;
    const local = new Date(at - tzOffsetMin * 60000);
    byHour[local.getUTCHours()].push(Number(s.one));
    days.add(local.toISOString().slice(0, 10));
  }
  const median = (xs) => { if (!xs.length) return null; const v = xs.slice().sort((a, b) => a - b); const m = v.length >> 1; return round(v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2, 2); };
  return { days: days.size, needDays: TOD_MIN_DAYS, ready: days.size >= TOD_MIN_DAYS, hours: byHour.map(median) };
};

// The fixed rules learning never changes (plan section 4), with the numbers from the scheduler config.
const fixedRules = (cfg = {}) => [
  { key: 'loadStart', value: cfg.loadStart },
  { key: 'loadHard', value: cfg.loadHard },
  { key: 'maxGates', value: cfg.maxGates },
  { key: 'mainNoMerge', value: null },
  { key: 'batchMax', value: cfg.batchMax },
  { key: 'held', value: null },
  { key: 'maxHeavy', value: cfg.maxHeavy },
  { key: 'fableClasses', value: null },
  { key: 'suggestOnly', value: null },
];

const learnedView = ({ store, status = {}, compared = null, snapshotLines = [], overrides = [], samples = [], cfg = {}, now = Date.now(), tzOffsetMin = 0 }) => {
  const durations = durationRows(store.durations);
  const impact = impactRows(store.impact);
  const success = successGrid(store.success);
  const all = [...Object.values(store.durations || {}), ...Object.values(store.impact || {}), ...Object.values(store.success || {})].filter((e) => e && Number(e.n) > 0);
  const drift = [];
  for (const g of ['durations', 'impact', 'success']) for (const [key, e] of Object.entries(store[g] || {})) if (e && Array.isArray(e.drift) && e.drift.length) drift.push({ param: `${g}.${key}`, group: g, key, reasons: e.drift, value: num(g === 'impact' ? e.upper : g === 'success' ? e.mean : e.value), prior: num(e.prior) });
  const loadSamples = (store.meta && store.meta.load && Number(store.meta.load.samples)) || 0;
  const modelLevel = (g) => Object.entries(store[g] || {}).filter(([k]) => (g === 'durations' ? k.split('|').length <= 2 : !k.includes('|'))).reduce((sum, [, e]) => sum + (Number(e && e.n) || 0), 0);
  return {
    at: new Date(now).toISOString(),
    mode: status.mode || 'shadow',
    effectiveMode: status.effectiveMode || status.mode || 'shadow',
    frozen: (store.control && store.control.frozen) || null,
    resetAt: (store.control && store.control.resetAt) || null,
    learnedAt: store.learnedAt,
    shadowStartedAt: store.shadowStartedAt,
    readiness: { hours: status.hours ?? 0, shadowHours: status.shadowHours ?? 24, ready: !!status.ready },
    totals: { samples: loadSamples + modelLevel('durations') + modelLevel('success'), params: all.length, applied: all.filter((e) => finite(e.applied)).length, drift: drift.length },
    shadow: shadowSummary(snapshotLines),
    applied: !!(compared && compared.applied),
    effect: effectOf(compared),
    durations,
    impact,
    loadBase: num(store.meta && store.meta.load && store.meta.load.b0, 2),
    success,
    weights: WEIGHTS.map((w) => ({ ...w, value: w.prior, learned: false })),
    overrides: { total: overrides.length, byCode: tally(overrides), codes: CODES.slice() },
    tod: timeOfDay(samples, { tzOffsetMin }),
    drift,
    rules: fixedRules(cfg),
  };
};

module.exports = { learnedView, durationRows, impactRows, successGrid, effectOf, shadowSummary, timeOfDay, fixedRules, WEIGHTS };
