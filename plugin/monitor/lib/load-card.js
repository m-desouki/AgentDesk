// The owner's card for a gate that has waited for the load too long (decision-220): after CARD_AFTER_MS (30 min) of waiting for the load
// to fall under the gate's line, verify.js opens ONE decision card (card.js decision, the path every decision card takes) that names the
// gate, how long it has waited and the load now, with two options: start this gate now, or keep waiting for a safe load.
//   start now  that gate starts at once, this once (the wait ends; nothing else changes)
//   wait       it keeps waiting, and this gate run gets no second card
//   the load falls under the line before an answer: the gate starts and the card is closed as superseded, with a feed line.
// The answer is the owner's click on the card: a `decide` line in state/requests.jsonl that the running server vouches it wrote
// (/api/requests/issued, as the button watcher asks), whose note names the option.
// The state machine takes its tools as arguments, so the tests drive it without a backlog, a server or a clock.
const fs = require('fs');
const path = require('path');
const { startMs, startOf: platformStartOf, sameStart, START_FORMAT } = require('./platform');
const { pidAlive } = require('./pid-alive');

const CARD_AFTER_MS = 30 * 60 * 1000;

// createLoadCard({ open, answer, supersede, feed, remember, forget, afterMs }):
//   open({ waitedMs, load, limit }) -> card id ('' when it could not be made: tried once, then never again for this run)
//   answer(id) -> 'start' | 'wait' | 'unclear' | ''   supersede(id)   feed(kind, text), in the language of translate(language, key, vars)
//   remember(id) / forget(): the card on disk with this gate's pid and start time, so a gate killed while it waits leaves a card that
//   the server (or the next run of the same gate) closes (sweepOrphans)
// poll({ over, waitedMs, load, limit }) -> true when the gate may start now despite the load (the owner said so).
// over: the load is above the line now. Call settle() when the wait ends for any reason.
const createLoadCard = ({ open, answer, supersede, feed = () => {}, remember = () => {}, forget = () => {}, translate = (_language, key) => key, language = 'en', task = '', afterMs = CARD_AFTER_MS }) => {
  let id = '';
  let tried = false;
  let said = ''; // 'start' | 'wait' | 'superseded'
  let unclearSaid = false;
  const poll = ({ over, waitedMs, load, limit }) => {
    if (!over) return false;
    if (said === 'start') return true;
    if (!tried && waitedMs >= afterMs) {
      tried = true;
      try { id = open({ waitedMs, load, limit }) || ''; } catch { id = ''; }
      if (id) { try { remember(id); } catch { /* only the orphan sweep goes without it */ } feed('need', translate(language, 'lguard.feed.cardOpen', { id: task, card: id })); }
    }
    if (id && !said) {
      let got = '';
      try { got = answer(id); } catch { got = ''; }
      if (got === 'start') { said = 'start'; forget(); feed('info', translate(language, 'lguard.feed.cardStart', { id: task, card: id })); return true; }
      if (got === 'wait') { said = 'wait'; forget(); }
      if (got === 'unclear' && !unclearSaid) { unclearSaid = true; feed('warn', translate(language, 'lguard.feed.cardUnclear', { id: task, card: id })); }
    }
    return false;
  };
  // the wait is over: a card nobody answered has nothing left to ask
  const settle = () => {
    if (!id || said) return;
    said = 'superseded';
    try { supersede(id); } catch { /* the card stays; the owner's click on it then changes nothing */ }
    try { forget(); } catch { /* the sweep finds the card closed */ }
    feed('info', translate(language, 'lguard.feed.cardSuperseded', { id: task, card: id }));
  };
  return { poll, settle, state: () => ({ id, tried, said }) };
};

// Which option a click took. The page sends the option's label as the note; a reply typed on the card goes in "comment", and a
// combinable card lists labels with "; ". The label is matched, not the exact note, so words around it do not hide the choice.
const optionOf = (click, labels) => {
  const said = String(click.note || '').trim();
  const parts = said.split(/;\s*/).map((part) => part.trim());
  const start = parts.includes(labels.start);
  const wait = parts.includes(labels.wait);
  if (start && !wait) return 'start';
  if (wait && !start) return 'wait';
  if (!said && click.choice === 'rejected') return 'wait';
  return 'unclear';
};

// The newest `decide` clicks on card `id` in requests.jsonl (merged per id), newest last. Only candidates: a line in this file is the
// owner's click only when the running server vouches that it wrote it (vouched below).
const clicksFrom = (requestsFile, id) => {
  let text = '';
  try { text = fs.readFileSync(requestsFile, 'utf8'); } catch { return []; }
  const merged = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); if (r && typeof r.id === 'string') merged.set(r.id, { ...(merged.get(r.id) || {}), ...r }); } catch { /* half written */ }
  }
  return [...merged.values()].filter((r) => r.type === 'decide' && r.target === id).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
};

