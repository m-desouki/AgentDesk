// What the Claude plugin directory asks of the plugin folder: annotated tools, a manifest with only the documented fields, a README
// of its own, no file the checks cannot take, and one contact address in the places meant for it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { PLUGIN_DIR, makeProject, projectEnv } = require('./helpers');

const REPO = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, '.claude-plugin', 'plugin.json'), 'utf8'));

const listTools = () => {
  const project = makeProject();
  const out = spawnSync(process.execPath, [path.join(PLUGIN_DIR, 'mcp', 'server.js')], { cwd: project.root, encoding: 'utf8', env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root }), input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`, timeout: 20000 });
  return JSON.parse(out.stdout).result.tools;
};

test('every MCP tool has a title and all four hints, and only the tools that write nothing say they are read-only', () => {
  const tools = listTools();
  assert.ok(tools.length >= 14);
  for (const { name, title, annotations } of tools) {
    assert.ok(typeof title === 'string' && title && title !== name, `${name}: title`);
    assert.equal(annotations.title, title, `${name}: a client that reads only the annotations finds the title too`);
    for (const hint of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) assert.equal(typeof annotations[hint], 'boolean', `${name}: ${hint}`);
    assert.ok(!(annotations.readOnlyHint && annotations.destructiveHint), name);
  }
  assert.equal(new Set(tools.map((tool) => tool.title)).size, tools.length, 'no two tools share a title');
  const named = (hint, value) => tools.filter((tool) => tool.annotations[hint] === value).map((tool) => tool.name).sort();
  assert.deepEqual(named('readOnlyHint', true), ['monitor_agents', 'monitor_usage']);
  // only adds a record; every other writing tool replaces or closes something
  assert.deepEqual(named('destructiveHint', false), ['monitor_agents', 'monitor_decision_create', 'monitor_feed', 'monitor_record_deploy', 'monitor_status', 'monitor_usage']);
});

test('a tool description says what the tool does and when it applies, and gives no orders', () => {
  for (const { name, description } of listTools()) {
    assert.match(description, /^[A-Z]/, name);
    assert.doesNotMatch(description, /\b(?:must|always|never|you decide|do not|right after|before dispatching)\b/i, name);
  }
});

test('plugin.json has only documented fields, its icon exists and its links are https', () => {
  // https://code.claude.com/docs/en/plugins/manifest-reference
  const known = ['name', 'displayName', 'version', 'description', 'author', 'homepage', 'repository', 'license', 'keywords', 'icon', 'documentationUrl', 'supportUrl', 'privacyPolicyUrl', 'hooks', 'mcpServers'];
  assert.deepEqual(Object.keys(manifest).filter((key) => !known.includes(key)), []);
  assert.ok(manifest.icon.startsWith('./') && fs.existsSync(path.join(PLUGIN_DIR, manifest.icon)));
  for (const key of ['homepage', 'repository', 'documentationUrl', 'supportUrl', 'privacyPolicyUrl']) assert.match(manifest[key], /^https:\/\/github\.com\/m-desouki\/AgentDesk/, key);
  for (const key of ['documentationUrl', 'privacyPolicyUrl']) assert.ok(fs.existsSync(path.join(REPO, manifest[key].split('/blob/main/')[1])), key);
});

test('the description says what the plugin shows, starts, stops and removes, and is the same in both manifests', () => {
  const market = JSON.parse(fs.readFileSync(path.join(REPO, '.claude-plugin', 'marketplace.json'), 'utf8')).plugins[0];
  assert.equal(market.description, manifest.description);
  for (const fact of [/^Coordinator monitor for Claude Code:/, /After \/agentdesk:start Claude starts ready tasks by itself/, /stops leftover processes/, /removes merged worktrees/, /Does nothing in a project until you run \/agentdesk:init/, /macOS and Linux, needs Node\.js 22/]) assert.match(manifest.description, fact);
  assert.ok(manifest.description.length <= 400, `${manifest.description.length} characters`);
  const readme = fs.readFileSync(path.join(PLUGIN_DIR, 'README.md'), 'utf8');
  for (const fact of [/links in the worktrees folder that point nowhere/, /git worktree prune/, /deletes 30 days after/]) assert.match(readme, fact);
});

test('the listing page is in the plugin folder and links only to full addresses: the plugin is installed without the rest of the repository', () => {
  const readme = fs.readFileSync(path.join(PLUGIN_DIR, 'README.md'), 'utf8');
  assert.ok(readme.split(/\s+/).length > 200);
  for (const [, target] of readme.matchAll(/\]\(([^)\s]+)\)/g)) assert.match(target, /^(?:https:\/\/|mailto:|#)/, target);
});

test('the contact address is the no-reply one in both manifests, and no tracked file links a mail address', () => {
  const owner = JSON.parse(fs.readFileSync(path.join(REPO, '.claude-plugin', 'marketplace.json'), 'utf8')).owner;
  assert.equal(manifest.author.email, 'noreply@agentdesk.invalid');
  assert.equal(owner.email, 'noreply@agentdesk.invalid');
  const tracked = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: REPO, encoding: 'utf8' }).split('\n').filter(Boolean);
  const isRegularFile = (file) => fs.existsSync(path.join(REPO, file)) && fs.statSync(path.join(REPO, file)).isFile();
  const mailLink = ['mail', 'to:'].join('');
  const holders = tracked.filter((file) => /\.md$/.test(file) && isRegularFile(file) && fs.readFileSync(path.join(REPO, file), 'utf8').includes(mailLink));
  assert.deepEqual(holders, []);
});

// Claude Code 2.1.145 refuses the whole of hooks.json over one event it does not know, and then no hook of the plugin runs. These are the
// ones it took. An event added later goes into a file of its own that plugin.json names, as Interrupt does.
test('hooks.json holds only events that old versions know, and the manifest names the file of the others', () => {
  const known = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'SubagentStart', 'SubagentStop', 'Stop', 'StopFailure', 'SessionEnd'];
  const eventsOf = (name) => Object.keys(JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'hooks', name), 'utf8')).hooks);
  assert.deepEqual(eventsOf('hooks.json').filter((event) => !known.includes(event)), []);
  assert.equal(manifest.hooks, './hooks/interrupt.json');
  assert.deepEqual(eventsOf('interrupt.json'), ['PermissionRequest', 'PostToolBatch', 'Interrupt', 'Notification', 'PreCompact']);
});
