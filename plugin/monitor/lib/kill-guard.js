// Pure rules for the kill guard (hooks/guard-kill.js): does this shell command kill processes of a running gate?
// No process, file or network access in here: the hook passes the process list and the gate pids in, the tests pass fake ones.
//
// Why (docs/KNOWN-ISSUES.md, item 6): an agent "cleaned up leftover headless Chrome" with a kill by name while a gate
// was running. The janitor would have left that Chrome alone (PROTECTED: running gate); the agent's own kill did not ask the janitor.
//
// What is refused while a gate runs:
//   - a kill by name or pattern (pkill, killall, or pgrep / pidof / `ps | grep` feeding a kill) whose pattern
//       a) is only a generic browser / node name ("chrome", "Chromium", "node", "Google Chrome for Testing", "next dev" ...), or
//       b) matches a process in the gate's tree right now;
//   - `kill <pid>` of a process in the gate's tree (what the janitor marks PROTECTED "running gate"), or of an ancestor of the gate;
//   - `kill -1` (every process of the user);
//   - (0.2.42) SIGKILL of the gate's own verify.js in any form: `kill -9 <pid>`, `kill -9 -<pid>` (its group), `pkill -9 -f verify.js`,
//     `kill -9 $(pgrep -f verify.js)`, `pgrep -f verify.js | xargs kill -9`. KILL cannot be caught, so the test tree is orphaned;
//   - (0.2.42) every kill by port (`lsof -ti:PORT | xargs kill`, `kill $(lsof -t -i :PORT)`, `fuser -k PORT/tcp`). The guard reads no
//     sockets, so it cannot tell whose port it is, and a gate's fixture and Next servers listen on ports too: refusing them all while a
//     gate runs is the simple rule that is never wrong in the dangerous direction. The pid kept at start is always the better handle.
// What is never refused: a kill of a pid outside the gate's tree (the agent's own server or browser), a pid the guard cannot read
// (`kill $PID`, `kill %1`), a pattern that names something specific and matches nothing of the gate, and a kill of the gate's own
// verify.js process with a catchable signal (that is stopping the gate on purpose, and verify.js takes its tree down cleanly).
// This is a guard against mistakes, not a security boundary: a command hidden in a script file is not seen.

const { oneWord, inQuotes } = require('./plain-name');
const baseName = (token) => String(token).slice(String(token).lastIndexOf('/') + 1);

// Lines of a here-document are data (a commit message, a file being written), not commands; except when a shell runs them:
// `bash <<'EOF'`, `sh -s <<EOF`, `cat <<EOF | bash` (TASK-672, audit P3-F14). Then the body stays and is read as commands.
const SHELL_WORD = /^(?:ba|z|da)?sh$/;
const runsBody = (before, after) => {
  const words = before.split(/[;&|(]/).pop().trim().split(/\s+/).filter(Boolean);
  const { argv } = unwrap(words);
  if (argv.length && SHELL_WORD.test(baseName(argv[0]))) return true;
  const piped = /\|\s*([^|;&]*)/.exec(after);
  if (!piped) return false;
  const next = unwrap(piped[1].trim().split(/\s+/).filter(Boolean)).argv;
  return next.length > 0 && SHELL_WORD.test(baseName(next[0]));
};
const stripHeredocs = (text) => {
  const out = [];
  let until = null;
  for (const line of String(text).split('\n')) {
    if (until !== null) {
      if ((until.tabs ? line.replace(/^\t+/, '') : line) === until.word) until = null; else if (until.keep) out.push(line);
      continue;
    }
    out.push(line);
    const m = /<<(-?)\s*(?:'([^']+)'|"([^"]+)"|\\?([A-Za-z_][\w.-]*))/.exec(line.replace(/<<</g, '   '));
    if (m) until = { tabs: Boolean(m[1]), word: m[2] || m[3] || m[4], keep: runsBody(line.slice(0, m.index), line.slice(m.index + m[0].length)) };
  }
  return out.join('\n');
};

