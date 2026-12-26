#!/usr/bin/env node
// Claude Code hook (PreToolUse, Bash): refuse git commands that merge into, push, reset, rebase or update-ref a protected branch, and any
// git command that skips the git hooks with --no-verify. The way onto a protected branch is `agentdesk merge TASK-n`.
//
// Setting: protectedBranches in .claude/monitor.json, a list of names; ["main"] when it is absent or cannot be read. A folder that belongs to
// no project with a .claude/monitor.json is left alone, as with the other guards. AGENTDESK_GUARDED_MERGE=1 in the environment of the hook
// lets everything through; written in front of a command it does nothing, because the hook never gets that environment.
// It reads the text of the command, so it guards against mistakes; it is not a security boundary. A failure in here lets the command through.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const DEFAULT_BRANCHES = ['main'];

// The shared shell reader drops quotes, so a space inside them would split a word: "-m 'no --no-verify here'" would look like the option.
// Such spaces become GAP until the words are read. Comments, heredoc bodies (from the last << of a line) and the text of `sh -c "..."` stay.
const GAP = '\u0001';
const QUOTED = /(?<=^|\s)#[^\n]*|\\[\s\S]|"(?:\\[\s\S]|[^"\\])*"|'[^']*'|(?<!<)(<<-?\s*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([\w.-]+)(?![\w.-])))(?![^\n]*<<-?\s*['"\\\w])([^\n]*)((?:\n[^\n]*)*?\n\t*\2\3\4(?=\n|$))/g;
const SHELL_TEXT = /(?:^|[\s/])(?:sh|bash|zsh|dash)\s+-\w*c\w*\s+$/;
const keepWords = (command) => command.replace(QUOTED, (found, heredoc, single, double, plain, rest, body, at) => {
  if (heredoc) return heredoc + keepWords(rest) + body;
  return /^["']/.test(found) && !SHELL_TEXT.test(command.slice(Math.max(0, at - 40), at)) ? found.replace(/\s/g, GAP) : found;
});
const ungap = (text) => text.replaceAll(GAP, ' ');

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
  try { return execFileSync('git', ['-C', dir, 'symbolic-ref', '--short', '-q', 'HEAD'], { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return ''; } // no branch checked out, or not a git folder
};

// The protected branches of the project a folder belongs to, or null when it belongs to none.
const protectedBranches = (dir) => {
  const file = require('../monitor/lib/config').findConfigFile(dir);
  if (!file) return null;
  try {
    const names = JSON.parse(fs.readFileSync(file, 'utf8')).protectedBranches;
    if (Array.isArray(names) && names.every((name) => typeof name === 'string' && name.trim())) return names.map((name) => name.trim());
  } catch { /* unreadable: the default */ }
  return DEFAULT_BRANCHES;
};

const shortName = (ref) => ref.replace(/^\+/, '').replace(/^(?:refs\/)?heads\//, '');
const ENDS_ONLY = new Set(['--abort', '--quit']); // gives a merge or rebase up; the branch stays where it was

// The protected branch that a push would write, or ''.
const pushed = (args, branches, current) => {
  if (args.some((word) => ['--all', '--branches', '--mirror'].includes(word))) return branches[0] || '';
  const refs = plainWords(args, ['-o', '--push-option', '--repo', '--receive-pack', '--exec']).slice(args.some((word) => /^--repo(?:=|$)/.test(word)) ? 0 : 1);
  if (!refs.length) return !args.includes('--tags') && branches.includes(current) ? current : '';
  for (const ref of refs) {
    const target = shortName(ref.slice(ref.lastIndexOf(':') + 1));
    if (/^\+?:$/.test(ref)) return branches[0] || ''; // every branch both sides have
    // HEAD, @ and a name only the shell knows, as $(git branch --show-current), stand for the current branch
    const name = target === 'HEAD' || target === '@' || target.startsWith('$') ? current : target;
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
    const [ref] = plainWords(args, ['-m']);
    return ref === 'HEAD' ? onCurrent : named(ref);
  }
  return '';
};

const skipsHooks = ({ subcommand, args }) => {
  const options = args.includes('--') ? args.slice(0, args.indexOf('--')) : args;
  return options.includes('--no-verify') || (subcommand === 'commit' && options.some((word) => /^-[aeqsv]*n/.test(word))); // commit -n is the same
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
  for (const call of require('../monitor/lib/checkout-guard').gitCalls(keepWords(command), cwd)) {
    const dir = ungap(call.dir);
    // a folder that is not there (yet), as after `cd "$DIR"`: the project is that of the session
    const branches = protectedBranches(fs.existsSync(dir) ? dir : cwd);
    if (!branches) continue;
    const git = { subcommand: argumentsOf([call.subcommand])[0], args: argumentsOf(call.rest), dir, command };
    const instead = 'Use agentdesk merge TASK-n.';
    if (skipsHooks(git)) return `Refused by the AgentDesk branch guard: \`git ${git.subcommand}\` with --no-verify skips the checks of this project. ${instead}`;
    if (!branchOf.has(dir)) branchOf.set(dir, currentBranch(dir));
    const branch = changed(git, branches, branchOf.get(dir));
    if (branch) return `Refused by the AgentDesk branch guard: \`git ${git.subcommand}\` would change the protected branch ${branch}. ${instead}`;
    branchOf.set(dir, branchAfter(git, branches, branchOf.get(dir)));
  }
  return '';
};

const main = () => {
  try {
    if (process.env.AGENTDESK_GUARDED_MERGE === '1') return;
    const event = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
    if (event.hook_event_name !== 'PreToolUse' || event.tool_name !== 'Bash') return;
    const command = event.tool_input && event.tool_input.command;
    const reason = typeof command === 'string' ? refusal(command, event.cwd || process.cwd()) : '';
    if (reason) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
  } catch (error) { console.error(`guard-branch: ${error && error.message}`); }
};

if (require.main === module) main();
module.exports = { refusal };
