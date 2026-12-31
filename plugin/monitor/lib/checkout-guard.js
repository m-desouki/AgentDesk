// Rules of the checkout guard (hooks/guard-checkout.js): which git commands in a Bash command would move HEAD or rewrite
// the files of a checkout, and in which directory. While a gate holds that checkout's lock (lib/gate-lock.js dirLockName) such a
// command is refused: the gate would test half-switched files, then fail at the end ("the checkout moved") or, if HEAD came back,
// record a pass for code it never fully ran. It happened: a reviewer ran `git checkout` in the main checkout in the middle of a MAIN gate.
// It reads command text only (quotes dropped, a `cd` earlier in the same command followed), so it guards against mistakes; it is not
// a security boundary. No dependencies besides the shell reader in gate-command.js.
const os = require('os');
const path = require('path');
const { programWords, quotedCommands, quotedWords } = require('./gate-command');
const { oneWord } = require('./plain-name');
const { shownPath } = require('./cli-command');

const ALWAYS = new Set(['checkout', 'switch', 'merge', 'rebase', 'pull', 'cherry-pick', 'revert', 'checkout-index']);
const RESET_MOVES = new Set(['--hard', '--merge', '--keep']); // a plain or --soft reset leaves the files alone
// Commands that rewrite the files or move HEAD except in the forms named here, which only read (TASK-672, audit P7-M2).
const has = (rest, ...words) => rest.some((word) => words.includes(word));
const shortFlag = (rest, letter) => rest.some((word) => /^-[A-Za-z]+$/.test(word) && word.includes(letter));
const READS_ONLY = {
  stash: (rest) => ['list', 'show', 'create'].includes(rest[0]), // push, pop, apply, drop, clear, a bare `git stash`: the files or the stash change
  apply: (rest) => has(rest, '--check', '--stat', '--numstat', '--summary') && !has(rest, '--apply'),
  clean: (rest) => has(rest, '--dry-run') || shortFlag(rest, 'n'),
  restore: (rest) => (has(rest, '--staged') || shortFlag(rest, 'S')) && !has(rest, '--worktree') && !shortFlag(rest, 'W'), // the index only
  bisect: (rest) => ['log', 'view', 'visualize', 'terms', 'help'].includes(rest[0]),
  am: (rest) => has(rest, '--show-current-patch') || rest.some((word) => word.startsWith('--show-current-patch=')),
  commit: (rest) => has(rest, '--dry-run'), // moves HEAD: the gate would fail at its end ("the checkout moved")
  'read-tree': (rest) => !has(rest, '-u'),
};
const GIT_OPTIONS_WITH_VALUE = new Set(['-c', '--namespace', '--exec-path', '--config-env', '--git-dir', '--work-tree']);

const expandHome = (dir) => (dir === '~' ? os.homedir() : dir.startsWith('~/') ? path.join(os.homedir(), dir.slice(2)) : dir);

// A git folder stands for its checkout: `--git-dir=/repo/.git` acts on /repo.
const checkoutOf = (dir) => (path.basename(dir) === '.git' ? path.dirname(dir) : dir);

// The git subcommand of `git ...` words, the directory it acts on (from GIT_DIR / GIT_WORK_TREE in its environment, `-C`, `--git-dir`
// and `--work-tree`) and the words before the subcommand (options: `-c name=value` and the like), or null.
const gitCall = (args, cwd, env = new Map()) => {
  let dir = cwd;
  const named = { '--git-dir': env.get('GIT_DIR'), '--work-tree': env.get('GIT_WORK_TREE') }; // the options win over the environment
  const done = (at) => {
    const tree = named['--work-tree'] !== undefined ? path.resolve(dir, expandHome(named['--work-tree']))
      : named['--git-dir'] !== undefined ? checkoutOf(path.resolve(dir, expandHome(named['--git-dir']))) : dir; // the files, else the repository
    return { subcommand: args[at], rest: args.slice(at + 1), dir: tree, options: args.slice(0, at), env };
  };
  for (let at = 0; at < args.length; at += 1) {
    const word = args[at];
    const [option, joined] = word.startsWith('--') && word.includes('=') ? [word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1)] : [word, undefined];
    if (['-C', '--git-dir', '--work-tree'].includes(option)) {
      const value = joined !== undefined ? joined : args[at + 1] || '.';
      if (option === '-C') dir = path.resolve(dir, expandHome(value)); else named[option] = value;
      if (joined === undefined) at += 1;
      continue;
    }
    if (GIT_OPTIONS_WITH_VALUE.has(word)) { at += 1; continue; }
    if (word.startsWith('-')) continue;
    return done(at);
  }
  return null;
};