// Shell text -> simple commands, each a list of words. Quotes are honoured, `$( )` and backticks open a command of their own (also
// inside double quotes), redirections are dropped. Good enough to find the kill commands; it is not a shell.
const splitCommands = (text) => {
  const src = stripHeredocs(text);
  const commands = [];
  let words = [];
  let cur = null;
  let skipWord = false;
  const stack = ['top']; // top | sub | tick: command context; single | double: inside quotes
  const endWord = () => {
    if (cur === null) return;
    if (skipWord) skipWord = false; else words.push(cur);
    cur = null;
  };
  const endCommand = () => { endWord(); skipWord = false; if (words.length) commands.push(words); words = []; };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    const ctx = stack[stack.length - 1];
    if (ctx === 'single') { if (ch === "'") stack.pop(); else cur += ch; continue; }
    if (ch === '\\' && i + 1 < src.length) { if (src[i + 1] !== '\n') cur = (cur ?? '') + src[i + 1]; i++; continue; }
    if (ch === '$' && src[i + 1] === '(') { endCommand(); stack.push('sub'); i++; continue; }
    if (ch === '`') { endCommand(); if (ctx === 'tick') stack.pop(); else stack.push('tick'); continue; }
    if (ctx === 'double') { if (ch === '"') stack.pop(); else cur = (cur ?? '') + ch; continue; }
    if (ch === "'") { cur = cur ?? ''; stack.push('single'); continue; }
    if (ch === '"') { cur = cur ?? ''; stack.push('double'); continue; }
    if (ch === ' ' || ch === '\t') { endWord(); continue; }
    if (ch === '\n' || ch === ';' || ch === '|' || ch === '&' || ch === '(') { endCommand(); continue; }
    if (ch === ')') { endCommand(); if (ctx === 'sub') { stack.pop(); if (stack[stack.length - 1] === 'double') cur = ''; } continue; }
    if (ch === '#' && cur === null) { while (i < src.length && src[i] !== '\n') i++; i--; continue; }
    if (ch === '<' || ch === '>') {
      if (cur !== null && /^\d*$/.test(cur)) cur = null; else endWord(); // `2>` : the 2 is a file descriptor, not a word
      while ('<>&'.includes(src[i + 1] || ' ') && src[i + 1]) i++;
      skipWord = true;
      continue;
    }
    cur = (cur ?? '') + ch;
  }
  endCommand();
  return commands;
};

const WRAPPERS = new Set(['sudo', 'command', 'exec', 'nohup', 'time', 'builtin', 'env', '!', '{', '}', 'then', 'do', 'else', 'if', 'elif', 'while', 'until', 'nice']);
const WRAPPER_VALUE_OPTS = {
  sudo: new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-R', '-T', '-U', '-r', '-t']),
  env: new Set(['-u', '-C', '-S', '-P']),
  nice: new Set(['-n']),
  exec: new Set(['-a']),
  command: new Set(),
  time: new Set(['-f', '-o']),
  nohup: new Set(),
};
const XARGS_VALUE_OPTS = new Set(['-I', '-n', '-P', '-L', '-s', '-d', '-E', '-J', '-R', '-S']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);

// The words of a simple command with what only wraps it removed: `FOO=1 sudo timeout 5 xargs -n1 kill -9` -> [kill, -9].
// viaXargs: the real arguments come from a pipe, so they are not in the text.
const unwrap = (words) => {
  let rest = [...words];
  let viaXargs = false;
  for (let guard = 0; guard < 12 && rest.length; guard++) {
    const head = baseName(rest[0]);
    if (/^[A-Za-z_]\w*=/.test(rest[0]) || WRAPPERS.has(head)) {
      rest = rest.slice(1);
      // the wrapper's own options go too: `sudo -n pkill`, `env -u X killall`, `nice -n 5 pkill` (TASK-672, audit P3-F15)
      const values = WRAPPER_VALUE_OPTS[head];
      if (!values) continue;
      while (rest.length && rest[0].startsWith('-') && rest[0] !== '-') {
        if (rest[0] === '--') { rest = rest.slice(1); break; }
        if (head === 'command' && /^-[a-zA-Z]*[vV]/.test(rest[0])) return { argv: [], viaXargs }; // `command -v pkill` only looks it up
        rest = rest.slice(values.has(rest[0]) ? 2 : 1);
      }
      continue;
    }
    if (head === 'timeout') { rest = rest.slice(1); while (rest.length && rest[0].startsWith('-')) rest = rest.slice(/^-[ks]$/.test(rest[0]) ? 2 : 1); rest = rest.slice(1); continue; }
    if (head === 'xargs') {
      viaXargs = true;
      rest = rest.slice(1);
      while (rest.length && rest[0].startsWith('-')) rest = rest.slice(XARGS_VALUE_OPTS.has(rest[0]) ? 2 : 1);
      continue;
    }
    break;
  }
  return { argv: rest, viaXargs };
};

