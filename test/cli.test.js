// Small command-line scripts and the MCP server: argument handling.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { CLI_FILE, PLUGIN_DIR, tmpDir, makeProject, runScript, projectEnv, needsBacklogCli } = require('./helpers');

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
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /310 characters, 10 over the feed's limit of 300: nothing was posted.*--truncate/);
  assert.equal(runScript(project, 'feed.js', ['--truncate', '--', long]).status, 0);
  const [entry] = feedOf(project);
  assert.equal([...entry.text].length, 300);
  assert.ok(entry.text.endsWith('…'));
});

test('L7 card: a decision title that starts with a dash is refused before the backlog CLI sees it', () => {
  const project = makeProject();
  const result = runScript(project, 'card.js', ['decision', JSON.stringify({ title: '--help', summary: 's' })]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /cannot start with "-"/);
});

test('card suggestion-start: the draft becomes a task in one step and is gone from the drafts', needsBacklogCli(), () => {
  const project = makeProject({ withGit: true });
  const backlog = (...args) => spawnSync('backlog', args, { cwd: project.root, encoding: 'utf8', env: projectEnv(project) });
  assert.equal(backlog('init', 'demo', '--defaults', '--auto-open-browser', 'false', '--check-branches', 'false', '--include-remote', 'false').status, 0);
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
  assert.equal(runScript(project, 'card.js', ['suggestion-start', JSON.stringify({ id: 'TASK-1' })]).status, 2);
  assert.equal(names('tasks').length, 2);

  // the real CLI keeps the draft's labels on the task: an idea put off for later loses `later` on the way
  backlog('draft', 'create', 'third idea', '-l', 'suggestion,later');
  const thirdId = names('drafts').map((name) => name.split(' ')[0].toUpperCase()).find((id) => id !== secondId);
  const third = runScript(project, 'card.js', ['suggestion-start', JSON.stringify({ id: thirdId, title: 'third idea' })]);
  assert.equal(third.status, 0, third.stderr);
  const thirdTask = (/is now (TASK-\d+) /.exec(third.stdout) || [])[1];
  const thirdFile = names('tasks').find((name) => name.toUpperCase().startsWith(`${thirdTask} `));
  const head = fs.readFileSync(path.join(project.root, 'backlog', 'tasks', thirdFile), 'utf8').split('\n---')[0];
  assert.match(head, /suggestion/);
  assert.doesNotMatch(head, /later/);
});

// The stand-in for `backlog` (test/support/fake-backlog.js) first in PATH; every call it gets is in calls.jsonl.
const fakeBacklogEnv = () => {
  const stand = tmpDir('agentdesk-fake-backlog-');
  fs.writeFileSync(path.join(stand, 'backlog'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(__dirname, 'support', 'fake-backlog.js')}" "$@"\n`, { mode: 0o755 });
  const calls = () => { try { return fs.readFileSync(path.join(stand, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)); } catch { return []; } };
  return { stand, calls, env: { PATH: `${stand}${path.delimiter}${process.env.PATH}`, FAKE_BACKLOG_DIR: stand } };
};

test('card suggestion-start: «Do it» on an idea put off for later gives a task without `later`, so it can start', () => {
  const idea = (n, labels) => `---\nid: DRAFT-${n}\ntitle: Idea ${n}\nstatus: Draft\ncreated_date: '2026-12-20 10:00'\nlabels:\n${labels.map((l) => `  - ${l}\n`).join('')}priority: medium\n---\n\nwords\n`;
  const project = makeProject({ files: {
    'backlog/tasks/task-1 - Older.md': '---\nid: TASK-1\ntitle: Older\nstatus: To Do\nlabels: []\n---\n',
    'backlog/drafts/draft-1 - Idea-1.md': idea(1, ['suggestion', 'later', 'ui']),
    'backlog/drafts/draft-2 - Idea-2.md': idea(2, ['suggestion']),
  } });
  const { calls, env } = fakeBacklogEnv();
  const labelsOf = (n) => (/^labels:\n((?: {2}- .*\n)*)/m.exec(fs.readFileSync(path.join(project.root, 'backlog/tasks', fs.readdirSync(path.join(project.root, 'backlog/tasks')).find((name) => name.startsWith(`task-${n} `))), 'utf8')) || [])[1];

  const later = runScript(project, 'card.js', ['suggestion-start', JSON.stringify({ id: 'DRAFT-1', title: 'Idea 1' })], { env });
  assert.equal(later.status, 0, later.stderr);
  assert.match(later.stdout, /is now TASK-2 and left the suggestions list/);
  assert.equal(labelsOf(2), '  - suggestion\n  - ui\n');
  assert.deepEqual(calls().at(-1), ['task', 'edit', 'TASK-2', '--remove-label', 'later']);

  const plain = runScript(project, 'card.js', ['suggestion-start', JSON.stringify({ id: 'DRAFT-2' })], { env });
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, /is now TASK-3 /);
  assert.equal(labelsOf(3), '  - suggestion\n');
  assert.deepEqual(calls().at(-1), ['draft', 'promote', 'DRAFT-2'], 'no label to take off: no edit');
});

