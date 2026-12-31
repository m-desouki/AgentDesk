// Which marketplace an install came from (plugin/monitor/lib/marketplace-name.js), read from its folder: a server left running from
// another install's folder is noticed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { PLUGIN_DIR, makeProject, projectEnv, readJson, freshPort } = require('./helpers');
const { marketplaceOf, otherInstallLine } = require('../plugin/monitor/lib/marketplace-name');

const REPO = path.join(PLUGIN_DIR, '..');
const VERSION = readJson(path.join(PLUGIN_DIR, '.claude-plugin', 'plugin.json')).version;
const cliUnder = (marketplace) => `/Users/dev/.claude/plugins/cache/${marketplace}/agentdesk/1.2.3/cli/agentdesk.js`;
const [OLD, NEW] = [cliUnder('some-directory'), cliUnder('agentdesk')];

// A copy of the plugin where Claude Code keeps an install of that marketplace.
const installUnder = (project, marketplace) => {
  const folder = path.join(project.root, '..', `${path.basename(project.root)}-plugins`, 'cache', marketplace, 'agentdesk', VERSION);
  fs.cpSync(PLUGIN_DIR, folder, { recursive: true });
  return { folder, cli: path.join(folder, 'cli', 'agentdesk.js') };
};
const run = (project, script, args = []) => spawnSync(process.execPath, [script, ...args], { cwd: project.root, env: projectEnv(project), encoding: 'utf8', timeout: 60000 }).stdout;

test('the marketplace is agentdesk, and the name is read from the install folder', () => {
  assert.equal(readJson(path.join(REPO, '.claude-plugin', 'marketplace.json')).name, 'agentdesk');
  assert.equal(marketplaceOf(OLD), 'some-directory');
  assert.equal(marketplaceOf(NEW), 'agentdesk');
  assert.equal(marketplaceOf('node /Users/dev/tools/agentdesk/plugin/monitor/server.js'), '', 'a clone');
  assert.equal(marketplaceOf(undefined), '');
});

test('a server from another install is named, in both directions; the same name or an unknown one is not', () => {
  const server = (cli) => `node ${cli.replace('cli/agentdesk.js', 'monitor/server.js')}`;
  assert.match(otherInstallLine(server(OLD), 'RESTART', NEW), /started from another install of the plugin \(some-directory; this one is agentdesk\).*Restart it: RESTART\. If a gate or a deploy is running, wait/);
  assert.match(otherInstallLine(server(NEW), 'RESTART', OLD), /\(agentdesk; this one is some-directory\)/);
  for (const [command, own] of [[server(OLD), OLD], [server(NEW), NEW], ['node /x/plugin/monitor/server.js', NEW], [server(OLD), '/x/plugin/cli/agentdesk.js'], [undefined, NEW]]) assert.equal(otherInstallLine(command, 'RESTART', own), '');
});

test('a real second install: the old server noticed and replaced', async (t) => {
  const project = makeProject({ withGit: true, config: { port: freshPort(), openInBrowser: false, janitor: { enabled: false } } });
  const [old, moved] = [installUnder(project, 'some-directory'), installUnder(project, 'agentdesk')];
  t.after(() => { run(project, moved.cli, ['stop']); fs.rmSync(path.join(project.root, '..', `${path.basename(project.root)}-plugins`), { recursive: true, force: true }); });

  assert.match(run(project, old.cli, ['start']), /server started/);
  assert.doesNotMatch(run(project, old.cli, ['status']), /^version:/m);

  assert.match(run(project, moved.cli, ['status']), /^version: .*another install of the plugin \(some-directory/m);
  assert.match(run(project, moved.cli, ['start']), /server already running[^\n]*\nthe running server was started from another install/);
  assert.match(run(project, moved.cli, ['restart']), /server: stopped[\s\S]*server started/);
  assert.doesNotMatch(run(project, moved.cli, ['status']), /^version:/m);
});
