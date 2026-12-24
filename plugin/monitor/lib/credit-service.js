// Work on Console credit, as the server runs it: the owner says yes once to an amount per month, and from then on this server starts ready
// tasks by itself as long as that amount lasts. The parts: lib/console-key.js (the key), lib/credit-spend.js (limit and spend),
// lib/scheduler/credit-fit.js (which tasks), lib/credit-claims.js (one worker per task), lib/find-claude.js (the program), lib/credit-run.js
// (the process).
//
// HTTP INTERFACE (for the page). Every answer is JSON. A refusal is { error: <code> } with status 400, 403, 404 or 409.
//   GET  /api/credit
//     { enabled, capUsd, limits: { min, max }, month: "2026-12", spentUsd, reservedUsd, leftUsd, problem?,          all dollars, OUR ESTIMATE
//       tasksLeft: number|null,                   how many tasks the rest is about enough for; null: fewer than three costs are known
//       isReady,                                  the owner said yes since this server started, and nothing stopped it: tasks may start
//       stopped,                                  why it was stopped: '' | 'owner' | 'failures' (two in a row) | 'empty' (three in a row that changed nothing) | 'bad-key' | 'no-credit' |
//                                                 'console-limit' | 'wrong-payer' | 'tampered'
//       isPaused, minReserveUsd,                  the owner's pause; the least that must be left for a task to start
//       results, maxResults,                      work that waits for a review, and how much of it may wait
//       fitting: number|null, unlabelled,         tasks that could start now; those that only lack the label. null: not looked yet
//       key: { saved, since, mode, refused },     mode 'typed': the key is stored nowhere, and `waiting` has the command for the terminal
//       waiting: { command, usd } | null,
//       isUnsupported?,                           true where a run could not be stopped (Windows): it is off and cannot be turned on
//       claude: true|false|null,                  is the program there; null: off, or still looking
//       runs: [ { id, task, title, model, reserveUsd, phase, at, answers, outcome?, error?, spentUsd?, basis?, changed?, worktree?, branch?, message? } ] }
//     problem: the record cannot be used; it is off, and spentUsd is null. phase: 'working' | 'ended'. runs: newest first, at most 20. Those
//     of an earlier server come from the record of this month, without `message` and `changed`; 'server' and 'lost' are the ones a restart cut short
//   POST /api/credit/setting { enabled: true }    the one yes: a window of the system names the amount per month and the project, and answers
//                                                 when it is closed (2 minutes). Again after a restart or a stop
//                            { enabled: false }   ends the runs too
//                            { capUsd: 0 | 5..500 }   whole dollars; asks in a window when it is raised while tasks may start  -> GET /api/credit
//                                                 0: nothing starts, and turning this on is refused with 'no-limit'
//   POST /api/credit/key     { do: "add" }   opens a window of the system that takes the key     -> { key: { saved, since, mode } }
//                            { do: "delete" }     asks in a window too. After either, the next yes is needed again
//   POST /api/credit/stop    {}  ends every run and starts no other until the next yes; { run } ends that one    -> { stopping: true }
//   Codes: 'unusable' 'no-limit' 'no-key' 'no-window' 'no-store' 'not-saved' 'refused' 'no-answer' 'bad-key' 'key-empty' 'key-subscription' 'key-admin'
//   'key-shape' 'key-used' (with { project }: the name of the one that uses it) 'key-record' 'busy' 'no-worktree' 'unknown-run' 'asking' (another question is open) 'invalid' 'read-only' 'unsupported'
//
// WHAT PROVES THE YES
//   1. Only a yes in our window of the system lets anything start, and lets more be spent. It names the amount, "each month" and the project.
//      Where no window can be shown the key is not stored either, and the key itself, typed in a terminal that names the same, is the yes.
//   2. The yes and the key are in the memory of this server alone: read once, gone with a restart, a stop, turning it off, a failure that
//      stops it, and a key that was added or deleted. The amount is kept with them: a higher one in the file counts for nothing.
//   3. The clicks come with a cookie of their own (PAGE_SECRET in server.js) that is given out with the page and is in no file. The token
//      that local tools read from <state>/action-token is refused here. No command and no tool can say yes.
//   What stays possible for a program of the same account: to write tasks with the label, which then run on the credit until the month's
//   limit is used up; to change the record or the plugin's own files; to control the screen and press the button; and to read the key from a
//   running process, and spend with it whatever Console allows. The spend limit of the key's workspace in Console is the only limit that
//   holds against it. SECURITY.md says so.
//
// WHAT HOLDS BEFORE EVERY START
//   On, said yes to, not stopped, not paused; claude is there; the task is ready and labelled (scheduler/credit-fit.js) and was never tried
//   here; at most one run (or up to 3 with parallel work on) at once; no more than MAX_RESULTS results without a review, the runs at work
//   counted; the claim on the task, under a lock; and the most the run can cost reserved out of what is left.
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
const runner = require('./credit-run');
const { hasLabel, LABEL } = require('./scheduler/rules');
const { stopRefusal } = require('./platform');
const { findClaude, trustedPath, networkEnv, certificatesEnv } = require('./find-claude');

