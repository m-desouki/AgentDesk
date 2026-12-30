// What has shipped to main, proven from git and not from the shape of the history. No dependencies beyond lib/task-refs.js and
// lib/merge-proof.js; git is reached only through the `run` function it is given.
//
// A branch is in main when its tip is an ancestor of main, or an ancestor of a local branch whose tip has exactly the same tree as
// a commit of main that is not in that branch's own history: a release made as one squashed commit, or work rewritten while it was
// joined, keeps its tree; a branch that undid its own work, or holds an empty commit, only has the tree of where it started. Trees
// are compared by id, never file by file. A branch that was only put on its tip, with no commit of its own, proves nothing
// (lib/merge-proof.js); nor does a tip on main's own first-parent line unless its reflog says it was made on the branch.
// A branch is out of main only when it has commits of its own newer than the newest commit of main; else nothing is said.
// Version tags v* are the releases when their commit's tree is the tree of a commit in main's history: a tag on main, or one on a release
// made as one squashed commit outside it (releasesIn; the page and `wait --on release` read this one list). The answer is kept until a branch or tag moves; a slow or failing git keeps the old one.
const { taskIdOfBranch } = require('./task-refs');
const { tipVerdictOf } = require('./merge-proof');

const SHA = /^[0-9a-f]{40,64}$/;
const HEADS = 'refs/heads/';
const TAGS = 'refs/tags/';
const MAX_SAME_TREE = 50; // branches that are not in main but carry a tree of main: each costs a few git calls
const MAX_TREE_COMMITS = 5; // commits of main with one tree that are looked at
// for-each-ref writes a byte as %xx (git log as %xNN)
const REF_FORMAT = '--format=%(refname)%1f%(objectname)%1f%(*objectname)%1f%(tree)%1f%(*tree)%1f%(committerdate:unix)%1f%(creatordate:iso-strict)';

const EMPTY = Object.freeze({ key: '', tasks: new Map(), branches: new Map(), releases: [] });

// Rows of the for-each-ref line above: { ref, sha (the commit, tags peeled), tree, time (seconds), created (ISO) }.
const refsOf = (out) => out.split('\n').filter(Boolean).map((line) => {
  const [ref, object, peeled, tree, peeledTree, time, created] = line.split('\x1f');
  return { ref, sha: peeled || object, tree: peeledTree || tree, time: Number(time) || 0, created: created || '' };
}).filter((row) => SHA.test(row.sha));

// The releases among `refs` (rows of refsOf), newest first: [{ name, time }]. mainTrees has(tree): a commit of main has that tree.
const releasesIn = (refs, mainTrees) => refs.filter((r) => r.ref.startsWith(`${TAGS}v`) && mainTrees.has(r.tree))
  .map((r) => ({ name: r.ref.slice(TAGS.length), time: r.created }))
  .sort((a, b) => (Date.parse(b.time) || 0) - (Date.parse(a.time) || 0));

// The same releases asked of git alone, for a caller that needs no branches (wait.js). Throws when git fails or main has no commit.
const readReleases = async ({ run, main = 'main' }) => {
  const lines = async (args) => {
    const { ok, out } = await run(args);
    if (!ok) throw new Error('git failed');
    return String(out || '');
  };
  const tags = await lines(['for-each-ref', REF_FORMAT, `${TAGS}v*`]);
  const trees = await lines(['log', '--format=%T', `${HEADS}${main}`, '--']);
  return releasesIn(refsOf(tags), new Set(trees.split('\n').map((tree) => tree.trim())));
};

// One word a task from what its branches say. branches: name -> 'in' | 'out' | '' | 'empty'; times: name -> the time (seconds) of
// the work that says it (an 'in' branch's tip, an 'out' branch's newest own commit). 'out' wins when its work is newer than every
// branch in main (the task was taken up again), else 'in' when one branch is in main, else ''. An empty branch (only put on its
// tip, and that tip is in main) is no branch of the task: a task with nothing else is left out, as one without a branch.
const tasksOf = (branches, times = new Map()) => {
  const byTask = new Map(); // id -> { inAt, outAt } (-1: none)
  for (const [name, state] of branches) {
    const id = taskIdOfBranch(name);
    if (!id || state === 'empty') continue;
    const seen = byTask.get(id) || { inAt: -1, outAt: -1 };
    const at = times.get(name) || 0;
    if (state === 'in') seen.inAt = Math.max(seen.inAt, at);
    if (state === 'out') seen.outAt = Math.max(seen.outAt, at);
    byTask.set(id, seen);
  }
  return new Map([...byTask].map(([id, { inAt, outAt }]) => [id, outAt >= 0 && outAt > inAt ? 'out' : inAt >= 0 ? 'in' : '']));
};

