// When a backlog write that failed is tried again (server.js settleCard). A few tries, retryMs apart, then one each backoffMs; a new
// click on the same card starts over. One entry per target, only while its write keeps failing.
const createSettleTries = ({ retryMs, maxTries, backoffMs, now = Date.now }) => {
  const byTarget = new Map(); // target -> { id, count, nextAt }
  const can = (target, id) => { const tries = byTarget.get(target); return !tries || tries.id !== id || now() >= tries.nextAt; };
  const failed = (target, id) => {
    const before = byTarget.get(target);
    const count = (before && before.id === id ? before.count : 0) + 1;
    byTarget.set(target, { id, count, nextAt: now() + (count < maxTries ? retryMs : backoffMs) });
  };
  const done = (target) => { byTarget.delete(target); };
  return { can, failed, done };
};

module.exports = { createSettleTries };
