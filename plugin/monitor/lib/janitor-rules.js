// Pure rules for the service janitor. No process, file or network access in here: everything takes plain data,
// so the tests can feed fake process lists. Exception: this project's own folders are resolved once. monitor/janitor.js does the real inventory and the real kills.
const fs = require('fs');
const path = require('path');
const { realPath } = require('./checkouts');
const { named, escapeRegExp } = require('./plain-name');
const { listedPath } = require('./cli-command');
const { PS_COLUMNS, ageSeconds } = require('./platform');

// The only I/O-free input is the project config, read once: the rules below are scoped to this one project.
const config = require('./config').loadConfig();
const PROJECT_ROOT = config.root;
const MAIN_APP = config.repo; // the main checkout: gates start their own servers, nobody else should run one here
const PROTECTED_PORTS = config.protectedPorts; // this project's monitor, plus whatever the project lists (a backlog board, say)
// Kinds that cannot always be tied to a folder (a headless Chrome on a temp profile whose driver died, simulators, emulators).
// They are only ever closed with PROOF that this project started them: a live ancestor inside the project root, or an entry in
// the project's claims registry (lib/janitor-claims.js: recorded while the ancestor was still alive, or claimed by hand).
// A project that lists a kind here lets the registry count for it (and gets simulators looked at); without proof the verdict is
// UNSURE: reported, never closed. Chrome that is not listed is PROTECTED unless a live ancestor is inside the project; a device kind
// that is not listed is always PROTECTED, wherever it was started.
const UNSCOPED_KINDS = config.janitor.unscopedKinds;
const DEVICE_KINDS = ['sim', 'emulator'];
// true: only gates run a dev server in the main checkout, so a leftover there is closed whatever its age (janitor.mainCheckoutGateOnly).
const MAIN_GATE_ONLY = config.janitor.mainCheckoutGateOnly;
const OPEN_AGENT_MAX_SECONDS = 7 * 24 * 3600; // an unfinished agent row older than this no longer blocks anything
const YOUNG_SECONDS = 10 * 60; // anything younger is assumed to be in use
const SIM_MAX_SECONDS = 30 * 60; // simulators/emulators older than this need an agent that mentions them
const STALE_AGENT_SECONDS = 6 * 3600; // a "working" agent not updated for this long is treated as abandoned (ASK, never kill)
const { worksOn } = require('./agent-tasks');
const { sameTask } = require('./task-id');
const SIM_WORDS = require('./i18n-safe').match.simulator; // the word in either language
const { CREDIT_WORKTREE_NAME } = require('./credit-folder');
const WORKTREES_DIR = config.worktreesDir;
// ps and lsof name a folder by its real path, a command line as it was typed: both forms count when a link leads to the project.
const bothForms = (dir) => [...new Set([dir, realPath(dir)])];
const PROJECT_ROOTS = bothForms(PROJECT_ROOT);
const MAIN_APPS = bothForms(MAIN_APP);
// worktrees/task-12 and `gate task-12` name TASK-12 as well (the branches are lowercase; verify.js takes either case)
const TASK_IN_PATH = new RegExp(`(?:${bothForms(WORKTREES_DIR).map(escapeRegExp).join('|')})/(TASK-\\d+(?:\\.\\d+)*)(?:/|$)`, 'i');
const TASK_IN_ARGS = /\b(TASK-\d+(?:\.\d+)*)\b/i;
const isGateFor = (gateTasks, task) => gateTasks.some((gate) => sameTask(gate, task));

const parseEtime = (text) => ageSeconds(text) || 0; // not known: young, never closed for its age

// Lines of the columns PS_COLUMNS (lib/platform/posix.js). uid is null when it is not a number.
const parsePs = (text) => text.split('\n').map((line) => {
  const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+(\S+)\s+(.*)$/.exec(line);
  return m ? { pid: Number(m[1]), ppid: Number(m[2]), etimeSec: parseEtime(m[3]), cpu: Number(m[4]), uid: /^-?\d+$/.test(m[5]) ? Number(m[5]) : null, command: m[6] } : null;
}).filter(Boolean);

