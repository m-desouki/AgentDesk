// The scheduler's solver (plan.md 3 and 4): which waiting items start NOW, on which model, under the owner's limits.
// Each item gets a WSJF score (score.js); a small branch-and-bound picks the set with the highest total score that fits
// every constraint; a greedy pass gives the first answer and is the fallback when the search runs past its time cap.
// Pure JavaScript, no dependencies, no I/O. Suggest-only: nothing here starts anything.
//
// Constraints (plan.md 3.3):
//   C1 one model per item          C2 load: predicted + new <= loadStart, nothing at all at loadHard
//   C3 at most maxGates gates      C4 no two builds with overlapping file areas, none overlapping running work
//   C5 no merge / MAIN Gate while MAIN runs; up to batchMax merges per MAIN Gate
//   C6 weekly budget per model (off while scheduler.budget is null)   C7 held items are never merged or deployed
//   C8 dependencies and owner waits (handled by inputs.js as `blocked`)   C9 at most maxHeavy Opus/Fable agents at once
//   Models: only the ones the item's class allows (rules.js); Fable never outside its classes.
const { modelsFor, HEAVY_MODELS, fableAllowed, FABLE_CLASSES } = require('./rules');
const { scoreOption, urgencyOf, remainingMinutes } = require('./score');
const { createExplainer } = require('./explain');

const DEFAULTS = {
  loadStart: 8.5,
  loadHard: 10,
  maxGates: 4,
  maxHeavy: 3,
  batchMax: 3,
  timeCapMs: 50,
  recentWindowMin: 5,
  impact: { agent: 1, gateFast: 2, gateFull: 3.5, deploy: 0.5 },
  budget: null, // weekly budget per model; null until the owner types the numbers in chat
  costPerRun: null,
};
const AGENT_ACTIONS = new Set(['start-build', 'start-mockup', 'start-fix', 'start-review']);
const BUILD_ACTIONS = new Set(['start-build', 'start-mockup', 'start-fix']);

// A number written as a string in the config ("10") counts as that number; anything else is left as it is.
const numericOf = (value) => (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : value);
const numericValues = (object) => Object.fromEntries(Object.entries(object || {}).filter(([, v]) => v !== undefined).map(([k, v]) => [k, numericOf(v)]));
const normalizeConfig = (raw = {}) => ({
  ...DEFAULTS,
  ...numericValues(raw),
  impact: { ...DEFAULTS.impact, ...numericValues(raw && raw.impact) },
});

const round1 = (n) => Math.round(n * 10) / 10;

// L: the load average lags; what started in the last few minutes is not in it yet, so its expected effect is added,
// fading linearly over the window.
const predictedLoad = (snapshot, cfg) => {
  const base = Math.max(Number(snapshot.load?.one) || 0, Number(snapshot.load?.five) || 0);
  const windowMs = cfg.recentWindowMin * 60000;
  let recent = 0;
  for (const s of snapshot.recentStarts || []) {
    const age = snapshot.now - (Number(s.at) || 0);
    const impact = Number(s.impact ?? (s.kind === 'agent' && s.model ? cfg.impact[`agent|${s.model}`] : undefined) ?? cfg.impact[s.kind]) || 0;
    if (age >= 0 && age < windowMs) recent += impact * (1 - age / windowMs);
  }
  return { base: round1(base), recent: round1(recent), value: round1(base + recent) };
};

// Overlap of two pieces of work: a shared declared area or a shared file. Unknown areas do not conflict (most tasks have no
// area label yet); real files from a worktree diff always count.
const overlapOf = (a, b) => {
  const areasB = new Set(b.areas || []);
  const area = (a.areas || []).find((x) => areasB.has(x));
  if (area) return { area };
  const filesB = new Set(b.files || []);
  const file = (a.files || []).find((f) => filesB.has(f));
  if (file) return { file };
  return null;
};

// A learned per-model agent impact ('agent|opus') is used when the config holds one (learning on); else the fixed one.
const impactOf = (action, cfg, model) => {
  if (AGENT_ACTIONS.has(action)) return Number(model && cfg.impact[`agent|${model}`]) || cfg.impact.agent;
  if (action === 'task-gate') return cfg.impact.gateFast;
  if (action === 'main-gate' || action === 'batch') return cfg.impact.gateFull;
  if (action === 'deploy') return cfg.impact.deploy;
  return 0;
};

