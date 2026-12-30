// Token usage per model for one project, counted from what Claude Code reports for each answer. No dependencies.
//
// Source: hooks/record-tokens.mjs, which Claude Code calls with the token counts of every answer, of the main session and of its
// agents. No session transcript is opened, here or anywhere in the plugin.
//
// What is kept (usage.json in the project's state folder): counts per model per day, the ids of the last answers counted, and the
// Claude Code versions that sent counts. Never any prompt or answer text.
//
// Totals an older version counted from the transcripts stay: both add to the same `days`. After an update the server of the old version
// may still run and read transcripts every minute, the ones of new sessions too. So while its last read (`scannedAt`, which nothing else
// writes) is recent, a new answer waits in `pending`: it is dropped when a later read has passed its time, and counted when no read came.
const fs = require('fs');
const { PRICES_CHECKED_ON, priceFor, sourceOf } = require('./prices');
const path = require('path');
const { inQuotes, named } = require('./plain-name');
const { reportCorrupt, updateJson } = require('./safe-write');
const { readPlainFile } = require('./project-file');
const { isRefused, readStateJson } = require('./state-file');

const INDEX_NAME = 'usage.json';
const SEEN_NAME = 'usage-seen.txt'; // of the versions that read transcripts
const INDEX_VERSION = 1;
const RECENT_IDS = 2500; // more than twice what the module can hold back and send again (MAX_WAITING in hooks/record-tokens.mjs)
const MAX_COUNT = 1e12;
const KEPT_VERSIONS = 10;
const VERSION = /^\d+\.\d+\.\d+$/;
const DAY_MS = 24 * 3600 * 1000;
const BROKEN = 'usage.json could not be read';
const OLD_SERVER_MS = 3 * 60 * 1000; // it read once a minute
const LOCK_WAIT_MS = 10000;
const COUNTERS = ['input', 'output', 'cacheWrite', 'cacheRead', 'messages'];
const MODEL_NAME = /^[A-Za-z0-9][\w.:@/-]{0,199}(?:\[[\w-]{1,20}\])?$/;
const ANSWER_ID = /^[^\p{C}]{1,200}$/u; // Claude Code's to choose (a uuid so far): anything short without control characters

// When AgentDesk started serving this project: the earliest creation time of the two things only AgentDesk makes, the
// config file (`init`) and the state folder's run/ (`start`). The state folder itself may be older
// (a project that moved from another monitor). With neither, it is now.
const detectActivation = (config, now = Date.now()) => {
  const candidates = [[config.file, 'config file'], [path.join(config.stateDir, 'run'), 'run folder']]
    .map(([file, source]) => { try { const st = fs.statSync(file); return { ms: Math.min(now, ...[st.birthtimeMs, st.mtimeMs].filter((ms) => ms > 0)), source }; } catch { return null; } })
    .filter(Boolean);
  if (!candidates.length) return { at: new Date(now).toISOString(), source: 'first count' };
  const earliest = candidates.reduce((a, b) => (b.ms < a.ms ? b : a));
  return { at: new Date(earliest.ms).toISOString(), source: `created: ${earliest.source}` };
};

const pad = (n) => String(n).padStart(2, '0');
// Days are the machine's local days: "today" on the page is the owner's today.
const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

const tokenCount = (value) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);
const emptyCounts = () => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0, messages: 0 });
const addCounts = (into, from) => { for (const key of COUNTERS) into[key] = tokenCount(into[key]) + tokenCount(from[key]); return into; };

const CLOCK_SKEW_MS = 60 * 1000;
const timeOf = (iso) => Date.parse(iso) || 0;
const emptyIndex = () => ({ version: INDEX_VERSION, activatedAt: '', activatedFrom: '', scannedAt: '', recordedAt: '', recent: [], pending: [], countedBy: [], days: {} });
const indexFile = (stateDir) => path.join(stateDir, INDEX_NAME);
const listOr = (value) => (Array.isArray(value) ? value : []);
const isPlain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isDays = (days) => isPlain(days) && Object.values(days).every((models) => isPlain(models) && Object.values(models).every(isPlain));
const isPending = (answer) => isPlain(answer) && typeof answer.id === 'string' && Number.isFinite(answer.at) && typeof answer.model === 'string' && isPlain(answer.counts);
// The index with every field in its shape, or null for a file that is none: another version, or totals in another shape.
const knownIndex = (index) => {
  if (!isPlain(index) || index.version !== INDEX_VERSION || typeof index.activatedAt !== 'string' || !isDays(index.days ?? {})) return null;
  const isTime = (value, ahead = DAY_MS) => typeof value === 'string' && timeOf(value) <= Date.now() + ahead;
  // every answer up to scannedAt is left out as already counted: one ahead of the clock by more than a little would drop them all
  return {
    ...emptyIndex(), ...index, days: index.days ?? {}, recent: listOr(index.recent).filter((id) => typeof id === 'string'), pending: listOr(index.pending).filter(isPending),
    countedBy: listOr(index.countedBy).filter((version) => typeof version === 'string' && VERSION.test(version)).slice(-KEPT_VERSIONS),
    scannedAt: isTime(index.scannedAt, CLOCK_SKEW_MS) ? index.scannedAt : '', recordedAt: isTime(index.recordedAt) ? index.recordedAt : '',
  };
};

