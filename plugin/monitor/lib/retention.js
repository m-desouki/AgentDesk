// Retention for the files that only grow. Nothing here runs on a replay instance.
//  - jsonl logs keyed by an "at" timestamp (sched-samples, sched-suggestions): lines older than keepDays are dropped, the rest
//    is rewritten atomically. The windows the scheduler reads are 30 days (learn/index.js SAMPLE_DAYS, service.js comparison
//    max 30, learn history 10), so the default keepDays is 35: learning never loses a line it still reads.
//  - details.json: the explanation of a card that is finished (task Done, decision closed) and older than keepDays moves to
//    an archive file, never deleted. An entry of an open card, or of an id this code does not know as finished, stays.
const fs = require('fs');
const path = require('path');
const { writeTextAtomic, updateJson } = require('./safe-write');

const DAY_MS = 86400000;
const DEFAULT_KEEP_DAYS = 35;
const DETAILS_KEEP_DAYS = 60;

const timeOf = (value) => { const t = Date.parse(value || ''); return Number.isFinite(t) ? t : NaN; };

// Returns the number of lines dropped. A line that is not JSON or has no time is kept (never guess about data we cannot read).
const pruneJsonlByAge = (file, { now = Date.now(), keepDays = DEFAULT_KEEP_DAYS, field = 'at' } = {}) => {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return 0; }
  const cutoff = now - keepDays * DAY_MS;
  const kept = [];
  let dropped = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let at = NaN;
    try { at = timeOf(JSON.parse(line)[field]); } catch { /* keep it */ }
    if (Number.isFinite(at) && at < cutoff) dropped++; else kept.push(line);
  }
  if (!dropped) return 0;
  writeTextAtomic(file, kept.length ? `${kept.join('\n')}\n` : '');
  return dropped;
};

// finished: Map of card id -> the ISO date it was last touched, for finished cards only. Returns the ids moved to archiveFile.
const pruneDetails = (file, archiveFile, finished, { now = Date.now(), keepDays = DETAILS_KEEP_DAYS } = {}) => {
  if (!fs.existsSync(file)) return [];
  const cutoff = now - keepDays * DAY_MS;
  const ids = [];
  updateJson(file, (details) => {
    const moved = Object.entries(details).filter(([id]) => finished.has(id) && timeOf(finished.get(id)) < cutoff);
    if (!moved.length) return;
    // archived first: a crash between the two steps leaves a copy in both places, never none
    fs.mkdirSync(path.dirname(archiveFile), { recursive: true });
    fs.appendFileSync(archiveFile, moved.map(([id, entry]) => `${JSON.stringify({ id, prunedAt: new Date(now).toISOString(), entry })}\n`).join(''));
    for (const [id] of moved) { delete details[id]; ids.push(id); }
  });
  return ids;
};

// The finished cards of a state snapshot, as pruneDetails wants them.
const finishedCards = (state) => {
  const out = new Map();
  for (const t of (state && state.tasks) || []) if (t && t.status === 'Done') out.set(t.id, t.updated_date || t.created_date);
  for (const d of (state && state.decisions) || []) if (d && d.open === false) out.set(d.id, d.date || d.created_date);
  return out;
};

// The ids of cards that are open now (a task not Done, a decision still open): the ones whose explanation must be on the page.
const openCards = (state) => {
  const out = new Set();
  for (const t of (state && state.tasks) || []) if (t && t.id && t.status !== 'Done') out.add(t.id);
  for (const d of (state && state.decisions) || []) if (d && d.id && d.open !== false) out.add(d.id);
  return out;
};

// A card reopened after its explanation moved to the archive: the newest archived copy goes back into details.json (the archive
// keeps its line). Returns the ids restored. An entry already in details.json is never overwritten.
const restoreDetails = (file, archiveFile, open) => {
  let text;
  try { text = fs.readFileSync(archiveFile, 'utf8'); } catch { return []; }
  const latest = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { const row = JSON.parse(line); if (row && open.has(row.id) && row.entry && typeof row.entry === 'object') latest.set(row.id, row.entry); } catch { /* skip a broken line */ }
  }
  if (!latest.size || !fs.existsSync(file)) return [];
  const ids = [];
  updateJson(file, (details) => { for (const [id, entry] of latest) if (!(id in details)) { details[id] = entry; ids.push(id); } });
  return ids;
};

module.exports = { pruneJsonlByAge, pruneDetails, finishedCards, openCards, restoreDetails, DEFAULT_KEEP_DAYS, DETAILS_KEEP_DAYS };