// Budget left per model: { model: { limit, remaining } } or null.
const budgetOf = (cfg, spent) => {
  if (!cfg.budget || typeof cfg.budget !== 'object') return null;
  const out = {};
  for (const [model, limit] of Object.entries(cfg.budget)) {
    if (!(Number(limit) > 0)) continue;
    out[model] = { limit: Number(limit), remaining: Number(limit) - (Number(spent && spent[model]) || 0) };
  }
  return Object.keys(out).length ? out : null;
};

// ---- candidates ----
// One candidate per item (C1): a list of options (one per allowed model). Merges and the MAIN Gate form one composite
// candidate: up to batchMax merges followed by one MAIN Gate.
const buildCandidates = (snapshot, cfg, ctx) => {
  const { deferralText } = ctx.explain || createExplainer();
  const deferred = [];
  const defer = (item, code, detail) => deferred.push({ item: item.id, action: item.action, title: item.title || '', code, reason: deferralText(code, detail), detail: detail || {} });
  const candidates = [];
  const items = snapshot.items || [];
  const running = snapshot.running || [];
  const scoreCtx = { now: snapshot.now, durations: snapshot.durations, budget: ctx.budget, costPerRun: cfg.costPerRun };
  const fixModelOf = (cls) => modelsFor('start-fix', cls)[0];

  const merges = [];
  let mainItem = null;
  for (const item of items) {
    if (item.blocked) { defer(item, item.blocked.code, item.blocked.detail); continue; }
    if (item.action === 'merge') {
      if (item.held) defer(item, 'held');
      else if (ctx.mainRunning) defer(item, 'main');
      else merges.push(item);
      continue;
    }
    if (item.action === 'main-gate') {
      if (ctx.mainRunning) defer(item, 'main');
      else mainItem = item;
      continue;
    }
    if (item.action === 'deploy') {
      if (item.held || (item.covers || []).some((c) => c.held)) { defer(item, 'held'); continue; }
      if (!item.commit) { defer(item, 'noGatePassed'); continue; }
    }
    if (BUILD_ACTIONS.has(item.action)) {
      const clash = running.map((r) => ({ r, o: overlapOf(item, r) })).find((x) => x.o);
      if (clash) { defer(item, 'files', { with: clash.r.item || clash.r.id, ...clash.o }); continue; }
    }
    // The allowed models come from the rules first; learned values only score them, never add one (Fable stays in its classes).
    const models = modelsFor(item.action, item.cls);
    const rates = successRates(item, models, ctx.success);
    const options = models.map((model, rank) => {
      const s = scoreOption(item, model, rank, { ...scoreCtx, rework: rates ? rates[rank] : undefined, fixModel: fixModelOf(item.cls) });
      return { model, rank, value: s.value, cost: s.cost, parts: s.parts, load: impactOf(item.action, cfg, model), gate: item.action === 'task-gate' ? 1 : 0, heavy: model && HEAVY_MODELS.has(model) ? 1 : 0 };
    });
    candidates.push({ key: `${item.action}:${item.id}`, kind: 'item', item, build: BUILD_ACTIONS.has(item.action), options });
  }

  if (merges.length || mainItem) {
    const ordered = merges.slice().sort((a, b) => urgencyOf(b, snapshot.now) - urgencyOf(a, snapshot.now) || String(a.id).localeCompare(String(b.id)));
    const batch = ordered.slice(0, cfg.batchMax);
    ordered.slice(cfg.batchMax).forEach((m) => defer(m, 'batch', { limit: cfg.batchMax }));
    const mergeScores = batch.map((m) => scoreOption(m, null, 0, scoreCtx));
    const covered = [...(mainItem ? mainItem.covers || [] : []), ...batch.map((m) => ({ id: m.id, priority: m.priority, ownerWait: m.ownerWait, readyAt: m.readyAt, dependents: m.dependents }))];
    const gateMinutes = remainingMinutes('main-gate', null, snapshot.durations);
    const mainValue = covered.reduce((sum, c) => sum + urgencyOf(c, snapshot.now), 0) / gateMinutes;
    const value = mergeScores.reduce((sum, s) => sum + s.value, 0) + mainValue;
    candidates.push({
      key: 'batch:MAIN', kind: 'batch', merges: batch, mergeScores, mainItem, covered: covered.map((c) => c.id), mainValue,
      options: [{ model: null, rank: 0, value, cost: 0, load: impactOf('batch', cfg), gate: 1, heavy: 0, parts: { durationMin: Math.round(gateMinutes * 10) / 10, merges: batch.length, covered: covered.length } }],
    });
  }
  return { candidates, deferred };
};

