// The server runs the janitor (`janitor.js --apply --report`) when an agent's row ends and every 10 minutes, one run at a time
// (janitor.js also holds a lock against its watcher, a gate and a hand run). Each run's end is a line of <state>/janitor.jsonl:
// { at, run: 'ok'|'failed'|'refused', trigger, reason }, and status() is what /api/state says of it. An ASK row becomes a
// decision card, once for as long as the janitor keeps asking (<state>/janitor-cards.json); when it stops asking about every row of
// a card, the card nobody answered is superseded. A service row is carded only when good runs at least 10 minutes apart, and every
// good one between them, ask about it: most of them pass by themselves (an agent still at work, a simulator just booted). A worktree
// row has been idle for a day and is carded at once. The rows due in one run share one card that names each (TASK-667: one night
// made 14 cards), and a row that has an open card of the janitor's, even one whose id a failed card.js did not print, gets no other.
// Off: janitor.auto or janitor.enabled.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { appendLine, updateJson } = require('./safe-write');
const { redact } = require('./redact');
const { decisionFacts, decisionFiles, decisionTitle, isClosedStatus } = require('./decisions');
const { envValue } = require('./env-names');
const { sleepWatch } = require('./gate-safety');
const i18n = require('./i18n-safe');

const MONITOR = path.join(__dirname, '..');
const REPORT_MARK = 'janitor-report ';
const RUN_EVERY_MS = 10 * 60 * 1000;
const RUN_TIMEOUT_MS = 5 * 60 * 1000;
const CARD_TIMEOUT_MS = 60 * 1000;
const SLEEP_SAMPLE_MS = 3000;
// A timer that fires this much later than planned means the machine slept: that run is skipped. It would start in one of the few
// seconds a closed Mac wakes now and then, freeze half-way and open cards while nobody is there. The next tick on time runs.
const LATE_MS = 60 * 1000;
const ROWS_PER_CARD = 20; // the rest on the next run
const NAMES_IN_TITLE = 80; // characters of names in a card's title; the summary names every row
const SERVICE_ASKED_FOR_MS = 10 * 60 * 1000;
const LOG_TAIL_BYTES = 64 * 1024;
const ENDED = ['done', 'failed', 'stopped'];
// The janitor was not let to do its work (a sandbox, a missing tool, another run), as against work that went wrong.
const REFUSED = /^refused:|EPERM|EACCES|not permitted|permission denied|sandbox|gave no answer|did not answer|is not installed/i;
const readJsonOr = (file) => { try { const value = JSON.parse(fs.readFileSync(file, 'utf8')); return value && typeof value === 'object' ? value : {}; } catch { return {}; } };
const resultOf = (problems) => (!problems.length ? 'ok' : problems.some((line) => REFUSED.test(line)) ? 'refused' : 'failed');
const nodeBinary = () => (fs.existsSync(process.execPath) ? process.execPath : 'node');
// The scripts run in config.root, where a config named by a relative path would be another file, or none: the one that was
// loaded is named by its full path. With no config named they find it from their folder, as before.
const childEnv = (config) => {
  if (!envValue('AGENTDESK_CONFIG')) return process.env;
  const { MONITOR_CONFIG: _old, ...env } = process.env;
  return { ...env, AGENTDESK_CONFIG: config.file };
};
// Why a card.js run failed, for the server's log: the first line it wrote on its error output, else how it ended. Never the error's own
// message: Node puts the whole command there, the card's JSON with its title and branch names (TASK-692).
const failureOf = ({ error, stderr }) => {
  const said = String(stderr || '').split('\n').map((line) => line.trim()).find(Boolean);
  if (said) return redact(said);
  if (!error) return 'no answer';
  if (error.killed) return 'stopped: it took too long';
  if (error.signal) return `ended by ${error.signal}`;
  if (Number.isInteger(error.code)) return `exit code ${error.code}, nothing on its error output`;
  return typeof error.code === 'string' && /^E[A-Z]+$/.test(error.code) ? error.code : 'it did not start';
};
// timeout counts the time the machine was awake (lib/gate-safety.js sleepWatch): a Mac that sleeps through a run, or through a
// card.js that has made its decision and not yet written its text, does not have it killed on waking (TASK-667: 13 runs and one
// card were killed so in one night). Node's timers go on while macOS sleeps, so the wall clock is sampled and its jumps left out.
const run = (args, { timeout = 0, now = Date.now, ...options }) => new Promise((resolve) => {
  let timer = null, stopped = false, child = null;
  const done = (error, stdout = '', stderr = '') => {
    clearInterval(timer);
    if (error && stopped) error.killed = true;
    resolve({ error, stdout: String(stdout), stderr: String(stderr) });
  };
  try { child = execFile(nodeBinary(), args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...options, windowsHide: true }, done); } catch (e) { done(e); return; }
  if (!timeout) return;
  const sampleMs = Math.min(SLEEP_SAMPLE_MS, Math.max(20, Math.floor(timeout / 4)));
  const watch = sleepWatch({ now, sampleMs });
  const startedAt = now();
  timer = setInterval(() => {
    watch.sample();
    if (now() - startedAt - watch.sleptMs() <= timeout || stopped) return;
    stopped = true;
    try { child.kill('SIGTERM'); } catch { /* gone already */ }
  }, sampleMs);
});

