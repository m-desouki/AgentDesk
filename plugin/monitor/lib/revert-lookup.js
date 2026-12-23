// Which commits were undone by a revert, as seen from one commit (main's head, a deployed commit). The search walks the whole history,
// so its answer is kept: what a commit contains never changes. A search that failed or timed out is not an answer: it reads as «no
// reverts» for now, and is made again after a pause, not at every state build. No dependencies but lib/merge-proof.js.
const { undoneBy } = require('./merge-proof');

const RETRY_MS = 5 * 60 * 1000;
const KEPT = 4; // main's head, what is deployed, and room for a change of either

// readLog(sha) -> { ok, out }: the log undoneBy reads. sha is always a full hash, so one commit has one entry.
const createRevertLookup = ({ readLog, now = Date.now }) => {
  const entries = new Map(); // sha -> { answer: a promise, retryAt: set when the search failed }, the last used one at the end
  let generation = 0;
  const search = async (sha, entry, isRetry) => {
    const { ok, out } = await readLog(sha).catch(() => ({ ok: false, out: '' }));
    if (!ok) entry.retryAt = now() + RETRY_MS;
    else if (isRetry) generation += 1;
    return undoneBy(ok ? out : '');
  };
  const of = (sha) => {
    const known = entries.get(sha);
    const isDue = !!known && known.retryAt <= now();
    const entry = known && !isDue ? known : {};
    if (entry !== known) entry.answer = search(sha, entry, isDue);
    entries.delete(sha);
    entries.set(sha, entry);
    if (entries.size > KEPT) entries.delete(entries.keys().next().value);
    return entry.answer;
  };
  // generation grows when a retry has an answer: whoever keeps something worked out from an earlier one puts it in the key
  return { of, generation: () => generation };
};

module.exports = { createRevertLookup, RETRY_MS };
