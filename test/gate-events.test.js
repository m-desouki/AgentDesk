// Event lines of the gate (0.2.2): lib/gate-events.js and verify.js with --events-only / --no-stream / gate.streamEvents.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, runScript } = require('./helpers');
const { createEmitter, createLineSplitter, titleIndex } = require('../plugin/monitor/lib/gate-events');

const GATE_ENV = { VERIFY_NO_PREFLIGHT: '1' };
const emitted = (lines, options = {}) => {
  const out = [];
  const emitter = createEmitter({ lane: 'full', write: (line) => out.push(line), ...options });
  lines.forEach(emitter.push);
  return out;
};

test('GE1: a node --test failure line is an event at once, with the file and line from the test sources', () => {
  const locate = (name) => (name === 'adds two' ? 'math.test.js:12' : '');
  const out = emitted(['✔ fine (1.2ms)', '✖ adds two (3.4ms)', '✔ later (1ms)'], { locate });
  assert.deepEqual(out, ['GATE-FAIL full math.test.js:12 "adds two"']);
});

test('GE2: a failure the closing list repeats is reported once; an unknown location says so', () => {
  const out = emitted(['✖ a (1ms)', 'ℹ tests 2', '✖ failing tests:', 'test at x.test.js:3:1', '✖ a (1ms)', '✖ b (2ms)']);
  assert.deepEqual(out, ['GATE-FAIL full unknown:0 "a"', 'GATE-STEP summary', 'GATE-FAIL full unknown:0 "b"']);
});

test('GE3: TAP not ok lines count, skip and todo do not; Vitest and pytest failure lines carry their file', () => {
  const out = emitted(['ok 1 - fine', 'not ok 2 - broken', 'not ok 3 - later # SKIP no', ' FAIL  src/a.test.ts > suite > name', 'FAILED tests/test_a.py::test_x - assert 1 == 2']);
  assert.deepEqual(out, ['GATE-FAIL full unknown:0 "broken"', 'GATE-FAIL full src/a.test.ts:0 "suite > name"', 'GATE-FAIL full tests/test_a.py:0 "test_x"']);
});

test('GE4: milestones are said once and the splitter keeps a partial line for the next chunk', () => {
  const out = [];
  const emitter = createEmitter({ lane: 'fast', write: (line) => out.push(line) });
  const splitter = createLineSplitter(emitter.push);
  splitter.write('Biome lint (x) passed\nBiome lint (y) passed\n✖ sp');
  splitter.write('lit name (1ms)\n');
  splitter.flush();
  assert.deepEqual(out, ['GATE-STEP lint-passed', 'GATE-FAIL fast unknown:0 "split name"']);
});

test('GE5: titleIndex maps a test title to its file and line', () => {
  const project = makeProject({ files: { 'test/a.test.js': "const x = 1;\ntest('first one', () => {});\n\ntest('second', () => {});\n" } });
  const index = titleIndex(path.join(project.root, 'test'));
  assert.equal(index.get('first one'), 'a.test.js:2');
  assert.equal(index.get('second'), 'a.test.js:4');
});

const failingGate = (extra = {}) => makeProject({
  withGit: true,
  config: { gate: { lanes: { full: { command: 'node suite.js' } }, ...extra } },
  files: {
    'suite.js': "console.log('Biome lint (x) passed'); console.log('✔ ok one (1.0ms)'); console.log('✖ breaks (2.0ms)'); process.exit(1);\n",
    'test/t.test.js': "test('breaks', () => {});\n",
  },
});
const eventLines = (text) => text.split('\n').filter((line) => /^GATE-/.test(line));

test('GE6: a gate prints its event lines with the normal output, and GATE-DONE is last', () => {
  const project = failingGate();
  const res = runScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV });
  assert.equal(res.status, 1);
  assert.match(res.stdout, /MAIN: gate lane: full/);
  const events = eventLines(res.stdout);
  assert.deepEqual(events.slice(0, 3), ['GATE-STEP started full lane', 'GATE-STEP lint-passed', 'GATE-FAIL full t.test.js:1 "breaks"']);
  assert.match(events[events.length - 1], /^GATE-DONE failed \d+\.\d$/);
});

test('GE7: --events-only leaves nothing but GATE- lines on stdout; the normal output moves to stderr', () => {
  const project = failingGate();
  const res = runScript(project, 'verify.js', ['MAIN', '--events-only'], { env: GATE_ENV });
  assert.equal(res.status, 1);
  assert.ok(res.stdout.trim().split('\n').every((line) => /^GATE-/.test(line)), res.stdout);
  assert.match(res.stdout, /GATE-FAIL full t\.test\.js:1 "breaks"/);
  assert.match(res.stderr, /MAIN: gate lane: full/);
});

test('GE8: --no-stream and gate.streamEvents false print no event lines; --events-only still does', () => {
  const off = runScript(failingGate(), 'verify.js', ['MAIN', '--no-stream'], { env: GATE_ENV });
  assert.equal(eventLines(off.stdout).length, 0);
  const project = failingGate({ streamEvents: false });
  assert.equal(eventLines(runScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV }).stdout).length, 0);
  assert.match(runScript(project, 'verify.js', ['MAIN', '--events-only'], { env: GATE_ENV }).stdout, /GATE-DONE failed/);
});

test('GE9: a passing gate ends with GATE-DONE passed; a cached pass says so; bad flags are refused', () => {
  const project = makeProject({ withGit: true, config: { gate: { lanes: { full: { command: 'node ok.js' } } } }, files: { 'ok.js': 'process.exit(0);\n' } });
  const first = runScript(project, 'verify.js', ['MAIN', '--events-only'], { env: GATE_ENV });
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout.trim().split('\n').pop(), /^GATE-DONE passed \d+\.\d$/);
  const second = runScript(project, 'verify.js', ['MAIN', '--events-only'], { env: GATE_ENV });
  assert.match(second.stdout, /GATE-STEP cached\nGATE-DONE passed/);
  assert.equal(runScript(project, 'verify.js', ['MAIN', '--bogus'], { env: GATE_ENV }).status, 2);
  assert.equal(runScript(project, 'verify.js', ['MAIN', '--no-stream', '--events-only'], { env: GATE_ENV }).status, 2);
});

test('GE10: gate.streamEvents must be true or false', () => {
  const project = failingGate({ streamEvents: 'yes' });
  const res = runScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /gate\.streamEvents/);
});

// TASK-676 (audit P4-F6): a lane that runs node's tests and then another runner in one command
test('after node\'s closing list the next runner\'s failures are reported and counted again', () => {
  const lines = ['✖ a (1ms)', 'ℹ tests 2', '✖ failing tests:', '', 'test at x.test.js:3:1', '✖ a (1ms)', '  AssertionError: no', '      at x', '', ' RUN  v3.0.0 /repo', ' FAIL  src/a.test.ts > suite > name'];
  assert.deepEqual(emitted(lines).filter((line) => line.startsWith('GATE-FAIL')), ['GATE-FAIL full unknown:0 "a"', 'GATE-FAIL full src/a.test.ts:0 "suite > name"']);
  const { parseLine, newStats } = require('../plugin/monitor/lib/gate-live');
  const stats = newStats();
  lines.forEach((line) => parseLine(stats, line));
  assert.equal(stats.inSummary, false);
  assert.ok(stats.failures.some((failure) => JSON.stringify(failure).includes('suite > name')), JSON.stringify(stats.failures));
});
