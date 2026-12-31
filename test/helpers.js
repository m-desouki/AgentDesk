// Shared helpers for the tests: throwaway projects in the temp folder, and running the monitor scripts against them.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync, execFileSync } = require('child_process');

const MONITOR_DIR = path.join(__dirname, '..', 'plugin', 'monitor');
const PLUGIN_DIR = path.join(__dirname, '..', 'plugin');
const CLI_FILE = path.join(PLUGIN_DIR, 'cli', 'agentdesk.js');
const { PROJECT_POINTERS } = require('../plugin/monitor/lib/env-names');

// The suite may run inside a Claude Code session, which may even be bound to a monitor: no test follows that, or writes to the account's own folder.
delete process.env.CLAUDE_CODE_SESSION_ID;
delete process.env.CLAUDE_PID;
// A sandboxed `npm test` that could not write its holder file gives its tests AGENTDESK_MACHINE_LOCK=off, and one under a gate a token:
// the tests of the lock take their own lock in their own home, so neither may reach them (TASK-453).
delete process.env.AGENTDESK_MACHINE_LOCK;
delete process.env.AGENTDESK_MACHINE_LOCK_TOKEN;
// The lane and batch of the gate this suite may run under (`merge` sets both) are not the tests' gates' own: a gate whose plugin
// still hands them on would make every TASK-n gate of a test run full (TASK-511b).
for (const name of ['AGENTDESK_GATE_LANE', 'VERIFY_LANE', 'AGENTDESK_GATE_BATCH', 'AGENTDESK_GATE_MERGE', 'AGENTDESK_GATE_NO_TALLY']) delete process.env[name];
// Inside a folder made here, so it is this process's to remove. Resolved: the code takes a relative path for none, and would use the account's own.
const homeFolder = fs.mkdtempSync(path.join(path.resolve(os.tmpdir()), 'agentdesk-home-'));
process.env.AGENTDESK_HOME = path.join(homeFolder, 'desk');
// A write into the account's own ~/.agentdesk is refused and noted here, and fails the file when it ends (support/real-home-guard.js).
const guardLog = path.join(homeFolder, 'real-home-writes.log');
process.env.AGENTDESK_GUARD_LOG = guardLog;
require('./support/real-home-guard');

// The folders this process made in the temp folder are removed when it ends: exactly these, never one found by its name. One that
// cannot be removed (a process a test started still writes there) is left. AGENTDESK_KEEP_TEST_FOLDERS=1 keeps them all.
const madeFolders = new Set([homeFolder]);
process.on('exit', () => {
  if (fs.existsSync(guardLog)) {
    process.stderr.write(fs.readFileSync(guardLog, 'utf8'));
    process.exitCode = 1;
  }
  if (process.env.AGENTDESK_KEEP_TEST_FOLDERS === '1') return;
  for (const dir of madeFolders) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* left */ }
  }
});

// No test reads this machine's git settings: GitHub's runners set `safe.directory = *` (in the system file on Linux, in the
// account's own file on macOS), and with it git refuses no folder.
process.env.GIT_CONFIG_NOSYSTEM = '1';
// Git for Windows cannot read the null device (\\.\nul) as a config file: there the global file is an empty one.
if (process.platform === 'win32') {
  process.env.GIT_CONFIG_GLOBAL = path.join(homeFolder, 'gitconfig');
  fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, '');
} else process.env.GIT_CONFIG_GLOBAL = os.devNull;

// No test reaches the real keychain or opens a window of the system (lib/console-key.js).
process.env.AGENTDESK_NO_SYSTEM_KEY = '1';

// No test's server removes old folders of credit runs from the machine's temp folder (lib/credit-leftovers.js).
process.env.AGENTDESK_KEEP_TEMP = '1';

// No test's server starts janitor runs of its own (lib/janitor-runs.js); test/janitor-runs.test.js turns them back on.
process.env.AGENTDESK_JANITOR_AUTO = 'off';