const SIGNAL_WORD = /^(?:\d+|(?:SIG)?[A-Z][A-Z0-9]{1,8})$/;
// KILL cannot be caught: verify.js never gets to take its own test tree down (0.2.41).
const isHard = (name) => /^(?:SIG)?KILL$|^9$/i.test(String(name || '').replace(/^-/, ''));
const PGREP_VALUE_OPTS = new Set(['-u', '-U', '-g', '-G', '-t', '-s', '-F', '-d', '-c', '-r', '--signal', '--pidfile', '--ns', '--nslist', '--euid', '--uid', '--group', '--pgroup', '--terminal', '--session', '--delimiter', '--runstates']);

// pkill / pgrep arguments -> { pattern, full, exact, icase, invert, parent, hard }. parent: '' (none), a pid, or NaN (not readable: `$$`).
// hard: the signal is KILL (`-9`, `-KILL`, `--signal KILL`).
const parsePgrep = (args) => {
  const found = { pattern: '', full: false, exact: false, icase: false, invert: false, parent: '', hard: false };
  let optionsEnded = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (optionsEnded || !arg.startsWith('-') || arg === '-') { if (!found.pattern) found.pattern = arg; continue; }
    if (arg === '--') { optionsEnded = true; continue; }
    if (arg === '-P' || arg === '--parent') { found.parent = Number.parseInt(args[++i], 10); continue; }
    if (arg.startsWith('--parent=')) { found.parent = Number.parseInt(arg.slice(9), 10); continue; }
    if (arg === '--signal') { found.hard = isHard(args[++i]); continue; }
    if (arg.startsWith('--signal=')) { found.hard = isHard(arg.slice(9)); continue; }
    if (PGREP_VALUE_OPTS.has(arg)) { i++; continue; }
    if (arg === '--full') { found.full = true; continue; }
    if (arg === '--exact') { found.exact = true; continue; }
    if (arg === '--ignore-case') { found.icase = true; continue; }
    if (arg === '--inverse') { found.invert = true; continue; }
    if (arg.startsWith('--')) continue; // a long option we do not need
    if (SIGNAL_WORD.test(arg.slice(1))) { found.hard = isHard(arg); continue; } // the signal (-9, -KILL)
    for (const flag of arg.slice(1)) {
      if (flag === 'f') found.full = true;
      else if (flag === 'x') found.exact = true;
      else if (flag === 'i') found.icase = true;
      else if (flag === 'v') found.invert = true;
    }
  }
  return found;
};

const KILLALL_VALUE_OPTS = new Set(['-u', '-t', '-c', '-d', '--user', '--signal', '-o', '-y', '--older-than', '--younger-than']);
// killall arguments -> { names, regex, icase }
const parseKillall = (args) => {
  const found = { names: [], regex: false, icase: false };
  let optionsEnded = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (optionsEnded || !arg.startsWith('-') || arg === '-') { found.names.push(arg); continue; }
    if (arg === '--') { optionsEnded = true; continue; }
    if (KILLALL_VALUE_OPTS.has(arg)) { i++; continue; }
    // `-s` takes a signal on Linux and nothing on macOS (show only): the next word decides
    if (arg === '-s') { if (SIGNAL_WORD.test(args[i + 1] || '')) i++; continue; }
    if (arg === '-m' || arg === '-r' || arg === '--regexp') { found.regex = true; continue; }
    if (arg === '-I' || arg === '--ignore-case') { found.icase = true; continue; }
  }
  return found;
};

