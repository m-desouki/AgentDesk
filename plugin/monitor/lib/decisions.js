// Decisions (backlog/decisions/decision-N - title.md): when one counts as closed, and what its file says now. No dependencies.
const fs = require('fs');
const path = require('path');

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

module.exports = { CLOSED_DECISION, isClosedStatus, decisionStatus };
