// Work on Console credit: whether it is on, the limit for each key, and what was spent. One file per project, outside the project like the
// gear's settings (lib/work-settings.js): <home>/credit/<sha256 of the project's real path>.json
//   { project, enabled, capUsd, source, ofTen, atOnce, stopped, failures, empties, tried: ["TASK-7"], runs: [{ id, task, model, at, pid, reserveUsd, spentUsd, basis, outcome,
//       endedAt, files, base, tip, fate, kind, round, of, verdict, why, answeredBy, status, key, isUnanswered, ceiling }], months: { "2026-12": 1.84 },
//     older,                  the months before the newest KEPT_MONTHS, as one sum. The sums by month only keep the file small: no limit looks at a month
//     costs: { runs, usd },   the runs of every month whose cost claude reported
//     keys: { "<tag>": { usd, since, last } },   the runs of each key that are no longer in the list, as one sum a key: since and last are
//                             the first and the last of them. At most KEPT_KEYS keys, the current one always among them
//     since }                  when the first run was recorded: with months and runs it gives what the project has spent in all
//   key: the tag of the key the run was reserved with: that of the yes, which lib/credit-service.js works out from the key itself
//   (lib/key-owners.js countTag); only a reservation that is given none takes keyNow below. The tag is a hash of the fingerprint that lib/key-owners.js keeps,
//   which is itself an HMAC with a salt of this computer: no part of the key is in this file, and the key cannot be worked out from it
//   One entry is one run, with its own reservation and cost. kind: 'build' (left out in records from 1.6.0 and before), 'review' or 'fix'; round: 0,
//   then 1 and 2 for the fixes and the reviews after them; of: the build that a review or a fix belongs to. answeredBy: the models that
//   answered, when another than `model` was among them. status: the HTTP status of an error; its words are in the state folder (lib/credit-service.js)
//   A run that the service cut off (lib/credit-wait.js WAITS) is followed by another of the same kind and round: so a 'build' can have `of` too.
//   So is one that used up its slice, its turns or its time (lib/credit-models.js SLICE_ENDS): the next slice. ceiling: on a build, what the whole
//   task may cost, worked out once when it was reserved (lib/credit-models.js taskCeilingOf)
//   endedAt, files (how many it changed), base (the commit it began from), tip and fate (lib/credit-fate.js) are there only when they are
//   known: runs from before 1.6 have none of them. One that is not what it should be is left out when the file is read; it never makes the
//   record unusable, and no sum looks at it
//
// INTERFACE
//   DEFAULTS, LIMITS         off, $10; the limit counts what was spent here with the project's current key, and never starts again by itself. 0 (nothing starts) or whole dollars from LIMITS.min to LIMITS.max (isLimit)
//   source, ofTen            where work starts and the share, as scheduler/credit-share.js has them. They permit nothing by themselves
//   atOnce                   how many runs at once, 1 to MAX_AT_ONCE (isAtOnce), 3 when nothing was chosen. isAtOnceBroken: the saved one cannot be used, so 1.
//                            It permits no money: every run still reserves the most it can cost
//   readCredit(root, env)    { enabled, capUsd, source, ofTen, atOnce, isAtOnceBroken, stopped, tried, spentUsd, allUsd, reservedUsd, leftUsd, tasksLeft, month, monthUsd, since, runs } and `problem` when the file cannot be used.
//                            It is off then: a record that cannot be read must not let a run pass the cap. Never throws. spentUsd: what was
//                            spent with the current key, since `since`, and reservedUsd every open reservation: both count against the limit.
//                            allUsd: everything ever spent here, with every key, to be shown. monthUsd: this month's part of allUsd, to be
//                            shown, never to decide. tasksLeft: how many
//                            tasks leftUsd is about enough for, from the average of the known costs; null with fewer than MIN_COSTS
//   changeCredit(root, { enabled, capUsd, source, ofTen, atOnce, stopped, yesAt }, env)   applies any of them together and returns readCredit(). stopped: why nothing
//                            starts although it is on ('' = nothing holds it); clearing it also forgets the failures counted so far
//   reserve(root, { id, task, model, reserveUsd, agreedUsd, key, capUsd, ceilingUsd, ceilingOf, kind, round, of, taskUsd }, env)   takes the most that a run can cost out of what is left, BEFORE it starts,
//                            and marks the task as tried: each task runs once by itself. agreedUsd: the limit the owner said yes to; a
//                            higher one in the file counts for nothing. key: { tag, since } of the key the owner said yes with, or null
//                            for none (lib/credit-service.js works it out from the key itself when the yes is given): the run is counted
//                            and tagged with it, and refused with 'key' where keyNow() says another. Left out, keyNow() is used. A review or a fix (of: the id of the build) is taken only right after
//                            the run it follows, for the same task, at most MAX_FIXES fixes, at most MAX_WAITS tries again after the service cut a run off, one after an answer was too long,
//                            at most MAX_SLICES slices of a build or of a fix and two of a review, and while what the task has cost (the record's sum
//                            or taskUsd, the higher; what runs that the service cut off cost counts against the limit alone) and this run's capUsd fit under
//                            the task's ceiling. A build: ceilingOf(what is left) where it is given, else ceilingUsd, kept on the run. A run that follows: the
//                            build's, else ceilingUsd. Gives { ceiling }
//   settle(root, id, { spentUsd, basis, outcome, isEmpty, files, verdict, why, answeredBy, more, isRed, isUnanswered, isBeside }, env)  puts what it did cost in the place of the reservation. Two failures in a
//                            row, three runs in a row that changed nothing (isEmpty), or one end that the next run would only repeat
//                            (STOPS_AT_ONCE), set `stopped`. Returns that reason when it is new. more: another run on the task is to follow, so a
//                            good end does not start the count of failures again yet. isRed: the last review still asks for changes, a failure.
//                            isUnanswered: the key was refused before any answer, so the task may come again. isBeside: ended with what ended another
//                            run (a refused key, a wrong payer, a changed git link): no failure of its own, and it stops nothing more.
//                            A review that came to no answer (its cap, the time, an error, one that cannot be read) leaves that count as it was. It ends
//                            its task, and every task runs once, so such reviews spend no more than the limit either
//                            A run that ended because an answer was too long ('too-long') is followed once by the same run, and is no
//                            failure while that one is to follow (more). The second is a failure like any other
//                            A run that used up its slice, its turns or its time (SLICE_ENDS) is no failure: what it wrote is kept. 'stuck', a task whose last
//                            slices showed nothing new (lib/credit-service.js), is one
//                            A run that the service cut off (WAITS) is no failure and leaves every count as it was. isFreed: it did nothing, so
//                            its task may begin anew, also after a restart: the mark that it was tried goes
//   reopenTask(root, task, env)  it may begin by itself once more: its only try met a key that Console refused
//   closeTask(root, task, env)   the task is not to begin again by itself after all
//   note(root, id, { base, tip, fate, files, endedBy }, env)   what became known of a run later. Writes only what is new
//   settleLost(root, env, now, isMine)   the reservations no run is behind any more are counted in full, because nobody knows what those runs
//                            cost: their server is gone, it is this one and isMine(id) says no, or they are older than a run can be
//   keepTasks(root, isKept, env)   for the service that runs the tasks (lib/credit-service.js): while isKept(id of the build) says yes, no run of that
//                            task becomes a sum, however many others end and whatever month it is. A task with a run at work is kept without
//                            it. Gives the function that ends this
//   keepOwn(root, onForeign, env)   for the credit host (credit-host.js), the only rightful writer while it lives. From here on this process knows the state
//                            of the file after each write of its own, and what another program did to it (a touch is enough) makes the record
//                            unusable here for good and calls onForeign once. Gives check(), for between two reads. The time a file last
//                            changed cannot be set back by the account, and another file in its place has another number, so nobody can put it back.
//                            Where that time is coarse, a write in place in the same tick as ours keeps it: so what a read finds is also compared
//                            with the words this process wrote
//   keyNow(root, env)        { tag, since } of the key the project uses now, or null (see THE LIMIT below)
//   tagOf(print)             the tag of a fingerprint, as keyNow gives it. lib/key-owners.js countTag() gives the one of a key that is in memory
//   SpendError               .code: 'off' | 'stopped' | 'tried' | 'cap' | 'ceiling' | 'chain' (it follows no run that it could follow) | 'unusable' |
//                            'key' (the note of the keys names another key than the one the owner said yes with)
//
// Every figure is OUR ESTIMATE (tokens x list price). The bill is in Console, and so is the only limit that Anthropic enforces: the
// spend limit of the workspace the key belongs to. This file stops mistakes, not a program of this account that sets out to change it.
//   basis: 'reported' (claude's own sum), 'highest' (a run cut short: what arrived and one more answer), 'lost' (the whole reservation)
// THE LIMIT IS A TOTAL FOR EACH KEY. Each Console key belongs to its project and is counted on its own: a new key starts a fresh count, and
// what earlier keys spent stays in the record (allUsd, the runs) but no longer counts. The same key deleted and added again is told apart by
// its tag, so its count goes on where it was. Neither the date, a restart nor a setting gives room: only a higher limit or another key.
// Where the project has no key, or the note of it cannot be read, everything counts, as before keys were told apart.
// The note of the keys is no boundary: a program of this account can change it. So the tag that a run counts with is not read from it but worked
// out from the key itself when the owner says yes (lib/credit-service.js), and a note that names another key ends that yes. Deleting the note
// makes a new salt, and so a new tag for the same key: a fresh count, but only after a new yes, which names the amount.
// At most KEPT_KEYS keys keep a sum of their folded runs: one that comes back after more than that many others starts with what is still in
// the list of runs alone.
// A run from before runs had a tag counts for the current key when it began after that key was added (keyNow().since); the sums of months
// from before then count for no key.
// A record from 1.6.0, where the number was meant for a month, is read as it is, with the same number as a total.
// A month is a calendar month in UTC. A run belongs to the month it started in.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pidAlive } = require('./pid-alive');
const { isPastLife } = require('./credit-claims');
const { withFileLock } = require('./file-lock');
const { SOURCES, SHARES } = require('./scheduler/credit-share');
const { VERDICTS } = require('./credit-review');
const { SLICE_ENDS, MAX_SLICES } = require('./credit-models');
const { WAITS, MAX_WAITS } = require('./credit-wait');
const { homeOf, readOwn, writeOwn } = require('./session-binding');
const files = require('./platform/files');

