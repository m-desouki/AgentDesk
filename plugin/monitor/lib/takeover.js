// The marker of the one-time look at a project that had work under way before its monitor was set up: <state>/takeover.json.
//   no file        nothing to do: a project that had no history, or one set up before this file existed (it is never asked for there)
//   pending        `init` found history and nobody has recorded it yet: `start` and the session-start note say so
//   done           recorded (`survey --done`); never asked for again
// No dependencies.
const fs = require('fs');
const path = require('path');
const { updateJson } = require('./safe-write');
const { readStateJsonOr } = require('./state-file');

const TAKEOVER_FILE = 'takeover.json';
const fileOf = (config) => path.join(config.stateDir, TAKEOVER_FILE);

const isTakeoverPending = (config) => {
  try { return readStateJsonOr(fileOf(config), {}).status === 'pending'; } catch { return false; }
};
const setTakeover = (config, status, now = Date.now()) => {
  fs.mkdirSync(config.stateDir, { recursive: true });
  updateJson(fileOf(config), () => ({ status, at: new Date(now).toISOString() }), {}, { onCorrupt: 'reset' });
};

const TAKEOVER_LINE = 'existing work: found when the monitor was set up, and not recorded on the page yet';
const TAKEOVER_NOTE = 'This project had work under way before its monitor was set up, and nobody has recorded it yet. Agents that are still running already have their rows on the page: never add them by hand. Their tasks and branches, and the rest of that work, are what is not recorded. The section "Taking over existing work" of the agentdesk:coordinator skill says how it is recorded, before anything new; that step only records: it starts, merges and deletes nothing.';

module.exports = { isTakeoverPending, setTakeover, TAKEOVER_FILE, TAKEOVER_LINE, TAKEOVER_NOTE };
