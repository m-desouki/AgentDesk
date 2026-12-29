// Which request ids the monitor server wrote itself, kept on disk across restarts: <state>/run/issued-requests.json =
// { version: 1, requests: { <id>: { type, target, choice, note, comment? } } }. No dependencies.
//
// The watcher shows a requests.jsonl line as the owner's click only when the server vouches for its id (/api/requests/issued).
// Before 0.2.1 the server vouched, at every start, for every id already in the file, so a line appended while it was down
// became a "real" click at the next start. Now a start vouches only for the ids in this ledger. The first start without a
// ledger (an older version's state) still adopts the whole file, once, and writes the ledger from it.
const fs = require('fs');
const path = require('path');
const { writeJsonAtomic } = require('./safe-write');
const { isRefused, readStateJson, sayRefused } = require('./state-file');

const VERSION = 1;
const ledgerFile = (stateDir) => path.join(stateDir, 'run', 'issued-requests.json');

// What the server recorded for a request: the fields the watcher prints and compares.
const issuedCopy = (row) => ({ type: String(row.type || ''), target: String(row.target || ''), choice: row.choice ?? null, note: String(row.note || ''), ...(row.comment ? { comment: String(row.comment) } : {}) });

const prevLedgerFile = (stateDir) => `${ledgerFile(stateDir)}.prev`;

// The requests of one ledger file; null when it is not there; {} when it is refused (nothing is vouched for) or undefined when damaged.
const readOne = (file) => {
  try {
    const value = readStateJson(file);
    return value && value.version === VERSION && value.requests && typeof value.requests === 'object' && !Array.isArray(value.requests) ? value.requests : undefined;
  } catch (e) {
    if (isRefused(e)) { sayRefused(e); return {}; }
    return e.code === 'ENOENT' ? null : undefined;
  }
};

// null when there never was a ledger (first start after an upgrade: then the file is adopted as before). A damaged one gives its last
// good copy, and {} without one: damage never turns the lines of requests.jsonl into the owner's clicks.
const readLedger = (stateDir) => {
  const main = readOne(ledgerFile(stateDir));
  if (main) return main;
  const previous = readOne(prevLedgerFile(stateDir));
  if (previous) return previous;
  return main === null && previous === null ? null : {};
};

// The issued map for a server start. rows = the requests.jsonl rows, oldest first. Only ids still in the file are kept, so the
// ledger never outgrows the live file (old lines go to the archive). isUnread: the file was refused, so rows says nothing and every id of
// the ledger is kept. { issued: Map, adoptedAll, unvouched: [ids] }
const loadIssued = (stateDir, rows, { isUnread = false } = {}) => {
  const ledger = readLedger(stateDir);
  if (isUnread) return { issued: new Map(Object.entries(ledger || {})), adoptedAll: false, unvouched: [] };
  const issued = new Map();
  const unvouched = [];
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !row.type || issued.has(row.id)) continue;
    if (!ledger) issued.set(row.id, issuedCopy(row)); // first line of each id, as before 0.2.1
    else if (ledger[row.id]) issued.set(row.id, ledger[row.id]);
    else if (!unvouched.includes(row.id)) unvouched.push(row.id);
  }
  return { issued, adoptedAll: !ledger, unvouched };
};

// While the server runs: drops the ids whose lines are no longer in requests.jsonl (closed requests moved to the archive), so the
// map and its file do not grow for as long as the server runs. rows = the requests.jsonl rows. Returns how many ids went.
const pruneIssued = (issued, rows) => {
  const live = new Set(rows.map((row) => row && row.id));
  let dropped = 0;
  for (const id of [...issued.keys()]) if (!live.has(id)) { issued.delete(id); dropped++; }
  return dropped;
};

const saveLedger = (stateDir, issued) => {
  fs.mkdirSync(path.dirname(ledgerFile(stateDir)), { recursive: true });
  const value = { version: VERSION, requests: Object.fromEntries(issued) };
  writeJsonAtomic(ledgerFile(stateDir), value);
  try { writeJsonAtomic(prevLedgerFile(stateDir), value); } catch { /* the copy is a spare: the ledger itself is written */ }
};

module.exports = { ledgerFile, issuedCopy, readLedger, loadIssued, pruneIssued, saveLedger };
