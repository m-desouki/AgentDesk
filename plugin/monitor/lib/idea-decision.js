// An idea (a Backlog draft on the suggestions list) the owner sent to the decisions list («To decisions», request type
// suggestion_to_decision): the coordinator opens a decision card from it (card.js decision with "idea"), and the card's explanation in
// details.json keeps which draft it came from, as { id, title } (draft ids are reused, so the title must match too).
// While that card is open, or answered and its click not yet closed by the coordinator, the idea is off the suggestions list: one
// question, one card. A decision closed for good brings the idea back if its draft is still there. Pure: no I/O.
const titleKey = (value) => String(value || '').replace(/\s+/g, ' ').trim();
const DRAFT_ID = /^DRAFT-\d{1,6}$/;

// The draft a decision's explanation names, or null.
const ideaOf = (explanation) => {
  const idea = explanation && typeof explanation === 'object' ? explanation.idea : null;
  if (!idea || typeof idea !== 'object' || !DRAFT_ID.test(String(idea.id || '')) || !titleKey(idea.title)) return null;
  return { id: String(idea.id), title: titleKey(idea.title) };
};

const isOpenFresh = (request, now, staleAfterMs) => Boolean(request) && ['pending', 'picked'].includes(request.status)
  && !(now - Date.parse(request.updatedAt || request.createdAt || 0) >= staleAfterMs);

// Map(DRAFT id -> [{ decision, title }]) of the decisions that hold their idea now.
//   decisions: the state's list ({ id, open }); details: details.json; requestsByTarget: the newest request per target
const ideaDecisions = ({ decisions = [], details = {}, requestsByTarget = new Map(), now = Date.now(), staleAfterMs }) => {
  const held = new Map();
  for (const decision of decisions) {
    const idea = ideaOf(details[decision.id]);
    if (!idea) continue;
    const click = requestsByTarget.get(decision.id);
    const answered = Boolean(click) && click.type === 'decide' && isOpenFresh(click, now, staleAfterMs);
    if (decision.open === false && !answered) continue;
    if (!held.has(idea.id)) held.set(idea.id, []);
    held.get(idea.id).push({ decision: decision.id, title: idea.title });
  }
  return held;
};

// The id of the decision that holds this suggestion, or ''.
const inDecisionOf = (suggestion, held) => (held.get(suggestion.id) || []).find((entry) => entry.title === titleKey(suggestion.title))?.decision || '';

module.exports = { ideaOf, ideaDecisions, inDecisionOf, titleKey };