const movesHead = ({ subcommand, rest }) => ALWAYS.has(subcommand) || (subcommand === 'reset' && rest.some((word) => RESET_MOVES.has(word)))
  || (Object.hasOwn(READS_ONLY, subcommand) && !READS_ONLY[subcommand](rest));

// The text of every command substitution, `$(...)` or `...` in backticks, outside single quotes and comments, with where it starts:
// [{ at, body }]. Its commands run too, and the reader below sees only the command they are a word of (`echo $(git push)` runs echo).
// A heredoc body is read only when its delimiter is not quoted (`<<EOF`: the shell expands it; `<<'EOF'`: plain text), and there quotes
// are plain characters.
const HEREDOC_START = /^<<(-?)\s*(?:'([^'\n]+)'|"([^"\n]+)"|\\([\w.-]+)|([\w.-]+))/;
const substitutions = (command, plain = false) => {
  const text = String(command || '');
  const found = [];
  const heredocs = []; // waiting for their body, which starts after the next newline
  let quoted = false; // inside double quotes, where a substitution still runs
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\') { i += 1; continue; }
    if (!plain && ch === '"') { quoted = !quoted; continue; }
    if (!plain && !quoted && ch === "'") { const end = text.indexOf("'", i + 1); if (end < 0) break; i = end; continue; }
    if (!plain && !quoted && ch === '#' && (i === 0 || /\s/.test(text[i - 1]))) { const end = text.indexOf('\n', i); if (end < 0) break; i = end - 1; continue; }
    if (!plain && !quoted && ch === '<' && text[i + 1] === '<' && text[i + 2] !== '<' && text[i - 1] !== '<') { // <<< is a here-string
      const heredoc = HEREDOC_START.exec(text.slice(i));
      if (heredoc) { heredocs.push({ word: heredoc[2] || heredoc[3] || heredoc[4] || heredoc[5], tabs: heredoc[1] === '-', expands: Boolean(heredoc[5]) }); i += heredoc[0].length - 1; continue; }
    }
    if (ch === '\n' && heredocs.length && !quoted) {
      for (const { word, tabs, expands } of heredocs.splice(0)) {
        const bodyStart = i + 1;
        for (;;) { // up to the delimiter line
          const end = text.indexOf('\n', i + 1);
          const line = text.slice(i + 1, end < 0 ? text.length : end);
          if ((tabs ? line.replace(/^\t+/, '') : line) === word || end < 0) { if (expands) found.push(...substitutions(text.slice(bodyStart, i + 1), true).map((one) => ({ ...one, at: one.at + bodyStart }))); i = end < 0 ? text.length : end; break; }
          i = end;
        }
      }
      continue;
    }
    if (ch === '`') { const end = text.indexOf('`', i + 1); found.push({ at: i, body: text.slice(i + 1, end < 0 ? text.length : end) }); if (end < 0) break; i = end; continue; }
    if (ch === '$' && text[i + 1] === '(') {
      let depth = 0;
      let end = i + 1;
      for (; end < text.length; end += 1) { if (text[end] === '(') depth += 1; else if (text[end] === ')' && (depth -= 1) === 0) break; }
      found.push({ at: i, body: text.slice(i + 2, end) });
      i = end;
    }
  }
  return found;
};
const MAX_DEPTH = 6;

// $(git branch --show-current) and $(git rev-parse --abbrev-ref HEAD) name the current branch: read as HEAD (`B=$(...); git push origin "$B"`).
// \0: a space inside quotes, as gate-command.js quotedCommands marks it
const CURRENT_BRANCH = /\$\([\s\0]*git[\s\0]+(?:branch[\s\0]+--show-current|rev-parse[\s\0]+--abbrev-ref[\s\0]+HEAD)[\s\0]*\)/g;
const ASSIGNMENT = /^([A-Za-z_]\w*)=([\s\S]*)$/;
// $NAME and ${NAME} replaced by a value the command itself gave earlier (`W=/repo; git -C $W ...`); any other stays as written.
const expand = (word, vars) => word.replace(/\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g, (found, braced, bare) => (vars.has(braced || bare) ? vars.get(braced || bare) : found));

