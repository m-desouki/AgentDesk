// Reads and appends the files of a state folder (JSON, JSONL and the monitor's own logs). A named pipe or a device in the place of one would
// stop a hook, a command or the server for good, and a huge one would take the memory. Such a file is refused, which is not the same as
// missing: nobody may start again from an empty value and write that over it (lib/safe-write.js refuses the write too). A link is followed;
// what it leads to is judged (lib/config.js refuses one that leads out of the project).
//
// The limits only keep the memory safe. A real file stays far below them: the largest seen after weeks of daily use was 0.1 MB for a JSON
// file (agents.json, details.json) and 1.3 MB for one with a line per event, and old entries move to the archive.
//   JSON    64 MB    read and parsed as one value, some at each build of the page's state
//   lines   256 MB   .jsonl, .txt, .log: these only grow, an archive of a month or of years among them. Node reads no text over 512 MB
const fs = require('fs');
const { shownPath } = require('./cli-command');
const { isSystemError, systemErrorText } = require('./file-error');
const files = require('./platform/files');

const MB = 1024 * 1024;
const MAX_JSON_BYTES = 64 * MB;
const MAX_LINES_BYTES = 256 * MB;
const maxBytesOf = (file) => (/\.(?:jsonl|txt|log)$/.test(file) ? MAX_LINES_BYTES : MAX_JSON_BYTES);

// O_NONBLOCK: opening a pipe does not wait for its other end. Windows has neither of the two flags.
const { O_RDONLY, O_WRONLY, O_APPEND, O_CREAT, O_TRUNC, O_NONBLOCK = 0, O_NOCTTY = 0 } = fs.constants;
const NO_WAIT = O_NONBLOCK | O_NOCTTY;
// What open() itself says of a pipe nobody reads, a socket, a device, or a folder opened to write.
const NOT_A_FILE_CODES = new Set(['ENXIO', 'EOPNOTSUPP', 'ENOTSUP', 'ENODEV', 'EISDIR']);

const refusal = (file, code, why) => Object.assign(new Error(`${shownPath(file)} ${why}: it was not used and is left as it is. Move it away or repair it`), { code, refused: file });
const notAFile = (file) => refusal(file, 'ENOTFILE', 'is not a plain file');
const isRefused = (error) => Boolean(error && error.refused);
const checked = (file, stat, maxBytes) => {
  if (!stat.isFile()) throw notAFile(file);
  if (stat.size > maxBytes) throw refusal(file, 'ETOOBIG', `is larger than ${Math.round(maxBytes / MB)} MB`);
  return stat;
};

// waitMs: on Windows, how long a file that another program holds is tried again. For whoever would lose a change; a reader asks again anyway.
const openPlain = (file, flags, { maxBytes = Infinity, mode, noFollow = false, waitMs } = {}) => {
  let fd;
  try { fd = (noFollow ? files.openNoFollow : files.open)(file, flags | NO_WAIT, mode, waitMs); }
  catch (e) {
    if (e.code === 'ELOOP' && noFollow) throw refusal(file, 'ELOOP', 'is a link');
    throw NOT_A_FILE_CODES.has(e.code) ? notAFile(file) : e;
  }
  try { return { fd, stat: checked(file, fs.fstatSync(fd), maxBytes) }; }
  catch (e) { fs.closeSync(fd); throw e; }
};

// { fd, stat } for a reader of a part of a file; it closes fd. Without maxBytes any size is accepted.
const openStateFile = (file, { maxBytes, waitMs } = {}) => openPlain(file, O_RDONLY, { maxBytes, waitMs });

// The whole text. Throws as fs does for a missing or forbidden file, and a refusal (isRefused) for one that is not to be read.
// Decoded after the read, as the hooks do with their input.
const readStateText = (file, { waitMs } = {}) => {
  const { fd } = openStateFile(file, { maxBytes: maxBytesOf(file), waitMs });
  try { const text = fs.readFileSync(fd).toString('utf8'); if (said.size) said.delete(file); return text; } finally { fs.closeSync(fd); }
};
const readStateJson = (file, options) => JSON.parse(readStateText(file, options));

// Said once for each refused file while this process runs, and again when it was whole in between: on stderr, or where a hook says (its log).
const said = new Set();
let say = (error) => console.error(`state file: ${error.message}`);
const onRefused = (work) => { say = work; };
const sayRefused = (error) => { if (said.has(error.refused)) return; said.add(error.refused); say(error); };

// JSON that parses and is not what a state file holds: null anywhere, or anything but an object where an object is expected. fallback: what
// the reader starts from without the file.
const isPlain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const fitsState = (value, fallback) => value !== null && (!isPlain(fallback) || isPlain(value));

// For a reader that can do without the file: the fallback when it is missing, broken or refused. A refused one is said, never dropped in
// silence. Whoever writes what it read must not use these.
const orElse = (read) => (file, fallback) => { try { return read(file); } catch (e) { if (isRefused(e)) sayRefused(e); return fallback; } };
const readJsonOr = orElse(readStateJson);
const readStateJsonOr = (file, fallback) => { const value = readJsonOr(file, fallback); return fitsState(value, fallback) ? value : fallback; };
const readStateTextOr = orElse(readStateText);

const writeOpened = ({ fd }, text, sync) => { try { fs.writeFileSync(fd, text); if (sync) fs.fsyncSync(fd); } finally { fs.closeSync(fd); } };
// To add to a file, never through a link. A .jsonl file already over the limit is not added to: its readers refuse it. A log only grows and is
// rotated by its writer. The caller closes fd; a process it starts may write to it.
const openToAppend = (file, { waitMs } = {}) => openPlain(file, O_WRONLY | O_APPEND | O_CREAT, { noFollow: true, waitMs, maxBytes: file.endsWith('.jsonl') ? MAX_LINES_BYTES : Infinity }).fd;
// sync: on the disk before it returns, for a line that leaves another file next.
const appendStateText = (file, text, { sync = false, waitMs } = {}) => writeOpened({ fd: openToAppend(file, { waitMs }) }, text, sync);
const isLink = (file) => { try { return fs.lstatSync(file).isSymbolicLink(); } catch { return false; } };
// An empty file, new or emptied, readable by its owner only. A link in its place is removed: what it leads to is not to be emptied.
const emptyStateFile = (file) => {
  if (isLink(file)) fs.rmSync(file, { force: true });
  fs.closeSync(openPlain(file, O_WRONLY | O_CREAT | O_TRUNC, { noFollow: true, mode: 0o600 }).fd);
};

// Before a file is replaced or added to: throws when what is there now would be refused by a reader. maxBytes: Infinity for a log that is added to.
const checkWritable = (file, { maxBytes = maxBytesOf(file) } = {}) => {
  let stat;
  try { stat = fs.statSync(file); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
  checked(file, stat, maxBytes);
};

// For a command: a refused file ends it with one line instead of a stack trace.
const endOnRefusal = (command) => process.on('uncaughtException', (error) => {
  console.error(isRefused(error) ? `${command}: ${error.message}` : isSystemError(error) ? `${command}: ${systemErrorText(error)}` : error);
  process.exit(1);
});

module.exports = { MAX_JSON_BYTES, MAX_LINES_BYTES, maxBytesOf, isRefused, openStateFile, readStateText, readStateJson, readStateJsonOr, readStateTextOr, fitsState, appendStateText, openToAppend, emptyStateFile, checkWritable, onRefused, sayRefused, endOnRefusal };
