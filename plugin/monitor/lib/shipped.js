// What has shipped to main, proven from git and not from the shape of the history. No dependencies beyond lib/task-refs.js and
// lib/merge-proof.js; git is reached only through the `run` function it is given.
//
// A branch is in main when its tip is an ancestor of main, or an ancestor of a local branch whose tip has exactly the same tree as
// a commit of main: a release made as one squashed commit, or work rewritten while it was joined, keeps its tree. Trees are compared
// by id, never file by file. A branch that was only put on its tip, with no commit of its own, proves nothing (lib/merge-proof.js).
// A branch is out of main only when it has commits of its own newer than the newest commit of main; else nothing is said.
// Version tags v* on main are the releases. The answer is kept until a branch or tag moves; a slow or failing git keeps the old one.
const { taskIdOfBranch } = require('./task-refs');
const { isPutOnTip } = require('./merge-proof');

const SHA = /^[0-9a-f]{40,64}$/;
const HEADS = 'refs/heads/';
const TAGS = 'refs/tags/';
const MAX_SAME_TREE = 50; // branches that are not in main but carry a tree of main: each costs one git call
// for-each-ref writes a byte as %xx (git log as %xNN)
const REF_FORMAT = '--format=%(refname)%1f%(objectname)%1f%(*objectname)%1f%(tree)%1f%(committerdate:unix)%1f%(creatordate:iso-strict)';

const EMPTY = Object.freeze({ key: '', tasks: new Map(), branches: new Map(), releases: [] });

// Rows of the for-each-ref line above: { ref, sha (the commit, tags peeled), tree, time (seconds), created (ISO) }.
const refsOf = (out) => out.split('\n').filter(Boolean).map((line) => {
  const [ref, object, peeled, tree, time, created] = line.split('\x1f');
  return { ref, sha: peeled || object, tree, time: Number(time) || 0, created: created || '' };
}).filter((row) => SHA.test(row.sha));

// Merges what each branch says into one word a task: 'in' when one of its branches is in main, else 'out' when one is out, else ''.
const tasksOf = (branches) => {
  const tasks = new Map();
  for (const [name, state] of branches) {
    const id = taskIdOfBranch(name);
    if (!id) continue;
    const was = tasks.get(id);
    if (was === 'in' || (was === 'out' && state !== 'in')) continue;
    tasks.set(id, state);
  }
  return tasks;
};

// run(args) -> Promise<{ ok, out }>. main: the main branch's name. waitMs: how long read() waits for git before it answers with the
// answer it has.
const createShipped = ({ run, main = 'main', waitMs = 5000 }) => {
  let answer = EMPTY;
  let pending = null;
  const putOnTip = new Map(); // `${branch}\x1f${tip}` -> boolean; a tip never changes its reflog's verdict once git answered

  const lines = async (args) => {
    const { ok, out } = await run(args);
    if (!ok) throw new Error('git failed');
    return String(out || '');
  };
  const refsMerged = async (sha, patterns) => new Set((await lines(['for-each-ref', `--merged=${sha}`, '--format=%(refname)', ...patterns])).split('\n').filter(Boolean));

  const onlyPutOnTip = async (name, tip, mainName) => {
    const key = `${name}\x1f${tip}`;
    if (!putOnTip.has(key)) {
      const { ok, out } = await run(['reflog', 'show', '--format=%H%x1f%gs', `${HEADS}${name}`, '--']);
      if (!ok) return false; // no reflog says nothing, as in lib/merge-proof.js
      if (putOnTip.size > 1000) putOnTip.clear();
      putOnTip.set(key, isPutOnTip({ reflog: out, branch: name, tip, main: mainName }));
    }
    return putOnTip.get(key);
  };

  const newestOwn = async (tip, mainSha) => Number((await lines(['log', '-1', '--no-merges', '--format=%ct', tip, '--not', mainSha, '--'])).trim()) || 0;

  const build = async (key, refs) => {
    const heads = refs.filter((r) => r.ref.startsWith(HEADS)).map((r) => ({ ...r, name: r.ref.slice(HEADS.length) }));
    const mainRef = heads.find((r) => r.name === main);
    if (!mainRef) return { ...EMPTY, key };
    const mainLog = (await lines(['log', '--format=%T %ct', mainRef.sha, '--'])).split('\n').filter(Boolean).map((l) => l.split(' '));
    const mainTrees = new Set(mainLog.map(([tree]) => tree));
    const newest = Math.max(0, ...mainLog.map(([, time]) => Number(time) || 0));
    const inMain = await refsMerged(mainRef.sha, [HEADS, `${TAGS}v*`]);
    const joined = new Set();
    const sameTree = heads.filter((r) => r.name !== main && !inMain.has(r.ref) && mainTrees.has(r.tree)).slice(0, MAX_SAME_TREE);
    for (const release of sameTree) for (const ref of await refsMerged(release.sha, [HEADS])) joined.add(ref);

    const branches = new Map();
    for (const head of heads) {
      if (head.name === main || !taskIdOfBranch(head.name)) continue;
      if (inMain.has(head.ref) || joined.has(head.ref)) {
        branches.set(head.name, (await onlyPutOnTip(head.name, head.sha, main)) ? '' : 'in');
      } else {
        branches.set(head.name, head.time > newest && (await newestOwn(head.sha, mainRef.sha)) > newest ? 'out' : '');
      }
    }
    const releases = refs.filter((r) => r.ref.startsWith(`${TAGS}v`) && inMain.has(r.ref))
      .map((r) => ({ name: r.ref.slice(TAGS.length), time: r.created }))
      .sort((a, b) => String(b.time).localeCompare(String(a.time)));
    return { key, tasks: tasksOf(branches), branches, releases };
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

module.exports = { createShipped, tasksOf };
