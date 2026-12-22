// The state files of the scheduler before the list "Ready now" (0.2.51 and older): suggestions, load samples, learned values, daily
// snapshots, and the reasons given for not following it. Nothing writes or reads them any more, and no other part of the monitor used
// them, so they are deleted once they have been untouched for 30 days; until then a return to the older version finds them as it left them.
const fs = require('fs');
const path = require('path');

const KEEP_MS = 30 * 86400000;
// Exact names only: another sched-* file in the folder is not ours to delete.
const OLD_FILE = /^sched-(?:(?:suggestions|samples|overrides|learned-history|snapshots-\d{8})\.jsonl|(?:areas|learned|learned-\d{8}(?:-\d+)?|outcomes|ignore|backfill)\.json)(?:\.\d+\.tmp)?$/;

// Returns the names removed.
const removeOldFiles = (stateDir, { now = Date.now(), keepMs = KEEP_MS } = {}) => {
  let names = [];
  try { names = fs.readdirSync(stateDir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  return names.filter((name) => {
    if (!OLD_FILE.test(name)) return false;
    const file = path.join(stateDir, name);
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || now - stat.mtimeMs < keepMs) return false;
      fs.unlinkSync(file);
      return true;
    } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
  });
};

module.exports = { removeOldFiles };
