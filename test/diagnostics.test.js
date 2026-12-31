// The diagnostics text of a problem report (lib/diagnostics.js): it is pasted in a public issue, so nothing private may be in it,
// whatever the state files, the logs and the page's errors hold.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
const { MONITOR_DIR, PLUGIN_DIR, makeProject, projectEnv, startScript, waitFor, tmpDir, git, cpuMs, freshPort } = require('./helpers');
const { diagnosticsText, offlineText, nextStepOf, ACTIONS, HOLDS, claudeCodeLine, PAGE_LINE, PAGE_ERRORS_LINE } = require('../plugin/monitor/lib/diagnostics');
const { stampErrors, parseLine, labelOf, isError } = require('../plugin/monitor/lib/server-errors');
const { strictClean, namesPattern, MAX_MESSAGE } = require('../plugin/monitor/lib/strict-clean');
const { noteClaudeCode } = require('../plugin/monitor/lib/claude-code');

const NOW = Date.parse('2026-02-03T12:00:00.000Z');
const minutesAgo = (n, now = NOW) => new Date(now - n * 60000).toISOString();
const IDENTITY = { home: '/Users/casey', user: 'casey', host: 'caseys-laptop.local', pluginRoot: '/opt/plugins/agentdesk' };
const ABOUT = { version: '9.9.9', system: 'macOS (Darwin 1.2), Node 24.0.0' };

const makeConfig = (logs = {}) => {
  const root = tmpDir('zeta-shop-');
  const stateDir = path.join(root, '.monitor', 'state');
  fs.mkdirSync(path.join(stateDir, 'logs'), { recursive: true });
  for (const [name, lines] of Object.entries(logs)) fs.writeFileSync(path.join(stateDir, 'logs', name), `${lines.join('\n')}\n`);
  return { root, stateDir, name: 'Zeta Shop' };
};
const textOf = (options = {}) => diagnosticsText({ config: makeConfig(options.logs), state: null, agents: {}, uptimeMs: 84 * 60000, about: ABOUT, now: NOW, identity: IDENTITY, ...options });

const task = (n, status, extra = {}) => ({ id: `TASK-${n}`, title: 'Refund the zeta invoice', status, dependencies: [], branch: '', check: null, merged: false, deployState: '', ...extra });
const agent = (id, taskId, role, model, status, minutes, extra = {}) => ({ id, task: taskId, role, model, status, note: 'private note', startedAt: minutesAgo(minutes + 10), updatedAt: minutesAgo(minutes), recordedBy: 'hook', ...extra });
const board = () => ({
  computeMs: 62, stateWarnings: [], machine: { one: 5, cores: 10, gates: 0 }, ownerWaiting: { count: 1 },
  tasks: [
    task(3, 'In Progress', { branch: 'fix/zeta-refunds', check: { result: 'failed' } }), task(4, 'To Do', { dependencies: ['TASK-3', 'task-99'] }),
    task(5, 'Done', { merged: true }), task(6, 'Done'), task(7, 'In Progress', { mergedOnMain: { sha: 'abc' } }), task(8, 'To Do'),
  ],
  pipeline: { rows: [{ id: 'TASK-3', step: 1, state: 'wait', local: false }, { id: 'TASK-7', step: 4, state: 'wait', waitingOn: 'TASK-3' }, { id: 'TASK-5', step: 6, state: 'done' }] },
  remaining: { rows: [{ id: 'TASK-4', group: 'notStarted' }] },
  workers: [{ name: 'a4', status: 'silent', active: false }, { name: 'a5', status: 'working', active: true, taskId: 'TASK-8' }],
  archivedWorkers: [],
});
const boardAgents = () => ({
  a1: agent('a1', 'TASK-3', 'executor', 'claude-opus-5-6', 'done', 200), a2: agent('a2', 'TASK-3', 'reviewer', 'sonnet', 'done', 60),
  a3: agent('a3', 'TASK-3', 'executor', 'fable', 'failed', 30), a4: agent('a4', 'TASK-3', 'executor', 'haiku', 'working', 5),
  a5: agent('a5', 'TASK-8', 'planner', '', 'working', 0), side: agent('side', '', 'executor', 'sonnet', 'done', 3000, { recordedBy: undefined }),
  'job-1': agent('job-1', '', 'executor', '', 'done', 1, { kind: 'job' }),
});
const PLAN = { status: 'ok', ready: [{ item: 'TASK-3', action: 'start-review' }], idle: [], waiting: [{ item: 'TASK-4', action: 'start-build', hold: { code: 'deps', on: ['TASK-3'] } }] };

test('the text says what the records hold and where the page shows it, in fixed words', () => {
  const text = textOf({ state: board(), agents: boardAgents(), plan: PLAN });
  assert.equal(text, `AgentDesk diagnostics (numbers and states, and cleaned error messages; ages in m, h, d)
AgentDesk 9.9.9, server up 84m
macOS (Darwin 1.2), Node 24.0.0
Claude Code version unknown
${PAGE_LINE}

Hook errors, 24 h: none
Server errors, 24 h: no log file
${PAGE_ERRORS_LINE}
Watcher: no heartbeat; clicks pending 0; sandbox here ${process.env.SANDBOX_RUNTIME ? 'set' : 'not set'}

State: built in 62 ms, unreadable files 0
Load: 5 on 10 cores, gates running 0
Tasks: todo 2, doing 2, done 2; page: live 4, remaining 1, waiting on owner 1
Agents: working 2, done 4, failed 1, stopped 0; page: 1 working, 1 silent
Agents with no task, last 3: executor/sonnet/done/2d/by-hand job/none/done/1m

Open tasks and those on the page (5 of 5):
TASK-3 doing | needs none | page live:review/wait | next start-review | branch yes, gate failed, merged no | agents (4) reviewer/sonnet/done/60m executor/fable/failed/30m executor/haiku/working(page:silent)/15m
TASK-4 todo | needs TASK-3:doing,TASK-99:missing | page remaining:notStarted | next start-build(held:deps) | branch no, gate none, merged no | agents none
TASK-5 done | needs none | page live:done/done | next none | branch no, gate none, merged yes | agents none
TASK-7 doing | needs none | page live:main-gate/wait(on TASK-3) | next none | branch no, gate none, merged yes | agents none
TASK-8 todo | needs none | page live:agent | next none | branch no, gate none, merged no | agents planner/none/working/10m`);
});

