// Pure numeric helpers for the scheduler's learning (plan: scheduler-learning, section 8): hand-written on purpose, the plugin
// stays dependency-free. Weighted median and quantile, recency weights, log-space shrinkage, Beta posteriors, and a small
// Gauss-Jordan solve for the ridge regression of the load impact.

const DAY_MS = 86400000;
const HALF_LIFE_DAYS = 14;
const BACKFILL_WEIGHT = 0.5; // history read back from old records counts half a live observation

const finite = (x) => typeof x === 'number' && Number.isFinite(x);

// 0.5^(age / half-life), times the source weight. A record from the future counts as new.
const recencyWeight = (atMs, now, { halfLifeDays = HALF_LIFE_DAYS, source = 'live' } = {}) => {
  const age = Math.max(0, (now - atMs) / DAY_MS);
  return Math.pow(0.5, age / halfLifeDays) * (source === 'backfill' ? BACKFILL_WEIGHT : 1);
};

const usable = (p) => finite(p.x) && finite(p.w) && p.w > 0;

// Weighted quantile: the smallest value whose cumulative weight passes q of the total; when the cumulative weight lands
// exactly on q, the mean of that value and the next. pairs: [{ x, w }]. The order of the input does not matter.
const weightedQuantile = (pairs, q) => {
  const s = pairs.filter(usable).sort((a, b) => a.x - b.x);
  if (!s.length) return NaN;
  const total = s.reduce((sum, p) => sum + p.w, 0);
  const target = q * total;
  let cum = 0;
  for (let i = 0; i < s.length; i++) {
    cum += s[i].w;
    if (Math.abs(cum - target) <= 1e-12 * total && i + 1 < s.length) return (s[i].x + s[i + 1].x) / 2;
    if (cum > target) return s[i].x;
  }
  return s[s.length - 1].x;
};
const weightedMedian = (pairs) => weightedQuantile(pairs, 0.5);
const sumWeights = (pairs) => pairs.filter(usable).reduce((sum, p) => sum + p.w, 0);

// Weighted mean absolute deviation around a centre (a robust spread, for the standard error of the median).
const weightedSpread = (pairs, centre) => {
  const ok = pairs.filter(usable);
  const n = ok.reduce((sum, p) => sum + p.w, 0);
  return n ? ok.reduce((sum, p) => sum + p.w * Math.abs(p.x - centre), 0) / n : 0;
};

// μ = (n·m + k·μ_parent) / (n + k)
const shrink = (estimate, n, parent, k) => (n > 0 && finite(estimate) ? (n * estimate + k * parent) / (n + k) : parent);

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// Beta posterior: prior Beta(a0, b0) plus weighted successes and failures.
const betaPosterior = (a0, b0, successes, failures) => {
  const a = a0 + Math.max(0, successes);
  const b = b0 + Math.max(0, failures);
  return { a, b, mean: a / (a + b), sd: Math.sqrt((a * b) / ((a + b) * (a + b) * (a + b + 1))) };
};

// Solves A·x = b for a small square system (Gauss-Jordan with partial pivoting): { x, inverse }, or null when singular.
const solveLinear = (A, b) => {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i], ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    const pivot = M[c][c];
    for (let j = 0; j < M[c].length; j++) M[c][j] /= pivot;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c];
      if (f) for (let j = 0; j < M[r].length; j++) M[r][j] -= f * M[c][j];
    }
  }
  return { x: M.map((row) => row[n]), inverse: M.map((row) => row.slice(n + 1)) };
};

const round = (x, d = 3) => (finite(x) ? Math.round(x * 10 ** d) / 10 ** d : x);

module.exports = { DAY_MS, HALF_LIFE_DAYS, BACKFILL_WEIGHT, finite, recencyWeight, weightedQuantile, weightedMedian, sumWeights, weightedSpread, shrink, clamp, betaPosterior, solveLinear, round };
