delete process.env.AGENTDESK_CONFIG; // it beats MONITOR_CONFIG: one from the shell or a gate would replace the fixture (TASK-599)
process.env.MONITOR_CONFIG = process.env.MONITOR_CONFIG || require('path').join(__dirname, 'fixture-project', '.claude', 'monitor.json'); // hermetic: these files load the project config when required, so they must not depend on npm test's env
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const rules = require('../plugin/monitor/lib/janitor-rules');

const ROOT = rules.PROJECT_ROOT;
const WT = (t) => `${ROOT}/worktrees/${t}`;
const NOW = Date.parse('2026-11-15T12:00:00Z');
const iso = (minAgo) => new Date(NOW - minAgo * 60000).toISOString();
let nextPid = 1000;
const proc = (o) => ({ pid: nextPid++, ppid: 1, etimeSec: 3600, cpu: 1, uid: 501, command: '', ...o });
const agent = (id, task, status, note = '', minAgo = 5) => ({ id, task, status, note, updatedAt: iso(minAgo), startedAt: iso(minAgo) });
const runPlan = (procs, o = {}) => rules.plan({ procs, cwds: {}, ports: {}, agents: {}, sims: [], selfPid: 1, currentUid: 501, now: NOW, ...o });
const run = runPlan;
const only = (items, kind) => items.find((i) => i.kind === kind);

const fixture = (o = {}) => proc({ command: `node ${WT('TASK-5')}/scripts/qa-fixture-server.js 4311`, ...o });

test('parseEtime and parsePs', () => {
  assert.equal(rules.parseEtime('01-02:30:00'), 95400);
  assert.equal(rules.parseEtime('07:04'), 424);
  assert.equal(rules.parseEtime('1:02:03'), 3723);
  assert.deepEqual(['?', '441077234-00:18:40'].map(rules.parseEtime), [0, 0], 'not known, and born during the look (Linux): young');
  const [p] = rules.parsePs(' 42   1 01:00:00  12.5 1001 node scripts/qa-fixture-server.js 4311');
  assert.deepEqual([p.pid, p.ppid, p.etimeSec, p.cpu, p.uid], [42, 1, 3600, 12.5, 1001]);
});

