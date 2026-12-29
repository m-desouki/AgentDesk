// Decisions (backlog/decisions/*.md): when one counts as closed, what its file says now, and which click was applied to it.
const fs = require('fs');
const path = require('path');
const { readStateJsonOr } = require('./state-file');
const { updateJson } = require('./safe-write');
const { redact } = require('./redact');
const { parseFrontmatter, fieldOf } = require('./frontmatter');
const { timeOf } = require('./backlog-time');
const { clickedBefore } = require('./owner-wait');
const { readFolderFile } = require('./project-file');

// A decision's status is free text in the backlog CLI (`backlog decision edit <id> -s <status>`). It is closed when the status
// starts with one of these words ("accepted", "Rejected", "accepted in chat", "done"); anything else is still open.
const CLOSED_DECISION = /^\s*(accepted|approved|rejected|declined|superseded|done|closed|resolved|answered|cancelled|canceled|withdrawn)(?![\w-])/i;
const isClosedStatus = (status) => CLOSED_DECISION.test(String(status || ''));
// The two statuses that stand for a choice, the words a click writes and their synonyms. choice: 'accepted' or 'rejected' to ask
// for that one; left out, either counts.
const CHOICE_WORDS = { accepted: /^\s*(accepted|approved)(?![\w-])/i, rejected: /^\s*(rejected|declined)(?![\w-])/i };
const isChoiceStatus = (status, choice) => (choice === undefined ? Object.values(CHOICE_WORDS) : Object.hasOwn(CHOICE_WORDS, choice) ? [CHOICE_WORDS[choice]] : [])
  .some((words) => words.test(String(status || '')));

// The file of each decision in a folder: Map(id in lower case -> file name). Backlog.md 1 names a file "decision-1 - Title.md"; version 2
// names it "Title.md", so the id inside the file counts, and the name only for a file with no id that can be read.
// A file that is not one to read (lib/project-file.js) is left out. The folder is listed again when it changed, and only the files that
// changed are read again. A folder that changed a moment ago is not trusted yet: the next change can carry the same time.
const SETTLED_MS = 2000;
const folders = new Map(); // folder -> { mtimeMs, at, files, ids: file name -> { stamp, id } }
// { stamp, id }: id is null for a file that is not read. stamp: what changes when the file, or what a link points at, changes.
const idInFile = (dir, name, known) => {
  try {
    const { mtimeMs, ctimeMs, size, ino, dev } = fs.statSync(path.join(dir, name));
    const stamp = [mtimeMs, ctimeMs, size, ino, dev].join();
    if (known && known.stamp === stamp) return known;
    const text = readFolderFile(dir, name);
    return { stamp, id: text === null ? null : fieldOf(parseFrontmatter(text), 'id').toLowerCase() };
  } catch { return { stamp: '', id: '' }; } // unreadable: its name may still say it
};
const decisionFiles = (dir) => {
  let mtimeMs;
  try { mtimeMs = fs.statSync(dir).mtimeMs; } catch (e) { if (e.code === 'ENOENT') return new Map(); throw e; }
  const known = folders.get(dir);
  if (known && known.mtimeMs === mtimeMs && Math.abs(known.at - mtimeMs) > SETTLED_MS) return known.files;
  const at = Date.now();
  const files = new Map();
  const byName = new Map();
  const ids = new Map();
  for (const name of fs.readdirSync(dir)) {
    if (!name.toLowerCase().endsWith('.md')) continue;
    const read = idInFile(dir, name, known && known.ids.get(name));
    ids.set(name, read);
    const { id } = read;
    if (id === null) continue;
    const named = id ? '' : (/^decision-\d+/i.exec(name) || [''])[0].toLowerCase();
    if (id && !files.has(id)) files.set(id, name);
    if (named && !byName.has(named)) byName.set(named, name);
  }
  for (const [id, name] of byName) if (!files.has(id)) files.set(id, name);
  folders.set(dir, { mtimeMs, at, files, ids });
  return files;
};
const decisionFile = (backlogDir, id) => decisionFiles(path.join(backlogDir, 'decisions')).get(String(id).toLowerCase()) || '';

