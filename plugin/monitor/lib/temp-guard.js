// Scripts run from a shared temp folder: another session or program writes there too, so the file that runs may not be the one the
// agent means (TASK-472: outside the sandbox $TMPDIR is the user's one temp folder, and an agent ran another session's fix.py).
// Shared: a temp folder itself, not a folder inside it. Reads the command's words only, so it warns and never refuses.
const path = require('path');
const { commandsOf } = require('./role-line');
const { unwrap } = require('./kill-guard');

const MAX_COMMAND = 8192; // commandsOf is slow on a long run of "$((": 64 KB of it took 7.5 s
const MAX_FOLDER = 4096; // TMPDIR=$TMPDIR$TMPDIR doubles it each time: 24 of them took 9 s
const INTERPRETERS = /^(?:node|python(?:\d(?:\.\d+)?)?|bash|sh|zsh|dash|ruby|perl|php|deno|bun|source|\.)$/;
const PROGRAM_READERS = /^(?:g?sed|[gmn]?awk)$/; // run a script named with -f
const INLINE = /^(?:-[a-z]*[ce]|-m|--eval|--print|-p)$/; // the program is in the command or a module: no script file is named
const SHARED = /^(?:\/tmp(?:\/claude(?:-\d+)?)?|\/var\/folders\/[^/]+\/[^/]+\/T)$/;
const TMPDIR_REF = /\$\{TMPDIR(?::?-[^}]*)?\}|\$TMPDIR(?![A-Za-z0-9_])/g;

// One spelling per folder: no /private in front (macOS links it), no slash at the end.
const plain = (folder) => path.posix.normalize(folder).replace(/^\/private(?=\/(?:tmp|var)(?:\/|$))/, '').replace(/(?!^)\/+$/, '');

// The script a simple command runs, as it is written; '' when it runs none.
const scriptOf = (argv) => {
  const [head, ...args] = argv;
  const tool = head.slice(head.lastIndexOf('/') + 1);
  if (PROGRAM_READERS.test(tool)) { const at = args.indexOf('-f'); return at === -1 ? '' : args[at + 1] || ''; }
  if (INTERPRETERS.test(tool)) {
    if ((tool === 'deno' || tool === 'bun') && args[0] === 'run') args.shift();
    for (const arg of args) {
      if (INLINE.test(arg)) return '';
      if (!arg.startsWith('-')) return arg;
    }
    return '';
  }
  return head.includes('/') ? head : '';
};

// The scripts of a command that sit directly in a shared temp folder, as the command names them.
// env: the hook's own, whose TMPDIR is the shared folder outside the sandbox.
const sharedScripts = (command, { cwd = '', env = process.env } = {}) => {
  const own = env.TMPDIR ? plain(env.TMPDIR) : '';
  const isShared = (folder) => { const at = plain(folder); return SHARED.test(at) || at === own; };
  let tmpdir = `${own || '/tmp'}`; // what $TMPDIR stands for; the command can set its own
  let here = cwd || null;
  const outer = [];
  // An absolute path, or null when its folder cannot be read (another variable).
  const placed = (word) => {
    const named = word.replace(TMPDIR_REF, () => `${tmpdir}/`).replace(/\/{2,}/g, '/');
    if (path.posix.dirname(named).includes('$')) return null;
    if (path.posix.isAbsolute(named)) return path.posix.normalize(named);
    return here === null ? null : path.posix.join(here, named);
  };
  // The same for a folder, whose last part must be readable too.
  const folderOf = (word) => { const at = placed(word); return at && at.length <= MAX_FOLDER && !at.includes('$') ? at.replace(/(?!^)\/+$/, '') : null; };
  const found = [];
  for (const { paren, words } of commandsOf(String(command).slice(0, MAX_COMMAND))) {
    if (paren === '(') outer.push([here, tmpdir]);
    else if (paren === ')') { if (outer.length) [here, tmpdir] = outer.pop(); }
    if (paren) continue;
    const { argv } = unwrap(words);
    if (!argv.length || argv[0] === 'export') { // an assignment that stays for the rest of the line
      const set = words.filter((word) => word.startsWith('TMPDIR=')).pop();
      if (set) tmpdir = folderOf(set.slice('TMPDIR='.length)) || tmpdir;
      continue;
    }
    if (argv[0] === 'cd') { here = argv.length === 2 ? folderOf(argv[1]) : null; continue; }
    const script = scriptOf(argv);
    const file = script && placed(script);
    if (file && isShared(path.posix.dirname(file))) found.push(script);
  }
  return [...new Set(found)];
};

const warningText = (scripts) => `Warning from AgentDesk: this command runs ${scripts.slice(0, 3).join(', ')} from a shared temp folder, which other sessions and programs write to as well, so the file may not be yours. Do not run a file you found there. Keep your files in a folder of your own, named after your task, and run them by their full path. If the command already ran, check what it changed (git status).`;

module.exports = { sharedScripts, warningText };
