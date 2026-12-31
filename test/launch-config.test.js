// .claude/launch.json: the entry that lets the Claude desktop app show the monitor in its browser pane. It is merged into the
// file; nothing that was there is changed or lost.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { CLI_FILE, PLUGIN_DIR, tmpDir, makeProject, projectEnv, runScript, freshPort } = require('./helpers');
const { ensureLaunchEntry, findLaunchEntry } = require('../plugin/monitor/lib/launch-config');

const launchFile = (root) => path.join(root, '.claude', 'launch.json');
const readLaunch = (root) => JSON.parse(fs.readFileSync(launchFile(root), 'utf8'));
const writeLaunch = (root, value) => { fs.mkdirSync(path.join(root, '.claude'), { recursive: true }); fs.writeFileSync(launchFile(root), typeof value === 'string' ? value : JSON.stringify(value, null, 2)); };

test('launch.json: created when missing, with a url and no command', () => {
  const root = tmpDir();
  const result = ensureLaunchEntry({ root, port: 6400 });
  assert.deepEqual([result.name, result.changed, result.skipped], ['monitor', true, '']);
  assert.deepEqual(readLaunch(root), { version: '0.0.1', configurations: [{ name: 'monitor', url: 'http://127.0.0.1:6400', port: 6400 }] });
  assert.equal(findLaunchEntry({ root, port: 6400 }), 'monitor');
  // a second call changes nothing
  const before = fs.readFileSync(launchFile(root), 'utf8');
  assert.deepEqual([ensureLaunchEntry({ root, port: 6400 }).changed, fs.readFileSync(launchFile(root), 'utf8')], [false, before]);
});

test('launch.json: merged into an existing file; other entries and unknown keys stay as they are', () => {
  const root = tmpDir();
  const web = { name: 'web', runtimeExecutable: 'npm', runtimeArgs: ['run', 'dev'], port: 3000 };
  writeLaunch(root, { version: '0.0.1', note: 'kept', configurations: [web] });
  assert.equal(ensureLaunchEntry({ root, port: 6400 }).name, 'monitor');
  assert.deepEqual(readLaunch(root), { version: '0.0.1', note: 'kept', configurations: [web, { name: 'monitor', url: 'http://127.0.0.1:6400', port: 6400 }] });
});

test('launch.json: an entry named "monitor" that runs a command is never replaced; ours goes in as "agentdesk"', () => {
  const root = tmpDir();
  const own = { name: 'monitor', runtimeExecutable: 'node', runtimeArgs: ['monitor/server.js'], port: 6400 };
  writeLaunch(root, { version: '0.0.1', configurations: [own] });
  assert.equal(ensureLaunchEntry({ root, port: 6400 }).name, 'agentdesk');
  assert.deepEqual(readLaunch(root).configurations, [own, { name: 'agentdesk', url: 'http://127.0.0.1:6400', port: 6400 }]);
  // both names taken by entries with commands: nothing is written
  const second = tmpDir();
  const taken = [own, { name: 'agentdesk', runtimeExecutable: 'sh', runtimeArgs: ['x.sh'], port: 1 }];
  writeLaunch(second, { version: '0.0.1', configurations: taken });
  const result = ensureLaunchEntry({ root: second, port: 6400 });
  assert.equal(result.name, '');
  assert.match(result.skipped, /of your own/);
  assert.deepEqual(readLaunch(second).configurations, taken);
  assert.equal(findLaunchEntry({ root: second, port: 6400 }), '');
});

test('launch.json: our own entry follows a changed port; an entry for the same url under another name is reused', () => {
  const root = tmpDir();
  ensureLaunchEntry({ root, port: 6400 });
  assert.deepEqual([ensureLaunchEntry({ root, port: 6410, usedPort: 6400 }).name, readLaunch(root).configurations], ['monitor', [{ name: 'monitor', url: 'http://127.0.0.1:6410', port: 6410 }]]);
  const named = tmpDir();
  writeLaunch(named, { version: '0.0.1', configurations: [{ name: 'desk', url: 'http://127.0.0.1:6400', port: 6400 }] });
  assert.deepEqual([ensureLaunchEntry({ root: named, port: 6400 }).name, ensureLaunchEntry({ root: named, port: 6400 }).changed, readLaunch(named).configurations.length], ['desk', false, 1]);
});

test('launch.json: an entry named "monitor" without a command that this did not write is left as it is', () => {
  for (const own of [
    { name: 'monitor', url: 'https://status.example.com', port: 443 },
    { name: 'monitor', url: 'http://localhost:3000/grafana', port: 3000 },
    { name: 'monitor', url: 'http://localhost:3000' },
    { name: 'monitor', url: 'http://localhost:3000', port: 3000 },
    { name: 'monitor', url: 'http://127.0.0.1:3000', port: 3000 }, // looks like ours, on a port this monitor never had
    { name: 'monitor', url: 'http://127.0.0.1:3000', port: 3000, autoPort: true },
    { name: 'monitor', port: 3000 },
  ]) {
    const root = tmpDir();
    writeLaunch(root, { version: '0.0.1', configurations: [own] });
    assert.equal(ensureLaunchEntry({ root, port: 6400, usedPort: 6390 }).name, 'agentdesk', JSON.stringify(own));
    assert.deepEqual(readLaunch(root).configurations, [own, { name: 'agentdesk', url: 'http://127.0.0.1:6400', port: 6400 }]);
  }
});