// What the page's server read of usage.json, as an index.
const indexOf = (value) => knownIndex(value) || emptyIndex();

const readIndex = (stateDir) => {
  let isBroken = false;
  for (const file of [indexFile(stateDir), `${indexFile(stateDir)}.prev`]) {
    try { const index = knownIndex(readStateJson(file)); if (index) return index; }
    catch (e) { if (isRefused(e)) throw e; if (e.code === 'ENOENT') break; /* does not parse: the copy before it */ }
    isBroken = true;
  }
  return { ...emptyIndex(), activatedFrom: isBroken ? BROKEN : '' };
};

const isCount = (value) => Number.isSafeInteger(value) && value >= 0 && value < MAX_COUNT;
// One answer as the module sends it, or null for anything else.
const readAnswer = (answer, now) => {
  const { id, at, model, counts } = answer || {};
  if (typeof id !== 'string' || !ANSWER_ID.test(id) || !Number.isFinite(at) || Math.abs(now - at) > DAY_MS || typeof model !== 'string' || !MODEL_NAME.test(model) || !Array.isArray(counts) || counts.length !== 4 || !counts.every(isCount)) return null;
  const [input, output, cacheWrite, cacheRead] = counts;
  return { id, at, model, counts: { input, output, cacheWrite, cacheRead, messages: 1 } };
};

const addAnswer = (days, { at, model, counts }) => {
  const day = days[dayKey(at)] || (days[dayKey(at)] = {});
  // own members only: a model may be named "constructor"
  addCounts(Object.hasOwn(day, model) ? day[model] : (day[model] = emptyCounts()), counts);
};
const isInOldTotals = (index, answer) => answer.at <= timeOf(index.scannedAt);

// A file that cannot be read, or is no index, is copied aside and named on the feed (lib/safe-write.js). Its last good copy goes on, as
// readIndex shows it; without one the counting starts again from now.
const updateIndex = (config, now, change) => {
  const file = indexFile(config.stateDir);
  const startAgain = () => ({ ...emptyIndex(), activatedAt: new Date(now).toISOString(), activatedFrom: BROKEN });
  const instead = () => {
    let previous = null;
    try { previous = knownIndex(readStateJson(`${file}.prev`)); } catch { /* no good copy */ }
    reportCorrupt(file, previous ? 'restored' : 'reset');
    return previous || startAgain();
  };
  return updateJson(file, (current) => change(knownIndex(current) || instead()), () => (fs.existsSync(file) ? startAgain() : emptyIndex()), { onCorrupt: 'reset', waitMs: LOCK_WAIT_MS });
};
// For the owner: what a broken file cost. '' when nothing was lost.
const lostNote = ({ activatedAt, activatedFrom }) => (activatedFrom === BROKEN ? `${BROKEN}: the counts before ${activatedAt ? named(activatedAt.slice(0, 16)).replace('T', ' ') + ' UTC' : 'now'} are lost` : '');
const withActivation = (index, config, now) => {
  if (index.activatedAt) return index;
  const { at, source } = detectActivation(config, now);
  return { ...index, activatedAt: at, activatedFrom: source };
};

// Adds answers to the project's totals, each id once. Returns the index.
const recordUsage = (config, answers, { now = Date.now(), version = '' } = {}) => {
  const found = (Array.isArray(answers) ? answers : []).map((answer) => readAnswer(answer, now)).filter(Boolean);
  if (!found.length) return readIndex(config.stateDir);
  return updateIndex(config, now, (before) => {
    const index = withActivation(before, config, now);
    const known = new Set([...index.recent, ...index.pending.map(({ id }) => id)]);
    const fresh = found.filter(({ id }) => !known.has(id) && known.add(id));
    const oldServerRuns = now - timeOf(index.scannedAt) < OLD_SERVER_MS;
    const open = [...index.pending, ...fresh].filter((answer) => !isInOldTotals(index, answer));
    const waits = (answer) => oldServerRuns && now - answer.at < OLD_SERVER_MS;
    for (const answer of open) if (!waits(answer)) addAnswer(index.days, answer);
    const countedBy = version && !index.countedBy.includes(version) ? [...index.countedBy, version].slice(-KEPT_VERSIONS) : index.countedBy;
    return { ...index, countedBy, recordedAt: new Date(now).toISOString(), pending: open.filter(waits), recent: [...index.recent, ...fresh.map(({ id }) => id)].slice(-RECENT_IDS) };
  });
};

