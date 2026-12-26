// One full test run at a time on this computer (`npm test`, so agents and gates): two or three suites at once made timing tests fail.
// The lock is a file in ~/.agentdesk, a folder no TMPDIR moves; it is made and judged like a gate lock (plugin/monitor/lib/gate-lock.js).
// A holder whose pid is gone, or now belongs to another process (another start time), is taken over.
// The gate reads the lines printed here (lib/gate-events.js, verify.js): their beginning is fixed.
// AGENTDESK_TEST_LOCK=off skips the lock; AGENTDESK_TEST_LOCK_DIR keeps it in another folder, for the tests of the lock itself.
const fs = require('fs');
const os = require('os');
const path = require('path');
const gateLock = require('../plugin/monitor/lib/gate-lock');

const NAME = 'test-suite';
const SAY_EVERY_MS = 60000;
const NOT_WRITABLE = ['EACCES', 'EPERM', 'EROFS'];

const lockDir = () => process.env.AGENTDESK_TEST_LOCK_DIR || path.join(os.homedir(), '.agentdesk');

// Waits for as long as it takes. Returns the function that gives the lock back. While it waits nothing is held, so a signal
// simply ends the process.
const takeSuiteLock = ({ worktree, dir = lockDir(), sayEveryMs = SAY_EVERY_MS, say = console.log }) => {
  const started = Date.now();
  let holderSaid = '';
  const onWait = (holder) => {
    const key = `${holder.pid} ${holder.at}`;
    if (key === holderSaid) return;
    holderSaid = key;
    say(`test lock: waiting for another full test run: pid ${holder.pid} in ${holder.worktree}, since ${holder.at}`);
  };
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    while (!gateLock.acquire(NAME, { dir, info: { worktree }, waitMs: sayEveryMs, onWait }).ok) say(`test lock: still waiting (${Math.round((Date.now() - started) / 60000)} min)`);
  } catch (e) {
    // a command sandbox may refuse the home folder: the tests still run, and the run says that nothing holds others back
    if (!NOT_WRITABLE.includes(e.code)) throw e;
    say(`test lock: ${dir} cannot be written (${e.code}), so this run and others do not wait for each other`);
    return () => {};
  }
  if (holderSaid) say(`test lock: taken after ${Math.round((Date.now() - started) / 1000)}s of waiting, the tests start`);
  return () => { gateLock.release(NAME, { dir }); };
};

module.exports = { takeSuiteLock, lockDir, NAME };
