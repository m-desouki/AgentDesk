// Why the janitor asks about a worktree, in the project's language, for its card and its feed line (TASK-667: every card of one night
// said only "needs a look"). w: a verdict of decideWorktree (lib/janitor-rules.js), whose `blockers` name each reason with its values.
// text(key, vars): the translation of server.janitor.<key>; sep: how the language joins a list.
// each key written out, so the dictionary's check (test/i18n.test.js) sees it used
const reasonText = ({ kind, why, ...vars }, text) => {
  if (kind === 'unmerged') return text('unmerged', vars);
  if (kind === 'changed') return text('changed', vars);
  if (kind === 'ignored') return text('ignored', vars);
  if (kind === 'detached') return text('detached', vars);
  if (kind === 'noTask') return text('noTask', vars);
  if (kind === 'noNumberTask') return text('noNumberTask', vars);
  if (kind === 'agent') return text('agentOpen', vars);
  return why;
};

// Why the janitor asks about a service (TASK-691: the Arabic card showed the English reasons of decide()). s: a verdict of decide()
// (lib/janitor-rules.js) whose `reason` names it; a verdict without one keeps its English `why`.
const serviceReasonText = (reason, text) => {
  if (!reason) return '';
  const { kind, ...vars } = reason;
  if (kind === 'svcTerminal') return text('svcTerminal', { why: serviceReasonText(vars.inner, text) || text('svcNoOwner') });
  if (kind === 'svcMainStarterGone') return text('svcMainStarterGone', vars);
  if (kind === 'svcMainTerminal') return text('svcMainTerminal', vars);
  if (kind === 'svcMainNoGate') return text('svcMainNoGate', vars);
  if (kind === 'svcSimMentioned') return text('svcSimMentioned', vars);
  if (kind === 'svcAgentMentions') return text('svcAgentMentions', vars);
  if (kind === 'svcTaskNoAgent') return text('svcTaskNoAgent', vars);
  if (kind === 'svcAgentsWorking') return text('svcAgentsWorking', vars);
  if (kind === 'svcNoOwner') return text('svcNoOwner', vars);
  if (kind === 'agent') return text('agentOpen', vars);
  return '';
};
const serviceReason = (s, text) => serviceReasonText(s.reason, text) || s.why || text('needsReview');

const askReason = (w, text, sep = ', ') => {
  const parts = (w.blockers || []).map((blocker) => reasonText(blocker, text)).filter(Boolean);
  if (parts.length) return parts.join(sep);
  return w.why || text('needsReview');
};

module.exports = { askReason, serviceReason };
