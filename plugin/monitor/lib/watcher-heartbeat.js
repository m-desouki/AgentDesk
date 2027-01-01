// The button watcher's heartbeat: <state>/run/button-watcher.json = { pid, at, startedAt }. The watcher refreshes it while it
// runs and removes it when it is stopped; the session hooks read it to tell the coordinator that no watcher is armed (the
// Monitor tool ends `watch` after at most 30 minutes, and a click could then sit unseen for hours).
// A watcher that ends normally (`--once` after printing a batch) leaves { …, exitedAt } instead (0.2.1): the coordinator is
// about to run it again, so for EXIT_GRACE_MS after that exit nobody is told that no watcher runs. Before, the very next
// prompt after every batch said "watcher NOT running".
// No dependencies.
const fs = require('fs');
const path = require('path');
const { writeJsonAtomic } = require('./safe-write');
const { readStateJson, readStateJsonOr } = require('./state-file');

const HEARTBEAT_EVERY_MS = 20 * 1000;
const ALIVE_WITHIN_MS = 2 * 60 * 1000;
const EXIT_GRACE_MS = 2 * 60 * 1000;
// A record this far ahead of the clock was written before the clock was set back: it says nothing about now (a running watcher
// writes a new one within HEARTBEAT_EVERY_MS).
const CLOCK_SKEW_MS = 5000;

const heartbeatFile = (stateDir) => path.join(stateDir, 'run', 'button-watcher.json');
const readRecord = (stateDir) => readStateJsonOr(heartbeatFile(stateDir), null);

// sandbox: whether the watcher runs with SANDBOX_RUNTIME set (for the diagnostics text only).
// session: the Claude Code session the watcher runs in (CLAUDE_CODE_SESSION_ID), the coordinator's: the server's work watch takes it when the
// role line is off (lib/work-events.js: that session's own agents wake it by themselves).
const SESSION = /^[\w-]{1,80}$/;
const beat = (stateDir, { pid = process.pid, startedAt, sandbox, session, now = Date.now() } = {}) => {
  const file = heartbeatFile(stateDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJsonAtomic(file, { pid, at: new Date(now).toISOString(), ...(startedAt ? { startedAt } : {}), ...(typeof sandbox === 'boolean' ? { sandbox } : {}), ...(SESSION.test(String(session || '')) ? { session } : {}) });
};
// The session of the last watcher, or ''.
const watcherSession = (stateDir) => { const session = String(readRecord(stateDir)?.session || ''); return SESSION.test(session) ? session : ''; };

// Removes the file only when it is this watcher's own (another watcher may have taken over meanwhile).
const clear = (stateDir, pid = process.pid) => {
  const file = heartbeatFile(stateDir);
  try { if (readStateJson(file).pid === pid) fs.unlinkSync(file); } catch { /* gone or unreadable */ }
};

// A normal end: the record stays, marked with when the watcher exited. Only this watcher's own record. blocked: it ended because it could
// not reach the server (BLOCKED, lib/watch-blocked.js).
const markExited = (stateDir, { pid = process.pid, now = Date.now(), blocked = false } = {}) => {
  const record = readRecord(stateDir);
  if (!record || record.pid !== pid) return;
  try { writeJsonAtomic(heartbeatFile(stateDir), { ...record, exitedAt: new Date(now).toISOString(), ...(blocked ? { blocked: true } : {}) }); } catch { /* the state folder is unwritable for a moment */ }
};

// { alive, ageMs, pid, at, session, exited, exitedAt, blocked, graceLeftMs } — alive when a running watcher wrote a heartbeat within ALIVE_WITHIN_MS. A missing
// or broken file is "not alive". exited: the last watcher ended normally; graceLeftMs > 0 while that end is recent. blocked: it ended
// with BLOCKED (it could not reach the server from the command sandbox, lib/watch-blocked.js).
const watcherStatus = (stateDir, now = Date.now()) => {
  const record = readRecord(stateDir);
  const at = record ? Date.parse(record.at) : NaN;
  if (Number.isNaN(at)) return { alive: false, ageMs: null, exited: false, graceLeftMs: 0 };
  const ageMs = Math.max(0, now - at);
  const exitedAt = Date.parse(record.exitedAt || '');
  const session = SESSION.test(String(record.session || '')) ? { session: record.session } : {};
  if (!Number.isNaN(exitedAt)) return { alive: false, ageMs, pid: record.pid, exited: true, exitedAt: record.exitedAt, ...session, blocked: record.blocked === true, graceLeftMs: exitedAt - now > CLOCK_SKEW_MS ? 0 : Math.max(0, EXIT_GRACE_MS - Math.max(0, now - exitedAt)) };
  return { alive: ageMs <= ALIVE_WITHIN_MS && at - now <= CLOCK_SKEW_MS, ageMs, pid: record.pid, at: record.at, ...session, exited: false, graceLeftMs: 0 };
};

// Until when a watcher looked (ms): its normal end, else its last heartbeat. null without a record.
const lastSeenAt = (stateDir) => {
  const record = readRecord(stateDir);
  return Date.parse(record?.exitedAt || record?.at || '') || null;
};

// Should the coordinator be told to arm a watcher? Not while one runs, nor in the grace after one ended normally. The prompt path and
// the page use it; the coordinator's Stop path does not (TASK-703): the one turn end that matters is the one right after an exit.
const watcherMissing = (status) => !status.alive && !(status.graceLeftMs > 0);

// Whether a process with this pid runs. EPERM: it runs, but belongs to someone this process may not signal (a sandbox).
const isPidAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
};

// TASK-703: another live watcher of the same session, which a second `watch --once` must not double: { pid } or null. Live means a
// fresh heartbeat with no exit mark AND a pid that still runs, so a stale record, a dead pid or a watcher of another session never refuses.
// A record with no session counts as the same session only when this watcher has none either.
const otherLiveWatcher = (stateDir, { pid = process.pid, session = '', now = Date.now() } = {}) => {
  const record = readRecord(stateDir);
  if (!record || record.pid === pid || record.exitedAt) return null;
  if (!watcherStatus(stateDir, now).alive || !isPidAlive(record.pid)) return null;
  const own = SESSION.test(String(session || '')) ? session : '';
  return String(record.session || '') === own ? { pid: record.pid } : null;
};

module.exports = { heartbeatFile, beat, watcherSession, clear, markExited, watcherStatus, watcherMissing, isPidAlive, otherLiveWatcher, lastSeenAt, HEARTBEAT_EVERY_MS, ALIVE_WITHIN_MS, EXIT_GRACE_MS };
