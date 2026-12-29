const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { PLUGIN_DIR } = require('./helpers');

const DIR = path.join(PLUGIN_DIR, 'commands');

const CLI = 'node "${CLAUDE_PLUGIN_ROOT}/cli/agentdesk.js"';
// Exactly what each slash command may run without asking: only what never leaves the sandbox. The rest it runs is in RUNS.
const ALLOWED = { init: [], start: ['watch --once'], status: ['status'], stop: [] };
const RUNS = { init: ['init *'], start: ['start', 'restart', 'watch --once'], status: ['status'], stop: ['stop'] };
const rulesOf = (text) => [...((/^allowed-tools: (.+)$/m.exec(text) || [])[1] || '').matchAll(/Bash\((.+?)\)(?:, |$)/g)].map((found) => found[1]);

test('a slash command is allowed only the plugin calls it names, never every shell command', () => {
  assert.deepEqual(fs.readdirSync(DIR).sort(), Object.keys(ALLOWED).map((name) => `${name}.md`));
  for (const [name, calls] of Object.entries(ALLOWED)) {
    const text = fs.readFileSync(path.join(DIR, `${name}.md`), 'utf8');
    assert.deepEqual(rulesOf(text), calls.map((call) => `${CLI} ${call}`), name);
    assert.equal((/^allowed-tools:(.*)$/m.exec(text) || [])[1], calls.length ? ` ${calls.map((call) => `Bash(${CLI} ${call})`).join(', ')}` : undefined, `${name}: nothing else is allowed`);
  }
});

test('the text of a slash command gives the very command a permission rule allows, and so do the hooks', () => {
  const { cliCommand } = require('../plugin/monitor/lib/cli-command');
  const here = (rule) => rule.replace('${CLAUDE_PLUGIN_ROOT}', PLUGIN_DIR); // Claude Code puts the real path in the rule and in the text
  for (const [name, calls] of Object.entries(RUNS)) {
    const body = fs.readFileSync(path.join(DIR, `${name}.md`), 'utf8').split('---\n').slice(2).join('---\n');
    for (const call of calls) {
      const start = `${CLI} ${call.replace(/ \*$/, '')}`;
      assert.ok(body.includes(call.endsWith(' *') ? `\`${start} ` : `\`${start}\``), `${name}: ${start}`);
      assert.equal(cliCommand(call), here(`${CLI} ${call}`));
    }
  }
});

test('the allow rules init prints: the monitor\'s own tools, and the one exact command that waits for clicks', () => {
  const { allowRules, CLI_FILE } = require('../plugin/monitor/lib/cli-command');
  const installed = '/Users/you/.claude/plugins/cache/agentdesk/agentdesk/<version>/cli/agentdesk.js';
  assert.deepEqual(allowRules(installed), ['mcp__plugin_agentdesk_monitor__*', 'Bash(node "/Users/you/.claude/plugins/cache/agentdesk/agentdesk/<version>/cli/agentdesk.js" watch --once)']);
  assert.equal(allowRules()[1], `Bash(${CLI.replace('${CLAUDE_PLUGIN_ROOT}', PLUGIN_DIR)} watch --once)`, 'this copy, by its exact path');
  for (const rule of allowRules().filter((one) => one.startsWith('Bash('))) assert.ok(!rule.includes('*'), 'a star in a Bash rule also matches other commands');
  assert.equal(CLI_FILE, path.join(PLUGIN_DIR, 'cli', 'agentdesk.js'));
  for (const odd of ['/Users/you/my * tools/cli/agentdesk.js', '/Users/you/tools (old)/cli/agentdesk.js', '/x)/cli/agentdesk.js']) {
    assert.deepEqual(allowRules(odd), ['mcp__plugin_agentdesk_monitor__*'], `${odd}: no Bash rule, it could match more`);
  }
  const [tools, watch] = allowRules(installed);
  for (const file of ['README.md', 'README.ar.md', 'docs/GUIDE.md', 'docs/ar/GUIDE.md']) {
    const said = fs.readFileSync(path.join(PLUGIN_DIR, '..', file), 'utf8');
    assert.ok(said.includes(JSON.stringify(tools)) && said.includes(JSON.stringify(watch)), `${file} gives the same rules`);
    assert.doesNotMatch(said, /Bash\(node [^)\n]*\*[^)\n]*watch --once/, `${file}: no star in the Bash rule`);
  }
});

