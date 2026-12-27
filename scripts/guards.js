// `npm run guards`: the tests that fail only because a list was not kept up with a change, in under a minute, before a commit.
// A new file a credit host loads, a new error line of the server, a new value in a git call, a new hook: each failure says which list
// to edit. The full suite (`npm test`) still runs them all; this is no replacement for it.
// Only the named tests run (the rest of those files take minutes), and no lock is taken: a gate that runs does not hold this up.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

// null: every test of the file
const GUARDS = {
  'test/credit-host.test.js': ['test/credit-host-files.json lists every file of ours that a host loads, and it loads them all at its start'],
  'test/diagnostics.test.js': ['every error line the server process writes has its label'],
  'test/git-args.test.js': ['every git or helper call that takes a value is one that was looked at'],
  'test/unsupported-system.test.js': null,
  'test/changelog-repeats.test.js': null,
};

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const run = (files, names) => spawnSync(process.execPath, ['--test', '--test-concurrency=2', ...names.map((name) => `--test-name-pattern=^${escapeRegExp(name)}$`), ...files],
  { cwd: ROOT, stdio: 'inherit', env: { ...process.env, MONITOR_CONFIG: 'test/fixture-project/.claude/monitor.json' } }).status;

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
  const statuses = [run(named.map(([file]) => file), named.flatMap(([, names]) => names)), run(whole, [])];
  process.exitCode = statuses.every((status) => status === 0) ? 0 : 1;
};

main();
