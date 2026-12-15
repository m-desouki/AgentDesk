// Keeps the state folder from growing for ever. Everything old is MOVED into the project's archive folder (or compressed in
// place); nothing is deleted. Run by the server at start and every 6 hours.
//   checks.json        gate records finished 30+ days ago, for ids that are no longer live tasks  -> checks-before-<date>.json
//   user-actions.json  cards closed 30+ days ago                                                    -> user-actions-before-<date>.json
//   logs/<ID>.log      gate logs untouched for 14+ days                                             -> logs/<ID>.log.gz
// (requests.jsonl: lib/requests.js; agents.json: lib/archive-agents.js; feed.jsonl: lib/archive-feed.js)
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { updateJson, writeJsonAtomic } = require('./safe-write');

const DAY_MS = 24 * 3600 * 1000;
const CHECK_KEEP_MS = 30 * DAY_MS;
const USER_ACTION_KEEP_MS = 30 * DAY_MS;
const LOG_COMPRESS_AFTER_MS = 14 * DAY_MS;
const DAEMON_LOGS = new Set(['server.log', 'janitor-watch.log', 'hooks.log']);

const stampOf = (now) => new Date(now).toISOString().slice(0, 10).replace(/-/g, '');

// Moves the entries pick(entry, key) selects out of a keyed JSON file into <archiveDir>/<name>-before-<date>.json.
const archiveEntries = (file, archiveDir, name, pick, now) => {
  if (!fs.existsSync(file)) return 0;
  let moved = 0;
  updateJson(file, (entries) => {
    const old = Object.fromEntries(Object.entries(entries).filter(([key, entry]) => entry && typeof entry === 'object' && pick(entry, key)));
    moved = Object.keys(old).length;
    if (!moved) return undefined;
    fs.mkdirSync(archiveDir, { recursive: true });
    const archive = path.join(archiveDir, `${name}-before-${stampOf(now)}.json`);
    let previous = {};
    try { previous = JSON.parse(fs.readFileSync(archive, 'utf8')); } catch { /* first archive of the day */ }
    writeJsonAtomic(archive, { ...previous, ...old }); // written before the live file loses the entries
    for (const key of Object.keys(old)) delete entries[key];
    return entries;
  });
  return moved;
};

// keepIds: ids whose record the page still shows (live tasks, MAIN). A running record is never moved.
const archiveOldChecks = (stateDir, archiveDir, keepIds, now = Date.now()) => archiveEntries(path.join(stateDir, 'checks.json'), archiveDir, 'checks',
  (check, id) => !keepIds.has(id) && check.result !== 'running' && now - (Date.parse(check.finishedAt || check.startedAt || '') || now) > CHECK_KEEP_MS, now);

const archiveDoneUserActions = (stateDir, archiveDir, now = Date.now()) => archiveEntries(path.join(stateDir, 'user-actions.json'), archiveDir, 'user-actions',
  (action) => (action.status === 'done' || action.status === 'skipped') && now - (Date.parse(action.doneAt || action.createdAt || '') || now) > USER_ACTION_KEEP_MS, now);

// Old gate logs are gzipped beside themselves (about a tenth of the size). The daemon logs are left to `agentdesk start`.
const compressOldLogs = (logsDir, now = Date.now()) => {
  let names = [];
  try { names = fs.readdirSync(logsDir); } catch { return 0; }
  let compressed = 0;
  for (const name of names) {
    if (!name.endsWith('.log') || DAEMON_LOGS.has(name)) continue;
    const file = path.join(logsDir, name);
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || now - stat.mtimeMs < LOG_COMPRESS_AFTER_MS) continue;
      const tmp = `${file}.gz.tmp`;
      fs.writeFileSync(tmp, zlib.gzipSync(fs.readFileSync(file)));
      fs.renameSync(tmp, `${file}.gz`);
      fs.unlinkSync(file); // only after the compressed copy is in place
      compressed++;
    } catch { /* a log that cannot be read is left as it is */ }
  }
  return compressed;
};

module.exports = { archiveOldChecks, archiveDoneUserActions, compressOldLogs };
