// Findings of the line-by-line review (TASK-668), group 6 part B: each test fails on the code before its fix.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { makeProject, makeStartedProject, startScript, runScript, waitFor, tmpDir, freshPort, readJson } = require('./helpers');

const lib = (name) => require(`../plugin/monitor/lib/${name}`);
const i18n = require('../plugin/monitor/lib/i18n-safe');
const HOUR = 3600 * 1000;
const posix = process.platform !== 'win32' && { skip: false };

test('L-A: an accepted suggestion with a click that has no time is settled, not older than its draft', () => {
  const { suggestionSettled } = lib('owner-wait');
  const settled = suggestionSettled({ id: 'DRAFT-1', created_date: '2026-11-19T10:00:00Z' }, { type: 'accept_suggestion', status: 'done' }, { staleAfterMs: HOUR });
  assert.equal(settled, true);
});

test('L-E: a clock set back does not serve an old answer for as long as the jump', async () => {
  const { lastResult, isRecent } = lib('last-result');
  let clock = 10 * HOUR;
  let runs = 0;
  const pass = lastResult(async () => (runs += 1), { gapMs: 3000, now: () => clock });
  await pass();
  clock -= HOUR;
  assert.equal(await pass(), 2);
  assert.deepEqual([isRecent(1000, 500, 1200), isRecent(1000, 500, 900), isRecent(1000, 500, 1600)], [true, false, false]);
});

test('L-E: server.js takes no stamp ahead of the clock for a fresh one', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'server.js'), 'utf8');
  const raw = source.match(/Date\.now\(\) - (?:hit|refsCache|timingCache|stampCache|snapshot|gitGuard|readyForHealth)\.at\b|now - i\.at >/g);
  assert.equal(raw, null);
});

test('L-E: a scannedAt an hour ahead of the clock drops no answer', () => {
  const usage = lib('usage');
  const project = makeProject();
  const config = require('../plugin/monitor/lib/config').loadConfigFile(path.join(project.root, '.claude', 'monitor.json'));
  const now = Date.now();
  const answer = (id) => ({ id, at: now, model: 'claude-opus-5-5', counts: [1, 2, 3, 4] });
  usage.recordUsage(config, [answer('a:0')], { now });
  const file = path.join(config.stateDir, 'usage.json');
  fs.writeFileSync(file, JSON.stringify({ ...readJson(file), scannedAt: new Date(now + HOUR).toISOString() }));
  const index = usage.recordUsage(config, [answer('b:0')], { now });
  assert.equal(index.days[usage.dayKey(now)]['claude-opus-5-5'].messages, 2);
});

test('L-E: after a clock set back a dead watcher does not read as alive, nor does an exit hold its grace', () => {
  const heartbeat = lib('watcher-heartbeat');
  const stateDir = tmpDir();
  const now = Date.now();
  heartbeat.beat(stateDir, { pid: 1234, now: now + HOUR });
  assert.equal(heartbeat.watcherStatus(stateDir, now).alive, false);
  heartbeat.markExited(stateDir, { pid: 1234, now: now + HOUR });
  assert.equal(heartbeat.watcherStatus(stateDir, now).graceLeftMs, 0);
  heartbeat.beat(stateDir, { pid: 1234, now });
  assert.equal(heartbeat.watcherStatus(stateDir, now - 1000).alive, true);
});

test('P2-F19: an agent row with no startedAt does not date the task from the year 2000', async (t) => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port }, files: { 'backlog/tasks/task-1 - One.md': "---\nid: TASK-1\ntitle: One\nstatus: In Progress\n---\n" } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({ 'exec-1': { id: 'exec-1', role: 'executor', task: 'TASK-1', status: 'working', updatedAt: new Date().toISOString() } }));
  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  let row;
  await waitFor(async () => { try { row = (await (await fetch(`http://127.0.0.1:${port}/api/state`)).json()).pipeline.rows.find((r) => r.id === 'TASK-1'); return Boolean(row); } catch { return false; } }, { what: 'the row', timeoutMs: 15000 });
  assert.equal(row.startedAt, '');
});

test('P2-F6: a verdict on a finished reviewer row keeps the time the run ended', () => {
  const project = makeStartedProject();
  const ended = '2026-01-01T00:00:00.000Z';
  const file = path.join(project.stateDir, 'agents.json');
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ 'review-1': { id: 'review-1', role: 'reviewer', task: 'TASK-1', status: 'done', startedAt: ended, updatedAt: ended } }));
  const result = runScript(project, 'agent.js', ['--row', 'review-1', '--verdict', 'pass']);
  assert.equal(result.status, 0, result.stderr);
  const row = readJson(file)['review-1'];
  assert.deepEqual([row.verdict, row.updatedAt], ['pass', ended]);
});

