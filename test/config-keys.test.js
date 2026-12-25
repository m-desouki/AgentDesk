// A misspelled key in .claude/monitor.json has no effect; `start`, `status` and `init` say so in one line and run all the same.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { CLI_FILE, makeProject, projectEnv, runScript } = require('./helpers');
const { spawnSync } = require('child_process');
const { unknownKeys, unknownKeysLine, quotedBooleans, KNOWN } = require('../plugin/monitor/lib/config-keys');
const { loadConfig } = require('../plugin/monitor/lib/config');

test('a key nobody knows is named with the nearest known one, also inside a section', () => {
  const near = (raw) => unknownKeys(raw).map(({ key, near: word }) => [key, word]);
  assert.deepEqual(near({ langauge: 'ar', zebra: 1 }), [['langauge', 'language'], ['zebra', '']]);
  assert.deepEqual(near({ gate: { killgaurd: 'off', lanes: { full: { comand: 'x' } } }, janitor: { enable: false } }), [['gate.killgaurd', 'gate.killGuard'], ['gate.lanes.full.comand', 'gate.lanes.full.command'], ['janitor.enable', 'janitor.enabled']]);
  assert.deepEqual(near({ constructor: 1 }), [['constructor', '']], 'a name every object has is not a known key');
});

test('no word about what is right: comments, retired keys, model names, a section written as true or false', () => {
  assert.deepEqual(unknownKeys({ $schema: 'x', '//': 'a note', _note: 1, net: false, pricing: { 'some-model': { input: 1 } }, scheduler: { loadHard: 9, learning: {} } }), []);
  assert.equal(unknownKeysLine([]), '');
});

test('protectedBranches, which only the git hook reads, is known; a misspelling of it is named', () => {
  assert.deepEqual(unknownKeys({ protectedBranches: ['main'] }), []);
  assert.deepEqual(unknownKeys({ protectedBranchs: ['main'] }), [{ key: 'protectedBranchs', near: 'protectedBranches' }]);
  assert.deepEqual(unknownKeys({ gate: { protectedBranches: [] } }).map(({ key }) => key), ['gate.protectedBranches'], 'only at the top');
});

test('every key of the reference and of the example config is known, and the reference names every known key', () => {
  const known = (tree, prefix = '') => Object.entries(tree).flatMap(([name, below]) => [`${prefix}${name}`, ...(below === 1 ? [] : known(below, `${prefix}${name}.`))]);
  const all = new Set(known(KNOWN));
  for (const file of ['docs/REFERENCE.md', 'docs/ar/REFERENCE.md']) {
    const text = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const config = text.slice(text.indexOf('\n## 1.'), text.indexOf('\n## 2.'));
    const documented = [...config.matchAll(/^\| `([\w.<>]+)` \|/gm)].flatMap(([, key]) => (key.includes('<lane>') ? ['fast', 'full'].map((lane) => key.replace('<lane>', lane)) : [key]));
    assert.ok(documented.length > 40, file);
    for (const key of documented) assert.ok(all.has(key), `${file}: ${key}`);
    for (const key of [...all].filter((name) => name !== 'root' && !/^(ownerSteps|closingCheck|dispatchReminder|coordinatorReminders|editGuard|roleLine)\.enabled$/.test(name))) assert.ok(config.includes(`\`${key.replace(/lanes\.(fast|full)\./, 'lanes.<lane>.')}`) || config.includes(`\`${key}`), `${key} is not in ${file}`);
  }
  assert.deepEqual(unknownKeys(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'examples', 'demo', 'monitor.json'), 'utf8'))), []);
});

test('status says it once, a second init says it, and the project works as before', () => {
  const project = makeProject({ config: { langauge: 'en', language: undefined } });
  const line = /note: monitor\.json has a key AgentDesk does not know, without effect: "langauge" \(did you mean "language"\?\)/g;
  const status = runScript(project, 'control.js', ['status']);
  assert.equal(status.stdout.match(line)?.length, 1, status.stdout);
  assert.equal(status.stderr, '');
  assert.match(runScript(project, 'control.js', ['init', '--name', 'x', '--port', '7490']).stderr, line);
  assert.equal(loadConfig({ cwd: project.root, env: {} }).language, 'en');
  assert.equal(runScript(makeProject(), 'control.js', ['status']).stdout.includes('note: monitor.json'), false);
});

