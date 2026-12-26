// The owner's card for a gate that has waited for the load too long (decision-220): after CARD_AFTER_MS (30 min) of waiting for the load
// to fall under the gate's line, verify.js opens ONE decision card (card.js decision, the path every decision card takes) that names the
// gate, how long it has waited and the load now, with two options: start this gate now, or keep waiting for a safe load.
//   start now  that gate starts at once, this once (the wait ends; nothing else changes)
//   wait       it keeps waiting, and this gate run gets no second card
//   the load falls under the line before an answer: the gate starts and the card is closed as superseded, with a feed line.
// The answer is the owner's click on the card: a `decide` line in state/requests.jsonl (the server writes it) whose note is the option.
// The state machine takes its tools as arguments, so the tests drive it without a backlog, a server or a clock.
const fs = require('fs');
const path = require('path');

const CARD_AFTER_MS = 30 * 60 * 1000;

// createLoadCard({ open, answer, supersede, feed, afterMs }):
//   open({ waitedMs, load, limit }) -> card id ('' when it could not be made: tried once, then never again for this run)
//   answer(id) -> 'start' | 'wait' | ''      supersede(id)      feed(kind, text), in the language of translate(language, key, vars)
// poll({ over, waitedMs, load, limit }) -> true when the gate may start now despite the load (the owner said so).
// over: the load is above the line now. Call settle() when the wait ends for any reason.
const createLoadCard = ({ open, answer, supersede, feed = () => {}, translate = (_language, key) => key, language = 'en', task = '', afterMs = CARD_AFTER_MS }) => {
  let id = '';
  let tried = false;
  let said = ''; // 'start' | 'wait'
  const poll = ({ over, waitedMs, load, limit }) => {
    if (!over) return false;
    if (said === 'start') return true;
    if (!tried && waitedMs >= afterMs) {
      tried = true;
      try { id = open({ waitedMs, load, limit }) || ''; } catch { id = ''; }
      if (id) feed('need', translate(language, 'lguard.feed.cardOpen', { id: task, card: id }));
    }
    if (id && !said) {
      let got = '';
      try { got = answer(id); } catch { got = ''; }
      if (got === 'start') { said = 'start'; feed('info', translate(language, 'lguard.feed.cardStart', { id: task, card: id })); return true; }
      if (got === 'wait') said = 'wait';
    }
    return false;
  };
  // the wait is over: a card nobody answered has nothing left to ask
  const settle = () => {
    if (!id || said) return;
    said = 'superseded';
    try { supersede(id); } catch { /* the card stays; the owner's click on it then changes nothing */ }
    feed('info', translate(language, 'lguard.feed.cardSuperseded', { id: task, card: id }));
  };
  return { poll, settle, state: () => ({ id, tried, said }) };
};

// The owner's answer to card `id` from requests.jsonl: the newest `decide` click on it, matched to the labels the card was made with.
const answerFrom = (requestsFile, id, labels) => {
  let text = '';
  try { text = fs.readFileSync(requestsFile, 'utf8'); } catch { return ''; }
  const merged = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); if (r && r.id) merged.set(r.id, { ...(merged.get(r.id) || {}), ...r }); } catch { /* half written */ }
  }
  const clicks = [...merged.values()].filter((r) => r.type === 'decide' && r.target === id).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const last = clicks.at(-1);
  if (!last) return '';
  const said = String(last.note || '').trim();
  if (said === labels.start) return 'start';
  if (said === labels.wait) return 'wait';
  return last.choice === 'rejected' ? 'wait' : '';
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
      const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'card.js'), 'decision', JSON.stringify(card)], { env, encoding: 'utf8', timeout: 60000 });
      return (/decision-\d+/.exec(String(run.stdout || '')) || [])[0] || '';
    },
    answer: (id) => answerFrom(path.join(config.stateDir, 'requests.jsonl'), id, labels),
    supersede: (id) => { spawnSync('backlog', ['decision', 'edit', id, '-s', 'superseded'], { cwd: config.repo, encoding: 'utf8', timeout: 60000, stdio: 'ignore' }); },
  };
};

module.exports = { createLoadCard, answerFrom, systemCard, CARD_AFTER_MS };