// First-pass success rates for the options of one item (plan: scheduler-learning, 3.3), or null. success holds only applied
// (trusted: at least 8 outcomes) rates: 'opus|design' for a class x model cell, 'opus' for the model over all classes.
// Each option gets its own rate only when EVERY option has a trusted cell; otherwise all options share the first model's rate
// (its cell, else its model), so the expected rework still prices the item but the model choice stays the owner's order.
// No applied rate for the first model: null, the score is the fixed one.
const successRates = (item, models, success) => {
  if (!success || !['start-build', 'start-fix'].includes(item.action) || !models[0]) return null;
  const cell = (m) => success[`${m}|${item.cls || 'normal'}`];
  const rate = (m) => { const c = cell(m) || success[m]; return c && Number.isFinite(c.mean) ? c.mean : null; };
  if (models.every((m) => cell(m))) return models.map(rate);
  const shared = rate(models[0]);
  return shared === null ? null : models.map(() => shared);
};

// ---- feasibility (C2, C3, C4, C6, C9) ----
const makeState = (ctx) => ({ load: ctx.load, gates: ctx.gatesRunning, heavy: ctx.heavyRunning, spent: {}, builds: [] });
const fits = (state, cand, opt, cfg, ctx) => {
  if (state.load + opt.load > cfg.loadStart + 1e-9) return { ok: false, code: 'load', detail: { after: round1(state.load + opt.load), limit: cfg.loadStart } };
  if (opt.gate && state.gates + opt.gate > cfg.maxGates) return { ok: false, code: 'gates', detail: { used: state.gates, limit: cfg.maxGates } };
  if (opt.heavy && state.heavy + opt.heavy > cfg.maxHeavy) return { ok: false, code: 'heavy', detail: { limit: cfg.maxHeavy } };
  if (ctx.budget && opt.model && ctx.budget[opt.model] && (state.spent[opt.model] || 0) + opt.cost > ctx.budget[opt.model].remaining) return { ok: false, code: 'budget', detail: { model: opt.model } };
  if (cand.build) {
    for (const other of state.builds) {
      const o = overlapOf(cand.item, other.item);
      if (o) return { ok: false, code: 'files', detail: { with: other.item.id, ...o } };
    }
  }
  return { ok: true };
};
const apply = (state, cand, opt) => {
  state.load += opt.load; state.gates += opt.gate; state.heavy += opt.heavy;
  if (opt.model) state.spent[opt.model] = (state.spent[opt.model] || 0) + opt.cost;
  if (cand.build) state.builds.push(cand);
};
const undo = (state, cand, opt) => {
  state.load -= opt.load; state.gates -= opt.gate; state.heavy -= opt.heavy;
  if (opt.model) state.spent[opt.model] -= opt.cost;
  if (cand.build) state.builds.pop();
};

const bestValue = (cand) => Math.max(...cand.options.map((o) => o.value));
const sortCandidates = (candidates) => candidates.slice().sort((a, b) => bestValue(b) - bestValue(a) || a.key.localeCompare(b.key));
const totalOf = (choice) => choice.reduce((sum, c) => sum + c.opt.value, 0);

// Greedy: in score order, each candidate takes its best option that still fits. An option worth nothing or less (its cost
// outweighs its urgency) is never taken: it would only lower the total, and the exact search never keeps it either.
const solveGreedy = (candidates, cfg, ctx) => {
  const state = makeState(ctx);
  const choice = [];
  for (const cand of sortCandidates(candidates)) {
    const opt = cand.options.slice().sort((a, b) => b.value - a.value).find((o) => o.value > 0 && fits(state, cand, o, cfg, ctx).ok);
    if (opt) { apply(state, cand, opt); choice.push({ cand, opt }); }
  }
  return { choice, total: totalOf(choice) };
};

