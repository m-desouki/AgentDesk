// The suggest-only week (plan.md 7): what the scheduler suggested, what really happened, and the comparison metrics.
//   sched-suggestions.jsonl  one line per cycle (every 2-5 min): the ranked suggestions and the constraints at that time
//   sched-samples.jsonl      one line per minute: load, running gates, live agents per model
// Matching: a suggestion is "matched" when the same item had the same kind of step started on the same model within
// 10 minutes. The same suggestion repeated over consecutive cycles is one episode (counted once).
const fs = require('fs');
const path = require('path');
const { shortModel, fableAllowed, classOf } = require('./rules');

const MATCH_WINDOW_MS = 10 * 60 * 1000;
const EPISODE_GAP_MS = 7 * 60 * 1000; // a suggestion missing from the log for longer than this starts a new episode
const TARGETS = { matchRate: 0.7, violations: 0, idleReduction: 0.2, episodes: 150, days: 7 };
const SUGGESTIONS_FILE = 'sched-suggestions.jsonl';
const SAMPLES_FILE = 'sched-samples.jsonl';
const AREAS_FILE = 'sched-areas.json';

const ms = (iso) => (typeof iso === 'number' ? iso : Date.parse(String(iso || '')) || 0);
const familyOf = (action) => (['start-build', 'start-fix', 'start-mockup'].includes(action) ? 'build' : action);

