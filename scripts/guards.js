// `npm run guards`: the tests that fail only because a list was not kept up with a change, in under a minute, before a commit.
// A new file a credit host loads, a new error line of the server, a new value in a git call, a new hook: each failure says which list
// to edit. The full suite (`npm test`) still runs them all; this is no replacement for it.
// Only the named tests run (the rest of those files take minutes), and no lock is taken: a gate that runs does not hold this up.
// `merge` runs it before each full gate where gate.quickCommand is "npm run guards" (lib/merge-checks.js, TASK-652).
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { testsEnv } = require('./test');

const ROOT = path.join(__dirname, '..');

// null: every test of the file
const GUARDS = {
  'test/credit-host.test.js': ['test/credit-host-files.json lists every file of ours that a host loads, and it loads them all at its start'],
  'test/diagnostics.test.js': ['every error line the server process writes has its label'],
  'test/git-args.test.js': ['every git or helper call that takes a value is one that was looked at'],
  'test/config-keys.test.js': ['every key of the reference and of the example config is known, and the reference names every known key'],
  'test/i18n.test.js': ['every key the page and the scripts use is in the dictionary, and every key in the dictionary is used'],
  'test/test-script.test.js': ['every file in windows-skips.json exists and has a short reason'],
  'test/problem-report.test.js': ['every hook that writes hooks.log under its own name is read as that hook, and the page has words for it'],
  'test/unsupported-system.test.js': null,
  'test/bash-hook-shells.test.js': ['a Bash call starts at most 2 hook shells, and every tool still gets one sign of life per event'],
  'test/changelog-repeats.test.js': null,
  'test/windows-hide.test.js': null,
};

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const run = (files, names) => spawnSync(process.execPath, ['--test', '--test-concurrency=2', ...names.map((name) => `--test-name-pattern=^${escapeRegExp(name)}$`), ...files],
  { cwd: ROOT, stdio: 'inherit', env: testsEnv(), windowsHide: true }).status;

const main = () => {
  const named = Object.entries(GUARDS).filter(([, names]) => names);
  // a name that matches nothing passes without a word
  const gone = named.flatMap(([file, names]) => { const source = fs.readFileSync(path.join(ROOT, file), 'utf8'); return names.filter((name) => !source.includes(`test('${name}'`)).map((name) => `${file}: "${name}"`); });
  if (gone.length) {
    console.error(`guards: no test of this name any more; write its new name in scripts/guards.js:\n${gone.join('\n')}`);
    process.exitCode = 1;
    return;
  }
  const whole = Object.keys(GUARDS).filter((file) => !GUARDS[file]);
  // the first red stops it: the gate of `merge` runs this before its full gate (gate.quickCommand), and one red is enough to say no
  const ok = run(named.map(([file]) => file), named.flatMap(([, names]) => names)) === 0 && run(whole, []) === 0;
  process.exitCode = ok ? 0 : 1;
};

main();
