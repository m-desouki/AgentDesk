// The owner's choice "credit first", held at the launch of an agent from the main session (hooks/record-agent.js). While work on Console
// credit is on, the choice is credit first (or a share, and it is the credit's turn), the credit is ready and a place there is free, an
// agent on the subscription is refused: the task should be labelled credit-ok and left to the monitor. A build that truly needs what a run
// there lacks is started again with "[sub: kind: what]" in its description, the kind from a closed list (TASK-716): browser (the build
// makes pictures, a mockup or a recording), network, ssh, outside (files outside the repo, live processes), hooks (also settings, rules:
// hooks, settings, keys or rules files), release, unfinished (an agent's unfinished worktree). A reason with no such kind, with under 3
// characters after it, over 80 in all, or with a weak word anywhere, file names and versions aside (tests, checks, git, a worktree, commands, size or speed: a run there
// edits, and the reviewer runs the tests and looks at the page) is refused with words that say which. The tag leaves the note like [~Nm],
// and the reason is kept on the agent's row as creditReason only when the launch would have been refused without it: a launch the credit
// could not take (places full, a fix round) is no bypass.
// Only the FIRST build of a task is refused: an executor on a task with no build on record. Never refused: an agent started by an agent, a
// resumed one, a fork, a built-in helper, a launch with no task id, a review, research, plan, gate, merge or fix round, a review or a fix of a
// result from the credit, a task the credit would not take with the label (tried there before, not To Do, held by a label, a dependency
// that is not on main yet, not found in the backlog, or held by another agent on the subscription: scheduler/credit-fit.js), and any doubt: credit off or stopped, a record that cannot be read, a server that does not answer in time or is another
// project's, an older server that does not say whose turn it is. A wrong refusal stops the coordinator; a wrong pass costs one agent.
// The answer comes from the credit record (lib/credit-spend.js) and the running server's /api/credit. The key is never read.
const { readCredit } = require('./credit-spend');
const { getJson } = require('./server-version');
const { isRootOf } = require('./checkouts');
const { worksOn } = require('./agent-tasks');
const { FORK_TYPE } = require('./launch-text');
const { isHeld, holdsFromCredit, LOOK_ONLY } = require('./scheduler/credit-fit');
const { isPresumedGone, stallOf } = require('./agent-stall');

const ASK_MS = 600; // a hook must stay fast: no answer in this time is a doubt
const SUB_TAGS = /(?<!\s)\s*\[sub:([^[\]\r\n]*)\]/gi;
const MIN_REASON = 3; // after the kind
const MAX_REASON = 80; // the whole reason, kind and all
// The closed list of what a run on the credit truly cannot do (TASK-716), as written before the colon, and the kind each one counts as.
const KINDS = Object.freeze({ browser: 'browser', network: 'network', ssh: 'ssh', outside: 'outside', hooks: 'hooks', settings: 'hooks', rules: 'hooks', release: 'release', unfinished: 'unfinished' });
const KIND_OF = /^(\p{L}+)\s*:\s*(.*)$/u;
// The built-in agents that read pages, search code or answer questions about the tool: no task of the owner's is built by them.
const HELPERS = new Set(['claude-code-guide', 'web-fetch', 'explore', 'plan', 'statusline-setup', 'output-style-setup']);
// The words of a weak reason, in three groups: what the reviewer does after a run on the credit (tests, checks), what a run there has anyway
// or needs not (git, a worktree, commands), and size or speed. In English and Arabic (written as \u escapes: no Arabic outside the
// dictionary). One of them anywhere after the kind makes the reason weak (TASK-716: a reason that also named tests was taken before).
const WEAK_GROUPS = Object.freeze({
  tests: /^(?:tests?|testing|tested|testes|specs?|suites?|unit|e2e|tap|tdd|guards|lint|checks?|checking|verify|\u0627\u062e\u062a\u0628\u0627\u0631(?:\u0627\u062a)?|\u0627\u0644\u0627\u062e\u062a\u0628\u0627\u0631(?:\u0627\u062a)?)$/iu,
  tools: /^(?:npm|npx|node|install|scripts?|commands?|cmds?|shell|bash|terminal|cli|git|commits?|branch(?:es)?|worktrees?|checkout|\u0623\u0648\u0627\u0645\u0631|\u0627\u0648\u0627\u0645\u0631|\u0627\u0644\u0623\u0648\u0627\u0645\u0631|\u062a\u0634\u063a\u064a\u0644)$/iu,
  size: /^(?:big|large|small|quick|fast|slow|idle)$/iu,
});
// A file name ("session-guard.js", "test/x.test.js") or a version ("1.8.5") names what is edited, not a test or a command: its words are
// not looked at. Only a known file ending counts (review of TASK-716): "tests.later", "needs tests/" or "git/merge" are words like others.
const FILE_ENDING = /\.(?:js|mjs|cjs|ts|json|md|sh|ps1|css|html|yml|yaml|toml|txt|png)$/i;
const VERSION = /^v?\d+(?:\.\d+)+$/i;
const isFileWord = (token) => { const bare = token.replace(/^[^\p{L}\p{N}./\\]+|[^\p{L}\p{N}]+$/gu, ''); return FILE_ENDING.test(bare) || VERSION.test(bare); };
const wordsOf = (text) => text.split(/\s+/).filter((token) => token && !isFileWord(token))
  .flatMap((token) => token.split(/[^\p{L}\p{N}]+/u)).map((word) => word.replace(/^\u0648(?=\p{L}{3})/u, '')).filter(Boolean);