const LIMITS = Object.freeze({ min: 5, max: 10000 });
// min: one run of Sonnet sets aside $1.46, so a limit of a few dollars would be used up at once. max: the limit is a total that only grows, so
// at its end the work would stop for good: 20 months of the $500 a month that 1.6.0 allowed. The window of the system names the amount, which is
// what catches a digit too many.
const isLimit = (value) => value === 0 || (Number.isInteger(value) && value >= LIMITS.min && value <= LIMITS.max);
const DEFAULTS = Object.freeze({ enabled: false, capUsd: 10, source: 'credit', ofTen: 3, atOnce: 3, stopped: '' });
const MAX_AT_ONCE = 5;
const isAtOnce = (value) => Number.isInteger(value) && value >= 1 && value <= MAX_AT_ONCE;
const MIN_COSTS = 3;
const MAX_TASKS_LEFT = 9999;
const KEPT_MONTHS = 24; // one by one; older ones are folded into `older`, so that the record does not grow with the years
const KEPT_RUNS = 60; // older ended runs of a busy month are kept as a sum
const MAX_BYTES = 64 * 1024; // the largest file readOwn takes (lib/session-binding.js); store() makes sums until the record fits
const CUT_TRIED = 100;
const SHOWN_RUNS = 20; // of an earlier month: the page still lists them
const KEPT_KEYS = 24;
const KEPT_TRIED = 1500;
const MAX_TASK_ID = 20;
const MAX_FAILURES = 2;
const MAX_EMPTIES = 3;
const MAX_FIXES = 2;
const KINDS = ['build', 'review', 'fix'];
// The next run would end the same way, or something is wrong that somebody has to look at.
const STOPS_AT_ONCE = ['bad-key', 'org-key', 'no-credit', 'console-limit', 'wrong-payer', 'tampered'];
const STOP_REASONS = ['', 'owner', 'failures', 'empty', ...STOPS_AT_ONCE];
const FATES = ['merged', 'removed', 'reviewed'];
const COMMIT = /^[0-9a-f]{40,64}$/;
const KEY_TAG = /^[0-9a-f]{32}$/;
const PRINT = /^[0-9a-f]{64}$/;
const SAYS_NOTHING = ['owner', 'server', 'lost', 'debugger', 'key-changed', ...WAITS, ...SLICE_ENDS]; // ended from outside, or at its slice: no failure of the run, and no success either
const MAX_REVIEW_SLICES = 2;