// What a test starts ends with it, also when the run is cut off: support/ends-with-tests.js. The test file itself ends when the run it is part of is gone,
// or after 30 minutes: `node --test` run directly has no limit of its own (`npm test` has one, scripts/test.js), and one test that never settles kept it for ever.
// AGENTDESK_TEST_TIMEOUT_S as there (0 = none). Counted in ticks, so a pause (the monitor's load guard) or a sleeping computer is not its time.
process.env.TEST_OWNER_PID = String(process.pid);
process.env.NODE_OPTIONS = [process.env.NODE_OPTIONS, ...['ends-with-tests.js', 'real-home-guard.js'].map((file) => `--require ${JSON.stringify(path.join(__dirname, 'support', file))}`)].filter(Boolean).join(' ');
if (process.env.NODE_TEST_CONTEXT) {
  const run = process.ppid;
  const asked = Number(process.env.AGENTDESK_TEST_TIMEOUT_S ?? 1800);
  const limit = Number.isFinite(asked) && asked >= 0 ? asked : 1800;
  let ran = 0;
  setInterval(() => {
    if (process.ppid !== run) process.exit(1);
    ran += 2;
    if (limit && ran >= limit) {
      fs.writeSync(2, `test file stopped after ${limit}s (AGENTDESK_TEST_TIMEOUT_S): ${process.argv[1]}\n`);
      process.exit(1);
    }
  }, 2000).unref();
}

const tmpDir = (prefix = 'agentdesk-') => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  // only a folder directly in the temp folder is one to remove later
  if (path.dirname(dir) === fs.realpathSync(os.tmpdir())) madeFolders.add(dir);
  return dir;
};

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } }).trim();

// `init` refuses a port that a config beside the folder names, and every test project lies in the temp folder: a test that runs
// `init` does it in a folder with no neighbours.
const aloneDir = (prefix) => { const dir = path.join(tmpDir(prefix), 'project'); fs.mkdirSync(dir); return dir; };

// A project's folder lies in a folder of its own: what a test or a script puts beside it (a worktree, a clone) is removed with it.
const projectDir = () => fs.mkdtempSync(path.join(tmpDir('agentdesk-project-'), 'agentdesk-project-'));

// A port below the range the system hands out by itself (20000-30000), so no other connection takes it between the look here and
// its use: nothing listens on it now, and this process is never given it again. A child looks, because listening is asynchronous.
const handedOut = new Set();
const freshPort = () => {
  const script = "const net = require('net'); const look = () => { const port = 20000 + Math.floor(Math.random() * 10000); const s = net.createServer(); s.on('error', look); s.listen(port, '127.0.0.1', () => s.close(() => console.log(port))); }; look();";
  let port;
  do { port = Number(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 20000 })); } while (handedOut.has(port));
  handedOut.add(port);
  return port;
};

// The port for "no server here": one per test file, for a test that starts nothing on it. A server takes a freshPort().
let unusedPort = 0;
const quietPort = () => { unusedPort ||= freshPort(); return unusedPort; };

