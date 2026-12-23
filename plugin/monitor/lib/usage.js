// Token usage per model for one project, counted from Claude Code's own session transcripts. No dependencies.
//
// Source: ~/.claude/projects/<encoded project path>/*.jsonl (main sessions) and <session>/subagents/*.jsonl (subagents),
// plus the folders of sessions opened in a sub-folder or a worktree of the project (their encoded names start with the
// project's). Every assistant line carries message.model and message.usage. The transcripts are only ever read.
//
// What is kept (in the project's state folder): counts per model per day, a byte offset per transcript, and the ids of the
// messages already counted. Never any prompt or answer text.
//
// Counting rules (the same idea as ccusage, https://github.com/ccusage/ccusage: one API answer is counted once):
//   - one answer is written as several lines (one per content block) with the same message id and the same usage, and a
//     resumed or forked session copies earlier lines into a new file: an id is counted the first time it is seen, in any file;
//   - only answers at or after the project's activation time count;
//   - totals are running sums, so they survive Claude Code deleting old transcripts.
const fs = require('fs');
const { PRICES_CHECKED_ON, priceFor } = require('./prices');
const os = require('os');
const path = require('path');
const { envValue } = require('./env-names');
const { cliCommand } = require('./cli-command');
const { writeJsonAtomic } = require('./safe-write');
const { withFileLock } = require('./file-lock');
const { readPlainFile } = require('./project-file');
const { appendStateText, isRefused, maxBytesOf, openStateFile, readStateJson } = require('./state-file');

const INDEX_NAME = 'usage.json';
const SEEN_NAME = 'usage-seen.txt';
const INDEX_VERSION = 1;
const CHUNK_BYTES = 4 * 1024 * 1024;
const MAX_WALK_DEPTH = 4;
const SKIPPED_FOLDERS = new Set(['tool-results', 'memory']);
const COUNTERS = ['input', 'output', 'cacheWrite', 'cacheRead', 'messages'];
const MODEL_NAME = /^[A-Za-z0-9][\w.:@/-]{0,79}$/; // real model ids; "<synthetic>" (local, no tokens) does not match
const NEWLINE = 0x0a;

// Claude Code names a project's transcript folder after its path, every character that is not a letter or a digit as "-".
const encodeProjectPath = (dir) => path.resolve(dir).replace(/[^A-Za-z0-9]/g, '-');

const defaultProjectsDir = (env = process.env) => envValue('AGENTDESK_TRANSCRIPTS_DIR', env)
  || path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');

const isInside = (root, target) => target === root || target.startsWith(`${root}${path.sep}`);

// Folders that may hold this project's sessions. The encoding loses characters ("/a/b.c" and "/a/b/c" look the same), so
// a folder name is only a candidate: each transcript is checked again by the working directory its own lines record.
const candidateFolders = (projectsDir, root) => {
  const encoded = encodeProjectPath(root);
  let names;
  try { names = fs.readdirSync(projectsDir); } catch { return []; }
  return names.filter((name) => name === encoded || name.startsWith(`${encoded}-`)).sort();
};

const listTranscripts = (dir, depth = 0, found = []) => {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return found; }
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith('.jsonl')) found.push(path.join(dir, entry.name));
    else if (entry.isDirectory() && depth < MAX_WALK_DEPTH && !SKIPPED_FOLDERS.has(entry.name)) listTranscripts(path.join(dir, entry.name), depth + 1, found);
  }
  return found;
};

// When AgentDesk started serving this project: the earliest creation time of the two things only AgentDesk makes, the
// config file (`init`) and the state folder's run/ (`start`). The state folder itself may be older
// (a project that moved from another monitor). With neither, it is now.
const detectActivation = (config, now = Date.now()) => {
  const candidates = [[config.file, 'config file'], [path.join(config.stateDir, 'run'), 'run folder']]
    .map(([file, source]) => { try { const st = fs.statSync(file); return { ms: Math.min(now, ...[st.birthtimeMs, st.mtimeMs].filter((ms) => ms > 0)), source }; } catch { return null; } })
    .filter(Boolean);
  if (!candidates.length) return { at: new Date(now).toISOString(), source: 'first usage scan' };
  const earliest = candidates.reduce((a, b) => (b.ms < a.ms ? b : a));
  return { at: new Date(earliest.ms).toISOString(), source: `created: ${earliest.source}` };
};

