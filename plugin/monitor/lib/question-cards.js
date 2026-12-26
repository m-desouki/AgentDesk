// Does a card already cover this question or step? For the session guard's "question / step with no card" checks. No dependencies.
// The cards are the decisions whose status is not closed (backlog/decisions) and the open user actions (<state>/user-actions.json),
// plus those closed in the current turn. A line is covered (cardCovers) when
//   - a card's title asks the same thing: most of the shorter text's words are in the other (sameQuestion);
//   - a phrase quoted in the line («…», "…", “…” or `…`) is in a card's title or text, or asks the same as its title, or one of
//     its distinctive tokens (with a digit, 3+ characters: a version, an id) is in a card's text;
//   - the line or a line next to it names an open card's id, or it says a card exists (the word "card" in English or Arabic, CARD_WORDS) and an open
//     card was opened or changed in the last RECENT_CARD_HOURS hours (the card was made in an earlier turn).
const fs = require('fs');
const path = require('path');
const { readStateJsonOr } = require('./state-file');
const { isClosedStatus } = require('./decisions');
const { parseFrontmatter, fieldOf } = require('./frontmatter');
const { trackerIdsOf } = require('./tracker-ids');
const { readFolderFile } = require('./project-file');
const { escapeRegExp } = require('./plain-name');
const { MAX_CHARS: MAX_ASK_CHARS } = require('./owner-asks');
const { ASKED_ON, ANSWER_WORDS, WAITS_ON_YOU, STOP_WORDS, ASKING_WORDS, PURPOSE_CLAUSE } = require('./owner-steps-data');

const MIN_SHARED_WORDS = 2;
const MIN_SHARED_SHARE = 0.6;
const MAX_DECISION_FILES = 400;
const RECENT_CARD_HOURS = 12;
const MIN_PHRASE_CHARS = 6; // shorter quoted phrases ("ok", `ls`) are found in unrelated card texts by chance
const CARD_WORDS = /(?:^|[^\p{L}])(?:cards?|\u0643\u0627\u0631\u062A|\u0627\u0644\u0643\u0627\u0631\u062A|\u0628\u0637\u0627\u0642[\u0629\u0647]|\u0627\u0644\u0628\u0637\u0627\u0642[\u0629\u0647])(?![\p{L}])/iu;
const QUOTED = /«([^«»\n]+)»|“([^“”\n]+)”|"([^"\n]+)"|`([^`\n]+)`/g;

// Words of two letters or more, lowercased; Arabic diacritics and tatweel are dropped, alef forms are folded.
const wordsOf = (text) => new Set((String(text || '').toLowerCase()
  .replace(/[\u064B-\u0652\u0640]/g, '').replace(/[\u0623\u0625\u0622]/g, '\u0627').replace(/\u0649/g, '\u064A').replace(/\u0629/g, '\u0647')
  .match(/[\p{L}\p{N}]{2,}/gu) || []));

// The words that say what a text is about: no stop words, no Arabic article (also after a joined preposition), no English plural "s".
const stemOf = (word) => word.replace(/^(?:[\u0648\u0641\u0628\u0643]?\u0627\u0644|\u0644\u0644)(?=.{2})/, '').replace(/^([a-z]{3,})s$/, '$1');
const stemsOf = (text) => [...wordsOf(text)].map(stemOf);
const NO_SUBJECT = new Set(stemsOf(STOP_WORDS));
const NO_MATTER = new Set([...NO_SUBJECT, ...stemsOf(ASKING_WORDS)]); // nor the words of asking itself ("your approval")
// The forms a word is matched by, so that an Arabic verb meets its noun: also without the letter that opens a present tense verb
// (alef, noon, yeh, teh) and without an attached pronoun, three letters at least.
const VERB_PREFIX = /^[\u0627\u0646\u064A\u062A](?=[\u0621-\u064A]{3})/;
const PRONOUN = /(?<=^[\u0621-\u064A]{3,})(?:\u0647\u0627|\u0647\u0645|\u0647)$/;
const formsOf = (word) => [word, word.replace(PRONOUN, '')].flatMap((form) => [form, form.replace(VERB_PREFIX, '')]);
const meaningOf = (words, skip) => words.filter((word) => !skip.has(word)).flatMap(formsOf);
const sharesWord = (one, other) => { const words = new Set(meaningOf(stemsOf(other), NO_SUBJECT)); return meaningOf(stemsOf(one), NO_SUBJECT).some((word) => words.has(word)); };
// An ask beside a question in one line is about another matter only when it names a subject of its own that the question does not.
// What it says it waits for ("so that I ...", "before I ...") is no subject.
const otherMatter = (ask, question) => {
  const subject = String(ask).split(PURPOSE_CLAUSE)[0];
  return stemsOf(subject).some((word) => !NO_MATTER.has(word)) && !sharesWord(subject, question);
};

