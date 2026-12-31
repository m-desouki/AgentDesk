// A task's status moved by what the recorder sees, so the coordinator no longer sets "In Progress" by hand (setting
// `statusFromEvents`, on by default; false turns it off).
//   - When a builder's launch is confirmed (an executor row of the recorder whose description opens with TASK-n, not a helper of
//     another agent, not a background job: the rule of lib/task-stage.js), the task goes from To Do to In Progress. Any other status
//     is left as it is.
//   - Done is never set here: a task is done when its result has reached the owner, and only the coordinator knows that.
//   - Each task is moved once. The ledger (<state>/task-status.json) remembers it, so a status set by hand afterwards is never
//     written over again; the page shows that it differs (statusNotesOf).
//   - Only the project's own checkout is written: its file is the one true copy (lib/task-copies.js lets main's status win over a
//     worktree's), and a task main has no file for, or two files for, is not touched.
//   - Never while the backlog CLI writes: a `backlog` command started in the project less than BUSY_S seconds ago puts the move
//     off (pending), and the next event of the recorder tries again. The file is also read again just before it is replaced,
//     and a file that changed meanwhile is left alone the same way.
// The look and the write are under the ledger's lock. Nothing here may throw into a hook: the caller logs a failure.
const fs = require('fs');
const path = require('path');
const { updateJson, writeTextAtomic } = require('./safe-write');
const { readStateJsonOr } = require('./state-file');
const { readFolderFile } = require('./project-file');
const { parseFrontmatter } = require('./frontmatter');
const { isJob } = require('./job-host');
const { taskIdOfFile } = require('./task-bases');

const LEDGER = 'task-status.json';
const FROM = 'To Do';
const TO = 'In Progress';
const DONE = 'Done';
const BUSY_S = 120; // a backlog command older than this is a long-running one (browser, board, mcp), not a write under way
const PENDING_MS = 2 * 3600 * 1000; // a move put off for longer than this is dropped: the coordinator has had time to set it

const ledgerFile = (stateDir) => path.join(stateDir, LEDGER);
const readLedger = (stateDir) => { const value = readStateJsonOr(ledgerFile(stateDir), null); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; };

const plainId = (id) => String(id).toUpperCase().replace(/(^|[-.])0+(?=\d)/g, '$1');
const LEADING_TASK = /^\s*(TASK-\d+(?:\.\d+)*)(?![\w.])/i;

// The task this row moves, or '': an executor's row written by the recorder, whose description opens with that task's id.
const builderTaskOf = (row) => {
  if (!row || row.role !== 'executor' || row.recordedBy !== 'hook' || row.sideOf || isJob({ kind: row.kind, id: row.id })) return '';
  const found = LEADING_TASK.exec(String(row.note || ''));
  if (!found || !row.task || plainId(found[1]) !== plainId(row.task)) return '';
  return plainId(row.task);
};

// ---- The task file ----
// The one file of this task in the main checkout's tasks folder, '' when there is none or more than one. A file is known by the one rule
// the page uses (lib/task-bases.js): "task-12.md" with no title is TASK-12's too.
const taskFileOf = (backlogDir, id) => {
  const dir = path.join(backlogDir, 'tasks');
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return ''; }
  const mine = names.filter((name) => { const found = taskIdOfFile(name); return found && plainId(found) === plainId(id); });
  return mine.length === 1 ? path.join(dir, mine[0]) : '';
};