// kill arguments -> { pids, groups, everything, unreadable }. `kill -9 123`: the first dash word is the signal; after it (or after
// `--`) a negative number is a process group.
const parseKill = (args) => {
  const found = { pids: [], groups: [], everything: false, unreadable: false, hard: false };
  let signalSeen = false;
  let optionsEnded = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!optionsEnded && arg === '--') { optionsEnded = true; signalSeen = true; continue; }
    const long = !optionsEnded && !signalSeen && arg.match(/^--signal(?:=(.*))?$/);
    if (long) { if (long[1] === undefined) i++; found.hard = isHard(long[1] === undefined ? args[i] : long[1]); signalSeen = true; continue; }
    const attached = !optionsEnded && !signalSeen && arg.match(/^-[sn](\w+)$/);
    if (attached) { found.hard = isHard(attached[1]) || isHard(arg); signalSeen = true; continue; } // -sKILL, -n9, and -sigkill (lowercase -SIGKILL)
    if (!optionsEnded && !signalSeen && (arg === '-s' || arg === '-n')) { found.hard = isHard(args[i + 1]); i++; signalSeen = true; continue; }
    if (!optionsEnded && !signalSeen && arg === '-l') return found; // lists signal names, kills nothing
    if (!optionsEnded && !signalSeen && arg.startsWith('-')) { found.hard = isHard(arg); signalSeen = true; continue; }
    signalSeen = true;
    if (/^\d+$/.test(arg)) { found.pids.push(Number(arg)); continue; }
    if (arg === '-1') { found.everything = true; continue; }
    if (/^-\d+$/.test(arg)) { found.groups.push(Number(arg.slice(1))); continue; }
    found.unreadable = true; // $PID, %1, a name: not something this guard can judge
  }
  return found;
};

// grep arguments -> { pattern, icase } or null (`grep -v x` only removes lines: not what selects the victims).
const parseGrep = (args) => {
  const found = { pattern: '', icase: false, full: true, exact: false, invert: false, parent: '' };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-e' || arg === '--regexp') { found.pattern = found.pattern || args[++i] || ''; continue; }
    if (!arg.startsWith('-') || arg === '-') { if (!found.pattern) found.pattern = arg; continue; }
    if (arg.startsWith('--')) { if (arg === '--ignore-case') found.icase = true; if (arg === '--invert-match') return null; continue; }
    if (arg.includes('v')) return null;
    if (arg.includes('i')) found.icase = true;
  }
  return found.pattern ? found : null;
};

