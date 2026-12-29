// A gate killed outright (kill -9 of its verify.js) leaves its test group running and its record saying 'running'. The janitor
// ends that group, frees the dead gate's locks and records the run as interrupted. Proof comes only from what the gate itself
// recorded in this project (state/run/tests/gate-<pid>.json, lib/test-runs.js): the pid and start time of verify.js and of the
// test group's leader. Start times are compared only as read with LC_ALL=C TZ=UTC0 (ownerStartC, rootStartC): a gate and a
// janitor may run in different languages and time zones. A record without them: dead only when the pid is gone. Never by a name or a command line. POSIX only: process groups.
//   dead      the recorded verify.js pid is gone, or belongs to another process now (another start time)
//   ours      the group's leader has the recorded start time; with the leader gone, one member runs inside the gate's checkout
//   closed    that group and the descendants of its members (a test's detached server); never the janitor or its ancestors,
//             another user's process, a holder of a protected port, or a live gate of this project with its tree
const fs = require('fs');
const path = require('path');
const testRuns = require('./test-runs');
const gateLock = require('./gate-lock');
const machineLock = require('./machine-lock');
const { breakStale, readHolder, pidIsLocal, inspectPids, pidAlive } = require('./file-lock');
const { appendFeedLine, appendLine, updateJson } = require('./safe-write');
const { readStateJson } = require('./state-file');
const { INTERRUPTED } = require('./exit-codes');

const KILL_GRACE_MS = 10 * 1000;

// starts: Map pid -> start time (C, UTC) for the pids ps could tell. A live pid with an unknown start counts as the same process.
const isGone = (pid, start, starts, alive) => !alive(pid) || Boolean(start && starts.get(pid) && starts.get(pid) !== start);

const ancestorsIn = (pid, byPid) => {
  const out = new Set();
  for (let cur = byPid.get(pid); cur && cur.ppid > 0 && !out.has(cur.ppid); cur = byPid.get(cur.ppid)) out.add(cur.ppid);
  return out;
};

const withDescendants = (roots, procs) => {
  const seen = new Set(roots);
  for (let grew = true; grew;) {
    grew = false;
    for (const p of procs) if (seen.has(p.ppid) && !seen.has(p.pid)) { seen.add(p.pid); grew = true; }
  }
  return seen;
};

const isInside = (dir, folder) => Boolean(dir && folder) && (dir === folder || dir.startsWith(`${folder}${path.sep}`));

// What a dead gate's record still owns. procs: [{ pid, ppid, pgid, uid, command }]. Pure.
// Returns { members: [proc] to close, left: the number of the group's processes that are not provably the gate's }.
const membersOf = ({ record, procs, starts, cwds = {}, ports = {}, protectedPorts = [], selfPid, uid, liveGatePids = [] }) => {
  const group = procs.filter((p) => p.pgid === record.root);
  if (!group.length) return { members: [], left: 0 };
  const leader = procs.find((p) => p.pid === record.root);
  // a pid is not handed out again while its group has a member: a leader with another start time means the old group is gone
  const proven = leader
    ? Boolean(record.rootStartC) && starts.get(record.root) === record.rootStartC
    : group.some((p) => isInside(cwds[p.pid], record.target));
  if (!proven) return { members: [], left: group.length };
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const spared = new Set([selfPid, ...ancestorsIn(selfPid, byPid), ...withDescendants(liveGatePids, procs)]);
  const tree = withDescendants(group.map((p) => p.pid), procs);
  const members = procs.filter((p) => tree.has(p.pid) && p.pid > 1 && p.uid === uid && !spared.has(p.pid)
    && !(ports[p.pid] || []).some((port) => protectedPorts.includes(port)));
  return { members, left: 0 };
};

const idHolder = (stateDir, task) => readHolder(gateLock.lockFile(`id-${task}`, path.join(stateDir, 'locks'))).holder;

// The dead gates on record. A record whose id lock is held from another container or sandbox is not judged from here.
const deadGates = ({ stateDir, alive = pidAlive, inspect = inspectPids }) => {
  const records = testRuns.list(stateDir).filter((r) => r.kind === 'gate' && Number.isInteger(r.owner) && r.owner > 1 && /^[A-Za-z0-9][\w.-]{0,63}$/.test(String(r.task)));
  if (!records.length) return [];
  const starts = new Map([...inspect([...new Set(records.map((r) => r.owner))])].map(([pid, info]) => [pid, info.start]));
  return records.filter((r) => {
    const holder = idHolder(stateDir, r.task);
    if (holder && !pidIsLocal(holder)) return false;
    return isGone(r.owner, r.ownerStartC, starts, alive);
  });
};

// Every lock file of this project that the dead verify.js still holds.
const freeLocks = ({ stateDir, record }) => {
  const dir = path.join(stateDir, 'locks');
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const theirs = (state) => Boolean(state.holder) && state.holder.pid === record.owner && pidIsLocal(state.holder) && state.holder.task === record.task
    && (!state.holder.procStart || !record.ownerStart || state.holder.procStart === record.ownerStart);
  const freed = names.filter((name) => name.endsWith('.lock') && theirs(readHolder(path.join(dir, name))) && breakStale(path.join(dir, name), theirs));
  if (freed.includes(`id-${record.task}.lock`)) fs.rmSync(path.join(dir, `id-${record.task}.queued`), { force: true });
  return freed;
};