// The first weak word of a text and its group, or null.
const weakWordOf = (text) => {
  for (const word of wordsOf(String(text || ''))) {
    const group = Object.keys(WEAK_GROUPS).find((name) => WEAK_GROUPS[name].test(word));
    if (group) return { word, group };
  }
  return null;
};
const isWeakReason = (reason) => Boolean(weakWordOf(reason));
const CREDIT_PLACE = /\bcredit[-/]task-\d+(?:\.\d+)*-[0-9a-f]{8}\b/i;

// One reason, read: { creditReason, kind, written, problem, weak }. problem: '' (taken), 'bad' (under 3 characters after the kind, or over 80
// in all), 'kind' (no kind of the list before a colon), 'weak' (a weak word after the kind; weak: { word, group }). creditReason, as
// "kind: what" with the kind as written, in small letters: only for a reason that is taken.
const readReason = (raw) => {
  const reason = String(raw || '').trim().replace(/\s+/g, ' ');
  const none = { reason, creditReason: '', kind: '', written: '', weak: null };
  if ([...reason].length > MAX_REASON) return { ...none, problem: 'bad' };
  const found = KIND_OF.exec(reason);
  const written = found ? found[1].toLowerCase() : '';
  if (!found || !Object.hasOwn(KINDS, written)) return { ...none, problem: reason ? 'kind' : 'bad' };
  const what = found[2].trim();
  const named = { ...none, kind: KINDS[written], written };
  if ([...what].length < MIN_REASON) return { ...named, problem: 'bad' };
  const weak = weakWordOf(what);
  if (weak) return { ...named, problem: 'weak', weak };
  return { ...named, creditReason: `${written}: ${what}`, problem: '' };
};

// { description, reason, creditReason, kind, written, problem, weak, isBad, isWeak }. Every [sub: …] in the text is read, and the first one
// that is taken wins, so a description that also mentions "[sub:]" in its words is read right (TASK-716: that mention was read as an empty
// reason). With none taken, the last one that says something is the one answered. Only that tag leaves the description, unless it is too
// short or too long: then it stays where it is seen.
const subTagOf = (description) => {
  const text = String(description || '');
  const tags = [...text.matchAll(SUB_TAGS)].map((found) => ({ found, read: readReason(found[1]) }));
  if (!tags.length) return { description: text, reason: '', creditReason: '', kind: '', written: '', problem: '', weak: null, isBad: false, isWeak: false };
  const chosen = tags.find((tag) => !tag.read.problem) || [...tags].reverse().find((tag) => tag.read.reason) || tags[0];
  const { found, read } = chosen;
  const left = read.problem === 'bad' ? text : `${text.slice(0, found.index)} ${text.slice(found.index + found[0].length)}`.replace(/\s+/g, ' ').trim();
  return { description: left, ...read, isBad: read.problem === 'bad', isWeak: read.problem === 'weak' };
};
const isReasonGiven = (description) => Boolean(subTagOf(description).creditReason);

// Launches that are never asked about, whatever the credit says.
const isExempt = (event) => {
  const input = event.tool_input && typeof event.tool_input === 'object' ? event.tool_input : {};
  return Boolean(event.agent_id) // started by an agent
    || Boolean(input.resume) // an agent that goes on
    || String(input.subagent_type || '') === FORK_TYPE // the coordinator itself, with its context
    || HELPERS.has(String(input.subagent_type || '').toLowerCase());
};

// What the server says of the credit, or null when it need not be asked or gives no sure answer. Never throws. A launch with a [sub: …]
// reason is asked about too (TASK-716): its reason is kept only when the launch would have been refused without it.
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