test('free text in a state, a role, a model, a code or an id prints as other, or not at all', () => {
  const evil = 'zeta secret';
  const state = {
    computeMs: evil, stateWarnings: [{ name: evil }], machine: { one: evil, cores: evil, gates: evil }, ownerWaiting: { count: evil },
    tasks: [task(1, evil, { branch: evil, check: { result: evil, task: evil }, dependencies: ['TASK-2', evil], deployState: evil }), task(2, 'constructor'), { id: `TASK-3 ${evil}`, status: 'To Do' }, { id: evil, status: 'To Do' }, null, evil],
    pipeline: { rows: [{ id: 'TASK-1', step: evil, state: evil, waitingOn: evil }, { id: evil }, null] },
    remaining: { rows: [{ id: 'TASK-2', group: evil }] },
    workers: [{ name: 'x', status: evil, active: true, taskId: evil }, null], archivedWorkers: evil,
  };
  const agents = { x: agent('x', 'TASK-1', evil, evil, evil, 1), y: agent('y', evil, evil, evil, 'done', 1, { updatedAt: evil }), z: null, w: evil };
  const plan = { status: evil, ready: [{ item: 'TASK-1', action: evil }], idle: [null, { item: evil, covers: evil }], waiting: [{ item: 'TASK-2', action: evil, hold: { code: evil } }, null] };
  const text = textOf({ state, agents, plan, buildFailure: { message: `"${evil}"`, since: evil, count: evil } });
  assert.doesNotMatch(text, /zeta|secret/);
  assert.match(text, /^TASK-1 other \| needs TASK-2:other \| page live:other\/other \| next other \| branch yes, gate other, merged no \| agents other\/other\/other\(page:other\)|^TASK-1 other/m);
  assert.match(text, /^TASK-2 other \| needs none \| page remaining:other \| next other\(held:other\)/m);
  assert.match(text, /^Agents with no task, last 3: other\/other\/done\/\?$/m);
  assert.match(text, /^Load: \? on \? cores, gates running \?$/m);
  const waits = textOf({ state: { ...board(), machine: { one: 5, cores: 10, gates: 2, gateWaitIds: ['TASK-9'] } }, agents: boardAgents(), plan: PLAN });
  assert.match(waits, /^Load: 5 on 10 cores, gates running 1, waiting for their turn 1$/m);
});

test('damaged state: nothing built, wrong shapes, no scheduler answer', () => {
  assert.match(textOf({ buildFailure: { message: 'git failed', since: minutesAgo(5), count: 3 } }), /State: the build fails now, 3 times since 5m: git failed\nState: not built$/);
  for (const state of [{}, { tasks: 'x', workers: 4, pipeline: [], remaining: null, machine: null }]) for (const agents of [{}, [], null, 'x']) assert.match(textOf({ state, agents }), /^Open tasks and those on the page \(0 of 0\):$/m);
  for (const plan of [null, undefined, {}, { ready: [] }, { suggestions: [], deferred: [] }, 'x']) assert.equal(nextStepOf(plan, 'TASK-1'), 'unknown');
  assert.equal(nextStepOf({ ready: [], idle: [], waiting: [] }, 'TASK-1'), 'none');
});

test('the next step follows the scheduler: ready, idle, held, covered by the MAIN gate or the deploy, off', () => {
  const plan = {
    status: 'ok', ready: [{ item: 'MAIN', action: 'main-gate', covers: ['TASK-1', 'TASK-2'] }], idle: [{ item: 'TASK-3', action: 'merge' }],
    waiting: [{ item: 'DEPLOY', action: 'deploy', covers: ['TASK-4'], hold: { code: 'noGatePassed' } }, { item: 'TASK-5', action: 'start-build', hold: { code: 'mockup' } }],
  };
  assert.deepEqual([2, 3, 4, 5, 6].map((n) => nextStepOf(plan, `TASK-${n}`)), ['main-gate', 'merge(idle)', 'deploy(held:noGatePassed)', 'start-build(held:mockup)', 'none']);
  assert.equal(nextStepOf({ status: 'off', ready: [], idle: [], waiting: [] }, 'TASK-1'), 'off');
});

test('every action and hold code the scheduler writes has its word here, and none is left over', () => {
  const read = (file) => fs.readFileSync(path.join(MONITOR_DIR, 'lib', file), 'utf8');
  const [inputs, ready, remaining] = ['scheduler/inputs.js', 'scheduler/ready.js', 'remaining.js'].map(read);
  const words = (text, pattern) => [...text.matchAll(pattern)].map((m) => m[1]);
  const startHold = remaining.slice(remaining.indexOf('const startHold'), remaining.indexOf('const groupOf'));
  const codes = [...words(inputs + ready + startHold, /\bcode: '(\w+)'/g), 'owner', 'answered', 'deferred']; // these three pass through as the reason
  assert.deepEqual([...new Set(codes)].sort(), [...HOLDS].sort());
  const actions = words(inputs, /'(start-\w+|task-gate|merge|main-gate|deploy)'/g);
  assert.deepEqual([...new Set(actions)].sort(), [...ACTIONS].sort());
});

test('at most 15 tasks, the open ones first, and under 60 lines with every error list full', () => {
  const hooks = Array.from({ length: 9 }, (_v, i) => `${minutesAgo(i + 1)} PreToolUse: ${'word '.repeat(i + 1)}`);
  const server = Array.from({ length: 9 }, (_v, i) => `${minutesAgo(i + 1)} state build failed ${'word '.repeat(i + 1)}`);
  const state = { ...board(), tasks: Array.from({ length: 60 }, (_v, i) => task(i + 1, i < 40 ? 'Done' : 'To Do')), pipeline: { rows: Array.from({ length: 10 }, (_v, i) => ({ id: `TASK-${i + 1}`, step: 6, state: 'done' })) }, remaining: { rows: [] } };
  const lines = textOf({ state, agents: {}, logs: { 'hooks.log': hooks, 'server.log': server } }).split('\n');
  assert.ok(lines.includes('Open tasks and those on the page (15 of 30):'));
  assert.ok(lines.at(-1).startsWith('TASK-55 todo') && !lines.some((line) => line.startsWith('TASK-1 ')));
  assert.ok(lines.length + 5 < 60, `${lines.length} lines, and up to 5 more for the page`);
  assert.deepEqual([lines.includes('Hook errors, 24 h, last 5:'), lines.includes('Server errors, 24 h, last 5:')], [true, true]);
});

