// Retention for the files that only grow. Nothing here runs on a replay instance.
//  - details.json: the explanation of a card that is finished (task Done, decision closed) and older than keepDays moves to
//    an archive file, never deleted. An entry of an open card, or of an id this code does not know as finished, stays.
const fs = require('fs');
const path = require('path');
const { updateJson } = require('./safe-write');
const { appendStateText, readStateTextOr } = require('./state-file');

const DAY_MS = 86400000;
const DETAILS_KEEP_DAYS = 60;

const timeOf = (value) => { const t = Date.parse(value || ''); return Number.isFinite(t) ? t : NaN; };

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
    appendStateText(archiveFile, moved.map(([id, entry]) => `${JSON.stringify({ id, prunedAt: new Date(now).toISOString(), entry })}\n`).join(''));
    for (const [id] of moved) { delete details[id]; ids.push(id); }
  });
  return ids;
};

// The finished cards of a state snapshot, as pruneDetails wants them. closedAt(id): when a decision was closed (ms), NaN when not
// known; its own date is the day it was made, which would archive a long-open one the day it closes.
const finishedCards = (state, closedAt = () => NaN) => {
  const out = new Map();
  for (const t of (state && state.tasks) || []) if (t && t.status === 'Done') out.set(t.id, t.updated_date || t.created_date);
  for (const d of (state && state.decisions) || []) if (d && d.open === false) {
    const closed = closedAt(d.id);
    const made = d.date || d.created_date;
    out.set(d.id, Number.isFinite(closed) && !(closed < timeOf(made)) ? new Date(closed).toISOString() : made);
  }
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
  const text = readStateTextOr(archiveFile, '');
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

module.exports = { pruneDetails, finishedCards, openCards, restoreDetails, DETAILS_KEEP_DAYS };