class SpendError extends Error {
  constructor(code, detail = '') { super(`credit: ${code}${detail ? ` (${detail})` : ''}`); this.code = code; }
}

const realPath = (dir) => { try { return fs.realpathSync.native(dir); } catch { return path.resolve(dir); } };
// What a project is called in our own folder: its record here, and its key (lib/key-owners.js).
const projectIdOf = (root) => crypto.createHash('sha256').update(realPath(root)).digest('hex').slice(0, 32);
const creditFile = (root, env = process.env) => path.join(homeOf({ ...env, CLAUDE_PROJECT_DIR: root }), 'credit', `${projectIdOf(root)}.json`);
const monthOf = (at) => new Date(at).toISOString().slice(0, 7);
const isTime = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value));
// The key this project uses now, as lib/key-owners.js notes it beside this record: { tag, since }, or null when it has none or that cannot be
// told. Only the fingerprint there is read, and only a hash of it leaves this function: never the key, which this file never sees.
const tagOf = (print) => crypto.createHash('sha256').update(`agentdesk credit count\n${print}`).digest('hex').slice(0, 32);
const keyNow = (root, env = process.env) => {
  try {
    const found = readOwn(path.join(path.dirname(creditFile(root, env)), 'key-owners.json'));
    const held = found?.projects?.[projectIdOf(root)]?.held;
    return held && typeof held.print === 'string' && PRINT.test(held.print) && isTime(held.since) ? { tag: tagOf(held.print), since: new Date(held.since).toISOString() } : null;
  } catch { return null; }
};
const isAmount = (value) => Number.isFinite(value) && value >= 0;
const cents = (usd) => Math.round(usd * 1e6) / 1e6; // sums of floats, kept to a millionth of a dollar
const isRun = (run) => Boolean(run) && typeof run === 'object' && typeof run.id === 'string' && !Number.isNaN(Date.parse(run.at)) && isAmount(run.reserveUsd) && (run.spentUsd === null || isAmount(run.spentUsd));
const isKnown = {
  endedAt: (value, run) => typeof value === 'string' && Date.parse(value) >= Date.parse(run.at),
  files: (value) => Number.isInteger(value) && value >= 0,
  base: (value) => typeof value === 'string' && COMMIT.test(value),
  tip: (value) => typeof value === 'string' && COMMIT.test(value),
  fate: (value) => FATES.includes(value),
  isUnanswered: (value) => value === true, // the key was refused and no answer of the model came
  endedBy: (value) => STOPS_AT_ONCE.includes(value),
  kind: (value) => KINDS.includes(value),
  round: (value) => Number.isInteger(value) && value >= 0 && value <= MAX_FIXES,
  of: (value) => typeof value === 'string' && value !== '' && value.length <= MAX_TASK_ID,
  verdict: (value) => VERDICTS.includes(value),
  why: (value) => ['said', 'run', 'unreadable', 'model'].includes(value),
  status: (value) => Number.isInteger(value) && value >= 100 && value <= 599,
  answeredBy: (value) => Array.isArray(value) && value.length <= 4 && value.every((id) => typeof id === 'string' && /^[\w.[\]-]{1,80}$/.test(id)),
  key: (value) => typeof value === 'string' && KEY_TAG.test(value),
  ceiling: (value) => isAmount(value) && value > 0,
};
const isKeySum = (sum) => Boolean(sum) && typeof sum === 'object' && isAmount(sum.usd) && isTime(sum.since) && isTime(sum.last);
const isKeySums = (keys) => Boolean(keys) && typeof keys === 'object' && !Array.isArray(keys) && Object.entries(keys).every(([tag, sum]) => KEY_TAG.test(tag) && isKeySum(sum));
const kindOf = (run) => run.kind || 'build';
const withoutBroken = (run) => Object.fromEntries(Object.entries(run).filter(([name, value]) => !Object.hasOwn(isKnown, name) || isKnown[name](value, run)));
const hasKnownCost = ({ basis, spentUsd }) => basis === 'reported' && spentUsd > 0; // a run that never reached the model says nothing of what a task costs
// A record from before `since` was written: its oldest run, else the first day of its oldest month.
const firstOf = ({ since, runs, months }) => (typeof since === 'string' && !Number.isNaN(Date.parse(since)) ? since
  : [...runs.map((run) => run.at), ...Object.keys(months).map((month) => `${month}-01T00:00:00.000Z`)].sort()[0] || '');
