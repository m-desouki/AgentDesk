// The dictionary for Node code (server, janitor, hooks), loaded so that a half-saved i18n.js can never take them down.
// i18n.js is edited in place while everything runs: one missing comma used to crash the recorder hook (agents stayed
// "working" for hours) and would stop a restarted server. Order: the file on disk; if it does not load, the last committed
// copy (git HEAD); only when both fail is the first error thrown. A fallback is reported once on stderr.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const LIVE_FILE = path.join(__dirname, '..', 'i18n.js');

// Runs the dictionary's source the way Node would require it, without touching the module cache.
const evaluate = (source, filename) => {
  const sandboxModule = { exports: {} };
  vm.runInThisContext(`(function (module, exports) {${source}\n})`, { filename })(sandboxModule, sandboxModule.exports);
  if (!sandboxModule.exports || !sandboxModule.exports.strings) throw new Error(`${filename} has no dictionary`);
  return sandboxModule.exports;
};

const committedSource = () => execFileSync('git', ['show', 'HEAD:./i18n.js'], { cwd: path.dirname(LIVE_FILE), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000, maxBuffer: 8 * 1024 * 1024, windowsHide: true });

const load = () => {
  try { return require(LIVE_FILE); } catch (liveError) {
    try {
      const api = evaluate(committedSource(), 'i18n.js@HEAD');
      process.stderr.write(`agentdesk: ${LIVE_FILE} does not load (${liveError.message}); using the last committed copy\n`);
      return api;
    } catch { throw liveError; }
  }
};

module.exports = load();