// The owner's answer: the newest click the server vouches for, read from the server's own copy (lib/issued-ledger.js). ask(ids) ->
// { known: Set, requests } or { unreachable }: unvouched, or no server to ask, is no answer (the gate keeps waiting, quietly).
const answerFrom = (requestsFile, id, labels, ask) => {
  const clicks = clicksFrom(requestsFile, id);
  if (!clicks.length) return '';
  const answer = ask(clicks.map((click) => click.id));
  if (!answer || answer.unreachable || !answer.known) return '';
  const vouched = clicks.filter((click) => answer.known.has(click.id)).at(-1);
  if (!vouched) return '';
  const copy = answer.requests?.[vouched.id];
  if (!copy || copy.type !== 'decide' || copy.target !== id) return '';
  return optionOf(copy, labels);
};

// The cards of gates that wait now: <state>/run/load-cards/<ID>.json = { card, task, pid, start, startFormat }. start is the gate's start time
// as lib/platform reads it (startFormat: in C and UTC); a file of an older version has no startFormat and holds the gate's local time.
const cardsDir = (stateDir) => path.join(stateDir, 'run', 'load-cards');
const GATE_ID = /^(?:MAIN|TASK-\d+(?:\.\d+)*)$/;
const cardFile = (stateDir, task) => path.join(cardsDir(stateDir), `${task}.json`);
const rememberCard = (stateDir, entry) => {
  if (!GATE_ID.test(entry.task)) return;
  fs.mkdirSync(cardsDir(stateDir), { recursive: true });
  const file = cardFile(stateDir, entry.task);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ ...entry, ...(entry.start && { startFormat: START_FORMAT }) }));
  fs.renameSync(`${file}.tmp`, file);
};
const forgetCard = (stateDir, task) => { try { fs.rmSync(cardFile(stateDir, task), { force: true }); } catch { /* gone */ } };

// Is decision `card` really the open load card of gate `task`, made after that gate started? A file in run/load-cards/ is only a claim
// (anything that writes the state folder can write one), so the decision itself must say so: its own title is this code's title for
// that gate id, its explanation (details.json) offers exactly this code's two options, it is still open, and the backlog dated it no
// earlier than the minute the gate started. Anything else is never closed: only the file goes.
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const titlePattern = (template, task) => new RegExp(`^${template.split(/(\{\w+\})/).map((part) => (part === '{id}' ? literal(task) : /^\{\w+\}$/.test(part) ? '.+' : literal(part))).join('')}$`);
// Is the gate that left a card still the process of this number? format: how `start` was written (sameStart). A card file without a start time
// proves no gate. Where the two cannot be told apart (another language, `ps` gives no answer) it runs: an open card is not closed on a guess.
const gateRuns = (pid, start, format = '', { startOf = platformStartOf } = {}) => pidAlive(pid) && Boolean(start) && sameStart(start, startOf(pid), format) !== false;

// How the remembered start time of this gate was written (its file is still there while it is swept): '' for an older version's.
const formatOf = (stateDir, task, gateStart) => {
  try { const entry = JSON.parse(fs.readFileSync(cardFile(stateDir, task), 'utf8')); return entry.start === gateStart ? String(entry.startFormat || '') : ''; } catch { return ''; }
};
const isLoadCard = ({ backlogDir, stateDir, card, task, gateStart, translate, language }) => {
  const decisions = require('./decisions');
  const name = decisions.decisionFile(backlogDir, card);
  if (!name) return false;
  const text = require('./project-file').readFolderFile(path.join(backlogDir, 'decisions'), name);
  if (text === null) return false;
  const { parseFrontmatter, fieldOf } = require('./frontmatter');
  const front = parseFrontmatter(text);
  if (decisions.isClosedStatus(fieldOf(front, 'status'))) return false;
  const title = String(fieldOf(front, 'title') || '').trim();
  if (!titlePattern(translate(language, 'lcard.title'), task).test(title)) return false;
  let details = null;
  try { details = JSON.parse(fs.readFileSync(path.join(stateDir, 'details.json'), 'utf8'))[card]; } catch { return false; }
  const labels = (details && Array.isArray(details.options) ? details.options : []).map((option) => String(option?.label || ''));
  if (labels.length !== 2 || labels[0] !== translate(language, 'lcard.start') || labels[1] !== translate(language, 'lcard.wait')) return false;
  const made = require('./backlog-time').timeOf(fieldOf(front, 'date'));
  const started = startMs(gateStart, formatOf(stateDir, task, gateStart));
  return Number.isFinite(made) && Number.isFinite(started) && made >= Math.floor(started / 60000) * 60000;
};