const pad = (n) => String(n).padStart(2, '0');
// Days are the machine's local days: "today" on the page is the owner's today.
const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

const tokenCount = (value) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);
const emptyCounts = () => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0, messages: 0 });
const addCounts = (into, from) => { for (const key of COUNTERS) into[key] += tokenCount(from[key]); return into; };

// One transcript line → what to count, or null. `line` is a Buffer; most lines (tool results, attachments) are never parsed.
const readUsageLine = (line) => {
  if (!line.includes('"assistant"') || !line.includes('"usage"')) return null;
  let entry;
  try { entry = JSON.parse(line.toString('utf8')); } catch { return null; }
  const message = entry && entry.type === 'assistant' ? entry.message : null;
  const usage = message && message.usage;
  if (!usage || typeof usage !== 'object' || typeof message.model !== 'string' || !MODEL_NAME.test(message.model)) return null;
  const at = Date.parse(entry.timestamp);
  if (!Number.isFinite(at)) return null;
  const id = [message.id, entry.requestId, entry.uuid].find((value) => typeof value === 'string' && /^[\w-]{1,128}$/.test(value));
  if (!id) return null;
  return {
    id, at, model: message.model, cwd: typeof entry.cwd === 'string' ? entry.cwd : '',
    counts: { input: tokenCount(usage.input_tokens), output: tokenCount(usage.output_tokens), cacheWrite: tokenCount(usage.cache_creation_input_tokens), cacheRead: tokenCount(usage.cache_read_input_tokens), messages: 1 },
  };
};

// Calls onLine(buffer) for every complete line from `offset` on; returns the offset after the last complete line
// (a last line without its newline is still being written and is left for the next scan).
const readNewLines = (file, offset, size, onLine) => {
  const fd = fs.openSync(file, 'r');
  try {
    const chunk = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, Math.max(1, size - offset)));
    let carry = null; let position = offset; let consumed = offset;
    while (position < size) {
      const got = fs.readSync(fd, chunk, 0, Math.min(chunk.length, size - position), position);
      if (got <= 0) break;
      position += got;
      const data = carry ? Buffer.concat([carry, chunk.subarray(0, got)]) : chunk.subarray(0, got);
      let start = 0;
      for (let end = data.indexOf(NEWLINE, start); end !== -1; end = data.indexOf(NEWLINE, start)) {
        if (end > start) onLine(data.subarray(start, end));
        start = end + 1;
      }
      carry = start < data.length ? Buffer.from(data.subarray(start)) : null;
      consumed = position - (carry ? carry.length : 0);
    }
    return consumed;
  }
  finally { fs.closeSync(fd); }
};

const emptyIndex = () => ({ version: INDEX_VERSION, activatedAt: '', activatedFrom: '', scannedAt: '', seenBytes: 0, files: {}, days: {} });
const indexFile = (stateDir) => path.join(stateDir, INDEX_NAME);

const readIndex = (stateDir) => {
  try {
    const index = readStateJson(indexFile(stateDir));
    if (index && index.version === INDEX_VERSION && typeof index.activatedAt === 'string') return { ...emptyIndex(), ...index };
  }
  catch (e) { if (isRefused(e)) throw e; /* no index yet, or an unreadable one: start again (activation is detected again the same way) */ }
  return emptyIndex();
};

// The ids already counted: the first seenBytes of the ids file. Anything after that was appended by a scan that did not
// finish writing its index, and is dropped (those lines will be read again from the old offsets).
const loadSeen = (file, seenBytes) => {
  let text = '';
  try {
    const { fd } = openStateFile(file, { maxBytes: maxBytesOf(file) });
    try { const buf = Buffer.alloc(seenBytes); text = buf.subarray(0, seenBytes ? fs.readSync(fd, buf, 0, seenBytes, 0) : 0).toString('utf8'); }
    finally { fs.closeSync(fd); }
  }
  catch (e) { if (isRefused(e)) throw e; /* no ids file */ }
  return new Set(text.split('\n').filter(Boolean));
};