// The same folding as a whole string, spaces collapsed: for "is this phrase in that text".
const foldText = (text) => String(text || '').toLowerCase()
  .replace(/[\u064B-\u0652\u0640]/g, '').replace(/[\u0623\u0625\u0622]/g, '\u0627').replace(/\u0649/g, '\u064A').replace(/\u0629/g, '\u0647')
  .replace(/\s+/g, ' ').trim();

const sameQuestion = (one, other) => {
  const a = wordsOf(one);
  const b = wordsOf(other);
  const [shorter, longer] = a.size <= b.size ? [a, b] : [b, a];
  if (!shorter.size) return false;
  let shared = 0;
  for (const word of shorter) if (longer.has(word)) shared++;
  return shared >= Math.min(MIN_SHARED_WORDS, shorter.size) && shared / shorter.size >= MIN_SHARED_SHARE;
};

const mtimeMs = (file) => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } };
const readJson = (file) => readStateJsonOr(file, null);

// The explanation saved for a card (details.json): its summary, option labels and recommendation.
const detailsTextOf = (details, id) => {
  const entry = details && typeof details === 'object' ? details[id] : null;
  if (!entry || typeof entry !== 'object') return '';
  return [entry.title, entry.summary, entry.recommendation, ...(Array.isArray(entry.options) ? entry.options.map((o) => `${o && o.label} ${o && o.effect}`) : [])].filter(Boolean).join('\n');
};

// The CLI writes the creation time in UTC, to the minute. Without a time of day in it, the file's birth time counts.
const decisionMadeMs = (front, file) => {
  const date = fieldOf(front, 'date');
  const written = /^\d{4}-\d\d-\d\d$/.test(date) ? NaN : Date.parse(/^\d{4}-\d\d-\d\d[ T][\d:.]+$/.test(date) ? `${date.replace(' ', 'T')}Z` : date);
  if (Number.isFinite(written)) return written + 59999;
  try { return fs.statSync(file).birthtimeMs; } catch { return 0; }
};

// Decisions: { id, title, text, atMs, open }; a closed one only when its file changed at or after sinceMs (closed this turn).
const decisionCards = (backlogDir, details, sinceMs) => {
  const dir = path.join(backlogDir, 'decisions');
  let names = [];
  try { names = fs.readdirSync(dir).filter((name) => name.toLowerCase().endsWith('.md')).slice(-MAX_DECISION_FILES); } catch { return []; }
  const cards = [];
  for (const name of names) {
    const file = path.join(dir, name);
    let text = null;
    try { text = readFolderFile(dir, name); } catch { /* unreadable */ }
    if (text === null) continue;
    const front = parseFrontmatter(text);
    const open = !isClosedStatus(fieldOf(front, 'status'));
    const atMs = mtimeMs(file);
    if (!open && !(sinceMs && atMs >= sinceMs)) continue;
    const id = fieldOf(front, 'id');
    cards.push({ id, title: fieldOf(front, 'title'), text: `${text}\n${detailsTextOf(details, id)}`, atMs, open, madeMs: decisionMadeMs(front, file) });
  }
  return cards;
};

