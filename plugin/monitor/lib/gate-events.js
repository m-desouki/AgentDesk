// Event lines of a running gate, for Claude Code's Monitor tool (0.2.2): one short line per fact, each starting with GATE-, so a
// filter (the CLI's `gate MAIN --events-only`, or `grep '^GATE-'`) leaves only what the coordinator should act on.
//   GATE-STEP <step>                                  a milestone (a few per gate)
//   GATE-FAIL <lane> <file>:<line> "<test name>"      a failing test, the moment its line is printed
//   GATE-DONE passed|failed|interrupted <seconds>                always the last line
// Pure apart from reading the test sources once (titleIndex). No dependencies: node --test prints one `✖ name (ms)` line per
// failing test (spec reporter) or `not ok n - name` (TAP); Vitest and pytest failure lines come from lib/test-summary.js.
// No TAP parser package is used: a failure line is one regular expression, and a parser would still need the title index below.
const fs = require('fs');
const path = require('path');
const { parseRunnerLine, inClosingList } = require('./test-summary');
const { readSmallFile } = require('./project-file');
const { inQuotes, named } = require('./plain-name');

const UNKNOWN_LOCATION = 'unknown:0';
const MAX_NAME = 200;

// Test title -> "<file>:<line>" from the test sources. A title used twice is ambiguous and maps to the first place.
const TITLE_RE = /\b(?:test|it)(?:\.(?:only|skip|todo))?\(\s*(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g;
const titleIndex = (testDir, readDir = fs.readdirSync, readFile = readSmallFile) => {
  const index = new Map();
  let names = [];
  try { names = readDir(testDir); } catch { return index; } // no test folder: every location is unknown
  for (const name of names) {
    if (!/\.test\.[cm]?[jt]s$/.test(name)) continue;
    let text = null;
    try { text = readFile(path.join(testDir, name)); } catch { /* unreadable */ }
    if (text === null) continue;
    TITLE_RE.lastIndex = 0;
    for (let m; (m = TITLE_RE.exec(text));) {
      if (m[1] === '`' && m[2].includes('${')) continue;
      const title = m[2].replace(/\\(['"`\\])/g, '$1');
      if (!index.has(title)) index.set(title, `${name}:${text.slice(0, m.index).split('\n').length}`);
    }
  }
  return index;
};

const RE_NODE_FAIL = /^\s*✖ (.+?) \([\d.]+ms\)\s*$/;
const RE_TAP_FAIL = /^\s*not ok \d+ - (.+?)\s*$/;
// a lane command that waits for another full test run says so in a line that starts like this (AgentDesk's own scripts/test-lock.js)
const RE_TEST_LOCK_WAIT = /^test lock: waiting /;
const RE_LINT_PASSED = /^Biome lint.* passed/;
const RE_SUMMARY_START = /^ℹ tests \d+/;

const oneLine = (text) => String(text).replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);

// An emitter keeps what it already said (a failure is reported once, the closing list of node --test repeats them all).
// `write(line)` receives each event line without the newline.
const createEmitter = ({ lane, locate = () => '', write }) => {
  const said = new Set();
  const steps = new Set();
  let inSummary = false;
  const step = (name) => { if (!steps.has(name)) { steps.add(name); write(`GATE-STEP ${name}`); } };
  const fail = (name, file) => {
    const clean = oneLine(name);
    if (!clean || said.has(clean)) return;
    said.add(clean);
    write(`GATE-FAIL ${lane} ${named(file || locate(clean) || UNKNOWN_LOCATION, MAX_NAME)} ${inQuotes(clean, MAX_NAME)}`);
  };
  const push = (line) => {
    if (RE_TEST_LOCK_WAIT.test(line)) { step('waiting-for-test-lock'); return; }
    if (RE_LINT_PASSED.test(line)) { step('lint-passed'); return; }
    if (RE_SUMMARY_START.test(line)) { step('summary'); return; }
    if (/^✖ failing tests:/.test(line)) { inSummary = true; return; }
    let m;
    if (inSummary && !inClosingList(line)) inSummary = false; // the next runner of the same lane begins
    if (inSummary) { // the closing list repeats each failure; a name not seen before is still reported
      if ((m = RE_NODE_FAIL.exec(line))) fail(m[1]);
      return;
    }
    if ((m = RE_NODE_FAIL.exec(line)) || (m = RE_TAP_FAIL.exec(line))) {
      if (/#\s*(?:SKIP|TODO)\b/i.test(line)) return;
      fail(m[1]);
      return;
    }
    const runner = parseRunnerLine(line);
    if (runner && runner.kind === 'failure') fail(runner.name, runner.file ? `${runner.file}:0` : '');
  };
  return { push, step };
};

// Splits a stream of text chunks into lines; the last partial line waits for the next chunk (or flush).
const createLineSplitter = (onLine) => {
  let carry = '';
  return {
    write(text) { const lines = (carry + text).split('\n'); carry = lines.pop(); lines.forEach(onLine); },
    flush() { if (carry) { onLine(carry); carry = ''; } },
  };
};

module.exports = { createEmitter, createLineSplitter, titleIndex, UNKNOWN_LOCATION };
