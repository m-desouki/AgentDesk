// The server runs the janitor (`janitor.js --apply --report`) when an agent's row ends and every 10 minutes, one run at a time
// (janitor.js also holds a lock against its watcher, a gate and a hand run). Each run's end is a line of <state>/janitor.jsonl:
// { at, run: 'ok'|'failed'|'refused', trigger, reason }, and status() is what /api/state says of it. An ASK row becomes a
// decision card, once for as long as the janitor keeps asking (<state>/janitor-cards.json). Off: janitor.auto or janitor.enabled.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { appendLine, updateJson } = require('./safe-write');
const { redact } = require('./redact');
const i18n = require('./i18n-safe');

const MONITOR = path.join(__dirname, '..');
const REPORT_MARK = 'janitor-report ';
const RUN_EVERY_MS = 10 * 60 * 1000;
const RUN_TIMEOUT_MS = 5 * 60 * 1000;
const CARD_TIMEOUT_MS = 60 * 1000;
const CARDS_PER_RUN = 5; // the rest on the next run
const LOG_TAIL_BYTES = 64 * 1024;
const ENDED = ['done', 'failed', 'stopped'];
// The janitor was not let to do its work (a sandbox, a missing tool, another run), as against work that went wrong.
const REFUSED = /^refused:|EPERM|EACCES|not permitted|permission denied|sandbox|gave no answer|did not answer|is not installed/i;
const resultOf = (problems) => (!problems.length ? 'ok' : problems.some((line) => REFUSED.test(line)) ? 'refused' : 'failed');
const nodeBinary = () => (fs.existsSync(process.execPath) ? process.execPath : 'node');
const run = (args, options) => new Promise((resolve) => {
  const done = (error, stdout = '', stderr = '') => resolve({ error, stdout: String(stdout), stderr: String(stderr) });
  try { execFile(nodeBinary(), args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...options }, done); } catch (e) { done(e); }
});

// How one run ended, from its report line; without one the janitor died before it could say.
const outcomeOf = ({ error, stdout, stderr }) => {
  const line = stdout.split('\n').reverse().find((one) => one.startsWith(REPORT_MARK));
  let report = null;
  try { report = line ? JSON.parse(line.slice(REPORT_MARK.length)) : null; } catch { /* cut off */ }
  if (report && !(error && report.result === 'ok')) return report;
  const why = error?.killed ? `stopped after ${RUN_TIMEOUT_MS / 1000}s` : stderr.trim().split('\n').pop() || error?.message || 'no report';
  return { result: resultOf([why]), reason: redact(why).slice(0, 300), asks: [] };
};

// The newest run line, and the newest one that went well, from the end of the log (a restarted server keeps what it knew).
const readLog = (file) => {
  let text = '';
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const { size } = fs.fstatSync(fd);
      const buffer = Buffer.alloc(Math.min(size, LOG_TAIL_BYTES));
      text = buffer.subarray(0, fs.readSync(fd, buffer, 0, buffer.length, size - buffer.length)).toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch { /* no run yet */ }
  let last = null, lastOkAt = '';
  for (const line of text.split('\n')) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (!row?.run) continue;
    last = { at: row.at, result: row.run, trigger: row.trigger, ...(row.reason ? { reason: row.reason } : {}) };
    if (row.run === 'ok') lastOkAt = row.at;
  }
  return { last, lastOkAt };
};

const cardFor = (ask, language) => {
  const text = (key, vars) => i18n.translate(language, `server.janitor.${key}`, vars);
  const why = redact(ask.why);
  const card = (title, summary, options, recommend) => ({ title, summary, task: 'none', startsNothing: true, options: options.map(([label, effect]) => ({ label, effect })), recommend });
  if (ask.kind === 'worktree') {
    const vars = { name: ask.name, why };
    return card(text('card.worktree.title', vars), text('card.worktree.summary', vars), [
      [text('card.worktree.finish'), text('card.worktree.finishEffect')], [text('card.worktree.keep'), text('card.worktree.keepEffect')],
    ], text('card.worktree.recommend'));
  }
  const vars = { name: text('kinds')[ask.name] || ask.name, id: ask.id || '', why };
  return card(text('card.service.title', vars), text('card.service.summary', vars), [
    [text('card.service.close'), text('card.service.closeEffect')], [text('card.service.keep'), text('card.service.keepEffect')],
  ], text('card.service.recommend'));
};

