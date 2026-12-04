// First-pass success per model x class (plan: scheduler-learning, 3.3), Beta-Bernoulli with hierarchical priors:
//   model  Beta(8·0.8, 8·0.2) + the model's outcomes (all classes pooled)
//   cell   Beta(4·p_model, 4·(1 − p_model)) + the outcomes of that model in that class
// Observations are recency-weighted (backfilled history counts half). A cell may change a model choice only from MIN_TRUSTED
// outcomes; below that the owner's order decides, as before. Learning never adds a model: the options always come from
// rules.modelsFor, and Fable never leaves its classes (checked again by solve.checkPlan). Pure.
const { recencyWeight, betaPosterior, round } = require('./stats');

const PRIOR_RATE = 0.8;
const MODEL_PRIOR_WEIGHT = 8;
const CELL_PRIOR_WEIGHT = 4;
const MIN_TRUSTED = 8;
const HIGH_CONFIDENCE = 20;
const MODELS = ['haiku', 'sonnet', 'opus', 'fable'];

// true (first-pass success), false (rework), or null (not known yet). Rework: a reviewer asked for changes (its recorded
// verdict, or inferred: an executor started after the reviewer), or the first task gate failed. A second executor with no
// reviewer before it (a mockup, then the build) is not a rework by itself; without a known first gate it stays unknown.
const resultOf = (o) => {
  if (!o || !o.builder || !MODELS.includes(o.builder.model)) return null;
  if ((o.reviews || []).some((r) => r && r.verdict === 'changes')) return false;
  if (o.firstPass === true) return true;
  if (o.firstPass === false) return false;
  return null;
};

const confidenceOf = (n) => (n >= HIGH_CONFIDENCE ? 'high' : n >= MIN_TRUSTED ? 'medium' : 'low');

// outcomes: sched-outcomes.json values. classOf(task) -> class name (labels, else the class the backfill inferred).
const learnSuccess = ({ outcomes = [], classOf = () => 'normal', now = Date.now(), halfLifeDays } = {}) => {
  const model = {};
  const cell = {};
  const add = (bucket, key, ok, w) => {
    const c = bucket[key] || (bucket[key] = { s: 0, f: 0, n: 0, nEff: 0 });
    if (ok) c.s += w; else c.f += w;
    c.n += 1; c.nEff += w;
  };
  for (const o of outcomes) {
    const ok = resultOf(o);
    if (ok === null) continue;
    const m = o.builder.model;
    const w = recencyWeight(Date.parse(o.builder.startedAt) || now, now, { halfLifeDays, source: o.source });
    add(model, m, ok, w);
    add(cell, `${m}|${classOf(o.task) || 'normal'}`, ok, w);
  }
  const out = {};
  for (const m of MODELS) {
    const c = model[m] || { s: 0, f: 0, n: 0, nEff: 0 };
    const post = betaPosterior(MODEL_PRIOR_WEIGHT * PRIOR_RATE, MODEL_PRIOR_WEIGHT * (1 - PRIOR_RATE), c.s, c.f);
    out[m] = { mean: round(post.mean, 4), sd: round(post.sd, 4), a: round(post.a, 3), b: round(post.b, 3), n: c.n, nEff: round(c.nEff, 2), prior: PRIOR_RATE, trusted: c.n >= MIN_TRUSTED, confidence: confidenceOf(c.n), level: 'model' };
  }
  for (const [key, c] of Object.entries(cell)) {
    const parent = out[key.split('|')[0]];
    const p = parent.mean;
    const post = betaPosterior(CELL_PRIOR_WEIGHT * p, CELL_PRIOR_WEIGHT * (1 - p), c.s, c.f);
    out[key] = { mean: round(post.mean, 4), sd: round(post.sd, 4), a: round(post.a, 3), b: round(post.b, 3), n: c.n, nEff: round(c.nEff, 2), prior: PRIOR_RATE, parentMean: p, trusted: c.n >= MIN_TRUSTED, confidence: confidenceOf(c.n), level: 'cell' };
  }
  return out;
};

module.exports = { learnSuccess, resultOf, PRIOR_RATE, MODEL_PRIOR_WEIGHT, CELL_PRIOR_WEIGHT, MIN_TRUSTED, MODELS };