// User actions: open ones, and ones closed (doneAt) at or after sinceMs.
const userActionCards = (stateDir, details, sinceMs) => {
  const actions = readJson(path.join(stateDir, 'user-actions.json'));
  return Object.entries(actions && typeof actions === 'object' ? actions : {})
    .filter(([, action]) => action && typeof action === 'object')
    .map(([key, action]) => {
      const open = action.status !== 'done' && action.status !== 'skipped';
      const id = String(action.id || key);
      return { id, title: String(action.title || ''), text: [action.title, action.detail, action.command, action.phrase, detailsTextOf(details, id)].filter(Boolean).join('\n'),
        atMs: Date.parse(action.updatedAt || action.createdAt || '') || 0, madeMs: Date.parse(action.createdAt || '') || 0, open, closedAt: Date.parse(action.doneAt || action.skippedAt || '') || 0 };
    })
    .filter((card) => card.open || (sinceMs && card.closedAt >= sinceMs));
};

const cardsOf = ({ backlogDir, stateDir }, sinceMs = 0) => {
  const details = stateDir ? readJson(path.join(stateDir, 'details.json')) : null;
  return [...(backlogDir ? decisionCards(backlogDir, details, sinceMs) : []), ...(stateDir ? userActionCards(stateDir, details, sinceMs) : [])]
    .filter((card) => card.title || card.text);
};

// The phrases quoted in a line: «…», "…", “…” and `…`.
const quotedPhrasesOf = (line) => [...String(line || '').matchAll(QUOTED)].map((match) => (match[1] || match[2] || match[3] || match[4]).trim()).filter(Boolean);
// Tokens of a phrase that pick out one card: a digit in them and 3+ characters ("0.4.1", "TASK-12").
const distinctiveTokensOf = (phrase) => phrase.split(/\s+/).map((token) => token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter((token) => token.length >= 3 && /\d/.test(token));
const containsToken = (text, token) => new RegExp(`(?:^|[^\\p{L}\\p{N}.])${escapeRegExp(token.toLowerCase())}(?![\\p{L}\\p{N}]|\\.\\d)`, 'u').test(text);

const phraseCovered = (phrase, cards) => {
  const folded = foldText(phrase);
  const tokens = distinctiveTokensOf(phrase);
  return cards.some((card) => {
    const text = foldText(`${card.title}\n${card.text}`);
    return (folded.length >= MIN_PHRASE_CHARS && text.includes(folded)) || sameQuestion(phrase, card.title) || tokens.some((token) => containsToken(text, token));
  });
};

// The line and its neighbours in the message (where "the card is on the monitor" is usually said).
const windowOf = (line, message) => {
  const lines = String(message || '').split('\n');
  const probe = String(line || '').replace(/`/g, '').trim().slice(0, 40);
  const at = probe ? lines.findIndex((candidate) => candidate.replace(/`/g, '').includes(probe)) : -1;
  return at < 0 ? String(line || '') : lines.slice(Math.max(0, at - 1), at + 2).join('\n');
};
const namesId = (text, id) => Boolean(id) && new RegExp(`(?:^|[^\\w-])${escapeRegExp(id)}(?![\\w-])`, 'i').test(text);

const isRecent = (nowMs) => (card) => card.open && nowMs - card.atMs <= RECENT_CARD_HOURS * 3600 * 1000;

// options: { message: the whole last message, sinceMs: when the current turn started, nowMs }.
const cardCovers = (dirs, line, { message = '', sinceMs = 0, nowMs = Date.now() } = {}) => {
  const cards = cardsOf(dirs, sinceMs);
  if (!cards.length) return false;
  if (cards.some((card) => sameQuestion(line, card.title))) return true;
  if (quotedPhrasesOf(line).some((phrase) => phraseCovered(phrase, cards))) return true;
  const around = windowOf(line, message);
  if (cards.some((card) => namesId(around, card.id))) return true;
  return CARD_WORDS.test(around) && cards.some(isRecent(nowMs));
};

const openCardAsks = (dirs, question) => cardsOf(dirs).filter((card) => card.open).some((card) => sameQuestion(question, card.title));

