// Matches a text against regular expressions that a project's config file brings. A cloned repository brings its own, and a short pattern can
// take hours on an ordinary text. Whether one can is not told safely from its shape, so the match itself has a time limit: V8 stops a
// pattern that is still trying. No outside dependencies.
const vm = require('vm');

const PATTERN_MS = 100; // an ordinary pattern needs far less than one
const ALL_MS = 250; // all the patterns of one call together

// Whether one of the patterns (strings) is found in the text. One that is stopped or fails counts as not found, and onFailed(position from 1,
// why) is told; the others are still tried while there is time.
const matchesAny = (sources, text, onFailed = () => {}, { patternMs = PATTERN_MS, allMs = ALL_MS } = {}) => {
  if (!sources.length) return false;
  const scope = vm.createContext({ text, pattern: null });
  const match = new vm.Script('pattern.test(text)');
  const deadline = performance.now() + allMs;
  for (const [at, source] of sources.entries()) {
    const left = Math.ceil(deadline - performance.now());
    if (left <= 0) { onFailed(at + 1, 'was not tried, the ones before it took too long'); return false; }
    try {
      scope.pattern = new RegExp(source);
      if (match.runInContext(scope, { timeout: Math.min(patternMs, left) })) return true;
    } catch (error) { onFailed(at + 1, error && error.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ? 'took too long and was stopped' : 'could not be run'); }
  }
  return false;
};

module.exports = { matchesAny, PATTERN_MS, ALL_MS };
