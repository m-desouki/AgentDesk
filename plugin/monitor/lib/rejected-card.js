// A rejection by the owner stops the matter: card.js refuses another decision card for the same task until the owner asks for it in
// words (ownerAsked). Only a decision whose status says rejected holds; a superseded one holds nothing. A postponement is no
// rejection, though the page sends it as one, and a later accepted card on the task lifts the rejection.
const path = require('path');
const { decisionFiles, isChoiceStatus, isOfEarlierDecision, markedDecision } = require('./decisions');
const WORDS = require('./i18n-safe').match;
const { parseFrontmatter, fieldOf } = require('./frontmatter');
const { readFolderFile } = require('./project-file');
const { readStateJsonOr, readStateTextOr } = require('./state-file');
const { askedTasksOf, taskRefs } = require('./waiting-on');

// The explanations of old closed cards, moved out of details.json (lib/retention.js): id -> entry, the newest line of each.
const prunedDetails = (config) => {
  const entries = {};
  for (const line of readStateTextOr(path.join(config.archiveDir, 'details-pruned.jsonl'), '').split('\n')) {
    try { const row = JSON.parse(line); if (row?.id && row.entry) entries[row.id] = row.entry; } catch { /* an empty or broken line */ }
  }
  return entries;
};

// The click that rejected this decision, if it is on file (none: rejected in the chat, or the click is archived).
const rejectingClick = (requests, id, date) => requests
  .filter((row) => row.type === 'decide' && row.target === id && row.choice === 'rejected' && row.status !== 'superseded' && !isOfEarlierDecision(row, date))
  .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || ''))).pop();

// The option the owner took when they rejected: in the status ("rejected: Later"), else on the click, else, for Backlog.md 2
// (which keeps no words in the status), the last line of the "Decision" section when it is one of the card's own labels.
const takenOption = ({ status, text }, click, details) => {
  const said = /:\s*(.+)$/s.exec(status)?.[1] || click?.note;
  if (said) return String(said).trim();
  const last = (markedDecision(text) || '').split('\n').pop().trim();
  return (details?.options || []).some((option) => String(option?.label || '').trim() === last) ? last : '';
};

// The newest rejected decision still holding one of these tasks: { id, title, task, date, at }, or null. requests: the newest line
// of each request. Newest first: an accepted card frees its tasks from every earlier rejection.
const rejectedCard = (config, tasks, requests) => {
  if (!tasks.length) return null;
  const dir = path.join(config.backlogDir, 'decisions');
  const cards = [];
  for (const [id, name] of decisionFiles(dir)) {
    let text, front;
    try { text = readFolderFile(dir, name) || ''; front = parseFrontmatter(text); } catch { continue; } // one unreadable file stops no card
    const status = fieldOf(front, 'status');
    if (isChoiceStatus(status)) cards.push({ id, status, text, title: fieldOf(front, 'title'), date: fieldOf(front, 'date') });
  }
  if (!cards.some((card) => isChoiceStatus(card.status, 'rejected'))) return null;
  const details = { ...prunedDetails(config), ...readStateJsonOr(path.join(config.stateDir, 'details.json'), {}) };
  cards.sort((a, b) => b.id.localeCompare(a.id, 'en', { numeric: true }));
  let held = tasks;
  for (const { id, status, text, title, date } of cards) {
    const said = details[id]?.task;
    const about = askedTasksOf({ title, about: said ? taskRefs(said) : undefined });
    const task = about.find((each) => held.includes(each));
    if (!task) continue;
    if (isChoiceStatus(status, 'accepted')) { held = held.filter((each) => !about.includes(each)); continue; }
    const click = rejectingClick(requests, id, date);
    if (WORDS.postponeOption.test(takenOption({ status, text }, click, details[id]))) continue;
    return { id, title, date, task, at: String(click?.createdAt || '') };
  }
  return null;
};

module.exports = { rejectedCard };
