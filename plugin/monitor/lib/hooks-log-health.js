// (0.2.43) A health line at each prompt: the hooks write every failure to <state>/logs/hooks.log and exit 0, so a hook that
// keeps failing (a full disk, a broken state file) used to go unseen for hours. (TASK-692) The server's own labelled errors
// (<state>/logs/server.log, lib/server-errors.js) are counted the same way, with a read position of their own. At UserPromptSubmit the session guard asks
// here for the lines added since this session's last prompt and adds one short line to the coordinator's context. A failure that
// repeats is told once per session: a line counts only when its kind (the text without its numbers and paths) is new to the session.
//
// The read position is kept per session in hook-nudges.json (sessions[id].hooksLog: the file's inode and byte offset), so each
// line is told once. Only new bytes are read, at most MAX_READ_BYTES (the end of them, when more were written). A file that
// shrank or was replaced (the archive rotates logs) is read again from its start. A session's first prompt has no position
// yet: it counts only the lines of the last FIRST_LOOK_MS (a failure at SessionStart), not the file's whole history.
// Never throws: any failure answers "nothing new".
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { openStateFile } = require('./state-file');
const { updateJson } = require('./safe-write');
const { redact } = require('./redact');
const { inQuotes } = require('./plain-name');
const { shownPath } = require('./cli-command');
const { parseLine: parseServerLine } = require('./server-errors');

const MAX_READ_BYTES = 64 * 1024;
const FIRST_LOOK_MS = 10 * 60 * 1000;
const MAX_NEWEST = 200;
const KEEP_KINDS = 50;
const MAX_KIND = 300;
const STAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s+/;

const hooksLogOf = (config) => path.join(config.stateDir, 'logs', 'hooks.log');

