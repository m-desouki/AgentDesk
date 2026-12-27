// The part of the demo (scripts/make-demo.js) that only a running server can show. Load it before the server:
//   node --require ./scripts/demo-live.js plugin/monitor/server.js
// It reads <state>/demo.json, which only make-demo.js writes, and does nothing without it. Work on Console credit is a stand-in that
// only reads that file: no key, no account, no claude program, nothing of ~/.agentdesk/credit. The role line is written once the server
// has its token, and the two demo gates get their id locks, held by this process. The system line of the report window and the
// connection are made up, so that a picture of the demo names no real computer and needs no network.
const fs = require('fs');
const path = require('path');

const configFile = process.env.AGENTDESK_CONFIG || '';
const stateDir = configFile && path.join(path.dirname(path.dirname(path.resolve(configFile))), '.monitor', 'state');
let demo = null;
try { demo = JSON.parse(fs.readFileSync(path.join(stateDir, 'demo.json'), 'utf8')); } catch { /* not a demo project */ }

if (demo) {
  const lib = path.join(__dirname, '..', 'plugin', 'monitor', 'lib');
  // read once by the server as it starts, so it is replaced here, before the server is loaded
  const report = require(path.join(lib, 'problem-report.js'));
  const { aboutThisInstall } = report;
  report.aboutThisInstall = () => ({ ...aboutThisInstall(), system: 'macOS (Darwin 25.0.0), Node 22.0.0' });
  // no ping goes out: the connection chip reads the same on every computer, with or without a network
  const net = require(path.join(lib, 'net-ping.js'));
  net.createNetProbe = () => ({ start: () => {}, stop: () => {}, tick: async () => false, snapshot: () => net.fakeSnapshot('{"ms":18}') });
  const { runs, ...sums } = demo.credit;
  const running = runs.filter((run) => run.phase === 'working').map((run) => ({ task: run.task, step: run.step, model: run.stepModel }));
  require(path.join(lib, 'credit-client.js')).createCredit = () => ({
    state: async () => ({ ...sums, runs: runs.map((run) => ({ ...run })) }),
    handle: async () => [403, { error: 'refused' }],
    beside: () => ({ isOn: true, stop: '', isHeld: false, atOnce: sums.atOnce, next: [], yours: [], unlabelled: 0, running, service: null, tooDear: [], wrongLabel: [], share: null, left: [], reviewsFile: path.join(stateDir, 'reviews.jsonl') }),
    results: () => runs.filter((run) => run.phase === 'ended').map((run) => ({ ...run, closedAt: '' })),
    look: async () => {}, begin: () => {}, announce: async () => ({ isKept: false }), close: () => {},
  });
  setTimeout(() => {
    const gateLock = require(path.join(lib, 'gate-lock.js'));
    for (const task of ['TASK-48', 'TASK-49']) gateLock.acquire(`id-${task}`, { dir: path.join(stateDir, 'locks'), info: { task } });
    const epoch = require(path.join(lib, 'role-line.js')).epochOf(stateDir);
    fs.writeFileSync(path.join(stateDir, 'role-line.json'), JSON.stringify({ epoch, current: 'demo', sessions: { demo: { at: new Date().toISOString(), ...demo.roleLine } } }));
  }, 1500).unref();
  // the running gate stays a young one, or the page would soon say that it is far over its usual time
  setInterval(() => {
    const file = path.join(stateDir, 'checks.json');
    const checks = JSON.parse(fs.readFileSync(file, 'utf8'));
    checks['TASK-48'].startedAt = new Date(Date.now() - 12 * 1000).toISOString();
    fs.writeFileSync(file, JSON.stringify(checks));
    fs.utimesSync(path.join(stateDir, 'logs', 'TASK-48.log'), new Date(), new Date()); // its log goes with this run
  }, 15 * 1000).unref();
}
