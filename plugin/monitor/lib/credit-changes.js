// The owner's changes of the settings of Console credit, as facts for the coordinator's session: what the monitor server writes into requests.jsonl
// once such a change holds, and how the button watcher (watch-buttons.js) and the prompt hook (hooks/session-guard.js) say it. Pure, no I/O.
//
//   isCreditChange(type)      one of the types below. No click of the page can send them: only the server writes them (lib/credit-service.js onChange)
//   creditChangeText(row)     { type, target, choice, note } in words, or '' when a value is none of ours: nothing of a row is repeated unchecked
//   foldChanges(rows)         several changes of one setting as one, the newest, in the order they came. Of the limit the first old one is kept, and what
//                             ended where it began is left out
//   isYoung(row, now)         made just now: another change of the same setting may follow
//
//   type                target                    choice      note
//   set_credit          on | off | stopped        the limit   what is left of it      (these two only with on)
//   set_credit_limit    the new limit             the old one what is left
//   set_credit_source   credit | plan | share
//   set_credit_share    one of SHARES
//   set_credit_at_once  how many at once
//   set_credit_key      added | removed                       never a part of the key, nor its name
const { SOURCES, SHARES } = require('./scheduler/credit-share');
const { isLimit, isAtOnce } = require('./credit-spend');

const SETTLE_MS = 3000;
const numberOf = (value) => (/^\d{1,5}(?:\.\d{1,2})?$/.test(String(value ?? '')) ? Number(value) : NaN);
const isMoney = (value) => numberOf(value) >= 0;
const LOOK = 'look at next and the credit now, and start what fits';
const SWITCH = {
  on: ({ choice, note }) => (isLimit(numberOf(choice)) && isMoney(note) ? `the owner said yes: work on Console credit is on, up to $${choice} for this key, $${note} left; ${LOOK}` : ''),
  off: () => 'work on Console credit is off',
  stopped: () => 'the owner stopped the work on Console credit; it needs a new yes on the page',
};
const SOURCE = { credit: 'work goes to Console credit first', plan: 'work goes to the subscription first', share: 'work is shared between the subscription and Console credit' };
const KEY = { added: 'a Console key was saved; work on the credit needs the owner\'s yes for it', removed: 'the Console key is gone, so nothing runs on the credit' };
const pick = (words) => ({ target }) => (Object.hasOwn(words, target) ? words[target] : '');
const TEXTS = {
  set_credit: (row) => (Object.hasOwn(SWITCH, row.target) ? SWITCH[row.target](row) : ''),
  set_credit_limit: ({ target, choice, note }) => (isLimit(numberOf(target)) && isMoney(choice) && isMoney(note)
    ? `the spending limit of Console credit went from $${choice} to $${target}, $${note} left${numberOf(target) > numberOf(choice) ? `; ${LOOK}, also what waited because the money left did not cover it` : ''}` : ''),
  set_credit_source: pick(SOURCE),
  set_credit_share: ({ target }) => (SHARES.includes(numberOf(target)) ? `with shared work, ${target} of 10 tasks go to Console credit` : ''),
  set_credit_at_once: ({ target }) => (isAtOnce(numberOf(target)) ? `at most ${target} at once on Console credit` : ''),
  set_credit_key: pick(KEY),
};
const isCreditChange = (type) => Object.hasOwn(TEXTS, type);
const creditChangeText = (row) => (isCreditChange(row.type) ? TEXTS[row.type](row) : '');

const foldChanges = (rows) => {
  const first = new Map();
  for (const row of rows) if (!first.has(row.type)) first.set(row.type, row);
  const isLast = (row, at) => !rows.slice(at + 1).some((later) => later.type === row.type);
  return rows.filter(isLast)
    .map((row) => (row.type === 'set_credit_limit' ? { ...row, choice: first.get(row.type).choice } : row))
    .filter((row) => row.type !== 'set_credit_limit' || String(row.choice) !== String(row.target));
};
const isYoung = (row, now) => { const age = now - Date.parse(row.createdAt); return age >= 0 && age < SETTLE_MS; };

module.exports = { isCreditChange, creditChangeText, foldChanges, isYoung };
