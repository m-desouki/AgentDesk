// Small command-line scripts and the MCP server: argument handling.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { PLUGIN_DIR, makeProject, runScript, projectEnv } = require('./helpers');

const feedOf = (project) => fs.readFileSync(path.join(project.stateDir, 'feed.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));

test('L7 feed: text after -- is text, even when it looks like a flag', () => {
  const project = makeProject();
  assert.equal(runScript(project, 'feed.js', ['--kind', 'warn', '--', 'the flag is', '--kind', 'and', '--ref']).status, 0);
  assert.equal(runScript(project, 'feed.js', ['plain text', '--kind', 'done', '--ref', 'TASK-3']).status, 0);
  const [first, second] = feedOf(project);
  assert.deepEqual([first.kind, first.text], ['warn', 'the flag is --kind and --ref']);
  assert.deepEqual([second.kind, second.ref, second.text], ['done', 'TASK-3', 'plain text']);
});

test('0.2.1 feed: an over-long text is refused with how much too long it is, or cut with a marker on --truncate', () => {
  const project = makeProject();
  const long = 'ك'.repeat(310);
  const refused = runScript(project, 'feed.js', [long]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /310 characters, 10 over the feed's limit of 300: nothing was posted.*--truncate/);
  assert.equal(runScript(project, 'feed.js', ['--truncate', '--', long]).status, 0);
  const [entry] = feedOf(project);
  assert.equal([...entry.text].length, 300);
  assert.ok(entry.text.endsWith('…'));
});

test('L7 card: a decision title that starts with a dash is refused before the backlog CLI sees it', () => {
  const project = makeProject();
  const result = runScript(project, 'card.js', ['decision', JSON.stringify({ title: '--help', summary: 's' })]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /cannot start with "-"/);
});

const hasBacklogCli = spawnSync('backlog', ['--version'], { encoding: 'utf8' }).status === 0;
test('card suggestion-start: the draft becomes a task in one step and is gone from the drafts', { skip: hasBacklogCli ? false : 'the backlog CLI is not installed' }, () => {
  const project = makeProject({ withGit: true });
  const backlog = (...args) => spawnSync('backlog', args, { cwd: project.root, encoding: 'utf8', env: projectEnv(project) });
  assert.equal(backlog('init', 'demo', '--defaults', '--integration-mode', 'none', '--auto-open-browser', 'false', '--check-branches', 'false', '--include-remote', 'false').status, 0);
  backlog('task', 'create', 'older work');
  backlog('draft', 'create', 'first idea', '-l', 'suggestion');
  backlog('draft', 'create', 'second idea', '-l', 'suggestion');
  const names = (folder) => fs.readdirSync(path.join(project.root, 'backlog', folder)).sort();
  assert.equal(names('drafts').length, 2);
  const [firstId, secondId] = names('drafts').map((name) => name.split(' ')[0].toUpperCase());

  const wrongTitle = runScript(project, 'card.js', ['suggestion-start', JSON.stringify({ id: firstId, title: 'another idea' })]);
  assert.equal(wrongTitle.status, 1);
  assert.match(wrongTitle.stderr, /draft ids are reused\): nothing was changed/);
  assert.equal(names('drafts').length, 2);

  const started = runScript(project, 'card.js', ['suggestion-start', JSON.stringify({ id: firstId.toLowerCase(), title: 'first idea' })]);
  assert.equal(started.status, 0, started.stderr);
  const taskId = (/is now (TASK-\d+) and left the suggestions list/.exec(started.stdout) || [])[1];
  assert.ok(taskId, started.stdout);
  assert.deepEqual(names('drafts').map((name) => name.split(' ')[0].toUpperCase()), [secondId]);
  const taskFile = names('tasks').find((name) => name.toUpperCase().startsWith(`${taskId} `));
  assert.match(fs.readFileSync(path.join(project.root, 'backlog', 'tasks', taskFile), 'utf8'), /^title: first idea$/m);

  const again = runScript(project, 'card.js', ['suggestion-start', JSON.stringify({ id: firstId })]);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /no draft /);
  assert.equal(runScript(project, 'card.js', ['suggestion-start', JSON.stringify({ id: 'TASK-1' })]).status, 1);
  assert.equal(names('tasks').length, 2);
});

// One JSON-RPC call to the MCP server, with the project as CLAUDE_PROJECT_DIR.
const callTool = (project, name, args) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [path.join(PLUGIN_DIR, 'mcp', 'server.js')], { cwd: project.root, env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root }), stdio: ['pipe', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; if (out.includes('\n')) { child.kill(); try { resolve(JSON.parse(out.split('\n')[0])); } catch (e) { reject(e); } } });
  child.on('error', reject);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })}\n`);
});

test('L7 MCP: a missing or mistyped argument is a clear tool error, and nothing is written', async () => {
  const project = makeProject();
  const missing = await callTool(project, 'monitor_feed', {});
  assert.equal(missing.result.isError, true);
  assert.match(missing.result.content[0].text, /"text" is required/);
  const mistyped = await callTool(project, 'monitor_feed', { text: { not: 'a string' } });
  assert.match(mistyped.result.content[0].text, /"text" must be a string/);
  const badKind = await callTool(project, 'monitor_feed', { text: 'x', kind: 'loud' });
  assert.match(badKind.result.content[0].text, /"kind" must be one of/);
  assert.equal(fs.existsSync(path.join(project.stateDir, 'feed.jsonl')), false);
  const ok = await callTool(project, 'monitor_feed', { text: '--kind looks like a flag', kind: 'info' });
  assert.equal(ok.result.isError, undefined);
  assert.equal(feedOf(project)[0].text, '--kind looks like a flag');
});

test('rename: `agentdesk` is the command; the old `dockstrator` name still runs it and says it was renamed', () => {
  const project = makeProject();
  const bin = (name) => path.join(PLUGIN_DIR, 'bin', name);
  const current = spawnSync(process.execPath, [bin('agentdesk'), 'help'], { encoding: 'utf8' });
  assert.equal(current.status, 0);
  assert.match(current.stdout, /^usage: agentdesk <command>/);
  assert.equal(current.stderr, '');

  const old = spawnSync(process.execPath, [bin('dockstrator'), 'feed', 'posted through the old name'], { cwd: project.root, encoding: 'utf8', env: projectEnv(project) });
  assert.equal(old.status, 0);
  assert.match(old.stderr, /renamed to `agentdesk`/);
  assert.equal(feedOf(project).at(-1).text, 'posted through the old name');
  assert.equal(spawnSync(process.execPath, [bin('dockstrator'), 'no-such-command'], { encoding: 'utf8' }).status, 1);
});

test('MCP: initialize reports the plugin version from its manifest, not a constant', async () => {
  const project = makeProject();
  const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, '.claude-plugin', 'plugin.json'), 'utf8'));
  const child = spawn(process.execPath, [path.join(PLUGIN_DIR, 'mcp', 'server.js')], { cwd: project.root, env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root }), stdio: ['pipe', 'pipe', 'inherit'] });
  const reply = await new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; if (out.includes('\n')) { child.kill(); try { resolve(JSON.parse(out.split('\n')[0])); } catch (e) { reject(e); } } });
    child.on('error', reject);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
  });
  assert.equal(reply.result.serverInfo.version, manifest.version);
});

test('skills and commands give shell commands that work from an installed plugin (agentdesk ..., not node monitor/...)', () => {
  const files = [];
  const walk = (dir) => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { const full = path.join(dir, entry.name); if (entry.isDirectory()) walk(full); else if (entry.name.endsWith('.md')) files.push(full); } };
  walk(path.join(PLUGIN_DIR, 'skills'));
  walk(path.join(PLUGIN_DIR, 'commands'));
  for (const file of files) assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /(node |`)monitor\/[\w-]+\.js/, file);
});

test('agent: a task id written in lowercase (task-12) is recorded as TASK-12', () => {
  const project = makeProject();
  const out = runScript(project, 'agent.js', ['exec-lower', 'executor', 'working', 'task-12', 'work']);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(project.stateDir, 'agents.json'), 'utf8'))['exec-lower'].task, 'TASK-12');
});
