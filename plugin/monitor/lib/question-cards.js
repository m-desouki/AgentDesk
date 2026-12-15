// Does an open card already ask this question? For the session guard's "question with no card" check. No dependencies.
// The open cards are the decisions whose status is not closed (backlog/decisions) and the open user actions
// (<state>/user-actions.json). Two texts ask the same thing when most of the shorter one's words are in the other.
const fs = require('fs');
const path = require('path');
const { isClosedStatus } = require('./decisions');

const MIN_SHARED_WORDS = 2;
const MIN_SHARED_SHARE = 0.6;
const MAX_DECISION_FILES = 400;

// Words of two letters or more, lowercased; Arabic diacritics and tatweel are dropped, alef forms are folded.
const wordsOf = (text) => new Set((String(text || '').toLowerCase()
  .replace(/[\u064B-\u0652\u0640]/g, '').replace(/[\u0623\u0625\u0622]/g, '\u0627').replace(/\u0649/g, '\u064A').replace(/\u0629/g, '\u0647')
  .match(/[\p{L}\p{N}]{2,}/gu) || []));

const sameQuestion = (one, other) => {
  const a = wordsOf(one);
  const b = wordsOf(other);
  const [shorter, longer] = a.size <= b.size ? [a, b] : [b, a];
  if (!shorter.size) return false;
  let shared = 0;
  for (const word of shorter) if (longer.has(word)) shared++;
  return shared >= Math.min(MIN_SHARED_WORDS, shorter.size) && shared / shorter.size >= MIN_SHARED_SHARE;
};

const frontField = (front, key) => ((new RegExp(`^${key}:[ \\t]*(.*)$`, 'm').exec(front) || [])[1] || '').trim().replace(/^(['"])(.*)\1$/, '$2');

const openDecisionTitles = (backlogDir) => {
  const dir = path.join(backlogDir, 'decisions');
  let names = [];
  try { names = fs.readdirSync(dir).filter((name) => name.toLowerCase().endsWith('.md')).slice(-MAX_DECISION_FILES); } catch { return []; }
  const titles = [];
  for (const name of names) {
    let text = '';
    try { text = fs.readFileSync(path.join(dir, name), 'utf8'); } catch { continue; }
    const front = (/^---\n([\s\S]*?)\n---/.exec(text) || [])[1] || '';
    if (!isClosedStatus(frontField(front, 'status'))) titles.push(frontField(front, 'title'));
  }
  return titles.filter(Boolean);
};

const openUserActionTitles = (stateDir) => {
  let actions = {};
  try { actions = JSON.parse(fs.readFileSync(path.join(stateDir, 'user-actions.json'), 'utf8')); } catch { return []; }
  return Object.values(actions && typeof actions === 'object' ? actions : {})
    .filter((action) => action && typeof action === 'object' && action.status !== 'done' && action.status !== 'skipped')
    .map((action) => String(action.title || '')).filter(Boolean);
};

const openCardAsks = ({ backlogDir, stateDir }, question) => [...openDecisionTitles(backlogDir), ...openUserActionTitles(stateDir)].some((title) => sameQuestion(question, title));

module.exports = { wordsOf, sameQuestion, openCardAsks };