// Two lines are the same kind when only paths, ids and numbers differ.
const kindOf = (line) => crypto.createHash('sha1').update(line.replace(STAMP, '').slice(0, MAX_KIND)
  .replace(/\/[^\s'"]+/g, '/').replace(/\b[0-9a-f]{6,}\b/gi, '#').replace(/\d+/g, '#')).digest('hex').slice(0, 12);

const clip = (text, max) => { const chars = [...text]; return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join(''); };

// The bytes [from, size) of the file, the end of them when there are more than MAX_READ_BYTES. cut: the read started inside a line.
const readFrom = (file, from, size) => {
  const start = Math.max(from, size - MAX_READ_BYTES);
  const length = size - start;
  if (length <= 0) return { bytes: Buffer.alloc(0), start, cut: false };
  const { fd } = openStateFile(file);
  try {
    const buffer = Buffer.alloc(length);
    const read = fs.readSync(fd, buffer, 0, length, start);
    return { bytes: buffer.subarray(0, read), start, cut: start > from };
  } finally { fs.closeSync(fd); }
};

// Complete lines only: a line still being written (no newline yet) is left for the next prompt, and the position stops before it.
const completeLines = ({ bytes, cut }) => {
  const end = bytes.lastIndexOf(0x0a);
  if (end < 0) return { lines: [], used: 0 };
  const lines = bytes.subarray(0, end).toString('utf8').split('\n');
  if (cut) lines.shift(); // the first line was cut by the read
  return { lines: lines.filter((line) => line.trim()), used: end + 1 };
};

// The logs read here: the hooks' (every line is an error), and (TASK-692) the server's own, where only a labelled error line counts
// (lib/server-errors.js: an informational line or one nobody listed is no error). pos and kinds: the session's fields for this log.
const LOGS = {
  hooks: { file: 'hooks.log', pos: 'hooksLog', kinds: 'hookErrorKinds', isError: () => true, shown: (line) => line.replace(STAMP, '') },
  server: { file: 'server.log', pos: 'serverLog', kinds: 'serverErrorKinds', isError: (line) => { const parsed = parseServerLine(line); return Boolean(parsed && parsed.source !== 'other'); }, shown: (line) => { const parsed = parseServerLine(line); return `${parsed.source}${parsed.message ? `: ${parsed.message}` : ''}`; } },
};

// { count, newest, more } for the error lines of one log of a kind this session has not been told yet; count 0 when there are none.
// more: the read was capped, so there may be more lines than count.
const newLogErrors = (config, sessionId, log, { now, nudgesFile }) => {
  const none = { count: 0, newest: '', more: false };
  try {
    const file = path.join(config.stateDir, 'logs', log.file);
    let stat = null;
    try { stat = fs.statSync(file); } catch { return none; }
    let found = none;
    updateJson(nudgesFile, (nudges) => {
      nudges.sessions = nudges.sessions || {};
      const session = nudges.sessions[sessionId] || { questions: [] };
      const seen = session[log.pos] && typeof session[log.pos] === 'object' ? session[log.pos] : null;
      const sameFile = seen && seen.ino === stat.ino && Number.isInteger(seen.at) && seen.at <= stat.size;
      const from = sameFile ? seen.at : seen ? 0 : Math.max(0, stat.size - MAX_READ_BYTES);
      const read = readFrom(file, from, stat.size);
      const { lines, used } = completeLines({ ...read, cut: read.cut || (!seen && from > 0) });
      const fresh = (seen ? lines : lines.filter((line) => { const at = STAMP.exec(line); return at && now - Date.parse(at[1]) <= FIRST_LOOK_MS; })).filter(log.isError);
      const known = Array.isArray(session[log.kinds]) ? session[log.kinds] : [];
      const told = fresh.filter((line) => !known.includes(kindOf(line)));
      const kinds = [...new Set([...known, ...told.map(kindOf)])].slice(-KEEP_KINDS);
      if (told.length) {
        const newest = redact(log.shown(told[told.length - 1]).replace(/\s+/g, ' ').trim());
        found = { count: told.length, newest: clip(newest, MAX_NEWEST), more: read.cut };
      }
      nudges.sessions[sessionId] = { ...session, ...(kinds.length ? { [log.kinds]: kinds } : {}), [log.pos]: { ino: stat.ino, at: read.start + used }, at: new Date(now).toISOString() };
    }, {}, { onCorrupt: 'reset' });
    return found;
  } catch { return none; }
};

// { count, newest, more } of the hooks' log, and server: the same for the server's log. count: the hooks' lines and the server's together.
const newHookErrors = (config, sessionId, { now = Date.now(), nudgesFile } = {}) => {
  const hooks = newLogErrors(config, sessionId, LOGS.hooks, { now, nudgesFile });
  const server = newLogErrors(config, sessionId, LOGS.server, { now, nudgesFile });
  return { ...hooks, count: hooks.count + server.count, hooks, server };
};

const serverLogOf = (config) => path.join(config.stateDir, 'logs', 'server.log');
const lineWords = (count, more) => `${more ? 'at least ' : ''}${count} new error line${count === 1 ? '' : 's'}`;
const hookErrorsText = (config, { hooks = null, server = null, ...found }) => {
  const own = hooks || (server ? { count: 0 } : found);
  const parts = [
    ...(own.count ? [`${lineWords(own.count, own.more)} in the hooks log (${shownPath(hooksLogOf(config))}) since the last prompt; the newest: ${inQuotes(own.newest, MAX_NEWEST)}. The monitor may be missing rows or reminders: look at the log`] : []),
    ...(server && server.count ? [`${lineWords(server.count, server.more)} in the monitor server's log (${shownPath(serverLogOf(config))}) since the last prompt; the newest: ${inQuotes(server.newest, MAX_NEWEST)}`] : []),
  ];
  return `AgentDesk: ${parts.join('; and ')}. If it keeps failing, tell the owner and suggest the page's report button (the alert line, or gear → Report a problem). The same kind of error is not said again in this session.`;
};

module.exports = { newHookErrors, hookErrorsText, hooksLogOf, serverLogOf, MAX_READ_BYTES, FIRST_LOOK_MS };