// A row of an agent on the subscription that keeps its task from the credit here: a review, research or plan run only while it is truly
// at work (working, not presumed gone, not stalled past the timeout). One that is done, stopped, failed, silent or stale leaves no build
// work, so it holds nothing (review of TASK-716: such a row let a first build pass silently). An executor's row is a build: isBuilt says so.
const isAtWork = (row, agents, now) => row.status === 'working' && !isPresumedGone(row, now, agents) && stallOf(row, now)?.level !== 'bad';
const isHeldByAgent = (agents, tasks, now = Date.now()) => Object.values(agents || {}).some((row) => row && typeof row === 'object' && row.credit !== true
  && (LOOK_ONLY.includes(row.role) ? isAtWork(row, agents || {}, now) : holdsFromCredit(row)) && tasks.some((task) => worksOn(row, task)));

// Why the credit would hold this launch, without a [sub: …] reason: the words of the choice, or '' when it would not. See creditFirstRefusal.
const heldBy = ({ credit, launch: { role, tasks, text }, agents = {}, isBuilt, taskOf, isCompleted }) => {
  if (role !== 'executor' || !tasks.length || !canTakeTask(credit) || !Array.isArray(credit.tried)) return '';
  if (![isBuilt, taskOf, isCompleted].every((fn) => typeof fn === 'function')) return '';
  const isOnTask = (run) => Boolean(run) && tasks.some((task) => worksOn({ task: run.task }, task));
  if (credit.runs.some((run) => run?.phase === 'working' && isOnTask(run))) return ''; // the hook refuses it with words of its own
  const creditRows = Object.values(agents || {}).filter((row) => row && row.credit === true);
  const isOfCredit = credit.runs.some(isOnTask) || creditRows.some((row) => tasks.some((task) => worksOn(row, task))) || CREDIT_PLACE.test(text);
  // A result of the credit is the coordinator's to review, and to fix: each task runs there once, so a label would start nothing
  if (isOfCredit) return '';
  // only a first build, of tasks that all would start on the credit with the label: no other agent holds them there (TASK-716)
  if (isHeldByAgent(agents, tasks)) return '';
  if (tasks.some((id) => isBuilt(id) || !wouldTake(id, { credit, taskOf, isCompleted }))) return '';
  return credit.source === 'share' ? 'it is the turn of the owner\'s Console credit in the share they chose' : 'the owner\'s choice is Console credit first';
};

const KINDS_TEXT = 'Only what the build itself needs counts, written as [sub: kind: what]: browser (it makes pictures, a mockup or a recording), network, ssh, outside (files outside the repo), hooks (hooks, settings, keys or rules files), release, unfinished (an agent\'s unfinished worktree). Tests, browser tests, checks, git, a worktree, commands, size or speed are no reason: a run there edits files, and the reviewer runs the tests and looks at the page.';
const WEAK_TEXT = {
  tests: 'it names tests or checks, which are the reviewer\'s',
  tools: 'it names git, a worktree or commands, which are no reason: a run there edits files, and the reviewer runs the commands',
  size: 'it names size or speed, which is no reason',
};
// What is said of the [sub: …] tag given, after the refusal itself.
const tagText = (sub) => {
  const head = ' The [sub: …] reason given was not taken:';
  if (!sub || !sub.problem) return ` If the build itself truly needs what a run there lacks, start the agent again with the reason in its description. ${KINDS_TEXT}`;
  if (sub.problem === 'weak') return `${head} after \`${sub.written}:\` ${WEAK_TEXT[sub.weak.group]}. Say what the build itself does, or label the task credit-ok.`;
  if (sub.problem === 'bad') return `${head} it must be [sub: kind: what], with ${MIN_REASON} or more characters after the kind and ${MAX_REASON} at most in all. ${KINDS_TEXT}`;
  return `${head} it names no accepted kind. ${KINDS_TEXT}`;
};

// launch: { role, tasks, text } (text: its description and brief); agents: agents.json; sub: what subTagOf read in the description, or
// nothing. isBuilt(id): a build of the task is on record (lib/start-overlap.js hasBuild). taskOf, isCompleted: see wouldTake. Any of them
// left out, or one that throws, refuses nothing. Returns why the launch is refused, or '': also when its [sub: …] reason is taken.
const creditFirstRefusal = ({ sub = null, ...args }) => {
  const why = heldBy(args);
  if (!why || sub?.creditReason) return '';
  return `AgentDesk: ${why}, and a place is free there, so this agent was not started. Give the task the credit-ok label and a full description of its own, and the monitor starts it.${tagText(sub)}`;
};
// Whether the launch would be refused without a [sub: …] reason: only then is a reason a bypass, kept on the row (TASK-716).
const isHeldForCredit = (args) => Boolean(heldBy(args));

module.exports = { subTagOf, readReason, isWeakReason, isReasonGiven, isExempt, askCredit, canTakeTask, creditFirstRefusal, isHeldForCredit, KINDS, HELPERS, ASK_MS };