// Everything in a command line that kills, or that selects what a kill in the same line gets.
//   byPattern: [{ tool, pattern, full, exact, icase, invert, parent, hard }]   pkill, or pgrep / `ps | grep` / pidof when a kill is in the line
//              (hard on a finder: a kill in the line sends KILL, so whatever it found gets KILL)
//   byName:    [{ tool: 'killall', name, regex, icase }]
//   pids, groups: numbers given to kill (hardPids, hardGroups: with KILL);  everything: `kill -1`
//   byPort:    ['lsof -ti:3000', 'fuser -k 3000/tcp']   a kill that picks its victims by port (0.2.42)
const analyze = (text, depth = 0) => {
  const found = { byPattern: [], byName: [], pids: [], hardPids: [], groups: [], hardGroups: [], byPort: [], everything: false, hasKill: false, hardKill: false };
  const finders = [];
  const portFinders = [];
  let hasPs = false;
  const merge = (inner) => {
    found.byPattern.push(...inner.byPattern); found.byName.push(...inner.byName); found.pids.push(...inner.pids); found.hardPids.push(...inner.hardPids); found.groups.push(...inner.groups);
    found.hardGroups.push(...inner.hardGroups); found.byPort.push(...inner.byPort);
    found.everything = found.everything || inner.everything; found.hasKill = found.hasKill || inner.hasKill; found.hardKill = found.hardKill || inner.hardKill;
  };
  for (const words of splitCommands(text)) {
    const { argv } = unwrap(words);
    if (!argv.length) continue;
    const tool = baseName(argv[0]);
    const args = argv.slice(1);
    if (SHELLS.has(tool) && depth < 3) {
      const at = args.findIndex((arg) => /^-[a-z]*c$/.test(arg));
      if (at >= 0 && args[at + 1]) merge(analyze(args[at + 1], depth + 1));
    } else if (tool === 'eval' && depth < 3) {
      merge(analyze(args.join(' '), depth + 1));
    } else if (tool === 'pkill') {
      found.hasKill = true;
      const parsed = parsePgrep(args);
      found.hardKill = found.hardKill || parsed.hard;
      found.byPattern.push({ tool, ...parsed });
    } else if (tool === 'killall') {
      found.hasKill = true;
      const parsed = parseKillall(args);
      for (const name of parsed.names) found.byName.push({ tool, name, regex: parsed.regex, icase: parsed.icase });
    } else if (tool === 'kill') {
      found.hasKill = true;
      const parsed = parseKill(args);
      found.pids.push(...parsed.pids); found.groups.push(...parsed.groups);
      if (parsed.hard) { found.hardKill = true; found.hardPids.push(...parsed.pids); found.hardGroups.push(...parsed.groups); }
      found.everything = found.everything || parsed.everything;
    } else if (tool === 'pgrep') {
      finders.push({ tool, ...parsePgrep(args) });
    } else if (tool === 'pidof') {
      for (const name of args.filter((arg) => !arg.startsWith('-'))) finders.push({ tool, pattern: name, full: false, exact: true, icase: false, invert: false, parent: '' });
    } else if (tool === 'grep' || tool === 'egrep' || tool === 'rg') {
      const parsed = parseGrep(args);
      if (parsed) finders.push({ tool: 'grep', ...parsed });
    } else if (tool === 'ps') {
      hasPs = true;
    } else if (tool === 'lsof' && args.some((arg) => /^-\w*i/.test(arg)) && args.some((arg) => /^-[a-z]*t/.test(arg))) { // -t prints bare pids: only then can it feed a kill
      portFinders.push(`lsof ${args.join(' ')}`); // `lsof -ti:3000`, `lsof -t -i :3000`: pids by port
    } else if (tool === 'fuser' && args.some((arg) => /^-\w*k/.test(arg))) {
      found.hasKill = true; // `fuser -k 3000/tcp` kills whatever holds the port
      found.byPort.push(`fuser ${args.join(' ')}`);
    }
  }
  // A finder only matters when its output can reach a kill in the same line; a grep only when it reads a process list.
  if (found.hasKill) found.byPattern.push(...finders.filter((finder) => finder.tool !== 'grep' || hasPs).map((finder) => ({ ...finder, hard: found.hardKill })));
  if (found.hasKill) found.byPort.push(...portFinders);
  return found;
};

// A pattern made only of these words names "every browser" or "every node", never one process the agent started.
const CORE_WORDS = new Set(['chrome', 'chromium', 'headless', 'node', 'nodejs', 'npm', 'npx', 'next', 'playwright', 'puppeteer']);
const FILLER_WORDS = new Set(['google', 'for', 'testing', 'helper', 'renderer', 'gpu', 'shell', 'canary', 'app', 'server', 'dev', 'test', 'start', 'run', 'js', 'bin', 'remote', 'debugging', 'pipe', 'port']);
const isGenericPattern = (pattern) => {
  const words = String(pattern).toLowerCase().replace(/\[(\w)\]/g, '$1').split(/[^a-z0-9]+/).filter(Boolean);
  return words.length > 0 && words.some((word) => CORE_WORDS.has(word)) && words.every((word) => CORE_WORDS.has(word) || FILLER_WORDS.has(word));
};

const COMM_WIDTH = 15; // Linux keeps 15 characters of the name, macOS 16: a longer name is compared by its start as well
const toRegExp = (pattern, icase) => { try { return new RegExp(pattern, icase ? 'i' : ''); } catch { return null; } };
const sameText = (a, b, icase) => (icase ? a.toLowerCase() === b.toLowerCase() : a === b);
const sameName = (name, wanted, icase) => sameText(name, wanted, icase) || (wanted.length >= COMM_WIDTH && sameText(name.slice(0, wanted.length), wanted, icase)) || (name.length > COMM_WIDTH && sameText(name.slice(0, COMM_WIDTH), wanted, icase));

