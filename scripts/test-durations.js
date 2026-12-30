// Writes test/durations.json, the seconds each test file takes, from TAP logs of full runs (a remote gate's log in the state folder:
// logs/remote-gate-<commit>-<nonce>.tap). scripts/test.js cuts the suite into shards by it (TASK-651): the times only steer which file
// goes into which part, never whether a file runs, so a time that is off or missing costs speed, not safety.
//   node scripts/test-durations.js <log.tap> [<log.tap> ...]       the mean of the logs given, per file
// A TAP log names no file, so each top-level test is found by its name in the test files' text; a name that is in no file, or that
// is made at run time, is left out (its file then weighs a little less). A file with no time weighs the median when the suite is cut.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TOP = /^(?:not )?ok \d+ - (.*?)(?: # (?:SKIP|TODO)\b.*)?$/;
const DURATION = /^ {2}duration_ms: ([\d.]+)$/;
const unescape = (name) => name.replace(/\\#/g, '#').replace(/\\\\/g, '\\');

// a TAP log -> [{ name, ms }] of its top-level tests (a nested test is indented, so it is part of its parent's time)
const topLevelTests = (text) => {
  const tests = [];
  let last = null;
  for (const line of text.split('\n')) {
    const top = TOP.exec(line);
    if (top) { last = { name: unescape(top[1]), ms: 0 }; tests.push(last); continue; }
    const duration = DURATION.exec(line);
    if (duration && last && !last.ms) last.ms = Number(duration[1]);
  }
  return tests;
};

// A test name as the string literal that would make it, in each kind of quote.
const literals = (name) => {
  const escaped = name.replace(/\\/g, '\\\\');
  return [`'${escaped.replace(/'/g, "\\'")}'`, `"${escaped.replace(/"/g, '\\"')}"`, `\`${escaped.replace(/`/g, '\\`')}\``];
};

// { file: source text } and the tests of one log -> { file: seconds }; a name found in no file, or in more than one, goes to none
const fileTimes = (sources, tests) => {
  const files = Object.keys(sources);
  const times = {};
  for (const { name, ms } of tests) {
    const forms = literals(name);
    const found = files.filter((file) => forms.some((form) => sources[file].includes(form)));
    if (found.length === 1) times[found[0]] = (times[found[0]] || 0) + ms / 1000;
  }
  return times;
};

// several { file: seconds } -> the mean per file over the logs that have it, whole seconds, at least 1, in name order
const meanTimes = (tables) => {
  const sums = {};
  for (const table of tables) for (const [file, seconds] of Object.entries(table)) (sums[file] ??= []).push(seconds);
  return Object.fromEntries(Object.keys(sums).sort().map((file) => [file, Math.max(1, Math.round(sums[file].reduce((a, b) => a + b, 0) / sums[file].length))]));
};

const main = (logs) => {
  if (!logs.length) { console.error('usage: node scripts/test-durations.js <log.tap> [<log.tap> ...]'); process.exitCode = 2; return; }
  const dir = path.join(ROOT, 'test');
  const sources = Object.fromEntries(fs.readdirSync(dir).filter((name) => name.endsWith('.test.js')).map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf8')]));
  const tables = logs.map((log) => fileTimes(sources, topLevelTests(fs.readFileSync(log, 'utf8'))));
  const table = meanTimes(tables);
  fs.writeFileSync(path.join(dir, 'durations.json'), `${JSON.stringify(table, null, 1)}\n`);
  const total = Object.values(table).reduce((a, b) => a + b, 0);
  console.log(`test/durations.json: ${Object.keys(table).length} of ${Object.keys(sources).length} test files have a time, ${total}s in all, from ${logs.length} log(s)`);
};

module.exports = { topLevelTests, literals, fileTimes, meanTimes };
if (require.main === module) main(process.argv.slice(2));
