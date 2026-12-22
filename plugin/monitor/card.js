#!/usr/bin/env node
// Cards the owner sees on the monitor, and the answers to the owner's button clicks. One JSON argument per call.
//   card.js decision     '{"title":"…","summary":"…","options":[{"label":"…","effect":"…"}],"combinable":false,"recommend":"…"}'
//        creates a backlog decision (the "waiting on you" list) and fills its explanation; prints the new id.
//        "combinable": true only when the owner may take all the options together: the card then has an "All" button
//   card.js details      '{"id":"decision-12","summary":"…","options":[…],"recommend":"…"}'
//        (re)writes the explanation of an existing decision / task / draft; a DRAFT-n also needs "title" (draft ids are reused)
//   card.js suggestion-start '{"id":"DRAFT-3","title":"…"}'
//        work starts on a suggestion: the draft becomes a task (backlog draft promote), so it leaves the suggestions list;
//        prints the new task id. "title" is optional: when given it must be the draft's title (draft ids are reused)
//   card.js action-open  '{"id":"renew-cert","title":"…","detail":"…","command":"…","risk":"…","question":false,"delegatable":true,"task":"TASK-12"}'
//        a step the owner must do by hand (or a question that needs a typed answer). A card the owner already answered is opened
//        again: it shows as new, and the old click no longer settles it
//   card.js action-done  '{"id":"renew-cert"}'
//   card.js request-close '{"id":"<request id>","status":"picked|done|rejected","message":"…"}'
//        every click gets a closing line: picked when work starts, then done or rejected.
//        "picked" is a claim: a request that is already picked is refused, so two sessions never start the same work.
//        An unknown id and a request that is already closed are refused too (repeating the same closing status is fine).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { updateJson } = require('./lib/safe-write');
const { closeRequest, RequestError, CLOSING_STATUSES, withLeftOverNote } = require('./lib/requests');
const { latestRequests } = require('./lib/open-requests');
const { isClosedStatus, decisionFacts, isOfEarlierDecision, isApplied, rememberApplied, answeredStatus } = require('./lib/decisions');
const { cliCommand } = require('./lib/cli-command');
const { FINAL_TYPES } = require('./lib/owner-wait');
const { hiddenCard, deferredIds, DEFERRED_FILES } = require('./lib/card-visibility');
const config = require('./lib/config').loadConfigOrExit('card');

const ITEM_ID = /^(TASK-\d{1,6}(?:\.\d+)*|DRAFT-\d{1,6}|decision-\d{1,6}|[\w.-]{1,64})$/;
const USER_ACTION_ID = /^[\w.-]{1,64}$/;
const REQUEST_ID = /^[0-9a-f]{8,32}$/;
const DECISION_ID = /^decision-\d{1,6}$/;
const MAX_MESSAGE = 300;

class CardInputError extends Error {}

const stateFile = (name) => path.join(config.stateDir, name);
const requireText = (input, field) => {
  if (typeof input[field] !== 'string' || !input[field].trim()) throw new CardInputError(`"${field}" is required`);
  return input[field].trim();
};

const explanationOf = (input) => {
  const options = input.options === undefined ? [] : input.options;
  if (!Array.isArray(options) || options.some((o) => !o || typeof o.label !== 'string')) throw new CardInputError('"options" must be a list of { label, effect }');
  for (const option of options) refuseUnknown(option, OPTION_FIELDS, 'an option');
  if (input.combinable !== undefined && input.combinable !== null && typeof input.combinable !== 'boolean') throw new CardInputError('"combinable" must be true or false');
  return {
    summary: requireText(input, 'summary'),
    options: options.map((o) => ({ label: o.label, effect: String(o.effect || '') })),
    ...(input.combinable === true ? { combinable: true } : {}),
    recommendation: typeof input.recommend === 'string' ? input.recommend : String(input.recommendation || ''),
    ...(typeof input.title === 'string' && input.title.trim() ? { title: input.title.trim() } : {}),
  };
};

const writeDetails = (id, input) => {
  if (!ITEM_ID.test(id)) throw new CardInputError(`invalid id ${JSON.stringify(id)}`);
  if (/^DRAFT-/.test(id) && !input.title) throw new CardInputError('a DRAFT explanation needs "title" (the draft\'s exact title): draft ids are reused');
  updateJson(stateFile('details.json'), (details) => { details[id] = explanationOf(input); });
};