test('the errors of guard-push, guard-temp and guard-task are listed under their own names; an unknown hook prints as other', () => {
  const hooks = ['guard-push', 'guard-temp', 'guard-task', 'guard-future'].map((name, i) => `${minutesAgo(i + 1)} ${name}: boom ${i}`);
  const lines = textOf({ logs: { 'hooks.log': hooks } }).split('\n');
  assert.ok(lines.includes('Hook errors, 24 h, last 4:'), lines.join('\n'));
  assert.deepEqual(lines.filter((line) => line.startsWith('- ') && line.includes('boom')).map((line) => line.split(' ')[2].replace(/:$/, '')).sort(), ['guard-push', 'guard-task', 'guard-temp', 'other']);
});

// ---- hostile error messages ----
const NAMES = ['feature/refund-flow', 'refundflow', 'exec-task-9-c0ffee', 'Refund the invoice twice', 'vault-01'];
const HOSTILE = [
  "ENOENT: no such file or directory, open '/Users/casey/work/zeta-shop/src/refunds.ts'",
  'spawn /Users/casey/Client Work/zeta/tool ENOENT', 'open C:\\Users\\casey\\zeta\\x.txt', 'cannot stat ~/zeta/deal.txt', 'cannot read src/zeta/deal.ts now',
  `bad token=${'a1B2'.repeat(6)} given`, `sk-ant-${'zeta1'.repeat(5)}`, `opaque ${'Zeta9q'.repeat(6)} value`, 'password: zeta-pass-1',
  'Zeta Shop on caseys-laptop.local by casey', 'z\u200beta-shop \u202eplan and ca\u200bsey', 'fatal: not a valid object name feature/refund-flow', 'cannot lock ref refundflow',
  'fetch https://git.zeta.example/x?token=1 failed', 'getaddrinfo ENOTFOUND db.zeta.example', 'connect ECONNREFUSED 10.1.2.3:5432', 'connect fe80::1ff:fe23:4567:890a refused',
  'mail casey@zeta.example or @casey-zeta', 'branch fix-zeta-shop-login and casey_zeta', 'agent "Refund the "zeta" invoice" stopped', "agent 'fix casey's zeta' \"stop", 'agent \u201czeta plan\u201d and \u00abzeta\u00bb', '`zeta` unclosed `zeta',
  'Command failed: git commit -m zeta secret words', 'row exec-task-9-c0ffee is gone', 'Refund the invoice twice was not found', 'cannot open /Users/casey/zeta-shop/.monitor/state/gates/zeta-gate.json',
  `long ${'zeta/'.repeat(4000)}`, `"${'zeta '.repeat(400)}`, '\u001b[31mred\u0007 \u0000end',
  'mac 0a:1b:2c:3d:4e:5f', 'gate zeta-full-lane-7 is held', 'commit c0ffee1234567 is gone',
  `slack xoxb-1234-${'zeta1'.repeat(4)} and npm_${'zeta1'.repeat(8)}`, `jwt eyJ${'zeta1'.repeat(3)}.eyJ${'zeta2'.repeat(3)}.${'zeta3'.repeat(3)}`, 'ref refs/heads/zeta-x gone', 'ssh build.zeta.internal', 'connect [fe80::1ff:fe23]:22 refused',
];
const PRIVATE = [/zeta/i, /casey/i, /refund/i, /c0ffee/i, /a1B2/, /secret/i, /10\.1\.2\.3/, /fe80/, /https?:/, /Users/, /vault-01/, /0a:1b/, /[\p{Cc}\p{Cf}]/u];
const assertPrivate = (text, from) => { for (const line of text.split('\n')) for (const pattern of PRIVATE) assert.doesNotMatch(line, pattern, from); };

test('nothing private survives from hook errors and server errors', () => {
  const starts = ['state build failed', 'request failed', 'unhandled', 'monitor server stopped by an uncaught error: Error:', 'backlog decision edit zeta failed:', 'archive zeta failed', 'stall notice for zeta-agent not posted:', 'could not close the user-action card zeta-card', 'agent activity: cannot read', 'nobody listed this zeta line'];
  for (const message of HOSTILE) {
    const logs = { 'hooks.log': [`${minutesAgo(3)} PreToolUse: ${message}`, `${minutesAgo(2)} Zeta: ${message}`], 'server.log': starts.slice(0, 5).map((start) => `${minutesAgo(1)} ${start} ${message}`) };
    assertPrivate(textOf({ logs, names: NAMES }), message);
    assertPrivate(textOf({ logs: { 'server.log': starts.slice(5).map((start) => `${minutesAgo(1)} ${start} ${message}`) }, names: NAMES }), message);
    const offline = offlineText({ config: makeConfig(logs), processState: 'zeta', portState: 'free', names: NAMES, about: ABOUT, now: NOW, identity: IDENTITY });
    assertPrivate(offline, message);
    assert.match(offline, /^Server process: other; port: free$/m);
    for (const line of offline.split('\n')) assert.ok([...line].length < MAX_MESSAGE + 120, line);
  }
});

test('what helps to find the fault stays: our own file, the kind of error, the code around it', () => {
  const kept = [
    ["EACCES: permission denied, open '<state>/agents.json'", 'EACCES: permission denied, open <state>/agents.json'],
    ["open '<state>/task-waits.json'", 'open <state>/task-waits.json'],
    ["rename '<state>/agents.json.12.tmp' -> '<state>/agents.json'", 'rename <state>/agents.json -> <state>/agents.json'],
    ["Cannot find module '<plugin>/hooks/x.js'", 'Cannot find module <plugin>/hooks/x.js'],
    ["open '<state>/logs/TASK-1-lane.log'", 'open <state>/<path>'],
    ['rows.map is not a function', 'rows.map is not a function'], ['retry 3/4 of TASK-12', 'retry 3/4 of TASK-12'],
    ['Command failed: git -C <project>/<path> status', 'Command failed: git'], ['spawn <path> ENOENT', 'spawn <path> ENOENT'],
    ["Cannot read properties of undefined (reading 'at')", 'Cannot read properties of undefined (reading <text>)'],
  ];
  for (const [message, expected] of kept) assert.equal(strictClean(message, namesPattern(NAMES)), expected);
  assert.equal(namesPattern(['', 'abc', 'main', 'TASK-1', null]), null);
  const ms = cpuMs(() => { for (const piece of ['a.', 'a/', '"', 'a-', ':', "'x ", '<state>/']) strictClean(piece.repeat(500 / piece.length)); });
  assert.ok(ms < 500, `${ms} ms`);
});