// What a task costs: its reviews and fixes, and the tries that the service cut off, add to the cost of its build.
const isWholeBuild = (run) => kindOf(run) === 'build' && !['too-long', ...WAITS].includes(run.outcome);
const addCosts = (runs, costs = { runs: 0, usd: 0 }) => runs.filter(hasKnownCost).reduce((sum, run) => ({ runs: sum.runs + (isWholeBuild(run) ? 1 : 0), usd: cents(sum.usd + run.spentUsd) }), costs);

let own = null; // { file, mark, hash, isForeign, onForeign }
const stateOf = ({ dev, ino, ctimeNs, size }) => [dev, ino, ctimeNs, size].join(' ');
const hashOf = (text) => crypto.createHash('sha256').update(text).digest('hex');
const refuseForeign = (isChanged = false) => {
  let now = 'none';
  try { now = stateOf(fs.lstatSync(own.file, { bigint: true })); } catch { /* it is gone, or hidden */ }
  if ((isChanged || now !== own.mark) && !own.isForeign) { own.isForeign = true; own.onForeign(); }
  if (own.isForeign) throw new SpendError('unusable', 'another program changed it');
};
// Right after our write: what is there now has to be what we wrote, or somebody was faster.
const markOwn = (text) => {
  const fd = fs.openSync(own.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try { const mark = stateOf(fs.fstatSync(fd, { bigint: true })); own.mark = fs.readFileSync(fd, 'utf8') === text ? mark : 'none of ours'; own.hash = hashOf(text); } finally { fs.closeSync(fd); }
  refuseForeign();
};
const isKeptHere = (file) => own?.file === file && own.mark !== '';

const load = (root, env) => {
  const file = creditFile(root, env);
  const found = readOwn(file);
  // After the read: the same now as after our write, so the same in between. And the words that were read are the ones written: where the time of
  // change is coarse (Linux before 6.13 counts it in ticks of some milliseconds), a write of the same size in the same tick as ours keeps the mark
  if (isKeptHere(file)) refuseForeign(!found || hashOf(`${JSON.stringify(found, null, 2)}\n`) !== own.hash);
  if (!found) {
    // readOwn takes a file that a sandbox hides for no file; a hidden record must not read as "nothing spent"
    try { fs.lstatSync(file); } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw new SpendError('unusable', 'it cannot be seen from here'); }
    return { ...DEFAULTS, failures: 0, empties: 0, tried: [], runs: [], months: {}, older: 0, keys: {}, costs: addCosts([]) };
  }
  const value = { empties: 0, source: DEFAULTS.source, ofTen: DEFAULTS.ofTen, older: 0, keys: {}, ...found }; // a record from before these were there. A field that is not known here counts for nothing and is not written again
  const isGood = value.project === realPath(root) && typeof value.enabled === 'boolean' && isLimit(value.capUsd) && SOURCES.includes(value.source) && SHARES.includes(value.ofTen)
    && STOP_REASONS.includes(value.stopped) && Number.isInteger(value.failures) && value.failures >= 0 && Number.isInteger(value.empties) && value.empties >= 0 && Array.isArray(value.tried) && value.tried.every((task) => typeof task === 'string')
    && Array.isArray(value.runs) && value.runs.every(isRun) && value.months && typeof value.months === 'object' && Object.values(value.months).every(isAmount) && isAmount(value.older) && isKeySums(value.keys)
    && (value.yesAt === undefined || typeof value.yesAt === 'string')
    && (value.costs === undefined || (value.costs && Number.isInteger(value.costs.runs) && value.costs.runs >= 0 && isAmount(value.costs.usd)));
  if (!isGood) throw new SpendError('unusable', 'it holds something else than this record');
  // One that cannot be used is the careful 1, and stays noted as such until the owner chooses again: null in the file.
  const isAtOnceBroken = found.atOnce !== undefined && !isAtOnce(found.atOnce);
  return { ...value, atOnce: isAtOnceBroken ? 1 : found.atOnce ?? DEFAULTS.atOnce, isAtOnceBroken, runs: value.runs.map(withoutBroken), costs: value.costs || addCosts(value.runs), since: firstOf(value) };
};
// The tasks that a service of this process still runs, by the id of their build: their runs stay in the list however many others end meanwhile.
const keepers = new Map(); // the record's file -> the questions of its services
const isKeptTask = (file, id) => [...(keepers.get(file) || [])].some((isKept) => { try { return Boolean(isKept(id)); } catch { return false; } });
const keepTasks = (root, isKept, env = process.env) => {
  const file = creditFile(root, env);
  if (!keepers.has(file)) keepers.set(file, new Set());
  keepers.get(file).add(isKept);
  return () => { keepers.get(file)?.delete(isKept); if (!keepers.get(file)?.size) keepers.delete(file); };
};
const store = (root, env, record, now, key = keyNow(root, env)) => {
  const month = monthOf(now);
  const runs = [...record.runs];
  // a run counts in one place alone: while it is in the list, or as part of its month's sum, and of its key's sum too
  // A task's runs go together or not at all: the run that follows needs the build and all between (isNext, the build's ceiling), and the page adds
  // them up from the build on. So none of them goes while one of them is at work, nor while the service that runs the task says that it is not
  // over (keepTasks). They take the places of ended tasks, so the list is no longer for them, and the file stays small enough to read.
  const chainOf = (run) => run.of || run.id;
  const file = creditFile(root, env);
  const live = new Set(runs.filter((run) => run.spentUsd === null).map(chainOf));
  for (const id of new Set(runs.map(chainOf))) if (!live.has(id) && isKeptTask(file, id)) live.add(id);
  const places = (run) => (monthOf(run.at) === month ? KEPT_RUNS : SHOWN_RUNS);
  const old = new Set(); // by their place in the list
  let after = runs.filter((run) => live.has(chainOf(run))).length;
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    if (live.has(chainOf(runs[index]))) continue;
    if (after >= places(runs[index])) old.add(index);
    after += 1;
  }
  const builds = new Set(runs.filter((run, index) => !old.has(index)).map((run) => run.id));
  runs.forEach((run, index) => { if (run.of && !live.has(run.of) && !builds.has(run.of)) old.add(index); }); // its build goes, or went before
  // a run from before runs had tags counts for the key that was here when it began (sumsOf), and goes on counting for it
  const tagOfRun = (run) => run.key || (key && Date.parse(run.at) >= Date.parse(key.since) ? key.tag : '');
  // what is written, with the runs of `old` as sums
  const written = (tried) => {
    const months = { ...record.months };
    const keys = { ...record.keys };
    for (const run of runs.filter((one, index) => old.has(index))) {
      months[monthOf(run.at)] = cents((months[monthOf(run.at)] || 0) + run.spentUsd);
      const tag = tagOfRun(run);
      if (!tag) continue;
      const sum = keys[tag];
      keys[tag] = { usd: cents((sum?.usd || 0) + run.spentUsd), since: sum && sum.since < run.at ? sum.since : run.at, last: sum && sum.last > run.at ? sum.last : run.at };
    }
    // the keys last used longest ago go first, never the current one: its count would start again
    const keptKeys = Object.fromEntries(Object.entries(keys).sort(([, a], [, b]) => (a.last < b.last ? 1 : -1)).filter(([tag], index) => index < KEPT_KEYS || tag === key?.tag));
    const newestFirst = Object.entries(months).sort(([a], [b]) => (a < b ? 1 : -1));
    // never the month it is now, whatever stands after it (a clock once far ahead): folded, monthUsd would be too low
    const isKept = ([key], index) => index < KEPT_MONTHS || key === month;
    const kept = Object.fromEntries(newestFirst.filter(isKept));
    const older = cents(newestFirst.filter((entry, index) => !isKept(entry, index)).reduce((sum, [, usd]) => sum + usd, record.older));
    return { project: realPath(root), enabled: record.enabled, capUsd: record.capUsd, source: record.source, ofTen: record.ofTen, atOnce: record.isAtOnceBroken ? null : record.atOnce, stopped: record.stopped, failures: record.failures, empties: record.empties, ...(record.yesAt && { yesAt: record.yesAt }), tried, runs: runs.filter((run, index) => !old.has(index)), months: kept, older, keys: keptKeys, costs: record.costs, since: record.since || firstOf({ runs, months: kept }) };
  };
  // A file over MAX_BYTES could not be read again, and the work would be off for good. So more ended tasks become sums, the oldest first and
  // those whose work nobody waits to look at before the others; no sum of money is lost. Only then do the oldest tried tasks go.
  const isDealtWith = (id) => runs.every((run) => chainOf(run) !== id || run.fate || !run.files);
  let tried = record.tried.slice(-KEPT_TRIED);
  let value = written(tried);
  while (Buffer.byteLength(`${JSON.stringify(value, null, 2)}\n`) > MAX_BYTES) { // as writeOwn writes it
    const rest = runs.filter((run, index) => !old.has(index) && !live.has(chainOf(run))).map(chainOf);
    const next = rest.find(isDealtWith) ?? rest[0];
    if (next !== undefined) runs.forEach((run, index) => { if (chainOf(run) === next) old.add(index); });
    else if (tried.length) tried = tried.slice(CUT_TRIED);
    else break;
    value = written(tried);
  }
  const text = writeOwn(creditFile(root, env), value);
  if (own?.file === creditFile(root, env)) markOwn(text);
};
const sumsOf = (record, now, key) => {
  const month = monthOf(now);
  // all that was spent here: the older months, every month's sum and every run still in the list, each run in one of the three
  const allUsd = cents([record.older, ...Object.values(record.months), ...record.runs.map((run) => run.spentUsd ?? 0)].reduce((sum, usd) => sum + usd, 0));
  // what counts against the limit: the current key's runs, in the list and folded into its sum
  const counts = (run) => (run.key ? run.key === key.tag : Date.parse(run.at) >= Date.parse(key.since));
  const counted = key ? record.runs.filter(counts) : [];
  const folded = key ? record.keys[key.tag] : null;
  const spentUsd = key ? cents(counted.reduce((sum, run) => sum + (run.spentUsd ?? 0), folded?.usd || 0)) : allUsd;
  const since = key ? [folded?.since, ...counted.map((run) => run.at)].filter(Boolean).sort()[0] || key.since : record.since || firstOf(record);
  const reservedUsd = cents(record.runs.reduce((sum, run) => sum + (run.spentUsd === null ? run.reserveUsd : 0), 0));
  const leftUsd = Math.max(0, cents(record.capUsd - spentUsd - reservedUsd));
  const { costs } = record;
  const tasks = costs.runs >= MIN_COSTS ? Math.floor(cents((leftUsd * costs.runs) / costs.usd)) : NaN; // costs.usd can be 0 in a file changed by hand
  const monthUsd = cents(record.runs.filter((run) => monthOf(run.at) === month).reduce((sum, run) => sum + (run.spentUsd ?? 0), record.months[month] || 0));
  return { since, month, monthUsd, spentUsd, allUsd, reservedUsd, leftUsd, tasksLeft: Number.isFinite(tasks) ? Math.min(tasks, MAX_TASKS_LEFT) : null };
};

