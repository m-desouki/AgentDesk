// What the scheduler reads from a backlog task: its priority and the labels the coordinator puts on it, with the defaults when one
// is missing. Pure functions, no I/O. Which model does the work is not decided here: that is the coordinator's table (SKILL.md).

// The agents that use the most of the plan and of the machine: shown as room ("2 of 3"), never a limit.
const HEAVY_MODELS = new Set(['opus', 'fable']);
const PRIORITIES = ['high', 'medium', 'low']; // in order
const DEFAULT_PRIORITY = 'medium';

const LABEL = {
  hold: 'hold', // held merge (it would change an earlier owner decision): never listed as ready to merge or deploy
  needsDecision: 'needs-decision', // waits on the owner: nothing starts
  creditOk: 'credit-ok', // reading and editing files is all it needs: it may run on the owner's Console credit (credit-fit.js)
};

// a one-value front-matter line is a string, not a list (inputs.js reads dependencies the same way)
const labelsOf = (task) => {
  const raw = task && task.labels;
  return (Array.isArray(raw) ? raw : String(raw || '').split(',')).map((label) => String(label).trim().toLowerCase()).filter(Boolean);
};
const hasLabel = (task, name) => labelsOf(task).includes(name);

// Backlog writes priority as a front-matter field; a `priority:<p>` label is read too.
const priorityOf = (task) => {
  const field = String((task && task.priority) || '').trim().toLowerCase();
  if (PRIORITIES.includes(field)) return field;
  const label = labelsOf(task).find((l) => l.startsWith('priority:'));
  const value = label ? label.slice('priority:'.length).trim() : '';
  return PRIORITIES.includes(value) ? value : DEFAULT_PRIORITY;
};

// `area:<name>`, or several in one label (`area:search+admin`). Free text.
const areasOf = (task) => [...new Set(labelsOf(task).filter((l) => l.startsWith('area:')).flatMap((l) => l.slice('area:'.length).split(/[,+]/)).map((a) => a.trim()).filter(Boolean))];

// Model names from agents.json / usage ("claude-opus-5-5", "opus", "Fable") as one short name.
const shortModel = (name) => ['haiku', 'sonnet', 'opus', 'fable'].find((m) => String(name || '').toLowerCase().includes(m)) || '';

module.exports = { HEAVY_MODELS, PRIORITIES, DEFAULT_PRIORITY, LABEL, labelsOf, hasLabel, priorityOf, areasOf, shortModel };