test('server log: a time on every line, a label from the list, lines that are no error left out', () => {
  const written = [];
  const add = (text) => written.push(text);
  const target = { error: add, warn: add, log: add };
  stampErrors(target, () => minutesAgo(2));
  target.error('state build failed', 'x'); target.error(`${minutesAgo(1)} state file /x does not parse`); target.log('monitor for x on http://127.0.0.1:1'); target.warn('100%', 1);
  assert.deepEqual(written, [`${minutesAgo(2)} state build failed x`, `${minutesAgo(1)} state file /x does not parse`, `${minutesAgo(2)} monitor for x on http://127.0.0.1:1`, `${minutesAgo(2)} 100% 1`]);
  target.error(new Error('y')); target.error(`${minutesAgo(1)} monitor server stopped by an uncaught error: Error: z\n    at a (b:1:1)`);
  assert.ok(written.slice(4).join('\n').split('\n').every((line) => /^\d{4}-\d\d-\d\dT\S+Z /.test(line)), written.join('\n'));
  assert.deepEqual(written[5].split('\n').map((line) => parseLine(line)?.source), ['monitor server stopped by an uncaught error', undefined], 'a stack is one error');
  const at = minutesAgo(1);
  assert.deepEqual(parseLine(`${at} archive old checks failed boom`), { at, source: 'archive failed', event: '', message: 'boom' });
  assert.deepEqual(parseLine(`${at} something new boom`), { at, source: 'other', event: '', message: '' });
  for (const line of [`${at} closed agent rows whose transcripts ended: zeta`, `${at} 2 request line(s) in requests.jsonl were not written by this server (x)`, 'state build failed boom', '    at x (y:1:1)', `${at} monitor for x on http://127.0.0.1:1`, `${at} archive: old checks 3`]) assert.equal(parseLine(line), null);
});

