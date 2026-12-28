// The names the reference promises from 1.0.0 on (docs/REFERENCE.md, "Stability"). A name listed here that disappears from the
// code fails this test. Adding a name does not: add it to its list once it is documented. A name leaves a list only with a new
// major version, and only after the old one has worked beside its replacement.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { CLI_FILE, PLUGIN_DIR, makeProject, projectEnv } = require('./helpers');
const { KNOWN } = require('../plugin/monitor/lib/config-keys');
const { OLD_NAMES, envValue, envName } = require('../plugin/monitor/lib/env-names');

// new name -> the old one, which keeps working
const RENAMED = {
  AGENTDESK_CONFIG: 'MONITOR_CONFIG',
  AGENTDESK_TRANSCRIPTS_DIR: 'MONITOR_TRANSCRIPTS_DIR',
  ...Object.fromEntries('LANE NO_CACHE TIMEOUT_S LOCK_WAIT_S BROWSER_WAIT_S NO_PREFLIGHT LOAD_MAX LOAD_WAIT_S LOAD_POLL_S NO_CAFFEINATE BACKGROUND_QOS'.split(' ').map((name) => [`AGENTDESK_GATE_${name}`, `VERIFY_${name}`])),
};

const words = (text) => text.trim().split(/\s+/);
const missingFrom = (have, promised) => promised.filter((name) => !have.includes(name));

const CONFIG_KEYS = words(`name title port language root repo backlogDir worktreesDir mainBranch stateDir archiveDir openInBrowser notifications
  remoteHosts protectedPorts permanentWorktrees pricing pages.map net.enabled usage.enabled usage.pricesFile requests.staleAfterHours
  deploy.backupPattern dispatchReminder.enabled coordinatorReminders.enabled editGuard.enabled ownerSteps.enabled ownerSteps.verbs ownerSteps.skipVerbs closingCheck.enabled closingCheck.verbs closingCheck.skipVerbs
  scheduler.mode scheduler.maxHeavy scheduler.loadStart
  gate.testDir gate.testNames gate.timeoutSeconds gate.streamEvents gate.jobCommands gate.killGuard gate.checkoutGuard
  gate.lanes.fast.command gate.lanes.full.command gate.lanes.full.usualSeconds gate.lanes.full.explain gate.lanes.full.requiresScript gate.lanes.full.planCommand
  janitor.enabled janitor.unscopedKinds janitor.mainCheckoutGateOnly janitor.fixtureScripts janitor.nextLauncherScripts janitor.plumbingScripts janitor.disposableIgnored`);
const COMMANDS = words('init start stop restart status diagnostics bind unbind survey watch feed agent wait card deploy usage janitor gate');
const CARD_VERBS = words('decision details suggestion-start action-open action-done request-close');
const SLASH_COMMANDS = words('init start status stop');
const TOOLS = {
  monitor_status: '',
  monitor_usage: '',
  monitor_agents: '',
  monitor_feed: 'text kind ref truncate',
  monitor_agent: 'id agentId role status task note model expectedMinutes waitingOn addTask',
  monitor_progress: 'row id agentId task match progress step expectedMinutes waitingOn',
  monitor_task_wait: 'task on why clear',
  monitor_review_verdict: 'row id agentId task match verdict',
  monitor_decision_create: 'title summary options combinable recommend task startsNothing',
  monitor_card_details: 'id title summary options combinable recommend task startsNothing',
  monitor_suggestion_start: 'id title',
  monitor_user_action_open: 'id title detail command risk question delegatable task',
  monitor_user_action_done: 'id',
  monitor_request_close: 'id status message asks',
  monitor_record_deploy: 'release commit backupStamp',
};
const ENVIRONMENT = words(`AGENTDESK_HOOKS_USE_MONITOR_CONFIG AGENTDESK_HOME AGENTDESK_SESSION_GUARD`);
const LINES = { 'lib/watch-verdict.js': words('UNVERIFIED UNCHECKED'), 'watch-buttons.js': words('NEW OPEN DONE'), 'lib/watch-blocked.js': words('BLOCKED'), 'lib/gate-events.js': words('GATE-STEP GATE-FAIL'), 'verify.js': words('GATE-DONE') };