test('P2-F9: a $ in the backup stamp is written as it is', () => {
  const project = makeStartedProject({ config: { deploy: { backupPattern: 'db-{stamp}.gz' } } });
  const result = runScript(project, 'record-deploy.js', ['v1', 'abcd1234', '2026$$12$&']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readJson(path.join(project.stateDir, 'deploy.json')).backup, 'db-2026$$12$&.gz');
});

test('P2-F31, F32, F33: whole words only, and an option that only begins with defer or no is a choice', () => {
  const { reviewer, rejectOption, postponeOption } = i18n.match;
  assert.equal(reviewer.test('Add an image preview to the upload form'), false);
  assert.equal(reviewer.test('Review TASK-3'), true);
  for (const label of ['Defer loading until the first scroll', 'Reject requests without a token', 'No-code editor', 'Postpone button on the card']) {
    assert.deepEqual([rejectOption.test(label), postponeOption.test(label)], [false, false], label);
  }
  for (const label of ['No', 'No, keep it', 'No - too costly', 'No thanks', 'Reject', 'Reject it', 'Decline.', 'Defer', 'Defer this for now', 'Postpone until the release', 'Later']) {
    assert.equal(rejectOption.test(label), true, label);
  }
  for (const label of ['Defer', 'Postpone it', 'Later']) assert.equal(postponeOption.test(label), true, label);
  for (const language of ['ar', 'en']) assert.equal(i18n.translate(language, 'ops.limit'), 'ops.limit');
});

test('P6-L8: stop does not signal a pid on the word of whoever answers on the port', posix, async (t) => {
  const port = freshPort();
  const project = makeStartedProject({ config: { port } });
  const script = (body) => { const dir = tmpDir(); const file = path.join(dir, 'server.js'); fs.writeFileSync(file, body); return { dir, file }; };
  const start = (file, args = []) => { const child = spawn(process.execPath, [file, ...args], { cwd: path.dirname(file), stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }); t.after(() => child.kill('SIGKILL')); return child; };
  const victim = start(script('console.log("up"); setInterval(() => {}, 1000);').file);
  const liar = start(script(`require('http').createServer((q, s) => s.end(JSON.stringify({ root: ${JSON.stringify(project.root)}, pid: ${victim.pid} }))).listen(${port}, '127.0.0.1', () => console.log('up'));`).file);
  await Promise.all([victim, liar].map((child) => new Promise((resolve) => child.stdout.once('data', resolve))));
  const result = runScript(project, 'control.js', ['stop']);
  assert.equal(victim.exitCode === null && victim.signalCode === null, true, result.stdout + result.stderr);
  assert.doesNotThrow(() => process.kill(victim.pid, 0));
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(victim.signalCode, null);
});

test('P6-L9, L10, L11: the janitor says a failed shutdown, honours no limit, and knows a volume that is not mounted', () => {
  makeProject();
  const rules = lib('janitor-rules');
  const booted = JSON.stringify({ devices: { ios: [{ udid: 'A', state: 'Booted' }] } });
  assert.throws(() => rules.shutdownSim('A', (cmd, args) => (args[1] === 'list' ? booted : null)), /did not close/);
  assert.throws(() => rules.shutdownSim('A', () => null), /did not close/);
  assert.equal(rules.shutdownSim('A', (cmd, args) => (args[1] === 'list' ? '{"devices":{}}' : '')), 'simctl shutdown');
  assert.deepEqual([rules.gateMaxSeconds(0), rules.gateMaxSeconds('7200'), rules.gateMaxSeconds(60), rules.machineWaitSecondsOf('3600s'), rules.machineWaitSecondsOf(''), rules.machineWaitSecondsOf('10')], [14400, 7500, 2100, 3600, 3600, 10]);
  const there = new Set(['/', '/mnt', '/mnt/data', '/mnt/full', '/mnt/full/proj', '/media', '/Volumes', '/Volumes/disk']);
  const missing = (target) => rules.onMissingVolume(target, { platform: 'linux', exists: (p) => there.has(p), list: (dir) => (dir === '/mnt/data' ? [] : ['x']) });
  assert.deepEqual(['/mnt/data/proj/wt', '/mnt/gone/wt', '/media/me/usb/wt', '/Volumes/gone/wt', '/mnt/full/proj/wt', '/Volumes/disk/wt', '/home/me/wt'].map(missing), [true, true, true, true, false, false, false]);
});