// Reads, changes and writes under one lock: two runs that start together cannot both take the last dollars.
const change = (root, env, now, work) => {
  const file = creditFile(root, env);
  if (files.isWindows) { try { files.privateFolder(path.dirname(file)); } catch (e) { throw new SpendError('unusable', e.message); } }
  else fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  return withFileLock(`${file}.lock`, () => {
    let record;
    try { record = load(root, env); } catch (e) { throw e instanceof SpendError ? e : new SpendError('unusable', e.message); }
    const key = keyNow(root, env);
    const next = work(record, key);
    if (next) store(root, env, next, now, key);
  }, { what: file });
};

const keepOwn = (root, onForeign, env = process.env) => {
  own = { file: creditFile(root, env), mark: '', isForeign: false, onForeign };
  try { change(root, env, Date.now(), (record) => record); } catch (e) { own = null; throw e; }
  return { check: () => { try { refuseForeign(); return true; } catch { return false; } } };
};

const readCredit = (root, env = process.env, now = Date.now()) => {
  try {
    const record = load(root, env);
    return { enabled: record.enabled, capUsd: record.capUsd, source: record.source, ofTen: record.ofTen, atOnce: record.atOnce, isAtOnceBroken: Boolean(record.isAtOnceBroken), stopped: record.stopped, yesAt: record.yesAt || '', tried: record.tried, ...sumsOf(record, now, keyNow(root, env)), runs: record.runs };
  } catch (e) { return { ...DEFAULTS, tried: [], month: monthOf(now), monthUsd: null, spentUsd: null, allUsd: null, reservedUsd: null, leftUsd: 0, tasksLeft: null, since: '', runs: [], problem: e.message }; }
};