const HEAD = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const unquote = (value) => value.trim().replace(/^(['"])(.*)\1$/, '$2');
// The status of a task file's text, '' when it has none.
const statusOf = (text) => {
  const head = HEAD.exec(String(text));
  const found = head && /^status:[ \t]*(.*)$/m.exec(head[1]);
  return found ? unquote(found[1]) : '';
};
// Backlog.md writes "2026-11-20 10:00" (older versions, UTC) or a full ISO time: the new date is written as the old one was.
const dateLike = (old, now) => {
  const iso = new Date(now).toISOString();
  return /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(old) ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso.replace(/\.\d{3}Z$/, 'Z');
};
// The text with this status and a new updated_date; null when the text has no front matter or no status line. Pure.
const withStatus = (text, status, now = Date.now()) => {
  const head = HEAD.exec(String(text));
  if (!head || !/^status:.*$/m.test(head[1])) return null;
  let front = head[1].replace(/^status:.*$/m, `status: ${status}`);
  if (/^updated_date:.*$/m.test(front)) {
    front = front.replace(/^updated_date:[ \t]*(.*)$/m, (_line, value) => {
      const quote = /^(['"])/.exec(value.trim())?.[1] || '';
      return `updated_date: ${quote}${dateLike(unquote(value), now)}${quote}`;
    });
  } else {
    const created = /^created_date:[ \t]*(.*)$/m.exec(front);
    if (created) front = front.replace(/^created_date:.*$/m, (line) => `${line}\nupdated_date: '${dateLike(unquote(created[1]), now)}'`);
  }
  const start = head.index + head[0].indexOf(head[1]);
  return `${text.slice(0, start)}${front}${text.slice(start + head[1].length)}`;
};

const createdOf = (text) => {
  const head = HEAD.exec(String(text));
  const found = head && /^created_date:[ \t]*(.*)$/m.exec(head[1]);
  return found ? unquote(found[1]) : '';
};

// Does the board have this status? A project without a config file, or without a list in it, has Backlog.md's own statuses.
const hasStatus = (config, status) => {
  for (const [dir, name] of [[config.backlogDir, 'config.yml'], [config.repo, 'backlog.config.yml']]) {
    let text = null;
    try { text = readFolderFile(dir, name); } catch { /* not there */ }
    if (text === null) continue;
    const lines = text.replace(/\r\n/g, '\n').replace(/^- /gm, '  - ');
    const { statuses } = parseFrontmatter(`---\n${lines}\n---`);
    if (Array.isArray(statuses)) return statuses.includes(status);
  }
  return true;
};

// ---- The backlog CLI at work ----
// `pid ppid elapsed command` lines (lib/platform listWithAge) -> the pids of backlog commands started less than BUSY_S ago. Pure.
const BACKLOG_COMMAND = /^(?:\S*\/)?backlog(?:\.exe)?(?:\s|$)|^(?:\S*\/)?(?:node|bun|deno)\s+\S*(?:\/backlog(?:\.exe)?|\/backlog\.md\/\S*)(?:\s|$)/i;
const busyBacklogPids = (psText, ageSeconds) => String(psText || '').split('\n').flatMap((line) => {
  const found = /^\s*(\d+)\s+\d+\s+(\S+)\s+(.*)$/.exec(line);
  if (!found || !BACKLOG_COMMAND.test(found[3].trim())) return [];
  const age = ageSeconds(found[2]);
  return Number.isFinite(age) && age < BUSY_S ? [Number(found[1])] : [];
});
const isInside = (dir, root) => { const rel = path.relative(root, dir); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };
// Is a backlog command writing in this project now? One that runs elsewhere is not; one whose folder cannot be read counts.
// A `ps` that does not answer counts too: the move waits for the next event. Where the system gives no list at all (Windows, listsAges
// false) nothing is known, and the move is not held back for ever: it goes on.
const backlogWriting = (repo, platform = require('./platform')) => {
  const text = platform.listWithAge();
  if (text === null) return platform.listsAges !== false;
  // a process's folder comes back with its links followed: the project's is compared the same way
  let root = repo;
  try { root = fs.realpathSync(repo); } catch { /* compared as written */ }
  return busyBacklogPids(text, platform.ageSeconds).filter((pid) => pid !== process.pid).some((pid) => {
    const dir = platform.workingDirOf(pid);
    return !dir || isInside(dir, root);
  });
};

// ---- The move ----
// One try for this task, under the ledger's lock. Returns what happened: 'moved', 'pending', or why nothing was done.
const tryMove = (config, id, { agentId = '', now = Date.now(), writing = backlogWriting, retry = false } = {}) => {
  let outcome = 'none';
  updateJson(ledgerFile(config.stateDir), (ledger) => {
    const entry = ledger[id];
    const drop = () => { delete ledger[id]; };
    const file = taskFileOf(config.backlogDir, id);
    const text = file ? readFolderFile(path.dirname(file), path.basename(file)) : null;
    const created = text === null ? '' : createdOf(text);
    // never twice: a status set by hand since then stays. An archived task's id is given out again: its creation date tells the two apart.
    if (entry?.set && (text === null || entry.created === created)) { outcome = 'moved before'; return; }
    if (!file) { outcome = 'no file'; drop(); return; }
    // a move put off for an earlier task of this id is not this one's
    if (retry && entry?.created !== created) { outcome = 'another task'; drop(); return; }
    const status = text === null ? '' : statusOf(text);
    if (status !== FROM) { outcome = status ? `status ${status}` : 'unreadable'; drop(); return; }
    if (!hasStatus(config, TO)) { outcome = `no status ${TO}`; drop(); return; }
    const putOff = (why) => { outcome = 'pending'; ledger[id] = { pending: true, why, created, since: entry?.since || new Date(now).toISOString(), ...(agentId || entry?.agentId ? { agentId: agentId || entry.agentId } : {}) }; };
    if (writing(config.repo)) { putOff('backlog'); return; }
    const next = withStatus(text, TO, now);
    if (next === null) { outcome = 'unreadable'; drop(); return; }
    // read again just before the file is replaced: a writer that came in between keeps its change, and the move waits
    if (readFolderFile(path.dirname(file), path.basename(file)) !== text) { putOff('changed'); return; }
    writeTextAtomic(file, next, fs.statSync(file).mode & 0o777);
    ledger[id] = { set: TO, from: FROM, created, at: new Date(now).toISOString(), ...(agentId ? { agentId } : {}) };
    outcome = 'moved';
  }, {}, { onCorrupt: 'reset' });
  return outcome;
};

const isOn = (config) => config.statusFromEvents !== false;

// A builder's launch was confirmed: its row (agents.json) says which task, if any, moves.
const moveOnLaunch = (config, row, options = {}) => {
  if (!isOn(config)) return 'off';
  const id = builderTaskOf(row);
  if (!id) return 'not a builder';
  const entry = readLedger(config.stateDir)[id];
  if (entry && entry.set) { // the common case needs no lock
    const file = taskFileOf(config.backlogDir, id);
    const text = file ? readFolderFile(path.dirname(file), path.basename(file)) : null;
    if (text === null || createdOf(text) === entry.created) return 'moved before';
  }
  return tryMove(config, id, { ...options, agentId: row.agentId || '' });
};

// The moves put off earlier, tried again (any later event of the recorder). Old ones are dropped.
const retryPending = (config, options = {}) => {
  if (!isOn(config)) return [];
  const now = options.now || Date.now();
  const ledger = readLedger(config.stateDir);
  const waiting = Object.keys(ledger).filter((id) => ledger[id] && ledger[id].pending);
  if (!waiting.length) return [];
  const stale = waiting.filter((id) => !(now - Date.parse(ledger[id].since) <= PENDING_MS));
  if (stale.length) updateJson(ledgerFile(config.stateDir), (current) => { for (const id of stale) if (current[id] && current[id].pending) delete current[id]; }, {}, { onCorrupt: 'reset' });
  return waiting.filter((id) => !stale.includes(id)).map((id) => [id, tryMove(config, id, { ...options, now, agentId: ledger[id].agentId || '', retry: true })]);
};

// ---- For the page ----
// Map(TASK-n -> note) for the tasks this monitor moved. ledger: readLedger(); statusOf(id): the status the page shows; runsOf(id): the
// task's rows; createdOf(id): the task's creation date, so that a later task with an archived one's id gets no note of it. A note is { byHand: status } when the status now differs from the one written (Done aside: that is the coordinator's
// step), or { finished: true } while it is still In Progress, no builder works on it any more and the last one ended done: the work is
// finished and was not handed over yet. Pure.
const statusNotesOf = (ledger, statusOf, runsOf, createdOf = () => '') => {
  const notes = new Map();
  for (const [id, entry] of Object.entries(ledger || {})) {
    if (!entry || entry.set !== TO || (entry.created || '') !== createdOf(id)) continue;
    const status = statusOf(id);
    if (!status || status === DONE) continue;
    if (status !== TO) { notes.set(id, { byHand: status }); continue; }
    const builds = (runsOf(id) || []).filter((run) => run && run.role === 'executor' && !run.sideOf && !isJob(run));
    if (!builds.length || builds.some((run) => run.status === 'working')) continue;
    const last = builds.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')))[0];
    if (last.status === 'done') notes.set(id, { finished: true });
  }
  return notes;
};

module.exports = { LEDGER, BUSY_S, ledgerFile, readLedger, builderTaskOf, taskFileOf, statusOf, withStatus, busyBacklogPids, backlogWriting, tryMove, moveOnLaunch, retryPending, statusNotesOf };
