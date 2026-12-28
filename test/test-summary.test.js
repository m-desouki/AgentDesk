// Vitest and pytest summary lines for the live test view (plugin/monitor/lib/test-summary.js) and background gate jobs.
delete process.env.AGENTDESK_CONFIG; // it beats MONITOR_CONFIG: one from the shell or a gate would replace the fixture (TASK-599)
process.env.MONITOR_CONFIG = process.env.MONITOR_CONFIG || require('path').join(__dirname, 'fixture-project', '.claude', 'monitor.json'); // hermetic: these files load the project config when required, so they must not depend on npm test's env
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseRunnerLine } = require('../plugin/monitor/lib/test-summary');
const { jobOf } = require('../plugin/monitor/lib/background-jobs');

test('Vitest: the Tests line (with colours), its duration and a failed test', () => {
  assert.deepEqual(parseRunnerLine('      Tests  4 passed | 1 failed | 2 skipped (7)'), { kind: 'summary', summary: { tests: 7, pass: 4, fail: 1, skipped: 2 } });
  assert.deepEqual(parseRunnerLine('\u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m12 passed\u001b[39m\u001b[22m\u001b[90m (12)\u001b[39m'), { kind: 'summary', summary: { tests: 12, pass: 12, fail: 0, skipped: 0 } });
  assert.deepEqual(parseRunnerLine('   Duration  1.52s (transform 20ms, setup 0ms)'), { kind: 'duration', ms: 1520 });
  assert.deepEqual(parseRunnerLine(' FAIL  src/a.test.ts > math > adds'), { kind: 'failure', name: 'math > adds', file: 'src/a.test.ts' });
  assert.equal(parseRunnerLine(' Test Files  2 passed (2)'), null, 'the files line is not the test count');
});

test('pytest: the closing summary with or without rulers, and a FAILED line', () => {
  assert.deepEqual(parseRunnerLine('==== 2 failed, 10 passed, 1 skipped, 3 warnings in 1.23s ===='), { kind: 'summary', summary: { tests: 13, pass: 10, fail: 2, skipped: 1, duration_ms: 1230 } });
  assert.deepEqual(parseRunnerLine('5 passed in 0.40s'), { kind: 'summary', summary: { tests: 5, pass: 5, fail: 0, skipped: 0, duration_ms: 400 } });
  assert.deepEqual(parseRunnerLine('FAILED tests/test_a.py::test_x - AssertionError: no'), { kind: 'failure', name: 'test_x', file: 'tests/test_a.py' });
  assert.equal(parseRunnerLine('ℹ pass 5'), null);
  assert.equal(parseRunnerLine('all 3 checks in 2s look fine'), null);
});

test('gate.jobCommands: a matching background command is a gate job; the built-in kinds still win', () => {
  assert.equal(jobOf('pnpm run test --run', 'en'), null, 'unknown without the setting');
  const job = jobOf('cd app && pnpm run test --run', 'en', ['\\bpnpm (run )?test\\b']);
  assert.deepEqual([job.kind, job.title], ['gate', 'Test gate in the background']);
  assert.equal(jobOf('agentdesk gate MAIN', 'en', ['gate']).kind, 'gate-main');
});

test('the live parser counts a Vitest or pytest gate log from its summary, and knows its test count', () => {
  const { parseLine, newStats, testsInTail } = require('../plugin/monitor/lib/gate-live');
  const vitest = ['gate lane: fast (npm run test:fast)', ' ✓ src/a.test.ts (3 tests) 4ms', ' FAIL  src/b.test.ts > b > breaks', ' Test Files  1 failed | 1 passed (2)', '      Tests  1 failed | 5 passed (6)', '   Duration  900ms'];
  const st = newStats();
  for (const line of vitest) parseLine(st, line);
  assert.deepEqual([st.pass, st.fail, st.skipped], [5, 1, 0]);
  assert.deepEqual(st.summary, { tests: 6, pass: 5, fail: 1, skipped: 0, duration_ms: 900 });
  assert.deepEqual(st.failures, [{ name: 'b > breaks', file: 'src/b.test.ts' }]);
  assert.equal(testsInTail('gate lane: full\n===== 7 passed, 1 skipped in 2.00s =====\n'), 8);
  assert.equal(testsInTail('ℹ tests 41\n'), 41);
});

// Patterns of at most 200 characters that are valid but would take hours; without a limit this test would not end, so each runs in a child
// process that is killed after a while.
test('gate.jobCommands: a slow pattern is stopped, counts as no match and is reported; the next one still matches', () => {
  const lib = require('path').join(__dirname, '..', 'plugin', 'monitor', 'lib', 'background-jobs');
  const run = (patterns, command) => {
    const code = `const [patterns, command] = JSON.parse(process.argv[1]); const failed = []; const from = process.cpuUsage();
      const job = require(${JSON.stringify(lib)}).jobOf(command, 'en', patterns, [], '', (at, why) => failed.push([at, why]));
      const { user, system } = process.cpuUsage(from); console.log(JSON.stringify({ kind: job && job.kind, failed, ms: (user + system) / 1000 }));`;
    const child = require('child_process').spawnSync(process.execPath, ['-e', code, JSON.stringify([patterns, command])], { timeout: 15000, killSignal: 'SIGKILL', encoding: 'utf8' });
    assert.equal(child.signal, null, `${patterns[0]} was not stopped`);
    return JSON.parse(child.stdout);
  };
  const stopped = 'took too long and was stopped';
  const command = `npm test ${'a'.repeat(60)}!`;
  for (const slow of ['(a+)+$', '(a|a)*$', '(?:a|a?)+$', '(a*)*\\1$', '(?:(?:(?:a{0,50}){0,50}){0,50}){0,50}!x']) {
    const { kind, failed, ms } = run([slow, '\\bnpm test\\b'], command);
    assert.deepEqual([slow, kind, failed], [slow, 'gate', [[1, stopped]]]);
    assert.ok(ms < 3000, `${slow}: ${ms} ms`);
  }
  const many = run(Array(50).fill('(a+)+$'), command);
  assert.equal(many.kind, null);
  assert.ok(many.failed.length < 50 && many.failed.at(-1)[1].startsWith('was not tried'), 'the time of all of them together ends too');
  assert.ok(many.ms < 3000, `${many.ms} ms`);
});
