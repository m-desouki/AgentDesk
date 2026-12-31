// Who a service belongs to: the janitor closes a headless Chrome, an emulator or a simulator only with proof
// that this project started it, never closes what a person started, and skips rows that are history.
delete process.env.AGENTDESK_CONFIG; // it beats MONITOR_CONFIG: one from the shell or a gate would replace the fixture (TASK-599)
process.env.MONITOR_CONFIG = process.env.MONITOR_CONFIG || require('path').join(__dirname, 'fixture-project', '.claude', 'monitor.json'); // hermetic: these files load the project config when required, so they must not depend on npm test's env
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, tmpDir } = require('./helpers');
const rules = require('../plugin/monitor/lib/janitor-rules');
const claims = require('../plugin/monitor/lib/janitor-claims');
const { redact } = require('../plugin/monitor/lib/redact');
const { LSTART_WIDTH } = require('../plugin/monitor/lib/platform');

const ROOT = rules.PROJECT_ROOT;
const MAIN = rules.MAIN_APP;
const WT = (t) => `${ROOT}/worktrees/${t}`;
const NOW = Date.parse('2026-11-19T12:00:00Z');
const iso = (minAgo) => new Date(NOW - minAgo * 60000).toISOString();
let nextPid = 5000;
const proc = (o) => ({ pid: nextPid++, ppid: 1, etimeSec: 3600, cpu: 1, uid: 501, command: '', ...o });
const run = (procs, o = {}) => rules.plan({ procs, cwds: {}, ports: {}, agents: {}, sims: [], selfPid: 1, currentUid: 501, now: NOW, ...o });
const HEADLESS = 'chrome --headless --user-data-dir=/var/folders/zz/T/playwright_chromiumdev_profile-7';

// The rules read their project config once, when the module loads: a second copy for a project with other settings.
const rulesFor = (configFile) => {
  const saved = process.env.MONITOR_CONFIG;
  const libDir = path.join(__dirname, '..', 'plugin', 'monitor', 'lib');
  const cached = Object.keys(require.cache).filter((file) => file.startsWith(libDir));
  const kept = Object.fromEntries(cached.map((file) => [file, require.cache[file]]));
  for (const file of cached) delete require.cache[file];
  process.env.MONITOR_CONFIG = configFile;
  try { return require('../plugin/monitor/lib/janitor-rules'); }
  finally {
    for (const file of Object.keys(require.cache).filter((f) => f.startsWith(libDir))) delete require.cache[file];
    Object.assign(require.cache, kept);
    if (saved === undefined) delete process.env.MONITOR_CONFIG; else process.env.MONITOR_CONFIG = saved;
  }
};

test('another project\'s headless Chrome is never closed, whatever its age, driver alive or not', () => {
  const driver = proc({ pid: 5100, ppid: 1, command: 'node e2e.js' });
  const driven = proc({ pid: 5101, ppid: 5100, etimeSec: 5 * 3600, command: HEADLESS });
  const orphan = proc({ pid: 5102, ppid: 1, etimeSec: 5 * 3600, command: HEADLESS });
  const items = run([driver, driven, orphan], { cwds: { 5100: '/Users/dev/other-project', 5101: '/Users/dev/other-project' } });
  assert.deepEqual(items.map((i) => [i.pid, i.action]), [[5101, 'UNSURE'], [5102, 'UNSURE']]);
  assert.match(items[0].why, /no proof this project started it/);
});

test('a headless Chrome is closed only with proof: a live ancestor in the project, or a registry entry', () => {
  const orphan = proc({ pid: 5110, ppid: 1, etimeSec: 3600, command: HEADLESS });
  assert.equal(run([orphan])[0].action, 'UNSURE');
  assert.equal(run([orphan], { claims: { pids: new Set([5110]) } })[0].action, 'CLOSE');
  const driver = proc({ pid: 5111, ppid: 1, command: 'node review.js' });
  const child = proc({ pid: 5112, ppid: 5111, etimeSec: 45 * 60, command: HEADLESS });
  assert.equal(run([driver, child], { cwds: { 5111: WT('TASK-4') } }).find((i) => i.pid === 5112).action, 'CLOSE', 'started inside the project, its task has no agent');
});

