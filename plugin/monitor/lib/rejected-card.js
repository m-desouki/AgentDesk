// A rejection by the owner stops the matter: card.js refuses another decision card for the same task until the owner asks for it in
// words (ownerAsked). Only a decision whose status says rejected holds; an accepted or superseded one holds nothing.
const path = require('path');
const { decisionFiles, isChoiceStatus, isOfEarlierDecision } = require('./decisions');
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

// When the owner's click rejected this decision, or '' (rejected in the chat, or the click is archived).
const rejectedAt = (requests, id, date) => requests
  .filter((row) => row.type === 'decide' && row.target === id && row.choice === 'rejected' && row.status !== 'superseded' && !isOfEarlierDecision(row, date))
  .map((row) => String(row.createdAt || '')).sort().pop() || '';

// The newest rejected decision about one of these tasks: { id, title, task, date, at }, or null. requests: the newest line of each request.
const rejectedCard = (config, tasks, requests) => {
  if (!tasks.length) return null;
  const dir = path.join(config.backlogDir, 'decisions');
  const rejected = [];
  for (const [id, name] of decisionFiles(dir)) {
    let front;
    try { front = parseFrontmatter(readFolderFile(dir, name) || ''); } catch { continue; } // one unreadable file stops no card
    if (isChoiceStatus(fieldOf(front, 'status'), 'rejected')) rejected.push({ id, title: fieldOf(front, 'title'), date: fieldOf(front, 'date') });
  }
  if (!rejected.length) return null;
  const details = { ...prunedDetails(config), ...readStateJsonOr(path.join(config.stateDir, 'details.json'), {}) };
  rejected.sort((a, b) => b.id.localeCompare(a.id, 'en', { numeric: true }));
  for (const card of rejected) {
    const said = details[card.id]?.task;
    const task = askedTasksOf({ title: card.title, about: said ? taskRefs(said) : undefined }).find((id) => tasks.includes(id));
    if (task) return { ...card, task, at: rejectedAt(requests, card.id, card.date) };
  }
  return null;
};

module.exports = { rejectedCard };
