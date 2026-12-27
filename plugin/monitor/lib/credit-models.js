// The models of the work on Console credit: which one a task gets, who reviews it, and what each run and each task may cost. The one table for
// all of it. Pure, no I/O.
//
// INTERFACE
//   MODELS                    short name -> { id, capUsd, turns, minutes, effort, mayAnswer }, from the cheapest to the strongest. capUsd: one slice
//   modelOfTask(task)         { model, problem }   from the task's labels alone, never from its text. problem: '' | 'unknown' | 'two'; then it is Sonnet
//   writerOf(model)           { model, capUsd }    the run that does the work, or a fix: capUsd is the model's slice
//   reviewerOf(model)         { model, capUsd }    the run that reviews that model's work: the reviewer's slice
//   MAX_SLICES                6: the most slices of its model one task may come to, its reviews and fixes counted at their own price
//   SLICE_ENDS                the ends of a run that used up its slice ('cap'), its turns or its time: what it wrote is kept, and it is no failure
//   taskCeilingOf(model, leftUsd)   what one task may cost: MAX_SLICES slices, and no more than half of what is left when it starts, but never
//                             less than one slice: a task whose first run the limit covers is never refused by this guard
//   worstAnswer(model)        the most one answer can cost
//   mostOf(model)             what one task can come to at most, with the last answer of its last run: the figures in the docs
//   reserveFor(model, capUsd) the most a run with this cap can cost: claude looks at the cap after each answer, so the last one can pass it
//   LEAST_USD                 the least that any task sets aside to start: with less than that left, nothing starts
//   costOf(id, usage, asked)  what one answer cost, at the price of the model that gave it; one that we do not know costs like the dearest that `asked` may become
//   isAsked(id, model)        is this answer from the very model that was asked
//   nameOf(id)                'Opus 4.8'
//
// All dollars are OUR ESTIMATE: tokens x list price (lib/prices.js).
//   slices      the money is given a slice at a time (lib/credit-service.js): a run may spend one slice of its model, and the next one follows
//               while the work shows something new. What a task may cost (taskCeilingOf) is worked out once, when it starts. A run starts only when
//               the cost so far and the run's own slice fit under it, so the last answer of the last run can pass it a little. The limit of the
//               key sets the whole reservation aside and is not passed
//   mayAnswer   claude goes on with another model when a safety check flags a request (code.claude.com, model-config, "Automatic model
//               fallback"). Such an answer can cost more than one of the model that was asked for, so the reservation counts on the dearest
const { LIST_PRICES_PER_MTOK, baseModelId } = require('./prices');
const { labelsOf, LABEL } = require('./scheduler/rules');

const CONTEXT_TOKENS = 200000; // CLAUDE_CODE_DISABLE_1M_CONTEXT in lib/credit-run.js
// The most tokens one answer may hold, thinking included. An answer that reaches it is cut off: claude asks the model to go on, a few times,
// and then ends the run (lib/credit-run.js 'too-long'). A reservation counts on one whole answer of this length past the cap.
const MAX_OUTPUT = 16000;
const DEFAULT = 'sonnet';
const MODELS = Object.freeze({
  haiku: { id: 'claude-haiku-5-5', capUsd: 0.25, turns: 60, minutes: 30, effort: 'medium', mayAnswer: [] },
  sonnet: { id: 'claude-sonnet-5-6', capUsd: 0.5, turns: 60, minutes: 30, effort: 'medium', mayAnswer: ['claude-sonnet-5-5', 'claude-sonnet-5'] },
  opus: { id: 'claude-opus-5-6', capUsd: 1, turns: 120, minutes: 60, effort: 'medium', mayAnswer: ['claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8'] },
  fable: { id: 'claude-fable-5-2', capUsd: 2, turns: 120, minutes: 60, effort: 'high', mayAnswer: ['claude-fable-5-1', 'claude-opus-5', 'claude-opus-4-8'] },
});
// Who reviews, as the table of the coordinator skill says: Sonnet what Haiku and Sonnet did, the stronger ones their own work. Each review gets the
// slice of its model, which is worth about the same number of tokens: a review reads the task, the diff and the code around it from the start, also
// the second one, and one that uses its slice up before it answers gets one more slice to give its verdict (lib/credit-service.js).
const reviewBy = (model) => ({ model, capUsd: MODELS[model].capUsd });
const REVIEWS = { haiku: reviewBy('sonnet'), sonnet: reviewBy('sonnet'), opus: reviewBy('opus'), fable: reviewBy('fable') };
const MAX_SLICES = 6;
const SLICE_ENDS = Object.freeze(['cap', 'turns', 'timeout']);
const LONGEST_RUN_MINUTES = Math.max(...Object.values(MODELS).map(({ minutes }) => minutes));