const CHROME_DRIVER_MAX_SECONDS = 30 * 60; // a task-less headless Chrome whose driver process is still alive is kept this long
const OWNED_TEST_MAX_SECONDS = 60 * 60; // a test run whose starter is still alive is kept this long, then asked about
// Broad on purpose: used only to PROTECT (a gate, its whole tree and its ancestors). A false match protects too much, never too little.
const GATE_MENTION = /(?:monitor\/|\s)verify(?:\.next)?\.js(?:\s|$)/;
// A `merge` (cli/agentdesk.js merge, or lib/merge-guarded.js itself): the macOS lane of the remote gate runs under it with no verify.js
// above, in a temporary worktree and with no task id (TASK-644, audit A4-12). Its tree is a running gate's too.
const MERGE_MENTION = /(?:agentdesk(?:\.js)?["']?\s+merge\s|lib\/merge-guarded\.js(?:\s|$))/;

const SHELL = /^(?:ba|z|da)?sh$/;
const NODE_VALUE_OPTS = new Set(['-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions']);
const scriptPattern = (scripts) => (scripts.length ? new RegExp(`(?:^|/)(?:${scripts.map(escapeRegExp).join('|')})$`) : /(?!)/);
const FIXTURE_SCRIPT = scriptPattern(config.janitor.fixtureScripts);
const NEXT_LAUNCHER_SCRIPT = scriptPattern(config.janitor.nextLauncherScripts);
const PLUMBING_SCRIPT = scriptPattern(['npm-cli.js', 'npx-cli.js', ...config.janitor.plumbingScripts]);
const NEXT_KINDS = { dev: 'next-dev', build: 'next-build', start: 'next-start' };
// Every service kind classify() can name (plus 'sim', found by simctl): what janitor.js --kinds accepts.
const SERVICE_KINDS = ['sim', 'emulator', 'fixture', 'chrome', ...Object.values(NEXT_KINDS), 'node-test', 'meili'];
const TEMP_DIR = /^(?:\/private)?\/(?:var\/folders\/|tmp\/|tmp$)|\/T\//;
const baseName = (token) => token.slice(token.lastIndexOf('/') + 1);
const isShellLed = (command) => /^(?:\S*\/)?(?:(?:ba|z|da)?sh|node|claude|npm|npx|env|timeout)\s/.test(command);

const hasTempUserDataDir = (command) => {
  const m = /--user-data-dir=(\S+)/.exec(command);
  return Boolean(m) && TEMP_DIR.test(m[1]);
};

// node [options] <script> ...: the kind comes from the options before the script (`--test`) or from the script itself.
// Text after the script (a prompt, a grep pattern) never counts.
const classifyNode = (tokens) => {
  let isTest = false;
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '--test' || t.startsWith('--test-')) { isTest = true; continue; }
    if (NODE_VALUE_OPTS.has(t)) { i++; continue; }
    if (t.startsWith('-')) continue;
    if (isTest) return 'node-test';
    if (/(?:^|\/)monitor\/verify(?:\.next)?\.js$/.test(t)) return 'gate';
    if (FIXTURE_SCRIPT.test(t)) return 'fixture';
    // a project's own launcher that runs Next in-process (`npm run dev` = `node scripts/start-next.js --dev`)
    if (NEXT_LAUNCHER_SCRIPT.test(t)) return tokens.slice(i + 1).includes('--dev') ? 'next-dev' : 'next-start';
    if (/(?:^|\/)next$/.test(t)) return NEXT_KINDS[tokens[i + 1]] || null;
    return null;
  }
  return isTest ? 'node-test' : null;
};

const classifyTokens = (tokens, depth = 0) => {
  const exe = baseName(tokens[0] || '');
  if (exe === 'node') return classifyNode(tokens);
  if (exe === 'next-server') return 'next-start'; // process title of the server `next dev` / `next start` spawns; promoted to next-dev in candidates()
  if (exe === 'next') return NEXT_KINDS[tokens[1]] || null;
  if (exe === 'npx' || exe === 'npm') {
    const rest = tokens.slice(1).filter((t) => t !== 'exec' && t !== '--');
    return rest[0] === 'next' ? NEXT_KINDS[rest[1]] || null : null;
  }
  // `sh -c <one direct command>` only. A wrapper that sources, cds or evals first (a Claude Bash call, a coordinator script) is not a
  // service: its children are judged on their own.
  if (SHELL.test(exe) && tokens[1] === '-c' && depth < 2) return classifyTokens(tokens.slice(tokens[2] === 'exec' ? 3 : 2), depth + 1);
  return null;
};

// Which kind of service is this process, or null. The executable decides, never a word that merely appears in the arguments
// (an agent prompt or a shell wrapper that mentions "next dev" / "node --test" must not match).
// Real browsers (no --headless, or a profile outside a temp dir) are never a service.
const classify = (proc) => {
  const { command } = proc;
  const byExe = classifyTokens(command.trim().split(/\s+/));
  if (byExe) return byExe;
  if (isShellLed(command)) return null;
  // executables whose path may contain spaces ("Google Chrome.app"): look at the text before the first flag
  const head = command.split(/\s-/, 1)[0];
  if (/qemu-system|\/emulator\/emulator|emulator64|(?:^|\/)emulator$/.test(head)) return 'emulator';
  // playwright-core launches: --remote-debugging-pipe + a temp playwright profile
  if (/chrom/i.test(head) && /--headless|--remote-debugging-pipe|playwright_chromiumdev_profile/.test(command) && hasTempUserDataDir(command)) return 'chrome';
  // the Meilisearch the search tests start: loopback address, index in a temp dir
  const db = /--db-path\s+(\S+)/.exec(command);
  if (db && TEMP_DIR.test(db[1]) && /--http-addr\s+127\.0\.0\.1:\d+/.test(command) && /--no-analytics/.test(command)) return 'meili';
  return null;
};

const taskOf = (proc) => {
  const fromCwd = TASK_IN_PATH.exec(proc.cwd || '');
  if (fromCwd) return fromCwd[1].toUpperCase();
  const fromCmd = TASK_IN_PATH.exec(proc.command) || (proc.kind === 'gate' && TASK_IN_ARGS.exec(proc.command));
  return fromCmd ? fromCmd[1].toUpperCase() : '';
};

// Started inside this project: its own cwd or command line names the project root, or (startedInProject) an ancestor's does.
// Relative invocations such as `node ../../monitor/verify.js` still have a project cwd.
const inProject = (proc) => PROJECT_ROOTS.some((root) => proc.cwd === root || (proc.cwd || '').startsWith(`${root}/`) || proc.command.includes(`${root}/`))
  || Boolean(proc.startedInProject);

const isMainCheckout = (cwd) => MAIN_APPS.some((main) => cwd === main || (cwd || '').startsWith(`${main}/`));

const byPid = (procs) => new Map(procs.map((p) => [p.pid, p]));

const ancestorsOf = (pid, map) => {
  const out = [];
  for (let cur = map.get(pid); cur && cur.ppid > 0 && !out.includes(cur.ppid); cur = map.get(cur.ppid)) out.push(cur.ppid);
  return out;
};

const descendantsOf = (rootPids, procs) => {
  const seen = new Set(rootPids);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of procs) {
      if (seen.has(p.ppid) && !seen.has(p.pid)) { seen.add(p.pid); grew = true; }
    }
  }
  return seen;
};

