// Work on Console credit, as the server runs it: the owner says yes once to an amount in all, and from then on this server starts ready
// tasks by itself as long as that amount lasts. The parts: lib/console-key.js (the key), lib/credit-spend.js (limit and spend),
// lib/scheduler/credit-fit.js (which tasks), lib/credit-claims.js (one worker per task), lib/find-claude.js (the program), lib/credit-run.js
// (the process).
//
// HTTP INTERFACE (for the page). Every answer is JSON. A refusal is { error: <code> } with status 400, 403, 404 or 409.
//   GET  /api/credit
//     { enabled, capUsd, limits: { min, max }, spentUsd, reservedUsd, leftUsd, problem?,          all dollars, OUR ESTIMATE
//       since, month: "2026-12", monthUsd,        spentUsd is everything since the first run, at `since`, and the limit is a total: no month and no
//                                                 restart gives room again. monthUsd, the part of this month, is only to be shown
//       tasksLeft: number|null,                   how many tasks the rest is about enough for; null: fewer than three costs are known
//       isReady,                                  the owner said yes since this server started, and nothing stopped it: tasks may start
//       stopped,                                  why it was stopped: '' | 'owner' | 'failures' (two in a row) | 'empty' (three in a row that changed nothing) | 'bad-key' | 'org-key' | 'no-credit' |
//                                                 'console-limit' | 'wrong-payer' | 'tampered'
//       tooDear,                                  tasks whose model sets more aside than is left of the limit: they do not start, and on no weaker model
//       source, sources, ofTen, shares,           where work starts ('share' | 'credit'), what may be chosen, how many of every 10 on the credit, [1,3,5,7,9]
//       lastStarts: { credit, plan },             the sides of the last 10 tasks started, as they really were (scheduler/credit-share.js)
//       isTurn,                                   false: a task fits, and it is the subscription's turn
//       isPaused, minReserveUsd,                  the owner's pause; the least that must be left for a task to start
//       results, maxResults,                      work that waits for a review, and how much of it may wait. Work that is proven to be in the
//                                                 main branch waits no more, also while its folder is still there
//       fitting: number|null, unlabelled,         tasks that could start now; those that only lack the label. null: not looked yet
//       key: { saved, since, mode, refused },     mode 'typed': the key is stored nowhere, and `waiting` has the command for the terminal
//       waiting: { command, usd } | null,
//       isUnsupported?,                           true where a run could not be stopped (Windows): it is off and cannot be turned on
//       claude: true|false|null,                  is the program there; null: off, or still looking
//       runs: [ { id, task, title, model, reserveUsd, phase, at, answers, outcome?, error?, spentUsd?, basis?, changed?, worktree?, branch?, message?,
//                 endedAt?, files?, review?, step?, stepModel?, round?, verdict?, why?, reviewedBy?, findings?, answeredBy?, notReviewed?, isFixUnreviewed? } ] }
//     One of these is a task with all its runs: the work, its reviews and the fixes. spentUsd is their sum. While it works, step ('build' |
//     'review' | 'fix'), stepModel and reserveUsd are those of the run that is on. verdict, why, findings: of the last review (lib/credit-review.js).
//     answeredBy: the name of the model that did the work, when it was another than `model`. notReviewed: why no review came: 'cap' | 'ceiling' |
//     'stopped' | 'too-large' | 'error' | 'run' (it was cut short) | 'unknown' (an earlier server knew). isFixUnreviewed: a fix worked on it
//     after that last review, so the verdict is about the work before it
//     problem: the record cannot be used; it is off, and spentUsd is null. phase: 'working' | 'ended'. runs: newest first, at most 20. Those
//     of an earlier server come from the record, without `title`, `message` and `changed`; 'server' and 'lost' are the ones a restart cut short.
//     endedAt, files (how many it changed): only when they are known. review: what became of the work: 'waits' | 'merged' | 'removed' (not
//     merged) | 'reviewed' (its folder is gone, and more cannot be proven) | 'unchanged' (there was none); left out when nothing is known.
//     git is asked for it on a timer, never by this request (lib/credit-fate.js)
//   POST /api/credit/setting { enabled: true }    the one yes: a window of the system names the amount in all and the project, and answers
//                                                 when it is closed (2 minutes). Again after a restart or a stop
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
//   'key-shape' 'key-used' (with { project }: the name of the one that uses it) 'key-record' 'busy' 'debugger' 'no-worktree' 'unknown-run' 'asking' (another question is open) 'invalid' 'read-only' 'unsupported'
//
// WHAT PROVES THE YES
//   1. Only a yes in our window of the system lets anything start, and lets more be spent. It names the amount, "in all, until you raise it", the four models and the project.
//      Where no window can be shown the key is not stored either, and the key itself, typed in a terminal that names the same, is the yes.
//   2. The yes and the key are in the memory of this server alone: read once, gone with a restart, a stop, turning it off, a failure that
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
//   here; at most as many runs at once as the owner chose (atOnce, 1 to 5); no more than MAX_RESULTS results without a review, the runs at work
//   counted; the claim on the task, under a lock; and the most the run can cost reserved out of what is left.
//   The model comes from the task's labels alone (lib/credit-models.js), and what it may cost from the table there.
//
// WHAT FOLLOWS A RUN THAT ENDED WELL AND CHANGED SOMETHING
//   Our commit of it, then a review by a second run; after "changes" a fix and another review, at most twice. Each is a run of its own: its own
//   way to the key, its own reservation out of what is left of the limit, and all the checks above again but the pause, the label and
//   the number of results. It is taken from this server's memory only, so a restart ends the row, and the work waits as it is. The verdict
//   can start the next of these runs or none, and nothing else (lib/credit-review.js).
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
const { MODELS, modelOfTask, writerOf, reviewerOf, reserveFor, LEAST_USD, isAsked: isFromAsked, nameOf } = require('./credit-models');
const { MAX_PROMPT, MAX_DIFF, promptOf, reviewPromptOf, fixPromptOf, findingsOf, verdictOf } = require('./credit-review');
const { updateJson } = require('./safe-write');
const { readStateJsonOr } = require('./state-file');
const { createFates } = require('./credit-fate');
const { CREDIT_WORKTREE_NAME: WORKTREE } = require('./credit-folder');
const { hasLabel, LABEL } = require('./scheduler/rules');
const { stopRefusal } = require('./platform');
const { IS_PLAN_LIMIT_TRUSTED, SHARES, sourcesOffered, lastStarts, countOf, shareOut } = require('./scheduler/credit-share');
const { debuggerOpen } = require('./no-debugger');
const { findClaude, trustedPath, networkEnv, certificatesEnv } = require('./find-claude');

