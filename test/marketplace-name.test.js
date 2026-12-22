// The marketplace's old name, agentdesk-local (plugin/monitor/lib/marketplace-name.js): an install under it still works, is told of the
// new name once per project and in `status`, and a server left running from the other name's folder is noticed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawnSync } = require('child_process');
const { PLUGIN_DIR, makeProject, projectEnv, readJson } = require('./helpers');
const { marketplaceOf, oldNameLines, oldNameNote, otherInstallLine, MOVE_COMMANDS } = require('../plugin/monitor/lib/marketplace-name');

const REPO = path.join(PLUGIN_DIR, '..');
const VERSION = readJson(path.join(PLUGIN_DIR, '.claude-plugin', 'plugin.json')).version;
const cliUnder = (marketplace) => `/Users/dev/.claude/plugins/cache/${marketplace}/agentdesk/1.2.3/cli/agentdesk.js`;
const [OLD, NEW] = [cliUnder('agentdesk-local'), cliUnder('agentdesk')];

// A copy of the plugin where Claude Code keeps an install of that marketplace.
const installUnder = (project, marketplace) => {
  const folder = path.join(project.root, '..', `${path.basename(project.root)}-plugins`, 'cache', marketplace, 'agentdesk', VERSION);
  fs.cpSync(PLUGIN_DIR, folder, { recursive: true });
  return { folder, cli: path.join(folder, 'cli', 'agentdesk.js') };
};
const run = (project, script, args = [], input = '') => spawnSync(process.execPath, [script, ...args], { cwd: project.root, env: projectEnv(project), encoding: 'utf8', input, timeout: 60000 }).stdout;
const freePort = () => new Promise((resolve) => { const probe = net.createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });

test('the marketplace is agentdesk, and the name is read from the install folder', () => {
  assert.equal(readJson(path.join(REPO, '.claude-plugin', 'marketplace.json')).name, 'agentdesk');
  assert.equal(marketplaceOf(OLD), 'agentdesk-local');
  assert.equal(marketplaceOf(NEW), 'agentdesk');
  assert.equal(marketplaceOf('node /Users/dev/tools/agentdesk/plugin/monitor/server.js'), '', 'a clone');
  assert.equal(marketplaceOf(undefined), '');
});

test('status lines and the session note: only under the old name, the note once per project', () => {
  const config = { stateDir: makeProject().stateDir };
  for (const file of [NEW, '/Users/dev/tools/agentdesk/plugin/cli/agentdesk.js']) {
    assert.deepEqual(oldNameLines(file), []);
    assert.equal(oldNameNote(config, { file }), '');
  }
  for (const command of MOVE_COMMANDS) assert.ok(oldNameLines(OLD).some((line) => line.trim() === command), command);
  const note = oldNameNote(config, { file: OLD });
  for (const command of MOVE_COMMANDS) assert.ok(note.includes(`\`${command}\``), command);
  assert.equal(oldNameNote(config, { file: OLD }), '');
  assert.notEqual(oldNameNote({ stateDir: makeProject().stateDir }, { file: OLD }), '', 'another project');
});

test('a server from the other name\'s install is named, in both directions; the same name or an unknown one is not', () => {
  const server = (cli) => `node ${cli.replace('cli/agentdesk.js', 'monitor/server.js')}`;
  assert.match(otherInstallLine(server(OLD), 'RESTART', NEW), /started from another install of the plugin \(agentdesk-local; this one is agentdesk\).*Restart it: RESTART\. If a gate or a deploy is running, wait/);
  assert.match(otherInstallLine(server(NEW), 'RESTART', OLD), /\(agentdesk; this one is agentdesk-local\)/);
  for (const [command, own] of [[server(OLD), OLD], [server(NEW), NEW], ['node /x/plugin/monitor/server.js', NEW], [server(OLD), '/x/plugin/cli/agentdesk.js'], [undefined, NEW]]) assert.equal(otherInstallLine(command, 'RESTART', own), '');
});

test('MIGRATION gives the commands the plugin prints, under the heading it links to', () => {
  const text = fs.readFileSync(path.join(REPO, 'MIGRATION.md'), 'utf8');
  assert.match(text, /^## The marketplace is now `agentdesk`$/m);
  assert.ok(text.includes(MOVE_COMMANDS.join('\n')));
  assert.ok(oldNameLines(OLD).at(-1).endsWith('MIGRATION.md#the-marketplace-is-now-agentdesk'));
});

test('a real install under the old name, then the move: state kept, the old server noticed and replaced', async (t) => {
  const project = makeProject({ withGit: true, config: { port: await freePort(), openInBrowser: false, janitor: { enabled: false } } });
  const [old, moved] = [installUnder(project, 'agentdesk-local'), installUnder(project, 'agentdesk')];
  t.after(() => { run(project, moved.cli, ['stop']); fs.rmSync(path.join(project.root, '..', `${path.basename(project.root)}-plugins`), { recursive: true, force: true }); });
  const sessionStart = (install, id) => JSON.parse(run(project, path.join(install.folder, 'hooks', 'record-agent.js'), [], JSON.stringify({ hook_event_name: 'SessionStart', session_id: id, cwd: project.root }))).hookSpecificOutput.additionalContext;

  assert.match(run(project, old.cli, ['start']), /server started/);
  assert.match(sessionStart(old, 's1'), /under its marketplace's old name/);
  assert.doesNotMatch(sessionStart(old, 's2'), /old name/, 'once per project, not per session');
  assert.match(run(project, old.cli, ['status']), /^name: .*agentdesk-local/m);
  assert.doesNotMatch(run(project, old.cli, ['status']), /^version:/m);

  assert.doesNotMatch(sessionStart(moved, 's3'), /old name/);
  const status = run(project, moved.cli, ['status']);
  assert.match(status, /^version: .*another install of the plugin \(agentdesk-local/m);
  assert.doesNotMatch(status, /^name:/m);
  assert.match(run(project, moved.cli, ['start']), /server already running[^\n]*\nthe running server was started from another install/);
  assert.match(run(project, moved.cli, ['restart']), /server: stopped[\s\S]*server started/);
  assert.doesNotMatch(run(project, moved.cli, ['status']), /^(?:version|name):/m);
});