test('a booted simulator nobody claimed is left alone; a claimed one follows the agent rules', () => {
  const sims = [{ udid: 'AAAA', name: 'iPhone 17', etimeSec: 6 * 3600, cpu: 200 }];
  assert.equal(run([], { sims })[0].action, 'UNSURE', 'it may be the owner\'s Xcode simulator, or the coordinator\'s own');
  assert.equal(run([], { sims, claims: { udids: new Set(['AAAA']) } })[0].action, 'CLOSE');
  assert.equal(run([], { sims, claims: { udids: new Set(['BBBB']) } })[0].action, 'UNSURE', 'a claim on another simulator proves nothing');
});

test('an emulator outside the project is UNSURE; a kind the project does not list stays PROTECTED', () => {
  const emulator = proc({ command: '/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64 -avd Pixel_8' });
  assert.equal(run([emulator])[0].action, 'UNSURE');
  const fixture = proc({ command: 'node /Users/dev/other/scripts/qa-fixture-server.js 4311' });
  assert.equal(run([fixture], { cwds: { [fixture.pid]: '/Users/dev/other' } })[0].action, 'PROTECTED');
});

test('a device kind the project does not list is never closed, even when it was started inside the project or claimed', () => {
  const verdicts = (unscopedKinds) => {
    const own = rulesFor(makeProject({ config: { name: 'devices', port: 6596, janitor: { unscopedKinds } } }).configFile);
    const emulator = proc({ pid: 5400, command: '/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64 -avd Pixel_8', cwd: own.PROJECT_ROOT });
    const sims = [{ udid: 'AAAA', name: 'iPhone 17', etimeSec: 6 * 3600, cpu: 1 }];
    const claimed = { pids: new Set([5400]), udids: new Set(['AAAA']) };
    return own.plan({ procs: [emulator], cwds: {}, ports: {}, agents: {}, sims, claims: claimed, selfPid: 1, currentUid: 501, now: NOW }).map((i) => [i.kind, i.action]);
  };
  assert.deepEqual(verdicts([]), [['emulator', 'PROTECTED'], ['sim', 'PROTECTED']]);
  assert.deepEqual(verdicts(['sim']), [['emulator', 'PROTECTED'], ['sim', 'CLOSE']]);
  assert.deepEqual(verdicts(['emulator']), [['emulator', 'CLOSE'], ['sim', 'PROTECTED']]);
});

// A start time as ps prints it in C and UTC (lib/platform startOf): `Thu Nov 19 09:00:00 2026`.
const cText = (date) => { const [day, , , , ] = date.toUTCString().split(' '); const pad = (n) => String(n).padStart(2, ' '); return `${day.slice(0, 3)} ${date.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })} ${pad(date.getUTCDate())} ${date.toISOString().slice(11, 19)} ${date.getUTCFullYear()}`; };
test('H2 registry: a pid counts only with its start time; a simulator claim covers one boot', () => {
  const stateDir = tmpDir();
  const alive = { alive: () => true };
  assert.equal(claims.recordProcs(stateDir, [{ pid: 4242, start: 'Thu Nov 19 10:00:00 2026', kind: 'chrome' }, { pid: 4243, start: '', kind: 'chrome' }], 'observed', alive), 1, 'no start time, no proof');
  let registry = claims.readClaims(stateDir);
  assert.equal(claims.isProcClaimed(registry, 4242, 'Thu Nov 19 10:00:00 2026'), true);
  assert.equal(claims.isProcClaimed(registry, 4242, 'Thu Nov 19 11:30:00 2026'), false, 'the pid was reused by another process');
  assert.equal(claims.isProcClaimed(registry, 4243, ''), false);
  assert.equal(claims.isProcClaimed(registry, 9999, 'Thu Nov 19 10:00:00 2026'), false);
  // dead pids are dropped the next time the registry is written
  claims.recordProcs(stateDir, [{ pid: 4244, start: 'Thu Nov 19 10:05:00 2026', kind: 'chrome' }], 'observed', { alive: (pid) => pid === 4244 });
  assert.deepEqual(Object.keys(claims.readClaims(stateDir).procs), ['4244']);

  claims.claimSim(stateDir, 'UDID-1', 'Thu Nov 19 09:00:00 2026', 'TASK-7 review', alive);
  registry = claims.readClaims(stateDir);
  assert.equal(claims.isSimClaimed(registry, 'UDID-1', 'Thu Nov 19 09:00:00 2026'), true);
  assert.equal(claims.isSimClaimed(registry, 'UDID-1', 'Thu Nov 19 15:00:00 2026'), false, 'booted again later by somebody else');
  assert.equal(claims.isSimClaimed(registry, 'UDID-2', 'Thu Nov 19 09:00:00 2026'), false);
  // claimed before booting: the next boot is ours, an older boot is not
  claims.claimSim(stateDir, 'UDID-3', '', '', alive);
  registry = claims.readClaims(stateDir);
  assert.equal(claims.isSimClaimed(registry, 'UDID-3', cText(new Date(Date.now() + 5000))), true);
  assert.equal(claims.isSimClaimed(registry, 'UDID-3', 'Thu Nov 19 09:00:00 2020'), false);
});

