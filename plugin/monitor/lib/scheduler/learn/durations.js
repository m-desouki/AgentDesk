// Duration per class x model, per stage (plan: scheduler-learning, 3.1). Durations are right-skewed, so the centre is the
// recency-weighted median of log(minutes), shrunk to its parent: class x model -> model -> the fixed prior (DEFAULT_MINUTES).
// A level is trusted from MIN_TRUSTED effective samples; below that the parent's value stands. Pure: records in, values out.
// Bounds and weekly caps are applied later (learn/guards.js), so the metamorphic properties hold on these raw values.
const { DEFAULT_MINUTES } = require('../score');
const { recencyWeight, weightedMedian, weightedQuantile, sumWeights, weightedSpread, shrink, finite, round } = require('./stats');

const K = 5; // shrinkage strength, in effective samples
const MIN_TRUSTED = 5;
const HIGH_CONFIDENCE = 20;
const MODELS = ['haiku', 'sonnet', 'opus', 'fable'];
const KINDS = ['build', 'review'];
const GATE_KEYS = ['gateFast', 'gateFull'];
// A build shorter than this is a re-dispatch (a restarted or resumed row), not a build: it would drag the model's duration down.
// It is dropped only when its task has another build record; a task's only build, however short (a mechanical Haiku job), stays.
const MIN_BUILD_MINUTES = 3;
const isShortBuild = (r) => !!r && r.kind === 'build' && Number(r.minutes) < MIN_BUILD_MINUTES;
const dropRedispatches = (records) => {
  const builds = new Map();
  for (const r of records) if (r && r.kind === 'build' && r.task) builds.set(r.task, (builds.get(r.task) || 0) + 1);
  return records.filter((r) => !(isShortBuild(r) && r.task && builds.get(r.task) > 1));
};

const confidenceOf = (nEff) => (nEff >= HIGH_CONFIDENCE ? 'high' : nEff >= MIN_TRUSTED ? 'medium' : 'low');

// The record's key at the model level ('build|opus', 'gateFull') and its class, or null for a record that cannot be used.
const keysOf = (r) => {
  if (!r || !(finite(r.minutes) && r.minutes > 0)) return null;
  if (GATE_KEYS.includes(r.kind)) return { model: r.kind, cell: null };
  if (!KINDS.includes(r.kind) || !MODELS.includes(r.model)) return null;
  return { model: `${r.kind}|${r.model}`, cell: r.class ? `${r.kind}|${r.model}|${r.class}` : null };
};

// One level's estimate. pairs: [{ x: log(minutes), w }]; parentLog: the parent's log value.
const estimate = (pairs, parentLog, k) => {
  const nEff = sumWeights(pairs);
  const dataLog = weightedMedian(pairs);
  const muLog = shrink(dataLog, nEff, parentLog, k);
  const spread = finite(dataLog) ? weightedSpread(pairs, dataLog) : 0;
  return {
    value: Math.exp(muLog),
    median: finite(dataLog) ? Math.exp(dataLog) : null,
    p90: pairs.length ? Math.exp(weightedQuantile(pairs, 0.9)) : null,
    seLog: nEff > 0 ? (1.57 * spread) / Math.sqrt(nEff) : null,
    n: pairs.length,
    nEff,
    trusted: nEff >= MIN_TRUSTED,
    confidence: confidenceOf(nEff),
  };
};

const tidy = (e, prior, level, parent) => ({
  value: round(e.value, 3), prior, median: e.median === null ? null : round(e.median, 3), p90: e.p90 === null ? null : round(e.p90, 3),
  seLog: e.seLog === null ? null : round(e.seLog, 4), n: e.n, nEff: round(e.nEff, 2), trusted: e.trusted, confidence: e.confidence, level, ...(parent ? { parent } : {}),
});

// records: [{ kind: build|review|gateFast|gateFull, model, class, minutes, at, source: live|backfill }]
// Returns { 'build|opus': {...}, 'build|opus|design': {...}, gateFast: {...}, ... }: every model-level key with a prior, and
// every cell with at least one record.
const learnDurations = ({ records = [], now = Date.now(), priors = DEFAULT_MINUTES, k = K } = {}) => {
  const byModel = new Map();
  const byCell = new Map();
  for (const r of records) {
    const keys = keysOf(r);
    if (!keys) continue;
    const pair = { x: Math.log(r.minutes), w: recencyWeight(Date.parse(r.at) || now, now, { source: r.source }) };
    if (!byModel.has(keys.model)) byModel.set(keys.model, []);
    byModel.get(keys.model).push(pair);
    if (keys.cell) { if (!byCell.has(keys.cell)) byCell.set(keys.cell, []); byCell.get(keys.cell).push(pair); }
  }
  const out = {};
  const modelKeys = new Set([...GATE_KEYS, ...KINDS.flatMap((kind) => MODELS.map((m) => `${kind}|${m}`)), ...byModel.keys()]);
  for (const key of modelKeys) {
    const prior = Number(priors[key]);
    if (!(prior > 0)) continue;
    out[key] = tidy(estimate(byModel.get(key) || [], Math.log(prior), k), prior, 'model');
  }
  for (const [cell, pairs] of byCell) {
    const parentKey = cell.split('|').slice(0, 2).join('|');
    const parent = out[parentKey];
    if (!parent) continue;
    // The parent value the cell shrinks to is the parent's own (trusted) estimate, else the prior.
    const parentValue = parent.trusted ? parent.value : parent.prior;
    out[cell] = tidy(estimate(pairs, Math.log(parentValue), k), parent.prior, 'cell', parentKey);
  }
  return out;
};

module.exports = { MIN_BUILD_MINUTES, isShortBuild, dropRedispatches, learnDurations, confidenceOf, K, MIN_TRUSTED, HIGH_CONFIDENCE, MODELS, KINDS, GATE_KEYS };
