// Load impact per activity (plan: scheduler-learning, 3.2): how much one running Gate or agent adds to the 1-minute load.
//   load1(t) = b0 + β_fast·nFast + β_full·nMain + Σ_m β_m·nAgents_m + ε
// Bayesian ridge: least squares with a Gaussian prior centred on the fixed impacts (prior weight PRIOR_WEIGHT samples each),
// the intercept b0 unpenalised. Counts are averaged over the minute before each sample (load1 lags by about a minute). The
// solver later uses the UPPER value (mean + 1 SD), so uncertainty makes it start less, never more. Pure.
const { recencyWeight, solveLinear, finite, round, DAY_MS } = require('./stats');

const PRIOR_WEIGHT = 30;
const PRIORS = { gateFast: 2, gateFull: 3.5, 'agent|haiku': 1, 'agent|sonnet': 1, 'agent|opus': 1, 'agent|fable': 1 };
const FEATURES = Object.keys(PRIORS);
const MIN_DAYS = 3;
const MIN_SAMPLES = 60; // samples in which the activity was present
const PAIR_GAP_MS = 90 * 1000;

const countsOf = (s) => {
  const gates = Array.isArray(s.gates) ? s.gates.map(String) : [];
  const agents = (s && s.agents) || {};
  return [gates.filter((g) => g !== 'MAIN').length, gates.includes('MAIN') ? 1 : 0, ...['haiku', 'sonnet', 'opus', 'fable'].map((m) => Number(agents[m]) || 0)];
};

// One regression row per sample: the counts averaged with the previous sample when it is at most 90 s older.
const rowsOf = (samples) => {
  const sorted = samples.filter((s) => s && finite(Number(s.one)) && s.one !== null && Date.parse(s.at)).slice().sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const rows = [];
  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    const at = Date.parse(s.at);
    const now = countsOf(s);
    const prev = i > 0 && at - Date.parse(sorted[i - 1].at) <= PAIR_GAP_MS ? countsOf(sorted[i - 1]) : now;
    rows.push({ at, y: Number(s.one), x: now.map((c, j) => (c + prev[j]) / 2), present: now.map((c) => c > 0) });
  }
  return rows;
};

const confidenceOf = (trusted, sd) => (!trusted ? 'low' : sd <= 0.2 ? 'high' : sd <= 0.5 ? 'medium' : 'low');

// samples: sched-samples.jsonl lines. Returns { b0, features: { gateFast: {...}, ... }, samples, days }.
const learnLoad = ({ samples = [], now = Date.now(), priors = PRIORS, priorWeight = PRIOR_WEIGHT, halfLifeDays } = {}) => {
  const rows = rowsOf(samples);
  const p = FEATURES.length + 1;
  const span = rows.length ? (rows[rows.length - 1].at - rows[0].at) / DAY_MS : 0;
  const presentCount = FEATURES.map((_, j) => rows.filter((r) => r.present[j]).length);
  const presentDays = FEATURES.map((_, j) => { const at = rows.filter((r) => r.present[j]).map((r) => r.at); return at.length ? (Math.max(...at) - Math.min(...at)) / DAY_MS : 0; });
  const priorOf = (f) => Number(priors[f]);
  const fromPrior = () => Object.fromEntries(FEATURES.map((f, j) => [f, { mean: priorOf(f), sd: null, upper: priorOf(f), prior: priorOf(f), n: presentCount[j], days: round(presentDays[j], 2), trusted: false, confidence: 'low' }]));
  if (!rows.length) return { b0: null, features: fromPrior(), samples: 0, days: 0 };

  const A = Array.from({ length: p }, () => new Array(p).fill(0));
  const b = new Array(p).fill(0);
  let wSum = 0;
  for (const r of rows) {
    const w = recencyWeight(r.at, now, { halfLifeDays });
    const z = [1, ...r.x];
    wSum += w;
    for (let i = 0; i < p; i++) { b[i] += w * z[i] * r.y; for (let j = 0; j < p; j++) A[i][j] += w * z[i] * z[j]; }
  }
  FEATURES.forEach((f, j) => { A[j + 1][j + 1] += priorWeight; b[j + 1] += priorWeight * priorOf(f); });
  const solved = solveLinear(A, b);
  if (!solved) return { b0: null, features: fromPrior(), samples: rows.length, days: round(span, 2) };
  const beta = solved.x;
  let rss = 0;
  for (const r of rows) {
    const w = recencyWeight(r.at, now, { halfLifeDays });
    const fit = beta[0] + r.x.reduce((sum, x, j) => sum + x * beta[j + 1], 0);
    rss += w * (r.y - fit) * (r.y - fit);
  }
  const sigma2 = rss / Math.max(1, wSum - p);
  const features = {};
  FEATURES.forEach((f, j) => {
    const mean = Math.max(0, beta[j + 1]);
    const sd = Math.sqrt(Math.max(0, sigma2 * solved.inverse[j + 1][j + 1]));
    const trusted = presentDays[j] >= MIN_DAYS && presentCount[j] >= MIN_SAMPLES;
    features[f] = { mean: round(mean, 4), sd: round(sd, 4), upper: round(mean + sd, 4), prior: priorOf(f), n: presentCount[j], days: round(presentDays[j], 2), trusted, confidence: confidenceOf(trusted, sd) };
  });
  return { b0: round(beta[0], 4), features, samples: rows.length, days: round(span, 2) };
};

module.exports = { learnLoad, rowsOf, PRIORS, FEATURES, PRIOR_WEIGHT, MIN_DAYS, MIN_SAMPLES };