// { status, date } as a decision's file says them now, or null when there is no such decision.
const decisionFacts = (backlogDir, id) => {
  const name = decisionFile(backlogDir, id);
  if (!name) return null;
  const text = readFolderFile(path.join(backlogDir, 'decisions'), name);
  if (text === null) return null;
  const front = parseFrontmatter(text);
  return { status: fieldOf(front, 'status'), date: fieldOf(front, 'date') };
};
// The title of a decision, '' when there is no file or no title.
const decisionTitle = (backlogDir, id) => {
  const name = decisionFile(backlogDir, id);
  const text = name ? readFolderFile(path.join(backlogDir, 'decisions'), name) : null;
  return text === null ? '' : String(fieldOf(parseFrontmatter(text), 'title') || '');
};
const decisionStatus = (backlogDir, id) => { const facts = decisionFacts(backlogDir, id); return facts && facts.status; };

// A decision's id is used again once its file is deleted, and a click made before the new decision existed answers the old one. A click
// keeps the date of the decision it was made on (decisionDate): the same date is the same decision, whatever clock or zone wrote it.
// Otherwise the times decide: the CLI writes the date in UTC and cuts it to the minute, so it is never later than a click that really
// answered the decision. No date that can be read: the click stands.
const isOfEarlierDecision = (request, date) => request.decisionDate !== date && clickedBefore(request, timeOf(date));

// The status the owner's answer writes: the choice, and the option they took ("accepted: Blue"), so the answer lives on in the project
// after .monitor is deleted. Backlog.md 2 refuses such a status: see plainAnswerArgs. extra: the card's entry in details.json. Only its
// own option labels are written, never a typed note.
const MAX_ANSWER = 200;
const MAX_ANSWER_LIST = 4000; // several options taken together: as long as the note of the click may be, so none is cut away
// The labels an "All: Notify users, Send mail" click lists. A label counts only as a whole item, so "No" is not found in "Notify"; the
// longest that fits is taken first, so a label with a comma of its own is one item.
const ITEM_END = /^\s*(?:[,\u060C;]|$)/;
const listedLabels = (note, labels) => {
  const start = note.indexOf(': ');
  const longestFirst = [...labels].sort((a, b) => b.length - a.length);
  const listed = new Set();
  let rest = start < 0 ? '' : note.slice(start + 2).trimStart();
  while (rest) {
    const label = longestFirst.find((each) => rest.startsWith(each) && ITEM_END.test(rest.slice(each.length)));
    if (label) listed.add(label);
    const after = rest.slice(label ? label.length : 0);
    const next = after.search(/[,\u060C;]/);
    rest = next < 0 ? '' : after.slice(next + 1).trimStart();
  }
  return labels.filter((label) => listed.has(label));
};
const answeredStatus = ({ choice, note }, extra) => {
  const said = String(note || '').trim();
  const labels = (Array.isArray(extra?.options) ? extra.options : []).map((option) => String(option?.label || '').trim()).filter(Boolean);
  const taken = labels.includes(said) ? [said] : extra?.combinable === true ? listedLabels(said, labels) : [];
  const max = taken.length > 1 ? MAX_ANSWER_LIST : MAX_ANSWER;
  const text = [...redact(taken.join('; '), { prose: true }).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim()];
  return text.length ? `${choice}: ${text.length > max ? `${text.slice(0, max - 1).join('')}…` : text.join('')}` : choice;
};