const appendSeen = (file, seenBytes, ids) => {
  let size = 0;
  try { size = fs.statSync(file).size; } catch { /* created below */ }
  if (size > seenBytes) fs.truncateSync(file, seenBytes);
  if (size < seenBytes) throw new Error(`${file} is shorter than the usage index says; run ${cliCommand('usage --reset')} to count again from the transcripts that are left`);
  if (!ids.length) return seenBytes;
  const text = `${ids.join('\n')}\n`;
  appendStateText(file, text);
  return seenBytes + Buffer.byteLength(text);
};

// Reads what was added to the project's transcripts since the last scan and adds it to the index. Returns the index.
const scanUsage = (config, { projectsDir = defaultProjectsDir(), now = Date.now() } = {}) => {
  fs.mkdirSync(config.stateDir, { recursive: true });
  return withFileLock(`${indexFile(config.stateDir)}.lock`, () => {
    const index = readIndex(config.stateDir);
    if (!index.activatedAt) { const activation = detectActivation(config, now); index.activatedAt = activation.at; index.activatedFrom = activation.source; }
    const activatedMs = Date.parse(index.activatedAt);
    const seenFile = path.join(config.stateDir, SEEN_NAME);
    const seen = loadSeen(seenFile, index.seenBytes);
    const newIds = [];
    const projectRoots = [...new Set([config.root, config.repo, config.worktreesDir].filter(Boolean).map((dir) => path.resolve(dir)))];
    const present = new Set();

    for (const folder of candidateFolders(projectsDir, config.root)) {
      for (const file of listTranscripts(path.join(projectsDir, folder))) {
        const key = path.relative(projectsDir, file);
        present.add(key);
        let st;
        try { st = fs.statSync(file); } catch { continue; }
        let record = index.files[key];
        if (!record && st.mtimeMs < activatedMs) continue; // last written before activation: nothing in it can count
        if (!record || record.ino !== st.ino || st.size < record.offset) record = { ino: st.ino, offset: 0 };
        index.files[key] = record;
        if (record.foreign) { record.offset = st.size; continue; } // another project's sessions under a look-alike folder name
        if (st.size === record.offset) continue;
        try {
          record.offset = readNewLines(file, record.offset, st.size, (line) => {
            if (record.foreign) return;
            const found = readUsageLine(line);
            if (!found) return;
            if (!record.ours && found.cwd) {
              if (projectRoots.some((root) => isInside(root, path.resolve(found.cwd)))) record.ours = true;
              else { record.foreign = true; return; }
            }
            if (found.at < activatedMs || seen.has(found.id)) return;
            seen.add(found.id); newIds.push(found.id);
            const day = index.days[dayKey(found.at)] || (index.days[dayKey(found.at)] = {});
            addCounts(day[found.model] || (day[found.model] = emptyCounts()), found.counts);
          });
        }
        catch (e) { if (e.code !== 'ENOENT' && e.code !== 'EACCES' && e.code !== 'EPERM') throw e; } // gone or unreadable: next scan tries again
      }
    }
    for (const key of Object.keys(index.files)) if (!present.has(key)) delete index.files[key]; // transcript deleted: its counts stay

    index.seenBytes = appendSeen(seenFile, index.seenBytes, newIds);
    index.scannedAt = new Date(now).toISOString();
    writeJsonAtomic(indexFile(config.stateDir), index);
    return index;
  }, { waitMs: 60000, staleMs: 5 * 60 * 1000, what: 'the usage index' });
};

// Forget the counts and count again from the transcripts that still exist. The activation time is kept.
const resetUsage = (config) => withFileLock(`${indexFile(config.stateDir)}.lock`, () => {
  const { activatedAt, activatedFrom } = readIndex(config.stateDir);
  fs.rmSync(path.join(config.stateDir, SEEN_NAME), { force: true });
  writeJsonAtomic(indexFile(config.stateDir), { ...emptyIndex(), activatedAt, activatedFrom });
}, { waitMs: 60000, staleMs: 5 * 60 * 1000, what: 'the usage index' });