// A project folder with .claude/monitor.json, in Arabic unless the config says otherwise (many tests read the Arabic lines;
// `language: undefined` leaves the key out). options.withGit: also make it a git repo with one commit.
const makeProject = ({ config = {}, withGit = false, files = {}, alone = false } = {}) => {
  const root = alone ? aloneDir('agentdesk-project-') : projectDir();
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  const raw = { name: 'temp', port: config.port || quietPort(), language: 'ar', ...config };
  fs.writeFileSync(path.join(root, '.claude', 'monitor.json'), `${JSON.stringify(raw, null, 2)}\n`);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  if (withGit) {
    git(root, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(root, '.gitignore'), '.monitor/\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'first');
  }
  return { root, configFile: path.join(root, '.claude', 'monitor.json'), stateDir: path.join(root, raw.stateDir || path.join('.monitor', 'state')) };
};

// The same, for a project whose monitor was started once (its server left action-token): the session guard is silent before that.
// Its tests write English last messages in an Arabic project: the reply-language check (lib/reply-language.js) is off unless the
// config turns it on (test/reply-language.test.js).
const makeStartedProject = (options = {}) => {
  const project = makeProject({ ...options, config: { replyLanguage: false, ...options.config } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'action-token'), 'x\n', { mode: 0o600 });
  return project;
};

// A test that fails before it stops what it started (a server that did not answer in time) would leave the file waiting on it
// for ever: whatever still runs once the file's tests are over is ended, and the failure is reported.
const running = new Set();
// What startScript started, kept after it ended until its test is over: a server that could not boot has exited by the time the wait
// for it gives up, and its own words are what tells why. One the test stopped itself says nothing about a later wait.
const started = new Set();
const startedErrors = () => [...started].filter(({ child }) => !child.killed || running.has(child)).map(({ child, name, errors }) => {
  const ended = child.exitCode ? ` exited ${child.exitCode}` : '';
  return errors() || ended ? `\n${name}${ended}: ${errors().slice(-2000)}` : '';
}).join('');
require('node:test').afterEach(() => { for (const entry of started) if (!running.has(entry.child)) started.delete(entry); });
require('node:test').after(() => { for (const child of running) child.kill('SIGKILL'); });

// wait-for-flag.js, a gate command that stays until `.monitor/go` appears in its checkout. It ends with an error once the test
// file that wrote it is gone. A test names each checkout it runs it in with endsWithTest: the flag is written there when the test
// ends, passed or failed, so no gate stays behind. (Killing verify.js with SIGKILL would leave the command running.)
const FLAG_GATE = `const fs = require('fs'); setInterval(() => { process.kill(${process.pid}, 0); if (fs.existsSync('.monitor/go')) process.exit(0); }, 30);\n`;
const flagDirs = new Set();
const endsWithTest = (dir) => { flagDirs.add(dir); return dir; };
require('node:test').afterEach(() => {
  for (const dir of flagDirs) {
    fs.mkdirSync(path.join(dir, '.monitor'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.monitor', 'go'), '');
  }
  flagDirs.clear();
});

// Environment for a child script: this project only, nothing inherited that could point at another one.
const projectEnv = (project, extra = {}) => {
  const env = { ...process.env, ...extra };
  // every name that points at a project or a state folder (AGENTDESK_CONFIG, MONITOR_CONFIG, CLAUDE_PROJECT_DIR, MONITOR_STATE_DIR, ...):
  // the script finds `project` from its folder; `extra` gives one back when the test means it
  for (const name of PROJECT_POINTERS) delete env[name];
  delete env.AGENTDESK_MACHINE_LOCK; // given back below when the test asks for it
  delete env.AGENTDESK_MACHINE_LOCK_TOKEN;
  // a MAIN gate waits up to 10 minutes on a busy machine (verify.js); the tests run on one, so only a test that asks for it waits
  if (env.VERIFY_LOAD_WAIT_S === undefined) env.VERIFY_LOAD_WAIT_S = '0';
  return { ...env, ...extra, ...(extra.NODE_OPTIONS && { NODE_OPTIONS: `${process.env.NODE_OPTIONS} ${extra.NODE_OPTIONS}` }) };
};

// The tests that need the backlog command are skipped without it. A run that installed it sets REQUIRE_BACKLOG_CLI=1,
// so that there they fail instead.
const needsBacklogCli = () => {
  const skip = !process.env.REQUIRE_BACKLOG_CLI && spawnSync('backlog', ['--version']).status !== 0;
  return { skip: skip ? 'the backlog CLI is not installed' : false };
};

const runScript = (project, script, args = [], { env = {}, cwd = project.root, input } = {}) => {
  const file = path.isAbsolute(script) ? script : path.join(MONITOR_DIR, script);
  const res = spawnSync(process.execPath, [file, ...args], { cwd, encoding: 'utf8', env: projectEnv(project, env), input, timeout: 60000 });
  return { status: res.status, signal: res.signal, stdout: res.stdout || '', stderr: res.stderr || '' };
};

const startScript = (project, script, args = [], { env = {}, cwd = project.root, input } = {}) => {
  const file = path.isAbsolute(script) ? script : path.join(MONITOR_DIR, script);
  const child = spawn(process.execPath, [file, ...args], { cwd, env: projectEnv(project, env), stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
  if (input !== undefined) child.stdin.end(input);
  let stdout = ''; let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const exited = new Promise((resolve) => child.on('close', (status, signal) => resolve({ status, signal, stdout, stderr })));
  running.add(child);
  started.add({ child, name: path.basename(file), errors: () => stderr });
  exited.then(() => running.delete(child));
  return { child, exited, output: () => stdout, errors: () => stderr };
};

const readJson = (file, fallback = {}) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// progress(): for work that is many programs one after the other, so that no one number is right for all of it on a loaded machine. The time
// is then counted from the last change of what it gives, and ten times over is the most in all: work that goes round for ever still fails.
// retryThrows: a check that throws counts as "not yet" (a page between two loads has no document); the timeout tells what it threw last.
const waitFor = async (check, { timeoutMs = 10000, everyMs = 50, what = 'condition', progress, retryThrows = false } = {}) => {
  const end = Date.now() + timeoutMs * 10;
  let deadline = Date.now() + timeoutMs; let seen;
  for (;;) {
    let value, thrown;
    try { value = await check(); } catch (error) { if (!retryThrows) throw error; thrown = error; }
    if (value) return value;
    if (progress) {
      const now = progress();
      if (now !== seen) { seen = now; deadline = Math.min(end, Date.now() + timeoutMs); }
    }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}${thrown ? `: ${thrown.message}` : ''}${startedErrors()}`);
    await sleep(everyMs);
  }
};

// The processor time `work` took, in ms, with the node programs it ran to their end. For a test that says something does not get slow with
// the size of its input: the time on the clock counts the wait for a free processor too, so on a loaded machine it says nothing about that.
const cpuMs = (work) => {
  const notes = path.join(tmpDir('agentdesk-cpu-'), 'notes');
  process.env.TEST_CPU_FILE = notes;
  const before = process.cpuUsage();
  try { work(); } finally { delete process.env.TEST_CPU_FILE; }
  const { user, system } = process.cpuUsage(before);
  const children = fs.existsSync(notes) ? fs.readFileSync(notes, 'utf8').trim().split('\n').map(Number) : [];
  fs.rmSync(path.dirname(notes), { recursive: true, force: true });
  return children.reduce((sum, time) => sum + time, user + system) / 1000;
};

// A click on a decision, user-action or suggestion card carries the card's content fingerprint, as the page sends it: taken from
// /api/state (a card that is not there gets a well-formed one that matches nothing). A body that names `fp` itself is kept as is.
const CARD_TYPES = /^(decide|note|(un)?defer_decision|user_done|delegate_step|skip_step|(un)?defer_user_action|accept_suggestion|suggestion_to_decision|dismiss_suggestion|(un)?defer_suggestion)$/;
const withCardFp = async (base, body) => {
  if (!body || typeof body !== 'object' || 'fp' in body || !CARD_TYPES.test(body.type)) return body;
  const state = await (await fetch(`${base}/api/state`)).json();
  const card = [...(state.decisions || []), ...(state.userActions || []), ...(state.suggestions || [])].find((c) => c.id === body.target);
  return { ...body, fp: card && card.fp ? card.fp : '0'.repeat(16) };
};

// The page's click token, as the browser holds it: the HttpOnly cookie the server sets with the page ("name=value").
const pageCookie = async (base, pathname = '/') => (await fetch(`${base}${pathname}`, { method: 'HEAD' })).headers.getSetCookie().map((cookie) => cookie.split(';')[0]).join('; ');

// A plugin root that holds only the shell filter of the Bash hooks: a call the filter lets through fails loudly, node has nothing to run.
const filterOnlyRoot = (t) => {
  const root = tmpDir('filter-only-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'hooks'));
  fs.copyFileSync(path.join(PLUGIN_DIR, 'hooks', 'on-bash.sh'), path.join(root, 'hooks', 'on-bash.sh'));
  return root;
};

// git 2.41 and later can read the attributes from the commit. With an older one the folder of a run on Console credit is not asked about
// (lib/credit-folder.js): its state is "not known" and it is kept. The tests of that folder check this there instead.
const readsAttrSource = spawnSync('git', ['--attr-source=HEAD', 'version']).status === 0;

// The coordinator's role lines come first in what a prompt and a session start add (lib/coordinator-role.js). The tests of the other
// notes read the text without them: '' when nothing else came, and the parsed output null.
const { roleText } = require('../plugin/monitor/lib/coordinator-role');
const { SNAPSHOT_HEAD } = require('../plugin/monitor/lib/state-claims');
// The role lines, and the reply-language line under them (lib/reply-language.js), when they are there; then the record's
// paragraph, which has its own tests.
const withoutRole = (text) => {
  const role = roleText();
  if (typeof text !== 'string' || !text.startsWith(role)) return text;
  const rest = text.slice(role.length).replace(/^\nAgentDesk reply language:[^\n]*/, '').replace(/^\n\n/, '');
  return rest.startsWith(SNAPSHOT_HEAD) ? rest.replace(/^.*(?:\n\n|$)/, '') : rest;
};
const outputWithoutRole = (output) => {
  const context = output && output.hookSpecificOutput && output.hookSpecificOutput.additionalContext;
  if (typeof context !== 'string' || !context.startsWith(roleText())) return output;
  const rest = withoutRole(context);
  return rest ? { ...output, hookSpecificOutput: { ...output.hookSpecificOutput, additionalContext: rest } } : null;
};

module.exports = { FLAG_GATE, endsWithTest, withoutRole, outputWithoutRole, readsAttrSource, needsBacklogCli, aloneDir, CLI_FILE, filterOnlyRoot, MONITOR_DIR, PLUGIN_DIR, tmpDir, git, makeProject, makeStartedProject, freshPort, quietPort, projectEnv, runScript, startScript, readJson, sleep, waitFor, cpuMs, withCardFp, pageCookie };