const changeCredit = (root, setting, env = process.env, now = Date.now()) => {
  const ALLOWED = { enabled: (value) => typeof value === 'boolean', capUsd: isLimit, source: (value) => SOURCES.includes(value), ofTen: (value) => SHARES.includes(value), atOnce: isAtOnce, stopped: (value) => STOP_REASONS.includes(value), yesAt: (value) => typeof value === 'string' };
  const names = Object.keys(setting);
  if (!names.length || !names.every((name) => Object.hasOwn(ALLOWED, name) && ALLOWED[name](setting[name]))) throw new TypeError('not a setting of the credit');
  const isFresh = setting.stopped === '';
  change(root, env, now, (record) => (names.every((name) => record[name] === setting[name]) && !(names.includes('atOnce') && record.isAtOnceBroken) && !(isFresh && (record.failures || record.empties)) ? null : { ...record, ...setting, ...(names.includes('atOnce') && { isAtOnceBroken: false }), ...(isFresh ? { failures: 0, empties: 0 } : {}) }));
  return readCredit(root, env, now);
};

// A forged record or a restart must not start rounds without end: only the run that comes next after the last one is taken.
const isNext = (runs, { task, kind, round }) => {
  const last = runs.at(-1);
  if (!last || kindOf(runs[0]) !== 'build' || runs[0].of || runs.some((run) => run.task !== task) || last.spentUsd === null) return false;
  const at = last.round || 0;
  const cutOff = runs.filter((run) => WAITS.includes(run.outcome)).length;
  if (WAITS.includes(last.outcome)) return kind === kindOf(last) && round === at && cutOff <= MAX_WAITS;
  if (last.outcome === 'too-long') return kind === kindOf(last) && round === at && runs.filter((run) => run.outcome === 'too-long').length === 1;
  // the next slice of the same run: a review gets one more to give its verdict
  const isSameStep = (run) => kindOf(run) === kind && (run.round || 0) === round;
  if (SLICE_ENDS.includes(last.outcome)) return kind === kindOf(last) && round === at && runs.filter((run) => isSameStep(run) && SLICE_ENDS.includes(run.outcome)).length < (kind === 'review' ? MAX_REVIEW_SLICES : MAX_SLICES);
  if (last.outcome !== 'done' || kind === 'build') return false;
  return kind === 'review' ? kindOf(last) !== 'review' && round === at : kindOf(last) === 'review' && last.verdict === 'changes' && round === at + 1 && round <= MAX_FIXES;
};
const withTask = (tried, task) => (tried.includes(task) ? tried : [...tried, task]);
const sameTag = (a, b) => (a?.tag ?? null) === (b?.tag ?? null);
const reserve = (root, { id, task, model, reserveUsd, agreedUsd, key: agreedKey, capUsd = 0, ceilingUsd = Infinity, ceilingOf = null, kind = 'build', round = 0, of = '', taskUsd = 0 }, env = process.env, now = Date.now()) => {
  if (!isAmount(reserveUsd) || reserveUsd === 0 || !isAmount(agreedUsd)) throw new TypeError('a reservation needs an amount');
  if (!KINDS.includes(kind) || (kind !== 'build' && !of)) throw new TypeError('a reservation needs its kind');
  if (typeof task !== 'string' || !task || task.length > MAX_TASK_ID) throw new TypeError('a reservation needs a task');
  let ceiling = Infinity;
  change(root, env, now, (record, keyHere) => {
    if (agreedKey !== undefined && !sameTag(agreedKey, keyHere)) throw new SpendError('key');
    const key = agreedKey === undefined ? keyHere : agreedKey;
    if (!record.enabled) throw new SpendError('off');
    if (record.stopped) throw new SpendError('stopped');
    const before = of ? record.runs.filter((run) => run.id === of || run.of === of) : [];
    if (of ? !isNext(before, { task, kind, round }) : record.tried.includes(task)) throw new SpendError(of ? 'chain' : 'tried');
    const { leftUsd } = sumsOf({ ...record, capUsd: Math.min(record.capUsd, agreedUsd) }, now, key);
    const found = of ? before.find((run) => run.id === of)?.ceiling : typeof ceilingOf === 'function' ? ceilingOf(leftUsd) : undefined;
    ceiling = isAmount(found) && found > 0 ? found : ceilingUsd;
    const taskSoFar = Math.max(taskUsd, before.filter((run) => !WAITS.includes(run.outcome)).reduce((sum, run) => sum + run.spentUsd, 0));
    if (cents(taskSoFar + capUsd) > ceiling) throw new SpendError('ceiling');
    if (leftUsd < reserveUsd) throw new SpendError('cap');
    return { ...record, tried: withTask(record.tried, task), runs: [...record.runs, { id, task, model, at: new Date(now).toISOString(), pid: process.pid, reserveUsd: cents(reserveUsd), spentUsd: null, basis: '', outcome: '', kind, ...(of && { round, of }), ...(key && { key: key.tag }), ...(!of && Number.isFinite(ceiling) && { ceiling: cents(ceiling) }) }] };
  });
  return { ceiling };
};

