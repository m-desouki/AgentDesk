// Shared helpers for the tests: throwaway projects in the temp folder, and running the monitor scripts against them.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync, execFileSync } = require('child_process');

const MONITOR_DIR = path.join(__dirname, '..', 'plugin', 'monitor');
const PLUGIN_DIR = path.join(__dirname, '..', 'plugin');

const tmpDir = (prefix = 'agentdesk-') => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } }).trim();

// A project folder with .claude/monitor.json, in Arabic unless the config says otherwise (many tests read the Arabic lines;
// `language: undefined` leaves the key out). options.withGit: also make it a git repo with one commit.
const makeProject = ({ config = {}, withGit = false, files = {} } = {}) => {
  const root = tmpDir('agentdesk-project-');
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  const raw = { name: 'temp', port: 6599, language: 'ar', ...config };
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

// Environment for a child script: this project only, nothing inherited that could point at another one.
const projectEnv = (project, extra = {}) => {
  const env = { ...process.env, ...extra };
  delete env.MONITOR_CONFIG;
  delete env.CLAUDE_PROJECT_DIR;
  delete env.MONITOR_STATE_DIR;
  // a MAIN gate waits up to 10 minutes on a busy machine (verify.js); the tests run on one, so only a test that asks for it waits
  if (env.VERIFY_LOAD_WAIT_S === undefined) env.VERIFY_LOAD_WAIT_S = '0';
  return { ...env, ...extra };
};

const runScript = (project, script, args = [], { env = {}, cwd = project.root, input } = {}) => {
  const file = path.isAbsolute(script) ? script : path.join(MONITOR_DIR, script);
  const res = spawnSync(process.execPath, [file, ...args], { cwd, encoding: 'utf8', env: projectEnv(project, env), input, timeout: 60000 });
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
};

const startScript = (project, script, args = [], { env = {}, cwd = project.root } = {}) => {
  const child = spawn(process.execPath, [path.join(MONITOR_DIR, script), ...args], { cwd, env: projectEnv(project, env), stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = ''; let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const exited = new Promise((resolve) => child.on('close', (status, signal) => resolve({ status, signal, stdout, stderr })));
  return { child, exited, output: () => stdout, errors: () => stderr };
};

const readJson = (file, fallback = {}) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const waitFor = async (check, { timeoutMs = 10000, everyMs = 50, what = 'condition' } = {}) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(everyMs);
  }
};

// A click on a decision, user-action or suggestion card carries the card's content fingerprint, as the page sends it: taken from
// /api/state (a card that is not there gets a well-formed one that matches nothing). A body that names `fp` itself is kept as is.
const CARD_TYPES = /^(decide|note|(un)?defer_decision|user_done|delegate_step|skip_step|(un)?defer_user_action|accept_suggestion|dismiss_suggestion|(un)?defer_suggestion)$/;
const withCardFp = async (base, body) => {
  if (!body || typeof body !== 'object' || 'fp' in body || !CARD_TYPES.test(body.type)) return body;
  const state = await (await fetch(`${base}/api/state`)).json();
  const card = [...(state.decisions || []), ...(state.userActions || []), ...(state.suggestions || [])].find((c) => c.id === body.target);
  return { ...body, fp: card && card.fp ? card.fp : '0'.repeat(16) };
};

// The page's click token, as the browser holds it: the HttpOnly cookie the server sets with the page ("name=value").
const pageCookie = async (base, pathname = '/') => String((await fetch(`${base}${pathname}`, { method: 'HEAD' })).headers.get('set-cookie') || '').split(';')[0];

// A plugin root that holds only the shell filter of the Bash hooks: a call the filter lets through fails loudly, node has nothing to run.
const filterOnlyRoot = (t) => {
  const root = tmpDir('filter-only-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'hooks'));
  fs.copyFileSync(path.join(PLUGIN_DIR, 'hooks', 'on-bash.sh'), path.join(root, 'hooks', 'on-bash.sh'));
  return root;
};

module.exports = { filterOnlyRoot, MONITOR_DIR, PLUGIN_DIR, tmpDir, git, makeProject, projectEnv, runScript, startScript, readJson, sleep, waitFor, withCardFp, pageCookie };
