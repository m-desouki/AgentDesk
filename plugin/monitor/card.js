#!/usr/bin/env node
// Cards the owner sees on the monitor, and the answers to the owner's button clicks. One JSON argument per call.
//   card.js decision     '{"title":"…","summary":"…","options":[{"label":"…","effect":"…"}],"combinable":false,"recommend":"…"}'
//        creates a backlog decision (the "waiting on you" list) and fills its explanation; prints the new id.
//        "task": "TASK-12" (or "TASK-12, TASK-13", or "none") says which tasks the question is about. Without it every task
//        the title names counts, and a task labelled needs-decision that is only mentioned has no start card of its own.
//        Refused when a task it asks about depends or waits on one an agent is working on (lib/start-overlap.js);
//        "startsNothing": true when no option starts work on it
//        "combinable": true only when the owner may take all the options together: the card then has a tick box per option and an "All" button
//        Refused when the owner rejected a card about the same task (lib/rejected-card.js); "ownerAsked": "<the owner's words>" when
//        they asked for it again
//        "removes": ["…"] what the owner has today and loses with this choice: the card's text begins with it (lib/card-removes.js)
//        "pictures": ["backlog/docs/…/x.png"] the card shows a button for each that opens it in the system's photos app (lib/card-pictures.js)
//        An option may carry "kind": "yes", "no" or "later" (put off: no rejection); without it the label's words are read
//        "idea": "DRAFT-3" when the card was made from an idea the owner sent to the decisions list (suggestion_to_decision): the idea
//        is off the suggestions list while the card is open (lib/idea-decision.js). Refused for a draft that is gone, or that another
//        open card already holds
//   card.js details      '{"id":"decision-12","summary":"…","options":[…],"recommend":"…"}'
//        (re)writes the explanation of an existing decision / task / draft; "removes" and "pictures" replace their list, [] takes it off; a DRAFT-n also needs "title" (draft ids are reused)
//        Another "task" or other options on an open decision are refused as a new card would be, unless it or this call says "startsNothing": true
//   card.js suggestion-start '{"id":"DRAFT-3","title":"…"}'
//        work starts on a suggestion: the draft becomes a task (backlog draft promote), so it leaves the suggestions list;
//        prints the new task id. The label `later` of an idea put off is taken off the task, so it can start. "title" is optional: when given it must be the draft's title (draft ids are reused)
//   card.js action-open  '{"id":"renew-cert","title":"…","detail":"…","command":"…","risk":"…","question":false,"delegatable":true,"task":"TASK-12"}'
//        a step the owner must do by hand (or a question that needs a typed answer). A card the owner already answered is opened
//        again: it shows as new, and the old click no longer settles it
//        a "task" that depends or waits on one an agent is working on opens the card, with a note that no build or fix starts on it
//   card.js action-done  '{"id":"renew-cert"}'
//   card.js request-close '{"id":"<request id>","status":"picked|done|rejected","message":"…"}'
//        every click gets a closing line: picked when work starts, then done or rejected.
//        "picked" is a claim: a request that is already picked is refused, so two sessions never start the same work.
//        An unknown id and a request that is already closed are refused too (repeating the same closing status is fine).
const fs = require('fs');
const path = require('path');
const { plainCommand } = require('./lib/plain-command');
const { approvalIn, namesPublishing } = require('./lib/push-words');
const { isRefused, readStateJsonOr, readStateText } = require('./lib/state-file');
const { execFileSync } = require('child_process');
const { updateJson, checkJson } = require('./lib/safe-write');
const { closeRequest, NOTE_TYPE, RequestError, CLOSING_STATUSES, withLeftOverNote, withAnswerNote } = require('./lib/requests');
const { latestRequests } = require('./lib/open-requests');
const { isClosedStatus, decisionFacts, decisionTitle, isOfEarlierDecision, isApplied, rememberApplied, answeredStatus, answerArgs, isRefusedStatus, plainAnswerArgs, isChoiceStatus, appliedClicks } = require('./lib/decisions');
const { clickThatClosed } = require('./lib/note-answers');
const { cliCommand } = require('./lib/cli-command');
const { parseFrontmatter } = require('./lib/frontmatter');
const { inQuotes, named } = require('./lib/plain-name');
const { isSystemError, systemErrorText } = require('./lib/file-error');
const { sessionIdIn } = require('./lib/session-binding');
const { FINAL_TYPES } = require('./lib/owner-wait');
const { backlogCommand, backlogHint } = require('./lib/program-path');
const { hiddenCard, deferredIds, DEFERRED_FILES, closeHandledSteps } = require('./lib/card-visibility');
const { startOverlap } = require('./lib/start-overlap');
const { taskRefs } = require('./lib/waiting-on');
const { rejectedCard } = require('./lib/rejected-card');
const { OPTION_KINDS } = require('./lib/option-kind');
const { withRemoves, withoutRemoves } = require('./lib/card-removes');
const { checkPictures } = require('./lib/card-pictures');
const { ideaOf, titleKey } = require('./lib/idea-decision');
const { underTaskCap } = require('./lib/task-cap');
const config = require('./lib/config').loadConfigOrExit('card');