// Would this pkill / pgrep / grep pattern pick this process? proc: { pid, ppid, name, command }
const patternPicks = (rule, proc) => {
  if (Number.isInteger(rule.parent) && proc.ppid !== rule.parent) return false;
  if (!rule.pattern) return Number.isInteger(rule.parent); // `pkill -P 123`: every child of 123
  const text = rule.full ? proc.command : proc.name;
  let hit;
  if (rule.exact) hit = rule.full ? sameText(text, rule.pattern, rule.icase) : sameName(text, rule.pattern, rule.icase);
  else { const re = toRegExp(rule.pattern, rule.icase); hit = re ? re.test(text) : text.includes(rule.pattern); }
  return rule.invert ? !hit : hit;
};
const namePicks = (rule, proc) => {
  if (rule.regex) { const re = toRegExp(rule.name, rule.icase); return re ? re.test(proc.name) : false; }
  return sameName(proc.name, rule.name, rule.icase);
};

// procs: [{ pid, ppid, name, command }] -> the gate's tree. tree: every descendant of a gate pid (the gate pids themselves are
// not in it: killing verify.js is stopping the gate). ancestors: what started the gates (a shell, the session).
const gateTree = (procs, gatePids) => {
  const byPid = new Map(procs.map((proc) => [proc.pid, proc]));
  const gates = new Set(gatePids);
  const inTree = new Set(gates);
  for (let grew = true; grew;) {
    grew = false;
    for (const proc of procs) if (inTree.has(proc.ppid) && !inTree.has(proc.pid)) { inTree.add(proc.pid); grew = true; }
  }
  const ancestors = new Set();
  for (const gate of gates) {
    for (let cur = byPid.get(gate), hops = 0; cur && cur.ppid > 1 && !ancestors.has(cur.ppid) && hops < 64; cur = byPid.get(cur.ppid), hops++) ancestors.add(cur.ppid);
  }
  for (const gate of gates) { inTree.delete(gate); ancestors.delete(gate); }
  return { tree: inTree, ancestors, byPid };
};

const describeProc = (proc) => (proc ? `pid ${proc.pid} ${inQuotes(proc.name || baseName((proc.command || '').split(/\s+/)[0]))}` : '');
const quote = (text) => `\`${String(text).slice(0, 80)}\``;

