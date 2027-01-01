// The coordinator's answer to a note the owner sent alone: the message its request was closed with. The card shows it under the
// question, marked new until the owner presses "Read", takes an option on the card or sends a newer note. Which answers were read is
// kept by the server (state/read-answers.json: note id -> stamp of the answer read), so every browser shows the same.
// A closed card that stays for its answer also says who closed it (`closed`): the owner, with a click on it, or somebody else.
// An answer without the `forCard` mark was written by a version that never showed it, often as "answered in the chat": it counts as read.
const crypto = require('crypto');
const path = require('path');
const { updateJson } = require('./safe-write');
const { readStateJsonOr } = require('./state-file');
const { isOfEarlierDecision, isChoiceStatus, isClosedStatus, reopenedClick } = require('./decisions');
const { NOTE_TYPE } = require('./requests');

const CLOSED_CARD_MS = 7 * 24 * 3600 * 1000; // how long an unread answer keeps a closed card on the page
const readFile = (stateDir) => path.join(stateDir, 'read-answers.json');
const TEXT_MAX = 2000; // as the page and the closing command allow; a line written by hand can hold more, or something else than text
const textOf = (value) => (typeof value === 'string' ? value.slice(0, TEXT_MAX) : '');
const isPlain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const readStamps = (stateDir) => { const value = readStateJsonOr(readFile(stateDir), {}); return new Map(Object.entries(isPlain(value) ? value : {})); };

const answerOf = (request) => (['done', 'rejected'].includes(request.status) && typeof request.message === 'string' ? request.message.trim() : '');
// The coordinator's words when it picked the note up (decision-494): the card shows them until the answer comes.
const progressOf = (request) => (request.status === 'picked' && typeof request.message === 'string' && request.message.trim() ? { progress: textOf(request.message.trim()), progressAt: textOf(request.at) } : {});
// A corrected answer has another stamp: it is new again, and a "Read" pressed on the earlier text does not count for it.
const answerStamp = (request) => crypto.createHash('sha256').update(JSON.stringify([request.id, request.at || '', request.message])).digest('hex').slice(0, 16);
// A decision's id can go to a new one. A note from before it kept the date of its decision has none, and is taken as this decision's.
const isOfThisDecision = (note, decision) => typeof note.decisionDate !== 'string' || !isOfEarlierDecision(note, decision.date);

// The owner's click that could have closed the card, or null: their newest one on this decision, one that took a choice, and newer
// than their note. A note is only sent on an open card, so a click from before it closed nothing that is still closed for that reason.
// Nor did one after which the card was opened again (`applied`: what lib/decisions.js keeps of the applied clicks).
const CHOICES = ['accepted', 'rejected'];
const clickSince = (decision, click, note, applied) => (click && CHOICES.includes(click.choice) && click.status !== 'superseded' && isOfThisDecision(click, decision)
  && reopenedClick(applied, decision.id) !== click.id && Date.parse(textOf(click.createdAt)) > Date.parse(textOf(note.createdAt)) ? click : null);
// That click when it closed the card. A card can also be closed with no click of theirs, or be given another status after one:
// then the status is not their choice, and the page must not show it as one.
const clickThatClosed = (decision, newest, note, applied = {}) => {
  const click = clickSince(decision, newest, note, applied);
  if (!click) return null;
  if (!isClosedStatus(decision.status)) return click; // the backlog does not say it yet: the card is closed by the click alone
  return isChoiceStatus(decision.status, click.choice) ? click : null;
};
// mine: their click closed it. clicked: they did take an option, and the status says something else.
const closedBy = (decision, click, note, applied) => {
  const status = textOf(decision.status);
  const own = clickThatClosed(decision, click, note, applied);
  if (own) return { status, mine: { choice: textOf(own.choice), note: textOf(own.note) } };
  return clickSince(decision, click, note, applied) ? { status, clicked: true } : { status };
};

// The newest note of each decision (`requests` has the newest first). For an open decision always; for a closed one only while its
// answer is new. Question and answer are free text: the page escapes them like every other string.
const latestNotes = ({ requests, decisions, decideClicks, read, applied = {}, now = Date.now() }) => {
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
    const closed = decision.open ? {} : { closed: closedBy(decision, decideClicks.get(decision.id), note, applied) };
    notes.push({ ...closed, id: note.id, target: note.target, comment: textOf(note.comment), createdAt: textOf(note.createdAt), status: textOf(note.status), ...(note.clientId ? { clientId: textOf(note.clientId) } : {}), ...(answer ? { answer: textOf(answer), answeredAt, stamp, isNew } : progressOf(note)) });
  }
  return notes;
};

// "Read" on the page. knownIds: the notes still in requests.jsonl; the rest is forgotten.
const markAnswerRead = (stateDir, { id, stamp }, knownIds) => updateJson(readFile(stateDir), (current) => {
  const kept = Object.entries(isPlain(current) ? current : {}).filter(([noteId]) => knownIds.has(noteId));
  return Object.fromEntries([...kept, [id, stamp]]);
}, {}, { onCorrupt: 'reset' });

module.exports = { latestNotes, clickThatClosed, isOfThisDecision, markAnswerRead, readStamps, CLOSED_CARD_MS };