const ITEM_ID = /^(TASK-\d{1,6}(?:\.\d+)*|DRAFT-\d{1,6}|decision-\d{1,6}|[\w.-]{1,64})$/;
const USER_ACTION_ID = /^[\w.-]{1,64}$/;
const REQUEST_ID = /^[0-9a-f]{8,32}$/;
const DECISION_ID = /^decision-\d{1,6}$/;
// Names every object has already: as a card id they would be read as that, not as a key of the file ("constructor" is a function).
const isObjectName = (id) => ['__proto__', 'constructor', 'prototype'].includes(id);
// The one spelling the page looks up: TASK-12 and DRAFT-3 in upper case, decision-4 in lower case.
const cardIdOf = (id) => (/^(?:task|draft)-\d/i.test(id) ? id.toUpperCase() : /^decision-\d+$/i.test(id) ? id.toLowerCase() : id);
const BACKLOG_TIMEOUT_MS = Number(process.env.MONITOR_BACKLOG_TIMEOUT_MS) || 60 * 1000; // a backlog that hangs never keeps a card call
const MAX_MESSAGE = 300;
const MAX_ANSWER = 2000; // the answer to a note may be as long as the note

class CardInputError extends Error {}
class CardUsageError extends CardInputError {} // the argument itself is wrong: exit 2, not 1

const stateFile = (name) => path.join(config.stateDir, name);
const requireText = (input, field) => {
  if (typeof input[field] !== 'string' || !input[field].trim()) throw new CardUsageError(`"${field}" is required`);
  return input[field].trim();
};

const TASK_LIST = /^(?:none|TASK-\d{1,6}(?:\.\d+)*(?:\s*[,\u060C]\s*TASK-\d{1,6}(?:\.\d+)*)*)$/i;
// The owner's words that asked for a card after a rejection.
const OWNER_ASKED = { min: 3, max: 300 };
const ownerAskedOf = ({ ownerAsked }) => {
  if (ownerAsked === undefined || ownerAsked === null) return '';
  const words = typeof ownerAsked === 'string' ? ownerAsked.trim() : '';
  if ([...words].length < OWNER_ASKED.min || [...words].length > OWNER_ASKED.max) throw new CardUsageError(`"ownerAsked" must be the owner's words, ${OWNER_ASKED.min} to ${OWNER_ASKED.max} characters`);
  return words;
};
// What choosing an option means (lib/option-kind.js). Left out, null or "": the page reads the label's words.
const kindOf = (option) => option.kind ?? '';
// true or false as given, undefined when left out
const startsNothingOf = ({ startsNothing }) => {
  if (startsNothing === undefined || startsNothing === null) return undefined;
  if (typeof startsNothing !== 'boolean') throw new CardUsageError('"startsNothing" must be true or false');
  return startsNothing;
};
const REMOVES = { items: 20, length: 100 };
const removesOf = ({ removes }) => {
  if (removes === undefined || removes === null) return [];
  const isShortLine = (item) => typeof item === 'string' && item.trim() && !/[\r\n]/.test(item.trim()) && [...item.trim()].length <= REMOVES.length;
  if (!Array.isArray(removes) || !removes.length || removes.length > REMOVES.items || !removes.every(isShortLine)) throw new CardUsageError(`"removes" must be a list of 1 to ${REMOVES.items} short texts, each one line of at most ${REMOVES.length} characters`);
  return removes.map((item) => item.trim());
};
const picturesOf = ({ pictures }) => {
  if (pictures === undefined || pictures === null) return [];
  const checked = checkPictures(config, pictures);
  if (checked.error) throw new CardUsageError(checked.error);
  return checked.pictures;
};
// keptPictures: the list a card already has, checked when it was given (a file removed since must not block a rewrite).
const explanationOf = (input, keptPictures) => {
  const pictures = keptPictures || picturesOf(input);
  const options = input.options === undefined ? [] : input.options;
  if (!Array.isArray(options) || options.some((o) => !o || typeof o.label !== 'string')) throw new CardUsageError('"options" must be a list of { label, effect }');
  for (const option of options) refuseUnknown(option, OPTION_FIELDS, 'an option');
  if (options.some((o) => kindOf(o) !== '' && !OPTION_KINDS.includes(o.kind))) throw new CardUsageError(`an option's "kind" must be ${OPTION_KINDS.join(', ')}, or left out`);
  if (input.combinable !== undefined && input.combinable !== null && typeof input.combinable !== 'boolean') throw new CardUsageError('"combinable" must be true or false');
  const task = input.task === undefined || input.task === null ? '' : String(input.task).trim();
  if (task && !TASK_LIST.test(task)) throw new CardUsageError('"task" must be TASK-n, several of them with commas, or "none"');
  const ownerAsked = ownerAskedOf(input);
  return withRemoves({
    ...(task ? { task: task.toUpperCase() } : {}),
    ...(ownerAsked ? { ownerAsked } : {}),
    ...(startsNothingOf(input) === true ? { startsNothing: true } : {}),
    summary: requireText(input, 'summary'),
    options: options.map((o) => ({ label: o.label, effect: String(o.effect || ''), ...(kindOf(o) ? { kind: o.kind } : {}) })),
    ...(input.combinable === true ? { combinable: true } : {}),
    ...(pictures.length ? { pictures } : {}),
    recommendation: typeof input.recommend === 'string' ? input.recommend : String(input.recommendation || ''),
    ...(typeof input.title === 'string' && input.title.trim() ? { title: input.title.trim() } : {}),
  }, removesOf(input), config.language);
};

