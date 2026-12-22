#!/usr/bin/env node
// Is the list "Ready now" useful? Three numbers from its log (ready-log.jsonl) and the recorded agents and gates. Reads only.
//   node monitor/ready-stats.js [--days 14] [--json]
// Gate starts come from the log too: gate-runs.json keeps only the last runs that passed.
//   1. top three: of the starts that were on the list, how many were among its first three (target: at least 70%)
//   2. wrong items: listed though a dependency was open, or though the task's next recorded start was a later step, so the
//      listed one was already done (target: at most 5%)
//   3. reads: agent starts that came within 15 minutes after the coordinator read the list (target: at least 50%)
const fs = require('fs');
const path = require('path');
const { loadConfigOrExit } = require('./lib/config');
const { readLog } = require('./lib/scheduler/ready-log');
const { cliCommand } = require('./lib/cli-command');
const { movesTask } = require('./lib/task-stage');

const TOP = 3;
const READ_WINDOW_MS = 15 * 60 * 1000;
const SAME_GATE_MS = 3 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const TARGETS = { topThree: 0.7, wrong: 0.05, reads: 0.5 };
const TASK_ID = /^TASK-\d+(?:\.\d+)*$/;
const STEP = { 'start-build': 0, 'start-fix': 0, 'start-review': 1, 'task-gate': 2 };
const ms = (iso) => Date.parse(String(iso || '')) || 0;

// Every recorded start of a task's build (or fix), review or gate: [{ at, item, step, agent }], oldest first.
const startsOf = ({ agents = [], gateRuns = {}, lists = [] }) => {
  const starts = agents.filter((a) => movesTask(a) && a.startedAt).map((a) => ({ at: ms(a.startedAt), item: String(a.task || '').toUpperCase(), step: a.role === 'reviewer' ? 1 : 0, agent: true }));
  for (const runs of Object.values(gateRuns)) for (const run of Array.isArray(runs) ? runs : []) starts.push({ at: ms(run.at) - (Number(run.seconds) || 0) * 1000, item: String(run.task || '').toUpperCase(), step: 2, agent: false });
  // A gate the log saw begin (it is listed as running, and was not the line before), unless its run is already here. The line is written
  // a little after the start, so it counts as just before that line: what was on the list then is the line before.
  lists.forEach((l, i) => {
    for (const item of l.gates || []) {
      if (i > 0 && (lists[i - 1].gates || []).includes(item)) continue;
      if (!starts.some((s) => s.step === 2 && s.item === item && Math.abs(s.at - l.at) < SAME_GATE_MS)) starts.push({ at: l.at - 1, item, step: 2, agent: false });
    }
  });
  return starts.filter((s) => s.at > 0 && TASK_ID.test(s.item)).sort((a, b) => a.at - b.at);
};

const readyStats = ({ log, agents, gateRuns, since = 0 }) => {
  const entries = log.map((e) => ({ ...e, at: ms(e.at) })).filter((e) => e.at >= since).sort((a, b) => a.at - b.at);
  const lists = entries.filter((e) => Array.isArray(e.ready));
  const reads = entries.filter((e) => e.read).map((e) => e.at);
  const from = lists.length ? lists[0].at : Infinity; // before the first line nothing says what was on the list
  const starts = startsOf({ agents, gateRuns, lists }).filter((s) => s.at >= from);

  let candidates = 0;
  let inTop = 0;
  for (const s of starts) {
    const shown = lists.findLast((l) => l.at <= s.at);
    const matches = (name) => { const [item, action] = name.split(':'); return item === s.item && STEP[action] === s.step; };
    const place = [...shown.ready, ...(shown.idle || [])].findIndex(matches);
    if (place < 0) continue;
    candidates += 1;
    if (place < TOP && place < shown.ready.length) inTop += 1;
  }

  // One episode per item and step, however many list changes it stayed through.
  const episodes = new Map();
  let previous = new Set();
  for (const l of lists) {
    for (const name of l.ready) {
      const [item, action] = name.split(':');
      if (!TASK_ID.test(item)) continue;
      if (!previous.has(name)) episodes.set(`${name}@${l.at}`, { item, step: STEP[action], at: l.at, openDep: false });
      if ((l.openDeps || []).includes(item)) [...episodes.values()].findLast((e) => e.item === item).openDep = true;
    }
    previous = new Set(l.ready);
  }
  const skipped = (e) => { const following = starts.find((s) => s.item === e.item && s.at >= e.at); return following && e.step !== undefined && following.step > e.step; };
  const wrong = [...episodes.values()].filter((e) => e.openDep || skipped(e)).length;

  const dispatches = starts.filter((s) => s.agent);
  const afterRead = dispatches.filter((s) => reads.some((at) => at <= s.at && s.at - at <= READ_WINDOW_MS)).length;
  const result = (count, of, ok) => ({ count, of, share: of ? count / of : null, met: of ? ok(count / of) : null });
  return {
    topThree: result(inTop, candidates, (share) => share >= TARGETS.topThree),
    wrong: result(wrong, episodes.size, (share) => share <= TARGETS.wrong),
    reads: result(afterRead, dispatches.length, (share) => share >= TARGETS.reads),
    loggedFrom: lists.length ? new Date(from).toISOString() : null,
  };
};

const main = () => {
  const args = process.argv.slice(2);
  const at = args.indexOf('--days');
  const days = at >= 0 ? Number(args[at + 1]) : 14;
  if (!(days > 0)) { console.error(`usage: ${cliCommand('ready-stats [--days 14] [--json]')}`); process.exit(2); }
  const config = loadConfigOrExit('ready-stats');
  const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
  let archives = [];
  const archiveDir = path.join(config.stateDir, 'archive'); // lib/archive-agents.js
  try { archives = fs.readdirSync(archiveDir).filter((name) => /^agents-before-\d{8}\.json$/.test(name)).map((name) => path.join(archiveDir, name)); } catch { /* nothing archived yet */ }
  const agents = Object.entries(Object.assign({}, ...archives.map(readJson), readJson(path.join(config.stateDir, 'agents.json')))).filter(([, a]) => a).map(([id, a]) => ({ id, ...a }));
  const stats = readyStats({ log: readLog(config.stateDir), agents, gateRuns: readJson(path.join(config.stateDir, 'gate-runs.json')), since: Date.now() - days * DAY_MS });
  if (args.includes('--json')) { console.log(JSON.stringify(stats, null, 2)); return; }
  const line = (label, r, target) => `${label.padEnd(44)} ${r.of ? `${Math.round(r.share * 100)}% (${r.count} of ${r.of})` : 'no data yet'}   target ${target}${r.met === null ? '' : r.met ? ', met' : ', NOT met'}`;
  console.log([
    `Ready now, last ${days} days${stats.loggedFrom ? ` (logged from ${stats.loggedFrom.slice(0, 16).replace('T', ' ')} UTC)` : ': nothing logged yet'}`,
    line('Starts that were in the top three', stats.topThree, 'at least 70%'),
    line('Wrong items on the list', stats.wrong, 'at most 5%'),
    line('Agent starts within 15 min after a read', stats.reads, 'at least 50%'),
  ].join('\n'));
};

if (require.main === module) main();
module.exports = { readyStats, startsOf };
