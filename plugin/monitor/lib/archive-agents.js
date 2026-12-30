// Keeps state/agents.json small: finished ("done") agents not updated for 24h move into
// state/archive/agents-before-<YYYYMMDD>.json, and so do failed / stopped rows and "working" rows nobody updated for 7 days
// (a lost stop event): by then the janitor ignores them too. A done row the coordinator marked as waiting on another task
// (waitingOn TASK-n) keeps the 7-day rule, counted from when that was said (waitingAt), so a wait that lasts overnight keeps
// its hourglass. It does not look whether that task is still open, so such a row may stay up to a week after it is Done (a little
// growth of agents.json, nothing shown: the page drops a wait on a Done task). Nothing is deleted.
// The folder is <stateDir>/archive on purpose, not the project's archiveDir: the page counts the archived agents from there,
// and existing projects already have their archives in it.
// agent.js keeps writing to the same live file; both sides take the same lock (updateJson).
//   node monitor/lib/archive-agents.js        run once, prints the counts
const fs = require('fs');
const path = require('path');
const { updateJson, writeJsonAtomic } = require('./safe-write');
const { readStateJsonOr, readStateText } = require('./state-file');
const { countAgentRows } = require('./project-totals');

const STATE = require('./config').loadConfig().stateDir;
const FILE = path.join(STATE, 'agents.json');
const ARCHIVE_DIR = path.join(STATE, 'archive');
const KEEP_MS = 24 * 60 * 60 * 1000;
const KEEP_UNFINISHED_MS = 7 * KEEP_MS;

const archiveAgents = (now = Date.now()) => {
  let moved = 0;
  let kept = 0;
  let file = '';
  let movedAside = ''; // where a corrupt day archive was moved aside
  if (!fs.existsSync(FILE)) return { moved, kept, file };
  updateJson(FILE, (agents) => {
    const old = {};
    for (const [id, a] of Object.entries(agents)) {
      if (!a || typeof a !== 'object') continue;
      const waits = /^TASK-\d+(?:\.\d+)*$/i.test(String(a.waitingOn || '').trim());
      const at = Math.max(Date.parse(a.updatedAt || a.startedAt || 0) || 0, waits ? Date.parse(a.waitingAt || 0) || 0 : 0);
      if (now - at > (a.status === 'done' && !waits ? KEEP_MS : KEEP_UNFINISHED_MS)) old[id] = a;
    }
    moved = Object.keys(old).length;
    kept = Object.keys(agents).length - moved;
    if (!moved) return undefined;
    const d = new Date(now);
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    file = path.join(ARCHIVE_DIR, `agents-before-${stamp}.json`);
    fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
    let prev = {};
    let text = null;
    try { text = readStateText(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    try { if (text !== null) prev = JSON.parse(text); } catch {
      // a day archive that does not parse is moved aside whole (never overwritten: it holds earlier rows) and a new one starts
      movedAside = `${file}.corrupt-${Date.now()}`;
      fs.renameSync(file, movedAside);
    }
    if (!prev || typeof prev !== 'object' || Array.isArray(prev)) prev = {};
    // The archive is written (and fsynced) before the live file loses the entries.
    writeJsonAtomic(file, { ...prev, ...old });
    for (const id of Object.keys(old)) delete agents[id];
    return agents;
  });
  return { moved, kept, file, ...(movedAside ? { corrupt: movedAside } : {}) };
};

// The rows of every day archive in one read: { rows: all of them (the Archive popup), agents: those that are agents, not job rows
// (the «Whole project» panel, lib/project-totals.js) }. The server calls it once per archive run, never per state build.
const archivedCounts = () => {
  const counts = { rows: 0, agents: 0 };
  try {
    for (const f of fs.readdirSync(ARCHIVE_DIR)) {
      if (!/^agents-before-\d{8}\.json$/.test(f)) continue;
      try {
        const rows = readStateJsonOr(path.join(ARCHIVE_DIR, f), {});
        counts.rows += Object.keys(rows).length;
        counts.agents += countAgentRows(rows);
      } catch {}
    }
  } catch {}
  return counts;
};
const archivedCount = () => archivedCounts().rows;

// The rows of the day archives, with what their readers need. A file is read again only when it changed.
const RECENT_FILES = 14;
const readRows = new Map(); // file -> { stamp, rows }
const dayNames = () => {
  try { return fs.readdirSync(ARCHIVE_DIR).filter((name) => /^agents-before-\d{8}\.json$/.test(name)).sort(); } catch { return []; } // nothing archived yet
};
const rowsOfDay = (name) => {
  try {
    const file = path.join(ARCHIVE_DIR, name);
    const { mtimeMs, size } = fs.statSync(file);
    const stamp = `${mtimeMs} ${size}`;
    if (readRows.get(name)?.stamp !== stamp) {
      const rows = Object.values(readStateJsonOr(file, {})).filter((row) => row && typeof row === 'object')
        .map(({ id, role, kind, task, alsoTasks, sideOf, credit, status, notStarted, startedAt, endedAt, updatedAt, model, verdict, verdictAt, resumedAt, mainMergeOnly }) => ({ id, role, kind, task, alsoTasks, sideOf, credit, status, notStarted, startedAt, endedAt, updatedAt, model, verdict, verdictAt, resumedAt, ...(mainMergeOnly ? { mainMergeOnly } : {}) }));
      readRows.set(name, { stamp, rows });
    }
    return readRows.get(name).rows;
  } catch { return []; } // moved aside in between
};

// Every archived row: for «Remaining», which must not forget that work on a task was begun because a day has passed.
const archivedRows = () => {
  const names = dayNames();
  for (const name of readRows.keys()) if (!names.includes(name)) readRows.delete(name);
  return names.flatMap(rowsOfDay);
};

// The rows of the last day archives, as the page's workers name their fields: for the count of the last tasks started (scheduler/credit-share.js),
// which must not forget a task because a day has passed.
const recentlyArchived = () => dayNames().slice(-RECENT_FILES).flatMap(rowsOfDay).filter((row) => row.role === 'executor')
  .map(({ id, role, kind, task, alsoTasks, sideOf, credit, startedAt }) => ({ name: id, role, kind, taskId: task, alsoTasks, sideOf, credit: credit === true, startedAt }));

// The rows of the last day archives as they were in agents.json (the fields above): for the auto gate (lib/auto-gate.js), whose rule
// "every review since the last build said pass" must still see a review with `changes` once its row is archived (TASK-644).
const recentRows = () => dayNames().slice(-RECENT_FILES).flatMap(rowsOfDay);

module.exports = { archiveAgents, archivedCount, archivedCounts, archivedRows, recentlyArchived, recentRows };

if (require.main === module) {
  const r = archiveAgents();
  console.log(`archive-agents: moved ${r.moved}, kept ${r.kept}${r.file ? ` -> ${r.file}` : ''}${r.corrupt ? ` (the old archive did not parse: kept as ${r.corrupt})` : ''}`);
}
