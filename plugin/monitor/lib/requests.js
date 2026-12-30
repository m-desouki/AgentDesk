// The owner's button requests (state/requests.jsonl): one JSON line per event, the latest line of an id wins.
//   pending  (written by the server when the owner clicks)  ->  picked  ->  done | rejected     (written by the coordinator)
//   superseded: a pending/picked request that sat unanswered past requests.staleAfterHours and was replaced by a new click
// Every write that depends on what the file says (closing, superseding, trimming) happens under one lock, so two sessions
// cannot both pick the same request and no line is lost while old lines are archived. No dependencies.
const fs = require('fs');
const path = require('path');
const { appendLine, writeTextAtomic } = require('./safe-write');
const { withFileLock } = require('./file-lock');
const { appendStateText, checkWritable, readStateText } = require('./state-file');
const { named } = require('./plain-name');
const { latestRequests, isStaleRequest } = require('./open-requests');

const CLOSED_STATUSES = ['done', 'rejected', 'superseded'];
const CLOSING_STATUSES = ['picked', 'done', 'rejected'];
const NOTE_TYPE = 'note'; // the owner's typed note sent alone
const ARCHIVE_CLOSED_AFTER_MS = 14 * 24 * 3600 * 1000;

class RequestError extends Error {}

const requestsFile = (stateDir) => path.join(stateDir, 'requests.jsonl');
const withRequestsLock = (file, work) => { fs.mkdirSync(path.dirname(file), { recursive: true }); return withFileLock(`${file}.lock`, work, { what: file }); };
// Every request line is written whole (never cut): the callers below hold the requests lock, so one long write cannot interleave.
const appendRequestLine = (file, row) => appendLine(file, row, { whole: true });
const readText = (file) => { try { return readStateText(file); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; } };

// The coordinator's answer to a request. Returns { appended, status, note }.
//   unknown id            refused (a typo must not create a phantom request)
//   picked when picked    refused: "picked" is a claim, and a second session must not start the same work
//   anything when closed  refused, except repeating the same closing status, which is accepted and changes nothing
//   a note                needs a message when it is closed: the card shows it to the owner as the answer. Closing it again with other
//                         words corrects the answer. `forCard` says it was written by a version that shows it: only such an answer is
//                         new to the owner (lib/note-answers.js)
//   asks                  on a note's answer: it is a question to the owner, so the card waits on them again (lib/owner-wait.js)
//   done after the monitor's done   a click the server closed by itself (by "monitor", lib/finished-clicks.js) takes the coordinator's
//                         own words once: its message replaces the generated one (TASK-664). Any later close is refused as above
const closeRequest = (file, { id, status, message = '', by = '', asks = false }, now = new Date()) => withRequestsLock(file, () => {
  if (!CLOSING_STATUSES.includes(status)) throw new RequestError(`"status" must be one of ${CLOSING_STATUSES.join(', ')}`);
  const current = latestRequests(readText(file)).find((row) => row.id === id && row.type);
  if (!current) throw new RequestError(`no request ${id}; list the open ones with monitor_status`);
  const isNoteAnswer = current.type === NOTE_TYPE && status !== 'picked';
  if (isNoteAnswer && !message.trim()) throw new RequestError(`request ${id} is a note of the owner: close it with "message", the answer in your own words. The owner reads it on the card`);
  const isCorrection = isNoteAnswer && ['done', 'rejected'].includes(current.status) && (String(current.message || '').trim() !== message.trim() || (current.asks === true) !== asks);
  const replacesGenerated = current.status === 'done' && current.by === 'monitor' && status === 'done' && by !== 'monitor' && Boolean(message.trim());
  if (CLOSED_STATUSES.includes(current.status) && !isCorrection && !replacesGenerated) {
    if (current.status === status) return { appended: false, status, note: `request ${id} was already ${status}` };
    throw new RequestError(`request ${id} is already ${current.status}${current.status === 'superseded' ? ' (the owner clicked again; answer the newer request)' : ''}; it cannot become ${status}`);
  }
  if (current.status === 'picked' && status === 'picked') throw new RequestError(`request ${id} was already picked${current.by ? ` by ${named(current.by)}` : ''} at ${named(current.at || '?')}; do not start it again`);
  appendRequestLine(file, { id, status, at: now.toISOString(), message, ...(by ? { by } : {}), ...(isNoteAnswer ? { forCard: true, asks } : {}) });
  const note = isCorrection ? `the answer to note ${id} was replaced; the owner sees it as new` : replacesGenerated ? `request ${id} was closed by the monitor; your message replaces its generated one` : `request ${id} marked ${status}`;
  return { appended: true, status, note };
});

// What the coordinator is told after it closes a request as done. An answered card leaves the page, and what it started but
// did not finish leaves with it.
// (a loop, not /[.\s]+$/: that one is slow on a long run of spaces)
const withoutEnd = (text) => {
  let end = text.length;
  while (end && /[.\s]/.test(text[end - 1])) end -= 1;
  return text.slice(0, end);
};
// After the answer to a note. Whether it really answers cannot be told from here, so it is only said.
const withAnswerNote = (note) => `${withoutEnd(note)}. This message is what the owner reads on the card. If it only points to the chat, close the note again with the answer itself. A note is never a yes: leave the card open until the owner takes an option or says yes in words in the chat`;
const withLeftOverNote = (note) => `${withoutEnd(note)}. If any part of it is still to do, join that part to an open task, drop it with the reason said, or record it as a task now`;

