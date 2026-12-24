// One task on the owner's Console credit: a separate `claude -p` process that is paid with their Console key, in a git worktree of its own.
// This file knows nothing of clicks, caps per month or where the key is kept: lib/credit-service.js asks first, then calls it.
//
// INTERFACE
//   MODELS                   { opus, sonnet } -> the model id
//   RUN_CAPS                 what one run may cost, in dollars: [0.5, 1, 2]
//   LIMITS                   { minutes, turns, maxOutput, contextTokens, tools }: the page shows them before the click
//   reserveFor(model, cap)   the most a run with this cap can cost: claude looks at the cap after each answer, so the last one can pass it
//   startRun({ claude (its real path, from lib/find-claude.js), key, model, capUsd, prompt, repo, worktreesDir, base, task, id, extraEnv, onEvent }) ->
//     { pid (undefined until it started), worktree, branch, base, stop(reason), kill(), done: Promise<result> }     throws RunError
//     'no-worktree' before anything is spent
//   unlockWorktree(repo, dir)  for a run that a server left behind: its worktree is an ordinary one again
//   result   { outcome, model, spentUsd, basis, reportedUsd, answers, seconds, changed: [file], paths, worktree, branch, base, message }
//     paths    the files as they are named, for git alone: `changed` is cleaned for the page. null when git was not asked
//     outcome  'done' | 'cap' | 'turns' | 'timeout' | 'owner' (they stopped it) | 'server' (the monitor stopped) | 'bad-key' | 'org-key' (it is for no single workspace) | 'no-credit' |
//              'console-limit' | 'wrong-payer' | 'tampered' | 'off-limits' | 'unwatched' |
//              'no-key-given' (claude could not get the key from us) | 'no-start' | 'no-result' | 'error'
//     message  claude's last words, or its error: cleaned of the key and of anything shaped like one, at most 2000 characters
//
// WHERE THE KEY GOES
//   From this server's memory to that one claude, which asks for it with its apiKeyHelper (lib/key-channel.js) when it gets the task, and
//   again when Console refuses the key. It is in no environment, on no command line, in no file and not in what comes back. The server
//   hands it only to a process below the claude it started, as long as the run lasts. A claude that cannot get it ends as 'no-key-given';
//   there is no second way. It stays in claude's memory. When claude gets an answer without having asked us,
//   somebody else pays (settings managed by an administrator come before ours), so it is ended.
//
// WHAT ENDS IT
//   Itself, its own cap and turns, a stop, the time limit here, and lib/credit-watch.sh: a small process beside it that ends it when this
//   server is gone, killed too, or when the time is up. claude is started only after that one answers, and gets the task only after
//   that one knows it. If the watcher ends first, the run is ended. Who ends both with force at the same moment leaves the run to its
//   cap and turns.
//
// WHAT THE RUN MAY DO
//   Read, search, edit and create files in its worktree, not through a link that leads out of it. No commands, no web, no MCP servers,
//   no agents. --restricted keeps the project's settings, hooks and CLAUDE.md out; only settings managed by an administrator still count.
//   (--bare would do that too, but it takes the tools for searching and creating files away.) So the run cannot start the project's
//   tests: nobody has run them when it ends.
//   Its environment and its home folder are made for the run and thrown away; the owner's settings and sign-in are not there. Its work
//   stays uncommitted in the worktree, for a review like any agent's. A run that changed nothing leaves no worktree.
//   'off-limits': it changed settings, hooks, instructions for agents or a place for keys (OFF_LIMITS). None of that has taken effect, but somebody has to see it
//   before they open the folder, so the run counts as failed.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { LIST_PRICES_PER_MTOK, baseModelId } = require('./prices');
const { redact } = require('./redact');
const { openKeyChannel } = require('./key-channel');

