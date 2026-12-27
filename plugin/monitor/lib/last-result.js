'use strict';
// One real run per gapMs: a call while a run is going waits for that run, and a call within gapMs of the last finished one gets its
// result again without running. A failed run is not kept: the next call runs again. Used by GET /api/schedule/ready-pass (server.js),
// which anything on this computer can ask for, so that a loop of requests cannot keep the scheduler rebuilding.
const lastResult = (run, { gapMs, now = Date.now }) => {
  let going = null;
  let last = null; // { at, value }
  return () => {
    if (going) return going;
    if (last && now() - last.at < gapMs) return Promise.resolve(last.value);
    going = Promise.resolve().then(run).then(
      (value) => { last = { at: now(), value }; going = null; return value; },
      (error) => { going = null; throw error; },
    );
    return going;
  };
};

module.exports = { lastResult };
