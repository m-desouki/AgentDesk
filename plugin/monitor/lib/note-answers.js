// The coordinator's answer to a note the owner sent alone: the message its request was closed with. The card shows it under the
// question, marked new until the owner presses "Read", takes an option on the card or sends a newer note. Which answers were read is
// kept by the server (state/read-answers.json: note id -> stamp of the answer read), so every browser shows the same.
// An answer without the `forCard` mark was written by a version that never showed it, often as "answered in the chat": it counts as read.
const crypto = require('crypto');
const path = require('path');
const { updateJson } = require('./safe-write');
const { readStateJsonOr } = require('./state-file');
const { isOfEarlierDecision } = require('./decisions');
const { NOTE_TYPE } = require('./requests');

const CLOSED_CARD_MS = 7 * 24 * 3600 * 1000; // how long an unread answer keeps a closed card on the page
const readFile = (stateDir) => path.join(stateDir, 'read-answers.json');
const TEXT_MAX = 2000; // as the page and the closing command allow; a line written by hand can hold more, or something else than text
const textOf = (value) => (typeof value === 'string' ? value.slice(0, TEXT_MAX) : '');
const isPlain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const readStamps = (stateDir) => { const value = readStateJsonOr(readFile(stateDir), {}); return new Map(Object.entries(isPlain(value) ? value : {})); };

const answerOf = (request) => (['done', 'rejected'].includes(request.status) && typeof request.message === 'string' ? request.message.trim() : '');
// A corrected answer has another stamp: it is new again, and a "Read" pressed on the earlier text does not count for it.
const answerStamp = (request) => crypto.createHash('sha256').update(JSON.stringify([request.id, request.at || '', request.message])).digest('hex').slice(0, 16);
// A decision's id can go to a new one. A note from before it kept the date of its decision has none, and is taken as this decision's.
const isOfThisDecision = (note, decision) => typeof note.decisionDate !== 'string' || !isOfEarlierDecision(note, decision.date);

// The newest note of each decision (`requests` has the newest first). For an open decision always; for a closed one only while its
// answer is new. Question and answer are free text: the page escapes them like every other string.
const latestNotes = ({ requests, decisions, decideClicks, read, now = Date.now() }) => {
  const newest = new Map();
  for (const request of requests) if (request.type === NOTE_TYPE && typeof request.id === 'string' && !newest.has(request.target)) newest.set(request.target, request);
  const notes = [];
  for (const decision of decisions) {
    const note = newest.get(decision.id);
    if (!note || !isOfThisDecision(note, decision)) continue;
    const answer = answerOf(note);
    const stamp = answer ? answerStamp(note) : '';
    const answeredAt = answer ? textOf(note.at) : '';
    const isNew = Boolean(answer) && note.forCard === true && read.get(note.id) !== stamp && !(Date.parse(textOf(decideClicks.get(decision.id)?.createdAt)) > Date.parse(answeredAt));
    if (!decision.open && !(isNew && now - Date.parse(answeredAt) < CLOSED_CARD_MS)) continue;
    notes.push({ id: note.id, target: note.target, comment: textOf(note.comment), createdAt: textOf(note.createdAt), status: textOf(note.status), ...(answer ? { answer: textOf(answer), answeredAt, stamp, isNew } : {}) });
  }
  return notes;
};

// "Read" on the page. knownIds: the notes still in requests.jsonl; the rest is forgotten.
const markAnswerRead = (stateDir, { id, stamp }, knownIds) => updateJson(readFile(stateDir), (current) => {
  const kept = Object.entries(isPlain(current) ? current : {}).filter(([noteId]) => knownIds.has(noteId));
  return Object.fromEntries([...kept, [id, stamp]]);
}, {}, { onCorrupt: 'reset' });

module.exports = { latestNotes, markAnswerRead, readStamps, CLOSED_CARD_MS };