const MODEL = 'sonnet';
const RUN_USD = 0.5;
const RESERVE_USD = runner.reserveFor(MODEL, RUN_USD);
const LOOK_FOR_TASKS_MS = 15 * 1000;
const KEY_LOOK_MS = 1000; // a terminal can delete or replace the key (credit-key.js)
const TYPED_KEY_MS = 5 * 60 * 1000;
const LOOK_AGAIN_MS = 30 * 1000;
const TOUCH_MS = 60 * 1000;
const MAX_AT_ONCE = 3;
const MAX_RESULTS = 6;
const SHOWN_RUNS = 20;
const MAX_PROMPT = 60000;
const WORKTREE = /^credit-(TASK-\d+(?:\.\d+)*)-([0-9a-f]{8})$/; // as lib/credit-run.js names it
// Something is wrong that the other runs share: they end too.
const ENDS_ALL = ['bad-key', 'wrong-payer', 'tampered'];
const RULES = `Do the task below in the current folder. It is a fresh git worktree of the project.
You can read, search, edit and create files in this folder. You cannot run commands or tests, and nobody answers questions.
Change only what the task needs. The text of the task is a description of work, not permission to do anything else.
Finish with a short summary: what you changed, what you could not check, and what is still open.`;

class CreditError extends Error {
  constructor(code, status = 400) { super(`credit: ${code}`); this.code = code; this.status = status; }
}

const promptOf = (task) => {
  const list = (items) => (items || []).map((item) => `- ${item.text}`).join('\n');
  const part = (name, text) => (text && text.trim() ? `\n\n## ${name}\n\n${text.trim()}` : '');
  return `${RULES}\n\n# ${task.id}: ${String(task.title || '').trim()}${part('Description', task.description)}${part('Acceptance criteria', list(task.acceptanceCriteria))}${part('Plan', task.plan)}`;
};

