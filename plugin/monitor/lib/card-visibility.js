// Would the page show this card as waiting? The server and card.js ask the same functions, so what a tool says is what the owner sees.
const path = require('path');
const { readStateJsonOr, readStateText } = require('./state-file');
const { updateJson } = require('./safe-write');
const { FINAL_TYPES, settledByOwner, clickedBefore } = require('./owner-wait');
const { latestRequests } = require('./open-requests');
const { isClosedStatus, decisionFacts, isOfEarlierDecision, appliedClicks } = require('./decisions');

const DEFERRED_FILES = { decision: 'deferred-decisions.json', user_action: 'deferred-user-actions.json' };
const NOTE_TYPE = 'note'; // answers nothing

const deferredIds = (file) => { const ids = readStateJsonOr(file, []); return new Set(Array.isArray(ids) ? ids : []); };

// A click that answered an earlier opening of its card: the decision was opened again after the click was applied, or the step was
// opened again after it (its createdAt). So did a click made on an earlier decision with the same id. It settles nothing.
// clicks: the newest decide click per decision; decisionOf: id -> { status, date } in its file now, or null.
const spentCheck = ({ clicks, applied, steps, decisionOf }) => (r) => {
  if (r.type === 'decide') {
    const newest = clicks.get(r.target);
    const isApplied = !!newest && applied[r.target] === newest.id;
    if (isApplied && String(r.createdAt || '') > String(newest.createdAt || '')) return false;
    const decision = decisionOf(r.target);
    return !!decision && !isClosedStatus(decision.status) && (isApplied || isOfEarlierDecision(r, decision.date));
  }
  const step = FINAL_TYPES.has(r.type) && steps.find((a) => a.id === r.target);
  return !!step && clickedBefore(r, step.createdAt);
};

// The requests, newest first, as the server reads them.
const savedRequests = (stateDir) => {
  let text = '';
  try { text = readStateText(path.join(stateDir, 'requests.jsonl')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return latestRequests(text).filter((r) => r.type && r.target).map((r) => ({ ...r, updatedAt: r.at || r.createdAt }))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
};

// A step handed to the coordinator and closed done is closed on its card too: the click leaves requests.jsonl after a while, and the step
// must not come back then. A click made before the card was opened again answered the earlier one. Returns how many were closed.
const closeHandledSteps = (stateDir) => {
  const clicks = savedRequests(stateDir).filter((r) => r.type === 'delegate_step' && r.status === 'done');
  const isHandled = (a) => !!a && a.status === 'open' && clicks.some((r) => r.target === a.id && !clickedBefore(r, a.createdAt));
  const file = path.join(stateDir, 'user-actions.json');
  if (!clicks.length || !Object.values(readStateJsonOr(file, {}) || {}).some(isHandled)) return 0;
  let closed = 0;
  updateJson(file, (actions) => {
    for (const [id, a] of Object.entries(actions)) {
      if (!isHandled(a)) continue;
      actions[id] = { ...a, status: 'done', doneAt: new Date().toISOString(), closedBy: 'coordinator' };
      closed += 1;
    }
  });
  return closed;
};

// kind: decision | user_action. { click } when a click of the owner still answers it, { deferred: true } when set aside, else null.
const hiddenCard = (config, kind, id, createdAt = '') => {
  const requests = savedRequests(config.stateDir);
  const clicks = new Map();
  for (const r of requests) if (r.type === 'decide' && !clicks.has(r.target)) clicks.set(r.target, r);
  const isSpent = spentCheck({
    clicks, applied: appliedClicks(config.stateDir), steps: kind === 'user_action' ? [{ id, createdAt }] : [],
    decisionOf: (target) => decisionFacts(config.backlogDir, target),
  });
  const click = requests.find((r) => r.target === id && r.type !== NOTE_TYPE && !isSpent(r));
  if (settledByOwner(click, { staleAfterMs: config.requests.staleAfterHours * 3600 * 1000 })) return { click };
  return deferredIds(path.join(config.stateDir, DEFERRED_FILES[kind])).has(id) ? { deferred: true } : null;
};

module.exports = { DEFERRED_FILES, deferredIds, spentCheck, hiddenCard, closeHandledSteps };
