// The temporary worktrees of `merge` (lib/merge-guarded.js, lib/merge-batch.js) name the process that owns them, so one left behind by a
// merge that died (SIGKILL, a crash, a reboot: no `finally` ran) can be told from one in use.
//   - the lock reason carries the owner: "a merge (pid 123, started Tue Dec 29 14:27:03 2026) is tested here". The start time is read
//     in one language and time zone (LC_ALL=C TZ=UTC0), so the text is plain ASCII and any reader gets the same text for the same process.
//     The words around it stay as they were, so an older reader still sees a merge.
//   - git never lists a locked worktree as prunable, also when its folder is gone, and `git worktree prune` skips it: without the owner
//     the auto gate said "a merge is under way" for ever (TASK-644, audit A4-3).
// A worktree's owner is 'live' (that very process runs), 'dead' (its folder is gone, or its process is), 'unknown' (a reason written
// before the owner was recorded, with its folder still there: counted as in use, never removed on a guess), or 'elsewhere' (written in
// another pid space, a dev container or a Linux sandbox on the same repository: neither its pid nor its folder can be judged from here,
// so it counts as in use until it is older than ELSEWHERE_MAX_MS by its recorded start, or with none by the time git wrote its lock;
// TASK-672, audit P6-M2).
// The reasons of merge-batch's short runs ("the quick checks of a merge run here (pid …)") are merge worktrees too (TASK-672, P4-F8).
const fs = require('fs');
const path = require('path');
const { pidAlive } = require('./pid-alive');
const { pidSpace } = require('./file-lock');
const files = require('./platform/files');

// The owner as ownedReason writes it: "(pid 123)", "(pid 123, started Tue Dec 29 14:27:03 2026)", each with ", space darwin" at the end
// since TASK-672. A start never holds a comma (plainStart).
const OWNER_TEXT = '\\(pid \\d+(?:, started [^(),]*)?(?:, space [\\w-]+)?\\)';
// merge-batch's short runs, word for word and only with the owner after them: a foreign reason that only mentions a merge is not one.
const RUNS = `(?:the quick checks of a merge run|test files of a merge run|the macOS lane of a merge runs) here ${OWNER_TEXT}`;
// "locked <reason>" of a merge worktree; for "… tested/built here" the owner part is optional (older merges wrote none)
const MERGE_LOCK = new RegExp(`^locked (.*\\bmerges?\\b.*\\b(?:tested|built) here|${RUNS})$`);
const OWNER = /\(pid (\d+)(?:, started ([^(),]*))?(?:, space ([\w-]+))?\)/;
// A worktree locked in another pid space is taken for left behind only when its merge started longer ago than this.
const ELSEWHERE_MAX_MS = 24 * 60 * 60 * 1000;
const PARENT = /^agentdesk-merge-/;

const stableEnv = () => require('./test-runs').stableEnv();
// The start time of a process in the fixed language and time zone, '' when `ps` cannot say (a sandbox).
const stableStart = (pid) => { try { return require('./platform').startOf(pid, { env: stableEnv() }) || ''; } catch { return ''; } };
// Only what can stand in a lock reason that git prints as it is: no brackets, no quotes, no line breaks.
const plainStart = (text) => String(text || '').replace(/[^\w :.+-]/g, '').trim().slice(0, 64);

// 'a merge is tested here' -> 'a merge (pid 123, started …) is tested here'
const ownedReason = (reason, { pid = process.pid, start = stableStart(pid), space = pidSpace() } = {}) => {
  const where = /^[\w-]+$/.test(String(space || '')) ? `, space ${space}` : '';
  const owner = `(pid ${pid}${plainStart(start) ? `, started ${plainStart(start)}` : ''}${where})`;
  return /\s(?:is|are) (?:tested|built) here$/.test(reason) ? reason.replace(/\s((?:is|are) (?:tested|built) here)$/, ` ${owner} $1`) : `${reason} ${owner}`;
};

