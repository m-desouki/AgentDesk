// Size limits for the files the learning plumbing writes (plan: scheduler-learning, phase 0). Nothing here is read by
// /api/state; the files live in the state folder next to the other sched-* logs and must never grow without a bound.
const fs = require('fs');
const path = require('path');

// A jsonl file that stays under maxBytes: when it grows past it, only the newest keepLines lines are kept (atomic rewrite).
const appendCapped = (file, obj, { maxBytes = 512 * 1024, keepLines = 2000 } = {}) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(obj)}\n`);
  let size = 0;
  try { size = fs.statSync(file).size; } catch { return false; }
  if (size <= maxBytes) return false;
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${lines.slice(-keepLines).join('\n')}\n`);
  fs.renameSync(tmp, file);
  return true;
};

const dayStamp = (t) => { const d = new Date(t); return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`; };

// One file per day, <prefix>-YYYYMMDD.jsonl. A day's file stops accepting lines at maxBytes (a hard ceiling, not a rotation:
// a runaway cycle cannot fill the disk). Returns true when the line was written.
const appendDaily = (dir, prefix, now, obj, { maxBytes = 4 * 1024 * 1024 } = {}) => {
  const file = path.join(dir, `${prefix}-${dayStamp(now)}.jsonl`);
  let size = 0;
  try { size = fs.statSync(file).size; } catch { /* a new day */ }
  if (size >= maxBytes) return false;
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(obj)}\n`);
  return true;
};

// Deletes <prefix>-YYYYMMDD.jsonl files older than keepDays. Returns the names it removed.
const pruneDaily = (dir, prefix, now, keepDays = 30) => {
  const cutoff = dayStamp(now - keepDays * 86400000);
  const re = new RegExp(`^${prefix}-(\\d{8})\\.jsonl$`);
  const removed = [];
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return removed; }
  for (const name of names) {
    const m = name.match(re);
    if (m && m[1] < cutoff) { try { fs.unlinkSync(path.join(dir, name)); removed.push(name); } catch { /* gone already */ } }
  }
  return removed;
};

module.exports = { appendCapped, appendDaily, pruneDaily, dayStamp };
