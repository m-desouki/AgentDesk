#!/usr/bin/env node
// Claude Code hook (PreToolUse, Bash): refuse git commands that merge into, push, reset, rebase or update-ref a protected branch, and any
// git command that skips the git hooks with --no-verify. The way onto a protected branch is `agentdesk merge TASK-n`.
//
// Setting: protectedBranches in .claude/monitor.json, a list of branch names; ["main"] when it is absent or the file cannot be read. An
// empty list or another value is refused as `agentdesk merge` refuses it (lib/branch-name.js protectedBranchesIn): then every git command that may change a
// branch is refused, with the reason. A folder that belongs to no project with a .claude/monitor.json is left alone, as with the other guards.
// Pointing git at other hooks skips them as --no-verify does, and is refused the same way: `-c core.hooksPath=...`, `--config-env`,
// `git config core.hooksPath ...` and GIT_CONFIG_KEY_n / GIT_CONFIG_PARAMETERS naming core.hooksPath in git's environment (in front of
// git or exported earlier; a message that only mentions them is text).
// The folder: `cd`, `git -C`, `--git-dir`, `--work-tree` and GIT_DIR are followed, with `NAME=value` and `export NAME=value` given earlier
// in the same command (`W=/repo; git -C $W merge x`). A folder only the shell knows (`cd "$D"`) has an unknown branch: there merge, pull,
// reset and rebase are let through, since the branch they change is that unknown one (a name in the command is where they take from).
// A push names its target: one only the shell knows (`HEAD:$B`) is refused, except $(git branch --show-current) and the like, also
// through a variable set from one (`B=$(git branch --show-current); git push origin "$B"`).
// Commands in `$(...)`, backticks and unquoted heredocs are read too. Not followed: eval, xargs, aliases, functions, pushd/popd stacks.
// Not covered here: `git branch -f`, `checkout -B`, `fetch origin main:main` and commits made on a protected branch. They move it only in
// the local copy, and are left to a git hook of the repository (reference-transaction), which sees every move of a branch inside git.
// It reads the text of the command, so it guards against mistakes; it is not a security boundary. A failure in here lets the command through
// (exit 0, nothing written), and a command that is not git is never refused.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { programPath } = require('../monitor/lib/program-path');

const DEFAULT_BRANCHES = ['main'];