const MODELS = { opus: 'claude-opus-5-6', sonnet: 'claude-sonnet-5-6' };
const RUN_CAPS = [0.5, 1, 2];
const TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep'];
const LIMITS = Object.freeze({ minutes: 30, turns: 60, maxOutput: 8000, contextTokens: 200000, tools: TOOLS });
// What starts by itself when somebody opens the folder or pushes it, and where keys are kept.
// The instructions for an agent (CLAUDE.md, AGENTS.md) are among them: the next session in the folder would follow them.
const OFF_LIMITS = new RegExp(`(?:^|/)(?:${[
  '\\.(?:claude|github|gitlab|husky|githooks|circleci|vscode|idea|devcontainer|cursor|zed)(?:/|$)',
  '(?:claude|claude\\.local|agents)\\.md$', '\\.cursorrules$', '\\.(?:mcp\\.json|npmrc|envrc|gitmodules|gitattributes)$', '\\.env(?:\\.[^/]*)?$',
  '\\.pre-commit-config\\.ya?ml$', '\\.?lefthook(?:-local)?\\.(?:ya?ml|toml|json)$', '\\.(?:lintstagedrc|huskyrc)(?:\\.[^/]*)?$',
  '\\.(?:gitlab-ci|travis)\\.ya?ml$', 'jenkinsfile$', '(?:azure|bitbucket)-pipelines\\.ya?ml$',
].join('|')})`, 'i');
const HARD_STOP_MS = 5000;
const WATCH_ANSWER_MS = 10000;
const WATCH_EXTRA_S = 15; // the watcher comes after our own limit, which lets claude report what it cost
const MAX_LINE = 8 * 1024 * 1024;

class RunError extends Error {
  constructor(code) { super(`credit run: ${code}`); this.code = code; }
}

const costOf = (model, { input = 0, cacheWrite = 0, cacheRead = 0, output = 0 }) => {
  const price = LIST_PRICES_PER_MTOK[baseModelId(model)];
  return price ? (input * price.input + cacheWrite * price.cacheWrite + cacheRead * price.cacheRead + output * price.output) / 1e6 : 0;
};
const worstAnswer = (model) => costOf(MODELS[model], { cacheWrite: LIMITS.contextTokens, output: LIMITS.maxOutput });
const reserveFor = (model, capUsd) => Math.ceil((capUsd + worstAnswer(model)) * 100) / 100;

