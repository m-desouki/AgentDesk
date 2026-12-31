// Work on Console credit, as the server runs it: the owner says yes once to an amount for the project's key, and from then on this server starts ready
// tasks by itself as long as that amount lasts. The parts: lib/console-key.js (the key), lib/credit-spend.js (limit and spend),
// lib/scheduler/credit-fit.js (which tasks), lib/credit-claims.js (one worker per task), lib/find-claude.js (the program), lib/credit-run.js
// (the process).
//
// HTTP INTERFACE (for the page). Every answer is JSON. A refusal is { error: <code> } with status 400, 403, 404 or 409.
//   GET  /api/credit
//     { enabled, capUsd, limits: { min, max }, spentUsd, reservedUsd, leftUsd, problem?,          all dollars, OUR ESTIMATE
//       since, month: "2026-12", monthUsd,        spentUsd is what the project's current key spent, since `since`, and the limit is a total for
//       allUsd,                                   that key: no month and no restart gives room again, a new key starts a fresh count, and the same
//                                                 key added again goes on with its own (lib/credit-spend.js). allUsd: everything spent here with
//                                                 every key; monthUsd, the part of it in this month. Both are only to be shown
//       tasksLeft: number|null,                   how many tasks the rest is about enough for; null: fewer than three costs are known
//       isReady,                                  the owner's yes holds, and nothing stopped it: tasks may start
//       hostVersion?,                             the work on the credit still runs with this version, another than the monitor's (credit-client.js)
//       lostAt,                                   '', or when the yes was given that a stop of the monitor (or of the computer) took: the record still
//                                                 holds it (yesAt), this process has no yes, and the owner did nothing about it since
//       stopped,                                  why it was stopped: '' | 'owner' | 'failures' (two in a row) | 'empty' (three in a row that changed nothing) | 'bad-key' | 'org-key' | 'no-credit' |
//                                                 'console-limit' | 'wrong-payer' | 'tampered'
//       tooDear, tooDearUsd,                      tasks whose model sets more aside than is left of the limit: they do not start, and on no weaker model.
//                                                 tooDearUsd: the least that one of them sets aside, null with none
//       source, sources, ofTen, shares,           where work starts ('share' | 'credit'), what may be chosen, how many of every 10 on the credit, [1,3,5,7,9]
//       lastStarts: { credit, plan },             the sides of the last 10 tasks started, as they really were (scheduler/credit-share.js)
//       isTurn,                                   false: a task fits, and it is the subscription's turn
//       isCreditNext,                             the next task is the credit's, whether one fits or not: always with credit first (lib/credit-first.js asks)
//       service: { kind, until } | null,          the service failed and not the work ('network' | 'overloaded', lib/credit-wait.js): what was cut off waits
//                                                 until then and tries again by itself, and nothing else starts before one try got an answer
//       isPaused, minReserveUsd,                  the owner's pause; the least that must be left for a task to start
//       results, maxResults,                      work that waits for a review, and how much of it may wait. Work that is proven to be in the
//                                                 main branch waits no more, also while its folder is still there
//       fitting: number|null, unlabelled,         tasks that could start now; those that only lack the label. null: not looked yet
//       key: { saved, since, mode, refused },     mode 'typed': the key is stored nowhere, and `waiting` has the command for the terminal
//       waiting: { command, usd } | null,
//       isUnsupported?,                           true where a run could not be stopped (Windows): it is off and cannot be turned on
//       claude: true|false|null,                  is the program there; null: off, or still looking
//       runs: [ { id, task, title, model, reserveUsd, phase, at, answers, outcome?, error?, spentUsd?, basis?, changed?, worktree?, branch?, message?,
//                 endedAt?, files?, review?, step?, stepModel?, round?, verdict?, why?, reviewedBy?, findings?, answeredBy?, notReviewed?, isFixUnreviewed?, status?, reason?, waits? } ] }
//     One of these is a task with all its runs: the work, its reviews and the fixes. spentUsd is their sum. While it works, step ('build' |
//     'review' | 'fix'), stepModel and reserveUsd are those of the run that is on. verdict, why, findings: of the last review (lib/credit-review.js).
//     answeredBy: the name of the model that did the work, when it was another than `model`. notReviewed: why no review came: 'cap' | 'ceiling' |
//     'stopped' | 'too-large' | 'error' | 'run' (it was cut short) | 'unknown' (an earlier server knew). isFixUnreviewed: a fix worked on it
//     after that last review, so the verdict is about the work before it
//     status, reason: of an error, the HTTP status and what claude said of it: text to show, cleaned and short. waits: { kind, until }
//     while it waits for the service, { kind: 'credit', needUsd, leftUsd } while its next slice waits for money; nothing runs and nothing is
//     set aside for it then. outcome 'stuck': its last slices showed nothing new, so it ended, with its work committed
//     problem: the record cannot be used; it is off, and spentUsd is null. phase: 'working' | 'ended'. runs: newest first, at most 20. Those
//     of an earlier server come from the record, without `title`, `message` and `changed`; 'server' and 'lost' are the ones a restart cut short.
//     endedAt, files (how many it changed): only when they are known. review: what became of the work: 'waits' | 'merged' | 'removed' (not
//     merged) | 'reviewed' (its folder is gone, and more cannot be proven) | 'unchanged' (there was none); left out when nothing is known.
//     git is asked for it on a timer, never by this request (lib/credit-fate.js)
//     typedError: the code of the refusal that met a key typed in a terminal, until the next question or change; else ''
//   POST /api/credit/setting { enabled: true }    the one yes: a window of the system names the amount for this key and the project, and answers
//                                                 when it is closed (2 minutes). Again after a stop, a crash or a restart of the computer
//                            { enabled: false }   ends the runs too
//                            { capUsd: 0 | 5..10000 }   whole dollars; asks in a window when it is raised while tasks may start  -> GET /api/credit
//                                                 0: nothing starts, and turning this on is refused with 'no-limit'
//                            { source: 'share'|'credit' } or { ofTen: 1|3|5|7|9 }   asks nothing: neither lets anything be spent that the yes does not
//   POST /api/credit/key     { do: "add" }   opens a window of the system that takes the key     -> { key: { saved, since, mode } }
//                            { do: "delete" }     asks in a window too, and turns the work off. After either, the next yes is needed again.
//                                                 A key that is deleted in a terminal, or found to be gone, turns it off as well; one that
//                                                 Console refuses, or that cannot be read for now, does not
//   POST /api/credit/stop    {}  ends every run and starts no other until the next yes; { run } ends that one    -> { stopping: true }
//   Codes: 'unusable' 'no-limit' 'no-key' 'no-window' 'no-store' 'not-saved' 'refused' 'no-answer' 'bad-key' 'key-empty' 'key-subscription' 'key-admin'
//   'key-shape' 'key-used' (with { project }: the name of the one that uses it) 'key-record' (the note of the keys cannot be read) 'key-changed' (it no longer matches the key) 'busy' 'debugger' 'no-worktree' 'unknown-run' 'no-host' 'host-left' (lib/credit-client.js) 'asking' (another question is open) 'invalid' 'read-only' 'unsupported'
//
// WHAT PROVES THE YES
//   1. Only a yes in our window of the system lets anything start, and lets more be spent. It names the amount, "with this key until you raise it", the four models and the project.
//      Where no window can be shown the key is not stored either, and the key itself, typed in a terminal that names the same, is the yes.
//   2. The yes and the key are in the memory of one process alone, the credit host (credit-host.js), which a planned restart of the monitor leaves
//      alone; on Windows it is the server. Read once, gone with the end of that process, a stop, turning it off, a failure that
//      stops it, and a key that was added or deleted. The amount is kept with them: a higher one in the file counts for nothing.
//   3. The clicks come with a cookie of their own (PAGE_SECRET in server.js) that is given out with the page and is in no file. The token
//      that local tools read from <state>/action-token is refused here. No command and no tool can say yes.
//   What stays possible for a program of the same account: to write tasks with the label, which then run on the credit until the
//   limit is used up; to change the record or the plugin's own files; to control the screen and press the button; and to read the key from the
//   memory of a running process, and spend with it whatever Console allows. The spend limit of the key's workspace in Console is the only limit that
//   holds against it. SECURITY.md says so.
//
// WHAT HOLDS BEFORE EVERY START
//   On, said yes to, not stopped, not paused; the credit's turn, when the owner chose a share (scheduler/credit-share.js); claude is
//   there; the task is ready and labelled (scheduler/credit-fit.js) and was never tried
//   here (or its one try was refused the key, and another key was saved or the key has been taken since); at most as many runs at once as the owner chose (atOnce, 1 to 5); no more than MAX_RESULTS results without a review, the runs at work
//   counted; the claim on the task, under a lock; and the most the run can cost reserved out of what is left.
//   The model comes from the task's labels alone (lib/credit-models.js), and what it may cost from the table there.
//
// WHAT FOLLOWS A RUN THAT ENDED WELL AND CHANGED SOMETHING
//   Our commit of it, then a review by a second run; after "changes" a fix and another review, at most twice. Each is a run of its own: its own
//   way to the key, its own reservation out of what is left of the limit, and all the checks above again but the pause, the label and
//   the number of results. It is taken from this server's memory only, so a restart ends the row, and the work waits as it is. The verdict
//   can start the next of these runs or none, and nothing else (lib/credit-review.js).
// WHAT FOLLOWS A RUN THAT THE SERVICE CUT OFF
//   The same run again, after a pause that grows (lib/credit-wait.js), at most MAX_WAITS times for a task, fewer when the guard on what a task may cost comes first. Its cost counts, its reservation is given back
//   for the pause, and the next try sets its own aside after all the checks above. What it had changed is committed and gone on from; where it
//   had changed nothing the task begins anew, and may do so after a restart too. It is no failed task, and the yes stays. After a pause one try goes
//   first; when it gets an answer the others follow. A stop, another key, the end of the yes and the limit end the waiting like a run.
//
// BEFORE A RUN STARTS
//   Every start, also of a review, a fix and a try after a pause, first looks whether there is a connection at all (lib/credit-reach.js). Without
//   one claude is not started: nothing is set aside, nothing is counted, no pause of a task is used up, and a new task is not even taken. The
//   starts wait like after a lost connection and look again, at the steps of the same pauses. One look is for all that wait.
//   The look may only delay. Where it is unclear the run starts. After MAX_LOOKS times without a connection one start goes all the same, for a firewall
//   may stop this program and not claude. If that one gets an answer the look is wrong here, and holds nothing back until it finds a connection itself.
//
// WHAT FOLLOWS A RUN THAT USED UP ITS SLICE ('cap', and 'turns' and 'timeout' alike: lib/credit-models.js SLICE_ENDS)
//   The money is given a slice at a time. Such a run is no failure: what it wrote is committed (lib/credit-run.js), and the next slice of the same
//   step follows, with all the checks above, while the work shows something new: a state of the folder (its git tree) that the task never had.
//   The first slice of a step may go to reading alone. After that a slice without news gets one last slice, told to finish the smallest whole
//   part; a last one that brings news goes on as before, one without ends the task as 'stuck', which is a failure, and its work is not reviewed.
//   A review changes no file: it gets one more slice to give its verdict. What one task may cost (lib/credit-models.js taskCeilingOf) is worked out
//   when it starts and kept on its build; what runs that the service cut off cost counts against the limit alone. Where what is left does not
//   cover the next slice the task waits, with its work committed and nothing set aside, until the owner raises the limit or a reservation comes
//   back; a stop, the end of the yes and a restart end that wait.
//
// WHAT FOLLOWS A RUN THAT ENDED BECAUSE AN ANSWER WAS TOO LONG ('too-long', lib/credit-run.js)
//   The same run again, once for a task, at once and with all the checks above: it goes on from what the last one wrote, and is told why that
//   one stopped. Its cost counts in full. The first is no failure; a second ends the task as one.
//
// A LABEL THAT HOLDS THE TASK
//   A review, a fix or a run that goes on from work already done does not start while needs-decision, hold, later or mockup is on the task
//   (scheduler/credit-fit.js isHeld). The task waits as long as that takes, with its work, without a run, a reservation or a place among the tasks at
//   once, and goes on by itself when the label is off and there is a place. A run at work is not stopped by a label.
//
//   A run never pushes, merges, deploys or deletes by itself: it has no commands. One that changed settings, hooks or a place for keys
//   counts as failed (lib/credit-run.js).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const i18n = require('./i18n-safe');
const { cliCommand } = require('./cli-command');
const { createConsoleKey, KeyError } = require('./console-key');
const { nameInWindow } = require('./key-owners');
const { waitForKey } = require('./key-hand-over');
const claims = require('./credit-claims');
const spend = require('./credit-spend');
const { stopOf } = require('./credit-stop');
const runner = require('./credit-run');
const { MODELS, MAX_SLICES, SLICE_ENDS, modelOfTask, writerOf, reviewerOf, reserveFor, taskCeilingOf, LEAST_USD, isAsked: isFromAsked, nameOf } = require('./credit-models');
const { MAX_PROMPT, MAX_DIFF, promptOf, reviewPromptOf, fixPromptOf, resumePromptOf, afterTooLong, afterSlice, lastSlice, verdictNow, findingsOf, verdictOf } = require('./credit-review');
const { lookAtService } = require('./credit-reach');
const { WAITS, MAX_WAITS, MAX_LOOKS, pauseMs, reasonOf } = require('./credit-wait');
const { updateJson } = require('./safe-write');
const { readStateJsonOr } = require('./state-file');
const { createFates } = require('./credit-fate');
const { listResults } = require('./credit-results');
const { expectedTagOf } = require('./expected-time');
const { CREDIT_WORKTREE_NAME: WORKTREE, CREDIT_TASK } = require('./credit-folder');
const { hasLabel, LABEL } = require('./scheduler/rules');
const { stopRefusal } = require('./platform');
const { isHeld } = require('./scheduler/credit-fit');
const { IS_PLAN_LIMIT_TRUSTED, SHARES, sourcesOffered, lastStarts, countOf, isCreditNext, shareOut } = require('./scheduler/credit-share');
const { debuggerOpen } = require('./no-debugger');
const { findClaude, trustedPath, networkEnv, certificatesEnv } = require('./find-claude');