// The shared shell reader drops quotes, so a space inside them would split a word: "-m 'no --no-verify here'" would look like the option.
// Such spaces become GAP until the words are read. Comments, heredoc bodies (from the last << of a line), the text of `sh -c "..."` and a
// command substitution inside double quotes ("$(git push)") stay, so that their words are read.
const GAP = '\u0001';
const QUOTED = /(?<=^|\s)#[^\n]*|\\[\s\S]|"(?:\\[\s\S]|[^"\\])*"|'[^']*'|(?<!<)(<<-?\s*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([\w.-]+)(?![\w.-])))(?![^\n]*<<-?\s*['"\\\w])([^\n]*)((?:\n[^\n]*)*?\n\t*\2\3\4(?=\n|$))/g;
const SHELL_TEXT = /(?:^|[\s/])(?:sh|bash|zsh|dash)\s+-\w*c\w*\s+$/;
const keepWords = (command) => command.replace(QUOTED, (found, heredoc, single, double, plain, rest, body, at) => {
  if (heredoc) return heredoc + keepWords(rest) + body;
  if (!/^["']/.test(found) || SHELL_TEXT.test(command.slice(Math.max(0, at - 40), at))) return found;
  return found[0] === "'" ? found.replace(/\s/g, GAP) : found.replace(/(\$\([^)]*\)?|`[^`]*`?)|\s/g, (space, substitution) => substitution || GAP);
});
const ungap = (text) => text.replaceAll(GAP, ' ');

// $(git branch --show-current) and $(git rev-parse --abbrev-ref HEAD) with nothing but redirections before their ")" name the current
// branch: read as HEAD here, while the redirections are still in the text (argumentsOf cuts a word at its first one, and what follows a
// `;` or `||` inside the substitution would go with it)
const OWN_NAME = /\$\([\s\0]*git[\s\0]+(?:-C[\s\0]+[^\s\0;&|()<>`$]+[\s\0]+)?(?:branch[\s\0]+--show-current|rev-parse[\s\0]+--abbrev-ref[\s\0]+HEAD)(?:[\s\0]+(?:\d|&)?>>?[\s\0]*(?:&[\d-]|[^\s\0;&|()<>`$]+))*[\s\0]*\)/g;

// A `…` substitution becomes `$_BT$(…)`: the reader of the git commands splits at a backtick, and a push or update-ref target written
// with one would be lost. As a $ name it is refused like any other only the shell knows, and the commands in it are still read.
const markBackticks = (command, substitutions) => substitutions(command).filter(({ at }) => command[at] === '`').reverse()
  .reduce((text, { at, body }) => `${text.slice(0, at)}$_BT$(${body})${text.slice(at + body.length + 2)}`, command);

// The words git gets: without redirections and the brackets that close a group.
const argumentsOf = (words) => {
  const found = [];
  for (let at = 0; at < words.length; at += 1) {
    if (/^(?:\d*|&)[<>]/.test(words[at])) { if (/^(?:\d*|&)[<>]+$/.test(words[at])) at += 1; continue; }
    const word = words[at].replace(/[<>].*$/, '').replace(/[)}]+$/, '');
    if (word) found.push(ungap(word));
  }
  return found;
};

// The words that are not options; withValue: the options whose value is the next word.
const plainWords = (words, withValue = []) => words.filter((word, at) => !word.startsWith('-') && !withValue.includes(words[at - 1]));

const currentBranch = (dir) => {
  try { return execFileSync(programPath('git'), ['-C', dir, 'symbolic-ref', '--short', '-q', 'HEAD'], { windowsHide: true, encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return ''; } // no branch checked out, or not a git folder
};

// The protected branches of the project a folder belongs to, null when it belongs to none, or { invalid: true } for a value that
// `agentdesk merge` and the git guard refuse too (lib/branch-name.js protectedBranchesIn, the same parse): an empty list, a name with
// refs/ or heads/ in front, or anything but a list of branch names.
const protectedBranches = (dir) => {
  const file = require('../monitor/lib/config').findConfigFile(dir);
  if (!file) return null;
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return DEFAULT_BRANCHES; } // unreadable: the default
  if (!raw || typeof raw !== 'object') return DEFAULT_BRANCHES;
  try { return require('../monitor/lib/branch-name').protectedBranchesIn(raw); } catch { return { invalid: true }; }
};

const shortName = (ref) => ref.replace(/^\+/, '').replace(/^(?:refs\/)?heads\//, '');
const ENDS_ONLY = new Set(['--abort', '--quit']); // gives a merge or rebase up; the branch stays where it was
const MAY_CHANGE = new Set(['push', 'merge', 'pull', 'rebase', 'update-ref']);

// The protected branch that a push would write, or ''.
const UNKNOWN = Symbol('a target only the shell knows');
const pushed = (args, branches, current) => {
  if (args.some((word) => ['--all', '--branches', '--mirror'].includes(word))) return branches[0] || '';
  const refs = plainWords(args, ['-o', '--push-option', '--repo', '--receive-pack', '--exec']).slice(args.some((word) => /^--repo(?:=|$)/.test(word)) ? 0 : 1);
  if (!refs.length) return !args.includes('--tags') && branches.includes(current) ? current : '';
  for (const ref of refs) {
    const target = shortName(ref.slice(ref.lastIndexOf(':') + 1));
    if (/^\+?:$/.test(ref)) return branches[0] || ''; // every branch both sides have
    // HEAD and @ stand for the current branch (OWN_NAME is read as HEAD before this); a name only the shell knows could be any branch
    if (/[$`]/.test(target)) return UNKNOWN;
    const name = target === 'HEAD' || target === '@' ? current : target;
    const hit = branches.find((branch) => branch === name || (name.includes('*') && branch.startsWith(name.split('*')[0])));
    if (hit) return hit;
  }
  return '';
};

// `git reset` alone, with HEAD or with files only empties the index; with a mode or another commit it moves the branch.
const resetMoves = (args, dir) => {
  if (args.some((word) => /^--(?:hard|soft|mixed|merge|keep)$/.test(word))) return true;
  const words = plainWords(args);
  return !args.includes('--') && words.length === 1 && !['HEAD', '@'].includes(words[0]) && !fs.existsSync(path.resolve(dir, words[0]));
};

// The protected branch that this git command would change, or ''.
const changed = ({ subcommand, args, dir, command }, branches, current) => {
  const onCurrent = branches.includes(current) ? current : '';
  const named = (word) => (word && branches.includes(shortName(word)) ? shortName(word) : '');
  if (subcommand === 'push') return pushed(args, branches, current);
  if (subcommand === 'reset') return onCurrent && resetMoves(args, dir) ? onCurrent : '';
  if (subcommand === 'merge') return args.some((word) => ENDS_ONLY.has(word)) ? '' : onCurrent;
  if (subcommand === 'pull') return plainWords(args).slice(1).some((ref) => !named(ref)) ? onCurrent : ''; // another branch merged in
  if (subcommand === 'rebase') { // a second name is the branch that is rebased
    if (args.some((word) => ENDS_ONLY.has(word))) return '';
    const words = plainWords(args, ['--onto', '-s', '--strategy', '-X', '--strategy-option', '-x', '--exec', '-C']);
    const branch = words[args.includes('--root') ? 0 : 1];
    return branch ? named(branch) : onCurrent;
  }
  if (subcommand === 'update-ref') {
    if (args.includes('--stdin')) return branches.find((branch) => command.includes(`refs/heads/${branch}`)) || '';
    const [ref = ''] = plainWords(args, ['-m']);
    // a ref only the shell knows, unless it is said to be no branch (refs/tags/$v and the like)
    if (/[$`]/.test(ref) && !/^refs\/(?!heads\/)[\w-]+\//.test(ref)) return UNKNOWN;
    return shortName(ref) === 'HEAD' ? onCurrent : named(ref);
  }
  return '';
};

// Whether this git command may change some branch: for a protectedBranches value that cannot be used.
const mayChange = ({ subcommand, args, dir }) => (subcommand === 'reset' ? resetMoves(args, dir) : MAY_CHANGE.has(subcommand) && !args.some((word) => ENDS_ONLY.has(word)));

// --no-verify (commit -n), or git told to look for its hooks elsewhere: `git -c core.hooksPath=... ` or `--config-env core.hooksPath=...`.
const HOOKS_PATH = /^core\.hookspath(?:=|$)/i;
const setsHooksPath = (gitOptions) => gitOptions.some((word, at) => (['-c', '--config-env'].includes(gitOptions[at - 1]) && HOOKS_PATH.test(word))
  || (word.startsWith('--config-env=') && HOOKS_PATH.test(word.slice('--config-env='.length))));
// `git config core.hooksPath x` / `git config set core.hooksPath x`, but not a read (--get, --list, get) or --unset
const configsHooksPath = (args) => {
  const words = plainWords(args, ['--file', '-f', '--blob', '--type', '--default', '--comment']);
  const key = words.findIndex((word) => HOOKS_PATH.test(word) && !word.includes('='));
  return key >= 0 && words.length > key + 1 && !args.some((word) => /^--(?:get|get-all|get-regexp|list|unset|unset-all|get-urlmatch)$/.test(word)) && !['get', 'unset', 'list'].includes(words[0]);
};
// GIT_CONFIG_KEY_n=core.hooksPath or GIT_CONFIG_PARAMETERS naming it, in git's environment: in front of git, or exported earlier
const envSetsHooksPath = (env) => [...env].some(([name, value]) => (/^GIT_CONFIG_KEY_\d+$/.test(name) && HOOKS_PATH.test(value))
  || (name === 'GIT_CONFIG_PARAMETERS' && /core\.hookspath/i.test(value)));
// The options of commit and merge whose value is the next word: that word is a text, not an option (`-m "-n flag removed"`)
const TAKES_VALUE = /^(?:-[aeqsvnpio]*[mFCct]|--(?:message|file|author|date|reuse-message|reedit-message|fixup|squash|template|trailer|cleanup))$/;
const withoutValues = (words) => words.filter((word, at) => !TAKES_VALUE.test(words[at - 1] || ''));
const skipsHooks = ({ subcommand, args, gitOptions, env }) => {
  if (setsHooksPath(gitOptions) || envSetsHooksPath(env) || (subcommand === 'config' && configsHooksPath(args))) return true;
  const before = args.includes('--') ? args.slice(0, args.indexOf('--')) : args;
  const options = ['commit', 'merge'].includes(subcommand) ? withoutValues(before) : before;
  // git takes any unique start of a long option: --no-verif, --no-v (a shorter one git refuses itself) (TASK-642)
  return options.some((word) => word.length >= '--no-v'.length && '--no-verify'.startsWith(word)) || (subcommand === 'commit' && options.some((word) => /^-[aeqsv]*n/.test(word))); // commit -n is the same
};

// The branch after `git checkout x` or `git switch x`, for the commands behind it in the same chain.
const branchAfter = ({ subcommand, args, dir }, branches, current) => {
  if (!['checkout', 'switch'].includes(subcommand) || args.includes('--')) return current;
  const words = plainWords(args);
  if (args.some((word) => /^(?:-[bBcC]|--orphan|--create|--force-create)$/.test(word))) return words[0] || current;
  if (words.length !== 1 || (!branches.includes(words[0]) && fs.existsSync(path.resolve(dir, words[0])))) return current; // files
  return args.some((word) => word === '--detach' || word === '-d') ? '' : words[0];
};

// Why this command is refused, or ''.
const refusal = (command, cwd) => {
  const branchOf = new Map();
  const { gitCalls, substitutions } = require('../monitor/lib/checkout-guard');
  for (const call of gitCalls(markBackticks(keepWords(command).replace(OWN_NAME, 'HEAD'), substitutions), cwd)) {
    const dir = ungap(call.dir);
    // a folder that is not there (yet), as after `cd "$DIR"`: the project is that of the session
    const branches = protectedBranches(fs.existsSync(dir) ? dir : cwd);
    if (!branches) continue;
    const git = { subcommand: argumentsOf([call.subcommand])[0], args: argumentsOf(call.rest), gitOptions: argumentsOf(call.options || []), env: new Map([...(call.env || [])].map(([name, value]) => [name, ungap(value)])), dir, command };
    const instead = 'Use agentdesk merge TASK-n.';
    if (skipsHooks(git)) return `Refused by the AgentDesk branch guard: \`git ${git.subcommand}\` with --no-verify (or another core.hooksPath) skips the checks of this project. ${instead}`;
    if (branches.invalid) {
      if (mayChange(git)) return `Refused by the AgentDesk branch guard: "protectedBranches" in .claude/monitor.json must be a list of names of git branches, so \`git ${git.subcommand}\` may change a protected branch. Fix the setting, then use agentdesk merge TASK-n.`;
      continue;
    }
    // `cd "$D"`: the shell's folder is not known here, nor its branch
    if (!branchOf.has(dir)) branchOf.set(dir, /[$`]/.test(dir) ? '' : currentBranch(dir));
    const branch = changed(git, branches, branchOf.get(dir));
    if (branch === UNKNOWN) return `Refused by the AgentDesk branch guard: \`git ${git.subcommand}\` on a branch only the shell knows (a $ or backtick name) could write a protected branch; name the branch in the command. For a protected one, use agentdesk merge TASK-n.`;
    if (branch) return `Refused by the AgentDesk branch guard: \`git ${git.subcommand}\` would change the protected branch ${branch}. ${instead}`;
    branchOf.set(dir, branchAfter(git, branches, branchOf.get(dir)));
  }
  return '';
};

const main = () => {
  try {
    const event = JSON.parse(fs.readFileSync(0).toString('utf8') || '{}'); // decoded after the read: a decoding read can hang on a large event
    if (event.hook_event_name !== 'PreToolUse' || event.tool_name !== 'Bash') return;
    const command = event.tool_input && event.tool_input.command;
    const reason = typeof command === 'string' ? refusal(command, event.cwd || process.cwd()) : '';
    if (reason) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
  } catch (error) {
    console.error(`guard-branch: ${error && error.message}`);
    if (error && error.code === 'MODULE_NOT_FOUND') process.exitCode = 1; // a file of the plugin is gone: on-bash.sh says so
  }
};

if (require.main === module) main();
module.exports = { refusal };