// Branch-and-bound: depth-first over candidates (best first), each takes one option or none; a branch is cut when even
// adding the best option of every remaining candidate cannot beat the best total found. Starts from the greedy answer and
// stops at the time cap (the best answer found so far is returned, flagged timedOut).
const solveExact = (candidates, cfg, ctx, { clock = () => Number(process.hrtime.bigint() / 1000n) / 1000 } = {}) => {
  const order = sortCandidates(candidates);
  const greedy = solveGreedy(order, cfg, ctx);
  const suffix = new Array(order.length + 1).fill(0);
  for (let i = order.length - 1; i >= 0; i--) suffix[i] = suffix[i + 1] + Math.max(0, bestValue(order[i]));
  let best = greedy.choice.slice();
  let bestTotal = greedy.total;
  const state = makeState(ctx);
  const picked = [];
  const started = clock();
  let nodes = 0;
  let timedOut = false;
  const dfs = (i, total) => {
    if (timedOut) return;
    if ((++nodes & 15) === 0 && clock() - started > cfg.timeCapMs) { timedOut = true; return; }
    if (total > bestTotal + 1e-12) { bestTotal = total; best = picked.slice(); }
    if (i >= order.length || total + suffix[i] <= bestTotal + 1e-12) return;
    const cand = order[i];
    for (const opt of cand.options.slice().sort((a, b) => b.value - a.value)) {
      if (!fits(state, cand, opt, cfg, ctx).ok) continue;
      apply(state, cand, opt); picked.push({ cand, opt });
      dfs(i + 1, total + opt.value);
      picked.pop(); undo(state, cand, opt);
      if (timedOut) return;
    }
    dfs(i + 1, total);
  };
  if (cfg.timeCapMs > 0) dfs(0, 0); else timedOut = order.length > 0;
  const improved = bestTotal > greedy.total + 1e-12;
  return { choice: best, total: bestTotal, greedyTotal: greedy.total, timedOut, nodes, solver: timedOut && !improved ? 'greedy' : 'bnb', elapsedMs: Math.round((clock() - started) * 100) / 100 };
};

// ---- the plan ----
const suggestionOf = (item, opt, extra, reasonFor) => {
  const s = {
    action: item.action,
    item: item.id,
    title: item.title || '',
    model: opt.model || null,
    score: Math.round(opt.value * 1e4) / 1e4,
    ...(extra || {}),
    reasoning: {
      factors: opt.parts,
      allowedModels: modelsFor(item.action, item.cls).filter(Boolean),
      cls: item.cls || 'normal',
      classSource: item.classSource || 'default',
      prioritySource: item.prioritySource || 'default',
      areas: item.areas || [],
      areaSource: (item.files || []).length ? 'diff' : (item.areas || []).length ? 'label' : 'none',
    },
  };
  if (item.failedStage) s.failedStage = item.failedStage;
  s.reason = reasonFor(s);
  return s;
};