const reserveOf = (model) => reserveFor(model, writerOf(model).capUsd);
const modelWord = (model) => `${model[0].toUpperCase()}${model.slice(1)}`;
const REVIEWS_FILE = 'credit-reviews.json';
const ERRORS_FILE = 'credit-errors.json'; // id of the task's build -> { at, outcome, reason }. Not in the record, which must stay small to be read
const LOOK_FOR_TASKS_MS = 15 * 1000;
const KEY_LOOK_MS = 1000; // a terminal can delete or replace the key (credit-key.js)
const TYPED_KEY_MS = 5 * 60 * 1000;
const LOOK_AGAIN_MS = 30 * 1000;
const NAP_MS = 1000;
const TOUCH_MS = 60 * 1000;
const MAX_RESULTS = 6;
const SHOWN_RUNS = 20;
// A run beside a refused one that has had no answer hears its own refusal, which says what it cost: claude takes about 5 s for that.
const REFUSAL_GRACE_MS = 30 * 1000;
// Something is wrong that the other runs share: they end too.
const REFUSED = ['bad-key', 'org-key'];
const ENDS_ALL = [...REFUSED, 'wrong-payer', 'tampered'];
// A run ended with the very thing that ended another one. Either refusal of the key is the same end.
const isSameEnd = (endedBy, outcome) => outcome === endedBy || (REFUSED.includes(endedBy) && REFUSED.includes(outcome));
// Stops of ours that the owner did not ask for: the run ends with them as its outcome, not with 'owner'.
const OWN_STOPS = ['debugger', 'key-changed'];
// What the task ends with also when it was the review that ended so.
const ENDS_REVIEW = ['tampered', ...REFUSED, ...OWN_STOPS];
// The work was done and committed, and only the review did not get through. A stuck task's work is committed too, and gets no review, and so is
// that of a task that ended on a slice: why it went no further is said only after a committed one.
const isAllCommitted = (outcome, notReviewed) => ['done', 'stuck'].includes(outcome) || (Boolean(notReviewed) && (ENDS_REVIEW.includes(outcome) || SLICE_ENDS.includes(outcome)));
class CreditError extends Error {
  constructor(code, status = 400) { super(`credit: ${code}`); this.code = code; this.status = status; }
}