test('launch.json: the url is 127.0.0.1 (localhost can resolve to ::1), and our older localhost entry is moved to it', () => {
  const root = tmpDir();
  writeLaunch(root, { version: '0.0.1', configurations: [{ name: 'monitor', url: 'http://localhost:6400', port: 6400 }] });
  assert.equal(ensureLaunchEntry({ root, port: 6400 }).changed, true);
  assert.deepEqual(readLaunch(root).configurations, [{ name: 'monitor', url: 'http://127.0.0.1:6400', port: 6400 }]);
  assert.equal(findLaunchEntry({ root, port: 6400 }), 'monitor');
});

test('launch.json: a file that is not valid, or not the expected shape, is left alone', () => {
  for (const text of ['{ not json', '[]', '{"configurations": {}}']) {
    const root = tmpDir();
    writeLaunch(root, text);
    const result = ensureLaunchEntry({ root, port: 6400 });
    assert.equal(result.name, '');
    assert.match(result.skipped, /left as it is/);
    assert.equal(fs.readFileSync(launchFile(root), 'utf8'), text);
  }
});

test('init adds the entry; "openInBrowser": false keeps the session note and the entry out', async () => {
  const root = path.join(tmpDir(), 'demo'); // init looks at the neighbour folders: other tests' projects must not be among them
  fs.mkdirSync(root);
  const port = freshPort();
  const made = runScript({ root }, CLI_FILE, ['init', '--name', 'demo', '--port', String(port)]);
  assert.equal(made.status, 0, made.stderr);
  assert.match(made.stdout, /browser pane: added the "monitor" entry/);
  assert.equal(readLaunch(root).configurations[0].url, `http://127.0.0.1:${port}`);

  const hook = (project) => JSON.parse(runScript(project, path.join(PLUGIN_DIR, 'hooks', 'record-agent.js'), [], { env: { CLAUDE_PROJECT_DIR: project.root }, input: JSON.stringify({ hook_event_name: 'SessionStart', cwd: project.root, session_id: 's1' }) }).stdout || '{}');
  const on = makeProject({ config: { port } });
  ensureLaunchEntry({ root: on.root, port });
  const note = JSON.stringify(hook(on));
  assert.match(note, /browser pane knows the page as \\"monitor\\"/);
  assert.match(note, new RegExp(`http://127.0.0.1:${port}`));
  const off = makeProject({ config: { port, openInBrowser: false } });
  assert.equal(/browser pane/.test(JSON.stringify(hook(off))), false);
  assert.equal(projectEnv(off).MONITOR_CONFIG, undefined);
});

test('launch.json: the layout the user wrote is kept: only the entry is put in or changed', () => {
  const cases = [
    ['{"version":"0.0.1","configurations":[{"name":"web","port":3000}]}\n', '{"version":"0.0.1","configurations":[{"name":"web","port":3000},{"name":"monitor","url":"http://127.0.0.1:6400","port":6400}]}\n'],
    ['{\r\n\t"configurations": [\r\n\t\t{ "name": "web", "runtimeArgs": ["a", "b"] }\r\n\t]\r\n}', '{\r\n\t"configurations": [\r\n\t\t{ "name": "web", "runtimeArgs": ["a", "b"] },\r\n\t\t{ "name": "monitor", "url": "http://127.0.0.1:6400", "port": 6400 }\r\n\t]\r\n}'],
    // a Windows editor's mark (BOM) at the start stays, and so do its \r\n
    ['\uFEFF{\r\n  "configurations": []\r\n}\r\n', '\uFEFF{\r\n  "configurations": [\r\n    {\r\n      "name": "monitor",\r\n      "url": "http://127.0.0.1:6400",\r\n      "port": 6400\r\n    }\r\n  ]\r\n}\r\n'],
    ['{\n    "configurations": []\n}\n', '{\n    "configurations": [\n        {\n            "name": "monitor",\n            "url": "http://127.0.0.1:6400",\n            "port": 6400\n        }\n    ]\n}\n'],
  ];
  for (const [before, after] of cases) {
    const root = tmpDir();
    writeLaunch(root, before);
    ensureLaunchEntry({ root, port: 6400 });
    assert.equal(fs.readFileSync(launchFile(root), 'utf8'), after);
    ensureLaunchEntry({ root, port: 6401, usedPort: 6400 });
    assert.equal(fs.readFileSync(launchFile(root), 'utf8'), after.replaceAll('6400', '6401'));
  }
});
