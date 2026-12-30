// One task on the owner's Console credit: a separate `claude -p` process that is paid with their Console key, in a git worktree of its own.
// This file knows nothing of clicks, limits or where the key is kept: lib/credit-service.js asks first, then calls it.
//
// INTERFACE
//   startRun({ claude (its real path, from lib/find-claude.js), key, model (a name in lib/credit-models.js, which also has its turns, minutes and
//              effort), capUsd, prompt, repo, worktreesDir, base, task, id, extraEnv, onEvent, kind, tree, stateDir }) ->
//     stateDir  the server's state folder: the run's throwaway folder is named for it, so only that server removes it later
//     { pid (undefined until it started), isSent (claude has the task), worktree, branch, base, tree, stop(reason), kill(), leave(), done: Promise<result> }     throws RunError
//     'no-worktree' or 'not-clean' before anything is spent
//     kind     'build' (a new worktree), 'fix' or 'review': these two go on in the `tree` of a run before, which must stand at its last commit
//              with nothing beside it. A review has no tool that writes, and answers with the schema of lib/credit-review.js
//     leave()  kill(), for a server that ends now: `done` may never come, so the run's throwaway folder goes at once
//   diffOf(tree)               the whole change since its base, as git has it. No program that the project's settings name runs for it
//   unlockWorktree(repo, dir)  for a run that a server left behind: its worktree is an ordinary one again
//   cleaned(text, key)         without the key, anything shaped like one, and control characters
//   result   { outcome, model, spentUsd, basis, reportedUsd, answers, seconds, changed: [file], paths, worktree, branch, base, message, tip, treeId, answeredBy,
//              structured, status, reason }
//     tip      the commit that holds the work: made here when the run changed something and ended well, was cut off by the service, ended
//              as 'too-long', or used up its slice, its turns or its time (SLICE_ENDS), else ''
//     treeId   the git tree of `tip`: what the folder holds then, whatever the commits on the way. '' without a tip (lib/credit-service.js tells
//              by it whether a slice brought something new)
//     status, reason   of an error: the HTTP status, and what claude said of it on one line, cleaned like message and at most 300
//              characters. Text for people to read: it is in no prompt
//     answeredBy  the ids of the models that really answered. structured: a review's answer as it came; nothing here looks into it
//     paths    the files as they are named, for git alone: `changed` is cleaned for the page. null when git was not asked:
//              after a run that changed a .gitattributes it is not, and `changed` has only those files
//     outcome  'done' | 'cap' | 'turns' | 'timeout' | 'owner' (they stopped it) | 'server' (the monitor stopped) | 'bad-key' | 'org-key' (it is for no single workspace) | 'no-credit' |
//              'console-limit' | 'wrong-payer' | 'tampered' (also: a review after which something is changed) | 'off-limits' | 'unwatched' |
//              'no-key-given' (claude could not get the key from us) | 'no-start' | 'no-result' | 'declined' (a safety check) | 'error' |
//              'too-long' (an answer passed MAX_OUTPUT and claude gave up, or MAX_CUT_CALLS answers in a row passed it inside a tool call: what
//              the run wrote is committed, lib/credit-service.js goes on once) |
//              'network' | 'overloaded': the service failed and not the work, so it may be tried again (lib/credit-wait.js)
//     message  claude's last words, or its error: cleaned of the key and of anything shaped like one, at most 2000 characters. '' after our own
//              stop for cut tool calls: what claude says then is a note for its makers
//     basis    'reported': spentUsd is claude's own sum. 'highest': the most the run can have cost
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
//   Its environment and its home folder are made for the run and thrown away; the owner's settings and sign-in are not there. When it ended
//   well, the service cut it off, an answer was too long, or it used up its slice, its turns or its time, this server commits its work on the run's own branch, hooks off, files that git ignores too, so that nothing
//   of it is unseen. The work of one that ended otherwise stays uncommitted. Both wait for a review like any agent's. A run that changed nothing leaves no worktree.
//   'off-limits': it changed settings, hooks, instructions for agents or a place for keys (OFF_LIMITS). None of that has taken effect, but somebody has to see it
//   before they open the folder, so the run counts as failed.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { MODELS, MAX_OUTPUT, CONTEXT_TOKENS, SLICE_ENDS, costOf, worstAnswer, reserveFor } = require('./credit-models');
const { SCHEMA } = require('./credit-review');
const { redact } = require('./redact');
const { openKeyChannel } = require('./key-channel');
const { prefixOf, STAND_INS, standIn } = require('./credit-leftovers');
const { creditFolderName } = require('./credit-folder');
const { WAITS, serviceEnd, mayHideAnswer, reasonOf } = require('./credit-wait');

const TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep'];
const REVIEW_TOOLS = ['Read', 'Glob', 'Grep'];
// What starts by itself when somebody opens the folder or pushes it, and where keys are kept.
// The instructions for an agent (CLAUDE.md, AGENTS.md) are among them: the next session in the folder would follow them.
const OFF_LIMITS = new RegExp(`(?:^|/)(?:${[
  '\\.git(?:/|$)', // a repository inside the worktree: git would obey its settings
  '\\.(?:claude|github|gitlab|husky|githooks|circleci|vscode|idea|devcontainer|cursor|zed)(?:/|$)',
  '(?:claude|claude\\.local|agents)\\.md$', '\\.cursorrules$', '\\.(?:mcp\\.json|npmrc|envrc|gitmodules|gitattributes)$', '\\.env(?:\\.[^/]*)?$',
  '\\.pre-commit-config\\.ya?ml$', '\\.?lefthook(?:-local)?\\.(?:ya?ml|toml|json)$', '\\.(?:lintstagedrc|huskyrc)(?:\\.[^/]*)?$',
  '\\.(?:gitlab-ci|travis)\\.ya?ml$', 'jenkinsfile$', '(?:azure|bitbucket)-pipelines\\.ya?ml$',
].join('|')})`, 'i');
const HARD_STOP_MS = 5000;
const WATCH_ANSWER_MS = 10000;
const WATCH_EXTRA_S = 15; // the watcher comes after our own limit, which lets claude report what it cost
const MAX_LINE = 8 * 1024 * 1024;
// An answer cut off inside a tool call does not end claude: it runs the call, tells the model that the input cannot be read, and asks
// again, until the cap or the turns are used up (seen with 2.1.358). One such answer may be followed by smaller ones; this many in a row
// end the run. Not more: three cut answers of Fable cost more than its slice, and three of Sonnet nearly all of theirs.
const MAX_CUT_CALLS = 2;
const NEXT_MARGIN = 16000; // tokens of a next request that no line of claude shows, for the bound after our stop

class RunError extends Error {
  constructor(code) { super(`credit run: ${code}`); this.code = code; }
}