const isModel = (model) => Object.hasOwn(MODELS, model);

const PREFIX = 'credit-';
// A mistake in a label must not cost more, and is said: a sensitive task must not quietly run on a weaker model.
const modelOfTask = (task) => {
  const named = [...new Set(labelsOf(task).filter((label) => label.startsWith(PREFIX) && label !== LABEL.creditOk))];
  if (!named.length) return { model: DEFAULT, problem: '' };
  if (named.length > 1) return { model: DEFAULT, problem: 'two' };
  const model = named[0].slice(PREFIX.length);
  return isModel(model) ? { model, problem: '' } : { model: DEFAULT, problem: 'unknown' };
};

const writerOf = (model) => ({ model, capUsd: MODELS[model].capUsd });
const reviewerOf = (model) => REVIEWS[model];
// Half of what is left: a big task leaves room for the others. Rounded down to a cent, and never under one slice.
const taskCeilingOf = (model, leftUsd) => {
  const slice = MODELS[model].capUsd;
  const half = Number.isFinite(leftUsd) && leftUsd > 0 ? Math.floor((leftUsd / 2) * 100 + 1e-6) / 100 : 0;
  return Math.max(slice, Math.min(MAX_SLICES * slice, half));
};

// An entry of the cache that lives for an hour costs twice the input to write, one for five minutes what the table says. Which of them claude
// uses is in its answers; where it is not, the dearer one counts. A long prompt on Haiku 5.5 costs five times as much.
const HOUR_CACHE = 2;
const LONG_PROMPT = { 'claude-haiku-5-5': { over: 100000, times: 5 } };
const count = (value) => (Number.isFinite(value) && value > 0 ? value : 0);
const priceAt = (id, usage) => {
  const price = LIST_PRICES_PER_MTOK[id];
  const [input, read, written, output] = [usage.input_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens, usage.output_tokens].map(count);
  const short = Math.min(written, count(usage.cache_creation?.ephemeral_5m_input_tokens));
  const long = LONG_PROMPT[id];
  const times = long && input + read + written > long.over ? long.times : 1;
  return (times * (input * price.input + short * price.cacheWrite + (written - short) * price.input * HOUR_CACHE + read * price.cacheRead + output * price.output)) / 1e6;
};
const costOf = (id, usage, asked) => {
  const known = baseModelId(id);
  if (Object.hasOwn(LIST_PRICES_PER_MTOK, known)) return priceAt(known, usage);
  return Math.max(...[MODELS[asked].id, ...MODELS[asked].mayAnswer].map((other) => priceAt(other, usage)));
};
const WORST = { cache_creation_input_tokens: CONTEXT_TOKENS, output_tokens: MAX_OUTPUT };
const worstAnswer = (model) => costOf('', WORST, model);
const reserveFor = (model, capUsd) => Math.ceil((capUsd + worstAnswer(model)) * 100 - 1e-6) / 100;
const LEAST_USD = Math.min(...Object.keys(MODELS).map((model) => reserveFor(model, writerOf(model).capUsd)));

// What a task can come to at most: its guard lets a run start whose slice still fits under MAX_SLICES slices, and the last answer of that run
// can pass the slice.
const mostOf = (model) => {
  const over = [writerOf(model), reviewerOf(model)].map((run) => reserveFor(run.model, run.capUsd) - run.capUsd);
  return Math.round((MAX_SLICES * MODELS[model].capUsd + Math.max(...over)) * 100) / 100;
};

const isAsked = (id, model) => baseModelId(id) === MODELS[model].id;
const nameOf = (id) => {
  const [, family = '', version = ''] = /^claude-([a-z]+)-(\d{1,2}(?:-\d{1,2})?)$/.exec(baseModelId(id)) || [];
  return family ? `${family[0].toUpperCase()}${family.slice(1)} ${version.replace('-', '.')}` : '';
};

module.exports = { MODELS, DEFAULT, CONTEXT_TOKENS, MAX_OUTPUT, MAX_SLICES, SLICE_ENDS, LONGEST_RUN_MINUTES, modelOfTask, writerOf, reviewerOf, taskCeilingOf, costOf, worstAnswer, reserveFor, LEAST_USD, mostOf, isAsked, nameOf };
