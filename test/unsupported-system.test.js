// A system the plugin does not support (Windows without Git Bash) must get a plugin that does nothing, not one that stops the session.
// There a shell-form command hook runs in PowerShell, and a PreToolUse hook that fails refuses the call unless it says "onFailure":
// "continue" (code.claude.com/docs/en/hooks, "Failed hooks on Windows without Git Bash"); a Claude Code older than the field ignores it
// (tried: 2.1.145, 2.1.286). Any other exit code than 0 leaves a notice in the session. PowerShell knows no `exec` and no `eval`: it says so on stderr,
// goes on with the next statement, `exit 0`, and ends with that. No PowerShell was at hand: its rules are written down here, not tried.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { PLUGIN_DIR, tmpDir } = require('./helpers');

const REPO = path.join(__dirname, '..');
const allHooks = ['hooks.json', 'interrupt.json'].flatMap((name) => Object.entries(JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'hooks', name), 'utf8')).hooks))
  .flatMap(([event, entries]) => entries.flatMap(({ matcher = '', hooks }) => hooks.map((hook) => ({ event, matcher, ...hook }))));
const nameOf = ({ event, matcher, command }) => `${event} ${matcher || 'all'} ${command.replace(/^(?:exec node|set -- (\w+)) .*\/hooks\/([\w.-]+)".*$/, (_, arg = '', script) => `${script} ${arg}`.trim())}`;

test('in PowerShell, which has no `exec` and no `eval`, every hook does nothing and ends with 0, with node or without it', (t) => {
  const nodeOnly = tmpDir('node-only-');
  const nothing = tmpDir('nothing-');
  t.after(() => [nodeOnly, nothing].forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
  fs.symlinkSync(process.execPath, path.join(nodeOnly, 'node'));
  for (const hook of allHooks) {
    // What Windows PowerShell 5.1 has to read: outside of single quotes no `||`, `&&`, `[` or other text it would stop at.
    const seen = hook.command.replace(/'[^']*'/g, 'TEXT');
    assert.match(seen, /^(?:exec node "\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/[\w-]+\.js"|set -- [a-z]+ "\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/[\w-]+\.sh"; eval TEXT); exit 0$/, `${nameOf(hook)}: in plugin/hooks/hooks.json (or interrupt.json) write the command as: exec node "\${CLAUDE_PLUGIN_ROOT}/hooks/<file>.js"; exit 0, or for a shell script: set -- <word> "\${CLAUDE_PLUGIN_ROOT}/hooks/<file>.sh"; eval '[ ! -r "$2" ] || . "$2"; exit'; exit 0`);
    for (const PATH of [nodeOnly, nothing]) {
      const { status, stdout } = spawnSync('/bin/sh', ['-c', hook.command.replace(/^exec |\beval /, 'no-such-command ')], { cwd: nothing, encoding: 'utf8', timeout: 30000, input: '{}', env: { PATH, HOME: nothing, CLAUDE_PLUGIN_ROOT: PLUGIN_DIR, CLAUDE_PROJECT_DIR: nothing } });
      assert.deepEqual([status, stdout], [0, ''], nameOf(hook));
    }
  }
});

// On macOS and Linux "continue" is not quite the same as nothing: in Code Mode a hook that runs out of time refuses the call, and with
// "continue" it no longer does. So a guard never gets the field. "on-bash.sh temp" only warns: it has no field either, and guard-temp.js
// ends its own check long before the hook's time is up.
test('only the two hooks that record have "onFailure"; the guards do not', () => {
  assert.deepEqual(allHooks.filter((hook) => 'onFailure' in hook).map((hook) => [nameOf(hook), hook.onFailure]), [
    ['PreToolUse all on-agent-tool.sh start', 'continue'],
    ['PreToolUse Agent|Task record-agent.js', 'continue'],
  ], 'a guard never gets "onFailure": take it off that hook in plugin/hooks/*.json. Only a hook that records has it: then edit the onFailure list in test/unsupported-system.test.js');
  const bashGuards = allHooks.filter(({ event, matcher }) => event === 'PreToolUse' && matcher === 'Bash').map(nameOf);
  const listed = ['PreToolUse Bash on-bash.sh kill', 'PreToolUse Bash on-bash.sh checkout', 'PreToolUse Bash on-bash.sh branch', 'PreToolUse Bash on-bash.sh task', 'PreToolUse Bash on-bash.sh temp', 'PreToolUse Bash on-bash.sh push'];
  const edits = [...bashGuards.filter((name) => !listed.includes(name)).map((name) => `add '${name}' to`), ...listed.filter((name) => !bashGuards.includes(name)).map((name) => `remove '${name}' from`)]
    .map((edit) => `${edit} the list of PreToolUse Bash hooks in test/unsupported-system.test.js`);
  assert.deepEqual(bashGuards, listed, edits.join('\n') || 'test/unsupported-system.test.js: list the PreToolUse Bash hooks in the order of plugin/hooks/hooks.json');
});

// A copy of the files alone (an export) has no list and no attributes to ask git for.
const listed = spawnSync('git', ['ls-files', '*.sh'], { cwd: REPO, encoding: 'utf8' });
const NO_LIST = (listed.error || (listed.status !== 0 && !fs.existsSync(path.join(REPO, '.git')))) && 'git cannot list the files: this folder is not a repository, or git is missing';

test('git never gives the shell scripts CRLF endings', { skip: NO_LIST }, () => {
  assert.equal(listed.status, 0, listed.stderr);
  const scripts = listed.stdout.trim().split('\n');
  assert.ok(scripts.length >= 4);
  assert.deepEqual(scripts.filter((file) => fs.readFileSync(path.join(REPO, file), 'utf8').includes('\r')), []);
  const attributes = execFileSync('git', ['check-attr', 'eol', '--', ...scripts], { cwd: REPO, encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(attributes.filter((line) => !line.endsWith(': eol: lf')), [], 'add "*.sh text eol=lf" for these files to .gitattributes');
});
