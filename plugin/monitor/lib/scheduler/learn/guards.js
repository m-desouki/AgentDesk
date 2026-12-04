// The safety rails between a learned estimate and the value a suggestion may use (plan: scheduler-learning, sections 3 and 5):
//   bounds      every parameter has a hard range; a value outside is clamped, and the clamp is shown
//   weekly cap  the value moves at most CAP away from its anchor; the anchor starts at the prior and is renewed every 7 days
//   drift       more than 50% away from the prior, a week-over-week raw move beyond the cap, or a one-day raw jump of more
//               than 3 standard errors: the parameter goes back to its prior until the coordinator acknowledges it
// Only trusted estimates get an applied value; the rest stay on the fixed values. Pure.
const { clamp, round, finite, DAY_MS } = require('./stats');

const WEEK_MS = 7 * DAY_MS;
const DRIFT_FROM_PRIOR = 0.5;
const DRIFT_SE = 3;
const ACK_DAYS = 7;
// Per group: bounds around the prior and the weekly cap (relative, or absolute for a rate).
const RULES = {
  durations: { bounds: (p) => [p / 3, p * 3], cap: { rel: 0.3 } },
  impact: { bounds: (p) => [0.5 * p, 2 * p], cap: { rel: 0.3 } },
  success: { bounds: () => [0.05, 1], cap: { abs: 0.15 } },
};

const capRange = (anchor, cap) => (cap.abs !== undefined ? [anchor - cap.abs, anchor + cap.abs] : [anchor * (1 - cap.rel), anchor * (1 + cap.rel)]);
const movedBeyond = (a, b, cap) => (cap.abs !== undefined ? Math.abs(a - b) > cap.abs + 1e-12 : b > 0 && Math.abs(a / b - 1) > cap.rel + 1e-12);

// The raw value of a parameter at a past learning run: the latest history line at or before `before`.
const pastRaw = (history, param, before) => {
  let best = null;
  for (const h of history || []) {
    const at = Date.parse(h && h.at);
    if (!at || at > before || !h.raw || !finite(h.raw[param])) continue;
    if (!best || at > best.at) best = { at, value: h.raw[param] };
  }
  return best;
};

// One parameter. est: { raw, prior, se, trusted }. prev: the previous store ({ anchors, control, <group> }).
const guardOne = (group, key, est, { prev = {}, history = [], now = Date.now() } = {}) => {
  const rules = RULES[group];
  const param = `${group}.${key}`;
  const { raw, prior } = est;
  const out = { raw: finite(raw) ? round(raw, 4) : null, applied: null, lo: null, hi: null, anchor: null, clamped: null, drift: null };
  if (!est.trusted || !finite(raw) || !(prior > 0)) return { entry: out, anchor: null };
  const [lo, hi] = rules.bounds(prior);
  const bounded = clamp(raw, lo, hi);
  const prevAnchor = prev.anchors && prev.anchors[param];
  let anchor = prevAnchor && finite(prevAnchor.value) && Date.parse(prevAnchor.at) ? prevAnchor : { value: prior, at: new Date(now).toISOString() };
  if (now - Date.parse(anchor.at) >= WEEK_MS) {
    const last = prev[group] && prev[group][key] && prev[group][key].applied;
    anchor = { value: finite(last) ? last : prior, at: new Date(now).toISOString() };
  }
  const [capLo, capHi] = capRange(anchor.value, rules.cap);
  const capped = clamp(bounded, Math.max(lo, capLo), Math.min(hi, capHi));
  const clamped = bounded !== raw ? 'bound' : capped !== bounded ? 'cap' : null;

  const reasons = [];
  if (Math.abs(capped - prior) / prior > DRIFT_FROM_PRIOR + 1e-12) reasons.push('prior');
  const week = pastRaw(history, param, now - 6.5 * DAY_MS);
  if (week && movedBeyond(raw, week.value, rules.cap)) reasons.push('week');
  const day = pastRaw(history, param, now - 20 * 3600000);
  if (day && est.se > 0 && Math.abs(raw - day.value) > DRIFT_SE * est.se) reasons.push('jump');
  const ackAt = Date.parse(prev.control && prev.control.acked && prev.control.acked[param]);
  const acked = ackAt && now - ackAt < ACK_DAYS * DAY_MS;
  const drift = reasons.length && !acked ? reasons : null;

  return {
    entry: { ...out, applied: drift ? null : round(capped, 4), lo: round(lo, 4), hi: round(hi, 4), anchor: round(anchor.value, 4), clamped, drift },
    anchor,
  };
};

module.exports = { guardOne, pastRaw, RULES, WEEK_MS, DRIFT_FROM_PRIOR, DRIFT_SE, ACK_DAYS };