// ---- files ----
const appendLine = (file, obj) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(obj)}\n`);
};
// Lines at or after sinceMs. A broken line is skipped.
const readLines = (file, sinceMs = 0) => {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { const o = JSON.parse(line); if (ms(o.at) >= sinceMs) out.push(o); } catch { /* half-written or broken line */ }
  }
  return out;
};

// One log line per cycle: enough to match and to explain later, without the full reasoning.
const cycleRecord = (result, violations = []) => ({
  at: result.at,
  status: result.status,
  load: result.constraints?.load?.predicted ?? null,
  gates: result.constraints?.gates?.running ?? null,
  solver: result.solver,
  timedOut: !!result.timedOut,
  elapsedMs: result.elapsedMs,
  ready: result.ready || 0,
  suggestions: (result.suggestions || []).map((s) => ({ rank: s.rank, action: s.action, item: s.item, model: s.model || null, score: s.score, reason: s.reason, ...(s.batch ? { batch: s.batch } : {}) })),
  deferred: (result.deferred || []).map((d) => ({ item: d.item, action: d.action, code: d.code })),
  violations,
});

// One sample per minute.
const sampleRecord = ({ now, machine, workers }) => {
  const agents = {};
  for (const w of workers || []) if (w && w.active && !w.fromWorktree) { const m = shortModel(w.model) || 'other'; agents[m] = (agents[m] || 0) + 1; }
  return { at: new Date(now).toISOString(), one: machine?.one ?? null, five: machine?.five ?? null, fifteen: machine?.fifteen ?? null, gates: (machine?.gateIds || []).slice(), agents };
};

// ---- what really happened ----
// From the records the monitor keeps anyway: agents (agents.json, its archive, hook-launches.json), gate runs
// (gate-runs.json, checks.json), merges into main (git log) and deploys (deploy.json).
const actualEvents = ({ agents = [], launches = [], gateRuns = {}, checks = {}, merges = [], deploys = [] } = {}) => {
  const out = [];
  const seenAgents = new Set();
  for (const a of agents) {
    if (!a || !a.startedAt) continue;
    const task = String(a.task || '').toUpperCase();
    if (!/^TASK-\d+$/.test(task)) continue;
    const at = ms(a.startedAt);
    seenAgents.add(`${task}|${Math.round(at / 60000)}`);
    out.push({ at, family: a.role === 'reviewer' ? 'start-review' : 'build', item: task, model: shortModel(a.model), source: 'agent' });
  }
  for (const l of launches) {
    if (!l || !l.at) continue;
    const task = String(l.task || '').toUpperCase();
    if (!/^TASK-\d+$/.test(task)) continue;
    const at = ms(l.at);
    if (seenAgents.has(`${task}|${Math.round(at / 60000)}`)) continue;
    const review = /review|\u0645\u0631\u0627\u062c\u0639/i.test(String(l.description || '')) || /review/i.test(String(l.agentType || ''));
    out.push({ at, family: review ? 'start-review' : 'build', item: task, model: shortModel(l.model), source: 'launch' });
  }
  const gateSeen = new Set();
  const addGate = (task, start) => {
    if (!task || !start) return;
    const key = `${task}|${Math.round(start / 30000)}`;
    if (gateSeen.has(key)) return;
    gateSeen.add(key);
    out.push({ at: start, family: task === 'MAIN' ? 'main-gate' : 'task-gate', item: task === 'MAIN' ? 'MAIN' : task, model: null, source: 'gate' });
  };
  for (const lane of ['fast', 'full']) for (const r of (gateRuns && gateRuns[lane]) || []) addGate(String(r.task || ''), ms(r.at) - (Number(r.seconds) || 0) * 1000);
  for (const c of Object.values(checks || {})) {
    if (!c || !c.task) continue;
    const start = c.startedAt ? ms(c.startedAt) : c.finishedAt && c.seconds ? ms(c.finishedAt) - c.seconds * 1000 : 0;
    if (!c.cached) addGate(String(c.task), start);
  }
  for (const m of merges) if (m && m.backlogId && m.date) out.push({ at: ms(m.date), family: 'merge', item: m.backlogId, model: null, source: 'merge' });
  for (const d of deploys) if (d && d.deployedAt) out.push({ at: ms(d.deployedAt), family: 'deploy', item: 'DEPLOY', model: null, source: 'deploy' });
  return out.sort((a, b) => a.at - b.at);
};

// ---- matching ----
// Episodes: consecutive cycles suggesting the same family+item+model collapse into one, from its first to its last cycle.
const episodesOf = (cycles) => {
  const open = new Map();
  const done = [];
  for (const c of cycles.slice().sort((a, b) => ms(a.at) - ms(b.at))) {
    const at = ms(c.at);
    for (const s of c.suggestions || []) {
      const key = `${familyOf(s.action)}|${s.item}|${s.model || ''}`;
      const ep = open.get(key);
      if (ep && at - ep.last <= EPISODE_GAP_MS) { ep.last = at; ep.cycles++; continue; }
      if (ep) done.push(ep);
      open.set(key, { key, action: s.action, family: familyOf(s.action), item: s.item, model: s.model || null, first: at, last: at, cycles: 1, reason: s.reason || '' });
    }
  }
  return [...done, ...open.values()].sort((a, b) => a.first - b.first);
};

// outcome: match | model-differs | missed | pending (its window has not closed yet)
const matchEpisodes = (episodes, events, { now = Date.now(), windowMs = MATCH_WINDOW_MS } = {}) => episodes.map((ep) => {
  const inWindow = events.filter((e) => e.family === ep.family && e.item === ep.item && e.at >= ep.first - 30000 && e.at <= ep.last + windowMs);
  const same = inWindow.find((e) => !ep.model || !e.model || e.model === ep.model);
  const other = inWindow.find((e) => ep.model && e.model && e.model !== ep.model);
  const hit = same || other;
  const outcome = same ? 'match' : other ? 'model-differs' : now <= ep.last + windowMs ? 'pending' : 'missed';
  return { ...ep, outcome, actual: hit ? { at: new Date(hit.at).toISOString(), model: hit.model || null, source: hit.source } : null };
});

const localDay = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// ---- the comparison (plan.md 7.2) ----
// cycles: lines of sched-suggestions.jsonl; events: actualEvents(); samples: lines of sched-samples.jsonl;
// tasks: backlog rows (for the Fable-outside-class check); options: { now, intervalMs, loadHard }.
const compare = ({ cycles = [], events = [], samples = [], tasks = [] } = {}, { now = Date.now(), intervalMs = 180000, loadHard = 10 } = {}) => {
  const sorted = cycles.slice().sort((a, b) => ms(a.at) - ms(b.at));
  const episodes = matchEpisodes(episodesOf(sorted), events, { now });
  const decided = episodes.filter((e) => e.outcome !== 'pending');
  const count = (o) => episodes.filter((e) => e.outcome === o).length;
  const matched = count('match');

  // Constraint violations: in the suggestions (must stay 0) and in what was really done (for comparison).
  const suggestionViolations = [];
  for (const c of sorted) for (const v of c.violations || []) suggestionViolations.push({ at: c.at, ...v });
  const actualViolations = [];
  const sampleTimes = samples.map((s) => ({ at: ms(s.at), load: Math.max(Number(s.one) || 0, Number(s.five) || 0) })).sort((a, b) => a.at - b.at);
  const loadAt = (t) => { let best = null; for (const s of sampleTimes) { if (s.at > t) break; if (t - s.at <= 2 * 60000) best = s; } return best; };
  const classById = new Map(tasks.map((t) => [String(t.id || '').toUpperCase(), t]));
  const since = sorted.length ? ms(sorted[0].at) : now;
  for (const e of events) {
    if (e.at < since || !['build', 'start-review', 'task-gate', 'main-gate'].includes(e.family)) continue;
    const s = loadAt(e.at);
    if (s && s.load >= loadHard) actualViolations.push({ at: new Date(e.at).toISOString(), constraint: 'C2', item: e.item, detail: `started at load ${s.load}` });
    if (e.model === 'fable') {
      const task = classById.get(e.item);
      const cls = task ? classOf(task).value : 'normal';
      const action = e.family === 'start-review' ? 'start-review' : 'start-build';
      if (!fableAllowed(action, cls)) actualViolations.push({ at: new Date(e.at).toISOString(), constraint: 'fable', item: e.item, detail: `class ${cls}` });
    }
  }

  // Idle time: a cycle had something to start, and nothing started before the next cycle (real), versus cycles where work
  // waited, the load was under the hard limit and the scheduler itself found nothing to start (suggested).
  let actualIdleMs = 0; let suggestedIdleMs = 0;
  sorted.forEach((c, i) => {
    const at = ms(c.at);
    const next = i + 1 < sorted.length ? ms(sorted[i + 1].at) : Math.min(now, at + intervalMs);
    const span = Math.max(0, Math.min(next - at, intervalMs * 1.5));
    if ((c.suggestions || []).length) {
      if (!events.some((e) => e.at >= at && e.at < at + span)) actualIdleMs += span;
    } else if (c.status === 'blocked' && (c.load ?? 0) < loadHard) suggestedIdleMs += span;
  });
  const actualIdleMin = Math.round(actualIdleMs / 6000) / 10;
  const suggestedIdleMin = Math.round(suggestedIdleMs / 6000) / 10;

  const days = new Map();
  for (const e of episodes) {
    const d = localDay(e.first);
    const row = days.get(d) || { day: d, episodes: 0, decided: 0, matched: 0 };
    row.episodes++; if (e.outcome !== 'pending') row.decided++; if (e.outcome === 'match') row.matched++;
    days.set(d, row);
  }
  const daily = [...days.values()].sort((a, b) => a.day.localeCompare(b.day)).map((r) => ({ ...r, rate: r.decided ? Math.round((r.matched / r.decided) * 1000) / 1000 : null }));
  const loadOverHardMinutes = samples.filter((s) => Math.max(Number(s.one) || 0, Number(s.five) || 0) >= loadHard).length;
  const matchRate = decided.length ? Math.round((matched / decided.length) * 1000) / 1000 : null;
  const idleReduction = actualIdleMin > 0 ? Math.round((1 - suggestedIdleMin / actualIdleMin) * 1000) / 1000 : null;
  const loggedDays = sorted.length ? (ms(sorted[sorted.length - 1].at) - ms(sorted[0].at)) / 86400000 : 0;
  const unsuggested = events.filter((e) => e.at >= since && !episodes.some((ep) => ep.family === e.family && ep.item === e.item && e.at >= ep.first - 30000 && e.at <= ep.last + MATCH_WINDOW_MS)).length;
  return {
    generatedAt: new Date(now).toISOString(),
    since: sorted.length ? sorted[0].at : null,
    cycles: sorted.length,
    episodes: episodes.length,
    outcomes: { match: matched, modelDiffers: count('model-differs'), missed: count('missed'), pending: count('pending') },
    matchRate,
    violations: { suggestions: suggestionViolations.length, actual: actualViolations.length, list: [...suggestionViolations.map((v) => ({ ...v, side: 'suggested' })), ...actualViolations.map((v) => ({ ...v, side: 'actual' }))].slice(-50) },
    idle: { actualMinutes: actualIdleMin, suggestedMinutes: suggestedIdleMin, reduction: idleReduction },
    loadOverHardMinutes,
    unsuggestedActions: unsuggested,
    daily,
    recent: episodes.slice(-20).reverse().map((e) => ({ at: new Date(e.first).toISOString(), lastAt: new Date(e.last).toISOString(), action: e.action, item: e.item, model: e.model, outcome: e.outcome, actual: e.actual, reason: e.reason })),
    targets: TARGETS,
    activation: {
      days: Math.round(loggedDays * 10) / 10,
      ready: loggedDays >= TARGETS.days && episodes.length >= TARGETS.episodes && matchRate !== null && matchRate >= TARGETS.matchRate && suggestionViolations.length === 0,
      checks: {
        days: loggedDays >= TARGETS.days,
        episodes: episodes.length >= TARGETS.episodes,
        matchRate: matchRate !== null && matchRate >= TARGETS.matchRate,
        violations: suggestionViolations.length === 0,
      },
    },
  };
};

module.exports = { MATCH_WINDOW_MS, TARGETS, SUGGESTIONS_FILE, SAMPLES_FILE, AREAS_FILE, appendLine, readLines, cycleRecord, sampleRecord, actualEvents, episodesOf, matchEpisodes, compare, familyOf };
