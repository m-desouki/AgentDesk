// Work this project's janitor cannot see in its own agents.json: a session the user bound to another project's monitor
// (lib/session-binding.js) records its agents there, but they may still run servers, browsers or worktrees in this project's folder.
// While that may be so the janitor closes nothing here. Whatever cannot be read counts as "may be so", for as long as an agent row counts.
const fs = require('fs');
const path = require('path');
const { readStateJson } = require('./state-file');
const { boundSessions } = require('./session-binding');
const { loadConfigFile } = require('./config');
const { named, inQuotes } = require('./plain-name');

const HOUR_MS = 3600 * 1000;
const ROW_COUNTS_MS = 7 * 24 * HOUR_MS; // as OPEN_AGENT_MAX_SECONDS in janitor-rules.js
const LEFT_COUNTS_MS = 6 * HOUR_MS; // a monitor the session has already left, as STALE_AGENT_SECONDS there
const within = (at, span, now) => !(now - Date.parse(at || '') > span); // a missing or unreadable time counts

// '' when nothing is known to run here for another monitor, else one clause that says what may.
const boundWorkOf = (config, { env = process.env, now = Date.now() } = {}) => {
  let records;
  try { records = boundSessions(env); } catch (e) { return `the records of bound sessions cannot be read (${e.code || inQuotes(e.message)})`; }
  for (const { session, binding, alive, changedAt } of records) {
    if (!binding) { if (within(changedAt, ROW_COUNTS_MS, now)) return 'a bound session\'s record cannot be used'; continue; }
    // folder: the monitor of the folder the session is open in; '' when it is not known, or was asked from inside the other project
    if (binding.folder && binding.folder !== binding.config && binding.folder !== config.file) continue;
    for (const file of [binding.config, ...binding.earlier].filter((name) => name && name !== config.file)) {
      try {
        const agentsFile = path.join(loadConfigFile(file).stateDir, 'agents.json');
        const rows = fs.existsSync(agentsFile) ? Object.values(readStateJson(agentsFile)) : [];
        const row = rows.find((one) => one && one.status === 'working' && one.session === session && within(one.updatedAt || one.startedAt, ROW_COUNTS_MS, now));
        if (row) return `${named(row.id)} works for a session bound to another monitor: it may be theirs`;
      } catch {
        const mayRun = file === binding.config ? alive || within(binding.at, ROW_COUNTS_MS, now) : within(binding.at, LEFT_COUNTS_MS, now);
        if (mayRun) return 'the monitor a session is bound to cannot be read: it may be its work';
      }
    }
  }
  return '';
};

module.exports = { boundWorkOf };