// The process that owns a service: its nearest ancestor that is not just plumbing (npm, `sh -c`, a test runner, another service).
// 0 = orphaned: the chain reaches launchd, so whatever started it (a gate that was killed, a finished script) is gone.
const isPlumbing = (proc) => {
  const kind = classify(proc);
  if (kind && kind !== 'gate') return true;
  const tokens = proc.command.trim().split(/\s+/);
  const exe = baseName(tokens[0]);
  if (exe === 'npm' || exe === 'npx' || (SHELL.test(exe) && tokens[1] === '-c')) return true;
  return exe === 'node' && PLUMBING_SCRIPT.test(tokens.find((t, i) => i > 0 && !t.startsWith('-')) || '');
};
// On Linux an orphan does not always go to process 1: a "subreaper" takes it, and looks like a live parent although it started nothing.
// Only the two that are known to do it are recognised:
//   - `systemd --user`, the manager of a login session: like launchd, the parent of what nobody owns any more;
//   - tini (docker-init is the same program), which starts exactly one child: any child that started later than tini was adopted.
const TINI = /^(?:tini(?:-static)?|docker-init)$/;
const TINI_CHILD_SLACK_SECONDS = 2;
const adoptedBy = (parent, child) => {
  const [exe, ...args] = parent.command.trim().split(/\s+/);
  if (baseName(exe) === 'systemd') return args.includes('--user');
  return TINI.test(baseName(exe)) && child.etimeSec + TINI_CHILD_SLACK_SECONDS < parent.etimeSec;
};
const ownerOf = (pid, map) => {
  let child = map.get(pid);
  for (const a of ancestorsOf(pid, map)) {
    const anc = map.get(a);
    if (a <= 1 || !anc || adoptedBy(anc, child)) return 0;
    if (!isPlumbing(anc)) return a;
    child = anc;
  }
  return 0;
};

// Was this owner a person at a prompt? An interactive shell (no script, no -c), or a terminal multiplexer that runs the command itself.
// The answer only turns CLOSE into ASK, so a doubtful command line counts as a terminal.
const PROMPT_SHELL = /^-?(?:ba|z|fi|da|a|k|mk|c|tc)?sh$|^pwsh$/;
const MULTIPLEXER = /^(?:tmux|screen|zellij|dtach|abduco)(?::|$)/i;
// Options that only a shell at a prompt is given. Their value may hold spaces, so what follows cannot be split into options and a script.
const PROMPT_OPTION = /^(?:--init-file|--rcfile|--init-command)(?:=|$)/;
const COMMAND_OPTION = /^(?:-[a-z]*c[a-z]*|--command(?:=.*)?|-Command)$/; // sh -c, bash -lc, fish --command
const INTERACTIVE_OPTION = /^(?:-[a-z]*i[a-z]*|--interactive|-NoExit)$/;
const VALUE_OPTION = /^(?:[-+][a-zA-Z]*[oO]|--emulate)$/; // -o vi, -O extglob, --emulate ksh
const isTerminalShell = (proc) => {
  if (!proc) return false;
  const [first, ...args] = proc.command.trim().split(/\s+/);
  const exe = baseName(first);
  if (MULTIPLEXER.test(exe)) return true;
  if (!PROMPT_SHELL.test(exe)) return false;
  let interactive = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (INTERACTIVE_OPTION.test(arg)) interactive = true;
    if (COMMAND_OPTION.test(arg)) return interactive;
    if (PROMPT_OPTION.test(arg) || (exe === 'fish' && arg === '-C')) return !args.slice(i + 1).some((next) => COMMAND_OPTION.test(next)) || args.some((other) => INTERACTIVE_OPTION.test(other));
    if (VALUE_OPTION.test(arg)) i++;
    else if (arg === '-' || arg === '--') return i === args.length - 1;
    else if (!/^[-+]/.test(arg)) return false; // a script
  }
  return true;
};

