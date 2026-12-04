// The ignore list: samples the owner decided must not teach the scheduler (a false alarm, a broken day). One small JSON file in
// the state dir, sched-ignore.json, edited with `sched-learn.js --ignore / --unignore`:
//   { "ids": ["TASK-12", "exec-task-12-ab12cd"], "ranges": [{ "from": "2026-11-28T00:00:00Z", "to": "2026-11-29T00:00:00Z", "why": "..." }] }
// An id matches a task (its duration records and its outcome) or an agent (its duration record). A range matches every record
// whose time (`at`; for an outcome, when its build started) lies in [from, to], load samples included.
// The file never holds learned values; it only removes inputs, so it cannot open any hard limit.
const fs = require('fs');
const path = require('path');
const { writeJsonAtomic } = require('../../safe-write');
const { withFileLock } = require('../../file-lock');

const IGNORE_FILE = 'sched-ignore.json';
const ms = (iso) => Date.parse(String(iso || '')) || 0;
const normId = (v) => String(v || '').trim();

const emptyIgnore = () => ({ ids: [], ranges: [] });
const sanitizeIgnore = (raw) => {
  const out = emptyIgnore();
  if (!raw || typeof raw !== 'object') return out;
  if (Array.isArray(raw.ids)) out.ids = [...new Set(raw.ids.map(normId).filter(Boolean))];
  if (Array.isArray(raw.ranges)) {
    out.ranges = raw.ranges
      .filter((r) => r && ms(r.from) && ms(r.to) && ms(r.from) <= ms(r.to))
      .map((r) => ({ from: new Date(ms(r.from)).toISOString(), to: new Date(ms(r.to)).toISOString(), ...(r.why ? { why: String(r.why).slice(0, 200) } : {}) }));
  }
  return out;
};
const readIgnore = (stateDir) => {
  try { return sanitizeIgnore(JSON.parse(fs.readFileSync(path.join(stateDir, IGNORE_FILE), 'utf8'))); } catch { return emptyIgnore(); }
};
// For a change: a file that exists but is not valid JSON stops the change (rewriting it would silently drop the owner's list).
const readIgnoreStrict = (stateDir) => {
  const file = path.join(stateDir, IGNORE_FILE);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return emptyIgnore(); throw e; }
  try { return sanitizeIgnore(JSON.parse(text)); } catch { throw new Error(`${IGNORE_FILE} is not valid JSON; fix or remove it first (nothing was changed)`); }
};
const writeIgnore = (stateDir, list) => writeJsonAtomic(path.join(stateDir, IGNORE_FILE), sanitizeIgnore(list));

const inRange = (list, at) => { const t = ms(at); return t > 0 && list.ranges.some((r) => t >= ms(r.from) && t <= ms(r.to)); };
// A record: { id?, task?, at } (a duration record, a load sample) or an outcome ({ task, builder: { id, startedAt } }).
const isIgnored = (list, rec) => {
  if (!rec || (!list.ids.length && !list.ranges.length)) return false;
  const ids = new Set(list.ids.map((i) => i.toUpperCase()));
  const keys = [rec.id, rec.task, rec.builder && rec.builder.id].map(normId).filter(Boolean).map((k) => k.toUpperCase());
  if (keys.some((k) => ids.has(k))) return true;
  return inRange(list, rec.at || (rec.builder && rec.builder.startedAt));
};
const applyIgnore = (list, records) => (list.ids.length || list.ranges.length ? records.filter((r) => !isIgnored(list, r)) : records);

// "TASK-12", an agent id, or "<from>..<to>" (ISO times or dates; a bare date as `to` means the end of that day).
const parseTarget = (text, why = '') => {
  const t = normId(text);
  if (!t) throw new Error('name an id or a range (from..to)');
  if (!t.includes('..')) return { id: t };
  const [a, b] = t.split('..');
  const from = ms(a);
  let to = ms(b);
  if (/^\d{4}-\d{2}-\d{2}$/.test(normId(b))) to += 86400000 - 1;
  if (!from || !to || from > to) throw new Error(`bad range "${t}" (use 2026-11-28..2026-11-29 or full ISO times)`);
  return { range: { from: new Date(from).toISOString(), to: new Date(to).toISOString(), ...(why ? { why } : {}) } };
};
const change = (stateDir, edit) => withFileLock(path.join(stateDir, `${IGNORE_FILE}.lock`), () => {
  const list = readIgnoreStrict(stateDir);
  edit(list);
  writeIgnore(stateDir, list);
  return readIgnore(stateDir);
});
const addIgnore = (stateDir, text, why = '') => {
  const target = parseTarget(text, why);
  return change(stateDir, (list) => { if (target.id) list.ids.push(target.id); else list.ranges.push(target.range); });
};
const removeIgnore = (stateDir, text) => {
  const target = parseTarget(text);
  return change(stateDir, (list) => {
    if (target.id) list.ids = list.ids.filter((i) => i.toUpperCase() !== target.id.toUpperCase());
    else list.ranges = list.ranges.filter((r) => !(r.from === target.range.from && r.to === target.range.to));
  });
};

module.exports = { IGNORE_FILE, emptyIgnore, sanitizeIgnore, readIgnore, writeIgnore, isIgnored, applyIgnore, parseTarget, addIgnore, removeIgnore };