test('P6-L12: --unclaim finds a udid in any case, and says when there was no claim', () => {
  const project = makeStartedProject();
  const udid = '1a2b3c4d-0000-0000-0000-00000000abcd';
  assert.equal(runScript(project, 'janitor.js', ['--claim', udid]).status, 0);
  assert.equal(runScript(project, 'janitor.js', ['--unclaim', udid]).status, 0);
  assert.deepEqual(readJson(path.join(project.stateDir, 'janitor-claims.json')).sims, {});
  const again = runScript(project, 'janitor.js', ['--unclaim', udid]);
  assert.deepEqual([again.status, /no claim for/.test(again.stderr)], [1, true]);
  assert.equal(runScript(project, 'janitor.js', ['--unclaim']).status, 2);
});

test('P6-L18, L19: times say UTC, and a key still looked at is not told again two days later', () => {
  const { workPass } = lib('work-events');
  const T0 = Date.parse('2026-12-29T05:00:00Z');
  const entry = { key: 'TASK-1:task-1@abcdef1', tasks: ['TASK-1'], at: new Date(T0).toISOString(), endedAt: new Date(T0 + 1.5 * HOUR).toISOString(), outcome: 'merged', merged: ['TASK-1'] };
  const pass = (prev, hours) => workPass(prev, { agents: [], checks: {}, autoGate: { tried: [entry] }, waits: {}, facts: null, now: T0 + hours * HOUR, settings: {} });
  let state = pass(null, -1).state;
  const kinds = [];
  for (const hours of [2, 24, 47, 48.5, 49]) { const out = pass(state, hours); state = out.state; kinds.push(...out.events.map((event) => event.kind)); }
  assert.deepEqual(kinds, [], 'told once, at the first pass');
});

test('P7-L4: a path written in another letter case is the same folder', posix, (t) => {
  const project = makeStartedProject({ withGit: true });
  const other = path.join(path.dirname(project.root), path.basename(project.root).toUpperCase());
  // on a disk that minds the case the other spelling is made as a link, so that the same is asked there; no skip
  if (!fs.existsSync(other)) {
    fs.symlinkSync(project.root, other);
    t.after(() => fs.rmSync(other, { force: true }));
  }
  const config = require('../plugin/monitor/lib/config').loadConfigFile(path.join(project.root, '.claude', 'monitor.json'));
  assert.equal(lib('coordinator-role').isCoordinatorSession(config, { cwd: other }, {}), true);
  assert.equal(lib('direct-edit').directEditOf(config, { tool_name: 'Write', tool_input: { file_path: path.join(other, 'src', 'new.js') } }), path.join('src', 'new.js'));
});

test('P7-L6: on Linux the user\'s own group is one nobody else is in', posix, () => {
  const { isOwnGroup } = lib('find-claude');
  const as = (gid, { own = gid, group = '', passwd = 'me:x:1000:1000::/home/me:/bin/sh\n' } = {}) => isOwnGroup(gid, { platform: 'linux', uid: 1000, own, groups: () => group, users: () => passwd });
  assert.equal(as(1001, { group: 'mine:x:1001:\n', passwd: 'me:x:1000:1001::/h:/bin/sh\n' }), true, 'a private group with another number');
  assert.equal(as(1000, { own: 1001, group: 'staff:x:1000:\n' }), false, 'a group whose number is the user\'s id');
  assert.equal(as(100, { group: 'users:x:100:you\n' }), false, 'another is a member');
  assert.equal(as(100, { passwd: 'me:x:1000:100::/h:/bin/sh\nyou:x:1002:100::/h:/bin/sh\n' }), false, 'another\'s first group');
});

test('P8-7: a limit of one model family leaves the places line', () => {
  const { isPlanReached } = lib('places-line');
  const stateDir = tmpDir();
  const reached = (kind) => {
    const at = new Date().toISOString();
    fs.writeFileSync(path.join(stateDir, 'plan-limit.json'), JSON.stringify({ limits: { [kind]: { reachedAt: at, lastSeenAt: at, resetsAt: new Date(Date.now() + HOUR).toISOString() } } }));
    return isPlanReached(stateDir);
  };
  assert.deepEqual([reached('opus'), reached('5-hour')], [false, true]);
});

test('P8-8: a decision made long ago and closed today keeps its explanation', () => {
  const { finishedCards } = lib('retention');
  const state = { decisions: [{ id: 'decision-1', open: false, date: '2026-01-01' }, { id: 'decision-2', open: false, date: '2026-01-01' }] };
  const closed = Date.parse('2026-12-01T00:00:00Z');
  const cards = finishedCards(state, (id) => (id === 'decision-1' ? closed : NaN));
  assert.deepEqual([...cards.values()], [new Date(closed).toISOString(), '2026-01-01']);
});