test('H2 registry: a simulator claimed before booting is pinned to the first boot it is seen in; a later boot is not covered', () => {
  const stateDir = tmpDir();
  const alive = { alive: () => true };
  const boot = (msFromNow) => cText(new Date(Date.now() + msFromNow)); // as janitor.js reads it: C and UTC
  claims.claimSim(stateDir, 'UDID-9', '', 'TASK-3 review', alive);
  const firstBoot = boot(5000);
  const laterBoot = boot(3600 * 1000);
  assert.equal(claims.isSimClaimed(claims.readClaims(stateDir), 'UDID-9', laterBoot), true, 'before it is pinned, any boot after the claim would count');
  assert.deepEqual(claims.pinBootedSims(stateDir, [{ udid: 'UDID-9', start: firstBoot }, { udid: 'UDID-other', start: firstBoot }], alive), ['UDID-9']);
  const registry = claims.readClaims(stateDir);
  assert.equal(registry.sims['UDID-9'].start, firstBoot);
  assert.equal(registry.sims['UDID-9'].by, 'TASK-3 review');
  assert.equal(claims.isSimClaimed(registry, 'UDID-9', firstBoot), true);
  assert.equal(claims.isSimClaimed(registry, 'UDID-9', laterBoot), false, 'the owner booting it again later is not ours');
  assert.deepEqual(claims.pinBootedSims(stateDir, [{ udid: 'UDID-9', start: laterBoot }], alive), [], 'a pinned claim is never moved to another boot');
  assert.equal(claims.readClaims(stateDir).sims['UDID-9'].start, firstBoot);
  // a boot from BEFORE the claim is not pinned
  claims.claimSim(stateDir, 'UDID-8', '', '', alive);
  assert.deepEqual(claims.pinBootedSims(stateDir, [{ udid: 'UDID-8', start: 'Thu Nov 19 09:00:00 2020' }, { udid: 'UDID-8', start: '' }], alive), []);
});

test('H2 registry: a gate notes the browsers in its own process tree, and nobody else\'s', () => {
  const row = (pid, ppid, time, command) => `  ${pid}   ${ppid} ${`Thu Nov 19 ${time} 2026`.padEnd(LSTART_WIDTH)} ${command}`; // the start is wider on Windows
  const ps = [
    row(100, 1, '10:00:00', 'node monitor/verify.js MAIN'),
    row(101, 100, '10:00:01', 'npm run verify'),
    row(102, 101, '10:00:02', 'node --test test/a.test.js'),
    row(103, 102, '10:00:03', HEADLESS),
    row(200, 1, '09:00:00', HEADLESS),
  ].join('\n');
  assert.deepEqual(claims.claimableDescendants(ps, 101, { classify: rules.classify, kinds: ['chrome', 'emulator'] }), [{ pid: 103, start: 'Thu Nov 19 10:00:03 2026', kind: 'chrome' }]);
  assert.deepEqual(claims.claimableDescendants(ps, 101, { classify: rules.classify, kinds: [] }), []);
});