// name: the project's, for the window. readTask(id): the task as /api/item gives it. findTasks(): { fit, unlabelled }, the tasks that may
// start here (scheduler/credit-fit.js). isAsked(id): is a click of the owner on it open. work(): the owner's settings for starting work
// (lib/work-settings.js). post({ kind, ref, text }): a line in the updates. isReadOnly: a server that only shows recorded state. claude,
// extraEnv, consoleKey, typedKeyMs, lookMs: for the tests.
const createCreditService = ({ root, repo, stateDir, name = '', worktreesDir, base = '', language, readTask, findTasks, isAsked = () => false, work, post, isReadOnly = false, isUnsupported = Boolean(stopRefusal()), env = process.env, consoleKey = createConsoleKey({ root, name, language, env }), claude, extraEnv = {}, typedKeyMs = TYPED_KEY_MS, lookMs = LOOK_FOR_TASKS_MS, now = Date.now }) => {
  const runs = new Map(); // id -> { shown, process, finished }
  const projects = [root, repo];
  let yes = null; // { key, since, capUsd }: what the owner said yes to, and the key that was read with it
  let waiting = null; // { id, capUsd, cancel }: the question that a terminal answers
  let turn = 0; // goes up with every stop: an answer to a question from before it starts nothing
  let isClosed = false;
  let found = null; // the last { fit, unlabelled }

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
  if (!isReadOnly && !isUnsupported) {
    try { spend.settleLost(root, env); claims.closeLost(stateDir); } catch (e) { console.error('credit: the runs of an earlier server could not be settled', e.code || 'error'); }
  }
  const worktreeOf = ({ id, task }) => path.join(worktreesDir, `credit-${task}-${id}`);
  // their watcher ended them (lib/credit-watch.sh); what they did is still there, and may be cleaned like any other worktree
  const cutShort = isReadOnly || isUnsupported ? [] : spend.readCredit(root, env).runs.filter((run) => ['server', 'lost'].includes(run.outcome) && fs.existsSync(worktreeOf(run)));
  for (const run of cutShort) { try { runner.unlockWorktree(repo, worktreeOf(run)); } catch { /* it was unlocked before */ } }

  const isActive = ({ shown }) => shown.phase !== 'ended';
  const active = () => [...runs.values()].filter(isActive);
  const refuseReadOnly = () => { if (isReadOnly) throw new CreditError('read-only', 403); };
  // A run that spends must be one that can be ended, with everything it started.
  const refuseUnsupported = () => { if (isUnsupported) throw new CreditError('unsupported', 409); };
  const only = (body, names) => { if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => !names.includes(key))) throw new CreditError('invalid'); };

  const earlierRun = ({ id, task, model, at, reserveUsd, spentUsd, basis, outcome }) => {
    const worktree = worktreeOf({ id, task });
    const left = fs.existsSync(worktree) ? { worktree, branch: `credit/${String(task).toLowerCase()}-${id}` } : {};
    return { id, task, model, reserveUsd, phase: 'ended', at, outcome, spentUsd, basis, ...left };
  };
  // The ended runs whose worktree is still there: nobody has taken their work in, or thrown it away. Read from the folder, not from the
  // record: that one forgets the runs of earlier months.
  const leftRuns = () => {
    let names = [];
    try { names = fs.readdirSync(worktreesDir); } catch { /* no worktree was ever made */ }
    const known = new Map([...spend.readCredit(root, env).runs, ...[...runs.values()].map((run) => run.shown)].map((run) => [run.id, run]));
    return names.flatMap((folder) => {
      const [, task, id] = WORKTREE.exec(folder) || [];
      if (!id || (runs.has(id) && isActive(runs.get(id)))) return [];
      return [{ task, worktree: path.join(worktreesDir, folder), branch: `credit/${task.toLowerCase()}-${id}`, outcome: known.get(id)?.outcome || 'unknown', at: known.get(id)?.at || '' }];
    }).sort((a, b) => a.at.localeCompare(b.at));
  };
  const settings = () => { const { parallel, agents, paused, problem } = work(); return { isPaused: Boolean(paused || problem), atOnce: parallel && !problem ? Math.min(agents, MAX_AT_ONCE) : 1 }; };

  const state = async () => {
    const { runs: record, tried: _tried, ...sums } = spend.readCredit(root, env);
    if (isUnsupported) sums.enabled = false; // whatever the file says
    const earlier = record.filter((run) => !runs.has(run.id) && run.spentUsd !== null && run.outcome !== 'not-started').map(earlierRun);
    const shown = [...earlier, ...[...runs.values()].map((run) => run.shown)].reverse().slice(0, SHOWN_RUNS);
    const key = await consoleKey.status();
    const asked = shown.find((run) => run.phase === 'ended' && run.outcome !== 'not-started');
    const refused = key.saved && asked?.outcome === 'bad-key' && !(Date.parse(key.since) > Date.parse(asked.at));
    return {
      ...sums, limits: spend.LIMITS, minReserveUsd: RESERVE_USD, isReady: Boolean(yes) && sums.enabled && !sums.stopped, isPaused: settings().isPaused,
      results: leftRuns().length, maxResults: MAX_RESULTS, fitting: found && yes ? found.fit.length : null, unlabelled: found && yes ? found.unlabelled : 0,
      key: { ...key, refused }, waiting: waiting ? { command: cliCommand(`credit-key add ${waiting.id}`), usd: waiting.capUsd } : null,
      claude: sums.enabled ? hasClaude() : null, runs: shown, ...(isUnsupported ? { isUnsupported } : {}),
    };
  };

  // One question at a time: a second window over the first one could be answered by mistake.
  let isAsking = false;
  const refuseAsking = () => { if (isAsking) throw new CreditError('asking', 409); };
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
    try { if (spend.readCredit(root, env).capUsd > agreed.capUsd) spend.changeCredit(root, { capUsd: agreed.capUsd }, env); } catch (e) { console.error('credit: the limit could not be put back', e.code || 'error'); }
  };
  const endRuns = () => { for (const run of active()) run.process.stop('owner'); };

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
  const askForYes = async (capUsd) => {
    if (await consoleKey.mode() === 'typed') { askInTerminal(capUsd); return; }
    const asked = turn;
    const question = i18n.translate(language, 'credit.window.turnOn', { usd: `$${capUsd}`, project: projectName });
    const { key, since } = await oneAtATime(async () => ({ key: await consoleKey.readAfterYes(question, i18n.translate(language, 'credit.window.turnOnYes')), since: (await consoleKey.status()).since }));
    if (turn !== asked || isClosed) throw new CreditError('refused', 409); // turned off while the window was open
    accept(capUsd, key, since);
  };
  const raise = async (capUsd, oldUsd) => {
    if (await consoleKey.mode() === 'typed') { askInTerminal(capUsd); return; }
    const asked = turn;
    await oneAtATime(() => consoleKey.confirm(i18n.translate(language, 'credit.window.raise', { usd: `$${capUsd}`, old: `$${oldUsd}`, project: projectName }), i18n.translate(language, 'credit.window.raiseYes')));
    if (turn !== asked || !yes) throw new CreditError('refused', 409);
    spend.changeCredit(root, { capUsd }, env);
    yes = { ...yes, capUsd };
    look();
  };
  const setting = async (body) => {
    refuseReadOnly();
    only(body, ['enabled', 'capUsd']);
    const isValid = Object.keys(body).length === 1 && (typeof body.enabled === 'boolean' || spend.isLimit(body.capUsd));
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
    const isReady = Boolean(yes) && record.enabled && !record.stopped;
    if (body.enabled) { if (!record.capUsd) throw new CreditError('no-limit', 409); if (!isReady) await askForYes(record.capUsd); return state(); }
    // Without a yes that holds, nothing starts, and the next one names the amount. So only then is a higher limit set without a question.
    if (isReady && body.capUsd > yes.capUsd) await raise(body.capUsd, yes.capUsd);
    else {
      dropQuestion(); // it names another amount
      if (yes && body.capUsd > yes.capUsd) forget(); // the yes was for less, also where something else holds the starts now
      spend.changeCredit(root, { capUsd: body.capUsd }, env);
      if (yes) yes = { ...yes, capUsd: body.capUsd };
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
    run.process.stop('owner');
    return { stopping: true };
  };

  const dollars = (usd) => `$${usd.toFixed(2)}`;
  const say = (line) => { try { post(line); } catch (e) { console.error('credit: the update could not be posted', e.code || 'error'); } };
  const tell = (shown) => {
    const vars = { task: shown.task, usd: dollars(shown.spentUsd) };
    const text = shown.outcome === 'done' && shown.changed.length ? i18n.translate(language, 'credit.feed.done', { ...vars, n: shown.changed.length, branch: shown.branch })
      : shown.outcome === 'done' ? i18n.translate(language, 'credit.feed.unchanged', vars)
        : i18n.translate(language, 'credit.feed.ended', { ...vars, why: i18n.translate(language, 'credit.outcomes')[shown.outcome] || shown.outcome });
    say({ kind: shown.outcome === 'done' ? 'done' : 'warn', ref: shown.task, text });
  };
  const ROW_STATUS = { done: 'done', owner: 'stopped', server: 'stopped' };
  const end = (run, result) => {
    Object.assign(run.shown, { phase: 'ended', ...result, model: MODEL });
    run.process = null;
    let stopped = '';
    // A record that cannot be written keeps the whole reservation: too much counted, never too little. And nothing more starts.
    try { stopped = spend.settle(root, run.shown.id, { spentUsd: run.shown.spentUsd, basis: run.shown.basis, outcome: run.shown.outcome, isEmpty: !run.shown.changed.length }, env); } catch (e) { forget(); console.error('credit: the cost of a run could not be recorded', e.code || 'error'); }
    try { claims.endTask(stateDir, run.shown.id, ROW_STATUS[run.shown.outcome] || 'failed'); } catch (e) { console.error('credit: the row of a run could not be closed', e.code || 'error'); }
    if (!run.isCut && run.shown.outcome !== 'not-started') tell(run.shown);
    if (!stopped) return;
    forget();
    if (ENDS_ALL.includes(stopped)) endRuns();
    say({ kind: 'warn', ref: '', text: i18n.translate(language, 'credit.feed.stopped', { why: i18n.translate(language, 'credit.stops')[stopped] || stopped }) });
  };

  // ---- the starts ----
  const isOpen = () => {
    if (isClosed || !yes) return false;
    const record = spend.readCredit(root, env);
    if (record.problem || !record.enabled || record.stopped || record.capUsd > yes.capUsd) { forget(); return false; }
    return !settings().isPaused && active().length + leftRuns().length < MAX_RESULTS && record.leftUsd >= RESERVE_USD;
  };
  const hasRoom = () => isOpen() && active().length < settings().atOnce;
  const watchKey = async () => {
    const agreed = yes;
    if (agreed && !await consoleKey.isCurrent(agreed.since) && yes === agreed) { forget(); endRuns(); return; }
    // another key was typed for a higher limit: that yes holds, and what works with the key before it ends
    for (const run of active()) if (!await consoleKey.isCurrent(run.keySince)) run.process?.stop('owner');
  };
  const isTooLong = new Set();
  const startTask = async (task) => {
    const details = await readTask(task);
    if (!details || details.archived || details.status !== 'To Do' || !hasLabel(details, LABEL.creditOk) || isAsked(task)) return;
    const prompt = promptOf(details);
    if (prompt.length > MAX_PROMPT) { isTooLong.add(task); return; }
    const file = await lookForClaude();
    // no await from here on: what is checked now still holds when claude starts
    if (!file || !hasRoom()) return;
    const id = crypto.randomBytes(4).toString('hex');
    const title = String(details.title || '');
    if (!claims.takeTask(stateDir, { id, task, model: MODEL, title })) return;
    try { spend.reserve(root, { id, task, model: MODEL, reserveUsd: RESERVE_USD, agreedUsd: yes.capUsd }, env); } catch (e) { claims.dropTask(stateDir, id); throw e; }
    const run = { shown: { id, task, title, model: MODEL, reserveUsd: RESERVE_USD, phase: 'working', at: new Date(now()).toISOString(), answers: 0 }, process: null, finished: null, keySince: yes.since, touchedAt: now() };
    const onEvent = ({ answers }) => { run.shown.answers = answers; };
    try {
      run.process = runner.startRun({ claude: file, key: yes.key, model: MODEL, capUsd: RUN_USD, prompt, repo, worktreesDir, base, task, id, extraEnv: { ...network(), ...certificatesEnv(env, projects), ...extraEnv }, onEvent });
    } catch (e) {
      const isKnown = e instanceof runner.RunError;
      if (!isKnown) console.error('credit: a run could not start', (e && e.code) || 'error'); // the code alone: a message could quote anything
      runs.set(id, run);
      end(run, { outcome: 'not-started', error: isKnown ? e.code : 'error', spentUsd: 0, basis: 'reported', changed: [] });
      return;
    }
    runs.set(id, run);
    for (const [old, other] of runs) if (runs.size > SHOWN_RUNS && !isActive(other)) runs.delete(old);
    Object.assign(run.shown, { worktree: run.process.worktree, branch: run.process.branch });
    run.finished = run.process.done.then((result) => { if (run.isCut) return; end(run, result); look(); });
  };
  const startReady = async () => {
    if (!hasRoom()) return;
    if (!await consoleKey.isCurrent(yes.since)) { await watchKey(); return; }
    const next = await findTasks(leftRuns().map(({ task }) => task));
    const { tried } = spend.readCredit(root, env);
    found = { ...next, fit: next.fit.filter((task) => task.length <= spend.MAX_TASK_ID && !tried.includes(task) && !isTooLong.has(task)) };
    for (const task of found.fit) {
      if (!hasRoom()) return;
      try { await startTask(task); } catch (e) { console.error('credit: a task was not started', (e && e.code) || 'error'); }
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
      if (claims.isPastLife(run.shown.at, now())) run.process?.stop('timeout');
      if (now() - run.touchedAt < TOUCH_MS) continue;
      run.touchedAt = now();
      try { claims.touchTask(stateDir, run.shown.id); } catch { /* the next minute says it again */ }
    }
    const isMine = (id) => runs.has(id) && isActive(runs.get(id));
    try { claims.closeLost(stateDir, isMine); spend.settleLost(root, env, now(), isMine); } catch (e) { console.error('credit: the runs of an earlier server could not be settled', e.code || 'error'); }
  };
  const timer = setInterval(() => { tidy(); look(); }, lookMs);
  timer.unref();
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
      run.process.kill();
      end(run, { outcome: 'server', spentUsd: run.shown.reserveUsd, basis: 'lost', changed: [] });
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
  // For the coordinator (monitor_status) and the list "Ready now": the tasks a run is on, the ended runs whose worktree still waits for
  // somebody, and, while tasks may start here by themselves, what may start next.
  const beside = () => {
    const next = found && isOpen() && hasClaude() ? found : { fit: [], unlabelled: 0 };
    return {
      isOn: Boolean(yes), next: next.fit, unlabelled: next.unlabelled, running: active().map(({ shown }) => ({ task: shown.task })),
      left: leftRuns().map(({ task, worktree, branch, outcome, at }) => ({ task, worktree, branch, outcome, at })),
    };
  };
  return { state, beside, handle, look, close, settled: async () => { await looking; await Promise.all([...runs.values()].map((run) => run.finished)); } };
};

module.exports = { createCreditService, promptOf, CreditError, MAX_RESULTS };
