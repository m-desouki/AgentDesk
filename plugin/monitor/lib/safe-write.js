// Safe writes for monitor state files shared by many writers. No dependencies.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { withFileLock, BUSY_WAIT_MS } = require('./file-lock');
const { shownPath } = require('./cli-command');
const { appendStateText, checkWritable, fitsState, openStateFile, readStateJson, readStateText } = require('./state-file');
const files = require('./platform/files');

const MAX_LINE = 3800; // keep one append under ~4KB so O_APPEND stays atomic

class CorruptStateError extends Error {
  constructor(file, copy) {
    super(`${shownPath(file)} is not valid JSON and there is no good previous copy; nothing was written. The broken file was copied to ${shownPath(copy)}. Repair or remove ${shownPath(file)}.`);
    this.name = 'CorruptStateError';
    this.code = 'CORRUPT_STATE';
  }
}

// temp file in the same dir + fsync + rename over the target, so a reader never sees a half-written file
// mode: of a file that is not for every account of the machine; without one, the system's default.
const writeTextAtomic = (file, text, mode = 0o666) => {
  checkWritable(file); // a pipe, a folder or a file too large to read is not replaced: nobody knows what it held
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  let fd;
  try {
    fd = fs.openSync(tmp, 'w', mode);
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    files.replace(tmp, file);
  } catch (e) {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
};

const writeJsonAtomic = (file, data, mode) => writeTextAtomic(file, `${JSON.stringify(data, null, 2)}\n`, mode);

// One JSON line per call. A line over MAX_LINE bytes is shortened so a lock-free O_APPEND stays one small write: "text"/"note"/
// "detail" first, then the longest string, and the line says so ("truncated": true) - never silently. Nothing reads that flag yet
// (feed, janitor log, scheduler log); it is there for a person reading the file and for a later reader that wants to know.
// whole: true writes the line as it is, however long, as one write. Only for a caller that holds the file's lock, so no other
// writer can append meanwhile: the owner's request lines (lib/requests.js), where a cut note made the watcher print UNVERIFIED.
const appendLine = (file, obj, { whole = false } = {}) => {
  let line = JSON.stringify(obj);
  if (!whole && Buffer.byteLength(line) > MAX_LINE) {
    const copy = { ...obj, truncated: true };
    for (const k of ['text', 'note', 'detail']) {
      if (typeof copy[k] === 'string' && copy[k].length > 500) copy[k] = `${copy[k].slice(0, 500)}...`;
    }
    line = JSON.stringify(copy);
    while (Buffer.byteLength(line) > MAX_LINE) {
      const k = Object.keys(copy).filter((x) => typeof copy[x] === 'string').sort((a, b) => copy[b].length - copy[a].length)[0];
      if (!k || copy[k].length < 20) break;
      copy[k] = `${copy[k].slice(0, Math.floor(copy[k].length / 2)).replace(/[\ud800-\udbff]$/, '')}...`;
      line = JSON.stringify(copy);
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // whole: a half line left by a writer that died mid-write would swallow this one; it is ended first, so this line stays its own
  const lead = whole && !endsWithNewline(file) ? '\n' : '';
  appendStateText(file, `${lead}${line}\n`, { waitMs: BUSY_WAIT_MS });
};
// true for an empty or missing file, or one whose last byte is a newline
const endsWithNewline = (file) => {
  let fd;
  try {
    let stat;
    ({ fd, stat } = openStateFile(file, { waitMs: BUSY_WAIT_MS }));
    const { size } = stat;
    if (!size) return true;
    const last = Buffer.alloc(1);
    fs.readSync(fd, last, 0, 1, size - 1);
    return last[0] === 0x0a;
  } catch (e) { if (e.code === 'ENOENT') return true; throw e; } finally { if (fd !== undefined) fs.closeSync(fd); }
};

// (0.2.42) One feed entry under the feed's lock (<feed>.lock, the one lib/archive-feed.js holds while it rewrites the live file).
// A lock-free append that lands between the archive's read and its rename is lost. Here, not in archive-feed.js: that module
// loads the project config when it is required, and this file is required by config.js's own users. Throws when the lock is
// not had in time; feed writers that are best effort catch it.
const appendFeedLine = (feedFile, entry) => {
  fs.mkdirSync(path.dirname(feedFile), { recursive: true });
  return withFileLock(`${feedFile}.lock`, () => appendLine(feedFile, entry), { what: feedFile });
};

const prevFile = (file) => `${file}.prev`;

// The last version that parsed, kept as a hard link beside the file (no copy is made). Best effort.
const keepPrevious = (file) => {
  const prev = prevFile(file);
  try { fs.rmSync(prev, { force: true }); fs.linkSync(file, prev); } catch { /* no previous version yet, or links unsupported */ }
};

// A state file that does not parse: keep a copy (once per broken version) and tell the owner on the feed of that state folder.
// outcome: 'restored', 'reset' or 'broken', the ending of the feed line's key. Returns the copy's path.
const reportCorrupt = (file, outcome) => {
  let stamp = Date.now();
  try { stamp = Math.round(fs.statSync(file).mtimeMs); } catch { /* gone meanwhile */ }
  const copy = `${file}.corrupt-${stamp}`;
  if (fs.existsSync(copy)) return copy; // this broken version was already reported
  try { fs.copyFileSync(file, copy); } catch { return copy; }
  const feed = path.join(path.dirname(file), 'feed.jsonl');
  if (!fs.existsSync(feed)) return copy;
  const name = path.basename(file);
  // required here, not at the top: config.js itself is loaded through this file's users
  let language;
  try { language = require('./config').loadConfigIfPresent()?.language; } catch { /* a config that cannot be used: the default words */ }
  const text = require('./i18n-safe').translate(language, `server.state.${outcome}`, { name, copy: path.basename(copy) });
  try { appendFeedLine(feed, { id: crypto.randomBytes(6).toString('hex'), at: new Date().toISOString(), kind: 'warn', ref: '', text }); } catch { /* the feed is best effort */ }
  return copy;
};

// What to start from: the file, or - when it does not parse, or holds what no state file does (lib/state-file.js) - its last good copy. A broken file with no good copy throws
// (CorruptStateError) unless onCorrupt is 'reset': silently starting from {} once wiped every agent row, and the janitor then
// saw no working agents. A refused file (lib/state-file.js) throws whatever onCorrupt says.
const readCurrent = (file, fallback, onCorrupt, anyShape) => {
  const empty = () => (typeof fallback === 'function' ? fallback() : fallback);
  let text;
  try { text = readStateText(file, { waitMs: BUSY_WAIT_MS }); } catch (e) { if (e.code === 'ENOENT') return { value: empty(), existed: false }; throw e; }
  const shape = empty();
  try { const value = JSON.parse(text); if (anyShape || fitsState(value, shape)) return { value, existed: true }; } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
  let previous;
  try { previous = readStateJson(prevFile(file), { waitMs: BUSY_WAIT_MS }); } catch { previous = undefined; }
  if (!fitsState(previous, shape)) previous = undefined;
  const copy = reportCorrupt(file, previous !== undefined ? 'restored' : onCorrupt === 'reset' ? 'reset' : 'broken');
  if (previous !== undefined) return { value: previous, existed: false };
  if (onCorrupt === 'reset') return { value: shape, existed: false };
  throw new CorruptStateError(file, copy);
};

// read-modify-write under a lock file. mutate(current) may mutate in place or return a new value.
// options.onCorrupt: 'throw' (default) or 'reset' (for caches and scratch files that may start again from the fallback).
// options.anyShape: mutate is handed whatever JSON the file holds, null too: for a caller that keeps only what it knows of it.
const updateJson = (file, mutate, fallback = {}, { onCorrupt = 'throw', anyShape = false, waitMs, mode } = {}) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return withFileLock(`${file}.lock`, () => {
    const { value: cur, existed } = readCurrent(file, fallback, onCorrupt, anyShape);
    const out = mutate(cur);
    const next = out === undefined ? cur : out;
    if (existed) keepPrevious(file);
    writeJsonAtomic(file, next, mode);
    return next;
  }, { what: file, waitMs });
};

// What updateJson would read, read under its lock and nothing written: throws where updateJson would, before a step that cannot be undone.
const checkJson = (file, fallback = {}, { waitMs } = {}) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  withFileLock(`${file}.lock`, () => { readCurrent(file, fallback, 'throw', false); }, { what: file, waitMs });
};

module.exports = { MAX_LINE, writeJsonAtomic, writeTextAtomic, appendLine, appendFeedLine, updateJson, checkJson, reportCorrupt, CorruptStateError };
