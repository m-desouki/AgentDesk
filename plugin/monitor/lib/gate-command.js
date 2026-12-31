// Does a shell command really START a MAIN gate, or does it only mention one?
// background-jobs.js used to match /verify\.js\s+MAIN/ anywhere in the text, so `pgrep -f "verify.js MAIN"`, a grep of the gate log
// or an `until ! pgrep ...` wait loop became a "MAIN gate" row and a false gate line in the feed.
// This reads the command the way a shell would, roughly: quotes dropped, split into simple commands at && || ; | & and newlines,
// leading VAR=value words, shell keywords and wrappers (cd is its own command; timeout, caffeinate, env, nice, nohup, npx...) skipped.
// What is left must be node running verify.js with MAIN as its first argument, verify.js run directly, or the CLI's `gate MAIN` (`node "<plugin>/cli/agentdesk.js" gate MAIN`).
// It reads text only: a guess for the monitor's rows, never a security check.
const path = require('path');

const KEYWORDS = new Set(['!', '(', '{', 'do', 'then', 'else', 'elif', 'while', 'until', 'if', 'time', 'exec', 'command', 'builtin']);
// wrapper -> its options that take a value (the value is skipped with the option)
const WRAPPERS = { timeout: ['-k', '-s', '--kill-after', '--signal'], gtimeout: ['-k', '-s'], caffeinate: ['-t', '-w'], env: ['-u', '-C', '-S'], nice: ['-n'], nohup: [], npx: ['-p', '--package'], sudo: ['-u'], sh: ['-o'], bash: ['-o'], zsh: ['-o'], dash: ['-o'] };
const SKIPPABLE = /^-|^\d+(?:\.\d+)?[smhd]?$|^[A-Za-z_]\w*=/; // a flag, a duration or pid, an assignment
const GATE_SCRIPT = /^verify(?:\.next)?\.js$/;
const CLI = /^agentdesk(?:\.js)?$/; // `node <plugin>/cli/agentdesk.js`, or a shell function or command of that name

