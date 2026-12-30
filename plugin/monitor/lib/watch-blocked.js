// Is the button watcher shut out of the monitor? On Linux, Claude Code's command sandbox gives each command its own network: the
// server on 127.0.0.1 runs, yet a watcher started inside cannot reach it. Up to 1.8.0 such a watcher printed each click once as
// UNCHECKED ("the server is not running") and then waited for ever, so the session was never woken (public issue 19).
// Now it says BLOCKED and ends with BLOCKED_EXIT. A click is still never shown as real without the server's answer.
const path = require('path');
const { pidAlive } = require('./pid-alive');
const { pidIsLocal } = require('./file-lock');
const { startOf, sameStart } = require('./platform');
const { readStateText } = require('./state-file');

const BLOCKED_EXIT = 3;

const isLinuxSandbox = ({ platform = process.platform, env = process.env } = {}) => platform === 'linux' && Boolean(env.SANDBOX_RUNTIME);

// Does the server's own record (run/server.json) name a process that is alive, as seen from here? A pid of another pid space, or one
// whose start time differs from the recorded one (a pid used again), says nothing. A start time that cannot be read (ps refused) does not
// count against it.
const serverProcessRuns = (stateDir, { alive = pidAlive, startTime = startOf } = {}) => {
  let record;
  try { record = JSON.parse(readStateText(path.join(stateDir, 'run', 'server.json'))); } catch { return false; }
  if (!record || !Number.isInteger(record.pid) || record.pid <= 0 || !pidIsLocal(record) || !alive(record.pid)) return false;
  const now = record.procStart ? startTime(record.pid) : '';
  return sameStart(record.procStart, now, record.startFormat) !== false; // a record of an older version in another language: not known, counts
};

// check (what lib/issued-check.js answered) with its reason in words true of what is known: a refused connection to a server whose
// process is alive is not "the server is not running" (serverRuns: true then).
const explainUnreachable = (check, { stateDir, ...deps } = {}) => {
  if (!check?.unreachable || check.cause !== 'refused' || !stateDir || !serverProcessRuns(stateDir, deps)) return check;
  return { ...check, unreachable: 'the monitor server runs but cannot be reached from here', serverRuns: true };
};

// Why the watcher should give up now, or '' to keep waiting. In a Linux sandbox the first connection that fails is enough (refused, or
// no answer at all). Elsewhere only a refused connection counts (a server that is slow to answer is not a sandbox), the server's process
// must be alive, and every look must have been refused for afterMs (refusedMs: since the first), so a server that is starting, its
// record written before its port opens, is waited for.
const BLOCKED_AFTER_MS = 10 * 1000;
const blockedWhy = (check, { stateDir, refusedMs = 0, afterMs = BLOCKED_AFTER_MS, platform, env, ...deps } = {}) => {
  if (!check || !['refused', 'timeout'].includes(check.cause)) return '';
  if (isLinuxSandbox({ platform, env })) return 'command sandbox on Linux: sandboxed network';
  if (check.cause !== 'refused') return '';
  if (refusedMs >= afterMs && stateDir && serverProcessRuns(stateDir, deps)) return 'the server runs, this command cannot reach it: sandboxed network?';
  return '';
};

const blockedLine = (port, why, waiting = 0) => `BLOCKED the watcher cannot reach the monitor server on 127.0.0.1:${Number(port)} from here (${why}): run it outside the sandbox${waiting ? `; ${waiting} click${waiting === 1 ? '' : 's'} wait unchecked` : ''}`;

module.exports = { BLOCKED_EXIT, BLOCKED_AFTER_MS, isLinuxSandbox, serverProcessRuns, explainUnreachable, blockedWhy, blockedLine };
