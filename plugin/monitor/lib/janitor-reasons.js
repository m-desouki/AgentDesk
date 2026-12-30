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
  if (kind === 'agent') return text('agentOpen', vars);
  return why;
};

const askReason = (w, text, sep = ', ') => {
  const parts = (w.blockers || []).map((blocker) => reasonText(blocker, text)).filter(Boolean);
  if (parts.length) return parts.join(sep);
  return w.why || text('needsReview');
};

module.exports = { askReason };
