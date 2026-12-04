// The learned-values store (plan: scheduler-learning, sections 5 and 9): the file, the modes, and the manual controls
// (freeze, drift acknowledgement, reset). The values themselves come from learn/index.js.
//   shadow  collect the data; suggestions use the priors (default)
//   on      suggestions use the learned values (the owner's click sets it in monitor.json)
//   frozen  suggestions use the priors; data keeps being collected
//   off     nothing is collected or computed
const fs = require('fs');
const path = require('path');
const { writeJsonAtomic } = require('../../safe-write');

const MODES = ['shadow', 'on', 'frozen', 'off'];
const DEFAULT_MODE = 'shadow';
const STORE_FILE = 'sched-learned.json';
// The only top-level groups the store may hold. Constraints (loads, gate counts, merge rules, the Fable classes) are not
// here and cannot be added: unknown keys are dropped when the file is read.
const ALLOWED_GROUPS = ['durations', 'impact', 'success', 'weights', 'tod'];

const isMode = (m) => MODES.includes(m);
const collecting = (mode) => mode !== 'off';
// Do suggestions read learned values? Only in `on`, and only when the store holds any (none in phase 0).
const usesLearned = (mode, store) => mode === 'on' && ALLOWED_GROUPS.some((g) => store && store[g] && Object.keys(store[g]).length > 0);

// Besides the learned groups: learnedAt (the last learning run), control ({ frozen, acked, resetAt }: the freeze, the drift
// acknowledgements and the last reset), anchors (the weekly-cap anchor per parameter) and meta (counts for the page).
const META_KEYS = ['control', 'anchors', 'meta'];
const emptyStore = () => ({ version: 1, updatedAt: null, shadowStartedAt: null, learnedAt: null, durations: {}, impact: {}, success: {}, weights: {}, tod: {}, control: {}, anchors: {}, meta: {} });
const sanitize = (raw) => {
  const out = emptyStore();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  out.updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : null;
  out.shadowStartedAt = typeof raw.shadowStartedAt === 'string' ? raw.shadowStartedAt : null;
  out.learnedAt = typeof raw.learnedAt === 'string' ? raw.learnedAt : null;
  for (const g of [...ALLOWED_GROUPS, ...META_KEYS]) if (raw[g] && typeof raw[g] === 'object' && !Array.isArray(raw[g])) out[g] = raw[g];
  return out;
};
const readStore = (stateDir) => {
  try { return sanitize(JSON.parse(fs.readFileSync(path.join(stateDir, STORE_FILE), 'utf8'))); } catch { return emptyStore(); }
};
const writeStore = (stateDir, store, now = Date.now()) => writeJsonAtomic(path.join(stateDir, STORE_FILE), { ...sanitize(store), updatedAt: new Date(now).toISOString() });

// Shadow -> ready for activation: at least shadowHours (scheduler.learning.shadowHours, default 24) since collection started,
// and no constraint violation in the suggestions. "Ready" only says the owner may be asked: switching to `on` is the owner's click.
const readiness = ({ shadowStartedAt, now = Date.now(), shadowHours = 24, violations = 0 } = {}) => {
  const hours = shadowStartedAt ? Math.max(0, (now - Date.parse(shadowStartedAt)) / 3600000) : 0;
  const hoursOk = hours >= shadowHours;
  return { hours: Math.round(hours * 10) / 10, shadowHours, ready: hoursOk && violations === 0, checks: { hours: hoursOk, violations: violations === 0 }, needsOwnerClick: true };
};
// Load-impact confidence (plan 3.2): low until 3 days and 60 samples of the activity exist, so 24 h of samples stays `low`
// and the estimate stays pulled to its prior (the solver uses the upper estimate).
const loadConfidence = ({ samples = 0, days = 0 } = {}) => (days >= 3 && samples >= 60 ? 'medium' : 'low');

// ---- manual controls (sched-learn.js) ----
const update = (stateDir, fn, now = Date.now()) => { const s = readStore(stateDir); const next = fn(s) || s; writeStore(stateDir, next, now); return next; };
// A freeze in the store wins over the configured mode (suggestions use the fixed values); learning keeps collecting.
const freeze = (stateDir, reason = 'manual', now = Date.now()) => update(stateDir, (s) => ({ ...s, control: { ...s.control, frozen: { at: new Date(now).toISOString(), reason: String(reason).slice(0, 200) } } }), now);
const unfreeze = (stateDir, now = Date.now()) => update(stateDir, (s) => { const { frozen, ...control } = s.control || {}; return { ...s, control }; }, now);
// The coordinator accepts a drifted parameter: its drift is not flagged again for 7 days (learn/guards.js ACK_DAYS).
const acknowledge = (stateDir, param, now = Date.now()) => update(stateDir, (s) => ({ ...s, control: { ...s.control, acked: { ...((s.control && s.control.acked) || {}), [param]: new Date(now).toISOString() } } }), now);
// Back to the priors: the current file is archived as sched-learned-<date>[-n].json, then every learned value (or only the
// one parameter "group.key") and its weekly anchor is dropped, so the next learning run starts again from the prior.
const archiveName = (stateDir, now) => {
  const d = new Date(now);
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  for (let i = 0; ; i++) { const name = `sched-learned-${stamp}${i ? `-${i}` : ''}.json`; if (!fs.existsSync(path.join(stateDir, name))) return name; }
};
const reset = (stateDir, param = '', now = Date.now()) => {
  if (param) {
    const [group, ...rest] = String(param).split('.');
    if (!ALLOWED_GROUPS.includes(group) || !rest.join('.')) throw new Error(`unknown parameter "${param}" (use group.key, e.g. durations.build|opus)`);
  }
  const file = path.join(stateDir, STORE_FILE);
  let archived = null;
  if (fs.existsSync(file)) { archived = archiveName(stateDir, now); fs.copyFileSync(file, path.join(stateDir, archived)); }
  update(stateDir, (s) => {
    if (param) {
      const [group, ...rest] = String(param).split('.');
      const { [rest.join('.')]: _gone, ...keep } = s[group] || {};
      const { [param]: _anchor, ...anchors } = s.anchors || {};
      return { ...s, [group]: keep, anchors };
    }
    return { ...emptyStore(), shadowStartedAt: s.shadowStartedAt, control: { ...(s.control || {}), resetAt: new Date(now).toISOString() } };
  }, now);
  return archived;
};

module.exports = { freeze, unfreeze, acknowledge, reset, META_KEYS, readiness, loadConfidence, MODES, DEFAULT_MODE, STORE_FILE, ALLOWED_GROUPS, isMode, collecting, usesLearned, emptyStore, sanitize, readStore, writeStore };
