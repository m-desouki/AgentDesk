// The small log behind `cli/agentdesk.js ready-stats`: what the list showed, and when the coordinator read it. Task ids and steps only, never a
// title. One writer (the monitor server), a line only when the list changed, and a size cap: past it the oldest half goes.
//   { at, ready: ["TASK-7:start-review", ...], idle: [...], openDeps: ["TASK-7"], gates: ["TASK-8"] }
//     openDeps: listed as ready though a dependency is open. gates: the gates running then
//   { at, read: true }
const fs = require('fs');
const path = require('path');
const { writeTextAtomic } = require('../safe-write');
const { appendStateText, readStateText, readStateTextOr } = require('../state-file');

const LOG_FILE = 'ready-log.jsonl';
const MAX_BYTES = 1024 * 1024;
const MAX_ITEMS = 40;

const append = (stateDir, entry, maxBytes = MAX_BYTES) => {
  const file = path.join(stateDir, LOG_FILE);
  fs.mkdirSync(stateDir, { recursive: true });
  appendStateText(file, `${JSON.stringify(entry)}\n`);
  if (fs.statSync(file).size <= maxBytes) return;
  const lines = readStateText(file).split('\n').filter(Boolean);
  writeTextAtomic(file, `${lines.slice(Math.ceil(lines.length / 2)).join('\n')}\n`);
};

const listEntry = (list, { openDeps = [], gates = [] } = {}) => {
  const names = (lines) => lines.slice(0, MAX_ITEMS).map((line) => `${line.item}:${line.action}`);
  return { ready: names(list.ready), idle: names(list.idle), ...(openDeps.length ? { openDeps } : {}), ...(gates.length ? { gates } : {}) };
};

const readLog = (stateDir) => {
  return readStateTextOr(path.join(stateDir, LOG_FILE), '').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }).filter((entry) => entry && Date.parse(entry.at));
};

module.exports = { LOG_FILE, MAX_BYTES, append, listEntry, readLog };