// name: the project's, for the window. readTask(id): the task as /api/item gives it. findTasks(): { fit, unlabelled, builds }, the tasks
// that may start here (scheduler/credit-fit.js). readWorkers(): the agents of /api/state, and those that are archived. isPlanReached(): is
// the plan's usage limit reached; not asked before isPlanLimitTrusted. isAsked(id): is a click of the owner on it open. work(): the owner's settings for starting work
// (lib/work-settings.js). post({ kind, ref, text }): a line in the updates. isReadOnly: a server that only shows recorded state. claude,
// onChange: a change of these settings that holds, for the coordinator's session (lib/credit-changes.js).
// onMove: something that beside() or parts() tells may be another now. isWithoutYes: the monitor's server, which leaves the yes and the key to
// the credit host (lib/credit-client.js): whatever is asked, no yes is taken here.
// extraEnv, consoleKey, typedKeyMs, lookMs, pauseOf, reach: for the tests.
const createCreditService = ({ root, repo, stateDir, name = '', worktreesDir, base = '', language, readTask, findTasks, readWorkers = async () => [], isPlanReached = () => false, isPlanLimitTrusted = IS_PLAN_LIMIT_TRUSTED, isAsked = () => false, work, post, onChange = () => {}, onMove = () => {}, isWithoutYes = false, isReadOnly = false, isUnsupported = Boolean(stopRefusal()), env = process.env, consoleKey = createConsoleKey({ root, name, language, env }), claude, extraEnv = {}, typedKeyMs = TYPED_KEY_MS, lookMs = LOOK_FOR_TASKS_MS, pauseOf = pauseMs, refusalGraceMs = REFUSAL_GRACE_MS, reach = lookAtService, now = Date.now }) => {
  const runs = new Map(); // id of the build -> { shown, process, finished, ... }: a task with all its runs
  const projects = [root, repo];
  let yes = null; // { key, since, capUsd, tag }: what the owner said yes to, the key that was read with it, and the tag its runs count with
  let waiting = null; // { id, capUsd, cancel }: the question that a terminal answers
  let typedError = ''; // why the key typed in a terminal did not turn the work on (a code), for the page
  let turn = 0; // goes up with every stop: an answer to a question from before it starts nothing
  let isClosed = false;
  let hold = null; // { kind, until, count, probe }: the service does not answer. probe: the id of the task that tries it now, '' for none
  let found = null; // the last { fit, unlabelled, credit, due, plan, sides, tooDear, wrongLabel, least }: what may start here, and whose turn it is

  // Nothing is looked for while this is off. A program that was found is checked again at every use; one that was not, after 30 seconds.
  let program = { found: null, looking: null, at: -Infinity };
  const lookForClaude = async () => {
    if (claude !== undefined) return claude;
    const known = program.found && trustedPath(program.found.place, projects);
    if (known) return known;
    if (!program.looking) {
      if (!program.found && now() - program.at < LOOK_AGAIN_MS) return '';
      program.looking = findClaude({ projects }).catch(() => null).then((found) => { program = { found, looking: null, at: now() }; return found?.file || ''; });
    }
    return program.looking;
  };
  const hasClaude = () => { if (claude !== undefined) return Boolean(claude); lookForClaude(); return program.looking ? null : Boolean(program.found); };
  // What the project's settings mention now, or mentioned when this server started, is not the owner's own.
  const networkAtStart = networkEnv(env, projects);
  const network = () => { const allowed = networkEnv(env, projects); return Object.fromEntries(Object.entries(networkAtStart).filter(([name]) => Object.hasOwn(allowed, name))); };
  const isMine = (id) => runs.has(id) && isActive(runs.get(id));
  // a task that waits, for the owner or for money, has no run at work: the record must keep its runs all the same (lib/credit-spend.js keepTasks)
  const dropKept = isReadOnly ? () => {} : spend.keepTasks(root, isMine, env);
  const isPaid = (id) => [...runs.values()].some((run) => isActive(run) && run.step?.id === id); // each run of a task has its own reservation
  let closing = null; // one look at a time: it waits for `ps`
  const settleLost = () => {
    const failed = (e) => console.error('credit: the runs of an earlier server could not be settled', (e && e.code) || 'error');
    closing = closing || claims.closeLost(stateDir, isMine).catch(failed).finally(() => { closing = null; });
    try { spend.settleLost(root, env, now(), isPaid); } catch (e) { failed(e); }
  };
  if (!isReadOnly && !isUnsupported) settleLost();
  const worktreeOf = ({ id, task }) => path.join(worktreesDir, `credit-${task}-${id}`);
  const branchOf = ({ id, task }) => `credit/${String(task).toLowerCase()}-${id}`;
  const firstOf = (run) => ({ id: run.of || run.id, task: run.task });
  // their watcher ended them (lib/credit-watch.sh); what they did is still there, and may be cleaned like any other worktree. Only a folder that
  // a run can have: the record alone names it, and one with `..` in it would lead out of worktreesDir
  const cutShort = isReadOnly || isUnsupported ? [] : spend.readCredit(root, env).runs.filter((run) => ['server', 'lost'].includes(run.outcome) && WORKTREE.test(`credit-${firstOf(run).task}-${firstOf(run).id}`) && fs.existsSync(worktreeOf(firstOf(run))));
  for (const run of cutShort) { try { runner.unlockWorktree(repo, worktreeOf(firstOf(run))); } catch { /* it was unlocked before */ } }

  const isActive = ({ shown }) => shown.phase !== 'ended';
  const active = () => [...runs.values()].filter(isActive);
  let missed = 0; // looks in a row that found no connection
  let reaching = null; // the look that is on its way
  let isTriedAnyway = false; // a run was started though there seemed to be no connection
  let isLookWrong = false; // and it got an answer
  const waitingForService = () => active().filter((run) => run.shown.waits && !run.parked);
  // For the page and the coordinator: null also when the pause is over and nothing waits, for then nothing tells whether it answers. After a look
  // that found no connection the next one comes within the time of a look for tasks, unless no task is left.
  const serviceNow = () => (yes && hold && (reaching || now() < hold.until + (missed ? 2 * lookMs : 0) || waitingForService().length) ? { kind: hold.kind, until: new Date(hold.until).toISOString() } : null);
  const refuseReadOnly = () => { if (isReadOnly) throw new CreditError('read-only', 403); };
  // A run that spends must be one that can be ended, with everything it started.
  const refuseUnsupported = () => { if (isUnsupported) throw new CreditError('unsupported', 409); };
  const only = (body, names) => { if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => !names.includes(key))) throw new CreditError('invalid'); };

  const isPlain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  const goodNotes = (all) => (isPlain(all) ? Object.fromEntries(Object.entries(all).filter(([, one]) => isPlain(one))) : {});
  // What the last review of a task found. An entry of another review than the record's last one says nothing about this one.
  const notedFindings = (id, { round = 0, verdict }) => {
    const all = goodNotes(readStateJsonOr(path.join(stateDir, REVIEWS_FILE), {}));
    const one = Object.hasOwn(all, id) ? all[id] : {};
    return one.round === round && one.verdict === verdict ? findingsOf(one.findings) : [];
  };
  // What claude said of the error that a task ended with; '' when the note is about another end.
  const notedReason = (id, outcome) => {
    const all = goodNotes(readStateJsonOr(path.join(stateDir, ERRORS_FILE), {}));
    const one = Object.hasOwn(all, id) ? all[id] : {};
    return one.outcome === outcome && typeof one.reason === 'string' ? reasonOf(one.reason) : ''; // the file may hold anything by now
  };
  // A review that was cut short said nothing.
  const isSaid = (run) => run.kind === 'review' && Boolean(run.verdict) && run.why !== 'run';
  // From the record: what came after the last review that said something, or after the start.
  const reviewGap = (all) => {
    const after = all.slice(all.findLastIndex(isSaid) + 1).filter((run) => run.outcome !== 'not-started' || run.kind === 'review');
    const writes = after.filter((run) => run.kind !== 'review' && run.files !== 0);
    const last = all.at(-1);
    if (!writes.length || !writes[0].kind) return {}; // a record from before there were reviews
    const why = last.kind !== 'review' ? 'unknown' : last.outcome === 'not-started' ? 'error' : 'run';
    return { ...(writes.at(-1).outcome === 'done' && (last.outcome !== 'tampered' || all[0].endedBy === 'tampered') && { notReviewed: why }), ...(all.some(isSaid) && { isFixUnreviewed: true }) };
  };
  // Which model did the work, when it was not the one that was asked for.
  const otherModel = (answeredBy, model) => nameOf((answeredBy || []).find((id) => !isFromAsked(id, model)) || '');
  // A task from the record: its build, and the reviews and fixes after it.
  const earlierRun = ([first, ...more]) => {
    const all = [first, ...more];
    const writes = all.filter((run) => run.kind !== 'review');
    const last = writes.findLast((run) => run.outcome !== 'not-started') || writes.at(-1);
    const review = more.findLast(isSaid);
    const { id, task, model, at, reserveUsd, files, endedBy } = first;
    const outcome = ENDS_REVIEW.includes(all.at(-1).outcome) ? all.at(-1).outcome : last.outcome;
    const { status } = all.at(-1);
    const reason = notedReason(id, all.at(-1).outcome);
    const basis = all.find((run) => run.basis !== 'reported')?.basis || first.basis;
    return { id, task: String(task), model, reserveUsd, phase: 'ended', at, outcome, spentUsd: all.reduce((sum, run) => sum + run.spentUsd, 0), basis, endedAt: all.at(-1).endedAt, files, tip: first.tip, ...(status && { status }), ...(reason && { reason }), ...(endedBy && { endedBy }),
      ...(Object.hasOwn(MODELS, model) && otherModel(writes.flatMap((run) => run.answeredBy || []), model) && { answeredBy: otherModel(writes.flatMap((run) => run.answeredBy || []), model) }),
      ...(review && { verdict: review.verdict, why: review.why, reviewedBy: review.model, round: review.round, findings: notedFindings(id, review) }), ...reviewGap(all) };
  };
  // Every ended task of the record that this server did not run itself, the oldest first.
  const earlierRuns = (record) => {
    const groups = [];
    for (const run of record) { if (!run.of) groups.push([run]); else groups.findLast(([first]) => first.id === run.of)?.push(run); }
    return groups.filter(([first, ...more]) => !runs.has(first.id) && first.outcome !== 'not-started' && [first, ...more].every((run) => run.spentUsd !== null)).map(earlierRun);
  };
  // The ended runs whose worktree is still there. Read from the folder, not from the
  // record: that one forgets the runs of earlier months.
  const leftRuns = () => {
    let names = [];
    try { names = fs.readdirSync(worktreesDir); } catch { /* no worktree was ever made */ }
    const known = new Map([...earlierRuns(spend.readCredit(root, env).runs), ...[...runs.values()].map((run) => run.shown)].map((run) => [run.id, run]));
    return names.flatMap((folder) => {
      const [, task, id] = WORKTREE.exec(folder) || [];
      if (!id || (runs.has(id) && isActive(runs.get(id)))) return [];
      const { outcome = 'unknown', at = '', endedAt = '', spentUsd = null, model = '', verdict = '', reviewedBy = '', findings = [], tip = '', notReviewed = '', isFixUnreviewed = false, status, endedBy, basis = '' } = known.get(id) || {};
      return [{ task, worktree: path.join(worktreesDir, folder), branch: branchOf({ id, task }), id, outcome, status, ...(endedBy && { endedBy }), basis, at, endedAt, spentUsd, model, verdict, reviewedBy, findings: findings.length, notReviewed, isFixUnreviewed, isCommitted: Boolean(tip) && isAllCommitted(outcome, notReviewed), hasCommits: Boolean(tip) }];
    }).sort((a, b) => a.at.localeCompare(b.at));
  };
  // What became of their work. merged: in the main branch while the folder is still there. It is asked again at every look, because
  // somebody may go on in that folder; after a restart such a run waits until the first look.
  const fates = createFates({ repo, base, now });
  let merged = new Set();
  const waitingRuns = () => leftRuns().filter(({ id }) => !merged.has(id));
  const reviewOf = (run, noted = {}) => noted.fate || (run.files === 0 ? 'unchanged' : noted.base ? 'reviewed' : undefined);
  const withReview = (run, left, noted) => {
    if (isActive({ shown: run }) || run.outcome === 'not-started') return run;
    const { worktree: _worktree, branch: _branch, tip: _tip, ...rest } = run;
    const folder = left.get(run.id);
    if (folder) return { ...rest, worktree: folder.worktree, branch: folder.branch, review: merged.has(run.id) ? 'merged' : 'waits' };
    return { ...rest, review: reviewOf(run, noted) };
  };
  let looksAtFates = null;
  const lookAtFates = () => {
    looksAtFates = looksAtFates || (async () => {
      const ended = spend.readCredit(root, env).runs.filter((run) => run.spentUsd !== null && run.base && run.files !== 0 && !(runs.has(run.id) && isActive(runs.get(run.id))) && WORKTREE.test(`credit-${run.task}-${run.id}`)).slice(-SHOWN_RUNS);
      // where git was never asked what a run changed, a .gitattributes of its own may be there, and git is not asked now either
      const { runs: record } = spend.readCredit(root, env);
      // endedBy 'tampered': another run changed its git link, and this one was ended for it. Its own folder was looked at and is whole
      const isUnknown = ({ id, endedBy }) => record.some((run) => (run.id === id || run.of === id) && ((run.outcome === 'tampered' && endedBy !== 'tampered') || (run.kind !== 'review' && run.outcome !== 'not-started' && run.files === undefined)));
      const found = await fates.look(ended.map((run) => ({ id: run.id, branch: branchOf(run), worktree: worktreeOf(run), base: run.base, tip: run.tip || '', fate: run.fate, files: runs.get(run.id)?.paths || null, isTampered: isUnknown(run) })));
      if (isClosed) return;
      merged = new Set([...found].filter(([, { isMerged }]) => isMerged).map(([id]) => id));
      for (const [id, { tip, fate }] of found) if (tip || fate) spend.note(root, id, { ...(tip && { tip }), ...(fate && { fate }) }, env);
    })().catch((e) => console.error('credit: what became of the results could not be read', (e && e.code) || 'error')).finally(() => { looksAtFates = null; });
    return looksAtFates;
  };
  const isPaused = () => { const { paused, problem } = work(); return Boolean(paused || problem); };

  // The last run that Console refused the key of, while no later one has shown that the key is taken: only a request that was answered and
  // counted shows that. A run that got no connection, was lost or ended before the refusal says nothing of it.
  const lastRefusal = (record) => {
    const ended = record.filter((run) => run.endedAt);
    const last = ended.filter((run) => REFUSED.includes(run.outcome)).sort((a, b) => a.endedAt.localeCompare(b.endedAt)).at(-1);
    const isProof = (run) => run.basis === 'reported' && run.spentUsd > 0 && ![...REFUSED, 'wrong-payer'].includes(run.outcome);
    return last && !ended.some((run) => isProof(run) && Date.parse(run.endedAt) > Date.parse(last.endedAt)) ? last : undefined;
  };
  // A task whose build Console refused the key of changed nothing and had no answer, or cost nothing: it may begin once more when another key was saved since, or a later run has
  // shown that the key is taken (lastRefusal). Never for the same refused key, so it cannot go round.
  const reopenRefused = () => {
    const { runs: record, tried } = spend.readCredit(root, env);
    const isAccepted = (run) => new Date(yes.since).getTime() > Date.parse(run.endedAt) || !lastRefusal(record);
    for (const task of tried) {
      const last = record.filter((run) => run.task === task).at(-1);
      if (last && !last.of && REFUSED.includes(last.outcome) && (last.spentUsd === 0 || last.isUnanswered) && !last.files && isAccepted(last)) spend.reopenTask(root, task, env);
    }
  };
  const sidesNow = async (record) => lastStarts({ workers: await readWorkers(), runs: record });
  const state = async () => {
    // What has to be awaited comes first. The sums and the runs are read after it, with no await in between, so that one answer agrees with
    // itself: nothing waits and still holds its reservation. Read before the awaits, they would have to be copied, and would be old by then.
    const key = await consoleKey.status();
    const workers = await readWorkers();
    const { runs: record, tried: _tried, ...sums } = spend.readCredit(root, env);
    if (isUnsupported) sums.enabled = false; // whatever the file says
    const results = waitingRuns().length;
    const earlier = earlierRuns(record);
    const left = new Map(leftRuns().map((run) => [run.id, run]));
    const noted = new Map(record.map((run) => [run.id, run]));
    const shown = [...earlier, ...[...runs.values()].map((run) => run.shown)].reverse().slice(0, SHOWN_RUNS).map((run) => withReview({ ...run }, left, noted.get(run.id))); // a copy: a live run changes on
    const asked = lastRefusal(record);
    const refused = key.saved && Boolean(asked) && !(Date.parse(key.since) > Date.parse(asked.at));
    const sides = lastStarts({ workers, runs: record });
    return {
      ...sums, sources: sourcesOffered(isPlanLimitTrusted), shares: SHARES, lastStarts: countOf(sides), isTurn: !found || found.due > 0 || !found.fit.length,
      isCreditNext: sums.source === 'credit' || (sums.source === 'share' && isCreditNext(sides, sums.ofTen)),
      service: serviceNow(), limits: spend.LIMITS, minReserveUsd: found?.least ?? reserveOf('sonnet'), isReady: Boolean(yes) && sums.enabled && !sums.stopped, isPaused: isPaused(),
      lostAt: !yes && !isReadOnly && sums.enabled && !sums.stopped ? sums.yesAt || '' : '',
      results, maxResults: MAX_RESULTS, fitting: found && yes ? found.fit.length : null, unlabelled: found && yes ? found.unlabelled : 0,
      tooDear: yes && found ? found.tooDear.length : 0, tooDearUsd: yes && found ? found.tooDearUsd ?? null : null,
      key: { ...key, refused, isOrgWide: refused && asked.outcome === 'org-key' }, waiting: waiting ? { command: cliCommand(`credit-key add ${waiting.id}`), usd: waiting.capUsd } : null,
      typedError,
      claude: sums.enabled ? hasClaude() : null, runs: shown, ...(isUnsupported ? { isUnsupported } : {}),
    };
  };

  // Tells the coordinator's session of a change that holds (lib/credit-changes.js). A yes that was not given is none.
  const tellChange = (type, target, choice = null, note = '') => {
    try { onChange({ type, target: String(target), choice: choice === null ? null : String(choice), note: String(note) }); } catch (e) { console.error('credit: a change could not be told to the session', (e && e.code) || 'error'); }
  };
  const leftNow = () => { const { leftUsd } = spend.readCredit(root, env); return Math.max(0, Math.round(leftUsd * 100) / 100); };
  const tellLimit = (old, capUsd) => { if (old !== capUsd) tellChange('set_credit_limit', capUsd, old, leftNow()); };
  const isAtWork = ({ enabled, stopped }) => Boolean(yes) && enabled && !stopped;
  // The key that the session knows of. undefined until the first look: what was there before is no change.
  let toldKey;
  const tellKey = async () => {
    const { saved, since } = await consoleKey.status();
    if (isClosed || (!saved && !consoleKey.isGone())) return; // it cannot be read just now, which says nothing
    const before = toldKey;
    toldKey = saved ? since : null;
    if (before !== undefined && before !== toldKey) tellChange('set_credit_key', saved ? 'added' : 'removed');
  };

  // One question at a time: a second window over the first one could be answered by mistake.
  let isAsking = false;
  const refuseAsking = () => { if (isAsking) throw new CreditError('asking', 409); };
  // Without a key nothing may look turned on, and a new key needs a yes of its own. The limit and what was spent stay.
  const turnOff = () => {
    const { enabled, problem } = spend.readCredit(root, env);
    if (enabled && !problem) spend.changeCredit(root, { enabled: false, stopped: '' }, env);
  };
  const oneAtATime = async (ask) => {
    refuseAsking();
    isAsking = true;
    try { return await ask(); } finally { isAsking = false; }
  };
  const dropQuestion = () => { waiting?.cancel(); waiting = null; };
  // yesAt stays in the record only for a yes that went with its process (close()): lostAt tells the owner of that one alone.
  const forgetYesAt = () => {
    try {
      const { yesAt, problem } = spend.readCredit(root, env);
      if (yesAt && !problem) spend.changeCredit(root, { yesAt: '' }, env);
    } catch (e) { console.error('credit: the end of the yes could not be noted', e.code || 'error'); }
  };
  // Nothing starts from here on, and the key is out of our hands. The runs at work have it still: endRuns().
  // A limit in the file that is higher than the one that was said yes to goes back to that one: else the next window would ask for it.
  const forget = () => {
    turn += 1;
    const agreed = yes;
    yes = null;
    onMove();
    dropQuestion();
    if (!agreed) return;
    if (!isClosed) forgetYesAt();
    try {
      const { capUsd } = spend.readCredit(root, env);
      if (capUsd > agreed.capUsd) spend.changeCredit(root, { capUsd: agreed.capUsd }, env);
    } catch (e) { console.error('credit: the limit could not be put back', e.code || 'error'); }
  };
  // Between two runs on a task there is no process to stop: then the next one does not start.
  const stopRun = (run, reason) => { clearTimeout(run.grace); run.grace = null; run.isStopped = true; run.process?.stop(reason); run.wake?.(); };
  // ownStop: why, when it was not the owner who asked. A run that is stopped already keeps what stopped it.
  const stopFor = (run, ownStop) => {
    if (ownStop && !run.isStopped) run.ownStop = ownStop;
    stopRun(run, 'owner');
  };
  const endRuns = (ownStop) => { for (const run of active()) stopFor(run, ownStop); };
  // What stopped the work for every task ends the other runs too. The owner did not stop those: the record says what did.
  // A cut-off answer is billed and missing in claude's sum, so a run that is stopped counts one more. A refused key is refused to the others
  // too: one that waits for its first answer is left to hear that, and nothing is guessed. An answer, or the end of the wait, stops it.
  const endOthers = (from, why) => {
    for (const run of active()) {
      if (run === from || run.isStopped) continue;
      run.endedBy = why;
      run.ownStop = why;
      if (REFUSED.includes(why)) {
        const working = run.process;
        if (working?.isSent && !run.stepAnswers) {
          run.isStopped = true;
          run.grace = setTimeout(() => stopRun(run, 'owner'), refusalGraceMs);
          run.grace.unref();
          continue;
        }
      }
      stopRun(run, 'owner');
    }
  };

  // The tag is worked out from the key, not read from the note of the keys: a program that changed only the note would else choose the count.
  const accept = (capUsd, key, since) => {
    const tag = consoleKey.countTag(key);
    if (tag === null) throw new KeyError('key-record'); // the note cannot be read
    if (!isSameTag(tag)) throw new KeyError('key-changed'); // the note names another key than the one that was read
    const before = spend.readCredit(root, env);
    const wasAtWork = isAtWork(before);
    spend.changeCredit(root, { enabled: true, capUsd, stopped: '', yesAt: new Date(now()).toISOString() }, env);
    yes = { key, since, capUsd, tag };
    hold = null; // the owner wants it now
    missed = 0;
    if (wasAtWork) tellLimit(before.capUsd, capUsd); else tellChange('set_credit', 'on', capUsd, leftNow());
    typedError = '';
    onMove();
    look();
  };
  // The yes from a terminal comes minutes later or never, so the page's request is answered before it.
  const askInTerminal = (capUsd) => {
    dropQuestion();
    typedError = '';
    const asked = turn;
    const id = crypto.randomBytes(4).toString('hex');
    const { key, cancel } = waitForKey({ id, project: projectName, usd: `$${capUsd}`, ms: typedKeyMs, take: consoleKey.takeTyped, env });
    waiting = { id, capUsd, cancel };
    const isStill = () => waiting?.id === id;
    key.then((typed) => {
      if (typed && isStill() && turn === asked && !isClosed) { waiting = null; accept(capUsd, typed.key, typed.since); }
    }).catch((e) => {
      // the terminal has had its yes already, so the page says why nothing started
      if (e instanceof KeyError) typedError = e.code; else console.error('credit: the typed key could not be used', (e && e.code) || 'error');
    }).finally(() => { if (isStill()) waiting = null; });
  };
  const projectName = nameInWindow(name, path.basename(root));
  // What the window names is what the yes holds for: this amount, and all four models.
  const askForYes = async (capUsd) => {
    if (isWithoutYes) throw new CreditError('no-host', 409);
    const asked = turn;
    const mode = await consoleKey.mode();
    if (turn !== asked || isClosed) throw new CreditError('refused', 409); // turned off while the store was asked
    if (mode === 'typed') { askInTerminal(capUsd); return; }
    const question = i18n.translate(language, 'credit.window.turnOn', { usd: `$${capUsd}`, project: projectName });
    const { key, since } = await oneAtATime(async () => ({ key: await consoleKey.readAfterYes(question, i18n.translate(language, 'credit.window.turnOnYes')), since: (await consoleKey.status()).since }));
    if (turn !== asked || isClosed) throw new CreditError('refused', 409); // turned off while the window was open
    accept(capUsd, key, since);
  };
  const raise = async (capUsd) => {
    const asked = turn;
    const mode = await consoleKey.mode();
    if (turn !== asked || !yes) throw new CreditError('refused', 409); // stopped, or the key changed, while the store was asked
    if (mode === 'typed') { askInTerminal(capUsd); return; }
    const question = i18n.translate(language, 'credit.window.raise', { usd: `$${capUsd}`, old: `$${yes.capUsd}`, project: projectName });
    await oneAtATime(() => consoleKey.confirm(question, i18n.translate(language, 'credit.window.raiseYes')));
    if (turn !== asked || !yes) throw new CreditError('refused', 409);
    const { capUsd: old } = spend.readCredit(root, env);
    spend.changeCredit(root, { capUsd }, env);
    yes = { ...yes, capUsd };
    tellLimit(old, capUsd);
    look();
  };
  const setting = async (body) => {
    refuseReadOnly();
    only(body, ['enabled', 'capUsd', 'source', 'ofTen', 'atOnce']);
    const isPlace = sourcesOffered(isPlanLimitTrusted).includes(body.source) || SHARES.includes(body.ofTen);
    const isValid = Object.keys(body).length === 1 && (typeof body.enabled === 'boolean' || spend.isLimit(body.capUsd) || spend.isAtOnce(body.atOnce) || isPlace);
    if (!isValid) throw new CreditError('invalid');
    if (body.enabled === false) {
      const wasOn = spend.readCredit(root, env).enabled;
      typedError = '';
      forget();
      endRuns(); // before the record: they end also when it cannot be written
      spend.changeCredit(root, { enabled: false, stopped: '', yesAt: '' }, env);
      if (wasOn) tellChange('set_credit', 'off');
      return state();
    }
    refuseUnsupported();
    refuseAsking();
    const record = spend.readCredit(root, env);
    if (record.problem) throw new CreditError('unusable', 409);
    if (isPlace) {
      spend.changeCredit(root, body, env);
      if (body.source && body.source !== record.source) tellChange('set_credit_source', body.source);
      if (body.ofTen && body.ofTen !== record.ofTen) tellChange('set_credit_share', body.ofTen);
      if (found) await shareAgain();
      look();
      return state();
    }
    if (body.atOnce) { // a lower number stops nothing that runs
      spend.changeCredit(root, body, env);
      if (body.atOnce !== record.atOnce) tellChange('set_credit_at_once', body.atOnce);
      look();
      return state();
    }
    const isReady = Boolean(yes) && record.enabled && !record.stopped;
    if (body.enabled) { if (!record.capUsd) throw new CreditError('no-limit', 409); if (!isReady) await askForYes(record.capUsd); return state(); }
    // Without a yes that holds, nothing starts, and the next one names the amount. So only then is a higher limit set without a question.
    const isMore = Boolean(yes) && body.capUsd > yes.capUsd;
    if (isReady && isMore) await raise(body.capUsd);
    else {
      dropQuestion(); // it names something else
      if (isMore) forget(); // the yes was for less, also where something else holds the starts now
      spend.changeCredit(root, body, env);
      if (yes) { yes = { ...yes, ...body }; if (isReady) tellLimit(record.capUsd, body.capUsd); look(); } // without a yes the line of the next one names the limit
    }
    return state();
  };
  const key = async (body) => {
    refuseReadOnly();
    only(body, ['do']);
    if (body.do !== 'add' && body.do !== 'delete') throw new CreditError('invalid');
    refuseUnsupported();
    const answer = await oneAtATime(() => (body.do === 'add' ? consoleKey.addFromDialog() : consoleKey.remove()));
    typedError = '';
    forget();
    endRuns('key-changed'); // they work with the key that was here before
    forgetYesAt();
    if (body.do === 'delete') turnOff();
    await tellKey();
    return { key: answer };
  };
  const stop = async (body) => {
    refuseReadOnly(); // a server that only shows recorded state must not write `stopped` into the record of the real one
    only(body, ['run']);
    if (body.run === undefined) {
      forget();
      endRuns();
      forgetYesAt();
      const { enabled, stopped } = spend.readCredit(root, env);
      if (enabled) spend.changeCredit(root, { stopped: 'owner' }, env);
      if (enabled && stopped !== 'owner') tellChange('set_credit', 'stopped');
      return { stopping: true };
    }
    const run = runs.get(body.run);
    if (!run || !isActive(run)) throw new CreditError('unknown-run', 404);
    run.isDropped = true; // this very task is not to begin again
    stopRun(run, 'owner');
    return { stopping: true };
  };

  const dollars = (usd) => `$${usd.toFixed(2)}`;
  const say = (line) => { try { post(line); } catch (e) { console.error('credit: the update could not be posted', e.code || 'error'); } };
  const tell = (shown) => {
    const vars = { task: shown.task, usd: dollars(shown.spentUsd) };
    const why = shown.endedBy ? i18n.translate(language, 'credit.stops')[shown.endedBy] : i18n.translate(language, 'credit.outcomes')[shown.outcome] || shown.outcome;
    const text = shown.outcome === 'done' && shown.changed.length ? i18n.translate(language, 'credit.feed.done', { ...vars, n: shown.changed.length, branch: shown.branch })
      : shown.outcome === 'done' ? i18n.translate(language, 'credit.feed.unchanged', vars)
        : i18n.translate(language, 'credit.feed.ended', { ...vars, why: shown.status ? `${why} (${shown.status})` : why });
    const said = [shown.verdict && i18n.translate(language, 'credit.feed.verdict', { model: modelWord(shown.reviewedBy), verdict: i18n.translate(language, 'credit.verdicts')[shown.verdict] }),
      shown.isFixUnreviewed ? i18n.translate(language, 'credit.feed.fixNotReviewed') : shown.notReviewed && i18n.translate(language, 'credit.feed.notReviewed')];
    say({ kind: shown.outcome === 'done' ? 'done' : 'warn', ref: shown.task, text: [text, ...said].filter(Boolean).join(' ') });
  };
  const FROM_OUTSIDE = ['owner', 'server', 'not-started', ...OWN_STOPS];
  const ROW_STATUS = { done: 'done', owner: 'stopped', server: 'stopped', debugger: 'stopped', 'key-changed': 'stopped' };
  // One of the runs on a task has ended: its cost, and what the record knows of it. Gives the run that follows, or null.
  const settleStep = (run, result) => {
    const { shown, step, keyUsed } = run;
    const { paths = null, structured, answeredBy = [], tip = '', treeId = '', changed = [], outcome: ended, spentUsd, basis, seconds: _seconds, message = '', status = null, reason = '', ...facts } = result;
    // one that waits to hear its refusal may lose the connection instead: what ended it is still why it was to be stopped
    const endedAs = run.ownStop && (ended === 'owner' || (run.isStopped && WAITS.includes(ended))) ? run.ownStop : ended;
    const isReview = step.kind === 'review';
    const slice = sliceAfter(run, { outcome: endedAs, isReview, changed, tip, treeId });
    const outcome = slice === 'stuck' ? 'stuck' : endedAs;
    const isSlice = Boolean(slice) && slice !== 'stuck';
    const judged = isReview ? verdictOf({ outcome, structured, answeredBy }, step.model, (text) => runner.cleaned(text, keyUsed)) : null;
    run.process = null;
    clearTimeout(run.grace);
    run.grace = null;
    if (['tampered', 'wrong-payer'].includes(ended)) delete run.endedBy; // it changed its git link or had another payer itself: that is its own end
    const isBeside = isSameEnd(run.endedBy, outcome); // another end of its own is judged like any
    for (const name of ['status', 'reason']) delete shown[name];
    if (outcome !== 'done') Object.assign(shown, status && { status }, reason && { reason });
    // The service cut it off: the same run comes again, unless what it changed could not be committed and so nothing can go on from it.
    const isCutOff = WAITS.includes(outcome) && (isReview || !changed.length || Boolean(tip));
    const mayWait = isCutOff && run.waits < MAX_WAITS;
    // One more run after an answer that was too long, under the same condition; `wasTooLong`: there is no third.
    const mayRedo = outcome === 'too-long' && !run.wasTooLong && !run.isStopped && (isReview || !changed.length || Boolean(tip));
    if (outcome === 'too-long') run.wasTooLong = true;
    if ((isCutOff || mayRedo || isSlice) && tip) run.hasPart = true;
    if (WAITS.includes(outcome)) run.waitsUsd += spentUsd; // it counts against the limit, not against what the task may cost
    if (WAITS.includes(outcome)) holdStarts(run, outcome); else if (hold?.probe === shown.id) hold = FROM_OUTSIDE.includes(outcome) || ended === 'owner' ? { ...hold, probe: '' } : null;
    run.isFreed = mayWait && step.kind === 'build' && !run.tree?.tip;
    Object.assign(shown, { spentUsd: shown.spentUsd + spentUsd, basis: shown.basis === 'reported' || !shown.basis ? basis : shown.basis });
    if (judged && judged.why !== 'run') {
      Object.assign(shown, { ...judged, reviewedBy: step.model, round: step.round });
      for (const name of ['notReviewed', 'isFixUnreviewed']) delete shown[name];
    } else if (judged) Object.assign(shown, { ...((outcome !== 'tampered' || isBeside) && { notReviewed: 'run' }), ...(ENDS_REVIEW.includes(outcome) && { outcome }) }); // it was cut short and said nothing
    else {
      const other = otherModel(answeredBy, step.model);
      run.paths = paths && [...new Set([...(run.paths || []), ...paths])];
      // without paths git was not asked what changed, so 0 files would be a guess
      Object.assign(shown, { ...facts, outcome, message, changed: [...new Set([...(shown.changed || []), ...changed])], model: run.model, ...(other && { answeredBy: other }), ...(run.paths && { files: run.paths.length }), ...(tip && { tip }), ...(step.kind === 'fix' && paths?.length !== 0 && { isFixUnreviewed: true }) });
    }
    const mayFix = isReview && judged.verdict === 'changes' && step.round < spend.MAX_FIXES;
    const next = mayWait ? { kind: step.kind, round: step.round, isAgain: true } : mayRedo ? { kind: step.kind, round: step.round, isTooLong: true } : isSlice ? slice : !isReview && outcome === 'done' && (tip || run.hasPart) ? { kind: 'review', round: step.round } : mayFix ? { kind: 'fix', round: step.round + 1 } : null;
    const others = answeredBy.filter((id) => !isFromAsked(id, step.model)).slice(0, 4);
    const isRed = !next && outcome === 'done' && shown.verdict === 'changes';
    // done, with changes, and no commit of them: nothing goes on from it, so no review comes
    if (!isReview && !next && outcome === 'done' && changed.length) shown.notReviewed = 'error';
    if (next && !next.isAgain && !next.isTooLong && !next.isSlice) Object.assign(run, { hasPart: false, stepSlices: 0, isLastSlice: false }); // the review looks at all of it; a new step has its own slices
    let stopped = '';
    // A record that cannot be written keeps the whole reservation: too much counted, never too little. And nothing more starts.
    try {
      stopped = spend.settle(root, step.id, { spentUsd, basis, outcome, isEmpty: step.kind === 'build' && !changed.length && !run.tree?.tip, files: isReview ? null : paths && paths.length, status, isFreed: run.isFreed, isUnanswered: REFUSED.includes(outcome) && result.answers === 0, isBeside, verdict: judged?.verdict, why: judged?.why, answeredBy: others, more: Boolean(next), isRed }, env);
      if (tip) spend.note(root, shown.id, { tip }, env);
      if (step.kind === 'build' && step.id !== shown.id && run.paths) spend.note(root, shown.id, { files: run.paths.length }, env);
    } catch (e) { forget(); console.error('credit: the cost of a run could not be recorded', e.code || 'error'); }
    if (judged && judged.why !== 'run') noteIn(REVIEWS_FILE, shown.id, { round: step.round, verdict: judged.verdict, findings: judged.findings });
    if (reason) noteIn(ERRORS_FILE, shown.id, { outcome, reason });
    delete run.keyUsed; // nothing of this run needs it any more, and the list keeps the run
    if (stopped) {
      forget();
      if (ENDS_ALL.includes(stopped)) endOthers(run, stopped);
      run.stopped = stopped;
    }
    return next;
  };
  // After a run that used up its slice, its turns or its time: the next slice of the same step, 'stuck', or null (it ends as it is). News is a state of
  // the folder that the task never had: the git tree of its commit (lib/credit-run.js treeId), so a file changed and changed back is none. The first
  // slice of a step may go to reading alone; after it a slice without news gets one last slice, and a last one without news makes the task stuck.
  // News after a last slice goes on as before: a miss costs a slice, a wrong stop the work. A review changes no file: one more slice for its verdict.
  const sliceAfter = (run, { outcome, isReview, changed, tip, treeId }) => {
    if (!SLICE_ENDS.includes(outcome) || run.isStopped) return null;
    const { kind, round } = run.step;
    run.stepSlices += 1;
    if (isReview) return run.stepSlices < spend.MAX_REVIEW_SLICES ? { kind, round, isSlice: true, isLast: true } : null;
    if (changed.length && !tip) return null; // what it wrote could not be committed, so nothing can go on from it
    const isNews = Boolean(treeId) && !run.trees.has(treeId);
    if (treeId) run.trees.add(treeId);
    if (run.stepSlices === 1 || isNews) { run.isLastSlice = false; return { kind, round, isSlice: true }; }
    if (!run.isLastSlice) { run.isLastSlice = true; return { kind, round, isSlice: true, isLast: true }; }
    return 'stuck';
  };
  // Every review, also one that found nothing: else an older one's findings would stand beside its verdict.
  const noteIn = (file, id, facts) => {
    try {
      updateJson(path.join(stateDir, file), (before) => {
        const all = { ...goodNotes(before), [id]: { at: new Date(now()).toISOString(), ...facts } };
        for (const old of Object.keys(all).sort((a, b) => String(all[b].at).localeCompare(String(all[a].at))).slice(SHOWN_RUNS)) delete all[old];
        return all;
      }, {}, { anyShape: true }); // goodNotes takes what it knows, so a file of anything else is written anew
    } catch (e) { console.error('credit: what a run ended with could not be noted', e.code || 'error'); }
  };
  // The task is over here: its row closes, and one line says how it went, and one that the work on the credit stopped with it.
  const endTask = (run) => {
    const { shown } = run;
    onMove();
    delete run.keyUsed;
    freeProbe(shown.id); // no ended task holds the mark
    run.process = null;
    for (const name of ['step', 'stepModel', 'waits']) delete shown[name];
    Object.assign(shown, { phase: 'ended', endedAt: new Date(now()).toISOString() });
    if (run.endedBy && isSameEnd(run.endedBy, shown.outcome)) {
      shown.endedBy = run.endedBy;
      try { spend.note(root, shown.id, { endedBy: run.endedBy }, env); } catch (e) { console.error('credit: why a run was stopped could not be noted', e.code || 'error'); }
    }
    // It waited and had done nothing: no row, and the task may begin anew once work may start here again. No line either, unless money was counted.
    if (run.isFreed && !run.isDropped) {
      if (shown.spentUsd && !run.isCut) tell(shown);
      try { claims.dropTask(stateDir, shown.id); } catch (e) { console.error('credit: the row of a run could not be removed', e.code || 'error'); }
      return;
    }
    if (run.isFreed) { try { spend.closeTask(root, shown.task, env); } catch (e) { console.error('credit: a task could not be marked as tried', e.code || 'error'); } }
    const notStarted = shown.outcome === 'not-started' ? shown.error : undefined;
    try { claims.endTask(stateDir, shown.id, (shown.endedBy ? 'stopped' : ROW_STATUS[shown.outcome]) || 'failed', { model: run.model, step: '', notStarted }); } catch (e) { console.error('credit: the row of a run could not be closed', e.code || 'error'); }
    if (!run.isCut && shown.outcome !== 'not-started') tell(shown);
    if (run.stopped) say({ kind: 'warn', ref: '', text: i18n.translate(language, 'credit.feed.stopped', { why: i18n.translate(language, 'credit.stops')[run.stopped] || run.stopped }) });
  };

  // ---- the starts ----
  const isAgreed = (record) => Boolean(yes) && !record.problem && record.enabled && !record.stopped && record.capUsd <= yes.capUsd;
  // An update of Node.js may take away the program this one runs with: the helper that hands over the key is run by it, so no run could get
  // one. Nothing starts then, and the credit host ends itself once no run is at work (credit-host.js).
  const isRunnable = () => fs.existsSync(process.execPath);
  const isOpen = () => {
    if (isClosed || !yes || !isRunnable()) return false;
    const record = spend.readCredit(root, env);
    if (!isAgreed(record)) { forget(); return false; }
    return !isPaused() && active().length + waitingRuns().length < MAX_RESULTS && record.leftUsd >= LEAST_USD;
  };
  let isBrokenSaid = false;
  const atOnce = () => {
    const record = spend.readCredit(root, env);
    if (record.isAtOnceBroken && !isBrokenSaid) console.error('credit: the number of tasks at once cannot be used; one at a time until it is chosen again');
    isBrokenSaid = record.isAtOnceBroken;
    return record.atOnce;
  };
  // While the service does not answer nothing new starts. After the pause one try goes first, and one that waits comes before a new task.
  const isAnswering = () => !hold || (now() >= hold.until && !hold.probe && !waitingForService().length);
  const hasRoom = () => isOpen() && isAnswering() && active().filter((run) => run.parked !== 'owner').length < atOnce();
  // Does the note of the keys still name the key of the yes? Edited by hand, it does not: then the yes ends, and only a new one names the amount.
  // A changed salt leaves the print, so the tag is also worked out again from the key of the yes.
  const isSameTag = (tag) => (spend.keyNow(root, env)?.tag ?? null) === tag;
  const holds = async (agreed) => Boolean(agreed) && await consoleKey.isCurrent(agreed.since) && isSameTag(agreed.tag) && consoleKey.countTag(agreed.key) === agreed.tag;
  const keyOfYes = () => (yes.tag ? { tag: yes.tag, since: new Date(yes.since).toISOString() } : null);
  const watchKey = async () => {
    if (!isReadOnly && consoleKey.isGone() && spend.readCredit(root, env).enabled) { forget(); endRuns('key-changed'); turnOff(); return; }
    const agreed = yes;
    // our memory can be read now: the key goes, and the next yes says why
    if ((agreed || active().length) && debuggerOpen()) { forget(); endRuns('debugger'); return; }
    if (agreed && !await holds(agreed) && yes === agreed) { forget(); endRuns('key-changed'); return; }
    // another key was typed for a higher limit: that yes holds, and what works with the key before it ends
    for (const run of active()) if (!await consoleKey.isCurrent(run.keySince)) stopFor(run, 'key-changed');
  };
  const isTooLong = new Set();
  const choiceNow = () => { const { source, ofTen } = spend.readCredit(root, env); return `${source} ${ofTen}`; };
  // Which of the fitting tasks are the credit's, and how many of them now.
  const shared = async ({ fit, unlabelled, builds, tooDear, wrongLabel, least, ...rest }) => {
    const { source, ofTen, runs: record } = spend.readCredit(root, env);
    const sides = await sidesNow(record);
    return { ...rest, fit, unlabelled, builds, tooDear, wrongLabel, least, sides, ...shareOut({ source, ofTen, fit, others: builds - fit.length, sides, isPlanReached: isPlanLimitTrusted && isPlanReached() }) };
  };
  const shareAgain = async () => { found = await shared(found); };
  const runEnv = () => ({ ...network(), ...certificatesEnv(env, projects), ...extraEnv });
  // May a run start, as far as the connection goes? Else the starts wait. A pause that others are in never gets shorter by it.
  const canReach = () => {
    reaching = reaching || (async () => {
      const found = await reach(runEnv()).catch(() => 'unclear');
      isTriedAnyway = false;
      if (found !== 'no') { missed = 0; isLookWrong = isLookWrong && found !== 'yes'; return true; }
      if (isLookWrong) return true;
      missed += 1;
      isTriedAnyway = missed > MAX_LOOKS;
      if (isTriedAnyway) { missed = 0; return true; }
      hold = { count: 0, probe: '', ...hold, kind: 'network', until: Math.max(hold?.until || 0, now() + pauseOf(missed)) };
      return false;
    })().finally(() => { reaching = null; });
    return reaching;
  };
  // One run, the first on a task or one that follows. No await in here: what was checked just before still holds when claude starts. Everything
  // that a run may be and cost is worked out here, from the model of the task and the yes, and not from anything a run has said.
  const launch = (run, { kind, round }, prompt, file, tree) => {
    const { shown, model } = run;
    const isFirst = !run.step;
    const { model: by, capUsd } = kind === 'review' ? reviewerOf(model) : writerOf(model);
    const id = isFirst ? shown.id : crypto.randomBytes(4).toString('hex');
    const reserveUsd = reserveFor(by, capUsd);
    // what the task may cost: from what is left when it starts, then the same for every run on it
    const ceiling = isFirst ? { ceilingOf: (leftUsd) => taskCeilingOf(model, leftUsd) } : { ceilingUsd: run.ceiling ?? MAX_SLICES * writerOf(model).capUsd };
    const reserved = spend.reserve(root, { id, task: shown.task, model: by, reserveUsd, agreedUsd: yes.capUsd, key: keyOfYes(), capUsd, ...ceiling, taskUsd: Math.max(0, shown.spentUsd - run.waitsUsd), kind, round, of: isFirst ? '' : shown.id }, env);
    if (isFirst) run.ceiling = reserved.ceiling;
    delete shown.waits;
    run.isFreed = false;
    run.stepAnswers = 0;
    onMove();
    if (hold) hold.probe = shown.id;
    Object.assign(run, { step: { id, kind, round, model: by }, keySince: yes.since, keyUsed: yes.key, stepAt: new Date(now()).toISOString(), touchedAt: now() });
    Object.assign(shown, { step: kind, stepModel: by, round, reserveUsd });
    if (!isFirst) { try { claims.stepTask(stateDir, shown.id, { model: by, kind, step: i18n.translate(language, 'credit.steps')[kind] || '' }); } catch { /* the row says what it said before */ } }
    const answered = shown.answers;
    const onEvent = ({ answers }) => { shown.answers = answered + answers; run.stepAnswers = answers; if (answers && run.grace) stopRun(run, 'owner'); if (!answers || hold?.probe !== shown.id) return; isLookWrong = isLookWrong || isTriedAnyway; hold = null; };
    try {
      run.process = runner.startRun({ claude: file, key: yes.key, model: by, capUsd, prompt, repo, worktreesDir, base, task: shown.task, id: tree ? id : shown.id, extraEnv: runEnv(), onEvent, kind, tree, stateDir });
    } catch (e) {
      const isKnown = e instanceof runner.RunError;
      if (!isKnown) console.error('credit: a run could not start', (e && e.code) || 'error'); // the code alone: a message could quote anything
      const error = isKnown ? e.code : 'error';
      if (isFirst) { settleStep(run, { outcome: 'not-started', error, spentUsd: 0, basis: 'reported', changed: [] }); return false; }
      run.process = null;
      if (hold?.probe === shown.id) hold.probe = '';
      try { spend.settle(root, id, { spentUsd: 0, basis: 'reported', outcome: 'not-started' }, env); } catch (failure) { forget(); console.error('credit: the cost of a run could not be recorded', failure.code || 'error'); }
      return false;
    }
    if (kind === 'build' && !tree) {
      Object.assign(shown, { worktree: run.process.worktree, branch: run.process.branch });
      try { spend.note(root, shown.id, { base: run.process.base }, env); } catch (e) { console.error('credit: where a run began could not be noted', e.code || 'error'); } // only the list of results needs it
    }
    return true;
  };
  // What the next run is told, or why there is none: { prompt, tree } or { why }.
  const nextPrompt = async (run, { kind, isTooLong = false, isSlice = false, isLast = false }) => {
    const { capUsd: usd } = kind === 'review' ? reviewerOf(run.model) : writerOf(run.model);
    const told = (prompt) => {
      if (kind === 'review') return isSlice ? verdictNow(prompt) : isTooLong ? afterTooLong(prompt) : prompt;
      const said = isTooLong ? afterTooLong(prompt) : isSlice ? afterSlice(prompt) : prompt;
      return isLast ? lastSlice(said) : said;
    };
    if (kind === 'build' && !run.tree?.tip) { // it begins anew, maybe hours later: the task as it is now
      const details = await readTask(run.shown.task);
      if (!mayStart(details) || modelOfTask(details).model !== run.model) return { why: 'changed' };
      const prompt = told(promptOf(details, usd));
      run.details = details;
      return prompt.length > MAX_PROMPT ? { why: 'too-large' } : { prompt, tree: null };
    }
    let diff = '';
    try { diff = runner.diffOf(run.tree); } catch { return { why: 'error' }; }
    if (kind === 'build') {
      const prompt = resumePromptOf(run.details, diff.length > MAX_DIFF ? '' : diff, isTooLong ? 'too-long' : isSlice ? 'slice' : 'service', usd);
      return { prompt: isLast ? lastSlice(prompt) : prompt, tree: run.tree };
    }
    if (diff.length > MAX_DIFF) return { why: 'too-large' };
    return { prompt: told(kind === 'review' ? reviewPromptOf(run.details, diff, usd) : fixPromptOf(run.details, diff, run.shown.findings, usd)), tree: run.tree };
  };
  // The review or the fix that comes next, or a run again that the service cut off. Gives why it does not start, or ''.
  const startNext = async (run, next) => {
    const { prompt, tree, why } = await nextPrompt(run, next);
    if (why) return why;
    const file = await lookForClaude();
    if (!await holds(yes)) return 'stopped';
    if (!file || !isRunnable() || run.isStopped || run.isCut || isClosed || !yes || yes.since !== run.keySince || debuggerOpen() || !isAgreed(spend.readCredit(root, env))) return 'stopped';
    try { return launch(run, next, prompt, file, tree) ? '' : 'error'; } catch (e) {
      const code = e instanceof spend.SpendError ? e.code : 'error';
      if (code === 'chain' && next.isSlice) return 'ceiling'; // the task had all the slices it may have
      return code === 'key' ? 'stopped' : ['cap', 'ceiling', 'stopped'].includes(code) ? code : 'error';
    }
  };
  // ---- the service does not answer ----
  // A failure of a run that began before the last pause ended is the same outage: it makes no pause longer.
  const holdStarts = (run, kind) => {
    const isMine = hold?.probe === run.shown.id;
    const count = !hold ? 1 : isMine || (!hold.probe && now() >= hold.until) ? hold.count + 1 : hold.count;
    hold = { kind, count, probe: isMine ? '' : hold?.probe || '', until: Math.max(hold?.until || 0, now() + pauseOf(Math.max(count, run.waits + 1))) };
  };
  // A try that broke off says nothing about the service, and without this no other would ever go.
  const freeProbe = (id) => { if (hold?.probe === id) hold.probe = ''; };
  const nap = (run, ms = NAP_MS) => new Promise((resolve) => { const timer = setTimeout(resolve, Math.min(lookMs, ms)); timer.unref(); run.wake = () => { clearTimeout(timer); resolve(); }; });
  const isOver = (run) => run.isStopped || run.isCut || isClosed || !yes || yes.since !== run.keySince;
  const isOverTask = (details) => !details || Boolean(details.archived) || details.status === 'Done';
  // Before the next run on work that has begun, the task as it is now: 'over' when it is closed, 'held' when a label keeps the owner's hand on
  // it, or ''. A build that begins anew is let go instead (nextPrompt). What cannot be read stops nothing.
  const standingOf = async (run, { kind }) => {
    if (kind === 'build' && !run.tree?.tip) return '';
    try { const details = await readTask(run.shown.task); return isOverTask(details) ? 'over' : isHeld(details) ? 'held' : ''; } catch { return ''; }
  };
  // Until the label is off and a place is free. parked: 'owner', then 'turn': from then on no new task takes the place. Gives why it goes on
  // no more, or ''.
  const waitForOwner = async (run) => {
    const { shown } = run;
    const park = (kind) => {
      run.parked = kind;
      shown.waits = { kind };
      try { claims.stepTask(stateDir, shown.id, { model: run.step.model, kind, step: i18n.translate(language, 'credit.steps')[kind === 'owner' ? 'owner' : 'wait'] }); } catch { /* the row says what it said before */ }
    };
    park('owner');
    try {
      for (;;) {
        await nap(run, lookMs);
        if (isOver(run)) return 'stopped';
        let details;
        try { details = await readTask(shown.task); } catch { continue; }
        if (isOver(run)) return 'stopped';
        if (isOverTask(details)) return 'changed';
        const kind = isHeld(details) ? 'owner' : 'turn';
        if (kind === 'turn' && active().filter((other) => !other.parked).length < atOnce()) { delete shown.waits; return ''; }
        if (run.parked !== kind) park(kind);
      }
    } finally { run.parked = ''; }
  };
  // Waits for its turn, then looks and tries. Nothing runs and nothing is set aside meanwhile. Gives why it goes on no more, or ''.
  const tryAgain = async (run, next) => {
    const { shown } = run;
    shown.waits = { kind: hold?.kind || 'network', until: new Date(hold?.until || now()).toISOString() };
    try { claims.stepTask(stateDir, shown.id, { model: run.step.model, kind: 'wait', step: i18n.translate(language, 'credit.steps').wait, isFree: run.isFreed }); } catch { /* the row says what it said before */ }
    let notBefore = 0;
    for (;;) {
      await nap(run);
      if (isOver(run)) return 'stopped';
      if (now() < notBefore) continue;
      if (hold) shown.waits = { kind: hold.kind, until: new Date(hold.until).toISOString() };
      if (hold && (now() < hold.until || hold.probe)) continue;
      const probed = hold;
      if (probed) probed.probe = shown.id; // taken before the first await below
      if (!await canReach()) { freeProbe(shown.id); continue; }
      const standing = await standingOf(run, next);
      if (standing) {
        freeProbe(shown.id); // others need not wait for the owner
        if (standing === 'over') return 'changed';
        const over = await waitForOwner(run);
        if (over) return over;
        continue;
      }
      if (isOver(run)) { freeProbe(shown.id); return 'stopped'; }
      const why = await startNext(run, next);
      if (!why) return '';
      freeProbe(shown.id); // by the id: a run cut off meanwhile has made the pause anew, with this mark in it (holdStarts)
      // what other runs have set aside may come back
      if (why !== 'cap' || !spend.readCredit(root, env).reservedUsd) return why;
      notBefore = now() + lookMs;
    }
  };
  // A step that follows a run that ended well does not wait for a pause that others are in, only for the connection.
  const goOnce = async (run, next) => {
    if (next.isAgain) run.waits += 1;
    else {
      const standing = await standingOf(run, next);
      if (standing === 'over') return 'changed'; // no money goes on a task that is closed
      const over = standing ? await waitForOwner(run) : '';
      if (over) return over;
      if (await canReach()) return startNext(run, next);
    }
    return tryAgain(run, next);
  };
  // The next slice of work that shows something new, where what is left does not cover it: no failure and no cut. It waits with its work
  // committed, sets nothing aside, keeps its place among the tasks at once, and goes on when the owner raises the limit or other runs give back
  // what they set aside. A stop, the end of the yes and a restart end the wait; the work stays in its commit.
  const waitForCredit = async (run, next) => {
    const { shown } = run;
    const by = next.kind === 'review' ? reviewerOf(run.model) : writerOf(run.model);
    const needUsd = reserveFor(by.model, by.capUsd);
    try { claims.stepTask(stateDir, shown.id, { model: run.step.model, kind: 'wait', step: i18n.translate(language, 'credit.steps').credit }); } catch { /* the row says what it said before */ }
    try {
      for (;;) {
        run.parked = 'credit';
        shown.waits = { kind: 'credit', needUsd, leftUsd: leftNow() };
        await nap(run, lookMs);
        if (isOver(run)) return 'stopped';
        if (spend.readCredit(root, env).leftUsd < needUsd) continue;
        run.parked = '';
        delete shown.waits;
        const why = await goOnce(run, next);
        if (why !== 'cap') return why;
      }
    } finally {
      run.parked = '';
      if (shown.waits?.kind === 'credit') delete shown.waits;
    }
  };
  const goOn = async (run, next) => {
    const why = await goOnce(run, next);
    return why === 'cap' && next.isSlice ? waitForCredit(run, next) : why;
  };
  const followRun = async (run) => {
    for (;;) {
      const { process: working } = run;
      const result = await working.done;
      if (run.isCut) return;
      run.tree = working.tree;
      const next = settleStep(run, result);
      const why = next ? await goOn(run, next) : '';
      if (run.isCut) return;
      if (next && !why) continue;
      if (why && (next.isAgain || next.isTooLong || next.isSlice) && run.isStopped) run.shown.outcome = run.ownStop || 'owner';
      if (['ceiling', 'error'].includes(why)) run.isDropped = true; // to begin anew would only cost the same again
      if (why && next.kind === 'review') run.shown.notReviewed = (next.isAgain || next.isSlice) && why === 'stopped' ? 'run' : why;
      else if (why && next.isSlice && run.hasPart) run.shown.notReviewed = why; // its work is committed, and why it went no further is said
      break;
    }
    endTask(run);
    look();
  };
  const mayStart = (details) => Boolean(details) && !details.archived && details.status === 'To Do' && hasLabel(details, LABEL.creditOk) && !isHeld(details);
  const startTask = async (task, choice) => {
    if (!CREDIT_TASK.test(String(task))) return; // its folder would be one nothing knows (lib/credit-folder.js)
    const details = await readTask(task);
    if (!mayStart(details) || isAsked(task)) return;
    const { model } = modelOfTask(details);
    const prompt = promptOf(details, writerOf(model).capUsd);
    if (prompt.length > MAX_PROMPT) { isTooLong.add(task); return; }
    const file = await lookForClaude();
    if (!file || !await canReach()) return;
    // the note of the keys may have been edited during the waits above
    if (!await holds(yes)) return;
    // no await from here on: what is checked now still holds when claude starts
    if (!hasRoom() || isAsked(task) || choiceNow() !== choice || spend.readCredit(root, env).leftUsd < reserveOf(model)) return;
    const id = crypto.randomBytes(4).toString('hex');
    const title = String(details.title || '');
    if (!claims.takeTask(stateDir, { id, task, model, title, expectedMs: expectedTagOf(details.description).expectedMs })) return;
    const run = { model, details, shown: { id, task, title, model, phase: 'working', at: new Date(now()).toISOString(), answers: 0, spentUsd: 0, basis: '' }, process: null, finished: null, tree: null, waits: 0, waitsUsd: 0, stepSlices: 0, isLastSlice: false, trees: new Set() };
    let isStarted = false;
    try { isStarted = launch(run, { kind: 'build', round: 0 }, prompt, file, null); } catch (e) { freeProbe(id); claims.dropTask(stateDir, id); throw e; }
    runs.set(id, run);
    onMove();
    for (const [old, other] of runs) if (runs.size > SHOWN_RUNS && !isActive(other)) runs.delete(old);
    if (!isStarted) { endTask(run); return; }
    run.finished = followRun(run).catch((e) => { console.error('credit: a task was not finished', (e && e.code) || 'error'); freeProbe(id); if (isActive(run) && !run.isCut) { run.process?.kill(); endTask(run); } });
  };
  // What may start here out of what is labelled: where what is left of the limit covers its model. What the
  // runs at work have set aside may come back, so that is no reason yet.
  const affordable = ({ fit, models = {}, ...rest }) => {
    const { tried, leftUsd, reservedUsd } = spend.readCredit(root, env);
    const modelOf = (task) => models[task] || 'sonnet';
    const mine = fit.filter((task) => task.length <= spend.MAX_TASK_ID && !tried.includes(task) && !isTooLong.has(task) && !active().some((run) => run.shown.task === task));
    const tooDear = mine.filter((task) => reserveOf(modelOf(task)) > leftUsd + reservedUsd);
    const free = mine.filter((task) => !tooDear.includes(task));
    return { wrongLabel: [], ...rest, fit: free, tooDear, tooDearUsd: tooDear.length ? Math.min(...tooDear.map((task) => reserveOf(modelOf(task)))) : null, least: free.length ? Math.min(...free.map((task) => reserveOf(modelOf(task)))) : null };
  };
  const startReady = async () => {
    if (!isOpen()) return; // with no room for another run it is still worked out whose turn it is: the coordinator goes by it
    if (!await holds(yes)) { await watchKey(); return; }
    const next = await findTasks(leftRuns().map(({ task }) => task));
    if (!yes) return;
    const choice = choiceNow();
    reopenRefused();
    found = await shared(affordable(next));
    for (const task of found.credit.slice(0, found.due)) {
      if (!hasRoom()) return;
      try { await startTask(task, choice); } catch (e) { console.error('credit: a task was not started', (e && e.code) || 'error'); }
    }
  };
  let looking = null;
  const look = () => {
    if (isReadOnly || isUnsupported || isClosed || !yes) return null;
    looking = looking || startReady().catch((e) => console.error('credit: the ready tasks could not be read', (e && e.code) || 'error')).finally(() => { looking = null; });
    return looking;
  };
  // What no run is behind any more must hold nothing: a row that keeps the coordinator off a task, a reservation, a run that a computer
  // slept through (its own timers stood still with it).
  const tidy = () => {
    if (isReadOnly || isUnsupported || isClosed) return;
    for (const run of active()) {
      if (claims.isPastLife(run.stepAt, now(), claims.lifeOf(MODELS[run.step.model].minutes))) run.process?.stop('timeout');
      if (now() - run.touchedAt < TOUCH_MS) continue;
      run.touchedAt = now();
      try { claims.touchTask(stateDir, run.shown.id, Boolean(run.shown.waits)); } catch { /* the next minute says it again */ }
    }
    settleLost();
  };
  const timer = setInterval(() => { tidy(); look(); if (!isReadOnly && !isUnsupported && !isClosed) lookAtFates(); }, lookMs);
  timer.unref();
  if (!isReadOnly && !isUnsupported) lookAtFates();
  const keyTimer = setInterval(() => { if (!isClosed) watchKey().then(() => (isReadOnly ? null : tellKey())).catch((e) => console.error('credit: the key could not be looked at', (e && e.code) || 'error')); }, Math.min(lookMs, KEY_LOOK_MS));
  keyTimer.unref();
  if (!isReadOnly) tellKey().catch(() => {}); // the next look says why

  // The server is going: nothing may go on spending. In one step, so that it also works in an 'exit' handler.
  const close = () => {
    isClosed = true;
    clearInterval(timer);
    clearInterval(keyTimer);
    forget();
    for (const run of active()) {
      run.isCut = true;
      const working = run.process;
      run.wake?.();
      working?.leave();
      if (working) settleStep(run, { outcome: 'server', spentUsd: run.shown.reserveUsd, basis: 'lost', changed: [] });
      endTask(run);
    }
    dropKept();
  };

  // The server hands over every request below /api/credit. hasCookie: it came with the cookie of point 3.
  const POSTS = { setting, key, stop };
  const handle = async (action, body, { hasCookie }) => {
    try {
      const answer = Object.hasOwn(POSTS, action) ? POSTS[action] : null;
      if (typeof answer !== 'function') return [404, { error: 'not found' }];
      if (!hasCookie) return [403, { error: 'stale token' }];
      return [200, await answer(body)];
    } catch (e) {
      if (e instanceof CreditError) return [e.status, { error: e.code }];
      if (e instanceof KeyError || e instanceof spend.SpendError) return [409, { error: e.code, ...(e.project && { project: e.project }) }];
      console.error('credit: a request failed', (e && e.code) || 'error');
      return [500, { error: 'internal error' }];
    }
  };
  // For the coordinator (monitor_status) and the list "Ready now": the tasks a run is on, the ended runs whose work still waits for
  // somebody, and, while tasks may start here by themselves, what is kept for the credit (next). With a share also the fitting tasks that are
  // the coordinator's turn (yours), and the count. With nothing kept, every task is the coordinator's: so when the limit is used up.
  // isHeld: so many results wait that nothing starts. stop: why nothing starts any more though the owner did not stop it (lib/credit-stop.js), or ''.
  const beside = () => {
    const { credit, plan, unlabelled, sides, tooDear, wrongLabel } = found && isOpen() && hasClaude() ? found : { credit: [], plan: [], unlabelled: 0, sides: null, tooDear: [], wrongLabel: [] };
    const running = active().map(({ shown }) => ({ task: shown.task, step: shown.step, model: shown.stepModel, ...(shown.waits?.kind === 'owner' && { isHeld: true }) }));
    const isWaiting = (task) => !running.some((run) => run.task === task);
    const record = spend.readCredit(root, env);
    const { source, ofTen, atOnce: most } = record;
    const left = waitingRuns();
    return {
      isOn: Boolean(yes), stop: isReadOnly || isUnsupported || waiting ? '' : stopOf(record, { isAgreed: Boolean(yes) }), isHeld: Boolean(yes) && left.length >= MAX_RESULTS, atOnce: most, next: credit.filter(isWaiting), yours: plan, unlabelled, running,
      service: serviceNow() && { ...serviceNow(), waiting: waitingForService().map((run) => run.shown.task) },
      tooDear, wrongLabel,
      share: sides && source === 'share' ? { ofTen, credit: countOf(sides).credit, started: sides.length } : null,
      left, reviewsFile: path.join(stateDir, REVIEWS_FILE),
    };
  };
  // What the results for the page's list of live work are worked out from (lib/credit-results.js), whoever does that.
  const parts = () => {
    const { runs: record, tried } = spend.readCredit(root, env);
    // the service cut it off before it did anything, and its task may begin again: that is no ended work
    const isFreed = (run) => WAITS.includes(run.outcome) && run.files === 0 && !tried.includes(run.task);
    const noted = new Map(record.map((run) => [run.id, run]));
    const folders = waitingRuns();
    const isThere = (id) => folders.some((run) => run.id === id);
    const ended = [...earlierRuns(record), ...[...runs.values()].filter((run) => !isActive(run)).map((run) => run.shown)].filter((run) => run.outcome !== 'not-started' && !isFreed(run));
    return { folders, ended: ended.map((run) => ({ ...run, review: merged.has(run.id) ? 'merged' : isThere(run.id) ? undefined : reviewOf(run, noted.get(run.id)) })) };
  };
  const closed = new Map();
  const results = (isClosed) => listResults(parts(), { closed, isClosed, now: now() });
  return { state, beside, parts, results, handle, look, close, settled: async () => { await looking; await looksAtFates; await Promise.all([...runs.values()].map((run) => run.finished)); } };
};

module.exports = { createCreditService, promptOf, CreditError, MAX_RESULTS, REVIEWS_FILE };