const settle = (root, id, { spentUsd, basis, outcome, isEmpty = false, files = null, verdict = '', why = '', answeredBy = [], status = null, more = false, isRed = false, isFreed = false, isUnanswered = false, isBeside = false }, env = process.env, now = Date.now()) => {
  if (!isAmount(spentUsd)) throw new TypeError('a run needs what it cost');
  let isNew = '';
  change(root, env, now, (record) => {
    const isOpen = record.runs.some((run) => run.id === id && run.spentUsd === null);
    if (!isOpen) return null;
    const { task, ...ended } = record.runs.find((run) => run.id === id);
    const kind = kindOf(ended);
    // a review that did not come to an answer says nothing of the work
    const isUnfinishedReview = kind === 'review' && (outcome !== 'done' || why === 'unreadable');
    const saysNothing = SAYS_NOTHING.includes(outcome) || (outcome === 'too-long' && more) || isUnfinishedReview || isBeside;
    const isFailure = isRed || (outcome !== 'done' && !saysNothing);
    const failures = isFailure ? record.failures + 1 : outcome === 'done' && !more && !saysNothing ? 0 : record.failures;
    const isBuild = kind === 'build';
    const empties = outcome === 'done' && isEmpty ? record.empties + 1 : saysNothing || !isBuild ? record.empties : 0;
    // a run beside the one that stopped the work stops nothing more: the owner may have said yes again while it ended
    const reason = !isBeside && STOPS_AT_ONCE.includes(outcome) ? outcome : failures >= MAX_FAILURES ? 'failures' : empties >= MAX_EMPTIES ? 'empty' : '';
    if (reason && !record.stopped) isNew = reason;
    return { ...record, failures, empties, stopped: record.stopped || reason, tried: isFreed && WAITS.includes(outcome) ? record.tried.filter((one) => one !== task) : record.tried, costs: addCosts([{ basis, spentUsd: cents(spentUsd), kind, outcome }], record.costs), runs: record.runs.map((run) => (run.id === id ? { ...run, spentUsd: cents(spentUsd), basis, outcome, endedAt: new Date(now).toISOString(), ...(files === null ? {} : { files }), ...(verdict && { verdict }), ...(why && { why }), ...(answeredBy.length && { answeredBy }), ...(status !== null && { status }), ...(isUnanswered && { isUnanswered }) } : run)) };
  });
  return isNew;
};

