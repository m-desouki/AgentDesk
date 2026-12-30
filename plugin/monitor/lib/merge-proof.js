// Whether a merge on main really holds the work of a branch whose tip it brought in. Pure: no I/O. No dependencies.
//
// The same tip is not enough: a new branch without work of its own has a commit of main as its tip, and `git pull` or a main that was
// merged into another branch makes a merge that brought in just that commit. The branch's reflog says how the tip got there. And a
// merge that was reverted with git's own message is not in main any more, until that revert is reverted.

const MADE_HERE = /^(?:commit\b|cherry-pick(?!: fast-forward)|revert\b|am\b|(?:merge|pull)\b.*: Merge made by )/i;
const REBASED = /^(?:pull\b.*|rebase\b.*) \(finish\): \S+ onto ([0-9a-f]{7,64})$/i;
const PUT_AT = /^(?:branch: (?:Created from|Reset to)|reset: moving to) (.+)$/i;
const MOVED_UP = /^(merge|pull)\b(.*): Fast-forward$/i;

// Did the branch only get put on its tip, with no commit of its own there? reflog = the branch's entries, "<sha>\x1f<action>" a line.
// True only when an entry says so. A reflog that is missing, expired or switched off says nothing, nor does a tip that came from the
// branch of the same name on a remote (a clone): then the merge counts, as it did before there was this check. upstreamOf is asked
// only for a bare `git pull`.
const isPutOnTip = (facts) => tipVerdictOf(facts) === 'put';

// What the reflog says of the tip: 'put' (only put there, as above), 'made' (a commit, merge or rebase of its own made it there and
// nothing says otherwise), or '' (it says nothing clear).
// remotes: the names of the remotes whose main counts as main. A local branch whose name ends in /main is a branch like any other.
const tipVerdictOf = ({ reflog, branch, tip, main, upstreamOf = () => '', remotes = ['origin', 'upstream'] }) => {
  const names = new Set([main, `refs/heads/${main}`, ...remotes.flatMap((remote) => [`${remote}/${main}`, `remotes/${remote}/${main}`, `refs/remotes/${remote}/${main}`])]);
  const isMain = (source) => names.has(source);
  const isUnclear = (source) => source === 'FETCH_HEAD' || source.startsWith('@{u') || (source !== branch && source.endsWith(`/${branch}`));
  const actions = String(reflog || '').split('\n').map((line) => line.split('\x1f')).filter(([sha]) => sha === tip).map(([, action = '']) => action);
  const verdictOf = (action) => {
    const rebased = REBASED.exec(action);
    if (rebased) return tip.startsWith(rebased[1]) ? 'put' : 'made';
    if (MADE_HERE.test(action)) return 'made';
    const put = PUT_AT.exec(action);
    if (put) return isUnclear(put[1]) ? 'unclear' : 'put';
    const moved = MOVED_UP.exec(action);
    if (!moved) return /^fetch\b/.test(action) ? 'unclear' : '';
    const words = moved[2].split(' ').filter((word) => word && !word.startsWith('-'));
    const source = moved[1].toLowerCase() === 'merge' ? words[0] : words[1] || upstreamOf();
    return source && isMain(source) ? 'put' : 'unclear';
  };
  const verdicts = new Set(actions.map(verdictOf));
  if (verdicts.has('unclear')) return '';
  if (verdicts.has('made')) return 'made';
  return verdicts.has('put') ? 'put' : '';
};

// The commits that a revert on main undid. log = the commits of main whose message says so, children before
// parents, each "<sha>\x1f<message>\x1e": a revert that was itself reverted later is already known when its turn comes, and undoes nothing. Returns (sha) => boolean; a message may hold a short sha.
// The messages come from whoever wrote the history, so nothing here walks the hashes found so far.
const MAX_TARGETS = 100; // of one message
const SHORT = 7;
const undoneBy = (log) => {
  const undone = new Set(); // hashes as written, full or short
  const lengthsOf = new Map(); // first 7 characters -> the lengths they were written in
  const isUndone = (sha) => Boolean(sha) && [...(lengthsOf.get(sha.slice(0, SHORT)) || [])].some((length) => undone.has(sha.slice(0, length)));
  const add = (target) => {
    const start = target.slice(0, SHORT);
    undone.add(target);
    if (!lengthsOf.has(start)) lengthsOf.set(start, new Set());
    lengthsOf.get(start).add(target.length);
  };
  for (const entry of String(log || '').split('\x1e')) {
    const [sha, message = ''] = entry.trim().split('\x1f', 2);
    if (!sha || isUndone(sha)) continue;
    let taken = 0;
    for (const [, target] of message.matchAll(/^This reverts commit ([0-9a-f]{7,64})\b/gm)) {
      add(target);
      if (++taken === MAX_TARGETS) break;
    }
  }
  return isUndone;
};

module.exports = { isPutOnTip, tipVerdictOf, undoneBy };
