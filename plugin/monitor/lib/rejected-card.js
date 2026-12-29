// A rejection by the owner stops the matter: card.js refuses another decision card for the same task until the owner asks for it in
// words (ownerAsked). Only a decision whose status says rejected holds; a superseded one holds nothing. A postponement is no
// rejection, though the page sends it as one, and an accepted card on the task lifts the rejection. When
// both clicks are on file their times decide; else it lifts only when it carries ownerAsked and is the newer card.
const fs = require('fs');
const path = require('path');
const { decisionFiles, isChoiceStatus, isOfEarlierDecision, markedDecision, answeredStatus } = require('./decisions');
const { OPTION_KINDS } = require('./option-kind');
const WORDS = require('./i18n-safe').match;
const { parseFrontmatter, fieldOf } = require('./frontmatter');
const { latestRequests } = require('./open-requests');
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

// The newest line of each request, the closed ones moved to the archive included (lib/requests.js): the live file's lines win.
const allRequests = (archiveDir, live) => {
  let names = [];
  try { names = fs.readdirSync(archiveDir).filter((name) => /^requests-\d{4}-\d{2}\.jsonl$/.test(name)).sort(); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (!names.length) return live;
  const archived = latestRequests(names.map((name) => readStateTextOr(path.join(archiveDir, name), '')).join('\n'));
  return [...new Map([...archived, ...live].map((row) => [row.id, row])).values()];
};

// The click that answered this decision with that choice, if it is on file (none: answered in the chat, or the click is archived).
const answeringClick = (requests, id, date, choice) => requests
  .filter((row) => row.type === 'decide' && row.target === id && row.choice === choice && row.status !== 'superseded' && !isOfEarlierDecision(row, date))
  .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || ''))).pop();
const timeOfClick = (click) => String(click?.createdAt || '');

// The option the owner took when they rejected: in the status ("rejected: Later"), else on the click, else, for Backlog.md 2
// (which keeps no words in the status), the last line of the "Decision" section when it is one of the card's own labels.
const takenOption = ({ status, text }, click, details) => {
  const said = /:\s*(.+)$/s.exec(status)?.[1] || click?.note;
  if (said) return String(said).trim();
  const last = (markedDecision(text) || '').split('\n').pop().trim();
  return (details?.options || []).some((option) => String(option?.label || '').trim() === last) ? last : '';
};

// Did taking that option only put the choice off? The card's own kind says it; an option without one is read from its words.
// The status holds a label as answeredStatus writes it (spaces collapsed, secrets hidden), so both forms are looked for.
const isPostponed = (taken, details) => {
  const written = (label) => answeredStatus({ choice: 'rejected', note: label }, details).replace(/^rejected(: )?/, '');
  const option = (details?.options || []).find((each) => {
    const label = String(each?.label || '').trim();
    return label && (label === taken || written(label) === taken);
  });
  return OPTION_KINDS.includes(option?.kind) ? option.kind === 'later' : WORDS.postponeOption.test(taken);
};

// The newest rejected decision still holding one of these tasks: { id, title, task, date, at }, or null. requests: the newest line
// of each request. Cards are taken by number, but two can be open at once, so "later" is told by the clicks.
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
  const clicks = allRequests(config.archiveDir, requests);
  cards.sort((a, b) => b.id.localeCompare(a.id, 'en', { numeric: true }));
  const aboutOf = ({ id, title }) => askedTasksOf({ title, about: details[id]?.task ? taskRefs(details[id].task) : undefined });
  const accepted = cards.filter((card) => isChoiceStatus(card.status, 'accepted')).map((card) => ({
    about: aboutOf(card),
    ownerAsked: Boolean(details[card.id]?.ownerAsked),
    id: card.id,
    at: timeOfClick(answeringClick(clicks, card.id, card.date, 'accepted')),
  }));
  for (const card of cards.filter((each) => isChoiceStatus(each.status, 'rejected'))) {
    const { id, status, text, title, date } = card;
    const click = answeringClick(clicks, id, date, 'rejected');
    const at = timeOfClick(click);
    const lifts = (yes) => (at && yes.at ? yes.at > at : yes.ownerAsked && yes.id.localeCompare(id, 'en', { numeric: true }) > 0);
    const task = aboutOf(card).find((each) => tasks.includes(each) && !accepted.some((yes) => yes.about.includes(each) && lifts(yes)));
    if (!task || isPostponed(takenOption({ status, text }, click, details[id]), details[id])) continue;
    return { id, title, date, task, at };
  }
  return null;
};

module.exports = { rejectedCard, isPostponed };