const base = (word) => path.basename(word || '');
// Operators split a command only OUTSIDE quotes: `grep -qE "verify.js (TASK-|MAIN)|deploy\.sh"` is one grep, not a pipe
// that ends in a program called deploy.sh. Quotes and backslashes are dropped in place (PATH="/x:$PATH" stays one assignment
// word); a backtick ends a word. Comments (`# don't wait`) and heredoc bodies are skipped, so an apostrophe in them opens no quote.
// A deploy must never be missed: a command left inside an unterminated quote is read a second time quote-blind, and both readings count.
const OPERATOR = /^(?:&&|\|\||[;|&\n])/;
// An escaped blank (`a\ b`) is part of its word: it stands in the segment as this character, which no split takes for a blank and which
// wordsOf turns back into a space
const BLANK = '\uE000';
const TAB = '\uE001';
const HEREDOC = /^<<(-?)\s*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([\w.-]+))/;
const blindSplit = (text) => String(text || '').replace(/["'\\]/g, '').replace(/`/g, ' ').split(/&&|\|\||[;|&\n]/);
// mark: a space inside quotes becomes QUOTED_SPACE, so that the words of quotedCommands keep a quoted value whole (TASK-642).
const QUOTED_SPACE = '\u0000';
const scanQuotes = (command, { mark = false } = {}) => {
  const text = String(command || '').replace(/`/g, ' ');
  const parts = [];
  const pending = []; // heredoc delimiters waiting for their body, which starts after the next newline
  let current = '';
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = '';
      // as bash: inside double quotes a backslash escapes only $ ` " \ and a newline; before anything else it stays (C:\Users stays whole)
      else if (ch === '\\' && quote === '"' && i + 1 < text.length && '$`"\\\n'.includes(text[i + 1])) { i += 1; if (text[i] !== '\n') current += text[i]; }
      else current += mark && /\s/.test(ch) ? QUOTED_SPACE : ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    // outside quotes a backslash goes and the character after it stays, as a plain character (\; splits nothing, \  stays in its word);
    // a line continuation joins the two lines where it stands (`ma\<newline>in` is main)
    if (ch === '\\') { i += 1; if (i < text.length && text[i] !== '\n') current += mark && /\s/.test(text[i]) ? QUOTED_SPACE : text[i] === ' ' ? BLANK : text[i] === '\t' ? TAB : text[i]; continue; }
    if (ch === '#' && (current === '' || /\s$/.test(current))) { while (i + 1 < text.length && text[i + 1] !== '\n') i += 1; continue; }
    if (ch === '<' && text[i + 1] === '<' && text[i + 2] !== '<' && text[i - 1] !== '<') { // <<< is a here-string, no heredoc
      const heredoc = HEREDOC.exec(text.slice(i));
      if (heredoc) { pending.push({ word: heredoc[2] || heredoc[3] || heredoc[4], tabs: heredoc[1] === '-' }); i += heredoc[0].length - 1; continue; }
    }
    if (ch === '\n' && pending.length) {
      parts.push(current); current = '';
      for (const { word, tabs } of pending.splice(0)) {
        for (;;) { // skip the body up to the delimiter line
          const end = text.indexOf('\n', i + 1);
          const line = text.slice(i + 1, end < 0 ? text.length : end);
          i = end < 0 ? text.length : end;
          if ((tabs ? line.replace(/^\t+/, '') : line) === word || end < 0) break;
        }
      }
      continue;
    }
    const operator = OPERATOR.exec(text.slice(i, i + 2));
    if (operator) { parts.push(current); current = ''; i += operator[0].length - 1; continue; }
    current += ch;
  }
  parts.push(current);
  return { parts, unterminated: Boolean(quote) };
};
const splitOutsideQuotes = (command, options) => {
  try {
    const { parts, unterminated } = scanQuotes(command, options);
    return unterminated ? [...parts, ...blindSplit(command)] : parts;
  } catch { return blindSplit(command); }
};
// The texts a command runs inside itself: $( … ), backticks, and ( … ) subshells. Quoted text is not looked into, except for $( ) and
// backticks in double quotes, which a shell runs; comments and heredoc bodies are skipped. An array `x=( … )` is no command.
const substitutions = (command) => {
  const text = String(command || '');
  const found = [];
  const open = []; // { close, quote (to go back to), from }
  const pending = [];
  let quote = '';
  const enter = (close, from) => { open.push({ close, quote, from }); quote = ''; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const top = open[open.length - 1];
    if (quote === "'") { if (ch === "'") quote = ''; continue; }
    if (ch === '\\') { i += 1; continue; }
    if (top && ch === top.close && !quote) { open.pop(); found.push(text.slice(top.from, i)); quote = top.quote; continue; }
    if (ch === '$' && text[i + 1] === '(') { enter(')', i + 2); i += 1; continue; }
    if (ch === '`') { enter('`', i + 1); continue; }
    if (quote) { if (ch === '"') quote = ''; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(') { if (text[i - 1] === '=') enter(')', text.length); else enter(')', i + 1); continue; }
    if (ch === '#' && (i === 0 || /\s/.test(text[i - 1]))) { while (i + 1 < text.length && text[i + 1] !== '\n') i += 1; continue; }
    if (ch === '<' && text[i + 1] === '<' && text[i + 2] !== '<') {
      const heredoc = HEREDOC.exec(text.slice(i));
      if (heredoc) { pending.push({ word: heredoc[2] || heredoc[3] || heredoc[4], tabs: heredoc[1] === '-' }); i += heredoc[0].length - 1; continue; }
    }
    if (ch === '\n') {
      for (const { word, tabs } of pending.splice(0)) {
        for (;;) {
          const end = text.indexOf('\n', i + 1);
          const line = text.slice(i + 1, end < 0 ? text.length : end);
          i = end < 0 ? text.length : end;
          if ((tabs ? line.replace(/^\t+/, '') : line) === word || end < 0) break;
        }
      }
    }
  }
  return found.filter((part) => part.trim());
};
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
// Where a shell's program text starts in `words` (after `-c`, `-lc`, or `-l -c` and `-o pipefail -c`), or -1.
const scriptAt = (words, shell) => {
  for (let at = shell + 1; /^[-+]/.test(words[at] || ''); at += /^[-+]\w*[oO]$/.test(words[at]) ? 2 : 1) {
    if (/^-\w*c\w*$/.test(words[at])) return at + 1;
  }
  return -1;
};
const MAX_SHELL_DEPTH = 6;
// `bash -lc "cd x && npm run deploy"`: the quoted program text of a shell is read again as commands of its own, as deep as it nests.
const simpleCommands = (command, depth = 0) => [...splitOutsideQuotes(command).flatMap((segment) => {
  const words = segment.split(/\s+/).filter(Boolean);
  const shell = words.findIndex((word) => SHELLS.has(base(word)));
  const at = depth < MAX_SHELL_DEPTH && shell >= 0 ? scriptAt(words, shell) : -1;
  const script = at >= 0 ? words.slice(at).join(' ') : '';
  return script ? [segment, ...simpleCommands(script, depth + 1)] : [segment];
}), ...(depth < MAX_SHELL_DEPTH ? substitutions(command).flatMap((inner) => simpleCommands(inner, depth + 1)) : [])];
// The same, with each space inside quotes kept as QUOTED_SPACE: split such a segment with quotedWords. For the guards that read a
// value with a space (`git -c user.name="A B" push`, `gh api -f query="mutation { … }"`).
const quotedCommands = (command, depth = 0) => splitOutsideQuotes(command, { mark: true }).flatMap((segment) => {
  const words = segment.split(/\s+/).filter(Boolean);
  const shell = words.findIndex((word) => SHELLS.has(base(word)));
  const at = depth < MAX_SHELL_DEPTH && shell >= 0 ? scriptAt(words, shell) : -1;
  const script = at >= 0 ? words.slice(at).join(' ').split(QUOTED_SPACE).join(' ') : '';
  return script ? [segment, ...quotedCommands(script, depth + 1)] : [segment];
});
const quotedWords = (segment) => segment.split(/\s+/).map((word) => word.split(QUOTED_SPACE).join(' ').replace(/^[({]+/, '')).filter(Boolean);
const wordsOf = (segment) => segment.split(/\s+/).map((word) => word.replace(/^[({]+/, '').replaceAll(BLANK, ' ').replaceAll(TAB, '\t')).filter(Boolean);

// The words of a simple command from its real program on: assignments, keywords and wrappers (with their options) removed.
const programWords = (words) => {
  let at = 0;
  for (;;) {
    const word = words[at];
    if (word === undefined) return [];
    if (/^[A-Za-z_]\w*=/.test(word) || KEYWORDS.has(word)) { at += 1; continue; }
    const takesValue = WRAPPERS[base(word)];
    if (!takesValue) return words.slice(at);
    at += 1;
    // env takes any NAME=value before its program, whatever the name (`env A\&=b git merge`)
    const isEnv = base(word) === 'env';
    while (words[at] !== undefined && (SKIPPABLE.test(words[at]) || (isEnv && /^[^=]+=/.test(words[at])))) at += takesValue.includes(words[at]) ? 2 : 1;
  }
};

const firstArgument = (words) => words.find((word) => !word.startsWith('-'));

const NODE = /^node(?:js)?$/;
// The arguments of an AgentDesk CLI call, or null. Quotes are gone by now, so a plugin path with a space in it is several words:
// under node the CLI is looked for by its file name, not only in the first word.
const cliArguments = ([program, ...rest]) => {
  if (CLI.test(base(program))) return rest;
  const at = NODE.test(base(program)) ? rest.findIndex((word) => /\.js$/.test(word) && CLI.test(base(word))) : -1;
  return at >= 0 ? rest.slice(at + 1) : null;
};

const runsMainGate = (words) => {
  const [program, ...rest] = programWords(words);
  if (!program) return false;
  const name = base(program);
  if (GATE_SCRIPT.test(name)) return firstArgument(rest) === 'MAIN';
  const cli = cliArguments([program, ...rest]);
  if (cli) return cli[0] === 'gate' && firstArgument(cli.slice(1)) === 'MAIN';
  if (NODE.test(name)) {
    const script = rest.findIndex((word) => !word.startsWith('-'));
    return script >= 0 && GATE_SCRIPT.test(base(rest[script])) && firstArgument(rest.slice(script + 1)) === 'MAIN';
  }
  return false;
};

const startsMainGate = (command) => simpleCommands(command).some((segment) => runsMainGate(wordsOf(segment)));

// Does a command really START a deploy? Same reading as the MAIN gate: `npm run deploy ...` (pnpm, yarn too), a deploy script
// (deploy.js, deploy-x.sh ...) run directly or by node/python/a shell, or the CLI's `deploy-run`. A wait loop such as
// `until ! pgrep -f "npm run deploy"` only mentions one (it once became a deploy row, then a false "deploy failed").
const DEPLOY_SCRIPT = /^deploy(?:-[\w.]+)?\.(?:sh|js|mjs|cjs|py)$/;
const PACKAGE_RUNNERS = new Set(['npm', 'pnpm', 'yarn']);
const INTERPRETERS = /^(?:node|nodejs|python\d*(?:\.\d+)?)$/;

const runsDeploy = (words) => {
  const [program, ...rest] = programWords(words);
  if (!program) return false;
  const name = base(program);
  if (DEPLOY_SCRIPT.test(name)) return true;
  const cli = cliArguments([program, ...rest]);
  if (cli) return cli[0] === 'deploy-run';
  if (INTERPRETERS.test(name)) { const script = firstArgument(rest); return Boolean(script) && DEPLOY_SCRIPT.test(base(script)); }
  if (PACKAGE_RUNNERS.has(name)) {
    const run = rest.findIndex((word) => word === 'run' || word === 'run-script');
    return run >= 0 && /^deploy\b/.test(firstArgument(rest.slice(run + 1)) || '');
  }
  return false;
};

const startsDeploy = (command) => simpleCommands(command).some((segment) => runsDeploy(wordsOf(segment)));

// Does a command run one of the project's gate lanes directly (`npm run verify`, `npm run verify:fast`: gate.lanes[*].command), not through
// verify.js? A task agent runs it in its own worktree; such a run once had no row. Compared word by word from the real
// program on, so `npm run verify:fast` is not `npm run verify`, and `cd wt && npm run verify` and `timeout 600 npm run verify` both count.
const runsLane = (words, laneWords) => {
  const program = programWords(words).map((word) => word.replace(/^[({]+/, ''));
  return laneWords.length > 0 && program.length >= laneWords.length && laneWords.every((word, i) => program[i] === word);
};
const startsLaneCommand = (command, laneCommands = []) => {
  const lanes = laneCommands.map((lane) => wordsOf(String(lane || '').replace(/["'\\]/g, ''))).filter((words) => words.length);
  return lanes.length > 0 && simpleCommands(command).some((segment) => lanes.some((laneWords) => runsLane(wordsOf(segment), laneWords)));
};

module.exports = { startsMainGate, startsDeploy, startsLaneCommand, simpleCommands, wordsOf, programWords, quotedCommands, quotedWords };
