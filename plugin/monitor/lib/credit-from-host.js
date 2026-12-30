// What the monitor's server takes from the credit host (credit-host.js) before the page, the coordinator or the list of live work sees it.
// Whoever is at the host's socket is not proven to be the host (lib/credit-wire.js "WHAT THIS DOES NOT PROVE"), so what it says is data of a
// known shape and nothing more: only the fields named here, each of its own shape. A field that is not one is left out, and so is a run that is not.
// The command for the terminal and every path are made here, from this server's own folders, so nobody at the socket can put words into them.
//
// INTERFACE
//   fromHost({ worktreesDir, reviewsFile }) -> {     reviewsFile: this server's own (lib/credit-service.js REVIEWS_FILE in its state folder)
//     state(value)          GET /api/credit, and the answer to { enabled } and { capUsd }
//     reply(call, value)    the answer to any call, by its call: 'state' | 'setting' as state(), 'key', 'stop', and { error } for all
//     view(value)           { beside, parts } (lib/credit-service.js): the work beside the coordinator's, and the parts of the list of results
//   }
const path = require('path');
const { CREDIT_WORKTREE_NAME, CREDIT_TASK } = require('./credit-folder');
const { cliCommand } = require('./cli-command');

const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/; // tabs and new lines may stand in a message
const isPlain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (max, isLine = true) => (value) => typeof value === 'string' && value.length <= max && !CONTROL.test(value) && !(isLine && /[\n\t]/.test(value));
const word = text(80);
const time = (value) => value === '' || (text(40)(value) && !Number.isNaN(Date.parse(value)));
const number = (value) => Number.isFinite(value);
const orNull = (isGood) => (value) => value === null || isGood(value);
const bool = (value) => typeof value === 'boolean';
const listOf = (isItem, max) => (value) => Array.isArray(value) && value.length <= max && value.every(isItem);
const commit = (value) => typeof value === 'string' && /^[0-9a-f]{40,64}$/.test(value);
const isTask = (value) => text(100)(value) && CREDIT_TASK.test(value);
const isRunId = (value) => typeof value === 'string' && /^[\w-]{1,64}$/.test(value);
const finding = (value) => isPlain(value) && text(1000)(value.file) && text(4000, false)(value.text) && (value.line === undefined || Number.isInteger(value.line));
const waits = (value) => isPlain(value) && word(value.kind) && (value.until === undefined || time(value.until)) && ['needUsd', 'leftUsd'].every((name) => value[name] === undefined || number(value[name]));

// Each by its own shape; `worktree` and `branch` below, against this server's folder.
const RUN = {
  id: isRunId, task: isTask, title: text(500), model: word, reserveUsd: number, phase: word, at: time, answers: number, outcome: word, error: word,
  spentUsd: orNull(number), basis: word, changed: listOf(text(1000), 5000), message: text(20000, false), endedAt: time, files: number, review: word,
  step: word, stepModel: word, round: number, verdict: word, why: word, reviewedBy: word, findings: (value) => number(value) || listOf(finding, 50)(value),
  answeredBy: listOf(word, 4), endedBy: word, notReviewed: word, isFixUnreviewed: bool, status: number, reason: text(4000, false), waits, isStopping: bool,
  isCommitted: bool, hasCommits: bool, tip: commit, base: commit, kind: word, of: isRunId,
};
const pick = (value, shapes) => Object.fromEntries(Object.entries(shapes).filter(([name, isGood]) => Object.hasOwn(value, name) && isGood(value[name])).map(([name]) => [name, value[name]]));

