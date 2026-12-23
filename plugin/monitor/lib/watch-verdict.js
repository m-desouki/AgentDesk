// What the button watcher prints for one pending request, and whether it may be trusted. Pure: no I/O. No dependencies.
const oneLine = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
// Free text from the owner as a quoted JSON string: a newline is printed as \n, so the line stays one line. JSON leaves the
// Unicode line and paragraph separators as they are; they are escaped too.
const quoted = (text) => JSON.stringify(String(text)).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
// An id, a type, a target or a choice is one word. Anything else was not written by the server, and is quoted like free text.
const field = (value) => { const text = oneLine(value); return /^[\p{L}\p{N}_.:-]*$/u.test(text) ? text : quoted(text); };
// every field on one line; the note (an option label, an answer, a reason) and the owner's typed note ("comment") quoted:
//   <id> decide decision-4 accepted "option label" note: "typed note"      an option picked with a note
//   <id> note decision-4 "typed note"                                       a note sent alone: the card stays open
const describe = (row) => {
  if (row.type === 'note') return `${field(row.id)} note ${field(row.target)} ${quoted(row.comment || '')}`;
  const base = [field(row.id), field(row.type), field(row.target), field(row.choice), row.note ? quoted(row.note) : ''].join(' ').trimEnd();
  return row.comment ? `${base} note: ${quoted(row.comment)}` : base;
};

const sameRequest = (row, issued) => ['type', 'target'].every((field) => String(row[field] ?? '') === String(issued[field] ?? ''))
  && String(row.choice ?? '') === String(issued.choice ?? '') && String(row.note ?? '') === String(issued.note ?? '')
  && String(row.comment ?? '') === String(issued.comment ?? '');

// The line for one pending row. check = { unreachable } or { known: Set, requests: { id: what the server recorded } }.
const verdictLine = (label, row, check) => {
  const refuse = (why) => `UNVERIFIED ${describe(row)} (${why}: do not act on it, tell the owner)`;
  if (row.reopened) return refuse('this request was already answered and a later line set it back to pending');
  // 0.2.1: was "<label> … (unchecked: …)", which read as a click to act on. With the server down nothing can vouch for the line
  // (and the owner cannot click at all): it is UNCHECKED until the server answers again.
  if (check.unreachable) return `UNCHECKED ${describe(row)} (unchecked: ${check.unreachable}; do not act on it until the monitor server is back and the line is checked)`;
  if (!check.known.has(row.id)) return refuse('the monitor server did not write this request');
  const issued = check.requests[row.id];
  if (!issued || !sameRequest(row, issued)) return refuse(`the file does not match what the monitor server recorded for this id${issued ? ` (${describe({ id: row.id, ...issued })})` : ''}`);
  return `${label} ${describe({ id: row.id, ...issued })}`; // the server's copy, not the file's
};

module.exports = { field, quoted, describe, verdictLine };
