// Work on Console credit: whether it is on, the cap per month, and what was spent. One file per project, outside the project like the
// gear's settings (lib/work-settings.js): <home>/credit/<sha256 of the project's real path>.json
//   { project, enabled, capUsd, source, ofTen, atOnce, stopped, failures, empties, tried: ["TASK-7"], runs: [{ id, task, model, at, pid, reserveUsd, spentUsd, basis, outcome,
//       endedAt, files, base, tip, fate }], months: { "2026-12": 1.84 },
//     costs: { runs, usd } }   the runs of every month whose cost claude reported
//   endedAt, files (how many it changed), base (the commit it began from), tip and fate (lib/credit-fate.js) are there only when they are
//   known: runs from before 1.6 have none of them. One that is not what it should be is left out when the file is read; it never makes the
//   record unusable, and no sum looks at it
//
// INTERFACE
//   DEFAULTS, LIMITS         off, $10; the limit per month is 0 (nothing starts) or whole dollars from LIMITS.min to LIMITS.max (isLimit)
//   source, ofTen            where work starts and the share, as scheduler/credit-share.js has them. They permit nothing by themselves
//   atOnce                   how many runs at once, 1 to MAX_AT_ONCE (isAtOnce), 3 when nothing was chosen. isAtOnceBroken: the saved one cannot be used, so 1.
//                            It permits no money: every run still reserves the most it can cost
//   readCredit(root, env)    { enabled, capUsd, source, ofTen, atOnce, isAtOnceBroken, stopped, tried, month, spentUsd, reservedUsd, leftUsd, tasksLeft, runs } and `problem` when the file cannot be used.
//                            It is off then: a record that cannot be read must not let a run pass the cap. Never throws. tasksLeft: how many
//                            tasks leftUsd is about enough for, from the average of the known costs; null with fewer than MIN_COSTS
//   changeCredit(root, { enabled, capUsd, source, ofTen, atOnce, stopped }, env)   applies any of them together and returns readCredit(). stopped: why nothing
//                            starts although it is on ('' = nothing holds it); clearing it also forgets the failures counted so far
//   reserve(root, { id, task, model, reserveUsd, agreedUsd }, env)   takes the most that a run can cost out of what is left, BEFORE it starts,
//                            and marks the task as tried: each task runs once by itself. agreedUsd: the limit the owner said yes to; a
//                            higher one in the file counts for nothing
//   settle(root, id, { spentUsd, basis, outcome, isEmpty, files }, env)  puts what it did cost in the place of the reservation. Two failures in a
//                            row, three runs in a row that changed nothing (isEmpty), or one end that the next run would only repeat
//                            (STOPS_AT_ONCE), set `stopped`. Returns that reason when it is new
//   note(root, id, { base, tip, fate }, env)   what became known of a run later. Writes only what is new
//   settleLost(root, env, now, isMine)   the reservations no run is behind any more are counted in full, because nobody knows what those runs
//                            cost: their server is gone, it is this one and isMine(id) says no, or they are older than a run can be
//   SpendError               .code: 'off' | 'stopped' | 'tried' | 'cap' | 'unusable'
//
// Every figure is OUR ESTIMATE (tokens x list price). The bill is in Console, and so is the only limit that Anthropic enforces: the
// spend limit of the workspace the key belongs to. This file stops mistakes, not a program of this account that sets out to change it.
//   basis: 'reported' (claude's own sum), 'highest' (a run cut short: what arrived and one more answer), 'lost' (the whole reservation)
// A month is a calendar month in UTC, as in Console. A run belongs to the month it started in.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pidAlive } = require('./pid-alive');
const { isPastLife } = require('./credit-claims');
const { withFileLock } = require('./file-lock');
const { SOURCES, SHARES } = require('./scheduler/credit-share');
const { homeOf, readOwn, writeOwn } = require('./session-binding');
const files = require('./platform/files');

