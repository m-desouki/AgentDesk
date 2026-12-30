// Finds what a message hands to the owner without a question mark and without an instruction: something that waits on them
// ("TASK-7 needs your decision") and offers ("if you'd like to finish it, …"). The session guard asks for a card for each.
// It also finds work the message leaves for later without naming a task (unrecordedWorkOf).
// Questions are found in lib/turn-analysis.js, instructions in lib/owner-steps.js. No dependencies; the word lists live in
// owner-steps-data.js.
const D = require('./owner-steps-data');
const { normalizeWord, withoutWayBack } = require('./owner-steps');
const { trackerIdsOf } = require('./tracker-ids');

const MAX_ASKS = 5;
const MAX_CHARS = 160;
const MAX_LINE = 2000; // the rest of a longer line is not read, so no pattern gets slow on it
const CODE_BLOCK = /^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1/gm; // a fence opens a line (as in owner-steps.js)
const SENTENCE_END = /(?<=[.!?\u061F])\s+(?=\S)/;
const QUOTED = /«[^«»\n]*»|\u201c[^\u201c\u201d\n]*\u201d|"[^"\n]*"/g;
// 'like this'; an apostrophe between two letters is part of a word.
const SINGLE_QUOTED = /(?<![\p{L}\p{N}])['\u2018](?:[^'\u2018\u2019\n]|(?<=\p{L})['\u2019](?=\p{L}))*['\u2019](?![\p{L}\p{N}])/gu;
const HOW_TO = new Set(D.HOW_TO_VERBS.map(normalizeWord));

