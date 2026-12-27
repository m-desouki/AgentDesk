// The short macOS lane of the remote gate (`npm run test:mac`, gate.remote.macLane): only the tests that skip themselves, or leave a
// part out, on Linux, where the remote gate runs the rest. Each entry is a test file and the start of the names of its tests that
// need macOS (sandbox-exec, lsof/ps, the groups of macOS, the real claude's wall, the machine lock's descriptor, the text widths of
// macOS fonts). A name that is no longer in its file stops the lane: a renamed test must not leave the lane without a word.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const MAC_TESTS = [
  ['test/console-credit.test.js', 'a slow look of a busy Mac still gives the key'],
  ['test/console-credit.test.js', 'a stranger that takes over the process number of a child of the run during the look'],
  ['test/console-credit.test.js', 'the time for a look is not measured with the clock of the day'],
  ['test/console-credit.test.js', 'who hangs up during the look leaves nothing running'],
  ['test/control.test.js', 'a recorded process whose working folder cannot be read is unknown'],
  ['test/find-claude.test.js', 'another group that can write: refused'],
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

const main = () => {
  const lost = MAC_TESTS.filter(([file, name]) => !fs.readFileSync(path.join(ROOT, file), 'utf8').includes(name));
  if (lost.length) {
    for (const [file, name] of lost) console.error(`test:mac: ${file} has no test named "${name}..." any more; update scripts/test-mac.js`);
    process.exitCode = 1;
    return;
  }
  const files = [...new Set(MAC_TESTS.map(([file]) => file))];
  const pattern = `^(?:${MAC_TESTS.map(([, name]) => escape(name)).join('|')})`;
  const run = spawnSync(process.execPath, [path.join(__dirname, 'test.js'), ...files, `--test-name-pattern=${pattern}`, ...process.argv.slice(2)], { cwd: ROOT, stdio: 'inherit' });
  process.exitCode = run.status ?? 1;
};

module.exports = { MAC_TESTS };
if (require.main === module) main();