// `git worktree list --porcelain` -> the merge worktrees: [{ path, reason, pid (0: not recorded), start, space ('': not recorded), prunable }]
const mergeWorktrees = (porcelain) => String(porcelain || '').split(/\n\s*\n/).map((block) => {
  const lines = block.split('\n');
  const locked = lines.map((line) => MERGE_LOCK.exec(line)).find(Boolean);
  if (!locked) return null;
  const where = lines.find((line) => line.startsWith('worktree '));
  const owner = OWNER.exec(locked[1]);
  return {
    path: where ? where.slice('worktree '.length) : '', reason: locked[1],
    pid: owner ? Number(owner[1]) : 0, start: owner && owner[2] ? owner[2].trim() : '', space: owner && owner[3] ? owner[3] : '',
    prunable: lines.some((line) => line.startsWith('prunable')),
  };
}).filter(Boolean);

// The same process still runs: its pid lives, and its start time is the one recorded (not known, as in a sandbox: it counts as the same).
const ownerAlive = (pid, start) => {
  if (!pidAlive(pid)) return false;
  if (!start) return true;
  const now = plainStart(stableStart(pid));
  return !now || now === start;
};

// The recorded start (LC_ALL=C TZ=UTC0, as `ps -o lstart` prints it) in ms, NaN when there is none or it cannot be read.
const startedAt = (start) => (start ? Date.parse(`${start} UTC`) : NaN);

// When git wrote the lock of a worktree (ms, NaN when not known): the mtime of `locked` in its admin folder, found as the one whose
// `gitdir` names <worktree>/.git under <main checkout>/.git/worktrees. main: the first worktree `git worktree list` gives.
const lockedAtIn = (main) => (entry) => {
  try {
    const admin = path.join(main, '.git', 'worktrees');
    const wanted = path.join(entry.path, '.git');
    for (const name of fs.readdirSync(admin)) {
      let gitdir = '';
      try { gitdir = fs.readFileSync(path.join(admin, name, 'gitdir'), 'utf8').trim(); } catch { continue; }
      if (files.key(path.resolve(gitdir)) === files.key(path.resolve(wanted))) return fs.statSync(path.join(admin, name, 'locked')).mtimeMs;
    }
  } catch { /* no admin folder here */ }
  return NaN;
};
const mainOf = (porcelain) => (/^worktree (.+)$/m.exec(String(porcelain || '')) || [])[1] || '';

// -> 'live' | 'dead' | 'unknown' | 'elsewhere'. alive, exists, space, now, lockedAt: for tests.
// Another pid space: its age is that of its merge's recorded start, else that of the lock git wrote; neither known: in use.
const ownerState = (entry, { alive = ownerAlive, exists = fs.existsSync, space = pidSpace(), now = Date.now(), lockedAt = () => NaN } = {}) => {
  if (entry.space && entry.space !== space) {
    const recorded = startedAt(entry.start);
    const began = Number.isFinite(recorded) ? recorded : lockedAt(entry);
    return Number.isFinite(began) && now - began > ELSEWHERE_MAX_MS ? 'dead' : 'elsewhere';
  }
  if (entry.prunable || !entry.path || !exists(entry.path)) return 'dead';
  if (!entry.pid) return 'unknown';
  return alive(entry.pid, entry.start) ? 'live' : 'dead';
};

// The merge worktrees that hold the next merge: live and unknown ones, each with its state.
const withLockTime = (porcelain, probes) => ({ lockedAt: lockedAtIn(mainOf(porcelain)), ...probes });
const holdingMerges = (porcelain, probes) => mergeWorktrees(porcelain).map((entry) => ({ ...entry, state: ownerState(entry, withLockTime(porcelain, probes)) })).filter((entry) => entry.state !== 'dead');
// Those whose merge is gone: the janitor unlocks and removes them.
const deadMerges = (porcelain, probes) => mergeWorktrees(porcelain).filter((entry) => ownerState(entry, withLockTime(porcelain, probes)) === 'dead');
// Only a folder `merge` made itself is removed: <tmp>/agentdesk-merge-XXXX/tree.
const isMergeFolder = (dir) => path.basename(dir) === 'tree' && PARENT.test(path.basename(path.dirname(dir)));

module.exports = { MERGE_LOCK, ELSEWHERE_MAX_MS, ownedReason, mergeWorktrees, ownerAlive, ownerState, holdingMerges, deadMerges, isMergeFolder, stableStart, plainStart };