const LIMITS = Object.freeze({ min: 5, max: 500 }); // one run sets aside $1.08, so a limit of a few dollars would be used up at once
const isLimit = (value) => value === 0 || (Number.isInteger(value) && value >= LIMITS.min && value <= LIMITS.max);
const DEFAULTS = Object.freeze({ enabled: false, capUsd: 10, source: 'credit', ofTen: 3, atOnce: 3, stopped: '' });
const MAX_AT_ONCE = 5;
const isAtOnce = (value) => Number.isInteger(value) && value >= 1 && value <= MAX_AT_ONCE;
const MIN_COSTS = 3;
const MAX_TASKS_LEFT = 9999;
const KEPT_MONTHS = 12;
const KEPT_RUNS = 60; // the file may not pass 64 KB (readOwn); older ended runs of a busy month are kept as a sum
const SHOWN_RUNS = 20; // of an earlier month: the page still lists them
const KEPT_TRIED = 1500;
const MAX_TASK_ID = 20;
const MAX_FAILURES = 2;
const MAX_EMPTIES = 3;
// The next run would end the same way, or something is wrong that somebody has to look at.
const STOPS_AT_ONCE = ['bad-key', 'org-key', 'no-credit', 'console-limit', 'wrong-payer', 'tampered'];
const STOP_REASONS = ['', 'owner', 'failures', 'empty', ...STOPS_AT_ONCE];
const FATES = ['merged', 'removed', 'reviewed'];
const COMMIT = /^[0-9a-f]{40,64}$/;
const SAYS_NOTHING = ['owner', 'server', 'lost']; // ended from outside: no failure of the run, and no success either

class SpendError extends Error {
  constructor(code, detail = '') { super(`credit: ${code}${detail ? ` (${detail})` : ''}`); this.code = code; }
}

const realPath = (dir) => { try { return fs.realpathSync.native(dir); } catch { return path.resolve(dir); } };
// What a project is called in our own folder: its record here, and its key (lib/key-owners.js).
const projectIdOf = (root) => crypto.createHash('sha256').update(realPath(root)).digest('hex').slice(0, 32);
const creditFile = (root, env = process.env) => path.join(homeOf({ ...env, CLAUDE_PROJECT_DIR: root }), 'credit', `${projectIdOf(root)}.json`);
const monthOf = (at) => new Date(at).toISOString().slice(0, 7);
const isAmount = (value) => Number.isFinite(value) && value >= 0;
const cents = (usd) => Math.round(usd * 1e6) / 1e6; // sums of floats, kept to a millionth of a dollar
const isRun = (run) => Boolean(run) && typeof run === 'object' && typeof run.id === 'string' && !Number.isNaN(Date.parse(run.at)) && isAmount(run.reserveUsd) && (run.spentUsd === null || isAmount(run.spentUsd));
const isKnown = {
  endedAt: (value, run) => typeof value === 'string' && Date.parse(value) >= Date.parse(run.at),
  files: (value) => Number.isInteger(value) && value >= 0,
  base: (value) => typeof value === 'string' && COMMIT.test(value),
  tip: (value) => typeof value === 'string' && COMMIT.test(value),
  fate: (value) => FATES.includes(value),
};
const withoutBroken = (run) => Object.fromEntries(Object.entries(run).filter(([name, value]) => !Object.hasOwn(isKnown, name) || isKnown[name](value, run)));
const hasKnownCost = ({ basis, spentUsd }) => basis === 'reported' && spentUsd > 0; // a run that never reached the model says nothing of what a task costs
const addCosts = (runs, costs = { runs: 0, usd: 0 }) => runs.filter(hasKnownCost).reduce((sum, run) => ({ runs: sum.runs + 1, usd: cents(sum.usd + run.spentUsd) }), costs);