test('classify: services yes, user browsers no', () => {
  const chrome = '/Users/dev/Library/Caches/ms-playwright/chromium-1/chrome --headless --user-data-dir=/var/folders/ab/T/playwright_chromiumdev_profile-x';
  assert.equal(rules.classify({ command: chrome }), 'chrome');
  assert.equal(rules.classify({ command: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }), null);
  assert.equal(rules.classify({ command: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=/Users/dev/Library/Application Support/Google/Chrome' }), null);
  assert.equal(rules.classify({ command: 'chrome --headless --user-data-dir=/Users/dev/profile' }), null, 'headless but profile outside temp');
  assert.equal(rules.classify({ command: '/Applications/Firefox.app/Contents/MacOS/firefox' }), null);
  assert.equal(rules.classify({ command: 'node node_modules/.bin/next build' }), 'next-build');
  assert.equal(rules.classify({ command: 'node node_modules/.bin/next start -p 4000' }), 'next-start');
  assert.equal(rules.classify({ command: 'node --test test/a.test.js' }), 'node-test');
  assert.equal(rules.classify({ command: 'qemu-system-aarch64 -avd Pixel' }), 'emulator');
});

test('leftover vs needed: age, agent, gate', () => {
  const old = fixture({ cwd: WT('TASK-5') });
  const young = fixture({ etimeSec: 300, cwd: WT('TASK-5') });
  const cwds = { [old.pid]: WT('TASK-5'), [young.pid]: WT('TASK-5') };
  // no agents: old one is a leftover, young one is kept
  let items = run([old, young], { cwds });
  assert.equal(items.find((i) => i.pid === old.pid).action, 'CLOSE');
  assert.equal(items.find((i) => i.pid === young.pid).action, 'KEEP');
  // active agent on the task keeps it
  items = run([old], { cwds, agents: { a: agent('a', 'TASK-5', 'working') } });
  assert.equal(items[0].action, 'KEEP');
  // a running gate for the task keeps it
  items = run([old], { cwds, gateTasks: ['TASK-5'] });
  assert.equal(items[0].action, 'KEEP');
  // finished agent -> leftover
  items = run([old], { cwds, agents: { a: agent('a', 'TASK-5', 'done') } });
  assert.equal(items[0].action, 'CLOSE');
});

test('ASK for a task whose agent entry is not done and not freshly working', () => {
  const old = fixture();
  const cwds = { [old.pid]: WT('TASK-5') };
  for (const status of ['failed', 'stopped']) {
    const [i] = run([old], { cwds, agents: { a: agent('a', 'TASK-5', status) } });
    assert.equal(i.action, 'ASK');
    assert.equal(i.task, 'TASK-5');
  }
  const [stale] = run([old], { cwds, agents: { a: agent('a', 'TASK-5', 'working', '', 60 * 24) } });
  assert.equal(stale.action, 'ASK', 'abandoned working agent is asked about, never silently killed');
});

test('claimed simulators: need an active agent that mentions them, 30 min cap', () => {
  const sim = (age) => [{ udid: 'U-1', name: 'iPhone', etimeSec: age, cpu: 280 }];
  const run = (procs, o = {}) => runPlan(procs, { claims: { udids: new Set(['U-1']) }, ...o });
  assert.equal(run([], { sims: sim(3600) })[0].action, 'CLOSE');
  assert.equal(run([], { sims: sim(300) })[0].action, 'KEEP');
  const mention = { a: agent('a', 'TASK-9', 'working', 'review على الـ simulator') };
  assert.equal(run([], { sims: sim(1200), agents: mention })[0].action, 'KEEP');
  assert.equal(run([], { sims: sim(3600), agents: mention })[0].action, 'ASK');
  const arabic = { a: agent('a', 'TASK-9', 'working', 'فحص على المحاكي') };
  assert.equal(run([], { sims: sim(1200), agents: arabic })[0].action, 'KEEP');
  const stopped = { a: agent('a', 'TASK-9', 'stopped', 'emulator test') };
  assert.equal(run([], { sims: sim(3600), agents: stopped })[0].action, 'ASK');
});

const emulator = (o = {}) => proc({ command: '/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64 -avd Pixel_8', ...o });

test('an emulator in the worktree of a task: kept for its working agent or gate whatever the notes say, a leftover without them', () => {
  const verdict = (o) => run([emulator({ cwd: WT('TASK-5') })], o)[0].action;
  const working = agent('a', 'TASK-5', 'working', 'fixing the login page');
  assert.equal(verdict({ agents: { a: working } }), 'KEEP', 'the note does not mention it');
  assert.equal(verdict({ agents: { a: { ...working, task: 'TASK-9', alsoTasks: ['TASK-5'] } } }), 'KEEP', 'a further task of the agent');
  assert.equal(verdict({ agents: { a: working, b: agent('b', 'TASK-9', 'working', 'emulator test') } }), 'KEEP', 'a note of another agent does not turn it into a question');
  assert.equal(verdict({ gateTasks: ['TASK-5'] }), 'KEEP');
  assert.equal(verdict({ agents: { a: { ...working, status: 'failed' } } }), 'ASK', 'its agent did not finish');
  assert.equal(verdict({ agents: { a: agent('a', 'TASK-5', 'working', '', 7 * 60) } }), 'ASK', 'its agent has been silent for hours');
  assert.equal(verdict({ agents: { a: { ...working, status: 'done' } } }), 'CLOSE');
  assert.equal(verdict({ agents: { a: { ...working, task: 'TASK-9' } }, gateTasks: ['TASK-9'] }), 'CLOSE', 'work on another task');
});

test('a claimed device with no task id: never closed while any agent works or any gate runs', () => {
  const verdict = (o, procs = []) => run(procs, { sims: [{ udid: 'U-1', name: 'iPhone', etimeSec: 3600, cpu: 1 }], claims: { udids: new Set(['U-1']) }, ...o }).find((i) => i.kind === 'sim').action;
  assert.equal(verdict({ agents: { a: agent('a', 'TASK-5', 'working', 'fixing the login page') } }), 'ASK');
  assert.equal(verdict({ gateTasks: ['TASK-5'] }), 'KEEP');
  assert.equal(verdict({}, [proc({ command: 'node monitor/verify.js MAIN my-app' })]), 'KEEP');
  assert.equal(verdict({ agents: { a: agent('a', 'TASK-5', 'done') } }), 'CLOSE');
});

test('protected: the project ports, monitor server, load logger, other users', () => {
  const server = proc({ command: 'node monitor/server.js', cwd: ROOT });
  const board = proc({ command: 'backlog browser --no-open --port 6420' });
  const fixOnMonitorPort = fixture();
  const logger = proc({ command: 'bash -c while true; do echo >> monitor/state/load-20261114.log; sleep 300; done' });
  const other = fixture({ uid: 0 });
  const items = run([server, board, fixOnMonitorPort, logger, other], { ports: { [fixOnMonitorPort.pid]: [6499] }, cwds: { [other.pid]: WT('TASK-5') } });
  const get = (p) => items.find((i) => i.pid === p.pid);
  assert.equal(get(fixOnMonitorPort).action, 'PROTECTED');
  assert.equal(get(other).action, 'PROTECTED');
  const prot = rules.protectedPids([server, board, logger]);
  assert.ok(prot.has(server.pid) && prot.has(board.pid) && prot.has(logger.pid));
});

test('gate processes and their whole tree are protected and never listed', () => {
  const gate = proc({ pid: 500, ppid: 400, command: `node ../../monitor/verify.js TASK-7 ${WT('TASK-7')}` });
  const sh = proc({ pid: 501, ppid: 500, command: 'sh -c node --test test/*.test.js' });
  const runner = proc({ pid: 502, ppid: 501, etimeSec: 9999, command: 'node --test test/a.test.js' });
  const fix = proc({ pid: 503, ppid: 502, etimeSec: 9999, command: `node ${WT('TASK-7')}/scripts/qa-fixture-server.js 4400` });
  const items = run([gate, sh, runner, fix], { cwds: { 503: WT('TASK-7'), 502: WT('TASK-7') } });
  assert.ok(items.every((i) => i.action === 'PROTECTED' || i.action === 'KEEP'));
  assert.equal(items.find((i) => i.pid === 503).why, 'running gate');
  assert.ok(!items.some((i) => i.kind === 'gate'));
});

test('user Chrome/Firefox are never candidates, headless playwright chrome is', () => {
  const user = proc({ command: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless' });
  const ff = proc({ command: '/Applications/Firefox.app/Contents/MacOS/firefox' });
  const pw = proc({ command: 'chrome --headless --user-data-dir=/var/folders/zz/T/playwright_chromiumdev_profile-1' });
  const items = run([user, ff, pw], { claims: { pids: new Set([pw.pid]) } });
  assert.deepEqual(items.map((i) => i.pid), [pw.pid]);
  assert.equal(items[0].action, 'CLOSE');
});

test('chrome inherits the task of its worktree ancestor; orphan node --test closes, live one is kept', () => {
  const parent = proc({ pid: 700, ppid: 1, command: 'node pw.js' });
  const chrome = proc({ pid: 701, ppid: 700, command: 'chrome --headless --user-data-dir=/var/folders/zz/T/pw-1' });
  const orphan = proc({ pid: 702, ppid: 1, command: 'node --test test/x.test.js' });
  const live = proc({ pid: 703, ppid: 700, etimeSec: 1800, command: 'node --test test/y.test.js' });
  const items = run([parent, chrome, orphan, live], { cwds: { 700: WT('TASK-3'), 702: WT('TASK-3'), 703: WT('TASK-3') }, agents: { a: agent('a', 'TASK-3', 'working') } });
  assert.equal(items.find((i) => i.pid === 701).task, 'TASK-3');
  assert.equal(items.find((i) => i.pid === 701).action, 'KEEP');
  assert.equal(items.find((i) => i.pid === 703).action, 'KEEP');
  const done = run([parent, chrome, orphan, live], { cwds: { 700: WT('TASK-3'), 702: WT('TASK-3'), 703: WT('TASK-3') }, agents: { a: agent('a', 'TASK-3', 'done') } });
  assert.equal(done.find((i) => i.pid === 702).action, 'CLOSE');
  assert.equal(done.find((i) => i.pid === 703).action, 'KEEP');
});

test('a service from outside the project is not touched', () => {
  const p = proc({ command: 'node /Users/dev/other/scripts/qa-fixture-server.js 4311' });
  assert.equal(run([p], { cwds: { [p.pid]: '/Users/dev/other' } })[0].action, 'PROTECTED');
});

const MAIN = rules.MAIN_APP;
const nextDev = (o = {}) => proc({ command: 'node /x/node_modules/next/dist/bin/next dev -p 3000', ...o });
const devChild = (ppid, o = {}) => proc({ ppid, command: 'next-server (v15.5.0)', ...o });

test('classify: next dev, its next-server child, and look-alikes', () => {
  assert.equal(rules.classify({ command: 'node node_modules/.bin/next dev' }), 'next-dev');
  assert.equal(rules.classify({ command: 'next dev -p 3100' }), 'next-dev');
  assert.equal(rules.classify({ command: '/bin/zsh -c next dev' }), 'next-dev');
  assert.equal(rules.classify({ command: 'claude --print brief: run next dev and then close it' }), null, 'an agent command line that only mentions it');
  assert.equal(rules.classify({ command: 'node node_modules/.bin/next start' }), 'next-start');
});

test('next dev in the main checkout is CLOSE even when young; its next-server child follows', () => {
  const dev = nextDev({ pid: 800, etimeSec: 120 });
  const child = devChild(800, { pid: 801, etimeSec: 120 });
  const items = run([dev, child], { cwds: { 800: MAIN, 801: MAIN } });
  assert.deepEqual(items.map((i) => [i.pid, i.kind, i.action]), [[800, 'next-dev', 'CLOSE'], [801, 'next-dev', 'CLOSE']]);
});

test('next dev in main: spared only when it started after a running MAIN gate; gate-owned ones are protected', () => {
  const gate = proc({ pid: 900, ppid: 5, etimeSec: 300, command: `node monitor/verify.js MAIN my-app` });
  const during = nextDev({ pid: 901, ppid: 1, etimeSec: 100 });
  const before = nextDev({ pid: 902, ppid: 1, etimeSec: 4000 });
  const owned = nextDev({ pid: 903, ppid: 900, etimeSec: 100 });
  const items = run([gate, during, before, owned], { cwds: { 901: MAIN, 902: MAIN, 903: MAIN } });
  const get = (pid) => items.find((i) => i.pid === pid).action;
  assert.equal(get(901), 'KEEP');
  assert.equal(get(902), 'CLOSE');
  assert.equal(get(903), 'PROTECTED');
});

test('next dev in a worktree follows the normal agent/gate rules', () => {
  const dev = nextDev({ pid: 810 });
  const cwds = { 810: WT('TASK-8') };
  assert.equal(run([dev], { cwds })[0].action, 'CLOSE');
  assert.equal(run([dev], { cwds, agents: { a: agent('a', 'TASK-8', 'working') } })[0].action, 'KEEP');
  assert.equal(run([dev], { cwds, gateTasks: ['TASK-8'] })[0].action, 'KEEP');
  assert.equal(run([dev], { cwds, agents: { a: agent('a', 'TASK-8', 'failed') } })[0].action, 'ASK');
  assert.equal(run([nextDev({ pid: 811, etimeSec: 120 })], { cwds: { 811: WT('TASK-8') } })[0].action, 'KEEP');
});

test('playwright-core chrome (--remote-debugging-pipe, temp playwright profile) is a service; real Chrome is not', () => {
  const pw = proc({ command: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --no-sandbox --user-data-dir=/var/folders/hk/T/playwright_chromiumdev_profile-ILEjCS --remote-debugging-pipe' });
  const headedPw = proc({ command: 'chrome --user-data-dir=/var/folders/hk/T/playwright_chromiumdev_profile-Q --remote-debugging-pipe' });
  const real = proc({ command: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-pipe --user-data-dir=/Users/dev/Library/Application Support/Google/Chrome' });
  const items = run([pw, headedPw, real], { claims: { pids: new Set([pw.pid, headedPw.pid]) } });
  assert.deepEqual(items.map((i) => [i.pid, i.action]), [[pw.pid, 'CLOSE'], [headedPw.pid, 'CLOSE']]);
});

test('pre-gate cleanup shape: a fresh working agent keeps its dev server, a gate never loses anything', () => {
  const mine = nextDev({ pid: 820 });
  const gate = proc({ pid: 821, ppid: 5, command: `node monitor/verify.js TASK-9 ${WT('TASK-9')}` });
  const gateDev = nextDev({ pid: 822, ppid: 821 });
  const items = run([mine, gate, gateDev], { cwds: { 820: WT('TASK-9'), 822: WT('TASK-9') }, agents: { a: agent('a', 'TASK-9', 'working') } });
  assert.deepEqual(items.map((i) => [i.pid, i.action]), [[820, 'KEEP'], [822, 'PROTECTED']]);
});

// --- classify by executable, orphaned trees, owners -------------------------------------------------

test('classify: a command line that only mentions a service is never one', () => {
  const none = [
    'claude -p run node --test test/a.test.js then node scripts/qa-fixture-server.js 4311 and next build',
    'node /opt/claude/cli.js --print please run node --test and next dev',
    "/bin/zsh -c source /x/snapshot.sh && eval 'cd /repo && node --test test/a.test.js' < /dev/null",
    "/bin/zsh -c source /x/snapshot.sh && eval 'node scripts/qa-fixture-server.js 4311 & sleep 900'",
    "/bin/zsh -c until ! pgrep -f next-server; do sleep 5; done; node --test test/*.test.js",
    'grep -rn scripts/qa-fixture-server.js .',
    'tail -f /tmp/next-server.log',
    "/bin/zsh -c eval '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless --user-data-dir=/tmp/x'",
    'npm run dev',
    'node scripts/check.js --test',
  ];
  for (const command of none) assert.equal(rules.classify({ command }), null, command);
});

test('classify: real launch shapes', () => {
  const kinds = {
    'sh -c node --test test/*.test.js': 'node-test',
    '/opt/homebrew/bin/node --heap-prof-interval=524288 --watch-kill-signal=SIGTERM --test-timeout=0 --test-concurrency=0 test/a.test.js': 'node-test',
    'node --require ./setup.js --test': 'node-test',
    'node scripts/start-next.js --dev': 'next-dev',
    'node scripts/start-next.js': 'next-start',
    '/opt/homebrew/bin/node /repo/my-app/scripts/qa-fixture-server.js 4720': 'fixture',
    'npx next dev -p 3100': 'next-dev',
    'npm exec next build': 'next-build',
    'sh -c exec next start': 'next-start',
    'next-server (v15.5.0)': 'next-start',
    'node ../../monitor/verify.js TASK-7 /x': 'gate',
    '/opt/meili/meilisearch --http-addr 127.0.0.1:51234 --db-path /var/folders/ab/T/meili-x/index --no-analytics --max-indexing-threads 1': 'meili',
    '/Users/dev/Library/Android/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64 -avd Pixel_8': 'emulator',
  };
  for (const [command, kind] of Object.entries(kinds)) assert.equal(rules.classify({ command }), kind, command);
  assert.equal(rules.classify({ command: 'meilisearch --http-addr 127.0.0.1:7700 --db-path /Users/dev/data.ms --no-analytics' }), null, 'a Meilisearch with a real index is not ours');
});

// npm -> sh -> test-lane.js -> node --test -> one test file, as `npm run verify:fast` builds it
const testTree = (rootPpid, extra = []) => [
  proc({ pid: 2000, ppid: rootPpid, command: 'npm run verify:fast' }),
  proc({ pid: 2001, ppid: 2000, command: 'sh -c node scripts/check.js && node scripts/test-lane.js fast' }),
  proc({ pid: 2002, ppid: 2001, command: 'node scripts/test-lane.js fast' }),
  proc({ pid: 2003, ppid: 2002, command: 'node --test test/a.test.js test/b.test.js' }),
  proc({ pid: 2004, ppid: 2003, command: 'node --test-timeout=0 test/a.test.js' }),
  proc({ pid: 2005, ppid: 2004, command: 'node scripts/qa-fixture-server.js 4400' }),
  ...extra,
];
const treeCwds = Object.fromEntries([2003, 2004, 2005].map((pid) => [pid, MAIN]));

test('orphaned test tree (its verify.js died, npm and sh still above it) is closed; the same tree under a live owner is kept', () => {
  const orphan = run(testTree(1), { cwds: treeCwds });
  assert.deepEqual(orphan.map((i) => [i.pid, i.action]), [[2003, 'CLOSE'], [2004, 'CLOSE'], [2005, 'CLOSE']]);
  assert.ok(orphan.every((i) => i.ownerPid === 0));

  const claude = proc({ pid: 1900, ppid: 1, command: 'claude' });
  const wrapper = proc({ pid: 1901, ppid: 1900, command: "/bin/zsh -c source /x/s.sh && eval 'npm run verify:fast'" });
  const owned = run([claude, wrapper, ...testTree(1901).map((p) => ({ ...p, etimeSec: 1800 }))], { cwds: treeCwds });
  assert.deepEqual(owned.filter((i) => i.kind === 'node-test').map((i) => [i.pid, i.action, i.ownerPid]), [[2003, 'KEEP', 1900], [2004, 'KEEP', 1900]]);

  const gate = proc({ pid: 1950, ppid: 1, command: `node monitor/verify.js MAIN ${MAIN}` });
  const gated = run([gate, ...testTree(1950)], { cwds: treeCwds });
  assert.ok(gated.every((i) => i.action === 'PROTECTED' && i.why === 'running gate'));

  const young = run(testTree(1).map((p) => ({ ...p, etimeSec: 120 })), { cwds: treeCwds });
  assert.ok(young.every((i) => i.action === 'KEEP'), 'a young orphan tree may still be a detached run: it is left to finish');
});

test('a test run whose starter is alive is kept under 1 h, then asked about, never closed', () => {
  const claude = proc({ pid: 1900, ppid: 1, command: 'claude' });
  const tests = (etimeSec) => run([claude, ...testTree(1900).map((p) => ({ ...p, etimeSec }))], { cwds: treeCwds }).filter((i) => i.kind === 'node-test').map((i) => [i.pid, i.action]);
  assert.deepEqual(tests(3599), [[2003, 'KEEP'], [2004, 'KEEP']]);
  assert.deepEqual(tests(3600), [[2003, 'ASK'], [2004, 'ASK']]);
  assert.deepEqual(tests(3 * 24 * 3600), [[2003, 'ASK'], [2004, 'ASK']]);
});

test('an orphaned qa-fixture server younger than 10 min is kept: agents start them detached on purpose', () => {
  const fresh = fixture({ ppid: 1, etimeSec: 200 });
  assert.equal(run([fresh], { cwds: { [fresh.pid]: MAIN } })[0].action, 'KEEP');
  const old = fixture({ ppid: 1, etimeSec: 700 });
  assert.equal(run([old], { cwds: { [old.pid]: MAIN } })[0].action, 'CLOSE');
});

test('task-less headless Chrome: kept while its driver lives (up to 30 min), closed once orphaned', () => {
  const pw = 'chrome --headless --user-data-dir=/var/folders/zz/T/playwright_chromiumdev_profile-9';
  const driver = proc({ pid: 2100, ppid: 1, command: 'node review.js' });
  const withDriver = (age) => run([driver, proc({ pid: 2101, ppid: 2100, etimeSec: age, command: pw }), proc({ pid: 2102, ppid: 2101, etimeSec: age, command: `${pw} --type=renderer` })], { cwds: { 2100: ROOT } });
  assert.deepEqual(withDriver(20 * 60).map((i) => i.action), ['KEEP', 'KEEP']);
  assert.deepEqual(withDriver(40 * 60).map((i) => i.action), ['CLOSE', 'CLOSE']);
  const orphan = proc({ ppid: 1, etimeSec: 11 * 60, command: pw });
  assert.equal(run([orphan], { claims: { pids: new Set([orphan.pid]) } })[0].action, 'CLOSE', 'orphaned, but recorded while its driver was alive');
});

test('the button watcher, its shell wrapper and a gate started as `node verify.js` are protected', () => {
  const wrapper = proc({ command: "/bin/zsh -c source /x/s.sh && eval 'cd /repo && node monitor/watch-buttons.js'" });
  const watcher = proc({ ppid: wrapper.pid, command: 'node monitor/watch-buttons.js' });
  const gate = proc({ pid: 2200, command: 'node verify.js MAIN' });
  const dev = nextDev({ pid: 2201, ppid: 2200 });
  const prot = rules.protectedPids([wrapper, watcher, gate, dev]);
  assert.ok([wrapper, watcher, gate, dev].every((p) => prot.has(p.pid)));
});

// TASK-644 (A4-12): the macOS lane of the remote gate runs under `merge` with no verify.js above it, in a worktree with no task id
test('what a running `merge` started is protected, as a gate\'s tree is', () => {
  const merge = proc({ pid: 2250, ppid: 1, command: 'node /x/cli/agentdesk.js merge TASK-1:task-1 --tip=TASK-1:abc' });
  const lane = proc({ pid: 2251, ppid: 2250, command: '/bin/sh -c npm run test:mac' });
  const dev = nextDev({ pid: 2252, ppid: 2251, etimeSec: 3600 });
  const prot = rules.protectedPids([merge, lane, dev]);
  assert.ok([merge, lane, dev].every((p) => prot.get(p.pid) === 'running merge'), JSON.stringify([...prot]));
  assert.equal(run([merge, lane, dev])[0].action, 'PROTECTED');
  const single = proc({ pid: 2260, ppid: 1, command: 'node /x/plugin/monitor/lib/merge-guarded.js TASK-2 task-2' });
  assert.ok(rules.protectedPids([single]).has(2260));
  assert.ok(!rules.protectedPids([proc({ pid: 2270, ppid: 1, command: 'git merge --ff-only abc' })]).has(2270), 'git merge is no `merge`');
});

test('next dev in the main checkout started from a terminal is ASK, never closed', () => {
  const shell = proc({ pid: 2300, ppid: 1, command: '-zsh' });
  const npm = proc({ pid: 2301, ppid: 2300, command: 'npm run dev' });
  const dev = proc({ pid: 2302, ppid: 2301, etimeSec: 120, command: 'node scripts/start-next.js --dev' });
  const [item] = run([shell, npm, dev], { cwds: { 2302: MAIN } });
  assert.deepEqual([item.kind, item.action], ['next-dev', 'ASK']);
  // the same server started by an agent (no terminal above it) is a leftover at any age
  const agentDev = proc({ pid: 2303, ppid: 1, etimeSec: 120, command: 'node scripts/start-next.js --dev' });
  assert.equal(run([agentDev], { cwds: { 2303: MAIN } })[0].action, 'CLOSE');
});

test('an old script that only mentions verify.js protects its own tree but does not spare leftovers in main', () => {
  const script = proc({ pid: 2400, ppid: 1, etimeSec: 9000, command: '/bin/zsh -c while sleep 60; do node monitor/verify.js MAIN; done' });
  const leftover = nextDev({ pid: 2401, ppid: 1, etimeSec: 600 });
  const items = run([script, leftover], { cwds: { 2401: MAIN } });
  assert.equal(items.find((i) => i.pid === 2401).action, 'CLOSE');
  assert.ok(rules.protectedPids([script]).has(2400));
});

test('project membership needs a path boundary; a test Meilisearch left behind is closed', () => {
  assert.equal(rules.inProject({ cwd: `${ROOT}-old/app`, command: 'node scripts/qa-fixture-server.js 1' }), false);
  assert.equal(rules.inProject({ cwd: `${ROOT}/my-app`, command: 'x' }), true);
  const meili = proc({ ppid: 1, command: '/opt/meili/meilisearch --http-addr 127.0.0.1:51234 --db-path /var/folders/ab/T/m/index --no-analytics' });
  assert.deepEqual(run([meili], { cwds: { [meili.pid]: MAIN } }).map((i) => [i.kind, i.action]), [['meili', 'CLOSE']]);
  assert.equal(run([meili], { cwds: { [meili.pid]: '/Users/dev/other' } })[0].action, 'PROTECTED');
});

test('worktrees: removed only when merged, clean, idle 2h and nobody works on the task', () => {
  const hoursAgo = (h) => NOW - h * 3600000;
  const wt = (o) => ({ name: 'TASK-9', branch: 'task-9', locked: false, unmergedCount: 0, changedCount: 0, lastActivityMs: hoursAgo(3), ...o });
  const verdict = (o, ctx = {}) => rules.decideWorktree(wt(o), { agents: {}, runningGateTasks: [], now: NOW, ...ctx });
  assert.equal(verdict({}).action, 'REMOVE');
  assert.equal(verdict({ lastActivityMs: hoursAgo(1) }).action, 'KEEP', 'idle under 2h');
  // a fresh worktree sits exactly on main: only its agent, its gate or its age protect it
  assert.equal(verdict({}, { agents: { a: agent('a', 'TASK-9', 'working') } }).action, 'KEEP');
  assert.equal(verdict({}, { runningGateTasks: ['TASK-9'] }).action, 'KEEP');
  assert.equal(verdict({}, { agents: { a: agent('a', 'TASK-9', 'done', '', 30) } }).action, 'KEEP', 'an agent finished 30 min ago: not idle yet');
  assert.equal(verdict({}, { agents: { a: agent('a', 'TASK-9', 'done', '', 180) } }).action, 'REMOVE');
  assert.equal(verdict({}, { agents: { a: agent('a', 'TASK-8', 'working') } }).action, 'REMOVE', 'another task does not protect it');
  // never removed: deploy, locked, unmerged, dirty, detached, unknown git state, a name without a TASK id, an unfinished agent
  assert.equal(verdict({ name: 'deploy', branch: '', lastActivityMs: hoursAgo(90) }).action, 'PROTECTED');
  assert.equal(verdict({ locked: true }).action, 'PROTECTED');
  assert.equal(verdict({ unmergedCount: 2 }).action, 'KEEP');
  assert.equal(verdict({ changedCount: 1 }).action, 'KEEP');
  assert.equal(verdict({ branch: '' }).action, 'KEEP');
  assert.equal(verdict({ unmergedCount: null }).action, 'KEEP');
  assert.equal(verdict({ changedCount: null, lastActivityMs: hoursAgo(90) }).action, 'KEEP');
  assert.equal(verdict({ name: 'scratch' }).action, 'KEEP');
  assert.equal(verdict({}, { agents: { a: agent('a', 'TASK-9', 'stopped', '', 180) } }).action, 'KEEP');
  // idle for more than 24h they are reported instead, still never removed
  const old = { lastActivityMs: hoursAgo(30) };
  assert.deepEqual([verdict({ ...old, unmergedCount: 2 }).action, verdict({ ...old, unmergedCount: 2 }).why], ['ASK', '2 commits not in main']);
  assert.equal(verdict({ ...old, changedCount: 3 }).action, 'ASK');
  assert.equal(verdict({ ...old, name: 'scratch' }).action, 'ASK');
  assert.equal(verdict({ ...old, unmergedCount: 2 }, { agents: { a: agent('a', 'TASK-9', 'working') } }).action, 'KEEP', 'a live agent wins over ASK');
  assert.equal(verdict({ name: 'TASK-9-fix' }).task, 'TASK-9');
  assert.equal(verdict({ name: 'TASK-90' }, { agents: { a: agent('a', 'TASK-9', 'working') } }).action, 'REMOVE', 'TASK-9 is not TASK-90');
  assert.deepEqual(rules.planWorktrees([wt({}), wt({ name: 'deploy' })], { now: NOW }).map((w) => [w.name, w.action]), [['TASK-9', 'REMOVE'], ['deploy', 'PROTECTED']]);
});

test('worktrees of runs on Console credit: the same rules, and never while the run has not ended', () => {
  const name = 'credit-TASK-9-0a1b2c3d';
  const wt = (o) => ({ name, branch: 'credit/task-9-0a1b2c3d', locked: false, unmergedCount: 0, changedCount: 0, ignoredFiles: [], lastActivityMs: NOW - 3 * 3600000, ...o });
  const verdict = (o, ctx = {}) => rules.decideWorktree(wt(o), { agents: {}, now: NOW, ...ctx });
  const row = (status, minAgo = 180) => ({ agents: { 'credit-0a1b2c3d': agent('credit-0a1b2c3d', 'TASK-9', status, '', minAgo) } });
  // merged and idle
  assert.deepEqual([verdict({}).action, verdict({}).task], ['REMOVE', 'TASK-9']);
  assert.equal(verdict({}, row('done')).action, 'REMOVE');
  assert.equal(verdict({ name: 'credit-TASK-1.2-0a1b2c3d' }).task, 'TASK-1.2');
  // working, however long its row has been quiet, and a status nobody knows
  for (const ctx of [row('working', 5), row('working', 30 * 24 * 60), row('paused', 30 * 24 * 60)]) assert.equal(verdict({}, ctx).action, 'KEEP');
  assert.equal(verdict({}, { agentsUnknown: true }).action, 'KEEP');
  // a row that is still open, and another worker on the task
  for (const status of ['failed', 'stopped']) assert.equal(verdict({}, row(status)).action, 'KEEP');
  assert.equal(verdict({}, { agents: { a: agent('a', 'TASK-9', 'working') } }).action, 'KEEP');
  assert.equal(verdict({ locked: true }).action, 'PROTECTED');
  // dirty and unmerged: the reason names that
  const old = { lastActivityMs: NOW - 30 * 3600000 };
  assert.deepEqual([verdict({ ...old, changedCount: 2 }).action, verdict({ ...old, changedCount: 2 }).why], ['ASK', '2 uncommitted or untracked files']);
  assert.deepEqual([verdict({ ...old, unmergedCount: 1 }).action, verdict({ ...old, unmergedCount: 1 }).why], ['ASK', '1 commits not in main']);
  // names that only look similar
  for (const other of ['credit-TASK-9', 'credit-TASK-9-0a1b2c3', 'credit-TASK-9-0a1b2c3d4', 'credit-TASK-9-0A1B2C3D', 'credit-TASK-9-0a1b2c3d-fix', 'credit-task-9-0a1b2c3d', 'my-credit-TASK-9-0a1b2c3d']) {
    assert.deepEqual([rules.worktreeTask(other), verdict({ name: other }).action], ['', 'KEEP'], other);
  }
});

test('TASK-667: a worktree named task-N or task-N-M is the task TASK-N or TASK-N.M, under every rule the others have', () => {
  const read = (name) => rules.worktreeTask(name);
  assert.deepEqual(['task-620', 'task-29', 'credit-TASK-624-b47d12bf', 'TASK-620'].map(read), ['TASK-620', 'TASK-29', 'TASK-624', 'TASK-620']);
  // task-86-7 is TASK-86.7 only when the backlog has that sub-task
  const has = (ids) => (id) => ids.includes(id);
  assert.deepEqual(['task-86-7', 'task-86-7-2'].map((name) => rules.worktreeTask(name)), ['', '']);
  assert.deepEqual(['task-86-7', 'task-86-7-2'].map((name) => rules.worktreeTask(name, has(['TASK-86.7', 'TASK-86.7.2']))), ['TASK-86.7', 'TASK-86.7.2']);
  assert.equal(rules.worktreeTask('task-86-7', has(['TASK-86'])), '');
  // only these shapes: a word after the number, a letter, another case or a prefix is no task id
  for (const other of ['task-620b', 'task-620-wake', 'task-62-1-hide', 'task-', 'task-x', 'Task-620', 'my-task-620', 'task-620-', 'task--620', 'task-620.', 'task-620.1']) assert.equal(read(other), '', other);
  const hoursAgo = (h) => NOW - h * 3600000;
  const wt = (o) => ({ name: 'task-620', branch: 'task-620', locked: false, unmergedCount: 0, changedCount: 0, ignoredFiles: [], lastActivityMs: hoursAgo(30), ...o });
  const statuses = { 'TASK-620': 'Done', 'TASK-86.7': 'Done', 'TASK-651': 'In Progress', 'TASK-666': 'To Do' };
  const taskStatus = (id) => (Object.hasOwn(statuses, id) ? statuses[id] : null);
  const verdict = (o, ctx = {}) => rules.decideWorktree(wt(o), { agents: {}, runningGateTasks: [], now: NOW, taskStatus, ...ctx });
  // merged, clean, idle, nobody on it and its task Done: removed by itself, as the night of 2026-12-30 should have done
  assert.deepEqual([verdict({}).action, verdict({}).task], ['REMOVE', 'TASK-620']);
  assert.deepEqual([verdict({ name: 'task-86-7', branch: 'task-86-7' }).action, verdict({ name: 'task-86-7' }).task], ['REMOVE', 'TASK-86.7']);
  // merged is not finished: a task not Done, or not in the backlog, keeps its worktree, quietly (the reviewer's task-651 and task-666)
  for (const [name, why] of [['task-651', /TASK-651 is "?In Progress"?, not Done/], ['task-666', /To Do/], ['task-999', /TASK-999 is not in the backlog, not Done/]]) {
    const v = verdict({ name, branch: name });
    assert.deepEqual([v.action, v.task], ['KEEP', name.toUpperCase()], name);
    assert.match(v.why, why);
  }
  assert.equal(verdict({ name: 'TASK-651', branch: 'task-651' }).action, 'KEEP', 'whatever the name looks like');
  assert.equal(verdict({ name: 'task-87-2', branch: 'task-87-2' }).task, '', 'a sub-task the backlog does not have');
  // every safety still holds, and the reason no longer says the name has no task id
  const asked = [{ changedCount: 2 }, { unmergedCount: 1 }, { ignoredFiles: ['notes.txt'] }, { branch: '' }];
  for (const o of asked) {
    const v = verdict(o);
    assert.equal(v.action, 'ASK', JSON.stringify(o));
    assert.doesNotMatch(v.why, /no TASK id/, JSON.stringify(o));
  }
  assert.equal(verdict({ changedCount: null }).action, 'KEEP', 'git could not tell');
  assert.equal(verdict({ locked: true }).action, 'PROTECTED');
  assert.equal(verdict({}, { runningGateTasks: ['TASK-620'] }).action, 'KEEP', 'its gate runs');
  assert.equal(verdict({}, { agents: { a: agent('a', 'TASK-620', 'working') } }).action, 'KEEP', 'its agent works');
  assert.equal(verdict({}, { agents: { a: agent('a', 'TASK-620', 'stopped', '', 60 * 30) } }).action, 'ASK', 'its agent stopped, not done');
  assert.equal(verdict({ lastActivityMs: hoursAgo(1) }).action, 'KEEP', 'active in the last 2h');
  // a name where no task is found is asked about as before
  assert.match(verdict({ name: 'task-999-wake', branch: 'task-999-wake' }).why, /no task in the backlog with the number in its name/);
});

test('TASK-725: a word after the number: removed only when clean, merged, its task Done and idle 24h', () => {
  const hoursAgo = (h) => NOW - h * 3600000;
  const wt = (o) => ({ name: 'task-9-port', branch: 'task-9-port', locked: false, unmergedCount: 0, changedCount: 0, ignoredFiles: [], lastActivityMs: hoursAgo(25), ...o });
  const withStatus = (status) => (id) => (id === 'TASK-9' ? status : null);
  const verdict = (o, ctx = {}) => rules.decideWorktree(wt(o), { agents: {}, runningGateTasks: [], now: NOW, taskStatus: withStatus('Done'), ...ctx });
  assert.equal(verdict({}).action, 'REMOVE');
  assert.equal(verdict({}).keepBranch, true, 'the folder only, the branch stays');
  assert.equal(verdict({ name: 'task-9', branch: 'task-9' }).keepBranch, undefined, 'a sure name: its branch goes as before');
  assert.equal(verdict({ lastActivityMs: hoursAgo(3) }).action, 'KEEP');
  assert.equal(verdict({}, { taskStatus: withStatus('In Progress') }).action, 'KEEP');
  for (const o of [{ changedCount: 1 }, { ignoredFiles: ['notes.txt'] }, { unmergedCount: 1 }, { branch: '' }]) {
    const v = verdict(o);
    assert.equal(v.action, 'ASK', JSON.stringify(o));
    assert.doesNotMatch(v.why, /no TASK id/, JSON.stringify(o));
  }
  assert.equal(verdict({}, { agents: { a: agent('a', 'TASK-9', 'working') } }).action, 'KEEP', 'a live agent on it');
  const stopped = verdict({}, { agents: { a: agent('a', 'TASK-9', 'stopped', '', 60 * 30) } });
  assert.equal(stopped.action, 'ASK', 'an unfinished agent on it');
  assert.doesNotMatch(stopped.why, /no TASK id/);
  assert.equal(verdict({}, { runningGateTasks: ['TASK-9'] }).action, 'KEEP');
  assert.equal(verdict({}, { boundWork: 'work is bound to it' }).action, 'KEEP');
  const unknown = verdict({ name: 'task-8-port' });
  assert.deepEqual([unknown.action, unknown.why], ['ASK', 'no task in the backlog with the number in its name']);
  assert.equal(verdict({ name: 'scratch' }).why, 'no TASK id in its name', 'no number at all');
});

test('TASK-725: a guess that leaves numbers out of the name never removes; an agent or gate for the full number keeps', () => {
  const hoursAgo = (h) => NOW - h * 3600000;
  const known = { 'TASK-9': 'Done', 'TASK-1': 'Done', 'TASK-86': 'Done', 'TASK-86.7': 'Done' };
  const taskStatus = (id) => (Object.hasOwn(known, id) ? known[id] : null);
  const verdict = (name, o = {}, ctx = {}) => rules.decideWorktree({ name, branch: name, locked: false, unmergedCount: 0, changedCount: 0, ignoredFiles: [], lastActivityMs: hoursAgo(25), ...o },
    { agents: {}, runningGateTasks: [], now: NOW, taskStatus, ...ctx });
  for (const [name, full] of [['task-9-2-port', 'TASK-9.2'], ['task-9-2', 'TASK-9.2'], ['task-1.8-port', 'TASK-1.8'], ['task-9-2026-12-31-x', 'TASK-9.2026.12.31']]) {
    const alone = verdict(name);
    assert.deepEqual([alone.action, alone.why, alone.task], ['ASK', 'no task in the backlog with the number in its name', ''], name);
    assert.equal(verdict(name, { lastActivityMs: hoursAgo(3) }).action, 'KEEP', name);
    const working = verdict(name, {}, { agents: { a: agent('a', full, 'working') } });
    assert.deepEqual([working.action, working.why], ['KEEP', `active agent on ${full}`], name);
    const gated = verdict(name, {}, { runningGateTasks: [full] });
    assert.deepEqual([gated.action, gated.why], ['KEEP', `gate running for ${full}`], name);
    const stopped = verdict(name, {}, { agents: { a: agent('a', full, 'stopped', '', 60 * 30) } });
    assert.match(stopped.why, /agent "?a"? is "?stopped"?, not done/, name);
  }
  // the guessed task is not Done: kept, without a question
  const notDone = verdict('task-9-2-port', {}, { taskStatus: (id) => (id === 'TASK-9' ? 'In Progress' : null) });
  assert.equal(notDone.action, 'KEEP');
  assert.match(notDone.why, /^TASK-9 is "?In Progress"?, not Done/);
  // two files for TASK-9.2: its status is null (unknown), so TASK-9 is only a shortened guess
  assert.equal(verdict('task-9-2', {}, { taskStatus: (id) => (id === 'TASK-9' ? 'Done' : null) }).action, 'ASK');
  // every number used: removed, the branch stays
  for (const name of ['task-9-port', 'task-86-7-port']) {
    const v = verdict(name);
    assert.deepEqual([v.action, v.keepBranch], ['REMOVE', true], name);
  }
  // in capitals the same: numbers left out only keep (TASK-9-2 read as TASK-9 was removed with its branch after 2h)
  for (const [name, full] of [['TASK-9-2-port', 'TASK-9.2'], ['TASK-9-2', 'TASK-9.2'], ['TASK-9-2026-12-31-x', 'TASK-9.2026.12.31'], ['TASK-9-2b', '']]) {
    const alone = verdict(name);
    assert.deepEqual([alone.action !== 'REMOVE', alone.task], [true, ''], name);
    if (full) assert.deepEqual(verdict(name, {}, { agents: { a: agent('a', full, 'working') } }).why, `active agent on ${full}`, name);
  }
  assert.deepEqual([verdict('TASK-86-7').action, verdict('TASK-86-7').task], ['REMOVE', 'TASK-86.7']);
  // a sure name as before: removed after 2h, its branch too; a credit run's id may begin with digits
  for (const [name, task] of [['TASK-9', 'TASK-9'], ['TASK-86.7', 'TASK-86.7'], ['TASK-9-cap', 'TASK-9'], ['credit-TASK-9-12ab34cd', 'TASK-9'], ['credit-TASK-9-12345678', 'TASK-9']]) {
    const v = verdict(name, { lastActivityMs: hoursAgo(3) });
    assert.deepEqual([v.action, v.task, v.keepBranch], ['REMOVE', task, undefined], name);
  }
  const reasons = require('../plugin/monitor/lib/janitor-reasons');
  const i18n = require('../plugin/monitor/i18n');
  for (const language of ['en', 'ar']) {
    const text = (key, vars) => i18n.translate(language, `server.janitor.${key}`, vars);
    const said = reasons.askReason(verdict('task-9-2-port'), text);
    assert.equal(said, text('noNumberTask'), language);
    assert.match(said, language === 'en' ? /^no task in the backlog with the number/ : /[\u0600-\u06FF]/, language);
  }
});

test('TASK-691: task-86.3 keeps the worktree of TASK-86.3 (never removes it), and a worktree of a task not Done is never asked about', () => {
  // the dotted name is read to keep only: for removal it is no task id, as before
  assert.deepEqual(['task-86.3', 'task-620.1', 'task-86.3.2'].map((name) => rules.worktreeTask(name, () => true)), ['', '', '']);
  assert.equal(rules.worktreeTask('task-86-3', (id) => id === 'TASK-86.3'), 'TASK-86.3', 'the dash form as before');
  const hoursAgo = (h) => NOW - h * 3600000;
  const wt = (o) => ({ name: 'task-86.3', branch: 'task-86.3', locked: false, unmergedCount: 145, changedCount: 0, ignoredFiles: [], lastActivityMs: hoursAgo(30), ...o });
  const statuses = { 'TASK-86.3': 'In Progress', 'TASK-86.7': 'In Progress', 'TASK-86': 'In Progress', 'TASK-220': 'Done', 'TASK-152': 'To Do' };
  const taskStatus = (id) => (Object.hasOwn(statuses, id) ? statuses[id] : null);
  const verdict = (o, ctx = {}) => rules.decideWorktree(wt(o), { agents: {}, runningGateTasks: [], now: NOW, taskStatus, ...ctx });
  // the night of decision-449: unmerged work of a task In Progress, a day idle, was carded as leftovers
  const kept = verdict({});
  assert.deepEqual([kept.action, kept.task], ['KEEP', '']);
  assert.match(kept.why, /^TASK-86\.3 is "?In Progress"?, not Done; 145 commits not in main$/);
  assert.equal(verdict({ lastActivityMs: hoursAgo(24 * 30) }).action, 'KEEP', 'however long it waits');
  assert.equal(verdict({ name: 'task-152', branch: 'task-152' }).action, 'KEEP', 'To Do is not Done either');
  // a name with a word after the number keeps its task's worktree: the task is a guess, not reported as its task
  const win = verdict({ name: 'task-86-7-win', branch: 'task-86-7-win', unmergedCount: 21 });
  assert.deepEqual([win.action, win.task], ['KEEP', '']);
  assert.match(win.why, /^TASK-86\.7 is "?In Progress"?, not Done; 21 commits not in main$/);
  assert.match(verdict({ name: '../my-app-wt/task-86-7-win', branch: 'x', unmergedCount: 21 }).why, /^TASK-86\.7 is/, 'a worktree outside worktrees/ by its folder');
  assert.match(verdict({ name: 'task-86-9-win', branch: 'x' }).why, /^TASK-86 is/, 'the longest start the backlog has');
  // still asked: a Done task, a task the backlog does not have, a name with no task, no backlog to look in
  assert.equal(verdict({ name: 'task-220', branch: 'task-220' }).action, 'ASK');
  assert.equal(verdict({ name: 'task-221', branch: 'task-221' }).action, 'ASK');
  assert.equal(verdict({ name: 'scratch', branch: 'scratch' }).action, 'ASK');
  assert.equal(verdict({ name: 'task-220-win', branch: 'x' }).action, 'ASK', 'its task is Done');
  assert.equal(verdict({}, { taskStatus: null }).action, 'ASK');
  // TASK-725: merged, clean and its task Done: removed after a day, not after 2h
  assert.equal(verdict({ name: 'task-220-win', branch: 'x', unmergedCount: 0 }).action, 'REMOVE');
  assert.equal(verdict({ unmergedCount: 0, lastActivityMs: hoursAgo(3) }).action, 'KEEP', 'merged, its task not Done');
  const doneStatus = { taskStatus: (id) => (id === 'TASK-86.3' ? 'Done' : null) };
  assert.deepEqual([3, 30].map((hours) => verdict({ unmergedCount: 0, lastActivityMs: hoursAgo(hours) }, doneStatus).action), ['KEEP', 'REMOVE']);
});

test('TASK-691: every service ASK carries a reason the card can say in the project language', () => {
  const reasons = require('../plugin/monitor/lib/janitor-reasons');
  const i18n = require('../plugin/monitor/i18n');
  const asks = [];
  const look = (items) => { for (const item of items) if (item.action === 'ASK') asks.push(item); };
  look(run([proc({ pid: 2310, ppid: 2309, command: 'node scripts/start-next.js --dev' }), proc({ pid: 2309, ppid: 2308, command: 'npm run dev' }), proc({ pid: 2308, ppid: 1, command: '-zsh' })], { cwds: { 2310: MAIN } }));
  look(run([proc({ ppid: 1, command: `node ${WT('TASK-5')}/node_modules/next/dist/bin/next dev`, cwd: WT('TASK-5'), etimeSec: 3600 })], { agents: { a: agent('a', 'TASK-5', 'stopped', '', 60 * 30) } }));
  look(run([proc({ ppid: 1, command: `node ${WT('fix-login')}/node_modules/next/dist/bin/next dev -p 3005`, cwd: WT('fix-login'), etimeSec: 3600 })], { agents: { a: agent('exec-fix-1', '', 'working') } }));
  assert.ok(asks.length >= 3, JSON.stringify(asks.map((a) => a.why)));
  for (const item of asks) {
    assert.ok(item.reason && item.reason.kind, `${item.why} has a reason`);
    const ar = reasons.serviceReason(item, (key, vars) => i18n.translate('ar', `server.janitor.${key}`, vars));
    assert.match(ar, /[\u0600-\u06FF]/, `«${ar}» is Arabic`);
    assert.notEqual(ar, item.why);
    for (const word of ['agent', 'working', 'checkout', 'starter', 'gone', 'mentions', 'theirs', 'older']) assert.doesNotMatch(ar, new RegExp(`\\b${word}\\b`), `«${ar}»`);
    assert.ok(reasons.serviceReason(item, (key, vars) => i18n.translate('en', `server.janitor.${key}`, vars)).length > 10);
  }
  // the terminal case wraps the reason it would have closed it for
  const t = (key, vars) => i18n.translate('ar', `server.janitor.${key}`, vars);
  assert.equal(reasons.serviceReason({ reason: { kind: 'svcTerminal', inner: { kind: 'svcTaskNoAgent', task: 'TASK-5' } } }, t), 'بدأ من طرفية (لا مساعد يعمل على TASK-5 ولا فحص)');
  assert.equal(reasons.serviceReason({ why: 'something old' }, t), 'something old', 'a verdict without a reason keeps its text');
});

test('TASK-691: a locked or permanent worktree is kept by the owner: never asked about or removed, whatever it holds', () => {
  const hoursAgo = (h) => NOW - h * 3600000;
  const wt = (o) => ({ name: 'task-220', branch: 'task-220', locked: false, unmergedCount: 223, changedCount: 3, ignoredFiles: ['notes.txt'], lastActivityMs: hoursAgo(24 * 40), ...o });
  const verdict = (o) => rules.decideWorktree(wt(o), { agents: {}, runningGateTasks: [], now: NOW, taskStatus: () => 'Done' });
  assert.equal(verdict({}).action, 'ASK', 'unlocked: asked about');
  for (const o of [{ locked: true }, { locked: true, unmergedCount: 0, changedCount: 0, ignoredFiles: [] }, { locked: true, branch: '' }, { name: 'deploy' }, { name: '../my-app-wt/deploy' }]) {
    assert.equal(verdict(o).action, 'PROTECTED', JSON.stringify(o));
  }
  assert.deepEqual(rules.planWorktrees([wt({ locked: true }), wt({ name: 'deploy' }), wt({})], { now: NOW, taskStatus: () => 'Done' }).filter((w) => w.action === 'ASK').map((w) => w.name), ['task-220']);
});

test('0.2.1: a service with no task id is asked about, not closed, while any agent is working', () => {
  const dev = () => proc({ command: `node ${WT('fix-login')}/node_modules/next/dist/bin/next dev -p 3005`, cwd: WT('fix-login'), etimeSec: 3600 });
  const busy = only(run([dev()], { agents: { a: agent('exec-fix-1', '', 'working') } }), 'next-dev');
  assert.equal(busy.action, 'ASK');
  assert.match(busy.why, /1 agent is working \(exec-fix-1\)/);
  const idle = only(run([dev()], { agents: { a: agent('exec-fix-1', '', 'done') } }), 'next-dev');
  assert.equal(idle.action, 'CLOSE');
});

test('work of a session bound to another monitor: what would be closed or removed is kept, the rest is judged as before', () => {
  const fixture = proc({ ppid: 1, command: `node ${ROOT}/scripts/qa-fixture-server.js 4311` });
  const boundWork = 'x works for a session bound to another monitor';
  assert.equal(run([fixture])[0].action, 'CLOSE');
  assert.deepEqual(run([fixture], { boundWork }).map((i) => [i.action, i.why]), [['KEEP', boundWork]]);
  assert.equal(run([{ ...fixture, uid: 502 }], { boundWork })[0].action, 'PROTECTED');
  const tree = { name: 'TASK-3', branch: 'x', unmergedCount: 0, changedCount: 0, ignoredFiles: [], lastActivityMs: 0 };
  assert.deepEqual([rules.decideWorktree(tree).action, rules.decideWorktree(tree, { boundWork }).action], ['REMOVE', 'KEEP']);
});

test('a project reached through a link knows its worktrees and what runs in them', () => {
  const { git, makeProject, runScript, tmpDir, projectEnv } = require('./helpers');
  const project = makeProject({ config: { language: 'en', worktreesDir: 'trees' }, withGit: true });
  git(project.root, 'worktree', 'add', '-q', path.join(project.root, 'trees', 'TASK-3'), '-b', 'x');
  const link = path.join(tmpDir(), 'link');
  fs.symlinkSync(project.root, link);
  const MONITOR_CONFIG = path.join(link, '.claude', 'monitor.json');
  const seen = runScript(project, 'janitor.js', [], { env: { MONITOR_CONFIG } });
  assert.match(seen.stdout, /KEEP +TASK-3 +x /, seen.stderr);
  const script = `const r = require('./lib/janitor-rules'); const at = (cwd) => ({ cwd, command: '' });
    console.log(JSON.stringify([${JSON.stringify(project.root)}, ${JSON.stringify(link)}].map((root) => [r.inProject(at(root + '/a')), r.isMainCheckout(root + '/a'), r.taskOf(at(root + '/trees/TASK-3/a')), r.inProject(at(root + '-old/a'))])))`;
  const said = require('child_process').execFileSync(process.execPath, ['-e', script], { cwd: path.join(__dirname, '..', 'plugin', 'monitor'), encoding: 'utf8', env: projectEnv(project, { MONITOR_CONFIG }) });
  assert.deepEqual(JSON.parse(said), [[true, true, 'TASK-3', false], [true, true, 'TASK-3', false]]);
});

test('a project without git: the janitor has no worktrees and says nothing about it; a repository git cannot read is still named', () => {
  const { makeProject, runScript } = require('./helpers');
  const project = makeProject({ config: { language: 'en' } });
  for (const args of [[], ['--apply']]) {
    const { status, stdout, stderr } = runScript(project, 'janitor.js', args);
    assert.equal(status, 0, stderr);
    // without the command lines in quotes: the table lists what runs on the whole machine, another test file named after worktrees too
    assert.doesNotMatch((stdout + stderr).replace(/"(?:\\.|[^"\\\n])*"/g, '""'), /worktree|fatal/i);
  }
  fs.mkdirSync(path.join(project.root, '.git'));
  assert.match(runScript(project, 'janitor.js').stdout, /worktrees skipped: git worktree list failed/);
});

// The janitor keeps the worktree of a task that any `verify.js` on the whole machine names, another project's or another test's too:
// these trials use task numbers that are this process's own.
const OWN_TASK = `TASK-9${process.pid}`, OTHER_TASK = `TASK-3${process.pid}`;

// A trial project with the worktree of an ended run on Console credit: merged, clean, unlocked as the run leaves it, idle for days.
// worktree: another folder name and branch, for a worktree that is no credit run's (TASK-667).
// outside: the worktree lives in a folder beside the project, as the old ../agentdesk-wt (TASK-667)
const creditTrial = ({ ignored = '', worktree: other, outside = false } = {}) => {
  const { git, makeProject, runScript } = require('./helpers');
  // the task is Done in the backlog: a worktree of a task that is not is kept (TASK-667)
  const done = { [`backlog/tasks/${OWN_TASK.toLowerCase()} - trial.md`]: `---\nid: ${OWN_TASK}\ntitle: trial\nstatus: Done\n---\n` };
  const project = makeProject({ config: { language: 'en' }, withGit: true, files: done });
  const name = other || `credit-${OWN_TASK}-0a1b2c3d`, branch = other || `credit/${OWN_TASK.toLowerCase()}-0a1b2c3d`;
  const worktree = outside ? path.join(`${project.root}-wt`, name) : path.join(project.root, 'worktrees', name);
  git(project.root, 'worktree', 'add', '-q', '--lock', '-b', branch, worktree);
  git(project.root, 'worktree', 'unlock', worktree);
  // git dates the first commit now: the same files again, three days ago
  const then = new Date(Date.now() - 3 * 24 * 3600 * 1000);
  process.env.GIT_COMMITTER_DATE = then.toISOString();
  try { git(worktree, 'commit', '-q', '--amend', '--no-edit'); } finally { delete process.env.GIT_COMMITTER_DATE; }
  git(project.root, 'reset', '-q', '--hard', branch);
  const gitDir = git(worktree, 'rev-parse', '--absolute-git-dir');
  const older = new Date(then.getTime() - 3600 * 1000);
  if (ignored) {
    fs.appendFileSync(path.join(project.root, '.git', 'info', 'exclude'), `${ignored.split('/')[0]}/\n`);
    fs.mkdirSync(path.dirname(path.join(worktree, ignored)), { recursive: true });
    fs.writeFileSync(path.join(worktree, ignored), 'x\n');
  }
  // the files first, then the index once more: an index older than its files is written again by the janitor's `git status`
  for (const file of fs.readdirSync(worktree, { recursive: true })) fs.utimesSync(path.join(worktree, file), older, older);
  git(worktree, 'status', '--porcelain');
  for (const file of [worktree, ...['HEAD', 'index', 'logs/HEAD'].map((part) => path.join(gitDir, part))]) fs.utimesSync(file, then, then);
  fs.mkdirSync(project.stateDir, { recursive: true });
  // agentsJson null: no agents.json at all; status: the exit status expected
  const janitor = (agentsJson, env = {}, status = 0) => {
    const file = path.join(project.stateDir, 'agents.json');
    fs.rmSync(file, { recursive: true, force: true });
    if (agentsJson !== null) fs.writeFileSync(file, agentsJson);
    const result = runScript(project, 'janitor.js', ['--apply'], { env });
    assert.equal(result.status, status, result.stderr + result.stdout);
    return result.stdout + result.stderr;
  };
  const isThere = () => [fs.existsSync(worktree), git(project.root, 'branch', '--list', branch) !== ''];
  return { janitor, isThere, name: name.slice(0, 14), project, worktree };
};

// TASK-667: n merged, clean worktrees of Done tasks, idle for days, for a round that may remove only some of them.
const manyTrial = (n) => {
  const { git, makeProject, runScript } = require('./helpers');
  const ids = Array.from({ length: n }, (_, i) => `${OWN_TASK}${String(i).padStart(2, '0')}`);
  const files = Object.fromEntries(ids.map((id) => [`backlog/tasks/${id.toLowerCase()} - trial.md`, `---\nid: ${id}\ntitle: trial\nstatus: Done\n---\n`]));
  const project = makeProject({ config: { language: 'en' }, withGit: true, files });
  const then = new Date(Date.now() - 3 * 24 * 3600 * 1000);
  process.env.GIT_COMMITTER_DATE = then.toISOString();
  try { git(project.root, 'commit', '-q', '--amend', '--no-edit'); } finally { delete process.env.GIT_COMMITTER_DATE; }
  const older = new Date(then.getTime() - 3600 * 1000);
  const dirs = ids.map((id) => {
    const name = id.toLowerCase();
    const dir = path.join(project.root, 'worktrees', name);
    git(project.root, 'worktree', 'add', '-q', '-b', name, dir);
    for (const file of fs.readdirSync(dir, { recursive: true })) fs.utimesSync(path.join(dir, file), older, older);
    git(dir, 'status', '--porcelain');
    const gitDir = git(dir, 'rev-parse', '--absolute-git-dir');
    for (const file of [dir, ...['HEAD', 'index', 'logs/HEAD'].map((part) => path.join(gitDir, part))]) fs.utimesSync(file, then, then);
    return dir;
  });
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), '{}');
  const round = () => { const result = runScript(project, 'janitor.js', ['--apply']); assert.equal(result.status, 0, result.stderr + result.stdout); return result.stdout; };
  const left = () => dirs.filter((dir) => fs.existsSync(dir)).length;
  const logged = () => (fs.existsSync(path.join(project.stateDir, 'janitor.jsonl')) ? fs.readFileSync(path.join(project.stateDir, 'janitor.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [])
    .flatMap((row) => row.worktrees || []).filter((w) => w.tip);
  return { round, left, logged };
};

test('end to end (TASK-667): at most 25 worktrees go in one round, each written to the log as it goes; the next round takes the rest', () => {
  const { round, left, logged } = manyTrial(30);
  const said = round();
  assert.equal(left(), 5, said);
  assert.equal(logged().length, 25);
  assert.ok(logged().every((w) => /^[0-9a-f]{40}$/.test(w.tip)), 'each with its branch tip');
  assert.match(said, /25 .*removed.*later round|later round/i);
  round();
  assert.equal(left(), 0);
  assert.equal(logged().length, 30);
});

const { readsAttrSource } = require('./helpers'); // an older git: the run's folder is not asked about, so it is kept

test('end to end: the worktree and branch of an ended run on Console credit are removed by git', () => {
  const { janitor, isThere, name } = creditTrial(); // name: as the table cuts it
  const then = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
  const said = janitor(JSON.stringify({ 'credit-0a1b2c3d': { id: 'credit-0a1b2c3d', task: OWN_TASK, status: 'done', startedAt: then, updatedAt: then } }));
  assert.match(said, new RegExp(readsAttrSource ? `REMOVE +${name}` : `KEEP +${name}.*git could not read its state`));
  assert.deepEqual(isThere(), [!readsAttrSource, !readsAttrSource], said);
});

test('end to end (TASK-667): a merged and clean worktree named task-N is removed with its branch, as TASK-N would be', () => {
  const { janitor, isThere, project } = creditTrial({ worktree: OWN_TASK.toLowerCase() });
  const { runScript } = require('./helpers');
  const dry = runScript(project, 'janitor.js', []);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /would remove [^;]*task-9/, dry.stdout);
  assert.doesNotMatch(dry.stdout, /no TASK id/);
  assert.deepEqual(isThere(), [true, true], 'a dry run touches nothing');
  const said = janitor('{}');
  assert.deepEqual(isThere(), [false, false], said);
});

test('end to end (TASK-725): the last gate of a guessed task counts as activity; without it the folder goes and the branch stays', () => {
  const { janitor, isThere, project } = creditTrial({ worktree: `${OWN_TASK.toLowerCase()}-port` });
  const checks = path.join(project.stateDir, 'checks.json');
  const finishedAt = new Date(Date.now() - 3600 * 1000).toISOString();
  fs.writeFileSync(checks, JSON.stringify({ gate: { task: OWN_TASK, status: 'passed', startedAt: finishedAt, finishedAt } }));
  const kept = janitor('{}');
  assert.match(kept, /KEEP .*active in the last 24h/);
  assert.deepEqual(isThere(), [true, true], kept);
  fs.rmSync(checks);
  const said = janitor('{}');
  assert.deepEqual(isThere(), [false, true], said);
});

test('end to end (TASK-725): a name whose further numbers were left out keeps its folder; the gate of the full number counts', () => {
  const { git, makeProject, runScript } = require('./helpers');
  const done = { [`backlog/tasks/${OWN_TASK.toLowerCase()} - trial.md`]: `---\nid: ${OWN_TASK}\ntitle: trial\nstatus: Done\n---\n` };
  const project = makeProject({ config: { language: 'en' }, withGit: true, files: done });
  const number = OWN_TASK.slice('TASK-'.length);
  // (names that differ by more than case: macOS holds them in one folder otherwise)
  const names = [`task-${number}-2-port`, `TASK-${number}-2-cap`, `task-${number}-port`];
  const then = new Date(Date.now() - 3 * 24 * 3600 * 1000);
  process.env.GIT_COMMITTER_DATE = then.toISOString();
  try { git(project.root, 'commit', '-q', '--amend', '--no-edit'); } finally { delete process.env.GIT_COMMITTER_DATE; }
  for (const name of names) {
    const dir = path.join(project.root, 'worktrees', name);
    git(project.root, 'worktree', 'add', '-q', '-b', name, dir);
    const gitDir = git(dir, 'rev-parse', '--absolute-git-dir');
    // the files before the index: one no older than its files is written again by the janitor's `git status`, which is activity
    const older = new Date(then.getTime() - 3600 * 1000);
    for (const file of fs.readdirSync(dir, { recursive: true })) fs.utimesSync(path.join(dir, file), older, older);
    git(dir, 'status', '--porcelain');
    for (const file of [dir, ...['HEAD', 'index', 'logs/HEAD'].map((part) => path.join(gitDir, part))]) fs.utimesSync(file, then, then);
  }
  fs.mkdirSync(project.stateDir, { recursive: true });
  const checks = path.join(project.stateDir, 'checks.json');
  const run = (...args) => {
    const said = runScript(project, 'janitor.js', args);
    assert.equal(said.status, 0, said.stdout + said.stderr);
    return said.stdout;
  };
  const there = () => names.map((name) => fs.existsSync(path.join(project.root, 'worktrees', name)));
  // a gate of TASK-n.2 that just ended is activity in the folders whose names hold that number, not in task-n-port
  const now = new Date().toISOString();
  fs.writeFileSync(checks, JSON.stringify({ [`${OWN_TASK}.2`]: { task: `${OWN_TASK}.2`, result: 'pass', startedAt: now, finishedAt: now } }));
  const fresh = run();
  for (const name of names.slice(0, 2)) assert.match(fresh, new RegExp(`KEEP +${name} `), fresh);
  assert.match(fresh, new RegExp(`would remove [^;\\n]*${names[2]}`), fresh);
  fs.rmSync(checks);
  const dry = run();
  for (const name of names.slice(0, 2)) assert.match(dry, new RegExp(`ASK +${name} `), dry);
  assert.deepEqual(there(), [true, true, true], 'a dry run touches nothing');
  const applied = run('--apply');
  assert.deepEqual(there(), [true, true, false], applied);
  for (const name of names) assert.ok(git(project.root, 'branch', '--list', name).includes(name), `${name}: its branch stays`);
});

test('end to end: an agents.json that cannot be read stops the round, nothing is closed or removed; only a missing one means nobody works', () => {
  const { janitor, isThere, project } = creditTrial({ worktree: OWN_TASK.toLowerCase() });
  for (const broken of ['{ broken', '[]', '"x"', 'null']) {
    const said = janitor(broken, {}, 1);
    assert.match(said, /agents\.json could not be read.*nothing was closed or removed/, broken);
    assert.deepEqual(isThere(), [true, true], said);
  }
  // a folder where the file should be: not "missing"; the state reader refuses it, and the round stops the same
  fs.rmSync(path.join(project.stateDir, 'agents.json'));
  fs.mkdirSync(path.join(project.stateDir, 'agents.json'));
  const { runScript } = require('./helpers');
  const folder = runScript(project, 'janitor.js', ['--apply']);
  assert.equal(folder.status, 1, folder.stdout);
  assert.match(folder.stdout + folder.stderr, /agents\.json(" is not a plain file| could not be read)/);
  assert.deepEqual(isThere(), [true, true]);
  fs.rmSync(path.join(project.stateDir, 'agents.json'), { recursive: true });
  const said = janitor(null);
  assert.deepEqual(isThere(), [false, false], said);
});

test('end to end (TASK-667): a worktree outside worktrees/, wherever git lists it, follows the same rules; the main checkout is never one', () => {
  const { janitor, isThere, project } = creditTrial({ worktree: OWN_TASK.toLowerCase(), outside: true });
  const { runScript } = require('./helpers');
  const dry = runScript(project, 'janitor.js', []);
  assert.equal(dry.status, 0, dry.stderr);
  const shown = `../${path.basename(project.root)}-wt/${OWN_TASK.toLowerCase()}`;
  assert.match(dry.stdout, new RegExp(`would remove [^;]*${shown.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), dry.stdout);
  assert.doesNotMatch(dry.stdout, new RegExp(`(REMOVE|KEEP|ASK|PROTECTED) +${path.basename(project.root)} `), 'the main checkout');
  assert.deepEqual(isThere(), [true, true]);
  janitor('{}');
  assert.deepEqual(isThere(), [false, false]);
});

test('end to end (TASK-667): outside worktrees/ too, a task that is not Done keeps its worktree', () => {
  const { janitor, isThere } = creditTrial({ worktree: 'task-1', outside: true });
  const said = janitor('{}');
  assert.match(said, /TASK-1 is not in the backlog, not Done/);
  assert.deepEqual(isThere(), [true, true], said);
});

test('end to end (TASK-691): an ASK row tells the server its reasons, and a worktree locked by the owner is asked about no more', () => {
  const { git, runScript } = require('./helpers');
  const { project, worktree } = creditTrial({ worktree: 'scratch' });
  fs.writeFileSync(path.join(worktree, 'notes.txt'), 'work\n');
  const then = new Date(Date.now() - 3 * 24 * 3600 * 1000);
  for (const file of [worktree, path.join(worktree, 'notes.txt')]) fs.utimesSync(file, then, then);
  const report = () => {
    const result = runScript(project, 'janitor.js', ['--apply', '--report']);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const line = result.stdout.split('\n').find((one) => one.startsWith('janitor-report '));
    return { out: result.stdout, asks: JSON.parse(line.slice('janitor-report '.length)).asks };
  };
  const first = report();
  assert.deepEqual(first.asks.map((ask) => [ask.key, ask.blockers]), [['worktree:scratch', ['changed', 'noTask']]], first.out);
  git(project.root, 'worktree', 'lock', '--reason', 'the owner keeps it', worktree);
  const locked = report();
  assert.deepEqual(locked.asks, [], locked.out);
  assert.ok(fs.existsSync(path.join(worktree, 'notes.txt')));
});

test('end to end: a credit run whose only output is in an ignored build folder is kept', () => {
  const { janitor, isThere, name } = creditTrial({ ignored: 'build/result.js' });
  const said = janitor('{}');
  assert.match(said, new RegExp(`(KEEP|ASK) +${name}.*${readsAttrSource ? 'ignored files would be lost' : 'git could not read its state'}`));
  assert.deepEqual(isThere(), [true, true], said);
});

test('end to end: nothing that the files of a credit run choose is started by the janitor, and a folder that leads elsewhere is kept', () => {
  const { git, tmpDir } = require('./helpers');
  const agents = '{}';
  const filtered = creditTrial(); const ran = path.join(tmpDir(), 'ran');
  for (const name of ['filter.own.clean', 'core.fsmonitor']) git(filtered.project.root, 'config', name, `touch '${ran}'; cat`);
  fs.writeFileSync(path.join(filtered.worktree, '.gitattributes'), '* filter=own\n');
  for (const file of fs.readdirSync(filtered.worktree)) if (file !== '.git') fs.utimesSync(path.join(filtered.worktree, file), new Date(), new Date()); // git reads them again
  fs.rmSync(ran, { force: true });
  assert.match(filtered.janitor(agents), new RegExp(`(KEEP|ASK) +${filtered.name}.*${readsAttrSource ? '1 uncommitted or untracked files' : 'git could not read its state'}`));
  assert.deepEqual([fs.existsSync(ran), filtered.isThere()], [false, [true, true]], 'no filter, no file watcher');

  const moved = creditTrial(); const other = creditTrial(); // a clean, merged folder of another repository
  fs.copyFileSync(path.join(other.worktree, '.git'), path.join(moved.worktree, '.git'));
  const then = new Date(Date.now() - 3 * 24 * 3600 * 1000); fs.utimesSync(moved.worktree, then, then);
  assert.match(moved.janitor(agents), new RegExp(`KEEP +${moved.name}.*git could not read its state`));
  assert.deepEqual(moved.isThere(), [true, true]);
});

test('end to end: a git too old to take the attributes from the commit gives no answer about a credit worktree, which is kept; other rows go on', { skip: process.platform === 'win32' }, () => {
  const { git, tmpDir } = require('./helpers');
  const { janitor, isThere, name, project } = creditTrial(); const bin = tmpDir();
  git(project.root, 'worktree', 'add', '-q', '-b', OTHER_TASK, path.join(project.root, 'worktrees', OTHER_TASK));
  const real = require('child_process').execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nfor a in "$@"; do case "$a" in --attr-source*) echo "unknown option: $a" >&2; exit 129;; esac; done\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const said = janitor('{}', { PATH: `${bin}${path.delimiter}${process.env.PATH}` });
  assert.match(said, new RegExp(`KEEP +${name}.*git could not read its state`));
  assert.match(said, new RegExp(`KEEP +${OTHER_TASK} .*merged and clean, active in the last 2h`));
  assert.deepEqual(isThere(), [true, true]);
});

test('running gates: a gate waiting for the machine lock (no startedAt yet) counts from its queuedAt (TASK-453)', () => {
  const max = 35 * 60;
  const checks = {
    'TASK-1': { task: 'TASK-1', result: 'running', startedAt: iso(10) },
    'TASK-2': { task: 'TASK-2', result: 'running', phase: 'queued', queuedAt: iso(50) },
    'TASK-3': { task: 'TASK-3', result: 'running', startedAt: iso(40) },
    'TASK-4': { task: 'TASK-4', result: 'running', phase: 'queued', queuedAt: iso(60 * 24) },
    'TASK-5': { task: 'TASK-5', result: 'passed', startedAt: iso(1) },
    'TASK-6': { task: 'TASK-6', result: 'running' },
  };
  assert.deepEqual(rules.runningGates(checks, { now: NOW, maxSeconds: max, machineWaitSeconds: 3600 }), ['TASK-1', 'TASK-2']);
  assert.deepEqual(rules.runningGates(null, { now: NOW, maxSeconds: max }), []);
  // TASK-644 (A4-11): a gate killed while it waited left "running, queued"; its record names its process, which is gone
  const queued = (owner, ownerStartC) => ({ 'TASK-7': { task: 'TASK-7', result: 'running', phase: 'queued', queuedAt: iso(5), owner, ownerStartC } });
  const asked = [];
  const ownerAlive = (pid, start) => { asked.push([pid, start]); return pid === 4242; };
  assert.deepEqual(rules.runningGates(queued(4242, 'Tue Dec 29 14:27:03 2026'), { now: NOW, maxSeconds: max, ownerAlive }), ['TASK-7']);
  assert.deepEqual(asked, [[4242, 'Tue Dec 29 14:27:03 2026']]);
  assert.deepEqual(rules.runningGates(queued(4343), { now: NOW, maxSeconds: max, ownerAlive }), [], 'its gate is gone');
  assert.deepEqual(rules.runningGates(queued(undefined), { now: NOW, maxSeconds: max, ownerAlive }), ['TASK-7'], 'an older record: by its age');
});
