// The server runs the janitor (`janitor.js --apply --report`) when an agent's row ends and every 10 minutes, one run at a time
// (janitor.js also holds a lock against its watcher, a gate and a hand run). Each run's end is a line of <state>/janitor.jsonl:
// { at, run: 'ok'|'failed'|'refused', trigger, reason }, and status() is what /api/state says of it. An ASK row becomes a
// decision card, once for as long as the janitor keeps asking (<state>/janitor-cards.json); when it stops asking, the card nobody
// answered is superseded. A service row is carded only when good runs at least 10 minutes apart, and every good one between them,
// ask about it: most of them pass by themselves (an agent still at work, a simulator just booted). A worktree row has been idle
// for a day and is carded at once.
// Off: janitor.auto or janitor.enabled.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { appendLine, updateJson } = require('./safe-write');
const { redact } = require('./redact');
const { decisionFacts, isClosedStatus } = require('./decisions');
const { envValue } = require('./env-names');
const i18n = require('./i18n-safe');

const MONITOR = path.join(__dirname, '..');
const REPORT_MARK = 'janitor-report ';
const RUN_EVERY_MS = 10 * 60 * 1000;
const RUN_TIMEOUT_MS = 5 * 60 * 1000;
const CARD_TIMEOUT_MS = 60 * 1000;
const CARDS_PER_RUN = 5; // the rest on the next run
const SERVICE_ASKED_FOR_MS = 10 * 60 * 1000;
const LOG_TAIL_BYTES = 64 * 1024;
const ENDED = ['done', 'failed', 'stopped'];
// The janitor was not let to do its work (a sandbox, a missing tool, another run), as against work that went wrong.
const REFUSED = /^refused:|EPERM|EACCES|not permitted|permission denied|sandbox|gave no answer|did not answer|is not installed/i;
const resultOf = (problems) => (!problems.length ? 'ok' : problems.some((line) => REFUSED.test(line)) ? 'refused' : 'failed');
const nodeBinary = () => (fs.existsSync(process.execPath) ? process.execPath : 'node');
// The scripts run in config.root, where a config named by a relative path would be another file, or none: the one that was
// loaded is named by its full path. With no config named they find it from their folder, as before.
const childEnv = (config) => {
  if (!envValue('AGENTDESK_CONFIG')) return process.env;
  const { MONITOR_CONFIG: _old, ...env } = process.env;
  return { ...env, AGENTDESK_CONFIG: config.file };
};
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

const createJanitorRuns = ({ config, stateDir, onChange = () => {}, script = path.join(MONITOR, 'janitor.js'), cardScript = path.join(MONITOR, 'card.js'), everyMs = RUN_EVERY_MS, now = Date.now }) => {
  const on = config.janitor.enabled && config.janitor.auto;
  const log = path.join(stateDir, 'janitor.jsonl');
  const ledger = path.join(stateDir, 'janitor-cards.json');
  let { last, lastOkAt } = readLog(log);
  let running = null;
  let again = '';
  let seen = null; // the ended rows already known; null until the first look, which starts nothing
  let lastAgentEndedAt = '';

  // True once nothing is left to close. Only the janitor's own card, still unanswered: an id that was given again has another date.
  const supersede = async ({ card, date }) => {
    const facts = card ? decisionFacts(config.backlogDir, card) : null;
    if (!facts || facts.date !== date || isClosedStatus(facts.status)) return true;
    const error = await new Promise((resolve) => {
      try { execFile('backlog', ['decision', 'edit', card, '-s', 'superseded'], { cwd: config.repo, timeout: CARD_TIMEOUT_MS }, resolve); } catch (e) { resolve(e); }
    });
    if (error) console.error(`janitor card failed: ${card} was not superseded: ${redact(error.message.split('\n')[0])}`);
    return !error;
  };

  // The ledger: cards = the rows that have their card, seen = since when good runs in a row have asked about the others.
  const openCards = async ({ result, asks = [] }, startedAt) => {
    const good = result === 'ok'; // a run that did not go well may not have seen everything: nothing is forgotten or counted on it
    const asked = new Set(asks.map((ask) => ask.key));
    const since = new Date(startedAt).toISOString();
    let cards = {}, seen = {};
    updateJson(ledger, (state) => {
      cards = state.cards || {};
      seen = good ? Object.fromEntries(asks.filter((ask) => !cards[ask.key]).map((ask) => [ask.key, state.seen?.[ask.key] || since])) : state.seen || {};
      return { cards, seen };
    });
    for (const [key, entry] of good ? Object.entries(cards).filter(([one]) => !asked.has(one)) : []) {
      if (!(await supersede(entry))) continue; // tried again on the next good run
      updateJson(ledger, (state) => { const { [key]: _gone, ...rest } = state.cards || {}; return { ...state, cards: rest }; });
    }
    const due = asks.filter((ask) => !cards[ask.key] && (ask.kind === 'worktree' || (good && startedAt - Date.parse(seen[ask.key]) >= SERVICE_ASKED_FOR_MS)));
    for (const ask of due.slice(0, CARDS_PER_RUN)) {
      const made = await run([cardScript, 'decision', JSON.stringify(cardFor(ask, config.language))], { cwd: config.root, env: childEnv(config), timeout: CARD_TIMEOUT_MS });
      if (made.error) { console.error(`janitor card failed: ${redact(made.stderr.trim().split('\n')[0] || made.error.message)}`); continue; }
      const card = (/decision-\d+/i.exec(made.stdout) || [''])[0];
      const date = (card && decisionFacts(config.backlogDir, card)?.date) || '';
      updateJson(ledger, (state) => {
        const { [ask.key]: _carded, ...others } = state.seen || {};
        return { cards: { ...state.cards, [ask.key]: { card, date, at: new Date().toISOString() } }, seen: others };
      });
    }
  };

  const once = async (trigger) => {
    const startedAt = now();
    const outcome = outcomeOf(await run([script, '--apply', '--report'], { cwd: config.root, env: childEnv(config), timeout: RUN_TIMEOUT_MS }));
    const at = new Date().toISOString();
    if (outcome.result !== 'ok' && outcome.reason !== last?.reason) console.error(`janitor run failed: ${outcome.result}: ${outcome.reason}`);
    last = { at, result: outcome.result, trigger, ...(outcome.reason ? { reason: outcome.reason } : {}) };
    if (outcome.result === 'ok') lastOkAt = at;
    appendLine(log, { at, run: outcome.result, trigger, ...(outcome.reason ? { reason: outcome.reason } : {}) });
    await openCards(outcome, startedAt);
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