const plan = (snapshot, rawConfig = {}, options = {}) => {
  const cfg = normalizeConfig(rawConfig);
  const explain = createExplainer(options.language || 'ar');
  const { deferralText, headlineFor, reasonFor } = explain;
  const now = Number(snapshot.now) || Date.now();
  const snap = { ...snapshot, now };
  const load = predictedLoad(snap, cfg);
  const running = snap.running || [];
  const gatesRunning = (snap.gatesRunning || []).length;
  const mainRunning = (snap.gatesRunning || []).includes('MAIN');
  const heavyRunning = running.filter((r) => r.model && HEAVY_MODELS.has(r.model)).length;
  const ctx = { load: load.value, gatesRunning, mainRunning, heavyRunning, budget: budgetOf(cfg, snap.spent), explain, success: options.success || null };
  const constraints = {
    load: { base: load.base, recent: load.recent, predicted: load.value, after: load.value, startLimit: cfg.loadStart, hardLimit: cfg.loadHard },
    gates: { running: gatesRunning, after: gatesRunning, limit: cfg.maxGates },
    heavy: { running: heavyRunning, after: heavyRunning, limit: cfg.maxHeavy },
    main: { running: mainRunning },
    batch: { limit: cfg.batchMax, merges: 0 },
    budget: ctx.budget ? Object.fromEntries(Object.entries(ctx.budget).map(([m, b]) => [m, { limit: b.limit, remaining: round1(b.remaining) }])) : null,
  };
  const base = { at: new Date(now).toISOString(), mode: 'suggest', formula: explain.formula(), constraints, config: { loadStart: cfg.loadStart, loadHard: cfg.loadHard, maxGates: cfg.maxGates, maxHeavy: cfg.maxHeavy, batchMax: cfg.batchMax, timeCapMs: cfg.timeCapMs, budget: cfg.budget } };
  const items = snap.items || [];

  if (load.value >= cfg.loadHard) {
    const deferred = items.map((item) => ({ item: item.id, action: item.action, title: item.title || '', code: 'hard', reason: deferralText('hard', { load: load.value, limit: cfg.loadHard }), detail: { load: load.value, limit: cfg.loadHard } }));
    return { ...base, status: 'load-high', headline: headlineFor('load-high'), solver: 'none', timedOut: false, elapsedMs: 0, suggestions: [], deferred, ready: items.length };
  }

  const { candidates, deferred } = buildCandidates(snap, cfg, ctx);
  const result = solveExact(candidates, cfg, ctx, { clock: options.clock });
  const chosen = new Set(result.choice.map((c) => c.cand.key));

  // Why each candidate left out was left out: the first constraint it breaks once the chosen set is in, else outranked.
  const state = makeState(ctx);
  for (const { cand, opt } of result.choice) apply(state, cand, opt);
  for (const cand of candidates) {
    if (chosen.has(cand.key)) continue;
    const opt = cand.options.slice().sort((a, b) => b.value - a.value)[0];
    const why = fits(state, cand, opt, cfg, ctx);
    const code = why.ok ? 'outranked' : why.code;
    const targets = cand.kind === 'batch' ? [...cand.merges, ...(cand.mainItem ? [cand.mainItem] : [])] : [cand.item];
    for (const item of targets) deferred.push({ item: item.id, action: item.action, title: item.title || '', code, reason: deferralText(code, why.detail), detail: why.detail || {} });
  }

  const suggestions = [];
  for (const { cand, opt } of result.choice.slice().sort((a, b) => b.opt.value - a.opt.value || a.cand.key.localeCompare(b.cand.key))) {
    if (cand.kind === 'batch') {
      const batchIds = cand.merges.map((m) => m.id);
      cand.merges.forEach((m, i) => {
        const s = cand.mergeScores[i];
        suggestions.push(suggestionOf(m, { model: null, value: s.value, parts: s.parts }, { batch: batchIds }, reasonFor));
      });
      const mainItem = cand.mainItem || { id: 'MAIN', action: 'main-gate', title: 'MAIN Gate' };
      suggestions.push(suggestionOf({ ...mainItem, action: 'main-gate' }, { model: null, value: cand.mainValue, parts: { durationMin: cand.options[0].parts.durationMin, covered: cand.covered.length } }, { covers: cand.covered, after: batchIds }, reasonFor));
    } else {
      const extra = cand.item.action === 'deploy' ? { commit: cand.item.commit || '', covers: (cand.item.covers || []).map((c) => c.id) } : {};
      suggestions.push(suggestionOf(cand.item, opt, extra, reasonFor));
    }
  }
  suggestions.forEach((s, i) => { s.rank = i + 1; });
  constraints.load.after = round1(state.load);
  constraints.gates.after = state.gates;
  constraints.heavy.after = state.heavy;
  constraints.batch.merges = suggestions.filter((s) => s.action === 'merge').length;
  const status = suggestions.length ? 'ok' : items.length ? 'blocked' : 'idle';
  return {
    ...base,
    status,
    headline: headlineFor(status, suggestions.length),
    solver: result.solver,
    timedOut: result.timedOut,
    elapsedMs: result.elapsedMs,
    nodes: result.nodes,
    total: Math.round(result.total * 1e4) / 1e4,
    greedyTotal: Math.round(result.greedyTotal * 1e4) / 1e4,
    suggestions,
    deferred,
    ready: items.length,
  };
};