const createJanitorRuns = ({ config, stateDir, onChange = () => {}, script = path.join(MONITOR, 'janitor.js'), cardScript = path.join(MONITOR, 'card.js'), everyMs = RUN_EVERY_MS }) => {
  const on = config.janitor.enabled && config.janitor.auto;
  const log = path.join(stateDir, 'janitor.jsonl');
  const ledger = path.join(stateDir, 'janitor-cards.json');
  let { last, lastOkAt } = readLog(log);
  let running = null;
  let again = '';
  let seen = null; // the ended rows already known; null until the first look, which starts nothing
  let lastAgentEndedAt = '';

  const openCards = async ({ result, asks = [] }) => {
    let known = {};
    updateJson(ledger, (state) => {
      const now = new Set(asks.map((ask) => ask.key));
      // a run that did not go well may not have seen everything: nothing is forgotten on it
      known = Object.fromEntries(Object.entries(state.cards || {}).filter(([key]) => result !== 'ok' || now.has(key)));
      return { cards: known };
    });
    for (const ask of asks.filter((one) => !known[one.key]).slice(0, CARDS_PER_RUN)) {
      const made = await run([cardScript, 'decision', JSON.stringify(cardFor(ask, config.language))], { cwd: config.root, timeout: CARD_TIMEOUT_MS });
      if (made.error) { console.error(`janitor card failed: ${redact(made.stderr.trim().split('\n')[0] || made.error.message)}`); continue; }
      const card = (/decision-\d+/i.exec(made.stdout) || [''])[0];
      updateJson(ledger, (state) => ({ cards: { ...state.cards, [ask.key]: { card, at: new Date().toISOString() } } }));
    }
  };

  const once = async (trigger) => {
    const outcome = outcomeOf(await run([script, '--apply', '--report'], { cwd: config.root, timeout: RUN_TIMEOUT_MS }));
    const at = new Date().toISOString();
    if (outcome.result !== 'ok' && outcome.reason !== last?.reason) console.error(`janitor run failed: ${outcome.result}: ${outcome.reason}`);
    last = { at, result: outcome.result, trigger, ...(outcome.reason ? { reason: outcome.reason } : {}) };
    if (outcome.result === 'ok') lastOkAt = at;
    appendLine(log, { at, run: outcome.result, trigger, ...(outcome.reason ? { reason: outcome.reason } : {}) });
    await openCards(outcome);
  };

  // One at a time: what asks for a run while one is at work gets one run after it, however many asked.
  const trigger = (why) => {
    if (!on) return null;
    if (running) { again = why; return running; }
    running = (async () => {
      for (let next = why; next; next = again) {
        again = '';
        try { await once(next); } catch (e) { console.error(`janitor run failed: ${e && e.message}`); }
      }
      running = null;
      onChange();
    })();
    return running;
  };

  // agents.json's rows as the server reads them: a row that has ended since the last look starts a run.
  const see = (rows) => {
    const ended = Object.entries(rows || {}).filter(([, row]) => row && ENDED.includes(row.status));
    const keys = new Set(ended.map(([id, row]) => `${id}|${row.endedAt || ''}`));
    for (const [, row] of ended) if (String(row.endedAt || '') > lastAgentEndedAt) lastAgentEndedAt = String(row.endedAt);
    const isNew = seen && [...keys].some((key) => !seen.has(key));
    seen = keys;
    if (isNew) trigger('agent-ended');
  };

  let timer = null;
  const start = () => { if (on) { timer = setInterval(() => trigger('timer'), everyMs); timer.unref(); } };
  const stop = () => { clearInterval(timer); again = ''; return running; };
  const status = () => ({ on, running: Boolean(running), last, lastOkAt, lastAgentEndedAt });
  return { see, start, stop, status, trigger };
};

module.exports = { createJanitorRuns, resultOf, outcomeOf, REPORT_MARK, RUN_EVERY_MS };