test('P8-10: a folder that goes as its watch is set leaves no watch', (t) => {
  const { watchTree } = lib('watch-tree');
  const root = tmpDir();
  const child = path.join(root, 'child');
  fs.mkdirSync(child);
  let open = 0;
  const { watch, statSync } = fs;
  t.after(() => Object.assign(fs, { watch, statSync }));
  fs.watch = () => { open += 1; return { on() {}, close() { open -= 1; } }; };
  fs.statSync = (file, ...rest) => { if (file === child) throw new Error('gone'); return statSync(file, ...rest); };
  const watcher = watchTree(root, () => {}, { native: false });
  watcher.close();
  assert.equal(open, 0);
});

test('P8-11: of a plan file only the part that is used is read', (t) => {
  const project = makeProject({ files: { 'docs/plan.md': `# Plan\n\n- [ ] one\n${'x'.repeat(2 * 1024 * 1024)}\n` } });
  const { readFileSync } = fs;
  const whole = [];
  t.after(() => { fs.readFileSync = readFileSync; });
  fs.readFileSync = (file, ...rest) => { if (String(file).endsWith('plan.md')) whole.push(file); return readFileSync(file, ...rest); };
  const { survey } = lib('survey');
  const out = survey(require('../plugin/monitor/lib/config').loadConfigFile(path.join(project.root, '.claude', 'monitor.json')));
  assert.match(JSON.stringify(out.plans), /plan\.md/);
  assert.deepEqual(whole, []);
});

test('P8-12: a names file that holds null does not break the names', () => {
  const project = makeProject({ config: { gate: { testNames: 'names.json' } }, files: { 'names.json': 'null' } });
  const file = JSON.stringify(path.join(__dirname, '..', 'plugin', 'monitor', 'lib', 'test-names.js'));
  fs.writeFileSync(path.join(project.root, 'look.js'), `console.log(require(${file}).describeTest('a-b.test.js').mapped);`);
  const look = runScript(project, path.join(project.root, 'look.js'));
  assert.equal(look.stdout, 'false\n', look.stderr);
});

test('P8-13: a ping in another language is a reply, and one that may not run is no outage', async () => {
  const { createNetProbe } = lib('net-ping');
  let seen;
  const spoken = createNetProbe({ exec: (cmd, args, options, done) => { seen = options.env; done(null, '64 bytes: Zeit=12 ms', ''); return { kill() {} }; } });
  await spoken.tick();
  assert.deepEqual([spoken.snapshot().ok, seen.LC_ALL], [true, 'C']);
  const refused = createNetProbe({ exec: (cmd, args, options, done) => { done(Object.assign(new Error('x'), { code: 2 }), '', 'ping: socket: Operation not permitted'); return { kill() {} }; } });
  await refused.tick();
  assert.equal(refused.snapshot(), null);
});

test('P8-16: a card titled with one word does not cover every question that holds it', () => {
  const { sameQuestion } = lib('question-cards');
  assert.equal(sameQuestion('Should I delete the old deploy server today?', 'Deploy'), false);
  assert.equal(sameQuestion('Deploy?', 'Deploy'), true);
});

test('P8-19: a ! in a printed command is not the shell\'s history', () => {
  const { inDoubleQuotes, inQuotes } = lib('plain-name');
  assert.equal(inDoubleQuotes('/a!b', 'linux'), '"/a"\'!\'"b"');
  assert.equal(inDoubleQuotes('/a!b', 'win32'), '"/a!b"');
  assert.equal(inQuotes('Done!'), '"Done!"');
});

test('P8-7: the places line names the model limit that is reached instead of asking to fill the places', () => {
  const { modelLimitNote, placesLineOf } = lib('places-line');
  const stateDir = tmpDir('limit-note-');
  const now = new Date().toISOString();
  const write = (limits) => fs.writeFileSync(path.join(stateDir, 'plan-limit.json'), JSON.stringify({ limits: Object.fromEntries(limits.map((kind) => [kind, { reachedAt: now, lastSeenAt: now, resetsAt: null, overAt: null, overBy: '' }])) }));
  write([]);
  assert.equal(modelLimitNote(stateDir), '');
  write(['sonnet']);
  const modelNote = modelLimitNote(stateDir);
  assert.match(modelNote, /^The Sonnet usage limit is reached: start on another model, or wait/);
  const facts = { ready: [{ item: 'TASK-9', action: 'start-build' }], agents: { limit: 2, running: 0 }, load: { level: 'ok' } };
  assert.match(placesLineOf(facts), /Fill the free places now\.$/);
  const said = placesLineOf(facts, { modelNote });
  assert.match(said, /TASK-9.*The Sonnet usage limit is reached/);
  assert.doesNotMatch(said, /Fill the free places/);
});