test('every error line the server process writes has its label', () => {
  const lib = path.join(MONITOR_DIR, 'lib');
  // archive-feed.js to agent-stall.js run inside the server; config.js ends the process before the log matters
  const files = [path.join(MONITOR_DIR, 'server.js'), ...fs.readdirSync(lib, { recursive: true }).filter((name) => name.endsWith('.js') && name !== 'config.js').map((name) => path.join(lib, name))];
  const unlisted = [];
  let seen = 0;
  for (const file of files) {
    for (const match of fs.readFileSync(file, 'utf8').matchAll(/console\.error\((['"`])(.*?)\1[,)]/g)) {
      const line = match[2].replace(/^\$\{[^}]*\} /, '').replace(/\$\{[^}]*\}/g, '7');
      seen += 1;
      if (isError(line) && !labelOf(line)) {
        // the fixed words of the line, up to the first value or colon
        const label = line.split(/:| 7/)[0].trim();
        unlisted.push(`${path.relative(PLUGIN_DIR, file)} writes "${line}": add '${label}' to LABELS in plugin/monitor/lib/server-errors.js (to NOT_ERRORS there if it is no error)`);
      }
    }
  }
  assert.ok(seen > 35, `${seen} lines found`);
  assert.deepEqual(unlisted, [], unlisted.join('\n'));
});

test('a server started in another container is named, not printed as other', () => {
  const offline = (processState) => offlineText({ config: makeConfig({}), processState, portState: 'free', names: [], about: ABOUT, now: NOW, identity: IDENTITY });
  for (const state of ['running', 'gone', 'unknown', 'elsewhere']) assert.ok(offline(state).includes(`Server process: ${state}; port: free`), state);
});

test('Claude Code: only the version and where it runs, as the last session start noted them', () => {
  const stateDir = tmpDir('agentdesk-state-');
  const line = (version, entrypoint) => { noteClaudeCode(stateDir, { AI_AGENT: version && `claude-code_${version}_harness`, CLAUDE_CODE_ENTRYPOINT: entrypoint }); return claudeCodeLine(stateDir); };
  assert.equal(line('', 'cli'), 'Claude Code version unknown', 'an older version sets no AI_AGENT');
  assert.equal(line('2-1-355', 'cli'), 'Claude Code 2.1.355, terminal');
  assert.equal(line('2-1-355', 'claude-desktop'), 'Claude Code 2.1.355, desktop app');
  assert.equal(line('3-0-0', 'zeta'), 'Claude Code 3.0.0, other');
  assert.equal(line('zeta', 'cli'), 'Claude Code 3.0.0, other', 'what is not a version changes nothing');
  assert.equal(line('3-0-1', 'a path/with spaces'), 'Claude Code 3.0.1, other');
  assert.doesNotMatch(fs.readFileSync(path.join(stateDir, 'run', 'claude-code.json'), 'utf8'), /path/);
  fs.writeFileSync(path.join(stateDir, 'run', 'claude-code.json'), '{"version":"zeta <b>","entrypoint":"cli"}');
  assert.equal(claudeCodeLine(stateDir), 'Claude Code version unknown');
});

// ---- the server and the command ----
const runCommand = (project) => spawnSync(process.execPath, [path.join(PLUGIN_DIR, 'cli', 'agentdesk.js'), 'diagnostics'], { cwd: project.root, encoding: 'utf8', timeout: 60000, env: projectEnv(project) });

test('GET /api/diagnostics and the diagnostics command: the same text, under the rules of the other endpoints; the command works with the server down', async (t) => {
  const port = freshPort();
  const taskFile = (n, status) => `---\nid: TASK-${n}\ntitle: Refund the zeta invoice\nstatus: ${status}\ncreated_date: '2026-01-01 10:00'\nlabels: []\ndependencies: []\n---\n`;
  const project = makeProject({ withGit: true, config: { port, name: 'zeta-shop' }, files: { 'backlog/tasks/task-1 - zeta.md': taskFile(1, 'In Progress'), 'backlog/tasks/task-2 - zeta.md': taskFile(2, 'To Do') } });
  git(project.root, 'branch', 'refundflow');
  fs.mkdirSync(path.join(project.root, 'backlog/archive/tasks'), { recursive: true });
  fs.writeFileSync(path.join(project.root, 'backlog/archive/tasks/task-3 - old.md'), taskFile(3, 'Done').replace('Refund the zeta invoice', 'Quarterly numbers'));
  fs.mkdirSync(path.join(project.stateDir, 'logs'), { recursive: true });
  const at = new Date(Date.now() - 60000).toISOString();
  fs.writeFileSync(path.join(project.stateDir, 'logs', 'hooks.log'), `${at} PreToolUse: cannot lock ref refundflow in ${project.root}\n${at} Stop: cannot save Refund the zeta invoice\n${at} Stop: cannot open Quarterly numbers\n`);
  fs.writeFileSync(path.join(project.stateDir, 'logs', 'server.log'), `${at} state build failed cannot lock ref refundflow\n`);
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), '{ "zeta": broken');

  const down = runCommand(project);
  assert.equal(down.status, 0, down.stderr);
  assert.match(down.stdout, /, the server does not answer$/m);
  assert.match(down.stdout, /^Server process: gone; port: free$/m);
  assert.match(down.stdout, /^- 1m record-agent PreToolUse: cannot lock ref <name> in <project>$/m);
  assert.match(down.stdout, /^- 1m state build failed: cannot lock ref <name>$/m);
  assert.match(down.stdout, /record-agent Stop: cannot save <name>$/m, 'task titles are taken out with the server down too');
  assert.match(down.stdout, /record-agent Stop: cannot open <name>$/m, 'and those of archived tasks');
  assert.doesNotMatch(down.stdout, /zeta|refund|quarterly/i);

  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const url = `http://127.0.0.1:${port}/api/diagnostics`;
  await waitFor(async () => (await fetch(`http://127.0.0.1:${port}/api/state`).catch(() => null))?.ok, { what: 'the state', timeoutMs: 20000 });
  const { text } = await (await fetch(url)).json();
  assert.match(text, /^Tasks: todo 1, doing 1, done 0; page: /m);
  assert.match(text, /^TASK-1 doing \| needs none \| page \S+ \| next \S+ \| branch no, gate none, merged no \| agents none$/m);
  assert.match(text, /unreadable files 1$/m);
  assert.match(text, /^- \d+m record-agent PreToolUse: cannot lock ref <name> in <project>$/m);
  assert.doesNotMatch(text, /zeta|refund/i);
  assert.equal((await fetch(url, { method: 'POST' })).status, 405);
  const foreign = await new Promise((resolve, reject) => require('http').get({ host: '127.0.0.1', port, path: '/api/diagnostics', headers: { Host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject));
  assert.equal(foreign, 403);
  const up = runCommand(project);
  assert.match(up.stdout, /, server up 0m$/m);
  assert.match(up.stdout, /^TASK-1 doing/m);
  assert.match(server.errors(), /^\d{4}-\d\d-\d\dT\S+Z state file /m);
});

// ---- the page's side ----
const html = fs.readFileSync(path.join(MONITOR_DIR, 'index.html'), 'utf8');
const between = (from, to) => html.slice(html.indexOf(from), html.indexOf(to));

test('page errors: kind, function, line and column of this page only, the last five, counted', () => {
  const listeners = {};
  const written = [];
  const pageConsole = { error: (...args) => written.push(args) };
  const { notePageError, pageErrors, PageError } = vm.runInNewContext(`${between('/* page-errors:begin */', '/* page-errors:end */')}; ({ notePageError, pageErrors, PageError: Error })`, { console: pageConsole, window: { addEventListener: (name, listener) => { listeners[name] = listener; } }, location: { origin: 'http://127.0.0.1:6400' } });
  const fail = (name, stack) => ({ name, message: 'zeta secret', stack });
  const seen = () => Array.from(pageErrors, ({ kind, place, count }) => `${kind} ${place} ${count}`);
  notePageError(fail('TypeError', 'TypeError: zeta secret\n    at Object.draw (http://127.0.0.1:6400/:12:3)\n    at render (http://127.0.0.1:6400/:20:1)'));
  notePageError(fail('TypeError', 'TypeError: zeta secret\n    at Object.draw (http://127.0.0.1:6400/:12:3)'));
  assert.deepEqual(seen(), ['TypeError draw 12:3 2']);
  listeners.unhandledrejection({ reason: fail('RangeError', 'renderHealth/<@http://127.0.0.1:6400/:7:9\n@http://127.0.0.1:6400/:1:1') });
  listeners.error({ error: null, message: 'zeta secret', filename: 'http://127.0.0.1:6400/', lineno: 5, colno: 6 });
  notePageError(fail('ZetaError', 'x\n    at zetaCode (chrome-extension://zeta/a.js:1:1)\n    at http://zeta.example/x.js:3:3'));
  notePageError('zeta secret'); notePageError(undefined); notePageError(fail('Error', 'at zeta secret (http://127.0.0.1:6400/:1:2)'));
  assert.deepEqual(seen(), ['Error secret 1:2 1', 'other other 3', 'other anonymous 5:6 1', 'RangeError renderHealth 7:9 1', 'TypeError draw 12:3 2']);
  for (let i = 0; i < 9; i++) notePageError(fail('Error', `at draw (http://127.0.0.1:6400/:${i}:1)`));
  assert.equal(pageErrors.length, 5);
  assert.ok(html.indexOf('/* page-errors:begin */') < html.indexOf('/*{{MONITOR_I18N}}*/'), 'it listens before the rest of the script runs');
  // a caught drawing error reaches the list through the console
  pageConsole.error('monitor: drawing failed', new PageError('zeta secret'));
  assert.deepEqual([pageErrors.length, pageErrors[0].kind, written.length], [5, 'Error', 1]);
});

test('the window puts the page into the text: browser and version, size, theme and language, and its errors', () => {
  const page = vm.runInNewContext(`${between('/* diagnostics:begin */', '/* diagnostics:end */')}; ({ pageLine, pageErrorText, withPageLines, browserName })`);
  const chrome = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.1.2 Safari/537.36';
  const agents = [[chrome, 'Chrome 159'], [`${chrome} Edg/158.0.0.1`, 'Edge 158'], ['Mozilla/5.0 (X11; rv:140.0) Gecko/20100101 Firefox/140.0', 'Firefox 140'], ['Mozilla/5.0 (Macintosh) AppleWebKit/605.1 Version/27.1 Safari/605.1', 'Safari 27'], ['X HeadlessChrome/159.0', 'Chrome 159'], ['zeta', 'other browser']];
  for (const [userAgent, name] of agents) assert.equal(page.browserName(userAgent), name);
  const line = page.pageLine({ userAgent: chrome, width: 570, light: false, language: 'ar' });
  assert.equal(line, 'Page: Chrome 159, 570 px wide, dark, ar');
  const errors = page.pageErrorText([{ kind: 'TypeError', place: 'draw 12:3', count: 2, at: NOW - 180000 }], NOW);
  const text = page.withPageLines(textOf({ state: board(), agents: {}, plan: PLAN }), line, errors);
  assert.match(text, /^Page: Chrome 159, 570 px wide, dark, ar$/m);
  assert.match(text, /^Page errors, last 1:\n- 3m TypeError in draw 12:3 x2$/m);
  assert.doesNotMatch(text, /not included here/);
  assert.match(page.withPageLines(textOf(), line, page.pageErrorText([], NOW)), /^Page errors: none$/m);
});

test('the window: diagnostics are a switch, the text is read under «Read the full text» with Copy text inside it, and the monitor form has the box', () => {
  const drawer = between('id="report-drawer"', '<div class="help" id="help"');
  assert.match(drawer, /<button type="button" class="sw" id="report-diag" role="switch" aria-checked="true"/, 'on by default');
  assert.match(drawer, /<div class="rp-full" id="report-full" hidden>[\s\S]*?id="report-copy"[\s\S]*?<\/div>\s*<\/div>\s*<\/section>/, 'Copy text lives inside the full text');
  for (const gone of ['id="report-cancel"', 'id="diag-text"', 'id="diag-copy"', 'report.auto']) assert.ok(!drawer.includes(gone), `${gone} is gone`);
  // one solid button for each view: «Send now» on the form (the GitHub link beside it is framed, rp-alt), «Send the report» under its text (TASK-692)
  assert.equal((drawer.match(/class="rp-go"/g) || []).length, 2, 'one big button a view');
  assert.match(drawer, /id="report-foot">\s*<div class="rp-btns"><button type="button" class="rp-go" id="report-send-now">[\s\S]*?<a class="rp-go rp-alt" id="report-send"/, 'Send now beside the GitHub link');
  const form = fs.readFileSync(path.join(__dirname, '..', '.github', 'ISSUE_TEMPLATE', 'monitor_report.yml'), 'utf8');
  assert.match(form, /^labels: \[bug, from-monitor\]$/m);
  const details = form.split(/^  - type: /m).find((part) => /id: details/.test(part));
  assert.match(details, /render: text/);
  assert.doesNotMatch(details, /required: true/);
  const bugForm = fs.readFileSync(path.join(__dirname, '..', '.github', 'ISSUE_TEMPLATE', 'bug_report.yml'), 'utf8').split(/^  - type: /m).find((part) => /id: diagnostics/.test(part));
  assert.match(bugForm, /label: Diagnostics\n/, 'the long form keeps its box for reports written by hand');
});

// The window's own code, with a page made of plain objects.
const openWindow = ({ ok = true, clipOk = true, diagnostics = `${PAGE_LINE}\n${PAGE_ERRORS_LINE}`, fetch = async () => { throw new Error('no fetch in this test'); } } = {}) => {
  const elements = new Map();
  const copied = []; const toasts = []; const quieted = []; const timers = [];
  const element = () => {
    const attributes = {};
    return { value: '', dataset: { kind: 'bug' }, hidden: false, disabled: false, textContent: '', innerHTML: '', href: '', placeholder: '', setAttribute(name, value) { attributes[name] = String(value); }, getAttribute: (name) => (name in attributes ? attributes[name] : null), toggleAttribute(name, on) { if (on) attributes[name] = ''; else delete attributes[name]; }, classList: { toggle() {}, add() {}, remove() {} }, addEventListener(name, listener) { this[`on${name}`] = listener; }, focus() {} };
  };
  const $ = (id) => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); };
  const document = { documentElement: {}, querySelectorAll: () => [], addEventListener(name, listener) { if (name === 'click') this.click = listener; }, contains: () => false };
  const code = `${between('/* report:begin */', '/* report:end */')}
    ${between('/* diagnostics:begin */', '/* diagnostics:end */')}
    ${html.slice(html.indexOf('let reportOpen = false;'), html.indexOf('// The sound. It plays for two things only:'))}`;
  const PROBLEM = { key: 'k1', source: 'guard-push', event: 'PreToolUse', message: 'Cannot read <project>/<path> on branch <path>: ENOENT, token=ghp_***', count: 2, at: '2026-12-28T10:00:00Z' };
  vm.runInNewContext(code, {
    $, tx: (key) => key, txn: (key, n) => `${key}:${n}`, esc: (text) => String(text), showToast: (text, tone = 'bad') => toasts.push([text, tone]), problemWords: () => 'words',
    lastState: { about: { version: '9.9.9', system: 'macOS (Darwin 1.2), Node 24.0.0' } }, LANG: 'en', pageErrors: [], drawerId: null, schedOpen: false, setDock() {}, setGear() {},
    problemsNow: () => [PROBLEM], quietProblems: (keys) => quieted.push(...keys), getComputedStyle: () => ({ colorScheme: 'light' }), window: { innerWidth: 570 }, setTimeout: (run) => timers.push(run),
    navigator: { userAgent: 'Chrome/159.0', clipboard: { writeText: async (text) => { if (!clipOk) throw new Error('denied'); copied.push(text); } } }, document,
    // the page reads them with timedRead (a fetch with a time limit, defined with the polls, outside this slice)
    timedRead: async () => ({ ok, status: 500, json: async () => ({ text: diagnostics }) }),
    fetch, refreshActionToken: async () => false, AbortSignal: { timeout: () => null },
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const params = () => Object.fromEntries(new URL($('report-send').href).searchParams);
  const send = () => { let prevented = false; $('report-send').onclick({ preventDefault() { prevented = true; } }); while (timers.length) timers.shift()(); return prevented; };
  // the alert's Review report: the click the page listens for on the document
  const review = () => document.click({ target: { closest: (selector) => (selector === '[data-problem-act]' ? { dataset: { problemAct: 'review' } } : null) } });
  const flush = () => { while (timers.length) timers.shift()(); };
  return { $, copied, toasts, quieted, settle, params, send, review, flush, PROBLEM };
};

test('the found error opens ready: diagnostics on and in the link, a switch takes them out, a failed load leaves them out and says so', async () => {
  const w = openWindow();
  w.$('report-open').onclick();
  assert.equal(w.$('report-send').getAttribute('aria-disabled'), 'true', 'the button waits for the diagnostics');
  await w.settle();
  assert.equal(w.$('report-send').getAttribute('aria-disabled'), 'false');
  assert.equal(w.$('report-diag').getAttribute('aria-checked'), 'true');
  w.$('report-note').value = 'it broke';
  w.$('report-drawer').oninput();
  assert.equal(w.params().template, 'monitor_report.yml');
  assert.equal(w.params().what, 'it broke');
  assert.match(w.params().details, /^AgentDesk 9\.9\.9 · macOS \(Darwin 1\.2\), Node 24\.0\.0\n\nPage: Chrome 159, 570 px wide, light, en\nPage errors: none$/);
  w.$('report-diag').onclick();
  assert.equal(w.$('report-diag').getAttribute('aria-checked'), 'false');
  assert.equal(w.params().details, 'AgentDesk 9.9.9 · macOS (Darwin 1.2), Node 24.0.0', 'switched off: no diagnostics in the link');
  assert.equal(w.$('report-about').textContent, 'AgentDesk 9.9.9 · macOS · Node 24');

  const broken = openWindow({ ok: false });
  broken.$('report-open').onclick(); await broken.settle();
  assert.deepEqual([broken.$('report-diag').disabled, broken.$('report-diag').getAttribute('aria-checked'), broken.$('report-diag-sub').textContent], [true, 'false', 'report.diag.fail']);
  assert.deepEqual(broken.toasts, [], 'said in the window, not in a red line');
});

test('after the GitHub button the window asks; «I sent it» hides the alert, «I did not» goes back; success is never red', async () => {
  const w = openWindow();
  w.review(); await w.settle();
  assert.equal(w.$('report-what').value, 'Hook: guard-push (PreToolUse)\nError: Cannot read <project>/<path> on branch <path>: ENOENT, token=ghp_***\nSeen: 2 times in the last 24 hours');
  assert.equal(w.params().title, 'guard-push: Cannot read <project>/<path> on branch <path>: ENOENT', 'no token in the title');
  assert.match(w.$('report-clean').innerHTML, /^<b>report\.clean\.count:4<\/b> report\.clean\.folders:1 · report\.clean\.paths:2 · report\.clean\.keys:1$/);
  assert.equal(w.send(), false, 'the link opens');
  assert.deepEqual([w.$('report-form').hidden, w.$('report-step').hidden, w.$('report-long').hidden], [true, false, true]);
  assert.equal(w.$('report-again').href, w.$('report-send').href);
  w.$('report-sent-no').onclick();
  assert.deepEqual([w.$('report-form').hidden, w.$('report-step').hidden, w.quieted.length], [false, true, 0], '«I did not» changes nothing');
  w.send();
  w.$('report-sent-yes').onclick();
  assert.deepEqual(w.quieted, ['k1'], 'the alert of that error is hidden');
  assert.deepEqual(w.toasts, [['report.thanks', 'ok']]);
  assert.equal(w.$('report-drawer').getAttribute('aria-hidden'), 'true', 'the window closed');
  assert.deepEqual(w.copied, [], 'a report that fits leaves the clipboard alone');
});

test('the full text: marks highlighted, Copy text and «No GitHub account?» copy the whole report, an empty text is asked for', async () => {
  const w = openWindow();
  w.review(); await w.settle();
  w.$('report-more').onclick();
  assert.equal(w.$('report-full').hidden, false);
  assert.match(w.$('report-full-what').innerHTML, /Cannot read <mark>&lt;project&gt;<\/mark>\/<mark>&lt;path&gt;<\/mark>[\s\S]*token=ghp_<mark>\*\*\*<\/mark>/);
  w.$('report-copy').onclick(); w.$('report-no-account').onclick(); await w.settle();
  assert.equal(w.copied.length, 2);
  assert.match(w.copied[0], /^guard-push: Cannot read[\s\S]*Seen: 2 times[\s\S]*AgentDesk 9\.9\.9 · macOS[\s\S]*```text\nPage: Chrome 159/);
  assert.deepEqual(w.toasts, [['copy.done', 'ok'], ['report.copiedNoAccount', 'ok']]);
  w.$('report-edit').onclick();
  assert.deepEqual([w.$('report-what').hidden, w.$('report-full-what').hidden], [false, true], 'Edit text shows the box');
  w.$('report-what').value = '';
  assert.equal(w.send(), true, 'an empty text does not open GitHub');
  assert.deepEqual(w.toasts.at(-1), ['report.missing', 'info']);

  const gear = openWindow();
  gear.$('report-open').onclick(); await gear.settle();
  assert.equal(gear.send(), true, 'from the gear the one question must be answered');
  gear.$('report-note').value = 'see ~/work/shop/a.js';
  gear.$('report-drawer').oninput();
  assert.deepEqual([gear.$('report-clean-sub').hidden, gear.$('report-clean-sub').textContent], [false, 'report.clean.sub'], 'a count of masked values in typed text says the cleaning can miss something');
  gear.$('report-note').value = 'ضغطت ابدأ ولم يظهر شيء';
  gear.$('report-drawer').oninput();
  assert.equal(gear.$('report-clean-sub').hidden, true, 'nothing masked: the one line already says it');
  assert.equal(gear.send(), false);
  assert.equal(gear.params().title, 'ضغطت ابدأ ولم يظهر شيء');
  gear.$('report-sent-yes').onclick();
  assert.deepEqual([gear.quieted, gear.toasts.at(-1)], [[], ['report.thanksPlain', 'ok']]);
});

test('a report too long for the link: the diagnostics lose their last lines first; then the form opens with the title only and the report is copied', async () => {
  const many = Array.from({ length: 400 }, (_, i) => `TASK-${i} doing | needs none | page live:build/run | next none`).join('\n');
  const w = openWindow({ diagnostics: many });
  w.review(); await w.settle();
  w.send();
  assert.equal(w.$('report-long').hidden, false);
  assert.equal(w.$('report-long').textContent, 'report.step.trimmed');
  assert.ok(w.$('report-send').href.length <= 6000);
  assert.match(w.params().details, /more lines left out to fit in the link\)$/);
  await w.settle();
  assert.equal(w.copied.length, 1, 'the whole report is on the clipboard');
  assert.ok(w.copied[0].includes('TASK-399'));
  assert.deepEqual(w.toasts, [], 'said in the window, in a neutral line');
  const long = openWindow();
  long.$('report-open').onclick(); await long.settle();
  long.$('report-note').value = 'ش'.repeat(1500);
  long.send(); await long.settle();
  assert.equal(long.$('report-long').textContent, 'report.step.long');
  assert.equal(long.$('report-step-body').textContent, 'report.step.bodyLong', 'never says the report is written in the page when it is not');
  assert.equal(w.$('report-step-body').textContent, 'report.step.body', 'a trimmed report is still in the page');
  const idea = openWindow();
  idea.$('report-open').onclick(); await idea.settle();
  idea.$('report-drawer').dataset.kind = 'idea';
  idea.$('report-idea').value = 'Sort'; idea.$('report-why').value = 'ش'.repeat(1500);
  idea.send(); await idea.settle();
  assert.deepEqual([idea.$('report-long').textContent, idea.$('report-step-body').textContent], ['report.step.longIdea', 'report.step.bodyLongIdea'], 'a suggestion names the box its own form has, and is called a suggestion');
  assert.equal(idea.params().template, 'feature_request.yml');
  assert.equal(long.params().what, undefined);
  assert.ok(long.copied[0].includes('ش'.repeat(1500)));
  const refused = openWindow({ clipOk: false });
  refused.$('report-open').onclick(); await refused.settle();
  refused.$('report-note').value = 'ش'.repeat(1500);
  refused.send(); await refused.settle();
  assert.equal(refused.$('report-long').textContent, 'report.step.notCopied', 'never says copied when it was not');
  assert.equal(refused.$('report-step-body').textContent, 'report.step.bodyNotCopied', 'and never says paste it there above that line');
  const refusedIdea = openWindow({ clipOk: false });
  refusedIdea.$('report-open').onclick(); await refusedIdea.settle();
  refusedIdea.$('report-drawer').dataset.kind = 'idea';
  refusedIdea.$('report-idea').value = 'Sort'; refusedIdea.$('report-why').value = 'ش'.repeat(1500);
  refusedIdea.send(); await refusedIdea.settle();
  assert.deepEqual([refusedIdea.$('report-long').textContent, refusedIdea.$('report-step-body').textContent], ['report.step.notCopiedIdea', 'report.step.bodyNotCopiedIdea'], 'a suggestion that could not be copied is called a suggestion');
});

// ---- «Send now» (TASK-692, decision-464): the exact text first, then one click sends it with the owner's gh ----
const sendNowWindow = (answers) => {
  const posts = [];
  const w = openWindow({ fetch: async (url, options) => { posts.push([url, options]); const [status, body] = answers.shift(); return { ok: status === 200, status, json: async () => body }; } });
  return { ...w, posts };
};

test('Send now shows the exact text on its own view and posts nothing until «Send the report»; sent: the alert is quieted and the issue linked', async () => {
  const w = sendNowWindow([[200, { url: 'https://github.com/m-desouki/AgentDesk/issues/7' }]]);
  w.review(); await w.settle();
  w.$('report-note').value = 'it broke';
  w.$('report-send-now').onclick();
  assert.deepEqual([w.$('report-form').hidden, w.$('report-foot').hidden, w.$('report-now').hidden, w.$('report-now-foot').hidden], [true, true, false, false]);
  assert.equal(w.posts.length, 0, 'showing the text sends nothing');
  assert.equal(w.$('report-issue-title').textContent, 'guard-push: Cannot read <project>/<path> on branch <path>: ENOENT');
  const body = w.$('report-issue-body').innerHTML;
  assert.match(body, /^### What happened\n\nHook: guard-push \(PreToolUse\)\nError: Cannot read <mark>&lt;project&gt;<\/mark>/);
  assert.match(body, /it broke\n\n### Details from the monitor\n\n```text\nAgentDesk 9\.9\.9 · macOS \(Darwin 1\.2\), Node 24\.0\.0\n\nPage: Chrome 159/);
  assert.equal(w.$('report-now-to').textContent, 'report.now.to', 'the repository is named');
  assert.equal(w.$('report-refused').hidden, true);
  assert.equal(w.$('report-now-go').disabled, true, 'not armed yet');
  await w.$('report-now-go').onclick();
  assert.equal(w.posts.length, 0, 'a double click on Send now does not send on its second click');
  w.flush(); // REPORT_ARM_MS later
  assert.equal(w.$('report-now-go').disabled, false);
  await w.$('report-now-go').onclick();
  assert.equal(w.posts.length, 1);
  const [url, options] = w.posts[0];
  assert.equal(url, '/api/report/send');
  assert.equal(options.method, 'POST');
  assert.equal(options.headers['X-AgentDesk'], '1');
  const sent = JSON.parse(options.body);
  assert.deepEqual(Object.keys(sent).sort(), ['body', 'title'], 'only the text: never where it goes');
  assert.equal(sent.title, w.$('report-issue-title').textContent);
  assert.match(sent.body, /it broke/);
  assert.deepEqual(w.quieted, ['k1']);
  assert.deepEqual([w.$('report-now').hidden, w.$('report-done').hidden, w.$('report-done-open').href], [true, false, 'https://github.com/m-desouki/AgentDesk/issues/7']);
});

test('Send now refused: gh missing or signed out says why, offers the GitHub button and sends nothing more; Back returns to the form', async () => {
  for (const [reason, github] of [['no-gh', true], ['signed-out', true], ['failed', true], ['busy', false], ['timeout', false]]) {
    const w = sendNowWindow([[409, { reason }]]);
    w.review(); await w.settle();
    w.$('report-send-now').onclick(); w.flush();
    await w.$('report-now-go').onclick();
    assert.equal(w.$('report-refused').hidden, false, reason);
    assert.equal(w.$('report-now-github').hidden, !github, reason);
    assert.deepEqual(w.quieted, [], 'nothing quieted');
    assert.equal(w.$('report-done').hidden, true);
    w.$('report-now-github').onclick();
    assert.deepEqual([w.$('report-form').hidden, w.$('report-now').hidden], [false, true], 'back to the form, where the GitHub button is');
  }
  const offline = openWindow({ fetch: async () => { throw new Error('down'); } });
  offline.review(); await offline.settle();
  offline.$('report-send-now').onclick(); offline.flush();
  await offline.$('report-now-go').onclick();
  assert.equal(offline.$('report-refused').hidden, false);
  assert.equal(offline.$('report-now-github').hidden, true, 'the request never arrived: try again, not the other button');
  const slow = openWindow({ fetch: async () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); } });
  slow.review(); await slow.settle();
  slow.$('report-send-now').onclick(); slow.flush();
  await slow.$('report-now-go').onclick();
  assert.deepEqual([slow.$('report-refused').hidden, slow.$('report-now-github').hidden], [false, true], 'no answer in time: it may have been sent, so no second way is offered');
  offline.$('report-now-back').onclick();
  assert.deepEqual([offline.$('report-form').hidden, offline.$('report-now').hidden], [false, true]);
});

test('Send now waits for the diagnostics, asks for a missing text, and a text too long to send is refused before any post', async () => {
  const w = sendNowWindow([]);
  w.$('report-open').onclick();
  assert.equal(w.$('report-send-now').disabled, true, 'waits for the diagnostics like the GitHub button');
  await w.settle();
  assert.equal(w.$('report-send-now').disabled, false);
  w.$('report-send-now').onclick();
  assert.equal(w.$('report-now').hidden, true, 'an empty text is asked for first');
  assert.deepEqual(w.toasts.at(-1), ['report.missing', 'info']);
  w.$('report-note').value = 'ش'.repeat(20000);
  w.$('report-send-now').onclick();
  assert.equal(w.$('report-now').hidden, false);
  assert.equal(w.$('report-refused').hidden, false, 'too long: said at once');
  w.flush();
  await w.$('report-now-go').onclick();
  assert.equal(w.posts.length, 0, 'never posted');
});