const reserveOf = (model) => reserveFor(model, writerOf(model).capUsd);
const modelWord = (model) => `${model[0].toUpperCase()}${model.slice(1)}`;
const REVIEWS_FILE = 'credit-reviews.json';
const LOOK_FOR_TASKS_MS = 15 * 1000;
const KEY_LOOK_MS = 1000; // a terminal can delete or replace the key (credit-key.js)
const TYPED_KEY_MS = 5 * 60 * 1000;
const LOOK_AGAIN_MS = 30 * 1000;
const TOUCH_MS = 60 * 1000;
const MAX_RESULTS = 6;
const SHOWN_RUNS = 20;
const CLOSED_SHOWN_MS = 30 * 60 * 1000; // as every finished task under Live operations, and every failed one
const FAILED_SHOWN_MS = 24 * 60 * 60 * 1000;
// Something is wrong that the other runs share: they end too.
const REFUSED = ['bad-key', 'org-key'];
const ENDS_ALL = [...REFUSED, 'wrong-payer', 'tampered'];
class CreditError extends Error {
  constructor(code, status = 400) { super(`credit: ${code}`); this.code = code; this.status = status; }
}

// name: the project's, for the window. readTask(id): the task as /api/item gives it. findTasks(): { fit, unlabelled, builds }, the tasks
// that may start here (scheduler/credit-fit.js). readWorkers(): the agents of /api/state, and those that are archived. isPlanReached(): is
// the plan's usage limit reached; not asked before isPlanLimitTrusted. isAsked(id): is a click of the owner on it open. work(): the owner's settings for starting work
// (lib/work-settings.js). post({ kind, ref, text }): a line in the updates. isReadOnly: a server that only shows recorded state. claude,
// extraEnv, consoleKey, typedKeyMs, lookMs: for the tests.
const createCreditService = ({ root, repo, stateDir, name = '', worktreesDir, base = '', language, readTask, findTasks, readWorkers = async () => [], isPlanReached = () => false, isPlanLimitTrusted = IS_PLAN_LIMIT_TRUSTED, isAsked = () => false, work, post, isReadOnly = false, isUnsupported = Boolean(stopRefusal()), env = process.env, consoleKey = createConsoleKey({ root, name, language, env }), claude, extraEnv = {}, typedKeyMs = TYPED_KEY_MS, lookMs = LOOK_FOR_TASKS_MS, now = Date.now }) => {
  const runs = new Map(); // id of the build -> { shown, process, finished, ... }: a task with all its runs
  const projects = [root, repo];
  let yes = null; // { key, since, capUsd }: what the owner said yes to, and the key that was read with it
  let waiting = null; // { id, capUsd, cancel }: the question that a terminal answers
  let turn = 0; // goes up with every stop: an answer to a question from before it starts nothing
  let isClosed = false;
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
  // their watcher ended them (lib/credit-watch.sh); what they did is still there, and may be cleaned like any other worktree
  const cutShort = isReadOnly || isUnsupported ? [] : spend.readCredit(root, env).runs.filter((run) => ['server', 'lost'].includes(run.outcome) && fs.existsSync(worktreeOf(firstOf(run))));
  for (const run of cutShort) { try { runner.unlockWorktree(repo, worktreeOf(firstOf(run))); } catch { /* it was unlocked before */ } }

  const isActive = ({ shown }) => shown.phase !== 'ended';
  const active = () => [...runs.values()].filter(isActive);
  const refuseReadOnly = () => { if (isReadOnly) throw new CreditError('read-only', 403); };
  // A run that spends must be one that can be ended, with everything it started.
  const refuseUnsupported = () => { if (isUnsupported) throw new CreditError('unsupported', 409); };
  const only = (body, names) => { if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => !names.includes(key))) throw new CreditError('invalid'); };

  const isPlain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  const goodReviews = (all) => (isPlain(all) ? Object.fromEntries(Object.entries(all).filter(([, one]) => isPlain(one))) : {});
  // What the last review of a task found. An entry of another review than the record's last one says nothing about this one.
  const notedFindings = (id, { round = 0, verdict }) => {
    const all = goodReviews(readStateJsonOr(path.join(stateDir, REVIEWS_FILE), {}));
    const one = Object.hasOwn(all, id) ? all[id] : {};
    return one.round === round && one.verdict === verdict ? findingsOf(one.findings) : [];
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
    return { ...(writes.at(-1).outcome === 'done' && last.outcome !== 'tampered' && { notReviewed: why }), ...(all.some(isSaid) && { isFixUnreviewed: true }) };
  };
  // Which model did the work, when it was not the one that was asked for.
  const otherModel = (answeredBy, model) => nameOf((answeredBy || []).find((id) => !isFromAsked(id, model)) || '');
  // A task from the record: its build, and the reviews and fixes after it.
  const earlierRun = ([first, ...more]) => {
    const all = [first, ...more];
    const writes = all.filter((run) => run.kind !== 'review');
    const last = writes.at(-1);
    const review = more.findLast(isSaid);
    const { id, task, model, at, reserveUsd, files } = first;
    const outcome = all.at(-1).outcome === 'tampered' ? 'tampered' : last.outcome;
    const basis = all.find((run) => run.basis !== 'reported')?.basis || first.basis;
    return { id, task: String(task), model, reserveUsd, phase: 'ended', at, outcome, spentUsd: all.reduce((sum, run) => sum + run.spentUsd, 0), basis, endedAt: all.at(-1).endedAt, files, tip: first.tip,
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
      const { outcome = 'unknown', at = '', endedAt = '', spentUsd = null, model = '', verdict = '', reviewedBy = '', findings = [], tip = '', notReviewed = '', isFixUnreviewed = false } = known.get(id) || {};
      return [{ task, worktree: path.join(worktreesDir, folder), branch: branchOf({ id, task }), id, outcome, at, endedAt, spentUsd, model, verdict, reviewedBy, findings: findings.length, notReviewed, isFixUnreviewed, isCommitted: Boolean(tip) && outcome === 'done', hasCommits: Boolean(tip) }];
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
      const isUnknown = ({ id }) => record.some((run) => (run.id === id || run.of === id) && (run.outcome === 'tampered' || (run.kind !== 'review' && run.outcome !== 'not-started' && run.files === undefined)));
      const found = await fates.look(ended.map((run) => ({ id: run.id, branch: branchOf(run), worktree: worktreeOf(run), base: run.base, tip: run.tip || '', fate: run.fate, files: runs.get(run.id)?.paths || null, isTampered: isUnknown(run) })));
      if (isClosed) return;
      merged = new Set([...found].filter(([, { isMerged }]) => isMerged).map(([id]) => id));
      for (const [id, { tip, fate }] of found) if (tip || fate) spend.note(root, id, { ...(tip && { tip }), ...(fate && { fate }) }, env);
    })().catch((e) => console.error('credit: what became of the results could not be read', (e && e.code) || 'error')).finally(() => { looksAtFates = null; });
    return looksAtFates;
  };
  const isPaused = () => { const { paused, problem } = work(); return Boolean(paused || problem); };

  const sidesNow = async (record) => lastStarts({ workers: await readWorkers(), runs: record });
  const state = async () => {
    const { runs: record, tried: _tried, ...sums } = spend.readCredit(root, env);
    if (isUnsupported) sums.enabled = false; // whatever the file says
    const earlier = earlierRuns(record);
    const left = new Map(leftRuns().map((run) => [run.id, run]));
    const noted = new Map(record.map((run) => [run.id, run]));
    const shown = [...earlier, ...[...runs.values()].map((run) => run.shown)].reverse().slice(0, SHOWN_RUNS).map((run) => withReview(run, left, noted.get(run.id)));
    const key = await consoleKey.status();
    const asked = shown.find((run) => run.phase === 'ended' && run.outcome !== 'not-started');
    const refused = key.saved && REFUSED.includes(asked?.outcome) && !(Date.parse(key.since) > Date.parse(asked.at));
    return {
      ...sums, sources: sourcesOffered(isPlanLimitTrusted), shares: SHARES, lastStarts: countOf(await sidesNow(record)), isTurn: !found || found.due > 0 || !found.fit.length,
      limits: spend.LIMITS, minReserveUsd: found?.least ?? reserveOf('sonnet'), isReady: Boolean(yes) && sums.enabled && !sums.stopped, isPaused: isPaused(),
      results: waitingRuns().length, maxResults: MAX_RESULTS, fitting: found && yes ? found.fit.length : null, unlabelled: found && yes ? found.unlabelled : 0,
      tooDear: yes && found ? found.tooDear.length : 0,
      key: { ...key, refused, isOrgWide: refused && asked.outcome === 'org-key' }, waiting: waiting ? { command: cliCommand(`credit-key add ${waiting.id}`), usd: waiting.capUsd } : null,
      claude: sums.enabled ? hasClaude() : null, runs: shown, ...(isUnsupported ? { isUnsupported } : {}),
    };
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
  // Nothing starts from here on, and the key is out of our hands. The runs at work have it still: endRuns().
  // A limit in the file that is higher than the one that was said yes to goes back to that one: else the next window would ask for it.
  const forget = () => {
    turn += 1;
    const agreed = yes;
    yes = null;
    dropQuestion();
    if (!agreed) return;
    try {
      const { capUsd } = spend.readCredit(root, env);
      if (capUsd > agreed.capUsd) spend.changeCredit(root, { capUsd: agreed.capUsd }, env);
    } catch (e) { console.error('credit: the limit could not be put back', e.code || 'error'); }
  };
  // Between two runs on a task there is no process to stop: then the next one does not start.
  const stopRun = (run, reason) => { run.isStopped = true; run.process?.stop(reason); };
  const endRuns = () => { for (const run of active()) stopRun(run, 'owner'); };

  const accept = (capUsd, key, since) => {
    spend.changeCredit(root, { enabled: true, capUsd, stopped: '' }, env);
    yes = { key, since, capUsd };
    look();
  };
  // The yes from a terminal comes minutes later or never, so the page's request is answered before it.
  const askInTerminal = (capUsd) => {
    dropQuestion();
    const asked = turn;
    const id = crypto.randomBytes(4).toString('hex');
    const { key, cancel } = waitForKey({ id, project: projectName, usd: `$${capUsd}`, ms: typedKeyMs, take: consoleKey.takeTyped, env });
    waiting = { id, capUsd, cancel };
    const isStill = () => waiting?.id === id;
    key.then((typed) => {
      if (typed && isStill() && turn === asked && !isClosed) { waiting = null; accept(capUsd, typed.key, typed.since); }
    }).catch((e) => { if (!(e instanceof KeyError)) console.error('credit: the typed key could not be used', (e && e.code) || 'error'); }).finally(() => { if (isStill()) waiting = null; });
  };
  const projectName = nameInWindow(name, path.basename(root));
  // What the window names is what the yes holds for: this amount, and all four models.
  const askForYes = async (capUsd) => {
    if (await consoleKey.mode() === 'typed') { askInTerminal(capUsd); return; }
    const asked = turn;
    const question = i18n.translate(language, 'credit.window.turnOn', { usd: `$${capUsd}`, project: projectName });
    const { key, since } = await oneAtATime(async () => ({ key: await consoleKey.readAfterYes(question, i18n.translate(language, 'credit.window.turnOnYes')), since: (await consoleKey.status()).since }));
    if (turn !== asked || isClosed) throw new CreditError('refused', 409); // turned off while the window was open
    accept(capUsd, key, since);
  };
  const raise = async (capUsd) => {
    if (await consoleKey.mode() === 'typed') { askInTerminal(capUsd); return; }
    const asked = turn;
    const question = i18n.translate(language, 'credit.window.raise', { usd: `$${capUsd}`, old: `$${yes.capUsd}`, project: projectName });
    await oneAtATime(() => consoleKey.confirm(question, i18n.translate(language, 'credit.window.raiseYes')));
    if (turn !== asked || !yes) throw new CreditError('refused', 409);
    spend.changeCredit(root, { capUsd }, env);
    yes = { ...yes, capUsd };
    look();
  };
  const setting = async (body) => {
    refuseReadOnly();
    only(body, ['enabled', 'capUsd', 'source', 'ofTen', 'atOnce']);
    const isPlace = sourcesOffered(isPlanLimitTrusted).includes(body.source) || SHARES.includes(body.ofTen);
    const isValid = Object.keys(body).length === 1 && (typeof body.enabled === 'boolean' || spend.isLimit(body.capUsd) || spend.isAtOnce(body.atOnce) || isPlace);
    if (!isValid) throw new CreditError('invalid');
    if (body.enabled === false) {
      forget();
      endRuns(); // before the record: they end also when it cannot be written
      spend.changeCredit(root, { enabled: false, stopped: '' }, env);
      return state();
    }
    refuseUnsupported();
    refuseAsking();
    const record = spend.readCredit(root, env);
    if (record.problem) throw new CreditError('unusable', 409);
    if (isPlace) {
      spend.changeCredit(root, body, env);
      if (found) await shareAgain();
      look();
      return state();
    }
    if (body.atOnce) { spend.changeCredit(root, body, env); look(); return state(); } // a lower number stops nothing that runs
    const isReady = Boolean(yes) && record.enabled && !record.stopped;
    if (body.enabled) { if (!record.capUsd) throw new CreditError('no-limit', 409); if (!isReady) await askForYes(record.capUsd); return state(); }
    // Without a yes that holds, nothing starts, and the next one names the amount. So only then is a higher limit set without a question.
    const isMore = Boolean(yes) && body.capUsd > yes.capUsd;
    if (isReady && isMore) await raise(body.capUsd);
    else {
      dropQuestion(); // it names something else
      if (isMore) forget(); // the yes was for less, also where something else holds the starts now
      spend.changeCredit(root, body, env);
      if (yes) { yes = { ...yes, ...body }; look(); }
    }
    return state();
  };
  const key = async (body) => {
    refuseReadOnly();
    only(body, ['do']);
    if (body.do !== 'add' && body.do !== 'delete') throw new CreditError('invalid');
    refuseUnsupported();
    const answer = await oneAtATime(() => (body.do === 'add' ? consoleKey.addFromDialog() : consoleKey.remove()));
    forget();
    endRuns(); // they work with the key that was here before
    if (body.do === 'delete') turnOff();
    return { key: answer };
  };
  const stop = async (body) => {
    only(body, ['run']);
    if (body.run === undefined) {
      forget();
      endRuns();
      if (spend.readCredit(root, env).enabled) spend.changeCredit(root, { stopped: 'owner' }, env);
      return { stopping: true };
    }
    const run = runs.get(body.run);
    if (!run || !isActive(run)) throw new CreditError('unknown-run', 404);
    stopRun(run, 'owner');
    return { stopping: true };
  };

  const dollars = (usd) => `$${usd.toFixed(2)}`;
  const say = (line) => { try { post(line); } catch (e) { console.error('credit: the update could not be posted', e.code || 'error'); } };
  const tell = (shown) => {
    const vars = { task: shown.task, usd: dollars(shown.spentUsd) };
    const text = shown.outcome === 'done' && shown.changed.length ? i18n.translate(language, 'credit.feed.done', { ...vars, n: shown.changed.length, branch: shown.branch })
      : shown.outcome === 'done' ? i18n.translate(language, 'credit.feed.unchanged', vars)
        : i18n.translate(language, 'credit.feed.ended', { ...vars, why: i18n.translate(language, 'credit.outcomes')[shown.outcome] || shown.outcome });
    const said = [shown.verdict && i18n.translate(language, 'credit.feed.verdict', { model: modelWord(shown.reviewedBy), verdict: i18n.translate(language, 'credit.verdicts')[shown.verdict] }),
      shown.isFixUnreviewed ? i18n.translate(language, 'credit.feed.fixNotReviewed') : shown.notReviewed && i18n.translate(language, 'credit.feed.notReviewed')];
    say({ kind: shown.outcome === 'done' ? 'done' : 'warn', ref: shown.task, text: [text, ...said].filter(Boolean).join(' ') });
  };
  const ROW_STATUS = { done: 'done', owner: 'stopped', server: 'stopped' };
  // One of the runs on a task has ended: its cost, and what the record knows of it. Gives the run that follows, or null.
  const settleStep = (run, result) => {
    const { shown, step, keyUsed } = run;
    const { paths = null, structured, answeredBy = [], tip = '', changed = [], outcome, spentUsd, basis, seconds: _seconds, message = '', ...facts } = result;
    const isReview = step.kind === 'review';
    const judged = isReview ? verdictOf({ outcome, structured, answeredBy }, step.model, (text) => runner.cleaned(text, keyUsed)) : null;
    run.process = null;
    Object.assign(shown, { spentUsd: shown.spentUsd + spentUsd, basis: shown.basis === 'reported' || !shown.basis ? basis : shown.basis });
    if (judged && judged.why !== 'run') {
      Object.assign(shown, { ...judged, reviewedBy: step.model, round: step.round });
      for (const name of ['notReviewed', 'isFixUnreviewed']) delete shown[name];
    } else if (judged) Object.assign(shown, outcome === 'tampered' ? { outcome } : { notReviewed: 'run' }); // it was cut short and said nothing
    else {
      const other = otherModel(answeredBy, step.model);
      run.paths = paths && [...new Set([...(run.paths || []), ...paths])];
      // without paths git was not asked what changed, so 0 files would be a guess
      Object.assign(shown, { ...facts, outcome, message, changed: [...new Set([...(shown.changed || []), ...changed])], model: run.model, ...(other && { answeredBy: other }), ...(run.paths && { files: run.paths.length }), ...(tip && { tip }), ...(step.kind === 'fix' && paths?.length !== 0 && { isFixUnreviewed: true }) });
    }
    const mayFix = isReview && judged.verdict === 'changes' && step.round < spend.MAX_FIXES;
    const next = !isReview && outcome === 'done' && tip ? { kind: 'review', round: step.round } : mayFix ? { kind: 'fix', round: step.round + 1 } : null;
    const others = answeredBy.filter((id) => !isFromAsked(id, step.model)).slice(0, 4);
    const isRed = !next && outcome === 'done' && shown.verdict === 'changes';
    // done, with changes, and no commit of them: nothing goes on from it, so no review comes
    if (!isReview && !next && outcome === 'done' && changed.length) shown.notReviewed = 'error';
    let stopped = '';
    // A record that cannot be written keeps the whole reservation: too much counted, never too little. And nothing more starts.
    try {
      stopped = spend.settle(root, step.id, { spentUsd, basis, outcome, isEmpty: step.kind === 'build' && !changed.length, files: isReview ? null : paths && paths.length, verdict: judged?.verdict, why: judged?.why, answeredBy: others, more: Boolean(next), isRed }, env);
      if (tip) spend.note(root, shown.id, { tip }, env);
    } catch (e) { forget(); console.error('credit: the cost of a run could not be recorded', e.code || 'error'); }
    if (judged && judged.why !== 'run') noteReview(shown.id, { round: step.round, verdict: judged.verdict, findings: judged.findings });
    delete run.keyUsed; // nothing of this run needs it any more, and the list keeps the run
    if (stopped) {
      forget();
      if (ENDS_ALL.includes(stopped)) endRuns();
      run.stopped = stopped;
    }
    return next;
  };
  // Every review, also one that found nothing: else an older one's findings would stand beside its verdict.
  const noteReview = (id, review) => {
    try {
      updateJson(path.join(stateDir, REVIEWS_FILE), (before) => {
        const all = { ...goodReviews(before), [id]: { at: new Date(now()).toISOString(), ...review } };
        for (const old of Object.keys(all).sort((a, b) => String(all[b].at).localeCompare(String(all[a].at))).slice(SHOWN_RUNS)) delete all[old];
        return all;
      });
    } catch (e) { console.error('credit: the findings of a review could not be saved', e.code || 'error'); }
  };
  // The task is over here: its row closes, and one line says how it went, and one that the work on the credit stopped with it.
  const endTask = (run) => {
    const { shown } = run;
    delete run.keyUsed;
    run.process = null;
    for (const name of ['step', 'stepModel']) delete shown[name];
    Object.assign(shown, { phase: 'ended', endedAt: new Date(now()).toISOString() });
    try { claims.endTask(stateDir, shown.id, ROW_STATUS[shown.outcome] || 'failed', { model: run.model, step: '' }); } catch (e) { console.error('credit: the row of a run could not be closed', e.code || 'error'); }
    if (!run.isCut && shown.outcome !== 'not-started') tell(shown);
    if (run.stopped) say({ kind: 'warn', ref: '', text: i18n.translate(language, 'credit.feed.stopped', { why: i18n.translate(language, 'credit.stops')[run.stopped] || run.stopped }) });
  };

  // ---- the starts ----
  const isAgreed = (record) => Boolean(yes) && !record.problem && record.enabled && !record.stopped && record.capUsd <= yes.capUsd;
  const isOpen = () => {
    if (isClosed || !yes) return false;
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
  const hasRoom = () => isOpen() && active().length < atOnce();
  const watchKey = async () => {
    if (!isReadOnly && consoleKey.isGone() && spend.readCredit(root, env).enabled) { forget(); endRuns(); turnOff(); return; }
    const agreed = yes;
    // our memory can be read now: the key goes, and the next yes says why
    if ((agreed || active().length) && debuggerOpen()) { forget(); endRuns(); return; }
    if (agreed && !await consoleKey.isCurrent(agreed.since) && yes === agreed) { forget(); endRuns(); return; }
    // another key was typed for a higher limit: that yes holds, and what works with the key before it ends
    for (const run of active()) if (!await consoleKey.isCurrent(run.keySince)) stopRun(run, 'owner');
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
  // One run, the first on a task or one that follows. No await in here: what was checked just before still holds when claude starts. Everything
  // that a run may be and cost is worked out here, from the model of the task and the yes, and not from anything a run has said.
  const launch = (run, { kind, round }, prompt, file, tree) => {
    const { shown, model } = run;
    const { model: by, capUsd } = kind === 'review' ? reviewerOf(model) : writerOf(model);
    const id = kind === 'build' ? shown.id : crypto.randomBytes(4).toString('hex');
    const reserveUsd = reserveFor(by, capUsd);
    spend.reserve(root, { id, task: shown.task, model: by, reserveUsd, agreedUsd: yes.capUsd, capUsd, ceilingUsd: MODELS[model].ceilingUsd, taskUsd: shown.spentUsd, kind, round, of: kind === 'build' ? '' : shown.id }, env);
    Object.assign(run, { step: { id, kind, round, model: by }, keySince: yes.since, keyUsed: yes.key, stepAt: new Date(now()).toISOString(), touchedAt: now() });
    Object.assign(shown, { step: kind, stepModel: by, round, reserveUsd });
    if (kind !== 'build') { try { claims.stepTask(stateDir, shown.id, { model: by, step: i18n.translate(language, 'credit.steps')[kind] }); } catch { /* the row says what it said before */ } }
    const answered = shown.answers;
    const onEvent = ({ answers }) => { shown.answers = answered + answers; };
    try {
      run.process = runner.startRun({ claude: file, key: yes.key, model: by, capUsd, prompt, repo, worktreesDir, base, task: shown.task, id, extraEnv: { ...network(), ...certificatesEnv(env, projects), ...extraEnv }, onEvent, kind, tree });
    } catch (e) {
      const isKnown = e instanceof runner.RunError;
      if (!isKnown) console.error('credit: a run could not start', (e && e.code) || 'error'); // the code alone: a message could quote anything
      const error = isKnown ? e.code : 'error';
      if (kind === 'build') { settleStep(run, { outcome: 'not-started', error, spentUsd: 0, basis: 'reported', changed: [] }); return false; }
      run.process = null;
      try { spend.settle(root, id, { spentUsd: 0, basis: 'reported', outcome: 'not-started' }, env); } catch (failure) { forget(); console.error('credit: the cost of a run could not be recorded', failure.code || 'error'); }
      return false;
    }
    return true;
  };
  // The review or the fix that comes next. Gives why it does not start, or ''.
  const startNext = async (run, next) => {
    const isReview = next.kind === 'review';
    let diff = '';
    try { diff = runner.diffOf(run.tree); } catch { return 'error'; }
    if (diff.length > MAX_DIFF) return 'too-large';
    const prompt = isReview ? reviewPromptOf(run.details, diff) : fixPromptOf(run.details, diff, run.shown.findings);
    const file = await lookForClaude();
    if (!yes || !await consoleKey.isCurrent(yes.since)) return 'stopped';
    if (!file || run.isStopped || run.isCut || isClosed || !yes || yes.since !== run.keySince || debuggerOpen() || !isAgreed(spend.readCredit(root, env))) return 'stopped';
    try { return launch(run, next, prompt, file, run.tree) ? '' : 'error'; } catch (e) {
      const code = e instanceof spend.SpendError ? e.code : 'error';
      return ['cap', 'ceiling', 'stopped'].includes(code) ? code : 'error';
    }
  };
  const followRun = async (run) => {
    for (;;) {
      const { process: working } = run;
      const result = await working.done;
      if (run.isCut) return;
      run.tree = working.tree;
      const next = settleStep(run, result);
      const why = next ? await startNext(run, next) : '';
      if (run.isCut) return;
      if (next && !why) continue;
      if (why && next.kind === 'review') run.shown.notReviewed = why;
      break;
    }
    endTask(run);
    look();
  };
  const startTask = async (task, choice) => {
    const details = await readTask(task);
    if (!details || details.archived || details.status !== 'To Do' || !hasLabel(details, LABEL.creditOk) || isAsked(task)) return;
    const prompt = promptOf(details);
    if (prompt.length > MAX_PROMPT) { isTooLong.add(task); return; }
    const { model } = modelOfTask(details);
    const file = await lookForClaude();
    // no await from here on: what is checked now still holds when claude starts
    if (!file || !hasRoom() || choiceNow() !== choice || spend.readCredit(root, env).leftUsd < reserveOf(model)) return;
    const id = crypto.randomBytes(4).toString('hex');
    const title = String(details.title || '');
    if (!claims.takeTask(stateDir, { id, task, model, title })) return;
    const run = { model, details, shown: { id, task, title, model, phase: 'working', at: new Date(now()).toISOString(), answers: 0, spentUsd: 0, basis: '' }, process: null, finished: null, tree: null };
    let isStarted = false;
    try { isStarted = launch(run, { kind: 'build', round: 0 }, prompt, file, null); } catch (e) { claims.dropTask(stateDir, id); throw e; }
    runs.set(id, run);
    for (const [old, other] of runs) if (runs.size > SHOWN_RUNS && !isActive(other)) runs.delete(old);
    if (!isStarted) { endTask(run); return; }
    Object.assign(run.shown, { worktree: run.process.worktree, branch: run.process.branch });
    try { spend.note(root, id, { base: run.process.base }, env); } catch (e) { console.error('credit: where a run began could not be noted', e.code || 'error'); } // only the list of results needs it
    run.finished = followRun(run).catch((e) => { console.error('credit: a task was not finished', (e && e.code) || 'error'); if (isActive(run) && !run.isCut) { run.process?.kill(); endTask(run); } });
  };
  // What may start here out of what is labelled: where what is left of the limit covers its model. What the
  // runs at work have set aside may come back, so that is no reason yet.
  const affordable = ({ fit, models = {}, ...rest }) => {
    const { tried, leftUsd, reservedUsd } = spend.readCredit(root, env);
    const modelOf = (task) => models[task] || 'sonnet';
    const mine = fit.filter((task) => task.length <= spend.MAX_TASK_ID && !tried.includes(task) && !isTooLong.has(task));
    const tooDear = mine.filter((task) => reserveOf(modelOf(task)) > leftUsd + reservedUsd);
    const free = mine.filter((task) => !tooDear.includes(task));
    return { wrongLabel: [], ...rest, fit: free, tooDear, least: free.length ? Math.min(...free.map((task) => reserveOf(modelOf(task)))) : null };
  };
  const startReady = async () => {
    if (!isOpen()) return; // with no room for another run it is still worked out whose turn it is: the coordinator goes by it
    if (!await consoleKey.isCurrent(yes.since)) { await watchKey(); return; }
    const next = await findTasks(leftRuns().map(({ task }) => task));
    if (!yes) return;
    const choice = choiceNow();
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
      try { claims.touchTask(stateDir, run.shown.id); } catch { /* the next minute says it again */ }
    }
    settleLost();
  };
  const timer = setInterval(() => { tidy(); look(); if (!isReadOnly && !isUnsupported && !isClosed) lookAtFates(); }, lookMs);
  timer.unref();
  if (!isReadOnly && !isUnsupported) lookAtFates();
  const keyTimer = setInterval(() => { if (!isClosed) watchKey().catch((e) => console.error('credit: the key could not be looked at', (e && e.code) || 'error')); }, Math.min(lookMs, KEY_LOOK_MS));
  keyTimer.unref();

  // The server is going: nothing may go on spending. In one step, so that it also works in an 'exit' handler.
  const close = () => {
    isClosed = true;
    clearInterval(timer);
    clearInterval(keyTimer);
    forget();
    for (const run of active()) {
      run.isCut = true;
      const working = run.process;
      working?.leave();
      if (working) settleStep(run, { outcome: 'server', spentUsd: run.shown.reserveUsd, basis: 'lost', changed: [] });
      endTask(run);
    }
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
    const running = active().map(({ shown }) => ({ task: shown.task, step: shown.step, model: shown.stepModel }));
    const isWaiting = (task) => !running.some((run) => run.task === task);
    const record = spend.readCredit(root, env);
    const { source, ofTen, atOnce: most } = record;
    const left = waitingRuns();
    return {
      isOn: Boolean(yes), stop: isReadOnly || isUnsupported || waiting ? '' : stopOf(record, { isAgreed: Boolean(yes) }), isHeld: Boolean(yes) && left.length >= MAX_RESULTS, atOnce: most, next: credit.filter(isWaiting), yours: plan, unlabelled, running,
      tooDear, wrongLabel,
      share: sides && source === 'share' ? { ofTen, credit: countOf(sides).credit, started: sides.length } : null,
      left, reviewsFile: path.join(stateDir, REVIEWS_FILE),
    };
  };
  // The results for the page's list of live work (lib/credit-rows.js), the oldest first: those that wait (closedAt ''), and for a while the
  // others. isClosed(task): the task is Done, so nobody waits for its result, also while its folder is there. wasWaiting: it was taken or dropped
  // since this server began. review: as in state()
  const closed = new Map(); // id -> when we saw that it waits no more, '' while it waits
  const results = (isClosed = () => false) => {
    const record = spend.readCredit(root, env).runs;
    const noted = new Map(record.map((run) => [run.id, run]));
    const folders = new Map(waitingRuns().map((run) => [run.id, run]));
    // one that was over before this server first saw it was not closed just now
    for (const run of folders.values()) if (!closed.has(run.id)) closed.set(run.id, isClosed(run.task) ? run.endedAt || run.at || new Date(0).toISOString() : '');
    const left = [...folders.values()].filter(({ task }) => !isClosed(task)).map((run) => ({ ...run, review: 'waits', closedAt: '' }));
    for (const { id } of left) closed.set(id, '');
    const ended = [...earlierRuns(record), ...[...runs.values()].filter((run) => !isActive(run)).map((run) => run.shown)].filter((run) => run.outcome !== 'not-started' && !left.some(({ id }) => id === run.id));
    const over = ended.map((run) => {
      const wasWaiting = closed.has(run.id);
      if (closed.get(run.id) === '') closed.set(run.id, new Date(now()).toISOString());
      return { ...run, wasWaiting, review: merged.has(run.id) ? 'merged' : folders.has(run.id) ? undefined : reviewOf(run, noted.get(run.id)), closedAt: closed.get(run.id) || run.endedAt || run.at };
    }).filter((run) => now() - Date.parse(run.closedAt) < (run.outcome === 'done' || run.wasWaiting ? CLOSED_SHOWN_MS : FAILED_SHOWN_MS));
    return [...left, ...over].sort((a, b) => a.at.localeCompare(b.at));
  };
  return { state, beside, results, handle, look, close, settled: async () => { await looking; await looksAtFates; await Promise.all([...runs.values()].map((run) => run.finished)); } };
};

module.exports = { createCreditService, promptOf, CreditError, MAX_RESULTS };
