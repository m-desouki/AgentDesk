// Finds a step asked of the owner (an instruction, not a question) in an assistant message, for the session guard's
// "step with no card" check. No dependencies; the word lists live in owner-steps-data.js.
//
// A small heuristic on purpose (no ready-made library fits a per-language first-word rule). A line counts when, after any
// bullet, number, checkbox or bold marker and any lead-in ("please", "then", "you need to"), its first word is an
// imperative verb and at least one more word follows. It does not count when:
//   - that word is a condition, a suggestion or a past-tense / first-person form;
//   - it is spelled with a hamza and the same sentence has a first-person cue, so it reads "I open", not "open";
//   - it is also a noun, and nothing after it makes it an order ("the work of the next release …", isNounHere);
//   - the first word ends in ":", or the second does and more words follow ("Review verdict: PASS");
//   - the second word is a number or status wording ("Run 3 of 5 passed", "Open issues remain");
//   - one of the two words after the verb is a status word ("Check passed", "Save button now works").
// A second word that is a determiner or pronoun ("the", "this", "it") lifts the last three: the verb has an object.
// A fenced shell block counts as a step too, unless the line before it is the agent's own narration. Other code, inline code,
// quotes, headings and table rows are skipped. A message containing the no-step marker is never flagged.
const D = require('./owner-steps-data');

