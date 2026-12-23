// Keeps state/feed.jsonl short: entries older than 3 days, or beyond the newest 200, move into
// monitor/archive/feed-<YYYY-MM>.jsonl (one file per month of the entry's own date). Nothing is deleted.
// feed.js posts through postFeedEntry, so the append and the trim share one lock and no post is lost
// while the live file is rewritten. The server notices the replaced file and reads it again.
//   node monitor/lib/archive-feed.js        run once, prints the counts
const fs = require('fs');
const path = require('path');
const { appendLine, writeTextAtomic } = require('./safe-write');
const { withFileLock } = require('./file-lock');
const { appendStateText, checkWritable, readStateText } = require('./state-file');

const { loadConfig } = require('./config');

// A replay instance (MONITOR_STATE_DIR) keeps its feed, and what it archives, inside its own folder.
const REPLAY_DIR = process.env.MONITOR_STATE_DIR ? path.resolve(process.env.MONITOR_STATE_DIR) : '';
const FEED_FILE = path.join(REPLAY_DIR || loadConfig().stateDir, 'feed.jsonl');
const ARCHIVE_DIR = REPLAY_DIR ? path.join(REPLAY_DIR, 'archive') : loadConfig().archiveDir;
const LOCK_FILE = `${FEED_FILE}.lock`;
const KEEP_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_LIVE_ENTRIES = 200;
const MIN_LIVE_ENTRIES = 50; // after a quiet week the tab still shows the latest news
const UNDATED_ARCHIVE_NAME = 'feed-undated.jsonl';

const withFeedLock = (work) => {
  fs.mkdirSync(path.dirname(LOCK_FILE), { recursive: true });
  return withFileLock(LOCK_FILE, work, { what: FEED_FILE });
};

const readLiveLines = () => {
  let text;
  try { text = readStateText(FEED_FILE); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  return text.split('\n').filter((line) => line.trim());
};

const postedAtMs = (line) => {
  try { return Date.parse(JSON.parse(line).at) || 0; } catch { return 0; }
};

const archiveNameFor = (line) => {
  const at = postedAtMs(line);
  return at ? `feed-${new Date(at).toISOString().slice(0, 7)}.jsonl` : UNDATED_ARCHIVE_NAME;
};

// The lines are in posting order (oldest first), so the live part is always a tail of the file.
const countLinesToArchive = (lines, now) => {
  const overCap = Math.max(0, lines.length - MAX_LIVE_ENTRIES);
  let expired = 0;
  while (expired < lines.length && now - postedAtMs(lines[expired]) > KEEP_AGE_MS) expired++;
  const mostAllowed = Math.max(0, lines.length - MIN_LIVE_ENTRIES);
  return Math.max(overCap, Math.min(expired, mostAllowed));
};

const archiveOldLinesLocked = (now) => {
  const lines = readLiveLines();
  const archivedCount = countLinesToArchive(lines, now);
  if (!archivedCount) return { archived: 0, live: lines.length, files: [] };
  const linesByArchive = new Map();
  for (const line of lines.slice(0, archivedCount)) {
    const name = archiveNameFor(line);
    linesByArchive.set(name, [...(linesByArchive.get(name) || []), line]);
  }
  fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
  // The archive is written (and fsynced) before the live file loses the lines.
  for (const name of linesByArchive.keys()) checkWritable(path.join(ARCHIVE_DIR, name)); // all of them, or none is added to
  for (const [name, archiveLines] of linesByArchive) appendStateText(path.join(ARCHIVE_DIR, name), `${archiveLines.join('\n')}\n`, { sync: true });
  const liveLines = lines.slice(archivedCount);
  writeTextAtomic(FEED_FILE, liveLines.length ? `${liveLines.join('\n')}\n` : '');
  return { archived: archivedCount, live: liveLines.length, files: [...linesByArchive.keys()] };
};

const archiveOldFeed = (now = Date.now()) => withFeedLock(() => archiveOldLinesLocked(now));

// Appends one entry. The post itself must succeed or throw; a failed trim only warns, because the entry is already saved.
const postFeedEntry = (entry) => withFeedLock(() => {
  appendLine(FEED_FILE, entry);
  try { archiveOldLinesLocked(Date.now()); }
  catch (e) { console.error(`feed: archive skipped (${e.message})`); }
});

module.exports = { postFeedEntry, archiveOldFeed };

if (require.main === module) {
  const result = archiveOldFeed();
  console.log(`archive-feed: archived ${result.archived}, live ${result.live}${result.files.length ? ` -> archive/${result.files.join(', ')}` : ''}`);
}