const writeDetails = (id, input, { keepTask = false, idea = null } = {}) => {
  if (!ITEM_ID.test(id) || isObjectName(id)) throw new CardUsageError(`invalid id ${JSON.stringify(id)}`);
  if (/^DRAFT-/.test(id) && !input.title) throw new CardUsageError('a DRAFT explanation needs "title" (the draft\'s exact title): draft ids are reused');
  const isDecision = DECISION_ID.test(id);
  if (/^(TASK|DRAFT)-/i.test(id) && input.pictures !== undefined && input.pictures !== null) throw new CardUsageError('"pictures" are shown on decision and step cards only, not on a task or a draft');
  if (input.task && !isDecision) throw new CardUsageError('"task" says what a decision is about; it goes on a decision only');
  if (startsNothingOf(input) !== undefined && !isDecision) throw new CardUsageError('"startsNothing" says that no option of a decision starts work; it goes on a decision only');
  updateJson(stateFile('details.json'), (details) => {
    // a decision's explanation written again keeps what it is about, what it removes, the words that asked for it and that it starts
    // nothing; a new decision starts clean, even on a reused id
    const { task, removes, ownerAsked, startsNothing, idea: keptIdea } = (isDecision && keepTask && Object.hasOwn(details, id) && details[id]) || {};
    const heldIdea = idea || keptIdea;
    // "pictures" left out keeps the list of any card; [] takes it off
    const keptPictures = keepTask && (input.pictures === undefined || input.pictures === null) ? details[id]?.pictures : undefined;
    // "options", "combinable" and "recommend" left out keep what the card offered: a corrected summary never takes its buttons away.
    // New options without "recommend" start with no recommendation: the old one named the old options.
    const kept = keepTask && Object.hasOwn(details, id) ? details[id] || {} : {};
    const keepsOptions = input.options === undefined && Array.isArray(kept.options);
    const choices = {
      ...(keepsOptions ? { options: kept.options } : {}),
      ...(keepsOptions && input.combinable === undefined && kept.combinable === true ? { combinable: true } : {}),
      ...(keepsOptions && input.recommend === undefined && input.recommendation === undefined && typeof kept.recommendation === 'string' ? { recommendation: kept.recommendation } : {}),
    };
    const given = { ...choices, ...input };
    // "removes" left out keeps the list; another list replaces it, and [] takes it off. The old line leaves kept options too.
    const isNewList = Array.isArray(input.removes);
    const said = isNewList ? withoutRemoves(given, removes, config.language) : { ...(removes ? { removes } : {}), ...given };
    if (isNewList && !input.removes.length) delete said.removes;
    // "startsNothing" left out keeps what the card said; false takes it off
    const nothing = startsNothingOf(input) ?? startsNothing === true;
    details[id] = { ...(task ? { task } : {}), ...explanationOf({ ...(ownerAsked ? { ownerAsked } : {}), ...said, startsNothing: nothing }, keptPictures), ...(heldIdea ? { idea: heldIdea } : {}) };
  });
};

// A step card's pictures live in details.json beside the other explanations. A card opened anew (a closed or answered one, or a
// reused id) is another matter: it has only the pictures given with it.
const writeStepPictures = (id, pictures, { isAnew }) => {
  if (pictures === null && !isAnew) return;
  const file = stateFile('details.json');
  if (!pictures?.length && !readDetails()[id]?.pictures) return;
  updateJson(file, (details) => {
    const { pictures: _old, ...entry } = details[id] || {};
    if (pictures?.length) details[id] = { ...entry, pictures };
    else if (Object.keys(entry).length) details[id] = entry;
    else delete details[id];
  });
};

// The owner said no to a card about this task: the matter is stopped until they ask for it again in words.
const refuseRejected = (input, title) => {
  if (ownerAskedOf(input)) return;
  const task = String(input.task ?? '').trim();
  const found = rejectedCard(config, taskRefs(task || title), savedRequests());
  if (!found) return;
  const when = found.at ? `on ${found.at}` : `(no click on file says when; it was asked on ${found.date || 'an unknown date'})`;
  throw new CardInputError(`${found.id} ${inQuotes(found.title)} about ${found.task} was rejected by the owner ${when}. The matter is stopped: do not ask again. Only if the owner asked for it again in words, send those words as ownerAsked.`);
};