test('a service somebody typed in a terminal is asked about, never closed, in a worktree too', () => {
  const shell = proc({ pid: 5200, ppid: 1, command: '-zsh' });
  const npm = proc({ pid: 5201, ppid: 5200, command: 'npm run dev' });
  const dev = proc({ pid: 5202, ppid: 5201, etimeSec: 3 * 3600, command: 'node /x/node_modules/next/dist/bin/next dev -p 3000' });
  const [item] = run([shell, npm, dev], { cwds: { 5202: WT('TASK-7') } });
  assert.equal(item.action, 'ASK');
  assert.match(item.why, /started from a terminal/);
  // the same server left by an agent (no terminal above it) is still a leftover
  const agentDev = proc({ pid: 5203, ppid: 1, etimeSec: 3 * 3600, command: 'node /x/node_modules/next/dist/bin/next dev -p 3000' });
  assert.equal(run([agentDev], { cwds: { 5203: WT('TASK-7') } })[0].action, 'CLOSE');
});

test('without janitor.mainCheckoutGateOnly a dev server in the main checkout is never closed', () => {
  const project = makeProject({ config: { name: 'generic', port: 6598 } }); // repo ".", the flag is off
  const generic = rulesFor(project.configFile);
  assert.equal(generic.MAIN_GATE_ONLY, false);
  const plan = (procs, cwds) => generic.plan({ procs, cwds, ports: {}, agents: {}, sims: [], selfPid: 1, currentUid: 501, now: NOW });
  const dev = (o) => proc({ command: 'node /x/node_modules/next/dist/bin/next dev -p 3000', ...o });
  const ide = proc({ pid: 5300, ppid: 1, command: '/Applications/IDE.app/Contents/MacOS/ide' });
  const fromIde = dev({ pid: 5301, ppid: 5300, etimeSec: 5 });
  const oldFromIde = dev({ pid: 5302, ppid: 5300, etimeSec: 9 * 3600 });
  const orphanOld = dev({ pid: 5303, ppid: 1, etimeSec: 9 * 3600 });
  const orphanYoung = dev({ pid: 5304, ppid: 1, etimeSec: 60 });
  const cwds = Object.fromEntries([5301, 5302, 5303, 5304].map((pid) => [pid, generic.MAIN_APP]));
  const actions = Object.fromEntries(plan([ide, fromIde, oldFromIde, orphanOld, orphanYoung], cwds).map((i) => [i.pid, i.action]));
  assert.deepEqual(actions, { 5301: 'KEEP', 5302: 'KEEP', 5303: 'ASK', 5304: 'KEEP' });
  // with the flag (as the fixture project sets it) the old rule stands: a leftover there is closed at any age
  assert.equal(rules.MAIN_GATE_ONLY, true);
  // (Windows does not tell in which folder a program runs, so none is known to be the project's there, and none is closed)
  assert.equal(run([dev({ pid: 5305, ppid: 1, etimeSec: 5 })], { cwds: { 5305: MAIN } })[0].action, process.platform === 'win32' ? 'PROTECTED' : 'CLOSE');
});

test('fixture and launcher scripts come from the project config', () => {
  const project = makeProject({ config: { name: 'other-names', port: 6597, janitor: { fixtureScripts: ['tools/fake-api.js'], nextLauncherScripts: [], plumbingScripts: ['tools/run-all.js'] } } });
  const custom = rulesFor(project.configFile);
  assert.equal(custom.classify({ command: 'node tools/fake-api.js 4000' }), 'fixture');
  assert.equal(custom.classify({ command: 'node scripts/qa-fixture-server.js 4000' }), null);
  assert.equal(custom.classify({ command: 'node scripts/start-next.js --dev' }), null);
  assert.equal(rules.classify({ command: 'node scripts/qa-fixture-server.js 4000' }), 'fixture', 'the default names are recognised');
});