const load = (root, env) => {
  const file = creditFile(root, env);
  const found = readOwn(file);
  if (!found) {
    // readOwn takes a file that a sandbox hides for no file; a hidden record must not read as "nothing spent"
    try { fs.lstatSync(file); } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw new SpendError('unusable', 'it cannot be seen from here'); }
    return { ...DEFAULTS, failures: 0, empties: 0, tried: [], runs: [], months: {}, costs: addCosts([]) };
  }
  const value = { empties: 0, source: DEFAULTS.source, ofTen: DEFAULTS.ofTen, ...found }; // a record from before these were there
  const isGood = value.project === realPath(root) && typeof value.enabled === 'boolean' && isLimit(value.capUsd) && SOURCES.includes(value.source) && SHARES.includes(value.ofTen)
    && STOP_REASONS.includes(value.stopped) && Number.isInteger(value.failures) && value.failures >= 0 && Number.isInteger(value.empties) && value.empties >= 0 && Array.isArray(value.tried) && value.tried.every((task) => typeof task === 'string')
    && Array.isArray(value.runs) && value.runs.every(isRun) && value.months && typeof value.months === 'object' && Object.values(value.months).every(isAmount)
    && (value.costs === undefined || (value.costs && Number.isInteger(value.costs.runs) && value.costs.runs >= 0 && isAmount(value.costs.usd)));
  if (!isGood) throw new SpendError('unusable', 'it holds something else than this record');
  // One that cannot be used is the careful 1, and stays noted as such until the owner chooses again: null in the file.
  const isAtOnceBroken = found.atOnce !== undefined && !isAtOnce(found.atOnce);
  return { ...value, atOnce: isAtOnceBroken ? 1 : found.atOnce ?? DEFAULTS.atOnce, isAtOnceBroken, runs: value.runs.map(withoutBroken), costs: value.costs || addCosts(value.runs) };
};
const store = (root, env, record, now) => {
  const month = monthOf(now);
  const months = { ...record.months };
  const runs = [...record.runs];
  // a run counts in one place alone: while it is in the list, or as part of its month's sum
  const isOld = (run, index) => run.spentUsd !== null && index < runs.length - (monthOf(run.at) === month ? KEPT_RUNS : SHOWN_RUNS);
  for (const run of runs.filter(isOld)) months[monthOf(run.at)] = cents((months[monthOf(run.at)] || 0) + run.spentUsd);
  const kept = Object.fromEntries(Object.entries(months).sort(([a], [b]) => (a < b ? 1 : -1)).slice(0, KEPT_MONTHS));
  writeOwn(creditFile(root, env), { project: realPath(root), enabled: record.enabled, capUsd: record.capUsd, source: record.source, ofTen: record.ofTen, atOnce: record.isAtOnceBroken ? null : record.atOnce, stopped: record.stopped, failures: record.failures, empties: record.empties, tried: record.tried.slice(-KEPT_TRIED), runs: runs.filter((run, index) => !isOld(run, index)), months: kept, costs: record.costs });
};
const sumsOf = (record, now) => {
  const month = monthOf(now);
  const runs = record.runs.filter((run) => monthOf(run.at) === month);
  const spentUsd = cents((record.months[month] || 0) + runs.reduce((sum, run) => sum + (run.spentUsd ?? 0), 0));
  const reservedUsd = cents(runs.reduce((sum, run) => sum + (run.spentUsd === null ? run.reserveUsd : 0), 0));
  const leftUsd = Math.max(0, cents(record.capUsd - spentUsd - reservedUsd));
  const { costs } = record;
  const tasks = costs.runs >= MIN_COSTS ? Math.floor(cents((leftUsd * costs.runs) / costs.usd)) : NaN; // costs.usd can be 0 in a file changed by hand
  return { month, spentUsd, reservedUsd, leftUsd, tasksLeft: Number.isFinite(tasks) ? Math.min(tasks, MAX_TASKS_LEFT) : null };
};

// Reads, changes and writes under one lock: two runs that start together cannot both take the last dollars.
const change = (root, env, now, work) => {
  const file = creditFile(root, env);
  if (files.isWindows) { try { files.privateFolder(path.dirname(file)); } catch (e) { throw new SpendError('unusable', e.message); } }
  else fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  return withFileLock(`${file}.lock`, () => {
    let record;
    try { record = load(root, env); } catch (e) { throw e instanceof SpendError ? e : new SpendError('unusable', e.message); }
    const next = work(record);
    if (next) store(root, env, next, now);
  }, { what: file });
};

const readCredit = (root, env = process.env, now = Date.now()) => {
  try {
    const record = load(root, env);
    return { enabled: record.enabled, capUsd: record.capUsd, source: record.source, ofTen: record.ofTen, atOnce: record.atOnce, isAtOnceBroken: Boolean(record.isAtOnceBroken), stopped: record.stopped, tried: record.tried, ...sumsOf(record, now), runs: record.runs };
  } catch (e) { return { ...DEFAULTS, tried: [], month: monthOf(now), spentUsd: null, reservedUsd: null, leftUsd: 0, tasksLeft: null, runs: [], problem: e.message }; }
};

