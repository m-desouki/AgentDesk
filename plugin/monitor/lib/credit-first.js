// The owner's choice "credit first", held at the launch of an agent from the main session (hooks/record-agent.js). While work on Console
// credit is on, the choice is credit first (or a share, and it is the credit's turn), the credit is ready and a place there is free, an
// agent on the subscription is refused: the task should be labelled credit-ok and left to the monitor. A run that truly cannot do it is
// started again with "[sub: reason]" in its description (3 to 80 characters); the tag leaves the note like [~Nm], and the reason is kept on
// the agent's row as creditReason.
// Only the FIRST build of a task is refused: an executor on a task with no build on record. Never refused: an agent started by an agent, a
// resumed one, a fork, a built-in helper, a launch with no task id, a review, research, plan, gate, merge or fix round, a review or a fix of a
// result from the credit, a task the credit would not take with the label (tried there before, not To Do, held by a label, a dependency
// that is not on main yet, or not found in the backlog), and any doubt: credit off or stopped, a record that cannot be read, a server that does not answer in time or is another
// project's, an older server that does not say whose turn it is. A wrong refusal stops the coordinator; a wrong pass costs one agent.
// The answer comes from the credit record (lib/credit-spend.js) and the running server's /api/credit. The key is never read.
const { readCredit } = require('./credit-spend');
const { getJson } = require('./server-version');
const { isRootOf } = require('./checkouts');
const { worksOn } = require('./agent-tasks');
const { FORK_TYPE } = require('./launch-text');
const { isHeld } = require('./scheduler/credit-fit');

const ASK_MS = 600; // a hook must stay fast: no answer in this time is a doubt
const SUB_TAG = /(?<!\s)\s*\[sub:([^[\]\r\n]*)\]/i;
const MIN_REASON = 3;
const MAX_REASON = 80;
// The built-in agents that read pages, search code or answer questions about the tool: no task of the owner's is built by them.
const HELPERS = new Set(['claude-code-guide', 'web-fetch', 'explore', 'plan', 'statusline-setup', 'output-style-setup']);
// The worktree or the branch of a run on the credit, as lib/credit-service.js names them.
const CREDIT_PLACE = /\bcredit[-/]task-\d+(?:\.\d+)*-[0-9a-f]{8}\b/i;

// { description, creditReason, isBad }. A reason that is too short or too long is none: the tag stays in the text, where it is seen,
// and isBad says so.
const subTagOf = (description) => {
  const text = String(description || '');
  const found = SUB_TAG.exec(text);
  if (!found) return { description: text, creditReason: '', isBad: false };
  const reason = found[1].trim().replace(/\s+/g, ' ');
  const { length } = [...reason];
  if (length < MIN_REASON || length > MAX_REASON) return { description: text, creditReason: '', isBad: true };
  return { description: text.replace(SUB_TAG, ' ').replace(/\s+/g, ' ').trim(), creditReason: reason, isBad: false };
};

// Launches that are never asked about, whatever the credit says.
const isExempt = (event) => {
  const input = event.tool_input && typeof event.tool_input === 'object' ? event.tool_input : {};
  return Boolean(event.agent_id) // started by an agent
    || Boolean(input.resume) // an agent that goes on
    || String(input.subagent_type || '') === FORK_TYPE // the coordinator itself, with its context
    || HELPERS.has(String(input.subagent_type || '').toLowerCase())
    || Boolean(subTagOf(input.description).creditReason);
};

// What the server says of the credit, or null when it need not be asked or gives no sure answer. Never throws.
const askCredit = async (config, event, { env = process.env, timeoutMs = ASK_MS } = {}) => {
  try {
    if (isExempt(event)) return null;
    const { enabled, stopped, problem, source, tried } = readCredit(config.root, env);
    if (problem || enabled !== true || stopped || !['credit', 'share'].includes(source)) return null;
    const signal = AbortSignal.timeout(timeoutMs);
    const [who, credit] = await Promise.all(['/api/whoami', '/api/credit'].map((name) => getJson(config.port, name, signal)));
    // tried: the tasks that ran there once, from the record (the server does not send them); such a task never starts there again by itself
    return who && isRootOf(who.root, config.root) && credit && typeof credit === 'object' && Array.isArray(tried) ? { ...credit, tried } : null;
  } catch { return null; }
};

