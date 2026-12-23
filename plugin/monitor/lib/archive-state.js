// Keeps the state folder from growing for ever. Everything old is MOVED into the project's archive folder (or compressed in
// place); nothing is deleted. Run by the server at start and every 6 hours.
//   checks.json        gate records finished 30+ days ago, for ids that are no longer live tasks  -> checks-before-<date>.json
//   user-actions.json  cards closed 30+ days ago                                                    -> user-actions-before-<date>.json
//   logs/<ID>.log      gate logs untouched for 14+ days                                             -> logs/<ID>.log.gz
// (requests.jsonl: lib/requests.js; agents.json: lib/archive-agents.js; feed.jsonl: lib/archive-feed.js)
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { oldFilesIn } = require('./own-folder');
const { updateJson, writeJsonAtomic } = require('./safe-write');
const { readStateJson } = require('./state-file');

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
    try { previous = readStateJson(archive); } catch (e) {
      if (e instanceof SyntaxError) fs.renameSync(archive, `${archive}.corrupt-${Date.now()}`); // moved aside whole: it holds earlier entries
      else if (e.code !== 'ENOENT') throw e; // ENOENT: the first archive of the day
    }
    if (!previous || typeof previous !== 'object' || Array.isArray(previous)) previous = {};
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

// Old gate logs are gzipped beside themselves (about a tenth of the size). The daemon logs are left to `start`. A gate's log is known by the
// line it starts with (verify.js): the folder may hold a project's own logs too, when "stateDir" is a folder of its sources.
const GATE_LOG_START = 'gate lane: ';
const compressOldLogs = (stateDir, { root, now } = {}) => {
  let compressed = 0;
  for (const { name, file } of oldFilesIn(path.join(stateDir, 'logs'), { stateDir, root }, { fits: /^[A-Za-z0-9][\w.-]*\.log$/, olderThanMs: LOG_COMPRESS_AFTER_MS, now })) {
    if (DAEMON_LOGS.has(name)) continue;
    const tmp = `${file}.gz.tmp`;
    try {
      const text = fs.readFileSync(file);
      if (!text.subarray(0, GATE_LOG_START.length).equals(Buffer.from(GATE_LOG_START))) continue;
      fs.rmSync(tmp, { force: true });
      fs.writeFileSync(tmp, zlib.gzipSync(text), { flag: 'wx' });
      fs.renameSync(tmp, `${file}.gz`);
      fs.unlinkSync(file); // only after the compressed copy is in place
      compressed++;
    } catch { /* a log that cannot be read is left as it is */ }
  }
  return compressed;
};

module.exports = { archiveOldChecks, archiveDoneUserActions, compressOldLogs };