// How one run ended, from its report line; without one the janitor died before it could say.
const outcomeOf = ({ error, stdout, stderr }, limitMs = RUN_TIMEOUT_MS) => {
  const line = stdout.split('\n').reverse().find((one) => one.startsWith(REPORT_MARK));
  let report = null;
  try { report = line ? JSON.parse(line.slice(REPORT_MARK.length)) : null; } catch { /* cut off */ }
  if (report && !(error && report.result === 'ok')) return report;
  const why = error?.killed ? `stopped after ${limitMs / 1000}s awake` : stderr.trim().split('\n').pop() || error?.message || 'no report';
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

// A worktree row that holds work main does not have (TASK-691, decision-449: a card that said "clean up" seven worktrees with 21 to 223
// unmerged commits each). Such a card recommends nothing that removes: its first option is a look, and it says the branch stays.
// A row from before the reasons were kept (blockers missing) counts as holding work.
const WORK_KINDS = ['unmerged', 'changed', 'ignored'];
const holdsWork = (ask) => ask.kind === 'worktree' && (!Array.isArray(ask.blockers) || ask.blockers.some((kind) => WORK_KINDS.includes(kind)));
// on no branch: removing its folder leaves no branch, so the card does not say the branch stays
const detached = (ask) => ask.kind === 'worktree' && Array.isArray(ask.blockers) && ask.blockers.includes('detached');

// more: how many due rows wait beyond this card (named on the next one)
const cardFor = (asks, language, more = 0) => {
  const text = (key, vars) => i18n.translate(language, `server.janitor.${key}`, vars);
  const card = (title, summary, options, recommend) => ({ title, summary, task: 'none', startsNothing: true, options: options.map(([label, effect]) => ({ label, effect })), recommend });
  const nameOf = (ask) => (ask.kind === 'worktree' ? ask.name : `${text('kinds')[ask.name] || ask.name} (${ask.id || ''})`);
  if (asks.length > 1) {
    const names = [];
    for (const ask of asks) if (!names.length || [...names, nameOf(ask)].join(', ').length <= NAMES_IN_TITLE) names.push(nameOf(ask)); else break;
    const shown = `${names.join(', ')}${names.length < asks.length ? ` +${asks.length - names.length}` : ''}`;
    const list = asks.map((ask) => `${nameOf(ask)}: ${redact(ask.why)}`).join('; ');
    const vars = { n: asks.length, names: shown, list, more };
    const summary = `${text('card.many.summary', vars)}${more ? ` ${text('card.many.more', vars)}` : ''}`;
    const noBranch = asks.some(detached);
    if (asks.some(holdsWork)) {
      return card(text('card.many.workTitle', vars), summary, [
        [text('card.many.inspect'), text('card.many.inspectEffect')], [text('card.many.remove'), (noBranch ? text('card.many.removeEffectDetached') : text('card.many.removeEffect'))],
        [text('card.many.keep'), text('card.many.keepEffect')],
      ], text('card.many.recommendInspect'));
    }
    return card(text('card.many.title', vars), summary, [
      [text('card.many.clean'), (noBranch ? text('card.many.cleanEffectDetached') : text('card.many.cleanEffect'))], [text('card.many.keep'), text('card.many.keepEffect')],
    ], text('card.many.recommend'));
  }
  const [ask] = asks;
  const why = redact(ask.why);
  if (ask.kind === 'worktree') {
    const vars = { name: ask.name, why };
    // the title is the same either way: a card whose id was never read is found again by its title (askOfKey keeps no reasons)
    if (holdsWork(ask)) {
      return card(text('card.worktree.title', vars), text('card.worktree.summary', vars), [
        [text('card.worktree.inspect'), text('card.worktree.inspectEffect')], [text('card.worktree.remove'), (detached(ask) ? text('card.worktree.removeEffectDetached') : text('card.worktree.removeEffect'))],
        [text('card.worktree.keep'), text('card.worktree.keepEffect')],
      ], text('card.worktree.recommendInspect'));
    }
    return card(text('card.worktree.title', vars), text('card.worktree.summary', vars), [
      [text('card.worktree.finish'), (detached(ask) ? text('card.worktree.finishEffectDetached') : text('card.worktree.finishEffect'))], [text('card.worktree.keep'), text('card.worktree.keepEffect')],
    ], text('card.worktree.recommend'));
  }
  const vars = { name: text('kinds')[ask.name] || ask.name, id: ask.id || '', why };
  return card(text('card.service.title', vars), text('card.service.summary', vars), [
    [text('card.service.close'), text('card.service.closeEffect')], [text('card.service.keep'), text('card.service.keepEffect')],
  ], text('card.service.recommend'));
};

// The newest open decision with this very title that no row of the ledger holds: the janitor's own card, made by a card.js that then
// failed or printed no id it could read, or one the ledger lost. '' when there is none.
// titles: the open decisions by title, newest first, read once (openTitles) and again only after a card was made.
const openTitles = (backlogDir) => {
  const byTitle = new Map();
  const rows = [...decisionFiles(path.join(backlogDir, 'decisions')).keys()].map((id) => [id, Number((/^decision-(\d+)$/.exec(id) || [])[1])])
    .filter(([, n]) => n >= 0).sort((a, b) => b[1] - a[1]);
  for (const [id] of rows) {
    if (isClosedStatus(decisionFacts(backlogDir, id)?.status)) continue;
    const title = decisionTitle(backlogDir, id).trim();
    byTitle.set(title, [...(byTitle.get(title) || []), id]);
  }
  return byTitle;
};
const openCardTitled = (titles, title, held) => (titles.get(title.trim()) || []).find((id) => !held.has(id)) || '';
// The row a ledger key names, enough to rebuild its single card's title.
const askOfKey = (key) => {
  const [kind, name, ...rest] = String(key).split(':');
  if (kind === 'worktree') return { key, kind, name: [name, ...rest].join(':'), why: '' };
  if (kind === 'service') return { key, kind, name, id: rest.join(':'), why: '' };
  return null;
};

const createJanitorRuns = ({ config, stateDir, onChange = () => {}, script = path.join(MONITOR, 'janitor.js'), cardScript = path.join(MONITOR, 'card.js'), everyMs = RUN_EVERY_MS, now = Date.now, runTimeoutMs = RUN_TIMEOUT_MS, cardTimeoutMs = CARD_TIMEOUT_MS }) => {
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
      try { execFile('backlog', ['decision', 'edit', card, '-s', 'superseded'], { cwd: config.repo, timeout: CARD_TIMEOUT_MS, windowsHide: true }, resolve); } catch (e) { resolve(e); }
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
    // A card is superseded only when no row it holds is asked any more; a row that went is let go of either way.
    const goneKeys = good ? Object.keys(cards).filter((one) => !asked.has(one)) : [];
    const stillHeld = new Set(Object.entries(cards).filter(([one]) => asked.has(one)).map(([, entry]) => `${entry.card}|${entry.date}`));
    const tried = new Map(); // one card held by several gone rows is superseded once
    let titles = null;
    const titled = (title, held) => { titles = titles || openTitles(config.backlogDir); return openCardTitled(titles, title, held); };
    const allHeld = new Set(Object.values(cards).map((entry) => entry.card).filter(Boolean));
    for (const key of goneKeys) {
      let entry = cards[key];
      // its card was made but its id never read (task-625, decision-375): found by its title, or it would stay open for good
      if (!entry.card && askOfKey(key)) {
        const found = titled(cardFor([askOfKey(key)], config.language).title, allHeld);
        if (found) allHeld.add(found);
        if (found) entry = { ...entry, card: found, date: decisionFacts(config.backlogDir, found)?.date || '' };
      }
      const which = `${entry.card}|${entry.date}`;
      if (!entry.card || !stillHeld.has(which)) {
        if (!tried.has(which)) tried.set(which, await supersede(entry));
        if (!tried.get(which)) continue; // tried again on the next good run
      }
      updateJson(ledger, (state) => { const { [key]: _gone, ...rest } = state.cards || {}; return { ...state, cards: rest }; });
    }
    // A card found again by its title may never have had its text (card.js was stopped between the two, decision-383): written now.
    const textFor = async (card, input) => {
      if (!card || Object.hasOwn(readJsonOr(path.join(stateDir, 'details.json')), card)) return;
      const { title: _title, ...text } = input;
      const wrote = await run([cardScript, 'details', JSON.stringify({ id: card, ...text })], { cwd: config.root, env: childEnv(config), timeout: cardTimeoutMs, now });
      if (wrote.error) console.error(`janitor card failed: the text of ${card} was not written: ${failureOf(wrote)}`);
    };
    const heldCards = new Set(Object.values(cards).map((entry) => entry.card).filter(Boolean));
    const remember = (keys, card) => {
      if (card) heldCards.add(card);
      const date = (card && decisionFacts(config.backlogDir, card)?.date) || '';
      const at = new Date().toISOString();
      updateJson(ledger, (state) => {
        const seenNow = { ...state.seen };
        for (const key of keys) delete seenNow[key];
        return { cards: { ...state.cards, ...Object.fromEntries(keys.map((key) => [key, { card, date, at }])) }, seen: seenNow };
      });
    };
    let due = asks.filter((ask) => !cards[ask.key] && (ask.kind === 'worktree' || (good && startedAt - Date.parse(seen[ask.key]) >= SERVICE_ASKED_FOR_MS)));
    const adopted = [];
    // a row whose own card is open already, made before its id was known: that card is its card
    due = due.filter((ask) => {
      const input = cardFor([ask], config.language);
      const card = titled(input.title, heldCards);
      if (card) { remember([ask.key], card); adopted.push([card, input]); }
      return !card;
    });
    for (const [card, input] of adopted) await textFor(card, input);
    if (!due.length) return;
    // One open janitor card at a time (TASK-667: 84 rows waiting made a card of 20 every run). While one is unanswered, the rows wait
    // here and get their card after it is answered or superseded.
    const ledgerNow = readJsonOr(ledger).cards || {};
    const stillOpen = [...new Map(Object.values(ledgerNow).filter((entry) => entry.card).map((entry) => [entry.card, entry])).values()]
      .some(({ card, date }) => { const facts = decisionFacts(config.backlogDir, card); return facts && facts.date === date && !isClosedStatus(facts.status); });
    if (stillOpen) return;
    const more = Math.max(0, due.length - ROWS_PER_CARD);
    due = due.slice(0, ROWS_PER_CARD);
    const input = cardFor(due, config.language, more);
    const made = await run([cardScript, 'decision', JSON.stringify(input)], { cwd: config.root, env: childEnv(config), timeout: cardTimeoutMs, now });
    let card = made.error ? '' : (/decision-\d+/i.exec(made.stdout) || [''])[0].toLowerCase();
    if (made.error) console.error(`janitor card failed: ${failureOf(made)}`);
    // card.js may have made it and then failed, or printed nothing that could be read: the card is looked for by its title
    titles = null; // a card may have been made: read again
    if (!card) {
      card = titled(input.title, heldCards);
      if (card) await textFor(card, input);
    }
    if (card || !made.error) remember(due.map((ask) => ask.key), card);
  };

  const once = async (trigger) => {
    const startedAt = now();
    const outcome = outcomeOf(await run([script, '--apply', '--report'], { cwd: config.root, env: childEnv(config), timeout: runTimeoutMs, now }), runTimeoutMs);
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
  let skipped = null;
  const start = () => {
    if (!on) return;
    let lastTickAt = now();
    timer = setInterval(() => {
      const at = now();
      const late = at - lastTickAt - everyMs;
      lastTickAt = at;
      if (late > Math.max(LATE_MS, everyMs)) { skipped = { at: new Date(at).toISOString(), why: `the timer fired ${Math.round(late / 1000)}s late: the machine slept` }; return; }
      trigger('timer');
    }, everyMs);
    timer.unref();
  };
  const stop = () => { clearInterval(timer); again = ''; return running; };
  const status = () => ({ on, running: Boolean(running), last, lastOkAt, lastAgentEndedAt, ...(skipped ? { skipped } : {}) });
  return { see, start, stop, status, trigger };
};

module.exports = { createJanitorRuns, cardFor, resultOf, outcomeOf, REPORT_MARK, RUN_EVERY_MS };