// Built from nothing: of the server's own environment only what networkEnv() in lib/find-claude.js lets through arrives, as `extra`. So
// no variable can send the key to another address.
const childEnv = (scratch, extra = {}) => ({
  PATH: `${path.join(scratch, 'bin')}:/usr/bin:/bin`,
  HOME: path.join(scratch, 'home'),
  CLAUDE_CONFIG_DIR: path.join(scratch, 'config'),
  TMPDIR: path.join(scratch, 'tmp'),
  LANG: 'en_US.UTF-8',
  GIT_SSH_COMMAND: '/usr/bin/false',
  GIT_TERMINAL_PROMPT: '0',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  CLAUDE_CODE_DISABLE_1M_CONTEXT: '1', // the reservation counts on a context of 200,000 tokens
  CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1',
  CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(LIMITS.maxOutput),
  CLAUDE_CODE_MAX_RETRIES: '2',
  CLAUDE_CODE_API_KEY_HELPER_TTL_MS: String(2 * LIMITS.minutes * 60000), // longer than a run: it asks for the key once
  ...extra,
});
const makeScratch = () => {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'agentdesk-credit-'));
  for (const name of ['bin', 'home', 'config', 'tmp']) fs.mkdirSync(path.join(scratch, name), { mode: 0o700 });
  // claude looks for a saved sign-in by these names. With a home of its own it must find none, and open no window of the system
  for (const [name, code] of [['security', 44], ['osascript', 1], ['secret-tool', 1]]) fs.writeFileSync(path.join(scratch, 'bin', name), `#!/bin/sh\nexit ${code}\n`, { mode: 0o700 });
  fs.symlinkSync(process.execPath, path.join(scratch, 'bin', 'node')); // claude from npm is a script for node
  return scratch;
};
const removeScratch = (scratch) => {
  if (!path.basename(scratch).startsWith('agentdesk-credit-')) return;
  try { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* it holds no key; the system's temp folder is cleaned */ }
};

// The prompt goes in on stdin: a command line can be read by every user of the machine.
const claudeArgs = (model, capUsd, keyCommand) => ['-p', '--restricted', '--strict-mcp-config', '--no-session-persistence', '--settings', JSON.stringify({ apiKeyHelper: keyCommand }),
  '--tools', TOOLS.join(','), '--allowedTools', TOOLS.join(','), '--permission-mode', 'dontAsk', '--model', MODELS[model], '--effort', 'medium',
  '--max-turns', String(LIMITS.turns), '--max-budget-usd', String(capUsd), '--output-format', 'stream-json', '--verbose'];

// No hook and no file watcher of the repository runs, and no GIT_* variable points it elsewhere.
const git = (cwd, args) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], { cwd, env: { ...env, GIT_TERMINAL_PROMPT: '0' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, maxBuffer: 32 * 1024 * 1024 });
};
const makeWorktree = ({ repo, worktreesDir, base, task, id }) => {
  const worktree = path.join(worktreesDir, `credit-${task}-${id}`);
  const branch = `credit/${task.toLowerCase()}-${id}`;
  try {
    fs.mkdirSync(worktreesDir, { recursive: true });
    const commit = git(repo, ['rev-parse', '--verify', '--end-of-options', `${base || 'HEAD'}^{commit}`]).trim();
    // locked: the janitor and `git worktree prune` leave it alone while the run is on
    git(repo, ['worktree', 'add', '-q', '--lock', '--reason', 'a task on Console credit runs here', '-b', branch, '--', worktree, commit]);
    return { worktree: fs.realpathSync(worktree), branch, commit, pointer: fs.readFileSync(path.join(worktree, '.git'), 'utf8') };
  } catch { throw new RunError('no-worktree'); }
};
// The worktree's .git is a file that says where the repository is. git is not started there when the run changed it: it would obey
// the settings of whatever the file names now.
const isIntact = ({ worktree, pointer }) => {
  try { const file = path.join(worktree, '.git'); return fs.lstatSync(file).isFile() && fs.readFileSync(file, 'utf8') === pointer; } catch { return false; }
};
const changedFiles = (worktree) => {
  // the ignored ones too: the worktree was new, so the run made them, and nobody would see them in a review
  const parts = git(worktree, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=traditional', '--no-renames']).split('\0').filter(Boolean);
  return parts.map((part) => part.slice(3));
};
const unlockWorktree = (repo, worktree) => { git(repo, ['worktree', 'unlock', '--', worktree]); };
const leaveWorktree = (repo, tree, changed) => {
  try {
    unlockWorktree(repo, tree.worktree);
    if (changed.length) return true;
    git(repo, ['worktree', 'remove', '--', tree.worktree]); // never forced: it refuses when something is there after all
    git(repo, ['branch', '-d', '--', tree.branch]);
    return false;
  } catch { return fs.existsSync(tree.worktree); }
};

// `redact` masks what is shaped like a key; the key itself goes first, in case it is cut or joined to other text.
const clean = (text, key) => redact(String(text ?? '').split(key).join('***')).replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, ' ');

