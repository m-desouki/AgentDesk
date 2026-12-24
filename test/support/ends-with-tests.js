// Loaded by helpers.js into every node program a test starts, and into those that one starts (NODE_OPTIONS): it ends when the test file
// that started it is gone. A run that is cut off (kill -9, a closed terminal) cleans nothing up, and its servers and stand-in jobs would
// run on for hours. For cpuMs (helpers.js) it also notes the processor time the program took.
const fs = require('fs');
const { isMainThread } = require('worker_threads');

const CHECK_MS = 2000;
const LIMIT_MS = 30 * 60 * 1000; // whatever the check says: a container may keep the number of a process that ended
const isGone = (pid) => { try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; } };
const whenGone = (pid, end) => setInterval(() => { if (isGone(pid) || performance.now() > LIMIT_MS) end(); }, CHECK_MS);

const owner = Number(process.env.TEST_OWNER_PID);
if (isMainThread && owner && owner !== process.pid) {
  // SIGKILL: a server that is asked to end may wait for something
  whenGone(owner, () => process.kill(process.pid, 'SIGKILL')).unref();
  const notes = process.env.TEST_CPU_FILE;
  if (notes) process.on('exit', () => { const { user, system } = process.cpuUsage(); try { fs.appendFileSync(notes, `${user + system}\n`); } catch { /* the measure is over */ } });
}

module.exports = { whenGone };
