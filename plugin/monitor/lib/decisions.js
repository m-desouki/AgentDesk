// Decisions (backlog/decisions/decision-N - title.md): when one counts as closed, what its file says now, and which click was applied to it.
const fs = require('fs');
const path = require('path');
const { updateJson } = require('./safe-write');
const { redact } = require('./redact');
const { parseFrontmatter, fieldOf } = require('./frontmatter');
const { timeOf } = require('./backlog-time');
const { clickedBefore } = require('./owner-wait');

// A decision's status is free text in the backlog CLI (`backlog decision edit <id> -s <status>`). It is closed when the status
// starts with one of these words ("accepted", "Rejected", "accepted in chat", "done"); anything else is still open.
const CLOSED_DECISION = /^\s*(accepted|approved|rejected|declined|superseded|done|closed|resolved|answered|cancelled|canceled|withdrawn)(?![\w-])/i;
const isClosedStatus = (status) => CLOSED_DECISION.test(String(status || ''));

// { status, date } as a decision's file says them now, or null when there is no such decision.
const decisionFacts = (backlogDir, id) => {
  const dir = path.join(backlogDir, 'decisions');
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  const name = names.find((n) => n.toLowerCase().endsWith('.md') && new RegExp(`^${id}(?!\\d)`, 'i').test(n));
  if (!name) return null;
  const front = parseFrontmatter(fs.readFileSync(path.join(dir, name), 'utf8'));
  return { status: fieldOf(front, 'status'), date: fieldOf(front, 'date') };
};
const decisionStatus = (backlogDir, id) => { const facts = decisionFacts(backlogDir, id); return facts && facts.status; };

// A decision's id is used again once its file is deleted, and a click made before the new decision existed answers the old one. A click
// keeps the date of the decision it was made on (decisionDate): the same date is the same decision, whatever clock or zone wrote it.
// Otherwise the times decide: the CLI writes the date in UTC and cuts it to the minute, so it is never later than a click that really
// answered the decision. No date that can be read: the click stands.
const isOfEarlierDecision = (request, date) => request.decisionDate !== date && clickedBefore(request, timeOf(date));

// The status the owner's answer writes: the choice, and the option they took ("accepted: Blue"). `backlog decision edit` can change the
// status and nothing else, so the status is where the answer lives on in the project after .monitor is deleted; the text of the
// decision is never touched. extra: the card's entry in details.json. Only its own option labels are written, never a typed note.
const MAX_ANSWER = 200;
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
  const text = [...redact(taken.join('; '), { prose: true }).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim()];
  return text.length ? `${choice}: ${text.length > MAX_ANSWER ? `${text.slice(0, MAX_ANSWER - 1).join('')}…` : text.join('')}` : choice;
};

// Two cases look the same on disk: the owner clicked and the decision's file is open. Either the click's status change was lost
// (it must still be applied), or it was applied and somebody opened the decision again (that wins). What tells them apart is
// <state>/applied-decisions.json, { decision id: id of the newest click after which its file was seen closed }: a click that is
// in it was applied, so an open file means a reopening; one that is not in it was lost.
const APPLIED_FILE = 'applied-decisions.json';
const appliedClicks = (stateDir) => { try { const saved = JSON.parse(fs.readFileSync(path.join(stateDir, APPLIED_FILE), 'utf8')); return saved && typeof saved === 'object' ? saved : {}; } catch { return {}; } };
const isApplied = (stateDir, request) => appliedClicks(stateDir)[request.target] === request.id;
const rememberApplied = (stateDir, request) => updateJson(path.join(stateDir, APPLIED_FILE), (applied) => { applied[request.target] = request.id; }, {}, { onCorrupt: 'reset' });

module.exports = { CLOSED_DECISION, isClosedStatus, decisionFacts, decisionStatus, isOfEarlierDecision, appliedClicks, isApplied, rememberApplied, answeredStatus };