test('start restarts an old server only when nothing runs, and says so; status only reads', () => {
  const read = (name) => fs.readFileSync(path.join(DIR, `${name}.md`), 'utf8');
  assert.match(read('start'), /running gate or deploy[^\n]*If none runs, run `[^`]* restart` and tell the user[^\n]*If one runs, or you cannot tell, do not restart/);
  assert.match(read('status'), /`\/agentdesk:start` restarts it when no gate or deploy is running/);
  assert.doesNotMatch(read('status'), /agentdesk\.js" restart/);
});

test('no bin folder (claude.ai and Cowork do not install a plugin that has one), and no text that calls a bare agentdesk', () => {
  assert.equal(fs.existsSync(path.join(PLUGIN_DIR, 'bin')), false);
  const verbs = Object.keys({ start: 1, stop: 1, restart: 1, status: 1, init: 1, serve: 1, feed: 1, agent: 1, wait: 1, card: 1, deploy: 1, 'state-set': 1, watch: 1, usage: 1, janitor: 1, survey: 1, gate: 1 }).join('|');
  const bare = new RegExp(`(?<![/\\w:.-])agentdesk (?:${verbs})\\b`);
  const files = fs.readdirSync(PLUGIN_DIR, { recursive: true }).filter((file) => /\.(?:js|md|html|json|sh)$/.test(file));
  assert.ok(files.length > 50);
  for (const file of files) {
    const at = fs.readFileSync(path.join(PLUGIN_DIR, file), 'utf8').split('\n').findIndex((line) => bare.test(line));
    assert.equal(at, -1, `${file}:${at + 1}`);
  }
});

test('nothing tells Claude to leave the sandbox before trying: it goes out only when something is blocked', () => {
  for (const file of ['commands/init.md', 'commands/start.md', 'commands/stop.md', 'skills/coordinator/SKILL.md']) {
    const text = fs.readFileSync(path.join(PLUGIN_DIR, file), 'utf8');
    assert.doesNotMatch(text, /run (?:it|them|this)[^.]* outside the sandbox/i, file);
    assert.match(text, /run the same command again outside the sandbox/, file);
    assert.match(text, /ask no separate question in chat/, file);
    assert.match(text, /asks the user \(in Manual mode\) or decides by the user's permission mode and rules/, file);
  }
  for (const file of ['commands/init.md', 'commands/start.md', 'commands/stop.md', 'skills/coordinator/SKILL.md']) {
    assert.match(fs.readFileSync(path.join(PLUGIN_DIR, file), 'utf8'), /name that command to the user and say why, also when Claude Code asks nothing/, file);
  }
});

test('what is approved ahead is not sent outside the sandbox', () => {
  const read = (file) => fs.readFileSync(path.join(PLUGIN_DIR, file), 'utf8');
  assert.match(read('commands/status.md'), /Do not run `status` outside the sandbox, also when its output says to/);
  // anything added to a pre-approved command makes Claude Code ask
  assert.match(read('commands/status.md'), /Run exactly this command and add nothing to it/);
  assert.match(read('commands/start.md'), /watch --once`[^\n]*exactly this command with nothing added to it/);
  assert.doesNotMatch(read('commands/status.md'), /Exit code \d/);
  assert.doesNotMatch(read('commands/status.md'), /again outside the sandbox/);
  assert.match(read('commands/start.md'), /watch --once` with Bash `run_in_background: true`[^\n]*This one stays inside the sandbox/);
  assert.match(read('skills/coordinator/SKILL.md'), /Two commands stay inside: `status` and `watch --once`/);
  // issue 19: a Linux command sandbox has its own network, where the watcher cannot reach the monitor
  assert.match(read('commands/start.md'), /This one stays inside the sandbox[^\n]*when it prints `BLOCKED` \(exit 3; on Linux with the sandbox on it comes at once\)[^\n]*run the same command again outside the sandbox/);
  assert.match(read('skills/coordinator/SKILL.md'), /Except a `BLOCKED` from `watch --once` \(at once on Linux with the sandbox on[^\n]*\): run the same command again outside the sandbox/);
  assert.match(read('skills/coordinator/SKILL.md'), /^- `BLOCKED`: [^\n]*run the same command again outside the sandbox/m);
});

test('no text says that leaving the sandbox takes the user\'s approval: an allowed command leaves it without a question', () => {
  const claim = /ask the user to approve running|let the user approve|user's approval|approval of the user|the user approves it|ask the user to approve/i;
  for (const file of fs.readdirSync(PLUGIN_DIR, { recursive: true }).filter((name) => /\.(js|md)$/.test(name))) {
    const at = fs.readFileSync(path.join(PLUGIN_DIR, file), 'utf8').split('\n').findIndex((line) => claim.test(line.replace(/\\'/g, "'")));
    assert.equal(at, -1, `${file}:${at + 1}`);
  }
});

test('a command line on the plugin page gives the full command and is short enough to be read whole', () => {
  for (const file of fs.readdirSync(DIR)) {
    const text = fs.readFileSync(path.join(DIR, file), 'utf8');
    const line = /^description: "(.+)"$/m.exec(text)[1];
    assert.ok(line.length <= 58, `${file}: ${line.length} characters`);
    assert.ok(line.startsWith(`Type /agentdesk:${path.basename(file, '.md')} `), `${file} gives the full command`);
  }
});