test('card suggestion-start: when `later` cannot be taken off, the error says the task exists and how to free it', () => {
  const project = makeProject({ files: { 'backlog/drafts/draft-1 - Idea-1.md': "---\nid: DRAFT-1\ntitle: Idea 1\nstatus: Draft\nlabels: [suggestion, later]\n---\n" } });
  const { env } = fakeBacklogEnv();
  // the stand-in fails from the third call on: view and promote go through, the label edit does not
  const script = path.join(project.root, 'backlog-wrapper.sh');
  fs.writeFileSync(script, `#!/bin/sh\nn=$(cat "$FAKE_BACKLOG_DIR/count" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$FAKE_BACKLOG_DIR/count"\n[ $n -ge 3 ] && touch "$FAKE_BACKLOG_DIR/fail"\nexec "${process.execPath}" "${path.join(__dirname, 'support', 'fake-backlog.js')}" "$@"\n`, { mode: 0o755 });
  fs.copyFileSync(script, path.join(env.FAKE_BACKLOG_DIR, 'backlog'));
  const result = runScript(project, 'card.js', ['suggestion-start', JSON.stringify({ id: 'DRAFT-1' })], { env });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /DRAFT-1 is now TASK-1, but its label `later` is still there.*backlog task edit TASK-1 --remove-label later/s);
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

test('the CLI runs by its path from any folder of the project, and names that path in its own usage line', () => {
  const project = makeProject({ files: { 'src/deep/file.txt': '' } });
  const help = spawnSync(process.execPath, [CLI_FILE, 'help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.equal(help.stdout.split('\n')[0], `usage: node "${CLI_FILE}" <command> [args]`);
  const posted = spawnSync(process.execPath, [CLI_FILE, 'feed', 'posted by path'], { cwd: path.join(project.root, 'src', 'deep'), encoding: 'utf8', env: projectEnv(project) });
  assert.equal(posted.status, 0, posted.stderr);
  assert.equal(feedOf(project).at(-1).text, 'posted by path');
  assert.equal(spawnSync(process.execPath, [CLI_FILE, 'no-such-command'], { encoding: 'utf8' }).status, 2);
});

test('cliCommand: what a hook or a script prints runs as it is, also from a plugin folder with a space, a quote or a dollar in its name', () => {
  const parent = tmpDir();
  const plugin = path.join(parent, 'plug in $HOME "x"');
  for (const file of ['cli/agentdesk.js', 'monitor/lib/cli-command.js', 'monitor/lib/plain-name.js', 'monitor/lib/node-version.js', 'monitor/lib/no-debugger.js']) {
    fs.mkdirSync(path.dirname(path.join(plugin, file)), { recursive: true });
    fs.copyFileSync(path.join(PLUGIN_DIR, file), path.join(plugin, file));
  }
  const command = require(path.join(plugin, 'monitor', 'lib', 'cli-command.js')).cliCommand('help');
  const out = spawnSync('sh', ['-c', command], { cwd: parent, encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /^usage: node /);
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

// A Ctrl-C of a terminal goes to the whole process group: here the group of a wrapper whose input counts as a terminal gets it
test('TASK-676 P3-F20: a signal from a terminal reaches the command once', { skip: process.platform === 'win32' && 'no process groups', timeout: 30000 }, async () => {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, 'cli'));
  fs.mkdirSync(path.join(dir, 'monitor'));
  fs.copyFileSync(CLI_FILE, path.join(dir, 'cli', 'agentdesk.js'));
  fs.symlinkSync(path.join(PLUGIN_DIR, 'monitor', 'lib'), path.join(dir, 'monitor', 'lib'));
  const heard = path.join(dir, 'heard');
  fs.writeFileSync(path.join(dir, 'monitor', 'usage.js'), `const fs = require('fs'); let timer = null; process.on('SIGINT', () => { fs.appendFileSync(${JSON.stringify(heard)}, 'x'); timer = timer || setTimeout(() => process.exit(0), 700); }); setInterval(() => {}, 1000); process.stdout.write('up\\n');`);
  const stub = path.join(dir, 'tty.js');
  fs.writeFileSync(stub, "Object.defineProperty(process.stdin, 'isTTY', { value: true });");
  const child = spawn(process.execPath, ['-r', stub, path.join(dir, 'cli', 'agentdesk.js'), 'usage'], { detached: true, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  await new Promise((resolve) => { child.stdout.once('data', resolve); });
  process.kill(-child.pid, 'SIGINT');
  await new Promise((resolve) => { child.on('exit', resolve); });
  assert.equal(fs.readFileSync(heard, 'utf8'), 'x');
});