test('a true or false in quotes keeps the default, and status and a second init say it', () => {
  const raw = { openInBrowser: 'false', notifications: 'false', usage: { enabled: 'false' }, net: { enabled: 'false' }, janitor: { mainCheckoutGateOnly: 'true' } };
  assert.deepEqual(quotedBooleans(raw).map(({ key }) => key), ['openInBrowser', 'notifications', 'usage.enabled', 'net.enabled', 'janitor.mainCheckoutGateOnly']);
  assert.deepEqual(quotedBooleans({ net: 'false' }).map(({ key }) => key), ['net']);
  assert.deepEqual(quotedBooleans({ openInBrowser: false, net: false, usage: { enabled: true } }), []);
  const project = makeProject({ config: raw });
  const config = loadConfig({ cwd: project.root, env: {} });
  assert.deepEqual([config.openInBrowser, config.notifications, config.usage.enabled, config.net.enabled, config.janitor.mainCheckoutGateOnly], [true, true, true, true, false]);
  const line = /note: monitor\.json has true or false written in quotes, without effect: "openInBrowser": "false" \(the default, true, is used\)/g;
  const status = runScript(project, 'control.js', ['status']);
  assert.equal(status.stdout.match(line)?.length, 1, status.stdout);
  assert.match(runScript(project, 'control.js', ['init', '--name', 'x', '--port', '7490']).stderr, line);
});

test('requiresScript and planCommand of the full lane draw a note; those of the fast lane do not', () => {
  const lane = { command: 'npm test', requiresScript: 'x', planCommand: 'node plan.js' };
  const status = (lanes) => runScript(makeProject({ config: { gate: { lanes } } }), 'control.js', ['status']).stdout;
  assert.match(status({ full: lane }), /^note: monitor\.json: gate\.lanes\.full\.requiresScript and gate\.lanes\.full\.planCommand have no effect in the full lane$/m);
  assert.match(status({ full: { command: 'npm test', planCommand: 'x' } }), /^note: monitor\.json: gate\.lanes\.full\.planCommand has no effect in the full lane$/m);
  assert.doesNotMatch(status({ fast: lane, full: { command: 'npm test' } }), /no effect/);
});

test('the command line: a version, help that succeeds, and a word it does not know', () => {
  const run = (...args) => spawnSync(process.execPath, [CLI_FILE, ...args], { encoding: 'utf8', env: projectEnv(makeProject()) });
  const { version } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'plugin', '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.deepEqual([run('--version').status, run('--version').stdout.trim()], [0, version]);
  for (const args of [[], ['help'], ['--help'], ['-h']]) { const out = run(...args); assert.equal(out.status, 0); assert.match(out.stdout, /^usage: node /); }
  const typo = run('staus');
  assert.deepEqual([typo.status, typo.stdout], [2, '']);
  assert.equal(typo.stderr, `agentdesk: unknown command "staus", did you mean "status"?\nnode "${CLI_FILE}" help prints the list\n`);
  assert.match(run('toString').stderr, /^agentdesk: unknown command "toString"\n/);
});

test('a usage line shows the command a user can run, not the script behind it', () => {
  const project = makeProject();
  const bad = { feed: [], card: [], agent: [], deploy: [], gate: [], 'state-set': [], survey: ['--what'], 'ready-stats': ['--days', 'x'] };
  for (const [command, args] of Object.entries(bad)) {
    const { status, stderr } = spawnSync(process.execPath, [CLI_FILE, command, ...args], { cwd: project.root, encoding: 'utf8', env: projectEnv(project) });
    assert.equal(status, 2, command);
    assert.ok(stderr.includes(`usage: node "${CLI_FILE}" ${command}`), stderr);
    assert.doesNotMatch(stderr.replaceAll(CLI_FILE, ''), /\b[\w-]+\.js\b/, command);
  }
});

test('a language the monitor does not have is said, one it has is not', () => {
  const { unknownLanguageLine } = require('../plugin/monitor/lib/config-keys');
  for (const known of [undefined, 'ar', 'en', 'AR-eg', 'en_US']) assert.equal(unknownLanguageLine(known, ['ar', 'en']), '', String(known));
  assert.equal(unknownLanguageLine('fr', ['ar', 'en']), 'note: monitor.json has "language": "fr", which AgentDesk does not have (it has ar, en): the page is in English');
});

test('a key with invisible marks is shown without them', () => {
  assert.equal(unknownKeysLine([{ key: 'na\u202eme\u200b\u2028x', near: '' }]), 'note: monitor.json has a key AgentDesk does not know, without effect: "namex"');
});