// run(args) -> Promise<{ ok, out }>. main: the main branch's name. waitMs: how long read() waits for git before it answers with the
// answer it has.
const createShipped = ({ run, main = 'main', waitMs = 5000 }) => {
  let answer = EMPTY;
  let pending = null;
  const verdicts = new Map(); // `${branch}\x1f${tip}` -> 'put' | 'made' | ''; kept once git answered

  const lines = async (args) => {
    const { ok, out } = await run(args);
    if (!ok) throw new Error('git failed');
    return String(out || '');
  };
  const refsMerged = async (sha, patterns) => new Set((await lines(['for-each-ref', `--merged=${sha}`, '--format=%(refname)', ...patterns])).split('\n').filter(Boolean));

  // What the branch's reflog says of its tip. A git that does not answer fails the whole build: the old answer stays, asked again next time.
  const verdictOf = async (name, tip) => {
    const key = `${name}\x1f${tip}`;
    if (!verdicts.has(key)) {
      const out = await lines(['reflog', 'show', '--format=%H%x1f%gs', `${HEADS}${name}`, '--']);
      if (verdicts.size > 1000) verdicts.clear();
      verdicts.set(key, tipVerdictOf({ reflog: out, branch: name, tip, main }));
    }
    return verdicts.get(key);
  };

  const newestOwn = async (tip, mainSha) => Number((await lines(['log', '-1', '--no-merges', '--format=%ct', tip, '--not', mainSha, '--'])).trim()) || 0;
  // Is commit `sha` outside the history of `tip`?
  const outsideOf = async (sha, tip) => Boolean((await lines(['rev-list', '-n1', sha, '--not', tip, '--'])).trim());

  const build = async (key, refs) => {
    const heads = refs.filter((r) => r.ref.startsWith(HEADS)).map((r) => ({ ...r, name: r.ref.slice(HEADS.length) }));
    const mainRef = heads.find((r) => r.name === main);
    if (!mainRef) return { ...EMPTY, key };
    const mainLog = (await lines(['log', '--format=%H %T %ct %P', mainRef.sha, '--'])).split('\n').filter(Boolean).map((l) => l.split(' '));
    const commitsOfTree = new Map();
    const firstParentOf = new Map();
    let newest = 0;
    for (const [sha, tree, time, parent] of mainLog) {
      if (!commitsOfTree.has(tree)) commitsOfTree.set(tree, []);
      commitsOfTree.get(tree).push(sha);
      firstParentOf.set(sha, parent || '');
      newest = Math.max(newest, Number(time) || 0);
    }
    const mainLine = new Set();
    for (let sha = mainRef.sha; sha && !mainLine.has(sha); sha = firstParentOf.get(sha)) mainLine.add(sha);

    const inMain = await refsMerged(mainRef.sha, [HEADS]);
    const joined = new Set();
    const sameTree = heads.filter((r) => r.name !== main && !inMain.has(r.ref) && commitsOfTree.has(r.tree)).slice(0, MAX_SAME_TREE);
    for (const release of sameTree) {
      let shipsIt = false;
      for (const sha of commitsOfTree.get(release.tree).slice(0, MAX_TREE_COMMITS)) if (!shipsIt && (await outsideOf(sha, release.sha))) shipsIt = true;
      if (shipsIt) for (const ref of await refsMerged(release.sha, [HEADS])) joined.add(ref);
    }

    const branches = new Map();
    const times = new Map();
    for (const head of heads) {
      if (head.name === main || !taskIdOfBranch(head.name)) continue;
      const verdict = await verdictOf(head.name, head.sha);
      const shippedTip = inMain.has(head.ref) || joined.has(head.ref);
      let state = '';
      if (verdict === 'put') {
        state = shippedTip ? 'empty' : ''; // put on work that is not in main (wip, a detached commit): nothing is proven
      } else if (shippedTip) {
        const madeHere = verdict === 'made' || !mainLine.has(head.sha);
        if (madeHere) { state = 'in'; times.set(head.name, head.time); }
      } else if (head.time > newest) {
        const own = await newestOwn(head.sha, mainRef.sha);
        if (own > newest) { state = 'out'; times.set(head.name, own); }
      }
      branches.set(head.name, state);
    }
    const releases = releasesIn(refs, commitsOfTree);
    return { key, tasks: tasksOf(branches, times), branches, releases };
  };

  const refresh = async () => {
    const { ok, out } = await run(['for-each-ref', REF_FORMAT, HEADS, `${TAGS}v*`]);
    if (!ok) return answer;
    const key = String(out || '');
    if (key === answer.key) return answer;
    try { answer = await build(key, refsOf(key)); } catch { /* git failed half way: the old answer stays */ }
    return answer;
  };

  // The newest answer; waits for git at most waitMs, then answers with the one it has while git goes on.
  const read = () => {
    if (!pending) pending = refresh().finally(() => { pending = null; });
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(answer), waitMs); });
    return Promise.race([pending, late]).finally(() => clearTimeout(timer));
  };

  return { read, last: () => answer };
};

module.exports = { createShipped, readReleases, tasksOf };