// For the server, when the owner clicks: add the new request, first closing as superseded any request for the same target
// that sat pending/picked past staleAfterHours (it would otherwise block the card for good). A fresh one still blocks:
// returns { busy } then and writes nothing, unless isOutdated(row) says it answered the card before it was opened again.
// A note (type "note", the owner's text sent alone) is outside all this: it is
// always added, and an open note neither blocks a click nor is superseded by one.
const addRequest = (file, request, { staleAfterHours, now = Date.now(), isOutdated = () => false } = {}) => withRequestsLock(file, () => {
  if (request.type === NOTE_TYPE) { appendRequestLine(file, request); return { busy: null, superseded: [] }; }
  const open = latestRequests(readText(file)).filter((row) => row.type && row.type !== NOTE_TYPE && row.target === request.target && ['pending', 'picked'].includes(row.status));
  const busy = open.find((row) => !isStaleRequest(row, now, staleAfterHours) && !isOutdated(row));
  if (busy) return { busy, superseded: [] };
  const at = new Date(now).toISOString();
  for (const row of open) appendRequestLine(file, { id: row.id, status: 'superseded', at, message: `replaced by a newer click (${request.id}) ${isOutdated(row) ? 'made after the card was opened again' : `after ${staleAfterHours}h without an answer`}` });
  appendRequestLine(file, request);
  return { busy: null, superseded: open.map((row) => row.id) };
});

// A «Later» or «Dismiss» on an idea is on file before the server writes it on the draft, marked `writing`: until the write ends it is nobody's
// to act on. A mark older than any write (its server did not live to end it), or dated in the
// future, counts for nothing.
const WRITE_MAX_MS = 30 * 1000;
const isBeingWritten = (row, now = Date.now()) => row.writing === true && Math.abs(now - Date.parse(row.createdAt || '')) < WRITE_MAX_MS;
// The write ended: the request is done when the draft shows the change, and stays for the coordinator when it does not.
// Done only over pending: a request the coordinator already picked or closed (the write took too long) keeps its status.
const endWrite = (file, id, written, now = new Date()) => withRequestsLock(file, () => {
  const isPending = latestRequests(readText(file)).find((row) => row.id === id)?.status === 'pending';
  appendRequestLine(file, { id, writing: false, at: now.toISOString(), ...(written && isPending ? { status: 'done' } : {}) });
});

// Moves every line of requests closed more than 14 days ago into <archiveDir>/requests-<YYYY-MM>.jsonl (the month the request
// was closed). Open requests and recent ones stay. Nothing is deleted. The newest note of a decision that is still open stays too:
// its card shows the answer, and waits on the coordinator because of it (lib/owner-wait.js).
const archiveClosedRequests = (file, archiveDir, now = Date.now(), { isOpenDecision = () => false } = {}) => withRequestsLock(file, () => {
  const lines = readText(file).split('\n').filter((line) => line.trim());
  const rows = latestRequests(lines.join('\n')); // in the order they were added: the last note of a decision is its newest
  const newestNotes = new Map(rows.filter((row) => row.type === NOTE_TYPE).map((row) => [row.target, row.id]));
  const kept = new Set([...newestNotes].filter(([target]) => isOpenDecision(target)).map(([, id]) => id));
  const closedAt = new Map(rows.filter((row) => !kept.has(row.id) && CLOSED_STATUSES.includes(row.status)).map((row) => [row.id, Date.parse(row.at || row.createdAt || '') || 0]));
  const idOf = (line) => { try { return JSON.parse(line).id; } catch { return undefined; } };
  const isOld = (line) => { const at = closedAt.get(idOf(line)); return at !== undefined && now - at > ARCHIVE_CLOSED_AFTER_MS; };
  const old = lines.filter(isOld);
  if (!old.length) return { archived: 0, live: lines.length };
  fs.mkdirSync(archiveDir, { recursive: true });
  const byMonth = new Map();
  for (const line of old) {
    const name = `requests-${new Date(closedAt.get(idOf(line)) || now).toISOString().slice(0, 7)}.jsonl`;
    byMonth.set(name, [...(byMonth.get(name) || []), line]);
  }
  // the archive is written (and fsynced) before the live file loses the lines
  for (const name of byMonth.keys()) checkWritable(path.join(archiveDir, name)); // all of them, or none is added to
  for (const [name, monthLines] of byMonth) appendStateText(path.join(archiveDir, name), `${monthLines.join('\n')}\n`, { sync: true });
  const live = lines.filter((line) => !isOld(line));
  writeTextAtomic(file, live.length ? `${live.join('\n')}\n` : '');
  return { archived: old.length, live: live.length };
});

module.exports = { NOTE_TYPE, RequestError, CLOSED_STATUSES, CLOSING_STATUSES, requestsFile, closeRequest, addRequest, isBeingWritten, endWrite, archiveClosedRequests, withLeftOverNote, withAnswerNote };