// The time the counting started, written once when the monitor starts: "counting since" is on the page before the first answer.
const startUsage = (config, { now = Date.now() } = {}) => {
  if (readIndex(config.stateDir).activatedAt) return;
  updateIndex(config, now, (index) => withActivation(index, config, now));
};

// Forgets the counts. The counting starts again now.
const resetUsage = (config, { now = Date.now() } = {}) => {
  updateIndex(config, now, () => ({ ...emptyIndex(), activatedAt: new Date(now).toISOString(), activatedFrom: 'reset' }));
  for (const name of [SEEN_NAME, `${INDEX_NAME}.prev`]) fs.rmSync(path.join(config.stateDir, name), { force: true });
};

// An optional price file that adds to or replaces the built-in list prices (lib/prices.js): a local JSON file in LiteLLM's model-price format ({ "<model>": { input_cost_per_token, output_cost_per_token,
// cache_creation_input_token_cost, cache_read_input_token_cost } }, USD per token). A model the file does not list, or lists
// without all four prices, gets no cost. Nothing is fetched.
const PRICE_FIELDS = { input: 'input_cost_per_token', output: 'output_cost_per_token', cacheWrite: 'cache_creation_input_token_cost', cacheRead: 'cache_read_input_token_cost' };
// { prices, problem }: problem says in plain words why the file could not be read, and is '' when it was (or none is set).
const readPriceFile = (file) => {
  const failed = (why) => ({ prices: null, problem: `usage.pricesFile could not be read (${why}), so the built-in prices were used` });
  if (!file) return { prices: null, problem: '' };
  let raw;
  try { raw = JSON.parse(readPlainFile(file)); } catch (e) {
    if (e instanceof SyntaxError) return failed('it is not valid JSON');
    if (e.code === 'ENOENT') return failed('there is no file at that path');
    if (e.code === 'EACCES' || e.code === 'EPERM') return failed('there is no permission to read it');
    return failed('the path is not a readable file');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return failed('it does not hold an object of models');
  const prices = {};
  for (const [model, entry] of Object.entries(raw)) {
    if (!entry || typeof entry !== 'object') continue;
    const price = Object.fromEntries(Object.entries(PRICE_FIELDS).map(([key, field]) => [key, entry[field]]));
    if (Object.values(price).every((value) => Number.isFinite(value) && value >= 0)) prices[model.replace(/^anthropic\//, '')] = price;
  }
  return { prices, problem: '' };
};
const readPrices = (file) => readPriceFile(file).prices;
const costOf = (counts, price) => (price ? Math.round((counts.input * price.input + counts.output * price.output + counts.cacheWrite * price.cacheWrite + counts.cacheRead * price.cacheRead) * 100) / 100 : null);

// Said wherever a cost is printed: it is tokens × list price, not an invoice.
const COST_NOTE = (checkedOn, sources = []) => {
  const names = {
    list: `Claude API list prices${checkedOn ? ` (checked ${checkedOn})` : ''}`,
    file: 'the prices in usage.pricesFile',
    project: 'the project\'s own "pricing"',
  };
  const used = Object.keys(names).filter((source) => sources.includes(source)).map((source) => names[source]);
  if (!used.length) used.push(names.list);
  const said = used.length > 1 ? `${used.slice(0, -1).join(', ')} and ${used.at(-1)} (by model)` : used[0];
  return `est. cost: tokens at ${said}, an estimate. It is not your bill: a Pro or Max subscription is not charged per token. "-" = no price known for the model; "+" = the total leaves such a model out.`;
};

const WEEK_DAYS = 7;
const withTotal = (counts, price) => ({ ...counts, total: counts.input + counts.output + counts.cacheWrite + counts.cacheRead, ...(price ? { costUsd: costOf(counts, price) } : {}) });

// The numbers for the page, the CLI and the MCP tool: per model, for today, the last 7 days (today included) and since activation.
const summarizeUsage = (index, { now = Date.now(), prices = null } = {}) => {
  const today = dayKey(now);
  const weekStart = (() => { const d = new Date(now); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - (WEEK_DAYS - 1)); return dayKey(d.getTime()); })();
  const perModel = new Map();
  const days = structuredClone(index.days || {});
  for (const answer of index.pending || []) if (!isInOldTotals(index, answer)) addAnswer(days, answer);
  for (const [day, models] of Object.entries(days)) {
    for (const [model, counts] of Object.entries(models || {})) {
      const row = perModel.get(model) || perModel.set(model, { today: emptyCounts(), week: emptyCounts(), all: emptyCounts() }).get(model);
      addCounts(row.all, counts);
      if (day >= weekStart && day <= today) addCounts(row.week, counts);
      if (day === today) addCounts(row.today, counts);
    }
  }
  const models = [...perModel].map(([model, row]) => {
    const price = priceFor(prices, model);
    return { model, today: withTotal(row.today, price), week: withTotal(row.week, price), all: withTotal(row.all, price) };
  }).sort((a, b) => b.all.total - a.all.total || a.model.localeCompare(b.model));
  const sum = (period) => {
    const counts = models.reduce((acc, row) => addCounts(acc, row[period]), emptyCounts());
    // The total is the sum of the models that have a price. costPartial says a model with tokens in this period has none,
    // so the real total is higher by an amount nobody can name.
    const used = models.filter((row) => row[period].total > 0);
    const priced = used.filter((row) => row[period].costUsd !== undefined);
    if (!prices || !priced.length) return withTotal(counts, null);
    return { ...withTotal(counts, null), costUsd: Math.round(priced.reduce((acc, row) => acc + row[period].costUsd, 0) * 100) / 100, ...(priced.length < used.length ? { costPartial: true } : {}) };
  };
  return {
    activatedAt: index.activatedAt || '', activatedFrom: index.activatedFrom || '',
    scannedAt: [index.scannedAt || '', index.recordedAt || ''].sort().pop(), // when the numbers last changed
    hasCost: models.some((row) => row.all.costUsd !== undefined),
    ...(prices ? { pricesCheckedOn: PRICES_CHECKED_ON, priceSources: [...new Set(models.filter((row) => row.all.total > 0 && row.all.costUsd !== undefined).map((row) => sourceOf(priceFor(prices, row.model))).filter(Boolean))] } : {}),
    models, totals: { today: sum('today'), week: sum('week'), all: sum('all') },
  };
};

const PERIODS = [['today', 'today'], ['week', 'last 7 days'], ['all', 'since activation']];
const COLUMNS = [['input', 'input'], ['output', 'output'], ['cacheWrite', 'cache write'], ['cacheRead', 'cache read'], ['total', 'total']];
const formatNumber = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

const formatUsage = (summary, projectName = '') => {
  const lines = [`token usage${projectName ? ` for ${named(projectName, 80)}` : ''}, counted since ${summary.activatedAt ? named(summary.activatedAt) : '(not activated)'}${summary.activatedFrom ? ` (${inQuotes(summary.activatedFrom, 120)})` : ''}`];
  if (!summary.models.length) return `${lines[0]}\nno usage recorded yet`;
  for (const [period, label] of PERIODS) {
    const rows = [...summary.models.filter((row) => row[period].total > 0).map((row) => [MODEL_NAME.test(row.model) ? row.model : inQuotes(row.model, 80), row[period]]), ['all models', summary.totals[period]]];
    const table = [['model', ...COLUMNS.map(([, title]) => title), ...(summary.hasCost ? ['est. cost'] : [])],
      ...rows.map(([name, counts]) => [name, ...COLUMNS.map(([key]) => formatNumber(counts[key])), ...(summary.hasCost ? [counts.costUsd === undefined ? '-' : `$${counts.costUsd.toFixed(2)}${counts.costPartial ? '+' : ''}`] : [])])];
    const widths = table[0].map((_, column) => Math.max(...table.map((row) => row[column].length)));
    lines.push('', `${label}:`, ...table.map((row) => `  ${row.map((cell, column) => (column ? cell.padStart(widths[column]) : cell.padEnd(widths[column]))).join('  ')}`));
  }
  if (summary.hasCost) lines.push('', COST_NOTE(summary.pricesCheckedOn, summary.priceSources));
  return lines.join('\n');
};

module.exports = { COST_NOTE, recordUsage, startUsage, resetUsage, readIndex, indexOf, lostNote, RECENT_IDS, summarizeUsage, formatUsage, readPrices, readPriceFile, detectActivation, dayKey, INDEX_NAME, SEEN_NAME };
