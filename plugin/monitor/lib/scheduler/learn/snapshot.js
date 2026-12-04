// One compact input snapshot per suggestion cycle (plan: scheduler-learning, phase 0, section 7.1), so an offline replay can
// re-solve a past cycle with plan(). The line holds what plan() read (the snapshot and the numbers of the config that matter)
// plus what it answered, without titles and without the full reasoning.
const MAX_FILES = 100; // per item; the real count stays in filesTotal

const clip = (files) => { const all = Array.isArray(files) ? files : []; return all.length > MAX_FILES ? { files: all.slice(0, MAX_FILES), filesTotal: all.length } : { files: all.slice() }; };
const compactItem = (it) => {
  const { title, covers, files, ...rest } = it;
  return { ...rest, ...clip(files), ...(Array.isArray(covers) ? { covers: covers.map((c) => { const { title: _t, files: f, ...r } = c; return { ...r, ...clip(f) }; }) } : {}) };
};
const compactRunning = (r) => { const { files, ...rest } = r; return { ...rest, ...clip(files) }; };

// The config numbers the solver reads (normalizeConfig input); everything else in cfg is not part of a solve.
const SOLVER_KEYS = ['loadStart', 'loadHard', 'maxGates', 'maxHeavy', 'batchMax', 'impact', 'budget', 'costPerRun'];

// compared: the service's learnedCompare (the fixed and the learned plan of the same snapshot), when learned values exist.
const snapshotRecord = ({ snapshot, result, cfg, mode, violations = [], compared = null }) => ({
  v: 1,
  at: result.at,
  now: snapshot.now,
  learning: mode,
  cfg: Object.fromEntries(SOLVER_KEYS.filter((k) => cfg && cfg[k] !== undefined && cfg[k] !== null).map((k) => [k, cfg[k]])),
  input: {
    load: snapshot.load,
    recentStarts: snapshot.recentStarts || [],
    gatesRunning: snapshot.gatesRunning || [],
    running: (snapshot.running || []).map(compactRunning),
    items: (snapshot.items || []).map(compactItem),
    durations: snapshot.durations,
    spent: snapshot.spent || {},
  },
  output: {
    status: result.status,
    suggestions: (result.suggestions || []).map((s) => ({ rank: s.rank, action: s.action, item: s.item, model: s.model || null })),
    deferred: (result.deferred || []).map((d) => ({ item: d.item, action: d.action, code: d.code })),
    violations: violations.length,
  },
  ...(compared ? { learned: { mode: compared.mode, applied: compared.applied, learnedAt: compared.learnedAt, differs: compared.differs, fixed: compared.fixed, learned: compared.learned, violations: compared.violations } } : {}),
});

module.exports = { snapshotRecord, MAX_FILES };