const fold = (text) => text.toLowerCase().replace(/[\u064B-\u0652\u0640]/g, '').replace(/[\u0623\u0625\u0622]/g, '\u0627')
  .replace(/\u0649/g, '\u064A').replace(/\u0629/g, '\u0647').replace(/['\u2019`*_]/g, '').replace(/\s+/g, ' ');

// "* ", "•", "2." and "2)" read as a "- " bullet: fold() drops "*", and a sentence would end after "2.".
const LIST_MARKER = /^(?:[-*+•]|\p{Nd}{1,3}[.)])\s+/u;

// Quotes, table rows and code are not the message's own words.
const sentencesOf = (text) => text.replace(CODE_BLOCK, '').split(/[\n\r\u2028\u2029]/).map((line) => line.trim().slice(0, MAX_LINE).replace(LIST_MARKER, '- '))
  .filter((line) => line && !/^[>|]/.test(line)).flatMap((line) => line.split(SENTENCE_END));

const isHowTo = (folded) => HOW_TO.has(normalizeWord((/[,\u060C]\s*([^\s,\u060C]+)/.exec(folded) || [])[1]));

// What stands inside quotes or inline code is a name, not the message's own words.
const ownWords = (sentence) => fold(sentence.replace(/`[^`\n]*`/g, ' code ').replace(QUOTED, '«»').replace(SINGLE_QUOTED, '«»'));

// The phrase as it is written: fold() changes case, letters and marks, so the quote that folds to it is looked for in the sentence.
const phraseOf = (sentence) => {
  const folded = ((D.TYPE_PHRASE.exec(fold(sentence)) || [])[1] || '').trim();
  if (!folded) return '';
  const written = [...sentence.matchAll(/[«"\u201c]([^»"\u201d]+)[»"\u201d]/g)].map((found) => found[1].trim()).find((quote) => fold(quote).trim() === folded);
  return written || folded;
};

const unlisted = (sentence) => sentence.replace(/^- /, '').slice(0, MAX_CHARS);

// The clauses the text between two positions lies in.
const clausesAround = (text, marks, from, to) => {
  const before = marks.filter((mark) => mark.end <= from).pop();
  const after = marks.find((mark) => mark.start >= to);
  return text.slice(before ? before.end : 0, after ? after.start : text.length);
};
const MAX_TRIES = 50; // places looked at in one sentence

// Whether the pattern finds an ask that its own clause does not deny ("nothing is needed from you").
const asksWith = (pattern, text, marks) => {
  const search = new RegExp(pattern.source, `${pattern.flags}g`);
  for (let tries = 0; tries < MAX_TRIES; tries++) {
    const found = search.exec(text);
    if (!found) return false;
    const from = found.index + found[0].search(/[\p{L}\p{N}]/u); // the match can begin with the comma before its clause
    if (!D.DENIED.test(clausesAround(text, marks, from, found.index + found[0].length))) return true;
    search.lastIndex = from + 1;
  }
  return false;
};

const partKindOf = (part) => {
  if (D.LATER.test(part)) return '';
  const marks = [...part.matchAll(D.CLAUSE_MARK)].map((mark) => ({ start: mark.index, end: mark.index + mark[0].length }));
  if (asksWith(D.WAITS, part, marks) || (D.OWED_HEAD.test(part) && !D.DENIED.test(part))) return 'waits';
  return asksWith(D.OFFERS, part, marks) && (!isHowTo(part) || D.SIGN_OFF.test(part)) ? 'offer' : '';
};
const withoutArrived = (own) => (D.IN_DOUBT.test(own) ? own : own.replace(D.RECEIVED, ' '));
const askKindOf = (sentence) => {
  const kinds = withoutArrived(ownWords(sentence)).replace(D.NARRATED, '').replace(D.EXPLAINED, '').replace(D.COORDINATOR_WAITS, '').replace(D.NONE_WAITS, 'x').split(D.PART_MARK).map((part) => partKindOf(part.trimStart()));
  return ['waits', 'offer'].find((kind) => kinds.includes(kind)) || '';
};

// [{ kind: waits | offer, text, phrase }]; phrase: the words the owner is told to type, '' when none.
const ownerAsksOf = (text) => {
  const source = withoutWayBack(text);
  if (source.includes(D.NO_STEP_MARKER)) return [];
  const asks = [];
  for (const sentence of sentencesOf(source)) {
    const kind = askKindOf(sentence);
    if (kind) asks.push({ kind, text: unlisted(sentence), phrase: phraseOf(sentence) });
    if (asks.length === MAX_ASKS) break;
  }
  return asks;
};

// The first sentence that leaves work for later in a message that names no tracked item; '' when there is none.
const unrecordedWorkOf = (text) => {
  const source = String(text || '');
  if (trackerIdsOf(source).length || source.includes(D.NO_STEP_MARKER)) return '';
  return unlisted(sentencesOf(source).find((sentence) => D.LEFT_FOR_LATER.test(ownWords(sentence))) || '');
};

// Whether a section title that ends in a question mark still asks the owner. following: the lines under it.
const titleAsksOwner = (title, following) => {
  const own = fold(title).replace(/^[\s#>+.\d)-]+/, '');
  if (D.ASKS_THE_OWNER.test(own)) return true;
  const lines = following.map((line) => line.trim()).filter(Boolean);
  if (lines.length && D.WAITS_FOR_ANSWER.test(fold(lines[0]).trim())) return true;
  return D.CHOICE_TITLE.test(own) && !D.TELLS_OF_THE_PAST.test(own) && lines.every((line) => /^(?:[-*+•]|\p{Nd}+[.)]|[A-Da-d][.)])\s/u.test(line));
};

// A question to the owner that does not end its line: "Do you approve the release? Everything else is ready." The hook reads the end
// of a line for any question; inside a line most questions are rhetorical, so only one in the owner's own words counts.
// line: its quoted words and code already taken out.
const askedInside = (line) => {
  const sentences = line.split(SENTENCE_END);
  return sentences.slice(0, -1).some((sentence, at) => /[?\u061F][\s*_)\]]*$/.test(sentence)
    && D.ASKS_THE_OWNER.test(fold(sentence).replace(/^[\s#>+.\d)-]+/, ''))
    && !D.ANSWERED_AT_ONCE.test(fold(sentences[at + 1]).trim()));
};

module.exports = { MAX_CHARS, ownerAsksOf, unrecordedWorkOf, titleAsksOwner, askedInside };