// The backlog CLI is the only writer of backlog files.
const backlog = (args) => {
  try { return execFileSync('backlog', args, { cwd: config.repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) {
    if (e.code === 'ENOENT') throw new CardInputError('the `backlog` CLI is not installed; decisions, tasks and suggestions live in the project backlog');
    throw new CardInputError(`backlog ${args.slice(0, 2).join(' ')} failed: ${String(e.stderr || e.stdout || e.message).trim().split('\n')[0]}`);
  }
};

// Its output names the new id ("decision-12").
const createBacklogDecision = (title) => {
  // the title is one argument of the backlog CLI: one that starts with a dash would be read as an option
  if (title.startsWith('-')) throw new CardInputError('a decision title cannot start with "-" (the backlog CLI would read it as an option); start it with a word');
  const output = backlog(['decision', 'create', title, '--plain']);
  const id = (/decision-\d+/i.exec(output) || [])[0];
  if (!id) throw new CardInputError(`backlog created the decision but printed no id: ${output.trim().slice(0, 200)}`);
  return id.toLowerCase();
};

// Work starts on a suggestion: `backlog draft promote` turns the draft into a task, so the draft is gone from the suggestions
// list in the same step. The CLI does not print the new task's id; it is the task file that was not there before.
const DRAFT_ID = /^DRAFT-\d{1,6}$/;
const taskFileIds = () => {
  try { return fs.readdirSync(path.join(config.backlogDir, 'tasks')).map((name) => (/^task-(\d+(?:\.\d+)*)\b/i.exec(name) || [])[1]).filter(Boolean); }
  catch { return []; }
};
const startSuggestion = (input) => {
  const id = requireText(input, 'id').toUpperCase();
  if (!DRAFT_ID.test(id)) throw new CardInputError(`invalid suggestion id ${JSON.stringify(input.id)} (expected DRAFT-n)`);
  const title = ((/^Task DRAFT-\d+ - (.*)$/im.exec(backlog(['draft', 'view', id, '--plain'])) || [])[1] || '').trim();
  if (!title) throw new CardInputError(`no draft ${id} (already promoted or archived?)`);
  const expected = typeof input.title === 'string' ? input.title.trim() : '';
  if (expected && expected !== title) throw new CardInputError(`${id} is now «${title}», not «${expected}» (draft ids are reused): nothing was changed`);
  const before = new Set(taskFileIds());
  backlog(['draft', 'promote', id]);
  const created = taskFileIds().filter((number) => !before.has(number));
  if (created.length !== 1) return `suggestion ${id} «${title}» was promoted to a task and left the suggestions list (new task id not found: see \`backlog task list\`)`;
  return `suggestion ${id} «${title}» is now TASK-${created[0]} and left the suggestions list`;
};

// Safety net (docs/KNOWN-ISSUES.md, 8): the server sets a decision's status when the owner clicks. If that write did not
// happen (an older server, a backlog CLI it could not run), closing the click as done must not leave the decision open.
// Returns what to add to the note; a decision that is already closed, in any words, is left as it is.
// One that was opened again after this click was applied stays open (lib/decisions.js tells the two apart).
const savedRequests = () => {
  try { return latestRequests(fs.readFileSync(stateFile('requests.jsonl'), 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
};
const readDetails = () => { try { return JSON.parse(fs.readFileSync(stateFile('details.json'), 'utf8')) || {}; } catch { return {}; } };
const settleDecisionOf = (requestId) => {
  const request = savedRequests().find((row) => row.id === requestId);
  if (!request || request.type !== 'decide' || !DECISION_ID.test(String(request.target)) || !['accepted', 'rejected'].includes(request.choice)) return '';
  const decision = decisionFacts(config.backlogDir, request.target);
  if (!decision || isClosedStatus(decision.status)) return '';
  const { status, date } = decision;
  if (isOfEarlierDecision(request, date)) return `; ${request.target} is a newer decision than this click and stays "${status}"`;
  if (isApplied(config.stateDir, request)) return `; ${request.target} was opened again after this click and stays "${status}"`;
  try { backlog(['decision', 'edit', request.target, '-s', answeredStatus(request, readDetails()[request.target])]); }
  catch (e) {
    if (!(e instanceof CardInputError)) throw e;
    throw new CardInputError(`request ${requestId} is marked done, but ${request.target} is still "${status}": ${e.message}. Close it: backlog decision edit ${request.target} -s ${request.choice}`);
  }
  rememberApplied(config.stateDir, request);
  return `; ${request.target} was still "${status}" and is now ${request.choice}`;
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

// What to say after opening a card: never a plain "open" for one the page does not show as waiting.
const openedLine = (plain, kind, id, createdAt) => {
  const hidden = hiddenCard(config, kind, id, createdAt);
  if (!hidden) return plain;
  if (hidden.deferred) return `${plain}, but deferred: the owner set ${id} aside, so it is listed as deferred and not counted as waiting. They can bring it back on the page.`;
  const again = kind === 'decision' ? 'Ask again with a new decision' : 'Open it again under a new id';
  return `${plain}, but the page does NOT show it: the owner's earlier "${hidden.click.type}" click (request ${hidden.click.id}, ${hidden.click.status}) still answers ${id}. ${again}.`;
};

// The fields each verb reads. Any other name is refused: a misspelled "options" used to make a card with no choices, without a word.
const FIELDS = {
  decision: ['title', 'summary', 'options', 'combinable', 'recommend', 'recommendation'],
  details: ['id', 'title', 'summary', 'options', 'combinable', 'recommend', 'recommendation'],
  'suggestion-start': ['id', 'title'],
  'action-open': ['id', 'title', 'detail', 'command', 'risk', 'question', 'delegatable', 'task'],
  'action-done': ['id'],
  'request-close': ['id', 'status', 'message', 'by'],
};
const OPTION_FIELDS = ['label', 'effect'];
const refuseUnknown = (input, known, where) => {
  const unknown = Object.keys(input).filter((key) => !known.includes(key));
  if (unknown.length) throw new CardInputError(`${where} has no field ${unknown.map((key) => JSON.stringify(key.slice(0, 40))).join(', ')}; it has ${known.join(', ')}`);
};
const usageText = () => [
  `usage: ${cliCommand(`card <${Object.keys(VERBS).join('|')}> '<json>'`)}`,
  ...Object.entries(FIELDS).map(([verb, fields]) => `  ${verb}: ${fields.filter((field) => field !== 'recommendation').join(', ')}`),
  '  options is a list of { "label": "…", "effect": "…" }',
].join('\n');

const VERBS = {
  decision: (input) => {
    const title = requireText(input, 'title');
    explanationOf(input); // reject a bad explanation before the backlog file exists
    const id = createBacklogDecision(title);
    writeDetails(id, { ...input, title: undefined });
    return openedLine(`decision ${id} created with its explanation`, 'decision', id);
  },
  details: (input) => {
    writeDetails(requireText(input, 'id'), input);
    return `details saved for ${input.id}`;
  },
  'suggestion-start': startSuggestion,
  'action-open': (input) => {
    const id = requireText(input, 'id');
    if (!USER_ACTION_ID.test(id) || /^(task|decision|draft)-/i.test(id)) throw new CardInputError(`invalid user-action id ${JSON.stringify(id)}`);
    const title = requireText(input, 'title');
    let createdAt = '';
    let wasOpen = false;
    updateJson(stateFile('user-actions.json'), (actions) => {
      createdAt = openedAt(id, actions[id]);
      wasOpen = actions[id]?.status === 'open';
      // The page shows a card only when id equals its key, status is "open" and createdAt is set.
      actions[id] = {
        id, title, detail: String(input.detail || ''), command: String(input.command || ''), risk: String(input.risk || ''),
        ...(input.question ? { kind: 'question' } : {}), ...(/^TASK-\d{1,6}(?:\.\d+)*$/i.test(String(input.task || '')) ? { task: String(input.task).toUpperCase() } : {}), delegatable: input.delegatable !== false, status: 'open',
        createdAt,
      };
    });
    if (!wasOpen) dropDeferral(id);
    return openedLine(`user action ${id} is open`, 'user_action', id, createdAt);
  },
  'action-done': (input) => {
    const id = requireText(input, 'id');
    let known = false;
    updateJson(stateFile('user-actions.json'), (actions) => { known = Boolean(actions[id]); if (known && actions[id].status !== 'skipped' && actions[id].status !== 'done') actions[id] = { ...actions[id], status: 'done', doneAt: new Date().toISOString() }; });
    if (!known) throw new CardInputError(`no user action ${id}`);
    return `user action ${id} closed`;
  },
  'request-close': (input) => {
    const id = requireText(input, 'id');
    if (!REQUEST_ID.test(id)) throw new CardInputError(`invalid request id ${JSON.stringify(id)}`);
    if (!CLOSING_STATUSES.includes(input.status)) throw new CardInputError(`"status" must be one of ${CLOSING_STATUSES.join(', ')}`);
    const message = String(input.message || '');
    if ([...message].length > MAX_MESSAGE) throw new CardInputError(`"message" is over ${MAX_MESSAGE} characters`);
    // who answers: the session id when the harness gives one, so a second session sees who already picked it
    const by = typeof input.by === 'string' && input.by.trim() ? input.by.trim().slice(0, 64) : String(process.env.CLAUDE_SESSION_ID || '').slice(0, 64);
    let note;
    try { note = closeRequest(stateFile('requests.jsonl'), { id, status: input.status, message, by }).note; }
    catch (e) { if (e instanceof RequestError) throw new CardInputError(e.message); throw e; }
    return input.status === 'done' ? withLeftOverNote(`${note}${settleDecisionOf(id)}`) : note;
  },
};

const main = () => {
  const [verb, json] = process.argv.slice(2);
  if (!VERBS[verb]) throw new CardInputError(usageText());
  let input;
  try { input = JSON.parse(json || ''); } catch { throw new CardInputError('the argument must be one JSON object'); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CardInputError('the argument must be one JSON object');
  refuseUnknown(input, FIELDS[verb], `card ${verb}`);
  console.log(`card: ${VERBS[verb](input)}`);
};

try { main(); }
catch (e) {
  if (!(e instanceof CardInputError)) throw e;
  console.error(`card: ${e.message}`);
  process.exit(1);
}
