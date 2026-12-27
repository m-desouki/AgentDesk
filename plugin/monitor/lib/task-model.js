// The model of one task: its label "model-<haiku|sonnet|opus|fable>", set when the task is created. The launch hook (hooks/record-agent.js)
// writes it into a build's Agent call that names no model. It refuses nothing: a task with no such label, two of them or an unknown one, and
// a launch this does not apply to, start as they would without it. Pure, no I/O.
const { KNOWN_MODELS, modelNameOf } = require('./model-name');

const PREFIX = 'model-';

// { model, problem }. problem: '' | 'two' | 'unknown', and then there is no model.
const modelLabelOf = (task) => {
  const labels = Array.isArray(task?.labels) ? task.labels : [];
  const named = [...new Set(labels.map((label) => String(label).toLowerCase()).filter((label) => label.startsWith(PREFIX)))];
  if (!named.length) return { model: '', problem: '' };
  if (named.length > 1) return { model: '', problem: 'two' };
  const model = named[0].slice(PREFIX.length);
  return KNOWN_MODELS.includes(model) ? { model, problem: '' } : { model: '', problem: 'unknown' };
};

// What the hook does with a build's launch for task `id`, as { write, note }: write is the model to put into the call, or ''.
// asked: the call's own `model`, which wins. A fork ignores a model. In auto mode the call stays as Claude wrote it (withRowKey,
// lib/launch-text.js), so the model is only said.
const launchModel = ({ id, task, asked, isFork, isAuto }) => {
  const none = (note = '') => ({ write: '', note });
  const { model, problem } = modelLabelOf(task);
  if (problem) return none(`AgentDesk: ${id} has ${problem === 'two' ? 'two model labels' : 'an unknown model label'}, so none is used. Keep one of ${KNOWN_MODELS.map((known) => PREFIX + known).join(', ')}.`);
  if (!model) return none();
  if (isFork) return none(`AgentDesk: ${id} is labelled ${PREFIX}${model}, and a fork runs on your own model. Start a build of it as a normal agent.`);
  if (asked) return none(modelNameOf(asked) === model ? '' : `AgentDesk: ${id} is labelled ${PREFIX}${model}, and this launch passes another model. The one passed is used.`);
  if (isAuto) return none(`AgentDesk: ${id} is labelled ${PREFIX}${model} and this launch passes no model. In auto mode the call is not changed: pass model "${model}" yourself.`);
  return { write: model, note: '' };
};

module.exports = { modelLabelOf, launchModel };