const outcomeOf = ({ stopped, isStarted, result }) => {
  if (stopped) return stopped;
  if (!isStarted) return 'no-start';
  if (!result) return 'no-result';
  if (result.subtype === 'error_max_budget_usd') return 'cap';
  if (result.subtype === 'error_max_turns') return 'turns';
  if (!result.is_error) return 'done';
  const text = String(result.result || '');
  if (/apiKeyHelper/.test(text)) return 'no-key-given'; // before the status: claude asks Console without a key then, and is refused
  if (result.api_error_status === 401 || /invalid.{0,3}api.key|authentication/i.test(text)) return 'bad-key';
  if (/not scoped to a workspace/i.test(text)) return 'org-key'; // the API then wants a header that names one, and we send none
  if (/credit balance/i.test(text)) return 'no-credit';
  return /usage limits|spend limit/i.test(text) ? 'console-limit' : 'error';
};
// An answer that was cut off is billed, but claude's sum does not have it: such a run counts one whole answer more.
const spentOf = ({ result, seen, stopped, isStarted }, model, capUsd) => {
  const arrived = [...seen.values()].reduce((sum, usage) => sum + costOf(MODELS[model], { input: usage.input_tokens, cacheWrite: usage.cache_creation_input_tokens, cacheRead: usage.cache_read_input_tokens, output: usage.output_tokens }), 0);
  const reported = result && Number.isFinite(result.total_cost_usd) && result.total_cost_usd >= 0 ? result.total_cost_usd : null;
  const known = Math.max(arrived, reported ?? 0);
  if (!isStarted) return { spentUsd: 0, basis: 'reported', reportedUsd: null };
  if (reported !== null && !stopped) return { spentUsd: known, basis: 'reported', reportedUsd: reported };
  return { spentUsd: Math.max(known, Math.min(reserveFor(model, capUsd), known + worstAnswer(model))), basis: 'highest', reportedUsd: reported };
};

// { ready, watch(pid), release(), onGone }. `ready` and `watch` give false when it does not answer.
const startWatcher = (seconds) => {
  const child = spawn('/bin/sh', [path.join(__dirname, 'credit-watch.sh'), String(seconds)], { cwd: '/', env: { PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'ignore'], detached: true });
  const heard = { text: '', isGone: false, wake: () => {} };
  const watcher = { onGone: () => {} };
  // its timer is a process of its own, and must not outlive it
  const endGroup = () => { if (child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* nothing is left of it */ } } };
  const gone = () => { if (heard.isGone) return; heard.isGone = true; endGroup(); heard.wake(); watcher.onGone(); };
  child.stdout.setEncoding('utf8').on('data', (chunk) => { heard.text += chunk; heard.wake(); });
  child.stdin.on('error', gone);
  child.on('error', gone).on('exit', gone);
  const hear = (word) => new Promise((resolve) => { setTimeout(resolve, WATCH_ANSWER_MS, false).unref(); heard.wake = () => { if (heard.isGone) resolve(false); else if (heard.text.includes(`${word}\n`)) resolve(true); }; heard.wake(); });
  return Object.assign(watcher, {
    ready: hear('ready'),
    watch: (pid) => { child.stdin.write(`${pid}\n`); return hear('watching'); },
    release: () => { watcher.onGone = () => {}; child.stdin.end('done\n'); },
  });
};

