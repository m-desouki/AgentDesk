// What waits on a click from the OWNER, and what no longer does. No dependencies.
// The owner's click settles its card from the owner's side at once; the coordinator's later reply (picked, done, rejected) only adds status
// text. The page has the same rule (splitWaiting in index.html); test/owner-wait.test.js keeps the two in step.
//   FINAL_TYPES  one answer finishes the owner's part for good: a later close (done OR rejected) never brings the card back.
//                Except a step handed to the coordinator (delegate_step) and rejected: the step is the owner's again.
//   OPEN_TYPES   settled while the request is open (pending/picked) and not stale; the card then leaves or changes on its own
//                suggestion_to_decision: the idea goes to the coordinator, who opens a decision card from it; while that card is
//                open (the server's `inDecision`) the idea stays off the list too
//   other types (to_decision...) move a card between lists: the owner is still the one to act, so they never settle
//   a note settles nothing by itself, but a note the coordinator closed leaves its card with the coordinator (isWithCoordinator)
const { timeOf } = require('./backlog-time');
const { askedTasksOf } = require('./waiting-on');
const FINAL_TYPES = new Set(['decide', 'user_done', 'delegate_step', 'skip_step', 'accept_suggestion', 'dismiss_suggestion']);
const OPEN_TYPES = new Set(['start_task', 'cancel_task', 'suggestion_to_decision']);

const isOpenFresh = (request, now, staleAfterMs) => ['pending', 'picked'].includes(request.status)
  && !(now - Date.parse(request.updatedAt || request.createdAt || 0) >= staleAfterMs);

const settledByOwner = (request, { now = Date.now(), staleAfterMs }) => {
  if (!request) return false;
  if (FINAL_TYPES.has(request.type) && (request.status === 'done' || (request.status === 'rejected' && request.type !== 'delegate_step'))) return true;
  return (FINAL_TYPES.has(request.type) || OPEN_TYPES.has(request.type)) && isOpenFresh(request, now, staleAfterMs);
};

// An open decision whose newest request is a note that the coordinator closed (done, or picked and not stale) waits on the coordinator,
// not on the owner: the tab title does not count it. No card has to be replaced for that. It is the owner's again when something newer asks
// them: the note was closed as a question (asks) or rejected, or the card says something else than when the note was sent (cardFp; a
// note from before it has none). Only a note that has both cardFp and, when done, asks counts: one closed before these were written
// hides nothing. A deferred card is deferred, not with the coordinator.
// Each card is judged by its own note: two unanswered decisions on one task both count, and an older one is muted only when its own
// note was closed. A newer card never brings it back.
//   note: the newest note on this decision; clickedAt: createdAt of the newest click on it, when there is one; fp: the card's now
const isWithCoordinator = ({ decision, note, clickedAt, fp, now = Date.now(), staleAfterMs }) => {
  if (decision.open === false || decision.deferred || !note || Date.parse(clickedAt || '') > Date.parse(note.createdAt || '')) return false;
  const closed = note.status === 'done' ? note.asks === false : note.status === 'picked' && isOpenFresh({ ...note, updatedAt: note.at }, now, staleAfterMs);
  return closed && note.cardFp === fp;
};

// A click answers the card as it was when it was clicked. A step opened again (card.js action-open) gets a new createdAt, so a
// click made before that time settles nothing. A time that cannot be read is no reopening.
const clickedBefore = (request, openedAt) => Date.parse(request.createdAt || '') < (typeof openedAt === 'number' ? openedAt : Date.parse(openedAt || ''));

// A To Do task labelled needs-decision has a start card of its own ("Start TASK-6?"), but not while a decision card asks the same thing.
// Returns Map(TASK id -> why it has none), which the server puts on the task as `asked`:
//   'open'      an open decision asks about the task (askedTasksOf, lib/waiting-on.js; a deferred one too: the owner set it aside)
//   'coordinator' every such decision waits on the coordinator after the owner's note (isWithCoordinator)
//   'answered'  the owner answered it, and the coordinator has not closed that click yet: it acts on the answer. When the click is closed,
//               or gets stale, and the task still has the label, its start card comes back: the task is never left without a reason.
const askedByDecision = ({ decisions = [], requestsByTarget = new Map(), now = Date.now(), staleAfterMs }) => {
  const asked = new Map();
  for (const decision of decisions) {
    const click = requestsByTarget.get(decision.id);
    const answered = Boolean(click) && click.type === 'decide' && isOpenFresh(click, now, staleAfterMs);
    if (decision.open === false && !answered) continue;
    const state = answered ? 'answered' : decision.withCoordinator ? 'coordinator' : 'open';
    for (const id of askedTasksOf(decision)) if (asked.get(id) !== 'open') asked.set(id, state);
  }
  return asked;
};

// The counts the page shows (the tab title, the bulb), worked out from the state's lists and the newest request per target.
//   count = decisions + steps + triage: the tab title's number, and nothing else is ever shown in it (0 when nothing waits);
//   ideas = suggestions (the bulb's number): not deferred, not settled by the owner's click and not on a decision card (inDecision)
//   ids, ideaIds = the cards behind count and ideas
// A task's `asked` (askedByDecision below) takes its start card away: one question, one card.
const ownerWaiting = ({ tasks = [], decisions = [], userActions = [], suggestions = [], liveTaskIds = new Set(), requestsByTarget, now = Date.now(), staleAfterMs }) => {
  const waits = (item) => !item.deferred && !item.withCoordinator && !settledByOwner(requestsByTarget.get(item.id), { now, staleAfterMs });
  const needsDecision = (task) => task.status === 'To Do' && !liveTaskIds.has(task.id) && !task.asked && (task.labels || []).includes('needs-decision');
  const waitingDecisions = decisions.filter((d) => d.open !== false && waits(d));
  const waitingSteps = userActions.filter(waits); // taskDone is only a hint for the coordinator: the card still counts
  const waitingTriage = tasks.filter(needsDecision).filter(waits);
  const waitingIdeas = suggestions.filter((sg) => !sg.deferred && !sg.inDecision && !suggestionSettled(sg, requestsByTarget.get(sg.id), { now, staleAfterMs }));
  const result = {
    decisions: waitingDecisions.length,
    steps: waitingSteps.length,
    triage: waitingTriage.length,
    ideas: waitingIdeas.length,
  };
  // ids / ideaIds: which cards the tab title / the bulb count, so the page takes off only those for a click it has just made
  return { ...result, count: result.decisions + result.steps + result.triage, ids: [...waitingDecisions, ...waitingSteps, ...waitingTriage].map((item) => item.id), ideaIds: waitingIdeas.map((sg) => sg.id) };
};

// A suggestion (a Backlog draft) is settled by the owner's accept or dismiss click. Draft ids are reused after archiving, so a request older
// than the draft itself belongs to an earlier draft with that id and settles nothing.
const suggestionSettled = (suggestion, request, { now = Date.now(), staleAfterMs }) => {
  if (!settledByOwner(request, { now, staleAfterMs })) return false;
  const draftedAt = timeOf(suggestion.created_date);
  const clickedAt = Date.parse(request.createdAt || '');
  return Number.isNaN(draftedAt) || Number.isNaN(clickedAt) || clickedAt >= draftedAt;
};

module.exports = { FINAL_TYPES, OPEN_TYPES, settledByOwner, clickedBefore, suggestionSettled, askedByDecision, isWithCoordinator, ownerWaiting };
