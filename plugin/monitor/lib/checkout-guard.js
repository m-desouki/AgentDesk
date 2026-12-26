// Rules of the checkout guard (hooks/guard-checkout.js): which git commands in a Bash command would move HEAD or rewrite
// the files of a checkout, and in which directory. While a gate holds that checkout's lock (lib/gate-lock.js dirLockName) such a
// command is refused: the gate would test half-switched files, then fail at the end ("the checkout moved") or, if HEAD came back,
// record a pass for code it never fully ran. It happened: a reviewer ran `git checkout` in the main checkout in the middle of a MAIN gate.
// It reads command text only (quotes dropped, a `cd` earlier in the same command followed), so it guards against mistakes; it is not
// a security boundary. No dependencies besides the shell reader in gate-command.js.
const os = require('os');
const path = require('path');
const { simpleCommands, wordsOf, programWords } = require('./gate-command');
const { oneWord } = require('./plain-name');
const { shownPath } = require('./cli-command');

const ALWAYS = new Set(['checkout', 'switch', 'merge', 'rebase', 'pull']);
const RESET_MOVES = new Set(['--hard', '--merge', '--keep']); // a plain or --soft reset leaves the files alone
const GIT_OPTIONS_WITH_VALUE = new Set(['-c', '--namespace', '--exec-path', '--config-env']);

const expandHome = (dir) => (dir === '~' ? os.homedir() : dir.startsWith('~/') ? path.join(os.homedir(), dir.slice(2)) : dir);

// The git subcommand of `git ...` words, and the directory it acts on (from `-C` and `--work-tree`), or null.
const gitCall = (args, cwd) => {
  let dir = cwd;
  for (let at = 0; at < args.length; at += 1) {
    const word = args[at];
    if (word === '-C') { dir = path.resolve(dir, expandHome(args[at + 1] || '.')); at += 1; continue; }
    if (word.startsWith('--work-tree=')) { dir = path.resolve(dir, expandHome(word.slice(12))); continue; }
    if (GIT_OPTIONS_WITH_VALUE.has(word)) { at += 1; continue; }
    if (word.startsWith('-')) continue;
    return { subcommand: word, rest: args.slice(at + 1), dir };
  }
  return null;
};

const movesHead = ({ subcommand, rest }) => ALWAYS.has(subcommand) || (subcommand === 'reset' && rest.some((word) => RESET_MOVES.has(word)));

// [{ subcommand, rest, dir }] for every git command in `command`; cwd: where the command starts.
const gitCalls = (command, cwd) => {
  const calls = [];
  let dir = path.resolve(cwd || process.cwd());
  for (const segment of simpleCommands(command)) {
    const [program, ...rest] = programWords(wordsOf(segment));
    if (!program) continue;
    if (program === 'cd' || program === 'pushd') {
      const to = rest.find((word) => !word.startsWith('-'));
      if (to !== undefined || program === 'cd') dir = path.resolve(dir, expandHome(to === undefined ? '~' : to));
      continue;
    }
    if (path.basename(program) !== 'git') continue;
    const call = gitCall(rest, dir);
    if (call) calls.push(call);
  }
  return calls;
};
// The ones that would move HEAD or rewrite files: [{ subcommand, dir }].
const gitMoves = (command, cwd) => gitCalls(command, cwd).filter(movesHead).map(({ subcommand, dir }) => ({ subcommand, dir }));

// The holder comes from a lock file in the state folder: only a word, a quoted path and a real time are taken from it.
const sinceOf = (at) => { const ms = typeof at === 'string' ? Date.parse(at) : NaN; return Number.isNaN(ms) ? '' : `, since ${new Date(ms).toISOString()}`; };
// queued: the gate holds the checkout but waits for the machine lock (lib/machine-lock.js): it is queued, not running yet. The checkout
// stays held all the same: the gate reads the commit after its locks, and the code it then tests must be the code it was asked for.
const blockMessage = (move, holder, { queued = false } = {}) => [
  queued
    ? `Blocked by the AgentDesk checkout guard: gate ${oneWord(holder.task, '?')} holds ${shownPath(holder.target || move.dir)} (pid ${Number(holder.pid)}${sinceOf(holder.at)}): it is queued for the machine lock, not running yet.`
    : `Blocked by the AgentDesk checkout guard: gate ${oneWord(holder.task, '?')} is running in ${shownPath(holder.target || move.dir)} (pid ${Number(holder.pid)}${sinceOf(holder.at)}).`,
  `\`git ${move.subcommand}\` there would change the code ${queued ? 'the gate is about to test' : 'under test while the tests run'}, and the gate would fail or cover the wrong commit.`,
  'Wait until the gate ends (GATE-DONE), or read other commits without moving HEAD: `git show <rev>:<file>`, `git diff <a> <b>`, `git log <rev>`, or use a separate worktree.',
].join(' ');

module.exports = { gitCalls, gitMoves, blockMessage };