// The run's record in checks.json, unless a newer gate of this id has taken over. True when it was marked.
const markInterrupted = ({ stateDir, record, alive = pidAlive, now = Date.now() }) => {
  const file = path.join(stateDir, 'checks.json');
  const isTheRun = (check) => Boolean(check) && check.result === 'running' && Boolean(check.startedAt) && Date.parse(check.startedAt) <= Date.parse(record.at);
  let saved = {};
  try { saved = readStateJson(file); } catch { return false; }
  if (!isTheRun(saved[record.task])) return false;
  let marked = false;
  updateJson(file, (checks) => {
    const holder = idHolder(stateDir, record.task);
    if (!isTheRun(checks[record.task]) || (holder && holder.pid !== record.owner && alive(holder.pid))) return;
    marked = true;
    Object.assign(checks[record.task], { result: 'stopped', interrupted: 'killed', exitCode: INTERRUPTED, finishedAt: new Date(now).toISOString(), note: 'interrupted: the gate process was killed; not a verdict on the code, run it again' });
  });
  return marked;
};

const realDeps = () => {
  const platform = require('./platform');
  const { parsePs } = require('./janitor-rules');
  return {
    processes: () => {
      const text = platform.allProcesses();
      const groups = platform.processGroups();
      return text && groups ? parsePs(text).map((p) => ({ ...p, pgid: groups.get(p.pid) || 0 })) : null;
    },
    inspect: (pids) => inspectPids(pids, { env: testRuns.stableEnv() }),
    alive: pidAlive,
    cwdsOf: platform.workingDirsOf,
    ports: platform.listeningPorts,
    signal: (pid, sig) => process.kill(pid, sig),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: Date.now,
  };
};

const startsOf = (pids, d) => new Map([...d.inspect(pids)].map(([pid, info]) => [pid, info.start]));

// SIGTERM, then SIGKILL for what stayed; each pid only while it is the process that was listed (starts: read with that listing).
// Returns the number that ended.
const close = async (members, starts, d) => {
  const pids = members.map((p) => p.pid).filter((pid) => starts.get(pid));
  const same = () => { const current = startsOf(pids, d); return pids.filter((pid) => d.alive(pid) && current.get(pid) === starts.get(pid)); };
  const send = (list, sig) => { for (const pid of list) { try { d.signal(pid, sig); } catch { /* gone */ } } };
  send(same(), 'SIGTERM');
  send(same(), 'SIGCONT'); // the load guard may have left them paused
  for (const end = d.now() + KILL_GRACE_MS; same().length && d.now() < end;) await d.sleep(200);
  send(same(), 'SIGKILL');
  for (const end = d.now() + 2000; same().length && d.now() < end;) await d.sleep(100);
  return pids.length - same().length;
};

// One round over the dead gates of this project. apply false: only says what it would close.
// Returns [{ task, owner, closing: [proc], closed, left, marked }].
const reap = async ({ stateDir, protectedPorts = [], apply = false, env = process.env, deps = {}, feedText = () => '' }) => {
  if (process.platform === 'win32') return [];
  const d = { ...realDeps(), ...deps };
  const out = [];
  const locks = path.join(stateDir, 'locks');
  for (const record of deadGates({ stateDir, alive: d.alive, inspect: d.inspect })) {
    const procs = d.processes();
    if (!procs) break; // no `ps`: nothing is known, nothing is done
    const group = procs.filter((p) => p.pgid === record.root);
    const leaderGone = !procs.some((p) => p.pid === record.root);
    // at once, with the listing: after lsof a pid may already be another process
    const starts = startsOf([...withDescendants([record.root, ...group.map((p) => p.pid)], procs)], d);
    const found = membersOf({
      record, procs, protectedPorts, selfPid: process.pid, uid: process.getuid(),
      starts,
      // spared on a live pid alone: a lock's start time is in its own gate's language, and sparing too much is the safe side
      liveGatePids: gateLock.liveGateHolders(locks, { alive: d.alive, inspect: () => new Map() }).filter((h) => !h.elsewhere && h.pid !== record.owner).map((h) => h.pid),
      cwds: group.length && leaderGone ? d.cwdsOf(group.map((p) => p.pid)) : {},
      ports: group.length ? d.ports() : {},
    });
    const result = { task: record.task, owner: record.owner, closing: found.members, closed: 0, left: found.left, marked: false };
    out.push(result);
    if (!apply) continue;
    if (found.members.length) result.closed = await close(found.members, starts, d);
    result.marked = markInterrupted({ stateDir, record, alive: d.alive, now: d.now() });
    freeLocks({ stateDir, record });
    // a group with processes left keeps its record, so a later round looks again
    if (!(d.processes() || procs).some((p) => p.pgid === record.root)) {
      machineLock.clearDeadHolder({ pid: record.owner, pgid: record.root }, env);
      testRuns.unregister(record.file);
    }
    if (result.marked || result.closed) {
      const line = feedText(result);
      const at = new Date(d.now()).toISOString();
      try { appendFeedLine(path.join(stateDir, 'feed.jsonl'), { id: require('crypto').randomBytes(6).toString('hex'), at, kind: 'warn', ref: record.task, text: line, auto: true }); } catch { /* the feed is best effort */ }
      appendLine(path.join(stateDir, 'janitor.jsonl'), { at, deadGate: { task: record.task, owner: record.owner, group: record.root, closed: result.closed, marked: result.marked }, line });
    }
  }
  return out;
};

module.exports = { membersOf, deadGates, freeLocks, markInterrupted, reap };
