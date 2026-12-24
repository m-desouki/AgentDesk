// What became of the work of the ended runs on Console credit (lib/credit-service.js): their folders wait for a review, and then somebody
// commits the work, merges it and removes the folder, or throws it away. A run commits nothing by itself, so a commit made on its branch
// is that review's. Only what git can prove is said.
//
// INTERFACE
//   createFates({ repo, base, now })   base: the main branch; without one nothing can be proven
//   look(runs): Promise<Map id -> { isMerged, tip, fate }>   runs that git gave no answer for are missing
//     runs: { id, branch, worktree, base, tip, files, isTampered }   base: the commit the run began from. tip: the one noted before, or ''.
//     files: the paths the run changed, or null when they are not known
//     tip       the last commit that was made on the branch, noted while the branch is there: later it cannot be found any more
//     isMerged  the folder is still there, its commits are in main, and nothing uncommitted is in it, ignored files counted
//     fate      '' while nothing is certain, else: 'merged' the folder is gone and tip is in main; 'removed' it is gone, and since the run
//               began nothing in main touched its files; 'reviewed' it is gone and more cannot be known: a squash, a cherry-pick or a
//               copy leaves no link to the branch
//
// GIT. Read only, and asynchronous. At most two calls a look; more only for a run whose branch, folder or main moved, and one for each
// merged folder that is still there. The programs that the project's own settings could name are off: hooks, the file watcher, the check of
// signatures. A folder whose .git no longer points into this repository is not entered (as in lib/credit-run.js).
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const TIMEOUT_MS = 10 * 1000;
const MAX_FILES = 300; // on one command line
const REMOVED_IS_SURE_MS = 10 * 60 * 1000; // work can be copied out of a folder before it is removed, and reach main a little later
const MAX_KNOWN = 300;
const MADE_HERE = /^(?:commit(?: \([a-z-]+\))?|cherry-pick|am): /;
const REBASED = /^rebase \(finish\): \S+ onto ([0-9a-f]{40,64})$/;

const git = (cwd, args) => new Promise((resolve) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  execFile('git', ['--literal-pathspecs', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
    { cwd, env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' }, encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 },
    (e, out) => resolve({ code: e ? (Number.isInteger(e.code) ? e.code : -1) : 0, out: String(out || '') }));
});

// A branch that was only moved to a commit of main has no work of its own there. The newest entry comes first.
const madeOn = (reflog) => {
  for (const line of reflog.split('\n')) {
    const [sha, action = ''] = line.split('\x1f', 2);
    const onto = REBASED.exec(action);
    if (MADE_HERE.test(action) || (onto && onto[1] !== sha)) return sha;
  }
  return '';
};

const createFates = ({ repo, base, now = Date.now }) => {
  const answers = new Map(); // question -> answer, for questions about commits: those never change
  const goneSince = new Map(); // id -> when the folder was first seen gone
  const remember = (map, key, value) => { map.set(key, value); if (map.size > MAX_KNOWN) map.delete(map.keys().next().value); return value; };
  // true, false, or null when git did not answer
  const once = async (args, read) => {
    const key = args.join(' ');
    if (answers.has(key)) return answers.get(key);
    const value = read(await git(repo, args));
    return value === null ? null : remember(answers, key, value);
  };
  const isIn = (commit, main) => once(['merge-base', '--is-ancestor', commit, main], ({ code }) => (code === 0 ? true : code === 1 ? false : null));
  const isUntouched = async ({ base: from, files }, main) => {
    if (from === main) return true;
    if (!files || !files.length || files.length > MAX_FILES) return false;
    return once(['rev-list', '-1', `${from}..${main}`, '--', ...files], ({ code, out }) => (code === 0 ? !out.trim() : null));
  };
  const lastMade = async (branch, head) => {
    const key = `made ${branch} ${head}`;
    if (answers.has(key)) return answers.get(key);
    const { code, out } = await git(repo, ['log', '-g', '-n', '200', '--no-show-signature', '--no-patch', '--format=%H%x1f%gs', `refs/heads/${branch}`, '--']);
    return code === 0 ? remember(answers, key, madeOn(out)) : null;
  };
  let commonDir = '';
  const isClean = async ({ worktree, isTampered }, head) => {
    if (isTampered) return false;
    if (!commonDir) { const { code, out } = await git(repo, ['rev-parse', '--git-common-dir']); if (code !== 0) return false; commonDir = path.resolve(repo, out.trim()); }
    try {
      const file = path.join(worktree, '.git');
      const pointer = fs.lstatSync(file).isFile() && /^gitdir: (.+)\n?$/.exec(fs.readFileSync(file, 'utf8'));
      if (!pointer || path.dirname(fs.realpathSync(pointer[1])) !== path.join(fs.realpathSync(commonDir), 'worktrees')) return false;
    } catch { return false; }
    const { code, out } = await git(worktree, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--ignored=traditional']);
    const lines = out.split('\0').filter(Boolean);
    return code === 0 && lines.includes(`# branch.oid ${head}`) && lines.every((line) => line.startsWith('# '));
  };

  const lookAt = async (run, isThere, head, main) => {
    let tip = run.tip;
    if (head && head !== run.base) {
      const made = await lastMade(run.branch, head);
      if (made === null) return null;
      tip = made || tip;
    }
    const isTipIn = tip ? await isIn(tip, main) : false;
    const isHeadIn = head ? await isIn(head, main) : true;
    if (isTipIn === null || isHeadIn === null) return null;
    const isIntoMain = isTipIn && isHeadIn;
    if (isThere) { goneSince.delete(run.id); return { tip, fate: '', isMerged: isIntoMain && Boolean(head) && await isClean(run, head) }; }
    if (isIntoMain) return { tip, fate: 'merged', isMerged: false };
    if (!goneSince.has(run.id)) remember(goneSince, run.id, now());
    const isOpen = Boolean(tip); // it can still be merged
    const untouched = isOpen && head ? false : await isUntouched(run, main);
    if (untouched === null) return null;
    return { tip, fate: untouched ? 'removed' : isOpen ? '' : 'reviewed', isMerged: false };
  };
  // Has anything to be asked about it at all? A fate that is certain stays.
  const isOpen = ({ id, fate }) => !fate || (fate === 'removed' && goneSince.has(id) && now() - goneSince.get(id) < REMOVED_IS_SURE_MS);

  const look = async (runs) => {
    const found = new Map();
    const asked = base ? runs.filter((run) => run.base && isOpen(run)) : [];
    if (!asked.length) return found;
    // the folders before the commits: a folder is removed after its work was merged, and what is merged later is seen the next time
    const there = new Map(asked.map((run) => [run.id, fs.existsSync(run.worktree)]));
    const refs = await git(repo, ['for-each-ref', '--format=%(refname) %(objectname)', '--', ...asked.map(({ branch }) => `refs/heads/${branch}`)]);
    const mainNow = await git(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${base}^{commit}`]);
    if (refs.code !== 0 || mainNow.code !== 0) return found;
    const heads = new Map(refs.out.split('\n').filter(Boolean).map((line) => line.split(' ')));
    for (const run of asked) {
      const answer = await lookAt(run, there.get(run.id), heads.get(`refs/heads/${run.branch}`) || '', mainNow.out.trim());
      if (answer) found.set(run.id, answer);
    }
    return found;
  };
  return { look };
};

module.exports = { createFates, madeOn };
