// The short macOS lane of the remote gate (`npm run test:mac`, gate.remote.macLane): what the Linux runner cannot check.
//   1. the owner's words in the lines added since main (scripts/owner-text-check.js) and `claude plugin validate plugin`
//      (scripts/plugin-validate.js): `npm test` with no file named runs both, the runner skips them (no monitor state, no claude),
//      and a run of named files leaves them out
//   2. the tests that skip themselves, or leave a part out, on Linux. Each entry is a test file and the start of the names of its
//      tests that need macOS (sandbox-exec, lsof/ps, the groups of macOS, the real claude's wall, the machine lock, the text widths
//      of macOS fonts).
// It fails when a name is no longer in its file, when an entry ran no test, and when any test of the lane skips: a skip here is a
// test that nobody ran, on Linux or here.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const MAC_TESTS = [
  ['test/console-credit.test.js', 'a slow look of a busy Mac still gives the key'],
  ['test/console-credit.test.js', 'a stranger that takes over the process number of a child of the run during the look'],
  ['test/console-credit.test.js', 'the time for a look is not measured with the clock of the day'],
  ['test/console-credit.test.js', 'who hangs up during the look leaves nothing running'],
  ['test/console-credit.test.js', 'the processes between the holder and the run must be the same before and after the look'],
  ['test/control.test.js', 'a recorded process whose working folder cannot be read is unknown'],
  ['test/find-claude.test.js', 'another group that can write: refused'],
  ['test/machine-lock.test.js', 'the lock file stays, with the same inode, after take, release and a killed holder'],
  ['test/machine-lock.test.js', 'self-test: with the flag removed the module says there is no system lock'],
  ['test/machine-lock.test.js', 'AGENTDESK_MACHINE_LOCK_MECH=file beside a holder of the system lock'],
  ['test/ps-refused.test.js', 'the server answers inside a macOS sandbox that refuses ps'],
  ['test/ps-refused.test.js', 'a run on Console credit where ps '],
  ['test/real-claude.test.js', 'the real claude: '],
  ['test/verify-machine-lock.test.js', 'npm test: under a gate it does not wait for the gate'],
  ['test/agents-tile.test.js', 'the strip is one row or the phone layout'],
  ['test/credit-page.test.js', 'how to make the key: closed at first'],
  ['test/gear.test.js', 'the menu in a browser: saved by the server'],
  ['test/icon-legend.test.js', 'the key stands under the counts of the operations list'],
];

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const unescapeName = (name) => name.replace(/\\#/g, '#').replace(/\\\\/g, '\\');

// What is wrong with the TAP of the lane: entries that ran no test, and tests that skipped.
const tapProblems = (tap, tests = MAC_TESTS) => {
  const results = [...tap.matchAll(/^\s*(?:not )?ok \d+ - (.*?)(?: # (SKIP|TODO)\b(.*))?$/gm)].map(([, name, mark, why]) => ({ name: unescapeName(name), mark, why: (why || '').trim() }));
  const problems = tests.filter(([, start]) => !results.some(({ name, mark }) => name.startsWith(start) && mark !== 'SKIP')).map(([file, start]) => `${file}: no test named "${start}..." ran`);
  for (const { name, mark, why } of results) if (mark === 'SKIP') problems.push(`skipped: ${name}${why ? ` (${why})` : ''}`);
  return problems;
};

const main = () => {
  const lost = MAC_TESTS.filter(([file, name]) => !fs.readFileSync(path.join(ROOT, file), 'utf8').includes(name));
  if (lost.length) {
    for (const [file, name] of lost) console.error(`test:mac: ${file} has no test named "${name}..." any more; update scripts/test-mac.js`);
    process.exitCode = 1;
    return;
  }
  const words = require('./owner-text-check').main([ROOT]);
  if (words) { process.exitCode = words; return; }
  const plugin = require('./plugin-validate').main(ROOT);
  if (plugin) { process.exitCode = plugin; return; }
  const files = [...new Set(MAC_TESTS.map(([file]) => file))];
  const pattern = `^(?:${MAC_TESTS.map(([, name]) => escape(name)).join('|')})`;
  const folder = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'agentdesk-test-mac-'));
  try {
    const tapFile = path.join(folder, 'lane.tap');
    const run = spawnSync(process.execPath, [path.join(__dirname, 'test.js'), ...files, `--test-name-pattern=${pattern}`,
      '--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=tap', `--test-reporter-destination=${tapFile}`, ...process.argv.slice(2)], { cwd: ROOT, stdio: 'inherit' });
    if (run.status !== 0) { process.exitCode = run.status ?? 1; return; }
    const problems = tapProblems(fs.existsSync(tapFile) ? fs.readFileSync(tapFile, 'utf8') : '');
    for (const problem of problems) console.error(`test:mac: ${problem}`);
    process.exitCode = problems.length ? 1 : 0;
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
};

module.exports = { MAC_TESTS, tapProblems };
if (require.main === module) main();