const MIN_WORDS = 2;
const MAX_LINE_CHARS = 160;
const LINE_PREFIX = /^(?:[-*+•]\s+|\d+[.)]\s+|\[[ xX]\]\s+|[*_\s])+/u;
const QUOTE_START = /^(?:>|["“”‘«»])/u;
const FENCE = /^[ \t]*(```|~~~)([^\n]*)\n([\s\S]*?)^[ \t]*\1/gm;

// Arabic marks and tatweel are dropped so a verb with diacritics matches its plain form; alef forms folded; apostrophes dropped so "I'll" is "ill".
const normalizeWord = (word) => String(word || '').toLowerCase()
  .replace(/[\u064B-\u0652\u0640]/g, '').replace(/[\u0623\u0625\u0622]/g, '\u0627').replace(/['’`]/g, '')
  .replace(/[\s*_:,.\u060C\u061B!\u061F?]+$/u, '');
const wordSet = (words) => new Set(words.map(normalizeWord));

const LEAD_WORDS = wordSet(D.LEAD_IN_WORDS);
const LEAD_PHRASES = D.LEAD_IN_PHRASES.map((phrase) => phrase.split(' ').map(normalizeWord));
const SKIP_WORDS = wordSet([...D.CONDITION_WORDS, ...D.SUGGESTION_WORDS, ...D.OWN_ACTION_WORDS]);
const FIRST_PERSON = wordSet(D.FIRST_PERSON_WORDS);
const DETERMINERS = wordSet(D.DETERMINERS);
const STATUS_SECOND = wordSet(D.STATUS_SECOND_WORDS);
const STATUS_WORDS = wordSet(D.STATUS_WORDS);
const SKIP_PHRASES = D.SKIP_PHRASES.map((phrase) => phrase.split(' ').map(normalizeWord));

// The verbs that count: the built-ins plus the project's "verbs", minus its "skipVerbs" (each { ar, en }).
const stepVerbSetOf = ({ verbs, skipVerbs } = {}) => {
  const listed = (lists) => Object.values(lists || {}).flat();
  const never = wordSet(listed(skipVerbs));
  return new Set([...wordSet([...listed(D.STEP_VERBS), ...listed(verbs)])].filter((word) => !never.has(word)));
};

// Raw words of a line without its bullet, and the position after any lead-in words/phrases; presentForm: a phrase was dropped.
const stripLeadIns = (words) => {
  let start = 0;
  let presentForm = false;
  for (let moved = true; moved && start < words.length;) {
    moved = false;
    const phrase = LEAD_PHRASES.find((parts) => parts.every((part, index) => normalizeWord(words[start + index]) === part));
    if (phrase) { start += phrase.length; presentForm = true; moved = true; } else if (LEAD_WORDS.has(normalizeWord(words[start]))) { start += 1; moved = true; }
  }
  return { rest: words.slice(start), presentForm };
};

// The verb a word stands for: itself, or after a lead-in phrase its present form (present tense "you open" becomes the imperative).
const verbOf = (word, stepVerbs, presentForm) => {
  const plain = normalizeWord(word);
  if (stepVerbs.has(plain)) return plain;
  if (!presentForm || !plain.startsWith('\u062A')) return '';
  return [plain.slice(1), `\u0627${plain.slice(1)}`].find((candidate) => stepVerbs.has(candidate)) || '';
};

const reportsStatus = (rest) => {
  const later = rest.slice(1).map(normalizeWord);
  const nearby = later.slice(0, 2);
  const from = later.indexOf('\u0645\u0646');
  return nearby.some((word) => STATUS_WORDS.has(word)) || (from >= 0 && later.indexOf('\u0627\u0644\u0649', from) > from);
};

// A verb that starts with a raw alef-hamza is "I ..." when the rest of its sentence also speaks in the first person: a cue word,
// a future "I will" (seen + alef-hamza), or "and I ..." with a verb whose order has no alef, so the hamza can only mean "I".
const speaksOfSelf = (words, stepVerbs) => {
  if (!words[0].startsWith('\u0623')) return false;
  const end = words.findIndex((word) => /[.!?\u061F]$/u.test(word));
  return words.slice(1, end < 0 ? words.length : end + 1).some((word) => {
    const joined = word.startsWith('\u0648\u0623') ? normalizeWord(word.slice(2)) : '';
    return FIRST_PERSON.has(normalizeWord(word)) || /^[\u0648\u0641]?\u0633\u0623\p{L}{2}/u.test(word) || (stepVerbs.has(joined) && !joined.startsWith('\u0627'));
  });
};

// Folded as the word lists are, with the final ya and ta marbuta too.
const foldWord = (word) => normalizeWord(word).replace(/\u0649$/, '\u064A').replace(/\u0629$/, '\u0647');
const foldedSet = (words) => new Set(words.map(foldWord));
const NOUN_VERBS = new Map(Object.entries(D.NOUN_VERBS).map(([word, { objects }]) => [normalizeWord(word), { objects: objects && foldedSet(objects) }]));
const NEWS_VERBS = foldedSet(D.NEWS_VERBS);
const REFLEXIVE_ORDERS = foldedSet(D.REFLEXIVE_ORDERS);
const NEW_SUBJECT = foldedSet(D.NEW_SUBJECT);
const isNewsVerb = (word) => NEWS_VERBS.has(word) || (/^\u0627\u062A\p{L}{3,}$/u.test(word) && !REFLEXIVE_ORDERS.has(word));

// The first word is a noun here ("the work of …"), not the order it is spelled like.
const isNounHere = (words) => {
  const noun = NOUN_VERBS.get(normalizeWord(words[0]));
  if (!noun || words[0].includes('\u0651')) return false;
  const end = words.findIndex((word, index) => index > 0 && /[.,;:!?\u060C\u061B\u061F][*_]*$/u.test(word));
  const clause = words.slice(1, end < 0 ? words.length : end + 1).map(foldWord);
  const other = clause.findIndex((word) => NEW_SUBJECT.has(word));
  if ((other < 0 ? clause : clause.slice(0, other)).some(isNewsVerb)) return true;
  return Boolean(noun.objects) && !clause.some((word) => noun.objects.has(word) || /^[a-z./]/.test(word));
};

const isStepLine = (line, stepVerbs) => {
  if (!line || line.startsWith('|') || QUOTE_START.test(line)) return false;
  const { rest, presentForm } = stripLeadIns(line.replace(LINE_PREFIX, '').split(/\s+/).filter(Boolean));
  const objectFollows = rest.length > 1 && DETERMINERS.has(normalizeWord(rest[1]));
  if (rest.length < MIN_WORDS || /:$/.test(rest[0]) || (rest.length > 2 && !objectFollows && /:$/.test(rest[1]))) return false;
  const verb = verbOf(rest[0], stepVerbs, presentForm);
  if (!verb || SKIP_WORDS.has(verb) || speaksOfSelf(rest, stepVerbs) || isNounHere(rest) || D.DUE_TO.test(rest.slice(0, 2).map(foldWord).join(' '))) return false;
  if (SKIP_PHRASES.some((parts) => parts.every((part, index) => normalizeWord(rest[index]) === part))) return false;
  const second = normalizeWord(rest[1]);
  return objectFollows || (!/^\d/.test(second) && !STATUS_SECOND.has(second) && !reportsStatus(rest));
};

// The line before a block is the agent's narration: it starts with a past-tense / first-person word or only describes the command.
// A line that is itself a step ("Run this and check the output:") is never narration.
const isNarration = (line, stepVerbs) => {
  const { rest } = stripLeadIns(line.replace(LINE_PREFIX, '').split(/\s+/).filter(Boolean));
  if (rest.length > 0 && SKIP_WORDS.has(normalizeWord(rest[0]))) return true;
  if (isStepLine(line, stepVerbs)) return false;
  return D.NARRATION_CUES.test(line.split(/\s+/).map(normalizeWord).join(' ')) || D.RAW_NARRATION_CUE.test(line);
};

// A shell-tagged block, or an untagged block after a step line, unless the line before it is the agent's own narration.
// The first command line of the first such block.
const shellStepOf = (text, stepVerbs) => {
  for (const match of text.matchAll(FENCE)) {
    const tag = match[2].trim().toLowerCase();
    const body = match[3].split('\n').map((line) => line.trim()).find(Boolean);
    if (!body) continue;
    const before = text.slice(0, match.index).split('\n').map((line) => line.trim()).filter(Boolean).pop() || '';
    const shell = D.SHELL_TAGS.includes(tag);
    if (shell ? !isNarration(before, stepVerbs) : (!tag && isStepLine(before, stepVerbs))) return `\`${body}\``.slice(0, MAX_LINE_CHARS);
  }
  return '';
};

// The message without the sentences that only say how to get AgentDesk back (WAY_BACK in owner-steps-data.js).
const withoutWayBack = (text) => {
  const source = String(text || '');
  return source.includes('/agentdesk:') ? source.replace(D.WAY_BACK, '') : source;
};

// The first line (or shell command) of the text that is a step for the owner, or '' when there is none.
// options: { verbs, skipVerbs } from the project's "ownerSteps" config; null or missing means the built-ins.
const ownerStepLineOf = (text, options) => {
  const source = withoutWayBack(text);
  if (source.includes(D.NO_STEP_MARKER)) return '';
  const stepVerbs = stepVerbSetOf(options || {});
  const shell = shellStepOf(source, stepVerbs);
  if (shell) return shell;
  const prose = source.replace(new RegExp(FENCE.source, 'gm'), '').replace(/`[^`\n]*`/g, '');
  const line = prose.split('\n').map((raw) => raw.trim()).find((candidate) => isStepLine(candidate, stepVerbs));
  return line ? line.slice(0, MAX_LINE_CHARS) : '';
};

module.exports = { ownerStepLineOf, normalizeWord, withoutWayBack };