// Cards whose gate is gone (killed while it waited): closed as superseded, with a feed line, once the decision proves it is that gate's
// load card (isLoadCard: proven(card, task, start)); otherwise only the file goes. alive(pid, start, startFormat) says whether that process still runs;
// only: one gate id (the next run of that gate), or every card (the server).
const sweepOrphans = ({ stateDir, alive, supersede, proven = () => false, feed = () => {}, translate = (_language, key) => key, language = 'en', only = '' }) => {
  let names = [];
  try { names = fs.readdirSync(cardsDir(stateDir)).filter((name) => name.endsWith('.json')); } catch { return []; }
  const swept = [];
  for (const name of names) {
    const task = name.slice(0, -'.json'.length);
    if (!GATE_ID.test(task) || (only && task !== only)) continue;
    let entry = null;
    try { entry = JSON.parse(fs.readFileSync(path.join(cardsDir(stateDir), name), 'utf8')); } catch { entry = null; }
    const card = entry && /^decision-\d+$/.test(String(entry.card)) ? entry.card : '';
    if (card && entry.task === task && Number.isInteger(entry.pid) && entry.pid > 1 && alive(entry.pid, entry.start, entry.startFormat)) continue;
    let real = false;
    try { real = Boolean(card) && proven(card, task, entry.start); } catch { real = false; }
    if (real) {
      try { supersede(card); } catch { /* the card stays; its click then changes nothing */ }
      feed('info', translate(language, 'lguard.feed.cardOrphan', { id: task, card }));
      swept.push(card);
    }
    forgetCard(stateDir, task);
  }
  return swept;
};

// /api/requests/issued asked from synchronous code (the gate's load wait sleeps synchronously): a short child process.
const askIssuedSync = (port) => (ids) => {
  const { spawnSync } = require('child_process');
  if (!Number.isInteger(Number(port)) || !ids.every((id) => /^[0-9a-f]{8,32}$/.test(id))) return { unreachable: 'no port or a bad id' };
  const script = `require(${JSON.stringify(path.join(__dirname, 'issued-check.js'))}).askIssued(${Number(port)}, ${JSON.stringify(ids)}).then((a) => process.stdout.write(JSON.stringify(a.known ? { known: [...a.known], requests: a.requests } : a)))`;
  const run = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 5000, windowsHide: true });
  try { const answer = JSON.parse(run.stdout); return answer.known ? { known: new Set(answer.known), requests: answer.requests } : { unreachable: answer.unreachable || 'no answer' }; }
  catch { return { unreachable: 'no answer' }; }
};

// The real tools, for verify.js. Every text is the project's language, from i18n.js.
const systemCard = ({ config, task, translate, minutesText }) => {
  const { spawnSync } = require('child_process');
  const labels = { start: translate(config.language, 'lcard.start'), wait: translate(config.language, 'lcard.wait') };
  const env = { ...process.env, AGENTDESK_CONFIG: config.file };
  return {
    labels,
    open: ({ waitedMs, load, limit }) => {
      const vars = { id: task, waited: minutesText(waitedMs / 1000), load: Number(load).toFixed(1), limit };
      const card = {
        title: translate(config.language, 'lcard.title', vars),
        summary: translate(config.language, 'lcard.summary', vars),
        options: [{ label: labels.start, effect: translate(config.language, 'lcard.startEffect', vars) }, { label: labels.wait, effect: translate(config.language, 'lcard.waitEffect', vars) }],
        combinable: false,
        task: 'none',
        startsNothing: true,
      };
      const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'card.js'), 'decision', JSON.stringify(card)], { env, encoding: 'utf8', timeout: 60000, windowsHide: true });
      return (/decision-\d+/.exec(String(run.stdout || '')) || [])[0] || '';
    },
    answer: (id) => answerFrom(path.join(config.stateDir, 'requests.jsonl'), id, labels, askIssuedSync(config.port)),
    supersede: (id) => { spawnSync('backlog', ['decision', 'edit', id, '-s', 'superseded'], { cwd: config.repo, encoding: 'utf8', timeout: 60000, stdio: 'ignore', windowsHide: true }); },
  };
};

module.exports = { isLoadCard, titlePattern, createLoadCard, answerFrom, optionOf, systemCard, sweepOrphans, rememberCard, forgetCard, gateRuns, cardFile, askIssuedSync, CARD_AFTER_MS };