// The mark that the task was tried goes: it may begin by itself once more.
const reopenTask = (root, task, env = process.env, now = Date.now()) => change(root, env, now, (record) => (record.tried.includes(task) ? { ...record, tried: record.tried.filter((one) => one !== task) } : null));

const closeTask = (root, task, env = process.env, now = Date.now()) => change(root, env, now, (record) => (record.tried.includes(task) ? null : { ...record, tried: withTask(record.tried, task) }));

const note = (root, id, facts, env = process.env, now = Date.now()) => {
  const names = Object.keys(facts);
  if (!names.length || !names.every((name) => ['base', 'tip', 'fate', 'files', 'endedBy'].includes(name) && isKnown[name](facts[name]))) throw new TypeError('not a fact of a run');
  const isNews = (run) => run.id === id && names.some((name) => run[name] !== facts[name]);
  if (!readCredit(root, env, now).runs.some(isNews)) return;
  change(root, env, now, (record) => (record.runs.some(isNews) ? { ...record, runs: record.runs.map((run) => (run.id === id ? { ...run, ...facts } : run)) } : null));
};

const settleLost = (root, env = process.env, now = Date.now(), isMine = () => false) => {
  const hasRun = (run) => (run.pid === process.pid ? isMine(run.id) : Number.isInteger(run.pid) && pidAlive(run.pid) && !isPastLife(run.at, now));
  const isLost = (run) => run.spentUsd === null && !hasRun(run);
  if (!readCredit(root, env, now).runs.some(isLost)) return;
  change(root, env, now, (record) => ({ ...record, runs: record.runs.map((run) => (isLost(run) ? { ...run, spentUsd: run.reserveUsd, basis: 'lost', outcome: 'lost' } : run)) }));
};

module.exports = { keyNow, tagOf, DEFAULTS, MAX_FIXES, MAX_REVIEW_SLICES, MAX_AT_ONCE, isAtOnce, LIMITS, isLimit, STOP_REASONS, MAX_TASK_ID, SpendError, projectIdOf, realPath, creditFile, readCredit, changeCredit, reserve, settle, closeTask, reopenTask, note, settleLost, keepOwn, keepTasks };