test('a null row does not stop the janitor, and a week-old unfinished row no longer blocks a worktree or a service', () => {
  const agents = { broken: null, text: 'x', old: { id: 'old', task: 'TASK-9', status: 'failed', updatedAt: iso(8 * 24 * 60) }, lost: { id: 'lost', task: 'TASK-9', status: 'working', updatedAt: iso(9 * 24 * 60) } };
  assert.doesNotThrow(() => rules.agentSets(agents, NOW));
  assert.deepEqual(rules.agentSets(agents, NOW), { active: [], open: [] });
  const worktree = { name: 'TASK-9', branch: 'task-9', locked: false, unmergedCount: 0, changedCount: 0, lastActivityMs: NOW - 9 * 24 * 3600000 };
  assert.equal(rules.decideWorktree(worktree, { agents, now: NOW }).action, 'REMOVE');
  const recent = { a: { id: 'a', task: 'TASK-9', status: 'failed', updatedAt: iso(3 * 24 * 60) } };
  assert.equal(rules.decideWorktree(worktree, { agents: recent, now: NOW }).action, 'ASK', 'a failure from 3 days ago still needs a look');
  const fixture = proc({ command: `node ${WT('TASK-9')}/scripts/qa-fixture-server.js 4311` });
  assert.equal(run([fixture], { cwds: { [fixture.pid]: WT('TASK-9') }, agents })[0].action, 'CLOSE');
});

test('ignored files that are not dependencies or build output block the removal of a worktree', () => {
  const status = ['!! node_modules/', '!! .next/', '!! apps/web/node_modules/', '!! .env.local', '!! reports/run-1.json', '?? new.txt', ' M a.js'].join('\n');
  assert.deepEqual(rules.keepWorthyIgnored(status), ['.env.local', 'reports/run-1.json']);
  assert.deepEqual(rules.keepWorthyIgnored('!! node_modules/\n!! dist/\n'), []);
  const worktree = { name: 'TASK-9', branch: 'task-9', locked: false, unmergedCount: 0, changedCount: 0, lastActivityMs: NOW - 3 * 3600000 };
  assert.equal(rules.decideWorktree(worktree, { now: NOW }).action, 'REMOVE');
  const verdict = rules.decideWorktree({ ...worktree, ignoredFiles: ['.env.local'] }, { now: NOW });
  assert.equal(verdict.action, 'KEEP');
  assert.match(verdict.why, /1 ignored files would be lost \(\.env\.local\)/);
  assert.equal(rules.decideWorktree({ ...worktree, ignoredFiles: ['.env.local'], lastActivityMs: NOW - 30 * 3600000 }, { now: NOW }).action, 'ASK');
});

test('(0.2.42) a worktree whose ignored files could not be listed is kept, like one whose status could not be read', () => {
  const worktree = { name: 'TASK-9', branch: 'task-9', locked: false, unmergedCount: 0, changedCount: 0, lastActivityMs: NOW - 3 * 3600000 };
  const verdict = rules.decideWorktree({ ...worktree, ignoredFiles: null }, { now: NOW });
  assert.equal(verdict.action, 'KEEP', 'a failed `git status --ignored` is not "no ignored files"');
  assert.match(verdict.why, /git could not read its state/);
  assert.equal(rules.decideWorktree({ ...worktree, ignoredFiles: null, lastActivityMs: NOW - 90 * 3600000 }, { now: NOW }).action, 'KEEP');
  assert.equal(rules.decideWorktree({ ...worktree, ignoredFiles: [] }, { now: NOW }).action, 'REMOVE');
});

test('command lines are masked before they are logged', () => {
  assert.equal(redact('node server.js --token=abc123 --port 3000'), 'node server.js --token=*** --port 3000');
  assert.equal(redact('curl -H "Authorization: Bearer eyJhbGciOi.payload.sig" https://x'), 'curl -H "Authorization: Bearer ***" https://x');
  assert.equal(redact('API_KEY=sk-live-1234 node x.js'), 'API_KEY=*** node x.js');
  assert.equal(redact('mysql --password hunter2 -u root'), 'mysql --password *** -u root');
  assert.equal(redact('psql postgres://app:s3cret@db.local/x'), 'psql postgres://app:***@db.local/x');
  assert.equal(redact('node scripts/qa-fixture-server.js 4311'), 'node scripts/qa-fixture-server.js 4311');
  assert.equal(redact('the key idea is simple'), 'the key idea is simple');
});