const fromHost = ({ worktreesDir, reviewsFile }) => {
  // the folder and the branch that lib/credit-run.js makes for this task, in this server's own folder; anything else is left out
  const placeOf = (run) => {
    const folder = typeof run.worktree === 'string' ? path.basename(run.worktree) : '';
    const [, task, id] = CREDIT_WORKTREE_NAME.exec(folder) || [];
    if (!id || task !== run.task || run.worktree !== path.join(worktreesDir, folder)) return {};
    const branch = `credit/${task.toLowerCase()}-${id}`;
    return { worktree: run.worktree, ...(run.branch === branch && { branch }) };
  };
  // `at` too: the lists are put in its order
  const run = (value) => (isPlain(value) && isRunId(value.id) && isTask(value.task) && time(value.at) ? { ...pick(value, RUN), ...placeOf(value) } : null);
  const runs = (value, max) => (Array.isArray(value) ? value.slice(0, max).map(run).filter(Boolean) : []);
  // The id alone is taken from its command (lib/credit-service.js): the words around it are this server's.
  const waiting = (value) => {
    const [, id] = isPlain(value) && typeof value.command === 'string' ? / credit-key add ([0-9a-f]{8})$/.exec(value.command) || [] : [];
    return id && number(value.usd) ? { command: cliCommand(`credit-key add ${id}`), usd: value.usd } : null;
  };
  const key = (value) => (isPlain(value) ? pick(value, { saved: bool, since: orNull(time), mode: word, refused: bool, isOrgWide: bool }) : {});
  const STATE = {
    enabled: bool, capUsd: number, limits: (value) => isPlain(value) && number(value.min) && number(value.max), spentUsd: orNull(number), allUsd: orNull(number), reservedUsd: orNull(number),
    leftUsd: number, problem: text(500), since: time, month: word, monthUsd: orNull(number), tasksLeft: orNull(number), isReady: bool, stopped: word,
    tooDear: number, tooDearUsd: orNull(number), source: word, sources: listOf(word, 10), ofTen: number, shares: listOf(number, 10), atOnce: number, isAtOnceBroken: bool,
    lastStarts: (value) => isPlain(value) && number(value.credit) && number(value.plan), isTurn: bool, isCreditNext: bool, lostAt: time,
    service: orNull((value) => isPlain(value) && word(value.kind) && time(value.until)), isPaused: bool, minReserveUsd: number, results: number,
    maxResults: number, fitting: orNull(number), unlabelled: number, claude: orNull(bool), typedError: word,
  };
  const state = (value) => ({ ...pick(value, STATE), key: key(value.key), waiting: waiting(value.waiting), runs: runs(value.runs, 50) });
  const error = (value) => ({ error: word(value.error) ? value.error : 'error', ...(text(200)(value.project) && { project: value.project }) });
  const reply = (call, value) => {
    if (!isPlain(value)) return {};
    if (Object.hasOwn(value, 'error')) return error(value);
    if (call === 'state' || call === 'setting') return state(value);
    if (call === 'key') return { key: key(value.key) };
    if (call === 'stop') return { stopping: value.stopping === true };
    if (call === 'restart') return { isKept: value.isKept === true };
    return {};
  };
  const left = (value) => run(value) || {};
  // lib/credit-wire.js has looked at the shape of these; what it does not name is left out here
  const RUNNING = { task: isTask, step: word, model: word, isHeld: bool };
  const SERVICE = { kind: word, until: time, waiting: listOf(isTask, 5000) };
  const BESIDE = { isOn: bool, stop: word, isHeld: bool, atOnce: number, unlabelled: number, next: listOf(isTask, 5000), yours: listOf(isTask, 5000), tooDear: listOf(isTask, 5000), wrongLabel: listOf(isTask, 5000) };
  const SHARE = { ofTen: number, credit: number, started: number };
  const view = ({ beside, parts }) => ({
    beside: {
      ...pick(beside, BESIDE), reviewsFile, left: beside.left.map(left).filter((one) => one.id && one.worktree),
      ...(beside.running && { running: beside.running.map((run) => pick(run, RUNNING)) }),
      ...(beside.service !== undefined && { service: beside.service && pick(beside.service, SERVICE) }),
      ...(beside.share !== undefined && { share: beside.share && pick(beside.share, SHARE) }),
    },
    parts: { folders: parts.folders.map(left).filter((one) => one.id && one.worktree), ended: runs(parts.ended, 5000) },
  });
  return { state, reply, view };
};

module.exports = { fromHost };