// An optional price file that adds to or replaces the built-in list prices (lib/prices.js): a local JSON file in LiteLLM's model-price format ({ "<model>": { input_cost_per_token, output_cost_per_token,
// cache_creation_input_token_cost, cache_read_input_token_cost } }, USD per token). A model the file does not list, or lists
// without all four prices, gets no cost. Nothing is fetched.
const PRICE_FIELDS = { input: 'input_cost_per_token', output: 'output_cost_per_token', cacheWrite: 'cache_creation_input_token_cost', cacheRead: 'cache_read_input_token_cost' };
const readPrices = (file) => {
  if (!file) return null;
  let raw;
  try { raw = JSON.parse(readPlainFile(file)); } catch { return null; }
  const prices = {};
  for (const [model, entry] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
    if (!entry || typeof entry !== 'object') continue;
    const price = Object.fromEntries(Object.entries(PRICE_FIELDS).map(([key, field]) => [key, entry[field]]));
    if (Object.values(price).every((value) => Number.isFinite(value) && value >= 0)) prices[model.replace(/^anthropic\//, '')] = price;
  }
  return prices;
};
const costOf = (counts, price) => (price ? Math.round((counts.input * price.input + counts.output * price.output + counts.cacheWrite * price.cacheWrite + counts.cacheRead * price.cacheRead) * 100) / 100 : null);

// Said wherever a cost is printed: it is tokens × list price, not an invoice.
const COST_NOTE = (checkedOn) => `est. cost: tokens at Claude API list prices${checkedOn ? ` (checked ${checkedOn})` : ''}, an estimate. It is not your bill: a Pro or Max subscription is not charged per token. "-" = no price known for the model; "+" = the total leaves such a model out.`;

const WEEK_DAYS = 7;
const withTotal = (counts, price) => ({ ...counts, total: counts.input + counts.output + counts.cacheWrite + counts.cacheRead, ...(price ? { costUsd: costOf(counts, price) } : {}) });

// The numbers for the page, the CLI and the MCP tool: per model, for today, the last 7 days (today included) and since activation.
const summarizeUsage = (index, { now = Date.now(), prices = null } = {}) => {
  const today = dayKey(now);
  const weekStart = (() => { const d = new Date(now); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - (WEEK_DAYS - 1)); return dayKey(d.getTime()); })();
  const perModel = new Map();
  for (const [day, models] of Object.entries(index.days || {})) {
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
    activatedAt: index.activatedAt || '', activatedFrom: index.activatedFrom || '', scannedAt: index.scannedAt || '',
    hasCost: models.some((row) => row.all.costUsd !== undefined),
    ...(prices ? { pricesCheckedOn: PRICES_CHECKED_ON } : {}),
    models, totals: { today: sum('today'), week: sum('week'), all: sum('all') },
  };
};

const PERIODS = [['today', 'today'], ['week', 'last 7 days'], ['all', 'since activation']];
const COLUMNS = [['input', 'input'], ['output', 'output'], ['cacheWrite', 'cache write'], ['cacheRead', 'cache read'], ['total', 'total']];
const formatNumber = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

const formatUsage = (summary, projectName = '') => {
  const lines = [`token usage${projectName ? ` for ${projectName}` : ''}, counted since ${summary.activatedAt || '(not activated)'}${summary.activatedFrom ? ` (${summary.activatedFrom})` : ''}`];
  if (!summary.models.length) return `${lines[0]}\nno usage recorded yet`;
  for (const [period, label] of PERIODS) {
    const rows = [...summary.models.filter((row) => row[period].total > 0).map((row) => [row.model, row[period]]), ['all models', summary.totals[period]]];
    const table = [['model', ...COLUMNS.map(([, title]) => title), ...(summary.hasCost ? ['est. cost'] : [])],
      ...rows.map(([name, counts]) => [name, ...COLUMNS.map(([key]) => formatNumber(counts[key])), ...(summary.hasCost ? [counts.costUsd === undefined ? '-' : `$${counts.costUsd.toFixed(2)}${counts.costPartial ? '+' : ''}`] : [])])];
    const widths = table[0].map((_, column) => Math.max(...table.map((row) => row[column].length)));
    lines.push('', `${label}:`, ...table.map((row) => `  ${row.map((cell, column) => (column ? cell.padStart(widths[column]) : cell.padEnd(widths[column]))).join('  ')}`));
  }
  if (summary.hasCost) lines.push('', COST_NOTE(summary.pricesCheckedOn));
  return lines.join('\n');
};

module.exports = { COST_NOTE, scanUsage, resetUsage, readIndex, summarizeUsage, formatUsage, readPrices, detectActivation, encodeProjectPath, candidateFolders, listTranscripts, readUsageLine, dayKey, defaultProjectsDir, INDEX_NAME, SEEN_NAME };