// ---- an ask that is not a question: something waits on the owner, or is offered to them (lib/owner-asks.js) ----
// Versions and other tokens with a digit in a sentence ("0.2.51", "sha256").
const versionTokensOf = (text) => distinctiveTokensOf(text.replace(/https?:\S+/g, '')).map((token) => token.toLowerCase()).filter((token) => /\p{L}/u.test(token) || /^\d+\.\d/.test(token));
// A title quoted the way a card is named in a sentence: «Menu layout» for "Menu layout: at the side or on top".
const titleNamesOf = (title) => [title, title.split(':')[0]].map(bareName).filter((name) => name.length >= MIN_PHRASE_CHARS);
const bareName = (text) => foldText(text).replace(/[\s:.?!\u061F\u060C\u2026]+$/u, '');
// Only as what the ask is about (ASKED_ON), and only when the sentence asks for one answer and no question or other wait
// stands beside it: the title does not cover another ask. Nor in a sentence that was cut: what else it asks is not known.
const namesTitle = (line, card) => {
  const names = titleNamesOf(card.title);
  const own = line.replace(QUOTED, '');
  if (line.length >= MAX_ASK_CHARS || /[?\u061F]/.test(own) || WAITS_ON_YOU.test(foldText(own))) return false;
  return (foldText(line).match(ANSWER_WORDS) || []).length === 1 && [...line.matchAll(QUOTED)].some((quote) => names.includes(bareName(quote.slice(1).find(Boolean))) && ASKED_ON.test(foldText(line.slice(0, quote.index))));
};

// Each ask needs its own card, so a card about something else does not silence it. The first rule that applies decides:
//   1. the sentence names a card's id, asks the same as its title, or asks about its title in quotes, whole or up to its first colon: covered;
//   2. it tells the owner to type a phrase: covered as a step is (cardCovers: a card holds the phrase or its version, …);
//   3. it names a tracked item (TASK-7): covered when a card's title holds the id. A version or another token with a digit (22.1,
//      sha256): the same, or when a card was made in this turn;
//   4. else the message as a whole points to a card: names one, says "card" while a recent one is open, or one was made in this turn.
const askCovered = (dirs, ask, { message = '', sinceMs = 0, nowMs = Date.now(), notOwn = new Set() } = {}) => {
  const cards = cardsOf(dirs, sinceMs);
  // A card another session or an agent made in this turn does not count as this turn's own.
  const ownInTurn = () => madeInTurn(cards.filter((card) => !notOwn.has(card.id)), sinceMs);
  if (cards.some((card) => namesId(ask.text, card.id) || (card.title && (sameQuestion(ask.text, card.title) || namesTitle(ask.text, card))))) return true;
  if (ask.phrase && ask.phrase.length >= MIN_PHRASE_CHARS) return cardCovers(dirs, ask.text, { message, sinceMs, nowMs });
  const titleHolds = (tokens) => cards.some((card) => tokens.some((token) => containsToken(card.title.toLowerCase(), token)));
  const ids = trackerIdsOf(ask.text);
  if (ids.length) return titleHolds(ids);
  const versions = versionTokensOf(ask.text);
  if (versions.length) return ownInTurn() || titleHolds(versions);
  const said = foldText(message);
  return ownInTurn() || cards.some((card) => namesId(message, card.id) || (card.title.length >= MIN_PHRASE_CHARS && said.includes(foldText(card.title))))
    || (CARD_WORDS.test(message) && cards.some(isRecent(nowMs)));
};
// A matter the message adds to its question (lib/turn-analysis.js, addedMatterOf) is on the monitor when a card's title or text holds
// a word of it, or the sentence itself names a card. The question's own card does not stand for it.
const matterCovered = (dirs, matter, sentence, sinceMs = 0) => CARD_WORDS.test(sentence)
  || cardsOf(dirs, sinceMs).some((card) => namesId(sentence, card.id) || sharesWord(matter, `${card.title}\n${card.text}`));
const madeInTurn = (cards, sinceMs) => Boolean(sinceMs) && cards.some((card) => card.madeMs >= sinceMs);
const cardMadeSince = (dirs, sinceMs) => madeInTurn(cardsOf(dirs, sinceMs), sinceMs);
// The cards made since the turn began: one new card covers the turn's one question, not a second one.
const newCardIds = (dirs, sinceMs) => (sinceMs ? cardsOf(dirs, sinceMs).filter((card) => card.madeMs >= sinceMs).map((card) => card.id) : []);

module.exports = { cardsOf, wordsOf, sameQuestion, openCardAsks, cardCovers, askCovered, cardMadeSince, newCardIds, matterCovered, sharesWord, otherMatter, quotedPhrasesOf };