// pids that must never be touched: the janitor and its ancestors, the monitor/board, the button watcher, the load logger and every gate
// with its whole process tree
const protectedPids = (procs, { ports = {}, selfPid = process.pid } = {}) => {
  const map = byPid(procs);
  const out = new Map();
  const add = (pid, why) => { if (!out.has(pid)) out.set(pid, why); };
  add(selfPid, 'janitor itself');
  for (const a of ancestorsOf(selfPid, map)) add(a, 'janitor ancestor');
  const gates = procs.filter((p) => GATE_MENTION.test(p.command)).map((p) => p.pid);
  for (const pid of descendantsOf(gates, procs)) add(pid, 'running gate');
  for (const g of gates) for (const a of ancestorsOf(g, map)) add(a, 'running gate');
  const merges = procs.filter((p) => MERGE_MENTION.test(p.command)).map((p) => p.pid);
  for (const pid of descendantsOf(merges, procs)) add(pid, 'running merge');
  for (const p of procs) {
    if (/monitor\/server\.js/.test(p.command) || /\bbacklog\b.*\bbrowser\b/.test(p.command) || /agentdesk(?:\.js)?["']?\s+(?:serve|start)\b/.test(p.command)) add(p.pid, 'monitor / backlog board');
    if (/(?:hooks\/record-agent|mcp\/server)\.js/.test(p.command)) add(p.pid, 'monitor plugin');
    if (/load-\d{8}\.log|load-logger|monitor\/load/.test(p.command)) add(p.pid, 'load logger');
    if (/monitor\/janitor\.js/.test(p.command)) add(p.pid, 'janitor');
    if (/monitor\/watch-buttons\.js/.test(p.command)) add(p.pid, 'button watcher');
    if ((ports[p.pid] || []).some((port) => PROTECTED_PORTS.includes(port))) add(p.pid, `protected port ${(ports[p.pid]).find((x) => PROTECTED_PORTS.includes(x))}`);
  }
  return out;
};

// Fill kind/task/ports on every process worth looking at. Everything else is dropped.
// A process with no worktree of its own (headless chrome, say) inherits the task of its nearest ancestor that has one.
const candidates = (procs, { cwds = {}, ports = {} } = {}) => {
  const map = byPid(procs);
  const inherited = (p) => {
    for (const a of ancestorsOf(p.pid, map)) {
      const anc = map.get(a);
      const task = anc && taskOf({ cwd: cwds[a] || '', command: anc.command, kind: classify(anc) });
      if (task) return task;
    }
    return '';
  };
  return procs
    .map((p) => ({ ...p, kind: classify(p), cwd: cwds[p.pid] || p.cwd || '', ports: ports[p.pid] || [] }))
    .filter((p) => p.kind && p.kind !== 'gate')
    .map((p) => (p.kind === 'next-start' && ancestorsOf(p.pid, map).some((a) => map.get(a) && classify(map.get(a)) === 'next-dev') ? { ...p, kind: 'next-dev' } : p))
    .map((p) => {
      const ownerPid = ownerOf(p.pid, map);
      const startedInProject = ancestorsOf(p.pid, map).some((a) => map.get(a) && inProject({ cwd: cwds[a] || '', command: map.get(a).command }));
      return { ...p, task: taskOf(p) || inherited(p), ownerPid, ownerIsTerminal: isTerminalShell(map.get(ownerPid)), startedInProject };
    });
};

const agentAge = (agent, now) => (now - Date.parse(agent.updatedAt || agent.startedAt || 0)) / 1000;

const agentRows = (agents) => Object.values(agents || {}).filter((a) => a && typeof a === 'object' && !Array.isArray(a));

// agents.json -> { active: [working and fresh], open: [not done and not active: stale-working/failed/stopped] }
// A row that is not an object is skipped (one null entry used to stop every janitor run). A row nobody touched for a week
// (a lost stop event, an old failure) is history: it no longer makes its task "unfinished".
const agentSets = (agents, now = Date.now()) => {
  const list = agentRows(agents);
  const active = list.filter((a) => a.status === 'working' && agentAge(a, now) < STALE_AGENT_SECONDS);
  const open = list.filter((a) => a.status !== 'done' && !active.includes(a) && !(agentAge(a, now) > OPEN_AGENT_MAX_SECONDS));
  return { active, open };
};

const mentionsSim = (agents) => agents.some((a) => SIM_WORDS.test(a.note || ''));

// verdict for one service: { action: 'KEEP'|'ASK'|'CLOSE'|'PROTECTED'|'UNSURE', why }
//   UNSURE = nothing proves this project started it: reported, never closed (it may be another project's or the owner's).
// A service whose owner is an interactive terminal was typed by a person: it is never closed, only asked about.
const NOT_THIS_PROJECT = 'not from this project';
const decide = (svc, ctx) => {
  const verdict = decideUnowned(svc, ctx);
  // Without lsof nobody knows the folder a process runs in or the ports it holds: what looks like a leftover may hold a protected port,
  // and what looks foreign may be this project's own.
  if (ctx.blind && (verdict.action === 'CLOSE' || verdict.why === NOT_THIS_PROJECT)) return { action: 'UNSURE', why: 'its folder and ports are unknown without lsof' };
  if (verdict.action === 'CLOSE' && ctx.boundWork) return { action: 'KEEP', why: ctx.boundWork };
  if (verdict.action === 'CLOSE' && svc.ownerIsTerminal) return { action: 'ASK', why: `started from a terminal (${verdict.why})`, reason: { kind: 'svcTerminal', inner: verdict.reason || null } };
  return verdict;
};

const decideUnowned = (svc, ctx) => {
  const { protectedMap, agents, runningGateTasks = [], mainGateAgeSec = null, now = Date.now(), currentUid } = ctx;
  const { active, open } = agentSets(agents, now);
  const prot = protectedMap.get(svc.pid);
  if (prot) return { action: 'PROTECTED', why: prot };
  if (svc.ports.some((p) => PROTECTED_PORTS.includes(p))) return { action: 'PROTECTED', why: 'protected port' };
  // an owner that is not known is not us
  if (!Number.isInteger(svc.uid) || svc.uid !== currentUid) return { action: 'PROTECTED', why: 'not owned by current user' };
  if (DEVICE_KINDS.includes(svc.kind) && !UNSCOPED_KINDS.includes(svc.kind)) return { action: 'PROTECTED', why: 'not listed in janitor.unscopedKinds' };
  if (!inProject(svc)) {
    if (!UNSCOPED_KINDS.includes(svc.kind)) return { action: 'PROTECTED', why: NOT_THIS_PROJECT };
    if (!svc.claimed) return { action: 'UNSURE', why: 'no proof this project started it: left alone' };
  }
  if (svc.kind === 'next-dev' && isMainCheckout(svc.cwd)) {
    if (!MAIN_GATE_ONLY) {
      // the main checkout is where people work: a dev server there is somebody's, never closed on a rule
      if (svc.ownerPid) return { action: 'KEEP', why: 'dev server in the main checkout, its starter is still running' };
      if (svc.etimeSec < YOUNG_SECONDS) return { action: 'KEEP', why: 'younger than 10 min' };
      return { action: 'ASK', why: 'dev server in the main checkout, its starter is gone', reason: { kind: 'svcMainStarterGone' } };
    }
    // gate-only main checkout: a `next dev` there is a leftover whatever its age, gates start their own (those are protected as
    // gate descendants). Only one that started after a running MAIN gate did is spared, since it may be that gate's own server.
    if (svc.ownerIsTerminal) return { action: 'ASK', why: 'next dev in the main checkout, started from a terminal', reason: { kind: 'svcMainTerminal' } };
    if (mainGateAgeSec !== null && svc.etimeSec <= mainGateAgeSec) return { action: 'KEEP', why: 'started during a running MAIN gate' };
    return { action: 'CLOSE', why: 'next dev in the main checkout, no gate owns it', reason: { kind: 'svcMainNoGate' } };
  }
  // a test run is kept while whatever started it is alive; a tree whose gate/agent died (npm and sh still above it) is an orphan.
  // The starter may be a session that outlives the agent that ran the tests (TASK-681): after an hour it is asked about, never closed.
  if (svc.kind === 'node-test' && svc.ownerPid) {
    if (svc.etimeSec < OWNED_TEST_MAX_SECONDS) return { action: 'KEEP', why: 'has a live parent' };
    return { action: 'ASK', why: 'test run up over 1 h, its starter is still running' };
  }
  if (svc.etimeSec < YOUNG_SECONDS) return { action: 'KEEP', why: 'younger than 10 min' };
  if (svc.task && isGateFor(runningGateTasks, svc.task)) return { action: 'KEEP', why: `gate running for ${svc.task}` };
  if (svc.task && active.some((a) => worksOn(a, svc.task))) return { action: 'KEEP', why: `active agent on ${svc.task}` };

  // Notes and gates only spare a device here. One that nothing spares is judged below like any other service.
  if (DEVICE_KINDS.includes(svc.kind)) {
    // no task id to tie it to: any running gate may be using it
    if (!svc.task && (runningGateTasks.length || mainGateAgeSec !== null)) return { action: 'KEEP', why: 'no task id, and a gate is running' };
    if (mentionsSim(active) && svc.etimeSec < SIM_MAX_SECONDS) return { action: 'KEEP', why: 'an active agent mentions simulator' };
    if (mentionsSim(active)) return { action: 'ASK', task: active.find((a) => SIM_WORDS.test(a.note || '')).task, why: 'up >30 min while an agent mentions it', reason: { kind: 'svcSimMentioned' } };
    const stale = open.find((a) => SIM_WORDS.test(a.note || ''));
    if (stale) return { action: 'ASK', task: stale.task, why: `agent ${named(stale.id)} (${named(stale.status)}) mentions it`, reason: { kind: 'svcAgentMentions', id: named(stale.id), status: named(stale.status) } };
  }

  if (svc.task) {
    const stale = open.find((a) => worksOn(a, svc.task));
    if (stale) return { action: 'ASK', task: svc.task, why: `agent ${named(stale.id)} is ${named(stale.status)}, not done`, reason: { kind: 'agent', id: named(stale.id), status: named(stale.status) } };
    return { action: 'CLOSE', why: `${svc.task} has no active agent or gate`, reason: { kind: 'svcTaskNoAgent', task: svc.task } };
  }
  // a browser nobody can attribute to a task, but whose driver script is still running, is probably in use (a review from the repo root)
  if (svc.kind === 'chrome' && svc.ownerPid && svc.etimeSec < CHROME_DRIVER_MAX_SECONDS) return { action: 'KEEP', why: 'its driver process is still running (<30 min)' };
  // no task id to tie it to, but agents are at work: it may be one of theirs (a `next dev` on a fix/… branch). Ask, never close (0.2.1).
  if (active.length) return { action: 'ASK', why: `no task id, but ${active.length} agent${active.length === 1 ? ' is' : 's are'} working (${active.slice(0, 3).map((a) => named(a.id)).join(', ')}): it may be theirs`, reason: { kind: 'svcAgentsWorking', n: active.length, ids: active.slice(0, 3).map((a) => named(a.id)).join(', ') } };
  return { action: 'CLOSE', why: 'no task, no gate, no working agent, older than 10 min', reason: { kind: 'svcNoOwner' } };
};

// Build the full plan. `sims` = [{udid, name, etimeSec, cpu}] already parsed from simctl, `gates` = parsed gate processes.
// currentUid = process.getuid(); a process whose uid is not that number is never ours. blind = lsof gave nothing (cwds and ports are empty).
// boundWork = why agents recorded on another monitor may be using what is here, '' when none (lib/bound-agents.js): nothing is closed then.
// claims = { pids: Set of process ids, udids: Set of simulator ids } this project provably started (lib/janitor-claims.js).
const plan = ({ procs, cwds, ports, agents, sims = [], gateTasks = [], selfPid, currentUid, now = Date.now(), claims = {}, blind = false, boundWork = '' }) => {
  const claimedPids = claims.pids || new Set();
  const claimedUdids = claims.udids || new Set();
  const protectedMap = protectedPids(procs, { ports, selfPid });
  const gateProcTasks = procs.filter((p) => GATE_MENTION.test(p.command)).map((p) => ((TASK_IN_ARGS.exec(p.command) || [])[1] || '').toUpperCase()).filter(Boolean);
  const runningGateTasks = [...new Set([...gateProcTasks, ...gateTasks])];
  // strict here (a real `node …verify.js` process): a wrapper script that only mentions verify.js can be hours old and would spare every leftover
  const mainGates = procs.filter((p) => classify(p) === 'gate' && !TASK_IN_ARGS.test(p.command));
  const mainGateAgeSec = mainGates.length ? Math.max(...mainGates.map((p) => p.etimeSec)) : null;
  const items = candidates(procs, { cwds, ports }).map((p) => ({ ...p, claimed: claimedPids.has(p.pid) }));
  const simItems = sims.map((s) => ({ kind: 'sim', pid: 0, ppid: 0, ownerPid: 0, uid: currentUid, cwd: '', ports: [], task: '', command: `simulator ${s.name} ${s.udid}`, ...s, claimed: claimedUdids.has(s.udid) }));
  return [...items, ...simItems].map((svc) => ({ ...svc, ...decide(svc, { protectedMap, agents, runningGateTasks, mainGateAgeSec, now, currentUid, blind, boundWork }) }));
};

// ---- Git worktrees under worktrees/ (pure: janitor.js reads git and the file times, this only decides) ----
const MAIN_BRANCH = config.mainBranch;
const PERMANENT_WORKTREES = config.permanentWorktrees; // checkouts that live forever (a deploy checkout, say)
const WORKTREE_REMOVE_IDLE_SECONDS = 2 * 3600;
const WORKTREE_ASK_IDLE_SECONDS = 24 * 3600;
// TASK-620, TASK-86.7-cap. Numbers that follow the match (TASK-9-2-port) make it no sure name: the guess below, as for task-9-2-port.
const TASK_IN_WORKTREE_NAME = /^(TASK-\d+(?:\.\d+)*)(?![\w]|[-.]\d)/;
// `git worktree add worktrees/task-620 -b task-620`: the lowercase name the coordinator gives (TASK-86-7 in capitals reads the same). task-86-7 is TASK-86.7 only when the
// backlog has that sub-task (taskExists); otherwise it has no task id here. Only the whole name is sure: a word after the number
// (task-620-wake) leaves only the guess below (TASK-667).
const LOWER_TASK_WORKTREE_NAME = /^(?:task|TASK)-(\d+(?:-\d+)*)$/;
// task-86.3, task-9-port: the task it is most likely for, the longest start of the name that is a task the backlog has. It keeps the
// worktree (TASK-691, its agents and gate too). Being a guess, it removes one only when it took every number of that start, nothing
// else holds the worktree, the task is Done and it was idle for 24h, not 2h (TASK-725); the branch stays. A guess that left numbers
// out (task-9-2-port read as TASK-9: TASK-9.2, a version, a date) only keeps.
const TASK_WORKTREE_PREFIX = /^task-(\d+(?:[-.]\d+)*)(?=$|[-_.][a-z])/i;

const ENDED_STATUSES = ['done', 'failed', 'stopped'];

const numbersOf = (name) => TASK_WORKTREE_PREFIX.exec(name)?.[1].split(/[-.]/) || [];
const idFrom = (numbers) => (numbers.length ? `TASK-${numbers.join('.')}` : '');
const keepingTask = (numbers, taskExists) => {
  for (let n = taskExists ? numbers.length : 0; n > 0; n -= 1) {
    const id = idFrom(numbers.slice(0, n));
    if (taskExists(id)) return id;
  }
  return '';
};

const worktreeTask = (name, taskExists = null) => {
  const lower = LOWER_TASK_WORKTREE_NAME.exec(name);
  if (lower) {
    const id = `TASK-${lower[1].replace(/-/g, '.')}`;
    return !lower[1].includes('-') || (taskExists && taskExists(id)) ? id : '';
  }
  return (TASK_IN_WORKTREE_NAME.exec(name) || CREDIT_WORKTREE_NAME.exec(name) || [])[1] || '';
};

// The tasks a worktree's folder name can stand for. task: what the name says for sure. ownTask: that, or the guess the checks go by.
// all: every task whose agent or gate keeps the folder, so also the one with every number of the name, in the backlog or not.
const worktreeTasks = (name, taskExists = null) => {
  const task = worktreeTask(name, taskExists);
  const numbered = task ? '' : idFrom(numbersOf(name));
  const ownTask = task || keepingTask(numbersOf(name), taskExists);
  const shortened = !task && Boolean(ownTask) && ownTask !== numbered;
  return { task, ownTask, shortened, all: [...new Set([ownTask, numbered].filter(Boolean))] };
};

// Why the run behind a credit worktree keeps it, '' when it does not (also for any other worktree). The run's row in agents.json is
// `credit-<id>` (lib/credit-claims.js). A working row counts however old it is, and so does a status nobody knows. A row that failed or
// stopped is left to the rule for unfinished agents. No row: the run's git lock is what protects a run that is on.
const creditRunKeeps = (name, agents, agentsUnknown) => {
  const id = (CREDIT_WORKTREE_NAME.exec(name) || [])[2];
  if (!id) return '';
  if (agentsUnknown) return 'agents.json could not be read: its run may still work';
  const key = `credit-${id}`;
  if (!Object.hasOwn(agents || {}, key) || ENDED_STATUSES.includes(agents[key]?.status)) return '';
  return 'its run on Console credit has not ended';
};

// A background job (kind "job": a gate or test run an agent started) ends as `stopped` when it is over: that is no unfinished work.
const endedJob = (row) => row.kind === 'job' && row.status === 'stopped';
// An agent row that stopped or failed, where a later row of the same role on the same task ended `done`: the work was started
// again and finished (TASK-637: an executor stopped after 13 s, the next one finished it). The role is the `role` field, or the
// first word of the id (exec-, plan-, review-).
const roleOf = (row) => String(row.role || String(row.id || '').split('-')[0]);
const finishedLater = (row, rows, task) => {
  const since = Date.parse(row.updatedAt || row.startedAt || 0) || 0;
  return rows.some((other) => other !== row && other.status === 'done' && other.kind !== 'job' && roleOf(other) === roleOf(row) && worksOn(other, task)
    && (Date.parse(other.startedAt || other.updatedAt || 0) || 0) >= since);
};

// verdict for one worktree: { action: 'REMOVE'|'KEEP'|'ASK'|'PROTECTED', why, task, idleSec }
// wt = { name, branch ('' when detached), locked, unmergedCount, changedCount (null = git could not tell), lastActivityMs,
//        ignoredFiles: what keepWorthyIgnored names (git removes ignored files without a word) }
// REMOVE needs everything at once: merged into main, clean, nothing ignored worth keeping, on a branch, no agent or gate on its
// TASK, idle for 2h (24h when the task is only guessed from the name, never when the guess left numbers out: TASK_WORKTREE_PREFIX).
// Anything else is never removed; after 24h idle it becomes ASK so the coordinator can decide.
// taskStatus(id): the status of the task's file, null when the backlog has none (janitor.js); not given, the status is not looked at.
const decideWorktree = (wt, { agents = {}, agentsUnknown = false, runningGateTasks = [], now = Date.now(), boundWork = '', taskStatus = null } = {}) => {
  const folder = path.basename(String(wt.name)); // a worktree outside worktrees/ is named by its path (janitor.js); the rules read its folder
  const taskExists = taskStatus && ((id) => taskStatus(id) !== null);
  const { task, ownTask, shortened, all } = worktreeTasks(folder, taskExists);
  const guessed = !task && Boolean(ownTask);
  const taskAgents = agentRows(agents).filter((a) => all.some((id) => worksOn(a, id)));
  const lastAgentMs = Math.max(0, ...taskAgents.map((a) => Date.parse(a.updatedAt || a.startedAt || 0) || 0));
  const idleSec = Math.max(0, Math.floor((now - Math.max(wt.lastActivityMs || 0, lastAgentMs)) / 1000));
  const verdict = (action, why) => ({ action, why, task, idleSec });
  if (PERMANENT_WORKTREES.includes(wt.name) || PERMANENT_WORKTREES.includes(folder)) return verdict('PROTECTED', 'permanent worktree');
  if (wt.locked) return verdict('PROTECTED', 'locked with git worktree lock');
  const gated = all.find((id) => isGateFor(runningGateTasks, id));
  if (gated) return verdict('KEEP', `gate running for ${gated}`);
  const { active, open } = agentSets(agents, now);
  const busy = all.find((id) => active.some((a) => worksOn(a, id)));
  if (busy) return verdict('KEEP', `active agent on ${busy}`);
  const runKeeps = creditRunKeeps(folder, agents, agentsUnknown);
  if (runKeeps) return verdict('KEEP', runKeeps);
  // (0.2.42) ignoredFiles null: `git status --ignored` failed, so what a removal would delete is not known
  if (wt.unmergedCount === null || wt.changedCount === null || wt.ignoredFiles === null) return verdict('KEEP', 'git could not read its state');

  // what keeps it, for the table (why) and, each in the project's language, for the card (blockers: lib/janitor-reasons.js)
  const blockers = [];
  const ignoredFiles = wt.ignoredFiles || [];
  const shownFiles = `${ignoredFiles.slice(0, 3).map((file) => listedPath(file)).join(', ')}${ignoredFiles.length > 3 ? ', …' : ''}`;
  if (wt.unmergedCount > 0) blockers.push({ kind: 'unmerged', n: wt.unmergedCount, why: `${wt.unmergedCount} commits not in ${named(MAIN_BRANCH)}` });
  if (wt.changedCount > 0) blockers.push({ kind: 'changed', n: wt.changedCount, why: `${wt.changedCount} uncommitted or untracked files` });
  if (ignoredFiles.length) blockers.push({ kind: 'ignored', n: ignoredFiles.length, files: shownFiles, why: `${ignoredFiles.length} ignored files would be lost (${shownFiles})` });
  if (!wt.branch) blockers.push({ kind: 'detached', why: 'detached HEAD' });
  // noTask: no number to read at all. A number with no task of its own in the backlog is said as that (TASK-725).
  if (!all.length) blockers.push({ kind: 'noTask', why: 'no TASK id in its name' });
  else if (!ownTask || shortened) blockers.push({ kind: 'noNumberTask', why: 'no task in the backlog with the number in its name' });
  const unfinishedAgent = open.find((a) => !endedJob(a) && all.some((id) => worksOn(a, id) && !finishedLater(a, agentRows(agents), id)));
  if (unfinishedAgent) blockers.push({ kind: 'agent', id: named(unfinishedAgent.id), status: named(unfinishedAgent.status), why: `agent ${named(unfinishedAgent.id)} is ${named(unfinishedAgent.status)}, not done` });
  if (blockers.length) {
    const why = blockers.map((b) => b.why).join('; ');
    if (idleSec <= WORKTREE_ASK_IDLE_SECONDS) return { ...verdict('KEEP', why), blockers };
    // a worktree of a task that is not Done is its work, however long it waits (TASK-691: TASK-86.7 In Progress, waiting on a tester,
    // was carded as leftovers after a day): no question while the backlog says the task goes on
    const status = taskStatus && ownTask ? taskStatus(ownTask) : null;
    if (status !== null && status !== undefined && !/^done$/i.test(String(status).trim())) {
      return { ...verdict('KEEP', `${ownTask} is ${status ? named(status) : 'unreadable'}, not Done; ${why}`), blockers };
    }
    return { ...verdict('ASK', why), blockers };
  }

  const removeIdleSec = guessed ? WORKTREE_ASK_IDLE_SECONDS : WORKTREE_REMOVE_IDLE_SECONDS;
  const idleHours = removeIdleSec / 3600;
  if (idleSec < removeIdleSec) return verdict('KEEP', `merged and clean, active in the last ${idleHours}h`);
  if (boundWork) return verdict('KEEP', boundWork);
  // merged into main is not finished: a fresh worktree of a task in progress sits exactly on main (TASK-667: task-651, task-666)
  if (taskStatus) {
    const status = taskStatus(ownTask);
    if (!/^done$/i.test(String(status || '').trim())) return verdict('KEEP', `${ownTask} is ${status ? named(status) : 'not in the backlog'}, not Done`);
  }
  const remove = verdict('REMOVE', `merged into ${named(MAIN_BRANCH)}, clean, no agent or gate, idle ${idleHours}h+`);
  return guessed ? { ...remove, keepBranch: true } : remove; // a guessed task removes the folder only (janitor.js)
};

// Ignored paths (`git status --porcelain --ignored`, the "!! path" lines) that are worth a question before a worktree goes:
// everything except dependencies and build output (janitor.disposableIgnored: a name anywhere in the path). With -z each path ends in a
// NUL and git writes it as it is, without its own quotes and escapes.
// The worktree of a run on Console credit is the exception: nobody has looked at what the run made, and an ignored folder may be all of
// it, so every ignored path there is worth keeping.
const DISPOSABLE_IGNORED = new Set(config.janitor.disposableIgnored);
const keepWorthyIgnored = (statusText, name = '') => String(statusText || '').split(String(statusText).includes('\0') ? '\0' : '\n')
  .filter((line) => line.startsWith('!! '))
  .map((line) => line.slice(3).replace(/^"|"$/g, ''))
  .filter((file) => CREDIT_WORKTREE_NAME.test(name) || !file.split('/').filter(Boolean).some((part) => DISPOSABLE_IGNORED.has(part)));

const planWorktrees = (worktrees, ctx) => worktrees.map((wt) => ({ ...wt, ...decideWorktree(wt, ctx) }));

// The ids of the gates that run now, by checks.json. A gate waiting for the machine lock (phase 'queued') has no startedAt yet, only
// queuedAt: it counts from there, with the longest machine wait (two levels of the lock and the orphan wait) on top of its run.
// A queued record that names its gate's process (owner, ownerStartC: verify.js recordQueued) counts only while that very process runs:
// a gate killed while it waited left its record "running, queued", and its task's worktree was kept for hours (TASK-644, audit A4-11).
// ownerAlive(pid, start): for tests.
const runningGates = (checks, { now = Date.now(), maxSeconds, machineWaitSeconds = 3600, ownerAlive = (pid, start) => require('./merge-owner').ownerAlive(pid, start) } = {}) => Object.values(checks || {}).filter((c) => {
  if (!c || c.result !== 'running') return false;
  if (c.startedAt) return (now - Date.parse(c.startedAt)) / 1000 < maxSeconds;
  if (c.phase === 'queued' && Number.isInteger(c.owner) && c.owner > 1 && !ownerAlive(c.owner, c.ownerStartC || '')) return false;
  return c.phase === 'queued' && (now - Date.parse(c.queuedAt || 0)) / 1000 < maxSeconds + 2 * machineWaitSeconds + 300;
}).map((c) => (/^TASK-\d+(?:\.\d+)*$/i.test(String(c.task || '')) ? String(c.task).toUpperCase() : c.task));

// How long a "running" gate record counts: the gate's own limit and five minutes, at least 35 minutes. No limit (0): as long as a
// holder of the machine lock is believed (docs/REFERENCE.md).
const NO_LIMIT_GATE_SECONDS = 4 * 3600;
const gateMaxSeconds = (timeout) => {
  const seconds = Number(timeout);
  if (seconds === 0) return NO_LIMIT_GATE_SECONDS;
  return Math.max(35 * 60, Number.isFinite(seconds) ? seconds + 5 * 60 : 0);
};
const machineWaitSecondsOf = (value) => (Number.isFinite(Number(value || 3600)) ? Number(value || 3600) : 3600);

// A path on a volume that is not mounted right now (macOS /Volumes, Linux /mnt, /media, /run/media, a Windows drive): its worktree is
// not gone, only out of reach, so nothing about it may be pruned or unlinked. It is out of reach when the folder that holds the
// volumes is the nearest one there is, or (Linux) what is there is an empty mount point.
const MOUNT_BASES = new Set(['/', '/Volumes', '/mnt', '/media', '/run', '/run/media']);
const onMissingVolume = (target, { platform = process.platform, exists = fs.existsSync, list = (dir) => fs.readdirSync(dir) } = {}) => {
  if (platform === 'win32') { const root = path.win32.parse(path.win32.resolve(target)).root; return /^[a-z]:\\$/i.test(root) && !exists(root); }
  const full = path.posix.resolve(target);
  if (!/^\/(?:Volumes|mnt|media|run\/media)\//.test(full)) return false;
  let near = path.posix.dirname(full);
  while (near !== '/' && !exists(near)) near = path.posix.dirname(near);
  if (MOUNT_BASES.has(near)) return !exists(full);
  if (near.startsWith('/Volumes/') || exists(full)) return false;
  try { return list(near).length === 0; } catch { return true; }
};

// `simctl shutdown` that failed, or ran into its limit, leaves the simulator booted: said as a failure, not as closed. run(cmd, args,
// timeout) -> the output, or null when the command failed.
const shutdownSim = (udid, run) => {
  const shut = run('xcrun', ['simctl', 'shutdown', udid], 60000);
  const listed = run('xcrun', ['simctl', 'list', 'devices', 'booted', '-j']);
  let booted = null;
  try { booted = Object.values(JSON.parse(listed).devices).flat().some((d) => d.udid === udid && d.state === 'Booted'); } catch { /* not known */ }
  if (booted || (booted === null && shut === null)) throw new Error('simctl shutdown did not close it');
  return 'simctl shutdown';
};

module.exports = { gateMaxSeconds, machineWaitSecondsOf, onMissingVolume, shutdownSim, runningGates, SERVICE_KINDS, keepWorthyIgnored, agentRows, MAIN_GATE_ONLY, OPEN_AGENT_MAX_SECONDS, UNSCOPED_KINDS, WORKTREES_DIR, MAIN_BRANCH, PERMANENT_WORKTREES, WORKTREE_REMOVE_IDLE_SECONDS, WORKTREE_ASK_IDLE_SECONDS, worktreeTask, worktreeTasks, decideWorktree, planWorktrees, CHROME_DRIVER_MAX_SECONDS, GATE_MENTION, MERGE_MENTION, PS_COLUMNS, isTerminalShell, ownerOf, inProject, PROJECT_ROOT, MAIN_APP, isMainCheckout, PROTECTED_PORTS, YOUNG_SECONDS, SIM_MAX_SECONDS, STALE_AGENT_SECONDS, parseEtime, parsePs, classify, taskOf, protectedPids, candidates, agentSets, decide, plan, ancestorsOf, descendantsOf };