const changeCredit = (root, setting, env = process.env, now = Date.now()) => {
  const ALLOWED = { enabled: (value) => typeof value === 'boolean', capUsd: isLimit, source: (value) => SOURCES.includes(value), ofTen: (value) => SHARES.includes(value), atOnce: isAtOnce, stopped: (value) => STOP_REASONS.includes(value) };
  const names = Object.keys(setting);
  if (!names.length || !names.every((name) => Object.hasOwn(ALLOWED, name) && ALLOWED[name](setting[name]))) throw new TypeError('not a setting of the credit');
  const isFresh = setting.stopped === '';
  change(root, env, now, (record) => (names.every((name) => record[name] === setting[name]) && !(names.includes('atOnce') && record.isAtOnceBroken) && !(isFresh && (record.failures || record.empties)) ? null : { ...record, ...setting, ...(names.includes('atOnce') && { isAtOnceBroken: false }), ...(isFresh ? { failures: 0, empties: 0 } : {}) }));
  return readCredit(root, env, now);
};

const reserve = (root, { id, task, model, reserveUsd, agreedUsd }, env = process.env, now = Date.now()) => {
  if (!isAmount(reserveUsd) || reserveUsd === 0 || !isAmount(agreedUsd)) throw new TypeError('a reservation needs an amount');
  if (typeof task !== 'string' || !task || task.length > MAX_TASK_ID) throw new TypeError('a reservation needs a task');
  change(root, env, now, (record) => {
    if (!record.enabled) throw new SpendError('off');
    if (record.stopped) throw new SpendError('stopped');
    if (record.tried.includes(task)) throw new SpendError('tried');
    if (sumsOf({ ...record, capUsd: Math.min(record.capUsd, agreedUsd) }, now).leftUsd < reserveUsd) throw new SpendError('cap');
    return { ...record, tried: [...record.tried, task], runs: [...record.runs, { id, task, model, at: new Date(now).toISOString(), pid: process.pid, reserveUsd: cents(reserveUsd), spentUsd: null, basis: '', outcome: '' }] };
  });
};

const settle = (root, id, { spentUsd, basis, outcome, isEmpty = false, files = null }, env = process.env, now = Date.now()) => {
  if (!isAmount(spentUsd)) throw new TypeError('a run needs what it cost');
  let isNew = '';
  change(root, env, now, (record) => {
    const isOpen = record.runs.some((run) => run.id === id && run.spentUsd === null);
    if (!isOpen) return null;
    const saysNothing = SAYS_NOTHING.includes(outcome);
    const failures = outcome === 'done' ? 0 : record.failures + (saysNothing ? 0 : 1);
    const empties = outcome === 'done' && isEmpty ? record.empties + 1 : saysNothing ? record.empties : 0;
    const reason = STOPS_AT_ONCE.includes(outcome) ? outcome : failures >= MAX_FAILURES ? 'failures' : empties >= MAX_EMPTIES ? 'empty' : '';
    if (reason && !record.stopped) isNew = reason;
    return { ...record, failures, empties, stopped: record.stopped || reason, costs: addCosts([{ basis, spentUsd: cents(spentUsd) }], record.costs), runs: record.runs.map((run) => (run.id === id ? { ...run, spentUsd: cents(spentUsd), basis, outcome, endedAt: new Date(now).toISOString(), ...(files === null ? {} : { files }) } : run)) };
  });
  return isNew;
};

const note = (root, id, facts, env = process.env, now = Date.now()) => {
  const names = Object.keys(facts);
  if (!names.length || !names.every((name) => ['base', 'tip', 'fate'].includes(name) && isKnown[name](facts[name]))) throw new TypeError('not a fact of a run');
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

module.exports = { DEFAULTS, MAX_AT_ONCE, isAtOnce, LIMITS, isLimit, STOP_REASONS, MAX_TASK_ID, SpendError, projectIdOf, realPath, creditFile, readCredit, changeCredit, reserve, settle, note, settleLost };
