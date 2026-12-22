// The priority score of one option: WSJF, the weight over the remaining time to deploy, raised by waiting time
// and by the tasks it unblocks, lowered by the model's cost when a weekly budget is set. Pure functions.
const { PRIORITY_WEIGHT, OWNER_WAIT_FACTOR } = require('./rules');

// Minutes, used until the records give a median.
const DEFAULT_MINUTES = {
  'build|haiku': 1.5, 'build|sonnet': 2.8, 'build|opus': 14.7, 'build|fable': 7.9,
  'review|sonnet': 2.5, 'review|opus': 3.3, 'review|fable': 3.3, 'review|haiku': 1.5,
  gateFast: 1, gateFull: 9.6, deploy: 3, merge: 0.5,
};
// Expected cost of one run per model in US dollars (only used when a weekly budget is set).
const DEFAULT_COST = { haiku: 0.3, sonnet: 1.5, opus: 12, fable: 10 };
const AGE_SCALE_MIN = 120; // waiting two hours doubles the score
const DEPENDENT_BONUS = 0.25;
const FALLBACK_MODEL_FACTOR = 0.5; // the second model in the owner's order is used only when the first does not fit
const EPSILON = 0.001; // filling a free slot beats leaving it empty
const LAMBDA0 = 0.002;

// A learned class x model duration ('build|opus|design') is used when the durations hold one; else the model's, else the default.
const minutes = (durations, key, cls) => {
  const cell = cls && durations && Number(durations[`${key}|${cls}`]);
  if (cell > 0) return cell;
  const v = durations && Number(durations[key]);
  return v > 0 ? v : DEFAULT_MINUTES[key] || 1;
};

// p_im: minutes from starting this action on this model until the task is live. cls: the item's class (learned durations).
const remainingMinutes = (action, model, durations, cls) => {
  const tail = minutes(durations, 'gateFull') + minutes(durations, 'deploy');
  switch (action) {
    case 'start-build': return minutes(durations, `build|${model}`, cls) + minutes(durations, 'review|sonnet') + minutes(durations, 'gateFast') + tail;
    // a fix is reviewed again before its gate
    case 'start-fix': return minutes(durations, `build|${model}`, cls) + minutes(durations, 'review|sonnet') + minutes(durations, 'gateFast') + tail;
    case 'start-mockup': return minutes(durations, `build|${model}`, cls);
    case 'start-review': return minutes(durations, `review|${model}`, cls) + minutes(durations, 'gateFast') + tail;
    case 'task-gate': return minutes(durations, 'gateFast') + tail;
    case 'merge': return minutes(durations, 'merge') + tail;
    case 'main-gate': return tail;
    case 'deploy': return minutes(durations, 'deploy');
    default: return 10;
  }
};

const weightOf = (item) => (PRIORITY_WEIGHT[item.priority] || PRIORITY_WEIGHT.medium) * (item.ownerWait ? OWNER_WAIT_FACTOR : 1);
const ageMinutesOf = (item, now) => Math.max(0, (now - (Number(item.readyAt) || now)) / 60000);
// The part of the score that does not depend on the model: weight, waiting time, unblocked tasks.
const urgencyOf = (item, now) => weightOf(item) * (1 + ageMinutesOf(item, now) / AGE_SCALE_MIN) * (1 + DEPENDENT_BONUS * (Number(item.dependents) || 0));

// λ_m: the price of a dollar on model m rises as its weekly budget runs out. 0 when no budget is set.
const lambdaOf = (model, budget) => {
  if (!budget || !model || !budget[model] || !(budget[model].limit > 0)) return 0;
  const share = Math.max(0, budget[model].remaining) / budget[model].limit;
  return LAMBDA0 / Math.max(0.15, share);
};

const costOf = (model, costPerRun) => (model ? Number((costPerRun || DEFAULT_COST)[model] ?? DEFAULT_COST[model] ?? 0) : 0);

// Expected rework: with first-pass success s, a build needs a fix with probability 1 − s, so
//   p_eff = p + (1 − s)·p_fix   and   k_eff = k + (1 − s)·k_fix
// where the fix runs on the class's fix model. Only with learned success rates (rework = s); without them nothing changes.
const reworkOf = (item, s, { durations, costPerRun, fixModel }) => {
  if (!(typeof s === 'number' && s >= 0 && s <= 1) || !REWORK_ACTIONS.has(item.action)) return null;
  const pFix = minutes(durations, `build|${fixModel}`, item.cls) + minutes(durations, 'gateFast');
  return { s, minutes: (1 - s) * pFix, cost: (1 - s) * costOf(fixModel, costPerRun) };
};
const REWORK_ACTIONS = new Set(['start-build', 'start-fix']);

// The score of item i on model m (rank = position of m in the owner's order) and its parts, for the explanation.
// rework: the success rate s for this option (solve.js picks it), or undefined for the fixed values.
const scoreOption = (item, model, rank, { now, durations, budget, costPerRun, rework, fixModel }) => {
  const weight = weightOf(item);
  const ageMin = ageMinutesOf(item, now);
  const urgency = urgencyOf(item, now);
  const extra = reworkOf(item, rework, { durations, costPerRun, fixModel: fixModel || model });
  const p = remainingMinutes(item.action, model, durations, item.cls) + (extra ? extra.minutes : 0);
  const cost = costOf(model, costPerRun) + (extra ? extra.cost : 0);
  const lambda = lambdaOf(model, budget);
  const fallback = rank > 0 ? FALLBACK_MODEL_FACTOR : 1;
  const value = (urgency / p) * fallback - lambda * cost + EPSILON;
  return {
    value,
    cost,
    parts: { weight, priority: item.priority, ownerWait: !!item.ownerWait, ageMin: Math.round(ageMin), dependents: Number(item.dependents) || 0, durationMin: Math.round(p * 10) / 10, costPenalty: Math.round(lambda * cost * 1e4) / 1e4, fallbackModel: rank > 0, ...(extra ? { firstPass: Math.round(extra.s * 1000) / 1000, reworkMin: Math.round(extra.minutes * 10) / 10 } : {}) },
  };
};

module.exports = { AGE_SCALE_MIN, DEPENDENT_BONUS, FALLBACK_MODEL_FACTOR, minutes, reworkOf, DEFAULT_MINUTES, DEFAULT_COST, EPSILON, remainingMinutes, weightOf, urgencyOf, ageMinutesOf, lambdaOf, scoreOption };