const isCount = (value) => Number.isInteger(value) && value >= 0;
// A place is free: fewer runs at work than the owner lets run at once (one that a label holds takes none), and fewer results waiting for a
// review, the runs at work counted, than hold the credit back.
const hasPlace = (credit) => {
  const active = credit.runs.filter((run) => run && run.phase === 'working');
  return active.filter((run) => run.waits?.kind !== 'owner').length < credit.atOnce && active.length + credit.results < credit.maxResults;
};
// The credit takes a task now. A field an older server does not send is a doubt.
const canTakeTask = (credit) => Boolean(credit) && credit.isReady === true && credit.isPaused === false && credit.service === null && credit.claude === true
  && ['credit', 'share'].includes(credit.source) && credit.isCreditNext === true
  && Number.isFinite(credit.leftUsd) && Number.isFinite(credit.minReserveUsd) && credit.leftUsd >= credit.minReserveUsd
  && Number.isInteger(credit.atOnce) && credit.atOnce >= 1 && isCount(credit.results) && isCount(credit.maxResults) && Array.isArray(credit.runs) && hasPlace(credit);

// Whether the credit would take this task once it is labelled: it is To Do, no label holds it, it never ran there, and every dependency is
// in the completed folder (one still in the tasks folder may not be on main yet, and the credit waits for main). taskOf(id): its front
// matter from the backlog, or undefined; isCompleted(id): the task is in backlog/completed.
const wouldTake = (id, { credit, taskOf, isCompleted }) => {
  const task = taskOf(id);
  if (!task || String(task.status || '') !== 'To Do' || isHeld(task)) return false;
  if (credit.tried.some((other) => worksOn({ task: other }, id))) return false;
  const deps = [].concat(task.dependencies || []).map((dep) => String(dep).trim()).filter(Boolean);
  return deps.every((dep) => isCompleted(dep));
};

// launch: { role, tasks, text } (text: its description and brief); agents: agents.json; isBad: the [sub: …] tag had no usable reason.
// isBuilt(id): a build of the task is on record (lib/start-overlap.js hasBuild). taskOf, isCompleted: see wouldTake. Any of them left out,
// or one that throws, refuses nothing. Returns why the launch is refused, or ''.
const creditFirstRefusal = ({ credit, launch: { role, tasks, text }, agents = {}, isBad = false, isBuilt, taskOf, isCompleted }) => {
  if (role !== 'executor' || !tasks.length || !canTakeTask(credit) || !Array.isArray(credit.tried)) return '';
  if (![isBuilt, taskOf, isCompleted].every((fn) => typeof fn === 'function')) return '';
  const isOnTask = (run) => Boolean(run) && tasks.some((task) => worksOn({ task: run.task }, task));
  if (credit.runs.some((run) => run?.phase === 'working' && isOnTask(run))) return ''; // the hook refuses it with words of its own
  const creditRows = Object.values(agents || {}).filter((row) => row && row.credit === true);
  const isOfCredit = credit.runs.some(isOnTask) || creditRows.some((row) => tasks.some((task) => worksOn(row, task))) || CREDIT_PLACE.test(text);
  // A result of the credit is the coordinator's to review, and to fix: each task runs there once, so a label would start nothing
  if (isOfCredit) return '';
  // only a first build, of tasks that all would start on the credit with the label
  if (tasks.some((id) => isBuilt(id) || !wouldTake(id, { credit, taskOf, isCompleted }))) return '';
  const why = credit.source === 'share' ? 'it is the turn of the owner\'s Console credit in the share they chose' : 'the owner\'s choice is Console credit first';
  const bad = isBad ? ` The [sub: …] reason given was not used: it must be ${MIN_REASON} to ${MAX_REASON} characters.` : '';
  return `AgentDesk: ${why}, and a place is free there, so this agent was not started. Give the task the credit-ok label and a full description of its own, and the monitor starts it. If a run there truly cannot do it, start the agent again with the reason in its description: [sub: reason], ${MIN_REASON} to ${MAX_REASON} characters.${bad}`;
};

module.exports = { subTagOf, isExempt, askCredit, canTakeTask, creditFirstRefusal, HELPERS, ASK_MS };