// Built from nothing: of the server's own environment only what networkEnv() in lib/find-claude.js lets through arrives, as `extra`. So
// no variable can send the key to another address.
const childEnv = (scratch, extra = {}, minutes = 60) => ({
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
  CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(MAX_OUTPUT),
  CLAUDE_CODE_MAX_RETRIES: '2',
  CLAUDE_CODE_API_KEY_HELPER_TTL_MS: String(2 * minutes * 60000), // longer than a run: it asks for the key once
  ...extra,
});
const makeScratch = (stateDir) => {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefixOf(stateDir)));
  for (const name of ['bin', 'home', 'config', 'tmp']) fs.mkdirSync(path.join(scratch, name), { mode: 0o700 });
  // claude looks for a saved sign-in by these names. With a home of its own it must find none, and open no window of the system
  for (const [name, code] of STAND_INS) fs.writeFileSync(path.join(scratch, 'bin', name), standIn(code), { mode: 0o700 });
  fs.symlinkSync(process.execPath, path.join(scratch, 'bin', 'node')); // claude from npm is a script for node
  return scratch;
};
const removeScratch = (scratch) => {
  if (!path.basename(scratch).startsWith('agentdesk-credit-')) return;
  try { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* it holds no key; the system's temp folder is cleaned */ }
};

// The prompt goes in on stdin: a command line can be read by every user of the machine.
const claudeArgs = (model, capUsd, keyCommand, isReview = false) => {
  const { id, effort, turns } = MODELS[model];
  const tools = (isReview ? REVIEW_TOOLS : TOOLS).join(',');
  return ['-p', '--restricted', '--strict-mcp-config', '--no-session-persistence', '--settings', JSON.stringify({ apiKeyHelper: keyCommand }),
    '--tools', tools, '--allowedTools', tools, '--permission-mode', 'dontAsk', '--model', id, '--effort', effort,
    '--max-turns', String(turns), '--max-budget-usd', String(capUsd), '--output-format', 'stream-json', '--include-partial-messages', '--verbose', ...(isReview ? ['--json-schema', JSON.stringify(SCHEMA)] : [])];
};

// No hook and no file watcher of the repository runs, and no GIT_* variable points it elsewhere.
const git = (cwd, args) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], { cwd, env: { ...env, GIT_TERMINAL_PROMPT: '0' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
};
const makeWorktree = ({ repo, worktreesDir, base, task, id }) => {
  const worktree = path.join(worktreesDir, creditFolderName(task, id));
  const branch = `credit/${task.toLowerCase()}-${id}`;
  let made;
  try {
    fs.mkdirSync(worktreesDir, { recursive: true });
    const commit = git(repo, ['rev-parse', '--verify', '--end-of-options', `${base || 'HEAD'}^{commit}`]).trim();
    // locked: the janitor and `git worktree prune` leave it alone while the run is on
    git(repo, ['worktree', 'add', '-q', '--lock', '--reason', 'a task on Console credit runs here', '-b', branch, '--', worktree, commit]);
    made = { worktree: fs.realpathSync(worktree), branch, commit, pointer: fs.readFileSync(path.join(worktree, '.git'), 'utf8') };
    return { ...made, attributes: attributesOf(made.worktree) };
  } catch {
    if (made) leaveWorktree(repo, made, []);
    throw new RunError('no-worktree');
  }
};
// The worktree's .git is a file that says where the repository is. git is not started there when the run changed it: it would obey
// the settings of whatever the file names now.
const isIntact = ({ worktree, pointer }) => {
  try { const file = path.join(worktree, '.git'); return fs.lstatSync(file).isFile() && fs.readFileSync(file, 'utf8') === pointer; } catch { return false; }
};
// git names a folder that is new or ignored as a whole, and says nothing of what is in it: a folder with a repository of its own among them.
const MAX_FILES = 5000;
const filesIn = (worktree, name) => {
  if (!name.endsWith('/')) return [name];
  const files = fs.readdirSync(path.join(worktree, name), { withFileTypes: true }).flatMap((entry) => filesIn(worktree, `${name}${entry.name}${entry.isDirectory() ? '/' : ''}`));
  if (files.length > MAX_FILES) throw new Error('too many files');
  return files.length ? files : [name];
};
const namesInside = (worktree, wanted, folder = '') => fs.readdirSync(path.join(worktree, folder), { withFileTypes: true }).flatMap((entry) => {
  const name = `${folder}${entry.name}`;
  const plain = entry.name.toLowerCase(); // a Mac opens .GIT as .git
  if (plain === wanted) return folder || wanted !== '.git' ? [name] : [];
  return entry.isDirectory() && plain !== '.git' ? namesInside(worktree, wanted, `${name}/`) : [];
});
// git says nothing at all of a `.git` below the top where the folder has tracked files, and whoever runs git in there obeys its settings, which can
// name programs. A fresh worktree has none.
const reposInside = (worktree) => namesInside(worktree, '.git');
// A .gitattributes chooses which of the filters in the owner's own git config run, and `git status` runs them on what the files hold. So these
// files are compared with those of the fresh worktree without git, before git is asked anything. Those that the project has stay in force.
const attributesOf = (worktree) => new Map(namesInside(worktree, '.gitattributes').map((name) => {
  const file = path.join(worktree, name);
  return [name, fs.lstatSync(file).isFile() ? fs.readFileSync(file, 'latin1') : 'not a file'];
}));
const changedAttributes = (tree) => {
  const now = attributesOf(tree.worktree);
  return [...new Set([...tree.attributes.keys(), ...now.keys()])].filter((name) => tree.attributes.get(name) !== now.get(name));
};
const changedFiles = (worktree) => {
  // the ignored ones too: the worktree was new, so the run made them, and nobody would see them in a review
  const parts = git(worktree, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=traditional', '--no-renames', '--ignore-submodules=all']).split('\0').filter(Boolean);
  return [...new Set([...parts.flatMap((part) => filesIn(worktree, part.slice(3))), ...reposInside(worktree)])];
};
const headOf = (worktree) => git(worktree, ['rev-parse', '--verify', 'HEAD']).trim();
const isAtTip = (tree) => { try { return isIntact(tree) && !changedAttributes(tree).length && headOf(tree.worktree) === tree.tip && !changedFiles(tree.worktree).length; } catch { return false; } };

// Our commit of what a run did. '' when it cannot be made just so: the work then stays as it is, uncommitted, and no run goes on from it.
const AS_US = ['-c', 'user.name=AgentDesk', '-c', 'user.email=noreply@agentdesk.invalid', '-c', 'commit.gpgSign=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false'];
const GITLINK = /^:\d+ 160000 /m;
const commitWork = (tree, files, task, kind) => {
  try {
    if (headOf(tree.worktree) !== (tree.tip || tree.commit)) return '';
    git(tree.worktree, ['add', '--all', '--force', '--', '.']);
    const staged = git(tree.worktree, ['diff', '--cached', '--name-only', '--no-renames', '--no-ext-diff', '-z', 'HEAD']).split('\0').filter(Boolean);
    const isExpected = staged.length > 0 && staged.every((file) => files.includes(file)) && !GITLINK.test(git(tree.worktree, ['diff', '--cached', '--raw', '--no-ext-diff', 'HEAD']));
    if (!isExpected) { git(tree.worktree, ['reset', '-q']); return ''; }
    git(tree.worktree, [...AS_US, 'commit', '-q', '--no-verify', '--no-gpg-sign', '-m', `${task}: ${kind === 'fix' ? 'what a review asked for' : 'work'}, by a run on Console credit`]);
    const tip = headOf(tree.worktree);
    return changedFiles(tree.worktree).length ? '' : tip;
  } catch (e) { console.error('credit: the work of a run could not be committed', (e && e.code) || 'error'); return ''; }
};
const treeOf = (tree, tip) => { try { return git(tree.worktree, ['rev-parse', '--verify', '--end-of-options', `${tip}^{tree}`]).trim(); } catch { return ''; } };
const diffOf = (tree) => git(tree.worktree, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--ignore-submodules=all', tree.commit, tree.tip, '--']);
const unlockWorktree = (repo, worktree) => { git(repo, ['worktree', 'unlock', '--', worktree]); };
const lockWorktree = (repo, worktree) => { git(repo, ['worktree', 'lock', '--reason', 'a task on Console credit runs here', '--', worktree]); };
const leaveWorktree = (repo, tree, changed) => {
  try {
    unlockWorktree(repo, tree.worktree);
    if (changed.length || tree.tip) return true;
    git(repo, ['worktree', 'remove', '--', tree.worktree]); // never forced: it refuses when something is there after all
    git(repo, ['branch', '-d', '--', tree.branch]);
    return false;
  } catch { return fs.existsSync(tree.worktree); }
};

// `redact` masks what is shaped like a key; the key itself goes first, in case it is cut or joined to other text.
const cleaned = (text, key) => redact(String(text ?? '').split(key).join('***')).replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, ' ');

const wordsOf = (result) => String(result.result || (Array.isArray(result.errors) ? result.errors.join(' ') : ''));
const statusOf = (value) => (Number.isInteger(value) && value >= 100 && value <= 599 ? value : null);
// The ends that claude itself says something about; of the others we know the reason.
const EXPLAINED = [...WAITS, 'declined', 'error', 'no-result', 'no-key-given', 'bad-key', 'org-key', 'no-credit', 'console-limit'];

// retry: claude's last word was that it asks again, and no answer came since. A run whose time was up in that state waited for the service.
const outcomeOf = ({ stopped, isStarted, result, retry }) => {
  if (stopped === 'timeout' && retry) return serviceEnd({ status: retry.status }) || 'network';
  if (stopped) return stopped;
  if (!isStarted) return 'no-start';
  if (!result) return 'no-result';
  if (result.subtype === 'error_max_budget_usd') return 'cap';
  if (result.subtype === 'error_max_turns') return 'turns';
  if (!result.is_error) return 'done';
  const text = String(result.result || '');
  if (/apiKeyHelper/.test(text)) return 'no-key-given'; // before the status: claude asks Console without a key then, and is refused
  // the words only where there is no status: "407 Proxy Authentication Required" is no refused key
  if (result.api_error_status === 401 || (statusOf(result.api_error_status) === null && /invalid.{0,3}api.key|authentication_error/i.test(text))) return 'bad-key';
  if (/not scoped to a workspace/i.test(text)) return 'org-key'; // the API then wants a header that names one, and we send none
  if (/credit balance/i.test(text)) return 'no-credit';
  if (/usage limits|spend limit/i.test(text)) return 'console-limit';
  // claude 2.1.358 gives the name; the words are its own about its request
  if (result.api_error === 'max_output_tokens' || /^API Error: Claude's response exceeded the \d+ output token maximum/.test(text)) return 'too-long';
  return serviceEnd({ status: statusOf(result.api_error_status), code: result.api_error, stop: result.stop_reason, text: wordsOf(result) }) || 'error';
};
// claude writes its own words about an error as an answer of the model '<synthetic>'.
const answersOf = (seen) => [...seen.values()].filter((answer) => answer.model !== '<synthetic>').length;
const INPUT_TOKENS = ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'];
const tokensOf = (usage, name) => (Number.isFinite(usage?.[name]) && usage[name] > 0 ? usage[name] : 0);
// After our own stop for cut tool calls claude still says what the run came to. That is taken when every answer that began also ended and its
// count of tokens holds them all; else null. The stop comes after claude announced its next request: of that one no answer began, so claude
// has not counted it, and it may be billed. It counts at the most it can cost. Its input: the last answer's, what that one said, the bytes of
// what the tools gave back since it began (a token is a byte or more), and a margin for what claude adds itself. Its output: one whole answer.
// null also with more than one such request or none announced at all, after a try again inside claude, and where a line was too long to read.
const cutStopSpent = ({ result, seen, streamed, requests, retries, isLineLost }, model, reported, known) => {
  const answers = [...streamed.values()];
  const unanswered = requests - answers.length;
  const isWhole = reported !== null && answers.length > 0 && !retries.length && !isLineLost && (unanswered === 0 || unanswered === 1) && answers.every((answer) => answer.isEnded)
    && [...seen].every(([id, answer]) => answer.model === '<synthetic>' || streamed.has(id))
    && [...INPUT_TOKENS, 'output_tokens'].every((name) => tokensOf(result.usage, name) >= answers.reduce((sum, answer) => sum + tokensOf(answer.usage, name), 0));
  if (!isWhole) return null;
  const counted = Math.max(known, answers.reduce((sum, answer) => sum + costOf(answer.model, answer.usage, model), 0));
  if (!unanswered) return { spentUsd: counted, basis: 'reported', reportedUsd: reported };
  const last = answers.at(-1);
  const input = Math.min(CONTEXT_TOKENS, [...INPUT_TOKENS, 'output_tokens'].reduce((sum, name) => sum + tokensOf(last.usage, name), last.toldBytes + NEXT_MARGIN));
  const next = { cache_creation_input_tokens: input, output_tokens: MAX_OUTPUT };
  // at the dearest price of a model that may answer it
  return { spentUsd: counted + Math.max(costOf(last.model, next, model), costOf('', next, model)), basis: 'highest', reportedUsd: reported };
};
// An answer that was cut off is billed, but claude's sum does not have it: such a run counts one whole answer more.
// So does one that the service cut off, unless it is certain that no request of the run was answered beyond what claude counted (lib/credit-wait.js).
// Each answer costs what the model that gave it costs: claude can go on with another one than we asked for.
const spentOf = (run, model, capUsd, ended) => {
  const { result, seen, stopped, isStarted, retries, isAborted } = run;
  const arrived = [...seen.values()].reduce((sum, answer) => sum + costOf(answer.model, answer.usage, model), 0);
  const reported = result && Number.isFinite(result.total_cost_usd) && result.total_cost_usd >= 0 ? result.total_cost_usd : null;
  const known = Math.max(arrived, reported ?? 0);
  if (!isStarted) return { spentUsd: 0, basis: 'reported', reportedUsd: null };
  const answers = [...seen.values()].filter((answer) => answer.model !== '<synthetic>').map((answer) => answer.usage);
  const isLost = WAITS.includes(ended) && !stopped && mayHideAnswer({ ended, text: wordsOf(result), retries, usage: result.usage, answers, isAborted });
  if (reported !== null && !stopped && !isLost) return { spentUsd: known, basis: 'reported', reportedUsd: reported };
  const ownStop = stopped === 'too-long' ? cutStopSpent(run, model, reported, known) : null;
  if (ownStop) return ownStop;
  return { spentUsd: Math.max(known, Math.min(reserveFor(model, capUsd), known + worstAnswer(model))), basis: 'highest', reportedUsd: reported };
};

// { ready, watch(pid), release(), onGone }. `ready` and `watch` give false when it does not answer.
// The watcher's words are read here, once: the credit host lives on after an update removed this folder (credit-host.js), and starts runs then too.
const WATCH = fs.readFileSync(path.join(__dirname, 'credit-watch.sh'), 'utf8').split('\n').filter((line) => line && !line.startsWith('#')).join('\n');
const startWatcher = (seconds) => {
  const child = spawn('/bin/sh', ['-c', WATCH, 'credit-watch.sh', String(seconds)], { cwd: '/', env: { PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'ignore'], detached: true, windowsHide: true });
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

const startRun = ({ claude, key, model, capUsd, prompt, repo, worktreesDir, base, task, id, extraEnv, onEvent = () => {}, kind = 'build', tree: before = null, stateDir }) => {
  if (before && !isAtTip(before)) throw new RunError('not-clean');
  const isReview = kind === 'review';
  const { minutes } = MODELS[model];
  const tree = before ? { ...before } : makeWorktree({ repo, worktreesDir, base, task, id });
  if (before) { try { lockWorktree(repo, tree.worktree); } catch { throw new RunError('no-worktree'); } }
  let scratch = '';
  let watcher;
  try {
    scratch = makeScratch(stateDir);
    watcher = startWatcher(minutes * 60 + WATCH_EXTRA_S);
  } catch (e) { // a worktree that stays locked is never cleaned
    removeScratch(scratch);
    leaveWorktree(repo, tree, []);
    throw e;
  }
  const run = { result: null, stopped: '', seen: new Map(), isStarted: false, retry: null, retries: [], isAborted: false, lastBlock: '', cutCalls: 0, requests: 0, streamed: new Map(), answering: null, isLineLost: false };
  const started = Date.now();
  let child = null;
  let channel = null;
  let isOver = false;
  const signal = (name) => { if (child?.pid && !isOver) { try { process.kill(-child.pid, name); } catch { /* already gone */ } } };
  let hardStop = null;
  const kill = () => { run.stopped = run.stopped || 'error'; channel?.close(); signal('SIGKILL'); }; // one that has not started will not start
  const leave = () => { kill(); removeScratch(scratch); };
  const stop = (reason) => {
    if (run.stopped) { kill(); return; }
    run.stopped = reason;
    channel?.close();
    signal('SIGINT'); // claude ends its answer and still reports what it cost
    hardStop = setTimeout(kill, HARD_STOP_MS);
  };
  const timer = setTimeout(() => stop('timeout'), minutes * 60000);

  // Why an answer stopped is only in the events of the stream itself: the whole messages that claude prints have no stop_reason.
  const onStream = (part) => {
    if (part?.type === 'message_start' && part.message?.id) {
      run.answering = { model: part.message.model, usage: { ...part.message.usage }, isEnded: false, toldBytes: 0 };
      run.streamed.set(part.message.id, run.answering);
    }
    if (part?.type === 'message_delta' && run.answering) {
      Object.assign(run.answering.usage, part.usage);
      if (part.delta?.stop_reason) run.answering.isEnded = true;
    }
    if (part?.type === 'content_block_start') run.lastBlock = part.content_block?.type;
    if (part?.type !== 'message_delta' || !part.delta?.stop_reason) return;
    run.cutCalls = part.delta.stop_reason === 'max_tokens' && run.lastBlock === 'tool_use' ? run.cutCalls + 1 : 0;
    if (run.cutCalls === MAX_CUT_CALLS && !run.stopped) stop('too-long');
  };

  const onLine = (line) => {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (!event || typeof event !== 'object') return;
    if (event.type === 'system' && event.subtype === 'status' && event.status === 'requesting') run.requests += 1;
    if (event.type === 'system' && event.subtype === 'api_retry') { run.retry = { status: statusOf(event.error_status), error: String(event.error) }; run.retries.push(run.retry); }
    // anything but the key we handed over would mean that somebody else pays
    if (event.type === 'system' && event.subtype === 'init' && event.apiKeySource !== 'apiKeyHelper') { stop('wrong-payer'); kill(); }
    // what claude says itself, such as an error, is no answer of the model
    if (event.type === 'assistant' && event.message?.model !== '<synthetic>' && !channel.given()) { stop('wrong-payer'); kill(); }
    if (event.type === 'assistant' && event.message?.model !== '<synthetic>') run.retry = null;
    if (event.type === 'assistant' && event.aborted) run.isAborted = true; // a part of an answer that was cut off
    if (event.type === 'assistant' && event.message?.usage) { run.seen.set(event.message.id, { usage: event.message.usage, model: event.message.model }); onEvent({ answers: answersOf(run.seen) }); }
    if (event.type === 'stream_event') onStream(event.event);
    if (event.type === 'user' && run.answering) run.answering.toldBytes += Buffer.byteLength(JSON.stringify(event.message?.content ?? ''));
    if (event.type === 'result') run.result = event;
  };
  let rest = '';
  let complaint = '';
  const listen = () => {
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      if (rest.length > MAX_LINE) { rest = ''; run.isLineLost = true; }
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
      let tip = '';
      let isTampered = !isIntact(tree);
      let isAsked = false; // git was asked what changed
      if (!isTampered) {
        try {
          changed = changedAttributes(tree);
          if (!changed.length) { changed = changedFiles(tree.worktree); isAsked = true; }
        } catch { isTampered = true; }
      }
      if (!isTampered && isReview && !isAtTip(tree)) isTampered = true; // it has no tool that could do that
      const ended = outcomeOf(run);
      const isOffLimits = changed.some((file) => OFF_LIMITS.test(file)) && !['bad-key', 'org-key', 'no-credit', 'console-limit', 'wrong-payer'].includes(ended);
      const outcome = isTampered ? 'tampered' : isOffLimits ? 'off-limits' : ended;
      // what was paid for is kept, also where the slice, the turns or the time ran out in the middle of the work
      if (['done', 'too-long', ...SLICE_ENDS, ...WAITS].includes(outcome) && !isReview && changed.length) tip = commitWork(tree, changed, task, kind);
      if (tip) tree.tip = tip;
      const isKept = isTampered || leaveWorktree(repo, tree, changed);
      const isAnswered = outcome === 'done' && run.result.subtype === 'success';
      // claude's words after our stop for cut tool calls are its own diagnostics; the outcome says why the run ended
      const words = run.stopped === 'too-long' ? '' : run.result ? wordsOf(run.result) : outcome === 'no-result' ? complaint : '';
      const said = cleaned(words, key).trim();
      const status = run.result ? statusOf(run.result.api_error_status) : WAITS.includes(outcome) ? run.retry?.status : null;
      resolve({
        outcome, model: MODELS[model].id, ...spentOf(run, model, capUsd, ended), answers: answersOf(run.seen), seconds: Math.round((Date.now() - started) / 1000),
        changed: changed.map((file) => cleaned(file, key)), worktree: isKept ? tree.worktree : '', branch: isKept ? tree.branch : '', base: tree.commit,
        message: said.slice(0, 2000), paths: isTampered || !isAsked ? null : changed,
        tip, treeId: tip ? treeOf(tree, tip) : '', answeredBy: [...new Set([...run.seen.values()].map((answer) => answer.model).filter((name) => name !== '<synthetic>').map((name) => String(name || 'unknown').slice(0, 80)))],
        structured: isReview && isAnswered ? run.result.structured_output : undefined,
        ...(outcome !== 'done' && status && { status }), ...(EXPLAINED.includes(outcome) && said && { reason: reasonOf(said) }),
      });
    };
    const begin = async () => {
      if (!await watcher.ready || run.stopped) { finish(); return; }
      channel = await openKeyChannel(key);
      if (run.stopped) { finish(); return; }
      // a process group of its own, so that a stop also ends what claude started
      child = spawn(claude, claudeArgs(model, capUsd, channel.command, isReview), { cwd: tree.worktree, env: childEnv(scratch, extraEnv, minutes), stdio: ['pipe', 'pipe', 'pipe'], detached: true, windowsHide: true });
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
  return { get pid() { return child?.pid; }, get isSent() { return run.isStarted; }, worktree: tree.worktree, branch: tree.branch, base: tree.commit, tree, stop, kill, leave, done };
};

module.exports = { OFF_LIMITS, RunError, cleaned, diffOf, childEnv, claudeArgs, startWatcher, startRun, unlockWorktree };
