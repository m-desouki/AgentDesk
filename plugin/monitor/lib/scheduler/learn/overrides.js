// Why the coordinator did not follow a suggestion (plan: scheduler-learning, 3.4). One line per override in
// sched-overrides.jsonl, written by `sched-why.js` (or the monitor_sched_why tool).
//   owner   the owner asked for it            rule    a missing rule            unseen  information the scheduler cannot see
//   order   the scheduler ranked wrongly      model   the wrong model was suggested
// Only `order` (and `model`, for the fallback factor) will train weights; the others are kept as reasons.
const fs = require('fs');
const path = require('path');
const { appendCapped } = require('./rotate');

const OVERRIDES_FILE = 'sched-overrides.jsonl';
const CODES = ['owner', 'rule', 'unseen', 'order', 'model'];
const ITEM = /^(TASK-\d+|MAIN|DEPLOY)$/;
const MAX_NOTE = 200;
const TAIL_BYTES = 256 * 1024;

// The last suggestions that named this item, from the tail of the suggestions log (best effort: what the scheduler said then).
const lastSuggestionFor = (stateDir, item) => {
  const file = path.join(stateDir, 'sched-suggestions.jsonl');
  let text = '';
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, TAIL_BYTES);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      text = buf.toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch { return null; }
  const lines = text.split('\n').filter(Boolean).reverse();
  for (const line of lines) {
    let c; try { c = JSON.parse(line); } catch { continue; }
    const s = (c.suggestions || []).find((x) => x.item === item);
    if (s) return { at: c.at, action: s.action, model: s.model || null, rank: s.rank };
  }
  return null;
};

// Validates and appends. Throws an Error with a plain message on bad input (the CLI prints it).
const recordOverride = (stateDir, { item, code, note = '', now = Date.now() } = {}) => {
  const id = String(item || '').toUpperCase();
  if (!ITEM.test(id)) throw new Error(`invalid item ${JSON.stringify(item || '')} (TASK-n, MAIN or DEPLOY)`);
  if (!CODES.includes(code)) throw new Error(`invalid reason ${JSON.stringify(code || '')} (one of ${CODES.join(', ')})`);
  const clean = String(note || '').replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE);
  const suggested = lastSuggestionFor(stateDir, id);
  const row = { at: new Date(now).toISOString(), item: id, code, ...(clean ? { note: clean } : {}), suggested };
  appendCapped(path.join(stateDir, OVERRIDES_FILE), row, { maxBytes: 256 * 1024, keepLines: 1500 });
  return row;
};

const readOverrides = (stateDir, sinceMs = 0) => {
  let text = '';
  try { text = fs.readFileSync(path.join(stateDir, OVERRIDES_FILE), 'utf8'); } catch { return []; }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { const o = JSON.parse(line); if (CODES.includes(o.code) && (Date.parse(o.at) || 0) >= sinceMs) out.push(o); } catch { /* broken line */ }
  }
  return out;
};

const tally = (rows) => Object.fromEntries(CODES.map((c) => [c, rows.filter((r) => r.code === c).length]));

module.exports = { OVERRIDES_FILE, CODES, recordOverride, readOverrides, tally, lastSuggestionFor };
