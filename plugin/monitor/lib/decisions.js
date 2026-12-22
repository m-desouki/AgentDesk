// Decisions (backlog/decisions/decision-N - title.md): when one counts as closed, what its file says now, and which click was applied to it.
const fs = require('fs');
const path = require('path');
const { updateJson } = require('./safe-write');

// A decision's status is free text in the backlog CLI (`backlog decision edit <id> -s <status>`). It is closed when the status
// starts with one of these words ("accepted", "Rejected", "accepted in chat", "done"); anything else is still open.
const CLOSED_DECISION = /^\s*(accepted|approved|rejected|declined|superseded|done|closed|resolved|answered|cancelled|canceled|withdrawn)(?![\w-])/i;
const isClosedStatus = (status) => CLOSED_DECISION.test(String(status || ''));

// The status line of a decision's file, or null when there is no such decision.
const decisionStatus = (backlogDir, id) => {
  const dir = path.join(backlogDir, 'decisions');
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  const name = names.find((n) => n.toLowerCase().endsWith('.md') && new RegExp(`^${id}(?!\\d)`, 'i').test(n));
  if (!name) return null;
  const front = (/^---\n([\s\S]*?)\n---/.exec(fs.readFileSync(path.join(dir, name), 'utf8')) || [])[1] || '';
  return ((/^status:[ \t]*(.*)$/m.exec(front) || [])[1] || '').trim().replace(/^(['"])(.*)\1$/, '$2');
};

// Two cases look the same on disk: the owner clicked and the decision's file is open. Either the click's status change was lost
// (it must still be applied), or it was applied and somebody opened the decision again (that wins). What tells them apart is
// <state>/applied-decisions.json, { decision id: id of the newest click after which its file was seen closed }: a click that is
// in it was applied, so an open file means a reopening; one that is not in it was lost.
const APPLIED_FILE = 'applied-decisions.json';
const appliedClicks = (stateDir) => { try { const saved = JSON.parse(fs.readFileSync(path.join(stateDir, APPLIED_FILE), 'utf8')); return saved && typeof saved === 'object' ? saved : {}; } catch { return {}; } };
const isApplied = (stateDir, request) => appliedClicks(stateDir)[request.target] === request.id;
const rememberApplied = (stateDir, request) => updateJson(path.join(stateDir, APPLIED_FILE), (applied) => { applied[request.target] = request.id; }, {}, { onCorrupt: 'reset' });

module.exports = { CLOSED_DECISION, isClosedStatus, decisionStatus, appliedClicks, isApplied, rememberApplied };