const sources = () => fs.readdirSync(PLUGIN_DIR, { recursive: true }).filter((file) => /\.(?:js|sh)$/.test(file))
  .map((file) => fs.readFileSync(path.join(PLUGIN_DIR, file), 'utf8')).join('\n');

test('config keys', () => {
  const known = (tree, prefix = '') => Object.entries(tree).flatMap(([name, below]) => (below === 1 ? [`${prefix}${name}`] : [`${prefix}${name}`, ...known(below, `${prefix}${name}.`)]));
  assert.deepEqual(missingFrom(known(KNOWN), CONFIG_KEYS), []);
  const loader = fs.readFileSync(path.join(PLUGIN_DIR, 'monitor', 'lib', 'config.js'), 'utf8');
  assert.deepEqual(CONFIG_KEYS.filter((key) => !new RegExp(`\\b${key.split('.').pop()}\\b`).test(loader)), []);
});

test('commands, card verbs and slash commands', () => {
  const project = makeProject();
  const output = (args) => { const out = spawnSync(process.execPath, [CLI_FILE, ...args], { cwd: project.root, env: projectEnv(project), encoding: 'utf8' }); return out.stdout + out.stderr; };
  assert.deepEqual(missingFrom([...output(['help']).matchAll(/^ {2}([a-z-]+) /gm)].map(([, name]) => name), COMMANDS), []);
  assert.deepEqual(missingFrom([...output(['card']).matchAll(/^ {2}([a-z-]+): /gm)].map(([, name]) => name), CARD_VERBS), []);
  assert.deepEqual(missingFrom(fs.readdirSync(path.join(PLUGIN_DIR, 'commands')).map((file) => file.replace(/\.md$/, '')), SLASH_COMMANDS), []);
});

test('MCP tools and their parameters', () => {
  const input = `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`;
  const out = spawnSync(process.execPath, [path.join(PLUGIN_DIR, 'mcp', 'server.js')], { input, encoding: 'utf8', env: projectEnv(makeProject()), timeout: 20000 });
  const tools = new Map(JSON.parse(out.stdout).result.tools.map((tool) => [tool.name, Object.keys(tool.inputSchema.properties)]));
  assert.deepEqual(missingFrom([...tools.keys()], Object.keys(TOOLS)), []);
  for (const [name, parameters] of Object.entries(TOOLS)) assert.deepEqual(missingFrom(tools.get(name), parameters ? words(parameters) : []), [], name);
});

test('renamed variables: the new name wins, the old one still works', () => {
  assert.deepEqual(OLD_NAMES, RENAMED);
  const code = sources();
  for (const [name, old] of Object.entries(RENAMED)) {
    assert.equal(envValue(name, { [old]: 'a' }), 'a', old);
    assert.equal(envValue(name, { [old]: 'a', [name]: 'b' }), 'b', name);
    assert.deepEqual([envName(name, { [old]: 'a' }), envName(name, { [name]: 'b' })], [old, name]);
    assert.ok(new RegExp(`(envValue\\('|setting\\(')${name}'`).test(code), `${name} is read nowhere`);
  }
});

test('environment variables and output lines', () => {
  const code = sources();
  assert.deepEqual(ENVIRONMENT.filter((name) => !new RegExp(`\\b${name}\\b`).test(code)), []);
  for (const [file, prefixes] of Object.entries(LINES)) {
    const text = fs.readFileSync(path.join(PLUGIN_DIR, 'monitor', file), 'utf8');
    for (const prefix of prefixes) assert.match(text, new RegExp(`[\`'"]${prefix}\\b`), `${prefix} is not written by ${file}`);
  }
});

test('the reference names each renamed variable beside its old name, in both languages', () => {
  for (const [file, label] of [['docs/REFERENCE.md', 'old:'], ['docs/ar/REFERENCE.md', 'القديم:']]) {
    const text = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    for (const [name, old] of Object.entries(RENAMED)) assert.match(text, new RegExp(`\\| \`${name}(=[^\`]*)?\` \\(${label} \`${old}\`\\) \\|`), `${file}: ${name}`);
  }
});