// A card must not offer to start a task that is behind a running one. Which tasks a card asks about: its "task", else those its
// title names (the rule of askedTasksOf, lib/waiting-on.js). Only a row with a sign of an agent at work holds (lib/start-overlap.js), so
// a row left "working" after its agent died refuses nothing; a run on the owner's Console credit holds like an agent.
const behindText = (found) => `${found.task} waits on ${found.running}, which ${found.credit ? "a run on the owner's Console credit" : 'an agent'} is working on`;
const behindOf = (tasks) => startOverlap(config, taskRefs(tasks), { session: sessionIdIn() });
const refuseOverlap = (input, title) => {
  if (startsNothingOf(input) === true) return;
  const task = String(input.task ?? '').trim();
  const found = behindOf(task || title);
  if (found) throw new CardInputError(`${behindText(found)}. Do not offer to start it: record the wait and tell the owner. If no option of this card starts work on it, send startsNothing: true.`);
};
// The explanation of an open decision written again with another "task" or other option labels asks the same question as a new card: the
// same check, unless the call or the card said startsNothing. The same task and labels sent again are not a change (a card made before
// startsNothing was stored must stay rewritable). Words alone (summary, recommend) are not checked, nor a decision that is closed.
const labelsOf = (options) => JSON.stringify(Array.isArray(options) ? options.map((o) => String(o?.label)).sort() : options);
const refuseChangedOverlap = (id, input) => {
  if (!DECISION_ID.test(id)) return;
  const kept = readDetails()[id] || {};
  if ((startsNothingOf(input) ?? kept.startsNothing === true) === true) return;
  const keptTask = String(kept.task ?? '').trim();
  const task = String(input.task ?? '').trim() || keptTask;
  const hasOtherTask = task.toUpperCase() !== keptTask.toUpperCase();
  const hasOtherOptions = input.options !== undefined && labelsOf(input.options) !== labelsOf(kept.options || []);
  if (!hasOtherTask && !hasOtherOptions) return;
  const decision = decisionFacts(config.backlogDir, id);
  if (!decision || isClosedStatus(decision.status)) return;
  const found = behindOf(task || decisionTitle(config.backlogDir, id));
  if (found) throw new CardInputError(`${behindText(found)}. ${id} must not offer to start it: nothing was changed. Record the wait and tell the owner. If no option of this card starts work on it, send startsNothing: true.`);
};

// A step card's "task" is the task the step blocks, and a task that waits may rightly have one: the card opens, and the coordinator is told
// that neither the step nor a click on it starts work there. Never a refusal: a step starts no agent, and the launch hook holds the build.
const stepBehindLine = (task) => {
  const id = String(task || '').trim();
  if (!/^TASK-\d{1,6}(?:\.\d+)*$/i.test(id)) return '';
  const found = behindOf(id);
  return found ? `. NOTE: ${behindText(found)}: do not start a build or fix on ${found.task} for this step, nor when the owner hands it to you, until ${found.running} has no agent at work` : '';
};

// The backlog CLI is the only writer of backlog files.
const backlog = (args) => {
  const command = backlogCommand(args);
  try { return execFileSync(command.program, command.args, { cwd: config.repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: BACKLOG_TIMEOUT_MS }); }
  catch (e) {
    if (e.code === 'ENOENT') throw new CardInputError(`the \`backlog\` CLI is not installed; decisions, tasks and suggestions live in the project backlog${backlogHint()}`);
    if (e.code === 'ETIMEDOUT') throw new CardInputError(`backlog ${args.slice(0, 2).join(' ')} gave no answer in ${Math.round(BACKLOG_TIMEOUT_MS / 1000)} s and was stopped; run it in a terminal to see what it waits for`);
    // the first command of version 2 in a project of version 1 also says what it upgraded, before the error
    const lines = String(e.stderr || e.stdout || e.message).trim().split('\n');
    throw new CardInputError(`backlog ${args.slice(0, 2).join(' ')} failed: ${inQuotes(lines.find((line) => !/^(Upgraded|Updated) Backlog /.test(line)) || lines[0], 300)}`);
  }
};

// Its output names the new id ("decision-12").
const createBacklogDecision = (title) => {
  // the title is one argument of the backlog CLI: one that starts with a dash would be read as an option
  if (title.startsWith('-')) throw new CardUsageError('a decision title cannot start with "-" (the backlog CLI would read it as an option); start it with a word');
  const output = backlog(['decision', 'create', title, '--plain']);
  const id = (/decision-\d+/i.exec(output) || [])[0];
  if (!id) throw new CardInputError(`backlog created the decision but printed no id: ${inQuotes(output)}`);
  return id.toLowerCase();
};