const startRun = ({ claude, key, model, capUsd, prompt, repo, worktreesDir, base, task, id, extraEnv, onEvent = () => {} }) => {
  const tree = makeWorktree({ repo, worktreesDir, base, task, id });
  const scratch = makeScratch();
  const watcher = startWatcher(LIMITS.minutes * 60 + WATCH_EXTRA_S);
  const run = { result: null, stopped: '', seen: new Map(), isStarted: false };
  const started = Date.now();
  let child = null;
  let channel = null;
  let isOver = false;
  const signal = (name) => { if (child?.pid && !isOver) { try { process.kill(-child.pid, name); } catch { /* already gone */ } } };
  let hardStop = null;
  const kill = () => { run.stopped = run.stopped || 'error'; channel?.close(); signal('SIGKILL'); }; // one that has not started will not start
  const stop = (reason) => {
    if (run.stopped) { kill(); return; }
    run.stopped = reason;
    channel?.close();
    signal('SIGINT'); // claude ends its answer and still reports what it cost
    hardStop = setTimeout(kill, HARD_STOP_MS);
  };
  const timer = setTimeout(() => stop('timeout'), LIMITS.minutes * 60000);

  const onLine = (line) => {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (!event || typeof event !== 'object') return;
    // anything but the key we handed over would mean that somebody else pays
    if (event.type === 'system' && event.subtype === 'init' && event.apiKeySource !== 'apiKeyHelper') { stop('wrong-payer'); kill(); }
    // what claude says itself, such as an error, is no answer of the model
    if (event.type === 'assistant' && event.message?.model !== '<synthetic>' && !channel.given()) { stop('wrong-payer'); kill(); }
    if (event.type === 'assistant' && event.message?.usage) { run.seen.set(event.message.id, event.message.usage); onEvent({ answers: run.seen.size }); }
    if (event.type === 'result') run.result = event;
  };
  let rest = '';
  let complaint = '';
  const listen = () => {
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      if (rest.length > MAX_LINE) rest = '';
      lines.forEach(onLine);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { complaint = (complaint + chunk).slice(-20000); });
    child.stdin.on('error', () => {}); // it ended before it read the prompt
  };

  const done = new Promise((resolve) => {
    let isFinished = false;
    const finish = () => {
      if (isFinished) return;
      isFinished = true;
      clearTimeout(timer);
      clearTimeout(hardStop);
      signal('SIGKILL'); // what it may have left behind in its group
      isOver = true;
      channel?.close();
      watcher.release();
      if (rest) onLine(rest);
      removeScratch(scratch);
      let changed = [];
      let isTampered = !isIntact(tree);
      if (!isTampered) { try { changed = changedFiles(tree.worktree); } catch { isTampered = true; } }
      const isKept = isTampered || leaveWorktree(repo, tree, changed);
      const ended = outcomeOf(run);
      const isOffLimits = changed.some((file) => OFF_LIMITS.test(file)) && !['bad-key', 'org-key', 'no-credit', 'console-limit', 'wrong-payer'].includes(ended);
      const outcome = isTampered ? 'tampered' : isOffLimits ? 'off-limits' : ended;
      const words = run.result ? run.result.result || (Array.isArray(run.result.errors) ? run.result.errors.join(' ') : '') : outcome === 'no-result' ? complaint : '';
      resolve({
        outcome, model: MODELS[model], ...spentOf(run, model, capUsd), answers: run.seen.size, seconds: Math.round((Date.now() - started) / 1000),
        changed: changed.map((file) => clean(file, key)), worktree: isKept ? tree.worktree : '', branch: isKept ? tree.branch : '', base: tree.commit,
        message: clean(words, key).trim().slice(0, 2000), paths: isTampered ? null : changed,
      });
    };
    const begin = async () => {
      if (!await watcher.ready || run.stopped) { finish(); return; }
      channel = await openKeyChannel(key);
      if (run.stopped) { finish(); return; }
      // a process group of its own, so that a stop also ends what claude started
      child = spawn(claude, claudeArgs(model, capUsd, channel.command), { cwd: tree.worktree, env: childEnv(scratch, extraEnv), stdio: ['pipe', 'pipe', 'pipe'], detached: true });
      child.on('error', finish);
      child.on('exit', () => channel.close()); // its number may be another program's from here on
      child.on('close', finish);
      listen();
      if (!child.pid) return;
      channel.allow(child.pid);
      watcher.onGone = () => { stop('unwatched'); kill(); };
      if (!await watcher.watch(child.pid)) { watcher.onGone(); return; }
      if (run.stopped) return;
      run.isStarted = true; // without the task it asks nothing and spends nothing
      child.stdin.end(prompt);
    };
    begin().catch(finish);
  });
  return { get pid() { return child?.pid; }, worktree: tree.worktree, branch: tree.branch, base: tree.commit, stop, kill, done };
};

module.exports = { OFF_LIMITS, MODELS, RUN_CAPS, LIMITS, RunError, reserveFor, worstAnswer, childEnv, claudeArgs, startWatcher, startRun, unlockWorktree };