// reasons: [] = the command may run. A pattern is tried against the gate's tree only: what started the gate is a shell or the session
// itself, whose command line holds the text of whatever it was asked to run, so a pattern hit there says nothing.
// waitingPids: the gatePids that only wait for their turn; waitingOnly: every guarded gate does.
const decide = (analysis, { procs = [], gatePids = [], waitingPids = [], waitingOnly = false } = {}) => {
  const theGate = waitingOnly ? 'the waiting gate' : 'the running gate';
  const reasons = [];
  const { tree, ancestors, byPid } = gateTree(procs, gatePids);
  // the gate a hit is on: the waiting one only when the pid is part of a waiting gate and of no running one
  const partOf = (pids) => { const own = gateTree(procs, pids); return (pid) => pids.includes(pid) || own.tree.has(pid) || own.ancestors.has(pid); };
  const inWaiting = partOf(waitingPids), inRunning = partOf(gatePids.filter((pid) => !waitingPids.includes(pid)));
  const gateOf = (pid) => (inWaiting(pid) && !inRunning(pid) ? 'the waiting gate' : theGate);
  const guarded = procs.filter((proc) => tree.has(proc.pid));
  const listedGates = procs.filter((proc) => gatePids.includes(proc.pid));
  const gateProcs = listedGates.length ? listedGates : gatePids.map((pid) => ({ pid, ppid: 0, name: 'node', command: 'node monitor/verify.js' }));
  if (analysis.everything) reasons.push(`\`kill -1\` signals every process you own, ${theGate} included`);
  for (const rule of analysis.byPattern) {
    const shown = `${rule.tool}${rule.full ? ' -f' : ''} ${quote(rule.pattern || `-P ${rule.parent}`)}`;
    const scopedToParent = rule.parent !== '';
    if (scopedToParent && !Number.isInteger(rule.parent)) continue; // `pkill -P $$ …`: its own children, whatever the pattern
    if (!scopedToParent && !rule.invert && isGenericPattern(rule.pattern)) { reasons.push(`${shown} is a kill by a generic name: it takes every such process on the machine, the gate's included`); continue; }
    const hit = guarded.find((proc) => patternPicks(rule, proc));
    if (hit) reasons.push(`${shown} matches a process of ${gateOf(hit.pid)} (${describeProc(hit)})`);
    // (0.2.42) the gate pids are not in `tree` (a plain kill of verify.js is allowed), so a KILL by pattern is tried against them here.
    // Without a process list the pattern is tried against what a gate's command line looks like.
    const gateHit = rule.hard && gateProcs.find((proc) => patternPicks(rule, proc));
    if (gateHit) reasons.push(`${shown} with SIGKILL matches the gate's verify.js (pid ${gateHit.pid}) and leaves its whole test tree running: send it a plain kill (SIGTERM)`);
  }
  for (const rule of analysis.byName) {
    if (isGenericPattern(rule.name)) { reasons.push(`killall ${quote(rule.name)} is a kill by a generic name: it takes every such process on the machine, the gate's included`); continue; }
    const hit = guarded.find((proc) => namePicks(rule, proc));
    if (hit) reasons.push(`killall ${quote(rule.name)} matches a process of ${gateOf(hit.pid)} (${describeProc(hit)})`);
  }
  for (const pid of analysis.pids) {
    if (tree.has(pid)) reasons.push(`pid ${pid} belongs to ${gateOf(pid)} (${describeProc(byPid.get(pid))})`);
    else if (ancestors.has(pid)) reasons.push(`pid ${pid} is what started ${gateOf(pid)} (${describeProc(byPid.get(pid))}): killing it takes the gate down`);
  }
  // A plain kill of verify.js stops the gate cleanly; SIGKILL leaves npm, node --test, servers and Chrome running as orphans.
  for (const pid of analysis.hardPids || []) {
    if (gatePids.includes(pid)) reasons.push(`kill -9 (SIGKILL) of the gate's verify.js pid ${pid} leaves its whole test tree running: use a plain \`kill ${pid}\` (SIGTERM)`);
  }
  for (const group of analysis.groups) {
    if (tree.has(group)) reasons.push(`process group ${group} is ${gateOf(group)}'s own test tree`);
  }
  for (const group of analysis.hardGroups || []) {
    if (gatePids.includes(group)) reasons.push(`kill -9 (SIGKILL) of process group ${group}, the gate's verify.js, leaves its whole test tree running: use a plain \`kill ${group}\` (SIGTERM)`);
  }
  for (const finder of analysis.byPort || []) {
    reasons.push(`${quote(finder)} kills by port: the guard cannot see whose port it is, and the gate's servers listen on ports too, so no kill by port runs while a gate ${waitingOnly ? 'waits for its turn' : 'runs'}. Kill the pid you kept when you started the server`);
  }
  return [...new Set(reasons)];
};

// Cheap first look, before anything is loaded or parsed: can this text kill at all?
const mentionsKill = (text) => /(?:^|[^\w.-])(?:p?kill|killall|fuser)(?![\w.-])/.test(String(text)); // fuser -k (0.2.42)

// waitingIds: the gates of gateIds that only wait for their turn; they are guarded like the running ones.
const gatesSaid = (gateIds, waitingIds) => {
  const named = (ids, state) => (ids.length ? `gate ${ids.map((id) => oneWord(id, '?')).join(', ')} is ${state}` : '');
  return [named(gateIds.filter((id) => !waitingIds.includes(id)), 'running'), named(gateIds.filter((id) => waitingIds.includes(id)), 'waiting for its turn')].filter(Boolean).join(' and ');
};

const blockMessage = (reasons, gateIds, waitingIds = []) => [
  `Blocked by the AgentDesk kill guard: ${gatesSaid(gateIds, waitingIds)} in this project, and this command would hit processes you did not start.`,
  ...reasons.map((reason) => `- ${reason}`),
  'Close only what you started: keep the pid when you start something (`cmd & pid=$!`, or `browser.close()` / `server.close()` in the script) and kill that pid.',
  'Never kill Chrome, Chromium or node by name or pattern while a gate runs. Leftovers from other work are the janitor\'s job (the AgentDesk `janitor` command), and it leaves a running gate alone.',
  'If you meant to stop the gate itself, send its verify.js pid a plain kill (SIGTERM, never -9). Do not retry this command in another form.',
].join('\n');

module.exports = { stripHeredocs, splitCommands, unwrap, parsePgrep, parseKillall, parseKill, parseGrep, analyze, isGenericPattern, patternPicks, namePicks, gateTree, decide, mentionsKill, blockMessage };
