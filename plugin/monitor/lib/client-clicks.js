// One click per clientId (the page's own id for a click, sent again when it retries after an answer that never came). No dependencies.
// take(clientId, run): a click already taken is answered with its request ([200, request]) and run is not called. Attempts take turns:
// while one runs, a retry waits for it; when it failed, the first waiter to wake registers its own attempt before any await, and the
// other waiters wait on that one, so a failed first attempt never lets two retries write. The newest `max` clicks are kept in memory;
// lookup(clientId) finds older ones (the server: the request line that carries the clientId, also across a restart).
const createClientClicks = ({ lookup = () => null, max = 500 } = {}) => {
  const clicks = new Map(); // clientId -> Promise<request | null>
  const known = (clientId) => clicks.get(clientId) || lookup(clientId) || null;
  const take = async (clientId, run) => {
    for (let earlier = known(clientId); earlier; earlier = known(clientId)) {
      const taken = await earlier;
      if (taken) return [200, taken];
    }
    let finish;
    clicks.set(clientId, new Promise((resolve) => { finish = resolve; }));
    if (clicks.size > max) clicks.delete(clicks.keys().next().value);
    let result;
    try { result = await run(); } catch { result = null; }
    // anything else than [status, body] too: the click must end, or every retry waits for it for ever
    if (!Array.isArray(result)) result = [500, { error: 'internal error' }];
    const ok = result[0] === 200;
    if (!ok) clicks.delete(clientId); // a refused click may be sent again and checked again
    finish(ok ? result[1] : null);
    return result;
  };
  return { take };
};

module.exports = { createClientClicks };