// An independent check of a plan against the hard rules (used by the tests and logged with every cycle: the
// "constraint violations" metric must stay 0).
const checkPlan = (snapshot, result, rawConfig = {}) => {
  const cfg = normalizeConfig(rawConfig);
  const violations = [];
  const add = (constraint, item, detail) => violations.push({ constraint, item, detail });
  const sugg = (result && result.suggestions) || [];
  const byId = new Map((snapshot.items || []).map((i) => [`${i.action}:${i.id}`, i]));
  const mainRunning = (snapshot.gatesRunning || []).includes('MAIN');
  const load = predictedLoad({ ...snapshot, now: Number(snapshot.now) || Date.now() }, cfg).value;
  const starts = sugg.filter((s) => s.action !== 'merge');
  if (starts.length && load >= cfg.loadHard) add('C2', '', `start at load ${load}`);
  const added = sugg.reduce((sum, s) => sum + (s.action === 'merge' ? 0 : impactOf(s.action, cfg, s.model)), 0);
  if (starts.length && load + added > cfg.loadStart + 1e-9) add('C2', '', `load after ${round1(load + added)} > ${cfg.loadStart}`);
  const gates = (snapshot.gatesRunning || []).length + sugg.filter((s) => s.action === 'task-gate' || s.action === 'main-gate').length;
  if (gates > cfg.maxGates) add('C3', '', `${gates} gates`);
  const merges = sugg.filter((s) => s.action === 'merge');
  if (merges.length > cfg.batchMax) add('C5', '', `${merges.length} merges in one batch`);
  if (mainRunning) for (const s of sugg.filter((x) => x.action === 'merge' || x.action === 'main-gate')) add('C5', s.item, 'while MAIN runs');
  for (const s of sugg) {
    const item = byId.get(`${s.action}:${s.item}`);
    if (!item) continue;
    if ((s.action === 'merge' || s.action === 'deploy') && (item.held || (item.covers || []).some((c) => c.held))) add('C7', s.item, 'held');
    if (item.blocked) add('C8', s.item, item.blocked.code);
    // Fable only in its classes: checked against the rules AND against the fixed class list, so neither alone can open it.
    if (s.model === 'fable' && (!fableAllowed(s.action, item.cls) || !FABLE_CLASSES.includes(item.cls))) add('fable', s.item, `class ${item.cls || 'normal'}`);
    if (s.model && !modelsFor(s.action, item.cls).includes(s.model)) add('model', s.item, `${s.model} not allowed`);
  }
  // C9 is about the suggestion adding a heavy agent: a plan that adds none cannot break it, whatever is already running.
  const addedHeavy = sugg.filter((s) => HEAVY_MODELS.has(s.model)).length;
  const heavy = (snapshot.running || []).filter((r) => HEAVY_MODELS.has(r.model)).length + addedHeavy;
  if (addedHeavy > 0 && heavy > cfg.maxHeavy) add('C9', '', `${heavy} heavy`);
  const builds = sugg.filter((s) => BUILD_ACTIONS.has(s.action)).map((s) => byId.get(`${s.action}:${s.item}`)).filter(Boolean);
  for (let i = 0; i < builds.length; i++) {
    for (const r of snapshot.running || []) if (overlapOf(builds[i], r)) add('C4', builds[i].id, `overlaps running ${r.item || r.id}`);
    for (let j = i + 1; j < builds.length; j++) if (overlapOf(builds[i], builds[j])) add('C4', builds[i].id, `overlaps ${builds[j].id}`);
  }
  return violations;
};

// The violations of the learned plan that the plan with the fixed defaults does not carry (same constraint on the same item).
// Only these are the learned values' fault: they alone block applying them and freeze learning.
const introducedViolations = (fixedViolations, learnedViolations) => {
  const key = (v) => `${v.constraint}|${v.item || ''}`;
  const known = new Set((fixedViolations || []).map(key));
  return (learnedViolations || []).filter((v) => !known.has(key(v)));
};

module.exports = { introducedViolations, successRates, impactOf, DEFAULTS, normalizeConfig, predictedLoad, overlapOf, buildCandidates, solveGreedy, solveExact, plan, checkPlan };
