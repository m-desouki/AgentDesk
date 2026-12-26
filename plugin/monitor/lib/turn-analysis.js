// What a message leaves with the owner, for the session guard (hooks/session-guard.js): the line that asks a question, the questions
// and asks of a turn, how many things they are, and what the guard says about each. Pure: no files, no cards (lib/question-cards.js
// says what a card covers).
const { cliCommand } = require('./cli-command');
const { sameQuestion, otherMatter, sharesWord } = require('./question-cards');
const { quotable } = require('./plain-name');
const { ownerAsksOf, titleAsksOwner, askedInside } = require('./owner-asks');
const { BARE_APPROVAL, BARE_GO_AHEAD, ADDED_MATTER, BEFORE_A_LOSS, CLEARS } = require('./owner-steps-data');

// The first line of the text that asks something: it ends in ? or the Arabic question mark once markdown, quotes and brackets are stripped,
// or a sentence inside it asks the owner for permission or a choice (askedInside, lib/owner-asks.js).
// Code blocks, quoted lines and table rows do not count, nor a question inside «…», "…", “…” or `…` (a quoted title such as
// «Is the pin in place?» is a name, not a question to the owner: 0.2.36).
// Nor a section title of an answer: a markdown heading, or a line that is all bold, with text after it that answers or
// explains it (0.2.51). A title that asks the owner for permission or a choice stays a question (titleAsksOwner), and so does
// one that is the last line of the message.
const MAX_LINE = 2000; // only the end of a longer line is read: the question mark is there
const MAX_UNDER_TITLE = 60; // lines read under a title: enough for the options of a choice, and thousands of titles stay fast
const QUOTED_SPANS = /«[^«»\n]*»|“[^“”\n]*”|"[^"\n]*"|`[^`\n]*`/g;
const HEADING = /^(?:(?:[-*+]|\p{Nd}+[.)])\s+)?#{1,6}\s/u;
const BOLD_LINE = /^(?:(?:[-*+]|\p{Nd}+[.)])\s+)?(?:\*\*(?:[^*]|\*(?!\*))+\*\*|__(?:[^_]|_(?!_))+__)\s*:?$/u;
const isTitle = (line) => HEADING.test(line) || BOLD_LINE.test(line);
const questionLineOf = (text) => {
  // A code block asks nothing, but it is still text under a title, so a mark stays in its place.
  const lines = String(text || '').replace(/(```|~~~)[\s\S]*?\1/g, '\n$1\n').split('\n').map((raw) => raw.trim());
  const lastFilled = lines.reduce((last, line, at) => (line ? at : last), -1);
  for (const [at, line] of lines.entries()) {
    if (!line || line.startsWith('>') || line.startsWith('|') || line === '~~~') continue;
    if (at < lastFilled && isTitle(line) && !titleAsksOwner(line, lines.slice(at + 1, at + 1 + MAX_UNDER_TITLE))) continue;
    const own = line.slice(-MAX_LINE).replace(QUOTED_SPANS, ' ');
    const bare = own.replace(/[\s*_)\]»"'”’.:!\u060C,;-]+$/u, '');
    if ((/[?\u061F]$/.test(bare) && !/https?:\/\/\S*\?$/.test(bare)) || askedInside(own)) return line.slice(0, 160);
  }
  return '';
};

// What the current turn shows: the question asked (if any) and the other asks. Whether a card was made is read from the cards
// themselves (lib/question-cards.js), not from the tool calls: a call can fail, or be about something else (0.2.51).
// A wrap-up ask is the host app's question box: a question to the owner like any other, so it needs a card too (rule 7 of the skill).
// The same question repeated in the closing text is one question, not two; a box that asks something else is a second question.
const turnFacts = (event, { asked = '', wrapUps = [] }) => {
  const lastText = typeof event.last_assistant_message === 'string' ? event.last_assistant_message : '';
  const fromText = questionLineOf(lastText);
  const wrapUp = wrapUps.length ? String(wrapUps[wrapUps.length - 1]) : '';
  const first = (fromText && { line: fromText, text: fromText }) || (asked && { line: `AskUserQuestion: ${asked.slice(0, 120)}`, text: asked }) || null;
  const boxed = wrapUp && !(first && sameQuestion(wrapUp, first.text)) ? { line: `wrap-up ask: ${wrapUp.slice(0, 120)}`, text: wrapUp } : null;
  const asks = ownerAsksOf(lastText).filter((ask) => !sameQuestion(wrapUp, ask.text)); // the box's question is checked as a question
  return { questions: [first, boxed].filter(Boolean), asks, lastText };
};
// AskUserQuestion: { questions: [{ question }] } (or an older { question })
const askedText = (input) => String(input.question || (Array.isArray(input.questions) && input.questions[0] && input.questions[0].question) || input.ask || '');

const questionText = (question) => `Your message asks the owner a question ("${quotable(question)}") but no decision or user-action card was made in this turn. The owner follows the monitor, not the chat: create the card now (monitor_decision_create for a choice, monitor_user_action_open for a step or a typed answer), then end the turn with one line that names the card, without repeating the question or its options. If an open card already asks it, name that card in one line. If it is not a question to the owner, end the turn.`;

const stepText = (step) => `Your message asks the owner to do a step by hand (${quotable(step)}) but no user-action card was made in this turn. The owner follows the monitor, not the chat: open one with monitor_user_action_open, then end the turn. If it is not a step for the owner, just end the turn, with nothing added to the message.`;

const LIST_MARK = /^\s*(?:[-*+•]|\p{Nd}+[.)])\s+/u; // the reminder puts its own

// How many things the message leaves with the owner: one line read two ways (a question, a step, an ask) is one, whole or a sentence of
// it. An ask that stands beside the question in that line and is about another matter counts for itself.
const bare = (line) => line.replace(LIST_MARK, '').replace(/\s+/g, ' ').trim();
const oneLine = (one, other) => one.includes(other) || other.includes(one);
const questionSentencesOf = (line) => line.split(/(?<=[.!?\u061F])\s+/).filter((sentence) => /[?\u061F][\s*_)\]"'\u00BB\u201D]*$/.test(sentence)).join(' ');
const fold = (text) => String(text).toLowerCase().replace(/[\u064B-\u0652\u0640]/g, '').replace(/[\u0623\u0625\u0622]/g, '\u0627').replace(/\u0649/g, '\u064A').replace(/\u0629/g, '\u0647');
const besideQuestion = (ask, question) => {
  if (!question.includes(ask)) return false;
  const others = questionSentencesOf(question.replace(ask, ' '));
  if (!others || (BARE_APPROVAL.test(fold(ask)) && BARE_GO_AHEAD.test(fold(others)))) return false;
  return otherMatter(ask, others);
};

const thingCount = (questions, step, asks) => {
  const lines = [...questions, step].filter(Boolean).map(bare);
  const apart = asks.map(bare).filter((ask) => lines.some((line) => besideQuestion(ask, line)));
  const rest = [...lines, ...asks.map(bare).filter((ask) => !apart.includes(ask))]
    .reduce((kept, line) => (kept.some((other) => oneLine(other, line)) ? kept : [...kept, line]), []);
  return rest.length + apart.length;
};
const asksText = (asks) => `Your message leaves something with the owner that no card shows:\n${asks.map((ask) => `- ${quotable(ask.text.replace(LIST_MARK, ''))}`).join('\n')}\nThe owner follows the monitor, not the chat. For each one: open a card (monitor_decision_create for a choice, also when it is optional; monitor_user_action_open for a step, with the exact words in its phrase field when words must be typed), or name the open card that already covers it. Then end the turn with one line that names the card. If it is not for the owner, just end the turn, with nothing added to the message.`;

// Where a cap on open tasks is set, a task is made through the plugin (hooks/guard-task.js refuses the other way).
const laterText = (line, capped) => `Your message leaves work for later ("${quotable(line)}") but names no task. What stays only in the chat is forgotten: record it now (${capped ? cliCommand('task new "title" -d "description"') : 'backlog task create'}, or backlog draft create for an idea), or find the task that already holds it, then end the turn and name its id. If nothing is left to do, just end the turn, with nothing added to the message.`;

// Whether an ask beside a question names a matter of its own that no card shows: its words are in neither the question nor any
// card. A decision waited for before a removal is one only when neither the question nor any card names a removal at all.
// null: not one of these two shapes, so the rules of lib/question-cards.js decide.
const hiddenMatter = (message, ask, cards) => {
  const line = String(message).split('\n').find((candidate) => candidate.includes(ask.text));
  const others = line ? questionSentencesOf(line.replace(ask.text, ' ')) : '';
  if (!others) return null;
  const own = fold(ask.text);
  const added = (ADDED_MATTER.exec(own) || [])[1];
  const loss = (BEFORE_A_LOSS.exec(own) || [])[1];
  const matter = added || loss;
  if (!matter) return null;
  const texts = cards.map((card) => `${card.title}\n${card.text}`);
  if (!added && [others, ...texts].some((text) => CLEARS.test(fold(text)))) return null;
  return [others, ...texts].every((text) => !sharesWord(matter, text));
};

module.exports = { questionLineOf, turnFacts, askedText, thingCount, questionText, stepText, asksText, laterText, hiddenMatter };