// Work starts on a suggestion: `backlog draft promote` turns the draft into a task, so the draft is gone from the suggestions
// list in the same step. The CLI does not print the new task's id; it is the task file that was not there before.
const DRAFT_ID = /^DRAFT-\d{1,6}$/;
const taskFileIds = () => {
  try { return fs.readdirSync(path.join(config.backlogDir, 'tasks')).map((name) => (/^task-(\d+(?:\.\d+)*)\b/i.exec(name) || [])[1]).filter(Boolean); }
  catch { return []; }
};
const LATER = 'later';
// The labels of the task file whose number is given; none when it cannot be read.
const taskLabels = (number) => {
  const dir = path.join(config.backlogDir, 'tasks');
  try {
    const name = fs.readdirSync(dir).find((n) => (/^task-(\d+(?:\.\d+)*)\b/i.exec(n) || [])[1] === number);
    const labels = name ? parseFrontmatter(fs.readFileSync(path.join(dir, name), 'utf8').replace(/\r\n/g, '\n')).labels : [];
    return Array.isArray(labels) ? labels.map(String) : [];
  } catch { return []; }
};
// Backlog.md 1 prints "Task DRAFT-3 - Title" and says nothing about a missing draft; version 2 prints "# DRAFT-3 - Title" and fails.
const draftTitle = (id) => {
  let shown = '';
  try { shown = backlog(['draft', 'view', id, '--plain']); }
  catch (e) { if (!/not found/i.test(e.message)) throw e; }
  return ((/^(?:Task|#) DRAFT-\d+ - (.*)$/im.exec(shown) || [])[1] || '').trim();
};
// The idea a decision card is made from ("idea": "DRAFT-n"): { id, title } as the draft is now, or null when not given.
const ideaInputOf = (input) => {
  if (input.idea === undefined || input.idea === null) return null;
  const id = typeof input.idea === 'string' ? input.idea.trim().toUpperCase() : '';
  if (!DRAFT_ID.test(id)) throw new CardUsageError('"idea" must be the DRAFT-n the card was made from');
  const title = draftTitle(id);
  if (!title) throw new CardInputError(`no draft ${id} (already promoted or archived?): the card was not created`);
  const holder = Object.entries(readDetails()).find(([other, entry]) => DECISION_ID.test(other) && ideaOf(entry)?.id === id && ideaOf(entry).title === titleKey(title)
    && !isClosedStatus(decisionFacts(config.backlogDir, other)?.status ?? 'closed'));
  if (holder) throw new CardInputError(`${holder[0]} is already open for ${id} ${inQuotes(title)}: the card was not created`);
  return { id, title: titleKey(title) };
};
const startSuggestion = (input) => {
  const id = requireText(input, 'id').toUpperCase();
  if (!DRAFT_ID.test(id)) throw new CardUsageError(`invalid suggestion id ${JSON.stringify(input.id)} (expected DRAFT-n)`);
  const title = draftTitle(id);
  if (!title) throw new CardInputError(`no draft ${id} (already promoted or archived?)`);
  const expected = typeof input.title === 'string' ? input.title.trim() : '';
  if (expected && expected !== title) throw new CardInputError(`${id} is now ${inQuotes(title)}, not ${inQuotes(expected)} (draft ids are reused): nothing was changed`);
  // a promoted draft is one more open task: the cap holds here as for `task new`
  const created = underTaskCap(config, (full) => {
    if (full) throw new CardInputError(`${id} stays a suggestion: ${full}. Finish or close one first`);
    const before = new Set(taskFileIds());
    backlog(['draft', 'promote', id]);
    return taskFileIds().filter((number) => !before.has(number));
  });
  if (created.length !== 1) return `suggestion ${id} ${inQuotes(title)} was promoted to a task and left the suggestions list (new task id not found: see \`backlog task list\`; take the label \`${LATER}\` off it if it has one)`;
  const taskId = `TASK-${created[0]}`;
  // «Do it» on an idea put off for later: the task keeps the draft's labels, and `later` would hold it (lib/health.js HOLD_LABELS)
  try { if (taskLabels(created[0]).includes(LATER)) backlog(['task', 'edit', taskId, '--remove-label', LATER]); }
  catch (e) {
    if (!(e instanceof CardInputError)) throw e;
    throw new CardInputError(`suggestion ${id} is now ${taskId}, but its label \`${LATER}\` is still there and holds it: ${e.message}. Take it off: backlog task edit ${taskId} --remove-label ${LATER}`);
  }
  return `suggestion ${id} ${inQuotes(title)} is now ${taskId} and left the suggestions list`;
};

// Safety net (docs/KNOWN-ISSUES.md, 8): the server sets a decision's status when the owner clicks. If that write did not
// happen (an older server, a backlog CLI it could not run), closing the click as done must not leave the decision open.
// Returns what to add to the note; a decision that is already closed, in any words, is left as it is.
// One that was opened again after this click was applied stays open (lib/decisions.js tells the two apart).
const savedRequests = () => {
  try { return latestRequests(readStateText(stateFile('requests.jsonl'))); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
};
const readDetails = () => readStateJsonOr(stateFile('details.json'), null) || {};
const settleDecisionOf = (requestId) => {
  const request = savedRequests().find((row) => row.id === requestId);
  if (!request || request.type !== 'decide' || !DECISION_ID.test(String(request.target)) || !['accepted', 'rejected'].includes(request.choice)) return '';
  const decision = decisionFacts(config.backlogDir, request.target);
  if (!decision || isClosedStatus(decision.status)) return '';
  const { status, date } = decision;
  if (isOfEarlierDecision(request, date)) return `; ${request.target} is a newer decision than this click and stays ${inQuotes(status)}`;
  if (isApplied(config.stateDir, request)) return `; ${request.target} was opened again after this click and stays ${inQuotes(status)}`;
  const answer = answeredStatus(request, readDetails()[request.target]);
  try {
    try { backlog(answerArgs(request.target, answer)); }
    catch (e) { if (answer === request.choice || !isRefusedStatus(e.message)) throw e; backlog(plainAnswerArgs(config.backlogDir, request.target, answer)); }
  }
  catch (e) {
    if (!(e instanceof CardInputError)) throw e;
    throw new CardInputError(`request ${requestId} is marked done, but ${request.target} is still ${inQuotes(status)}: ${e.message}. Close it: backlog decision edit ${request.target} -s ${request.choice}`);
  }
  rememberApplied(config.stateDir, request);
  return `; ${request.target} was still ${inQuotes(status)} and is now ${request.choice}`;
};

// The owner's answer on a card made from an idea (card.js decision with "idea"): what is left to do with the draft, said at every close of
// that click (picked first), so it is not lost when the session forgets the earlier suggestion_to_decision.
const ideaLine = (requestId) => {
  const request = savedRequests().find((row) => row.id === requestId);
  if (!request || request.type !== 'decide' || !DECISION_ID.test(String(request.target))) return '';
  const idea = ideaOf(readDetails()[request.target]);
  if (!idea) return '';
  const what = request.choice === 'accepted' ? `on yes: monitor_suggestion_start {"id":"${idea.id}","title":${JSON.stringify(idea.title)}}` : `on no: backlog draft archive ${idea.id}`;
  return `. ${request.target} was made from idea ${idea.id} ${inQuotes(idea.title)}: ${what} (a postponement leaves the draft as it is)`;
};

// When a card counts as opened: now, for a new one, a closed one, or one the owner answered since (his click is then older than
// the card and settles nothing). Any other change of an open card keeps its age.
const openedAt = (id, current) => {
  const now = Date.now();
  if (!current) return new Date(now).toISOString();
  const clicks = savedRequests().filter((row) => row.target === id && FINAL_TYPES.has(row.type) && row.status !== 'superseded').map((row) => Date.parse(row.createdAt || '') || 0);
  const newest = Math.max(0, ...clicks);
  const isUnanswered = current.status === 'open' && newest < Date.parse(current.createdAt || '');
  return isUnanswered ? current.createdAt : new Date(Math.max(now, newest + 1)).toISOString();
};

// The owner set the earlier opening aside, not this one: a card that was closed (or is new) starts without a deferral.
const dropDeferral = (id) => {
  const file = stateFile(DEFERRED_FILES.user_action);
  if (deferredIds(file).has(id)) updateJson(file, (ids) => ids.filter((other) => other !== id), []);
};

// After the answer to a note. Asking is not agreeing: a decision that says accepted or rejected with no click of the owner on it is
// said here, where the coordinator reads it. Only said: the backlog program writes the status, and the owner may have said yes in the chat.
const unchosenLine = (requestId) => {
  const rows = savedRequests();
  const target = String(rows.find((row) => row.id === requestId && row.type === NOTE_TYPE)?.target || '');
  if (!DECISION_ID.test(target)) return '';
  const decision = decisionFacts(config.backlogDir, target);
  if (!decision || !isChoiceStatus(decision.status)) return '';
  // the newest of each, as the page takes them
  const newest = (type) => rows.filter((row) => row.target === target && row.type === type).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
  if (clickThatClosed(decision, newest('decide'), newest(NOTE_TYPE), appliedClicks(config.stateDir))) return '';
  return `. WARNING: ${target} is ${inQuotes(decision.status)} and no click of the owner on its card says so. A note is never a yes. If they said yes or no in words in the chat, that is fine; only if they did not, open the card again: backlog decision edit ${target} -s proposed`;
};

// What to say after opening a card: never a plain "open" for one the page does not show as waiting.
const openedLine = (plain, kind, id, createdAt) => {
  const hidden = hiddenCard(config, kind, id, createdAt);
  if (!hidden) return plain;
  if (hidden.deferred) return `${plain}, but deferred: the owner set ${id} aside, so it is listed as deferred and not counted as waiting. They can bring it back on the page.`;
  const again = kind === 'decision' ? 'Ask again with a new decision' : 'Open it again under a new id';
  return `${plain}, but the page does NOT show it: the owner's earlier ${inQuotes(hidden.click.type, 64)} click (request ${named(hidden.click.id)}, ${named(hidden.click.status)}) still answers ${id}. ${again}.`;
};

// The fields each verb reads. Any other name is refused: a misspelled "options" used to make a card with no choices, without a word.
const FIELDS = {
  decision: ['title', 'summary', 'options', 'combinable', 'recommend', 'recommendation', 'task', 'startsNothing', 'ownerAsked', 'removes', 'pictures', 'idea', 'matters'],
  details: ['id', 'title', 'summary', 'options', 'combinable', 'recommend', 'recommendation', 'task', 'startsNothing', 'removes', 'pictures'],
  'suggestion-start': ['id', 'title'],
  'action-open': ['id', 'title', 'detail', 'command', 'phrase', 'risk', 'question', 'delegatable', 'task', 'pictures', 'matters'],
  'action-done': ['id'],
  'request-close': ['id', 'status', 'message', 'by', 'asks'],
};
const OPTION_FIELDS = ['label', 'effect', 'kind'];
const refuseUnknown = (input, known, where) => {
  const unknown = Object.keys(input).filter((key) => !known.includes(key));
  if (unknown.length) throw new CardUsageError(`${where} has no field ${unknown.map((key) => JSON.stringify(key.slice(0, 40))).join(', ')}; it has ${known.join(', ')}`);
};
const usageText = () => [
  `usage: ${cliCommand(`card <${Object.keys(VERBS).join('|')}> '<json>'`)}`,
  ...Object.entries(FIELDS).map(([verb, fields]) => `  ${verb}: ${fields.filter((field) => field !== 'recommendation').join(', ')}`),
  `  options is a list of { "label": "…", "effect": "…", "kind": "${OPTION_KINDS.join('|')}" }`,
].join('\n');

// The words the owner has to type in the chat, shown with their own Copy button: one line, as they will be pasted.
const MAX_PHRASE = 200;
const phraseOf = (input) => {
  if (input.phrase === undefined) return '';
  if (typeof input.phrase !== 'string') throw new CardUsageError('"phrase" must be a string');
  const phrase = plainCommand(input.phrase);
  if (phrase.includes('\n')) throw new CardUsageError('"phrase" must be one line');
  if ([...phrase].length > MAX_PHRASE) throw new CardUsageError(`"phrase" is over ${MAX_PHRASE} characters`);
  return phrase;
};

// A phrase that names a publishing action is read as the push guard will read it once typed, and the session is told what that
// approves (TASK-701). A line, not a refusal: a phrase may ask for other work in the same words ("yes, merge the two cards").
const guardLine = (phrase) => {
  if (!namesPublishing(phrase)) return '';
  const { kinds } = approvalIn(phrase);
  return `\nThe push guard reads this phrase as approving: ${kinds.join(', ') || 'nothing'}. If the step needs more than that, open it again with a plainer phrase.`;
};

const VERBS = {
  decision: (input) => {
    const title = requireText(input, 'title');
    explanationOf(input); // reject a bad explanation before the backlog file exists
    refuseRejected(input, title);
    refuseOverlap(input, title);
    const idea = ideaInputOf(input);
    // the explanation must be writable before the decision exists: else each try would leave one more decision with a title only
    checkJson(stateFile('details.json'));
    const id = createBacklogDecision(title);
    writeDetails(id, { ...input, title: undefined, idea: undefined }, { idea });
    const from = idea ? `, made from ${idea.id} (the idea is off the suggestions list while the card is open; on yes: monitor_suggestion_start ${idea.id}, on no: backlog draft archive ${idea.id})` : '';
    return openedLine(`decision ${id} created with its explanation${from}`, 'decision', id);
  },
  details: (input) => {
    const id = cardIdOf(requireText(input, 'id'));
    refuseChangedOverlap(id, input);
    writeDetails(id, input, { keepTask: true });
    return `details saved for ${id}`;
  },
  'suggestion-start': startSuggestion,
  'action-open': (input) => {
    const id = requireText(input, 'id');
    if (!USER_ACTION_ID.test(id) || /^(task|decision|draft)-/i.test(id) || isObjectName(id)) throw new CardUsageError(`invalid user-action id ${JSON.stringify(id)}`);
    const title = requireText(input, 'title');
    const given = input.task === undefined || input.task === null ? '' : String(input.task).trim();
    if (given && !/^TASK-\d{1,6}(?:\.\d+)*$/i.test(given)) throw new CardUsageError('"task" of a step must be one task id, TASK-n, or left out');
    const phrase = phraseOf(input);
    // null: not given
    const pictures = input.pictures === undefined || input.pictures === null ? null : picturesOf(input);
    let createdAt = '';
    let wasOpen = false;
    let isAnew = false;
    updateJson(stateFile('user-actions.json'), (actions) => {
      createdAt = openedAt(id, actions[id]);
      wasOpen = actions[id]?.status === 'open';
      isAnew = actions[id]?.createdAt !== createdAt;
      // The page shows a card only when id equals its key, status is "open" and createdAt is set.
      actions[id] = {
        id, title, detail: String(input.detail || ''), command: String(input.command || ''), ...(phrase ? { phrase } : {}), risk: String(input.risk || ''),
        ...(input.question ? { kind: 'question' } : {}), ...(given ? { task: given.toUpperCase() } : {}), delegatable: input.delegatable !== false, status: 'open',
        createdAt,
      };
    });
    writeStepPictures(id, pictures, { isAnew });
    if (!wasOpen) dropDeferral(id);
    return `${openedLine(`user action ${id} is open`, 'user_action', id, createdAt)}${stepBehindLine(given)}${guardLine(phrase)}`;
  },
  'action-done': (input) => {
    const id = requireText(input, 'id');
    let known = false;
    updateJson(stateFile('user-actions.json'), (actions) => { known = Object.hasOwn(actions, id) && Boolean(actions[id]); if (known && actions[id].status !== 'skipped' && actions[id].status !== 'done') actions[id] = { ...actions[id], status: 'done', doneAt: new Date().toISOString() }; });
    if (!known) throw new CardInputError(`no user action ${id}`);
    return `user action ${id} closed`;
  },
  'request-close': (input) => {
    const id = requireText(input, 'id');
    if (!REQUEST_ID.test(id)) throw new CardUsageError(`invalid request id ${JSON.stringify(id)}`);
    if (!CLOSING_STATUSES.includes(input.status)) throw new CardUsageError(`"status" must be one of ${CLOSING_STATUSES.join(', ')}`);
    const message = String(input.message || '');
    if (input.asks !== undefined && typeof input.asks !== 'boolean') throw new CardUsageError('"asks" must be true or false');
    const isNote = savedRequests().some((row) => row.id === id && row.type === NOTE_TYPE);
    const limit = isNote ? MAX_ANSWER : MAX_MESSAGE;
    if ([...message].length > limit) throw new CardUsageError(`"message" is over ${limit} characters`);
    // who answers: the session id when the harness gives one, so a second session sees who already picked it
    // CLAUDE_CODE_SESSION_ID is what Claude Code sets; CLAUDE_SESSION_ID, read here before, is kept behind it
    const by = typeof input.by === 'string' && input.by.trim() ? input.by.trim().slice(0, 64) : (sessionIdIn() || String(process.env.CLAUDE_SESSION_ID || '')).slice(0, 64);
    // "monitor" is the server's own name for the clicks it closed itself (lib/finished-clicks.js): a caller never takes it
    if (/^monitor$/i.test(by)) throw new CardUsageError('"by" cannot be "monitor": that name is the monitor server\'s own');
    let note;
    try { note = closeRequest(stateFile('requests.jsonl'), { id, status: input.status, message, by, asks: input.asks === true }).note; }
    catch (e) { if (e instanceof RequestError) throw new CardInputError(e.message); throw e; }
    // the close is on file: what goes wrong with the step's own card is a note, never a failure of the close
    let stepNote = '';
    if (input.status === 'done') try { closeHandledSteps(config.stateDir); } catch (e) { stepNote = `. NOTE: the card of a handed-over step could not be closed (${inQuotes(e.message, 200)}); the monitor tries again by itself`; }
    const said = isNote && input.status !== 'picked' ? `${withAnswerNote(note)}${unchosenLine(id)}` : note;
    const fromIdea = ideaLine(id);
    return input.status === 'done' ? withLeftOverNote(`${said}${stepNote}${settleDecisionOf(id)}${fromIdea}`) : `${said}${fromIdea}`;
  },
};

const main = () => {
  const [verb, json] = process.argv.slice(2);
  if (!Object.hasOwn(VERBS, verb)) throw new CardUsageError(usageText()); // an own verb only: "toString" is no verb
  let input;
  try { input = JSON.parse(json || ''); } catch { throw new CardUsageError('the argument must be one JSON object'); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CardUsageError('the argument must be one JSON object');
  refuseUnknown(input, FIELDS[verb], `card ${verb}`);
  // TASK-523: read only by the Stop check (hooks/session-guard.js), never stored with the card
  if (input.matters !== undefined && !(Number.isInteger(input.matters) && input.matters >= 1 && input.matters <= 20)) throw new CardUsageError('"matters" must be a whole number from 1 to 20, or left out');
  console.log(`card: ${VERBS[verb](input)}`);
};

try { main(); }
catch (e) {
  if (isSystemError(e)) { console.error(`card: ${systemErrorText(e)}`); process.exit(1); }
  if (!(e instanceof CardInputError) && !isRefused(e)) throw e;
  console.error(`card: ${e.message}`);
  process.exit(e instanceof CardUsageError ? 2 : 1);
}