// `backlog decision edit` with that status, and what to run when it is refused. Backlog.md 2 knows four statuses and takes no words after
// them, so there the option goes into the decision's own "Decision" section. Text that is already there is never lost: the option goes
// below it, or, when the section has no markers that say where it ends, only the status is written.
const answerArgs = (id, status) => ['decision', 'edit', id, '-s', status];
const isRefusedStatus = (said) => /invalid status/i.test(String(said || ''));
// Backlog.md 2 takes a marker for one only when it is a whole line of the body; inside a title or a sentence it is text.
const SECTION_LINE = /^<!-- SECTION:[A-Z_]+:(?:BEGIN|END) -->$/;
// The text between the markers of the "Decision" section, or null when the body has no such pair.
const markedDecision = (body) => {
  const lines = body.split('\n').map((line) => line.trimEnd());
  const from = lines.indexOf('<!-- SECTION:DECISION:BEGIN -->');
  const to = from < 0 ? -1 : lines.indexOf('<!-- SECTION:DECISION:END -->', from + 1);
  return to < 0 ? null : lines.slice(from + 1, to).join('\n').trim();
};
const plainAnswerArgs = (backlogDir, id, status) => {
  const [, word, taken] = /^([^:]*)(?::\s*(.+))?$/s.exec(status);
  const args = answerArgs(id, word.trim());
  const name = decisionFile(backlogDir, id);
  if (!taken || !name || SECTION_LINE.test(taken)) return args; // it refuses a text with a marker line
  const text = readFolderFile(path.join(backlogDir, 'decisions'), name);
  if (text === null) return args;
  const body = text.replace(/^---\n[\s\S]*?\n---\n?/, '');
  const marked = markedDecision(body);
  const written = marked || '';
  const unmarked = marked !== null ? [] : body.split(/^##[ \t]+Decision[ \t]*$/im).slice(1);
  if (unmarked.length > 1 || unmarked.some((rest) => rest.split(/^##[ \t]/m)[0].trim())) return args;
  if (written.split('\n').pop() === taken) return args;
  return [...args, `--decision=${written ? `${written}\n\n` : ''}${taken}`]; // one argument: an option may start with a dash
};

// Two cases look the same on disk: the owner clicked and the decision's file is open. Either the click's status change was lost
// (it must still be applied), or it was applied and somebody opened the decision again (that wins). What tells them apart is
// <state>/applied-decisions.json, { decision id: id of the newest click after which its file was seen closed }: a click that is
// in it was applied, so an open file means a reopening; one that is not in it was lost.
const APPLIED_FILE = 'applied-decisions.json';
const appliedClicks = (stateDir) => { const saved = readStateJsonOr(path.join(stateDir, APPLIED_FILE), null); return saved && typeof saved === 'object' ? saved : {}; };
const isApplied = (stateDir, request) => appliedClicks(stateDir)[request.target] === request.id;
const rememberApplied = (stateDir, request) => updateJson(path.join(stateDir, APPLIED_FILE), (applied) => { applied[request.target] = request.id; }, {}, { onCorrupt: 'reset' });
// Kept beside it, "<decision id> reopened": the applied click after which the file was seen open again. That click closes nothing any
// more: a status written later, with no new click, is not the owner's choice.
const reopenedKey = (id) => `${id} reopened`;
const reopenedClick = (applied, id) => applied[reopenedKey(id)];
const rememberReopened = (stateDir, request) => {
  const applied = appliedClicks(stateDir);
  if (applied[request.target] !== request.id || reopenedClick(applied, request.target) === request.id) return;
  updateJson(path.join(stateDir, APPLIED_FILE), (saved) => { saved[reopenedKey(request.target)] = request.id; }, {}, { onCorrupt: 'reset' });
};

module.exports = { decisionTitle, markedDecision, CLOSED_DECISION, isClosedStatus, isChoiceStatus, decisionFiles, decisionFile, decisionFacts, decisionStatus, isOfEarlierDecision, appliedClicks, isApplied, rememberApplied, reopenedClick, rememberReopened, answeredStatus, listedLabels, answerArgs, isRefusedStatus, plainAnswerArgs };
