// The owner's rules for the scheduler (plan.md 3.3 and 3.4): which models an item may use, the weights, the labels the
// coordinator puts on backlog tasks, and the defaults when a label is missing. Pure functions, no I/O.

// Work classes (label `class:<name>`) and the models each may use, in the owner's order of preference. Fable appears only
// where the project's rules allow it: brand and identity visuals and big new designs, security/admin reviews, hard builds, and the
// Fable agent that designed a screen building it. A small tweak after Fable is never Fable again.
const CLASS_MODELS = {
  mechanical: ['haiku'],
  normal: ['sonnet'],
  tweak: ['sonnet'],
  big: ['opus', 'sonnet'],
  design: ['fable', 'opus'],
  security: ['fable', 'opus'],
  hard: ['fable', 'opus'],
  'fable-followup': ['fable'],
};
const DEFAULT_CLASS = 'normal';
// Reviews: a security/admin/permissions class gets the strong reviewer, everything else a Sonnet reviewer.
const REVIEW_MODELS = { security: ['fable', 'opus'], hard: ['opus', 'sonnet'] };
const DEFAULT_REVIEW_MODELS = ['sonnet'];
// A fix after a failed gate or review: a fresh agent, never a resumed Fable one.
const FIX_MODELS = { big: ['opus', 'sonnet'], hard: ['opus', 'sonnet'], security: ['opus', 'sonnet'], mechanical: ['haiku', 'sonnet'] };
const DEFAULT_FIX_MODELS = ['sonnet'];
const HEAVY_MODELS = new Set(['opus', 'fable']);
// The only classes in which Fable may ever be suggested (owner rule). solve.checkPlan asserts it independently of CLASS_MODELS,
// so a change to the model lists alone cannot let Fable out; learning never touches either.
const FABLE_CLASSES = Object.freeze(['design', 'security', 'hard', 'fable-followup']);

const PRIORITY_WEIGHT = { high: 4, medium: 2, low: 1 };
const DEFAULT_PRIORITY = 'medium';
const OWNER_WAIT_FACTOR = 2;

// File areas (label `area:<name>`). Free text is accepted; these are the names the coordinator should use.
const KNOWN_AREAS = ['public-ui', 'admin', 'search', 'data', 'monitor', 'tests', 'docs'];

const LABEL = {
  ownerWait: 'owner-wait', // the owner waits for the result: weight x2
  hold: 'hold', // held merge (it would change an earlier owner decision): never merged or deployed
  needsDecision: 'needs-decision', // waits on the owner: nothing starts
  visual: 'visual', // a visual change: the mockup comes first
  mockupOk: 'mockup-ok', // the owner chose the mockup: the build may start
};

const labelValue = (labels, prefix) => {
  for (const raw of labels || []) {
    const label = String(raw).trim().toLowerCase();
    if (label.startsWith(`${prefix}:`)) return label.slice(prefix.length + 1).trim();
  }
  return '';
};
const hasLabel = (labels, name) => (labels || []).some((l) => String(l).trim().toLowerCase() === name);

// Backlog writes priority as a front-matter field; a `priority:<p>` label is read too.
const priorityOf = (task) => {
  const field = String((task && task.priority) || '').trim().toLowerCase();
  if (PRIORITY_WEIGHT[field]) return { value: field, source: 'field' };
  const label = labelValue(task && task.labels, 'priority');
  if (PRIORITY_WEIGHT[label]) return { value: label, source: 'label' };
  return { value: DEFAULT_PRIORITY, source: 'default' };
};
const classOf = (task) => {
  const label = labelValue(task && task.labels, 'class');
  if (CLASS_MODELS[label]) return { value: label, source: 'label' };
  return { value: DEFAULT_CLASS, source: 'default' };
};
const areasOf = (task) => {
  const out = [];
  for (const raw of (task && task.labels) || []) {
    const label = String(raw).trim().toLowerCase();
    if (label.startsWith('area:')) out.push(...label.slice(5).split(/[,+]/).map((a) => a.trim()).filter(Boolean));
  }
  return [...new Set(out)];
};

// The models an action may use for a class, in order of preference (M_i in the plan). [null]: the action runs no model.
const modelsFor = (action, cls) => {
  if (action === 'start-review') return REVIEW_MODELS[cls] || DEFAULT_REVIEW_MODELS;
  if (action === 'start-fix') return FIX_MODELS[cls] || DEFAULT_FIX_MODELS;
  if (action === 'start-build' || action === 'start-mockup') return CLASS_MODELS[cls] || CLASS_MODELS[DEFAULT_CLASS];
  return [null];
};
const fableAllowed = (action, cls) => modelsFor(action, cls).includes('fable');

// Model names from agents.json / usage ("claude-opus-5-5", "opus", "Fable") as one short name.
const shortModel = (name) => {
  const s = String(name || '').toLowerCase();
  for (const m of ['haiku', 'sonnet', 'opus', 'fable']) if (s.includes(m)) return m;
  return '';
};

module.exports = {
  CLASS_MODELS, DEFAULT_CLASS, HEAVY_MODELS, FABLE_CLASSES, PRIORITY_WEIGHT, DEFAULT_PRIORITY, OWNER_WAIT_FACTOR, KNOWN_AREAS, LABEL,
  labelValue, hasLabel, priorityOf, classOf, areasOf, modelsFor, fableAllowed, shortModel,
};