// The git commands of `command` without its substitutions, and where the shell is after it: { calls, dir, vars, exported }.
// vars: plain `NAME=value` and `export NAME=value` commands earlier in the same command; a value from a substitution is not known.
// The folder follows `cd`, `cd -` (back to the one before), `pushd`/`popd` (a stack), and a `( … )` subshell, whose `cd` ends at its `)`
// (TASK-672, audit P7-L9). Parentheses are counted on the text of each simple command: a `$(` opens nothing outside it.
const count = (text, ch) => text.split(ch).length - 1;
const readChain = (command, start) => {
  const calls = [];
  let { dir } = start;
  let prev = start.prev; // the folder `cd -` goes back to; undefined: not known from the command
  let stack = [...(start.stack || [])];
  const subshells = [];
  const vars = new Map(start.vars);
  const exported = new Set(start.exported);
  for (const segment of quotedCommands(command)) {
    const text = segment.trim();
    const opens = /^\(+/.exec(text)?.[0].length || 0;
    const closes = Math.max(0, count(text, ')') - (count(text, '(') - opens));
    for (let i = 0; i < opens; i += 1) subshells.push({ dir, prev, stack: [...stack] });
    const leave = () => { for (let i = 0; i < closes && subshells.length; i += 1) ({ dir, prev, stack } = subshells.pop()); };
    const words = quotedWords(segment.replace(CURRENT_BRANCH, 'HEAD')); // a quoted value with a space is one word (TASK-642)
    const exporting = words[0] === 'export';
    const assigned = exporting ? words.slice(1).filter((word) => !word.startsWith('-')) : words;
    if (assigned.length && assigned.every((word) => ASSIGNMENT.test(word))) {
      for (const word of assigned) {
        const [, name, value] = ASSIGNMENT.exec(word);
        if (/\$\(/.test(value) || value === '') vars.delete(name); else vars.set(name, expand(value, vars)); // `W=`pwd`` arrives as `W=`
        if (exporting) exported.add(name);
      }
      leave();
      continue;
    }
    const programAndArgs = programWords(words);
    const [program, ...rest] = programAndArgs.map((word) => expand(word, vars).replace(/\)+$/, ''));
    if (!program) { leave(); continue; }
    // `NAME=value git ...`: in git's environment only; GIT_DIR and GIT_WORK_TREE are read, exported ones too
    const env = new Map([...exported].filter((name) => vars.has(name)).map((name) => [name, vars.get(name)]));
    for (const word of words.slice(0, words.length - programAndArgs.length)) { const found = ASSIGNMENT.exec(word); if (found) env.set(found[1], expand(found[2], vars)); }
    const to = rest.find((word) => !word.startsWith('-') || word === '-');
    if (program === 'cd') {
      if (to === '-') { if (prev !== undefined) [dir, prev] = [prev, dir]; } else { prev = dir; dir = path.resolve(dir, expandHome(to === undefined ? '~' : to)); }
    } else if (program === 'pushd') {
      if (to !== undefined) { stack.push(dir); prev = dir; dir = path.resolve(dir, expandHome(to)); } else if (stack.length) { const top = stack.pop(); stack.push(dir); prev = dir; dir = top; }
    } else if (program === 'popd') {
      if (stack.length) { prev = dir; dir = stack.pop(); }
    } else if (path.basename(program) === 'git') {
      const call = gitCall(rest, dir, env);
      if (call) calls.push(call);
    }
    leave();
  }
  return { calls, dir, prev, stack, vars, exported };
};

// [{ subcommand, rest, dir, options, env }] for every git command in `command`; cwd: where the command starts. The commands of a substitution
// come first and act in the folder (and with the values) that the commands before it lead to.
const gitCalls = (command, cwd, depth = 0) => {
  const start = typeof cwd === 'object' && cwd ? cwd : { dir: path.resolve(cwd || process.cwd()), vars: new Map(), exported: new Set() };
  const inner = depth < MAX_DEPTH ? substitutions(command).flatMap(({ at, body }) => gitCalls(body, readChain(command.slice(0, at), start), depth + 1)) : [];
  return [...inner, ...readChain(command, start).calls];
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

module.exports = { gitCalls, gitMoves, blockMessage, substitutions };
