// Per-project monitor configuration. One project = one config file = one port = one state directory.
//
// The config lives at <project root>/.claude/monitor.json. It is found by walking up from the working directory, so a
// script started inside a sub-folder still lands on its own project and never on another one. A linked git worktree
// belongs to the project of its main checkout: the search continues there, so a config file that is committed (and so
// copied into every worktree) never splits the project's state.
// AGENTDESK_CONFIG=<file> (before: MONITOR_CONFIG, still read) names the file explicitly (shims, test instances); only then may the file set "root" or point
// its folders outside the project root.
// A session the user bound to another project's monitor (lib/session-binding.js) uses that one, whatever folder it is in.
// No outside dependencies.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isBranchName } = require('./branch-name');
const { cliCommand, shownPath } = require('./cli-command');
const { inQuotes } = require('./plain-name');
const { envValue } = require('./env-names');
const { configNotes } = require('./config-keys');
const { readHead, readPlainFile } = require('./project-file');
const { realPath, isSameFolder, otherBacklog } = require('./checkouts');
const { isInside, leadsOutside, confinedProblem, ROOT_ONLY_EXPLICIT } = require('./path-rules');
const files = require('./platform/files');
const { BindingError, bindingUnknown, readBinding, sessionIdIn } = require('./session-binding');

const CONFIG_RELATIVE_PATH = path.join('.claude', 'monitor.json');
const KNOWN_UNSCOPED_KINDS = ['chrome', 'sim', 'emulator'];
// A gate has one full lane and, optionally, a fast one for task branches. The page draws exactly these two.
const LANE_NAMES = ['fast', 'full'];
const DEFAULT_GATE_TIMEOUT_SECONDS = 3600;
// Scripts the janitor recognises by path (relative to a checkout). The defaults are common names; a project
// with other names lists its own under "janitor".
const DEFAULT_JANITOR_SCRIPTS = {
  fixtureScripts: ['scripts/qa-fixture-server.js'], // a QA fixture server
  nextLauncherScripts: ['scripts/start-next.js'], // a launcher that runs Next in-process (`--dev` = next dev)
  plumbingScripts: ['scripts/test-lane.js', 'scripts/test-mariadb-isolated.js'], // wrappers that only start other things
};
// Ignored files that are safe to lose with a merged worktree (dependencies and build output).
const DEFAULT_DISPOSABLE_IGNORED = ['node_modules', '.next', 'dist', 'build', 'out', 'coverage', '.turbo', '.cache', '.DS_Store'];
const INIT_LANES = { full: { command: 'npm test' } }; // what `init` writes
const DEFAULT_LANES = {
  full: { command: 'npm run verify', usualSeconds: 360 },
};

class MonitorConfigError extends Error {
  constructor(message, code = 'BAD_CONFIG') {
    super(message);
    this.name = 'MonitorConfigError';
    this.code = code;
  }
}

// The main checkout of a linked git worktree, or '' when dir is not one. A linked worktree has a `.git` FILE that says
// "gitdir: <main>/.git/worktrees/<name>" (a submodule's says ".git/modules/…" and is not a worktree). No git process is run.
const mainCheckoutOf = (dir) => {
  let text;
  try { text = readHead(path.join(dir, '.git')); } catch { return ''; } // a folder (.git of a main checkout), or nothing
  const found = /^gitdir:\s*(.+?)\s*$/m.exec(text);
  if (!found) return '';
  const gitDir = path.resolve(dir, found[1]);
  if (files.leavesComputer(dir, gitDir)) return '';
  const worktreesDir = path.dirname(gitDir);
  if (path.basename(worktreesDir) !== 'worktrees') return '';
  const commonDir = path.dirname(worktreesDir);
  return path.basename(commonDir) === '.git' ? path.dirname(commonDir) : '';
};

// The config of the project that owns startDir: the nearest ancestor (itself included) that holds .claude/monitor.json,
// where a linked git worktree is replaced by its main checkout on the way up. '' when there is none.
const MAX_JUMPS = 4; // more only when .git files name each other, or a long row of them: then nothing is found, as in on-agent-tool.sh
const findConfigFile = (startDir) => {
  let dir = path.resolve(startDir);
  const jumped = new Set();
  let jumps = 0;
  for (;;) {
    const main = jumped.has(files.key(dir)) ? '' : mainCheckoutOf(dir);
    if (main && files.key(main) !== files.key(dir)) { if (++jumps > MAX_JUMPS) return ''; jumped.add(files.key(dir)); jumped.add(files.key(main)); dir = main; continue; }
    const candidate = path.join(dir, CONFIG_RELATIVE_PATH);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return '';
    dir = parent;
  }
};

// Where the config comes from.
//   CLI scripts: AGENTDESK_CONFIG, else the working directory, else CLAUDE_PROJECT_DIR.
//   Hooks (forHook): the session's project folder first (CLAUDE_PROJECT_DIR), then the event's cwd, so a session whose cwd wandered
//   into another monitored project still records into its own. AGENTDESK_CONFIG is ignored there (a shell that still has it
//   exported would send every session's agents to that one project) unless AGENTDESK_HOOKS_USE_MONITOR_CONFIG=1 allows it.
//   Both: a AGENTDESK_CONFIG that counts comes first, then the monitor the session is bound to, then the folders. session: the id from the
//   hook's event, or the one the MCP server worked out; a script reads it from its environment. A binding that cannot be followed is an
//   error (code BINDING): falling back to the folder's monitor would mix two projects without a word.
const bindingOf = ({ env = process.env, session = sessionIdIn(env) }) => {
  try { return readBinding(session, env); }
  catch (e) { if (e instanceof BindingError) throw new MonitorConfigError(e.message, 'BINDING'); throw e; }
};
const locateConfigFile = ({ cwd = process.cwd(), env = process.env, forHook = false, session, ignoreBinding = false } = {}) => {
  const envConfigAllowed = !forHook || env.AGENTDESK_HOOKS_USE_MONITOR_CONFIG === '1';
  const named = envValue('AGENTDESK_CONFIG', env);
  if (named && envConfigAllowed) return { file: path.resolve(named), explicit: true };
  const binding = ignoreBinding ? null : bindingOf({ env, session });
  if (binding && binding.config) {
    if (!fs.existsSync(binding.config)) throw new MonitorConfigError(`the monitor this session is bound to is gone: ${binding.config} does not exist`, 'BINDING');
    return { file: binding.config, explicit: false, bound: { at: binding.at } };
  }
  const startDirs = forHook ? [env.CLAUDE_PROJECT_DIR, cwd] : [cwd, env.CLAUDE_PROJECT_DIR];
  for (const startDir of startDirs.filter(Boolean)) {
    const file = findConfigFile(startDir);
    if (file) return { file, explicit: false };
  }
  return { file: '', explicit: false };
};

const readRawConfig = (file) => {
  let text;
  try { text = readPlainFile(file); }
  catch (e) {
    // Only a file that is not there means "no monitor". One that is there and cannot be read (rights, a folder, EMFILE) is a broken
    // config: the hooks say so instead of going silent.
    throw new MonitorConfigError(`cannot read monitor config ${shownPath(file)}: ${e.code === 'ENOTFILE' ? e.message : inQuotes(e.message)}`, e.code === 'ENOENT' || e.code === 'ENOTDIR' ? 'NO_CONFIG' : 'BAD_CONFIG');
  }
  let raw;
  try { raw = JSON.parse(text); }
  catch (e) { throw new MonitorConfigError(`monitor config ${file} is not valid JSON: ${e.message}`); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new MonitorConfigError(`monitor config ${file} must be a JSON object`);
  return raw;
};

const requirePort = (value, file, field = 'port') => {
  if (!Number.isInteger(value) || value < 1024 || value > 65535) throw new MonitorConfigError(`${file}: "${field}" must be an integer between 1024 and 65535`);
  return value;
};

// Whether somebody set a gate command for this project: one that is neither built in nor written by `init`.
const hasOwnLanes = (lanes) => Boolean(lanes && typeof lanes === 'object') && Object.entries(lanes)
  .filter(([, lane]) => lane?.command !== undefined) // a lane without one keeps the built-in command
  .some(([name, lane]) => ![DEFAULT_LANES, INIT_LANES].some((known) => known[name]?.command === String(lane?.command || '').trim()));

const normalizeLanes = (lanes, file) => {
  const source = { ...DEFAULT_LANES, ...(lanes && typeof lanes === 'object' ? lanes : {}) };
  // a full lane given in part (only usualSeconds, say) keeps what it does not say from the built-in one
  const { full } = source;
  if (full && typeof full === 'object' && !Array.isArray(full) && full.command === undefined) source.full = { ...DEFAULT_LANES.full, ...full };
  const unknownLanes = Object.keys(source).filter((name) => !LANE_NAMES.includes(name));
  if (unknownLanes.length) throw new MonitorConfigError(`${file}: gate.lanes may only hold ${LANE_NAMES.join(' and ')} (got ${unknownLanes.join(', ')})`);
  const out = {};
  for (const name of LANE_NAMES.filter((known) => source[known] !== undefined)) {
    const lane = source[name];
    if (!lane || typeof lane.command !== 'string' || !lane.command.trim()) throw new MonitorConfigError(`${file}: gate.lanes.${name}.command must be a non-empty string`);
    out[name] = {
      command: lane.command.trim(),
      usualSeconds: Number(lane.usualSeconds) > 0 ? Number(lane.usualSeconds) : 300,
      usualSecondsSet: Number(lanes?.[name]?.usualSeconds) > 0, // the project's own, not a built-in number
      explain: typeof lane.explain === 'string' ? lane.explain : '',
      // npm script that must exist in the checkout for this lane to run; without it the gate falls back to the default lane
      requiresScript: typeof lane.requiresScript === 'string' ? lane.requiresScript : '',
      // A command run in the checkout before the lane that prints {"browserFiles": [...]}; a non-empty list (or a plan that
      // cannot be read) makes the gate take the project's browser lock. Without it a non-full lane never takes that lock.
      planCommand: typeof lane.planCommand === 'string' ? lane.planCommand.trim() : '',
      // Takes the machine lock (lib/machine-lock.js): one heavy run of any project at a time on this computer. Default: full yes, fast no.
      machineLock: typeof lane.machineLock === 'boolean' ? lane.machineLock : name === 'full',
    };
  }
  return out;
};

const staleAfterHours = (raw, file) => {
  if (raw === undefined) return 6;
  const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw; // "6" counts as 6
  if (typeof value !== 'number' || !(value > 0)) throw new MonitorConfigError(`${file}: "requests.staleAfterHours" must be a number above 0`);
  return value;
};

// The first link in a folder the monitor writes to that would carry a write away, or null: one that leads outside the project, or one in the
// place of a state file that leads to another file of it (a cloned repository may bring run/server.pid -> .git/config). Looked at: the folder
// itself and the subfolders the monitor writes in; a project's own subfolders there (reports and the like) are never written by it. A link to
// a folder inside the project is the user's choice; what is deleted there is checked again (own-folder.js).
const WRITTEN_SUBFOLDERS = ['logs', 'locks', 'run', path.join('run', 'agents'), path.join('run', 'asked'), path.join('run', 'permission'), path.join('run', 'coordinator'), 'archive'];
const STATE_FILE_NAME = /^action-token|\.(?:json|jsonl|geojson|txt|log|lock|break|pid|prev|gz|tmp|wake|unsure|listed|now)$|\.log\.1$/;
const leadsToFolder = (link) => { try { return fs.statSync(link).isDirectory(); } catch { return false; } };
const leakingEntry = (root, store) => {
  for (const dir of [store, ...WRITTEN_SUBFOLDERS.map((name) => path.join(store, name))]) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const { name } of entries.filter((entry) => files.isLinkEntry(entry, path.join(dir, entry.name)))) {
      const link = path.join(dir, name);
      if (leadsOutside(root, link)) return { link, why: 'is a symlink that leads outside the project root' };
      if (STATE_FILE_NAME.test(name) && !leadsToFolder(link)) return { link, why: 'is a symlink in the place of a file the monitor writes' };
    }
  }
  return null;
};

// Whether the home folder is `folder` or lies somewhere below it, both by real path. The text is not enough: /System/Volumes/Data holds
// /Users/x too, so the end of the home's path is looked for below the folder. A link there that leads to the home does not count.
const holdsHome = (folder, home) => {
  if (isInside(folder, home)) return true;
  const steps = home.split(path.sep).filter(Boolean);
  return [...steps, ''].some((_step, at) => { const there = path.join(folder, ...steps.slice(at)); return isSameFolder(there, home) && isInside(folder, realPath(there)); });
};
// A root that is the disk root, the home folder or a folder around it would make every process and folder below it "part of the project".
// The home is the account's; $HOME counts too, but not what is around it: it can be set to a folder inside a project. An account without
// an entry (some containers) leaves $HOME alone. With a home of "/" only the disk root is refused.
const homeOfAccount = () => { try { return os.userInfo().homedir; } catch { return ''; } };
const isTooWideRoot = (root) => {
  const real = realPath(root);
  if (files.key(real) === files.key(path.parse(real).root)) return true;
  const [account, named] = [homeOfAccount(), os.homedir()].map((home) => (home && path.isAbsolute(home) ? realPath(home) : ''));
  return Boolean(account && holdsHome(real, account)) || Boolean(named && (files.key(real) === files.key(named) || isSameFolder(real, named)));
};

// ownerSteps: false, true, or { enabled, verbs: { ar, en }, skipVerbs: { ar, en } }. "verbs" are added to the built-in step verbs,
// "skipVerbs" are removed from them. A wrong shape is an error, never a silently disabled or widened check.
const ownerStepsOf = (value, file, key) => {
  const fail = (what) => { throw new MonitorConfigError(`${file}: "${key}${what}`); };
  if (value === undefined || typeof value === 'boolean') return { enabled: value !== false, verbs: {}, skipVerbs: {} };
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('" must be true, false or an object');
  if (value.enabled !== undefined && typeof value.enabled !== 'boolean') fail('.enabled" must be true or false');
  const wordLists = (lists, field) => {
    if (lists === undefined) return {};
    const isWordList = (list) => Array.isArray(list) && list.length > 0 && list.every((word) => typeof word === 'string' && word.trim());
    const valid = lists && typeof lists === 'object' && !Array.isArray(lists) && Object.keys(lists).every((language) => ['ar', 'en'].includes(language) && isWordList(lists[language]));
    if (!valid) fail(`.${field}" must be { "ar": [...], "en": [...] } with non-empty lists of words`);
    return Object.fromEntries(Object.entries(lists).map(([language, words]) => [language, words.map((word) => word.trim())]));
  };
  return { enabled: value.enabled !== false, verbs: wordLists(value.verbs, 'verbs'), skipVerbs: wordLists(value.skipVerbs, 'skipVerbs') };
};

// It goes to git as an argument, so it must be a branch name (lib/branch-name.js); anything that is not text means `main`, as before.
const mainBranchNameOf = (value, file) => {
  if (typeof value !== 'string' || !value) return 'main';
  if (!isBranchName(value)) throw new MonitorConfigError(`${file}: "mainBranch" must be the name of a git branch (not starting with "-", no spaces)`);
  return value;
};

// dispatchReminder, coordinatorReminders, editGuard, resultGuard, readyReminder, replyLanguage, roleLine, autoGate: true, false, or { enabled }. fallback: when it is not set.
const switchOf = (value, file, key, fallback = true) => {
  const enabled = value && typeof value === 'object' && !Array.isArray(value) ? value.enabled : value;
  if (value === null || (enabled !== undefined && typeof enabled !== 'boolean')) throw new MonitorConfigError(`${file}: "${key}" must be true, false or { "enabled": true or false }`);
  return { enabled: enabled === undefined ? fallback : enabled };
};

// workWake: true, false or { enabled, wakeOnStart, maxPerHour }. wakeOnStart: a gate or batch start wakes too (the owner, decision-348);
// maxPerHour: wakes an hour for the kinds that are not urgent (lib/work-events.js URGENT goes past it).
const WAKE_ON_START = true;
const workWakeOf = (value, file) => {
  const object = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const { enabled } = switchOf(value === undefined || typeof value === 'boolean' ? value : { enabled: object.enabled }, file, 'workWake');
  if (object.wakeOnStart !== undefined && typeof object.wakeOnStart !== 'boolean') throw new MonitorConfigError(`${file}: "workWake.wakeOnStart" must be true or false`);
  if (object.maxPerHour !== undefined && !(Number.isInteger(object.maxPerHour) && object.maxPerHour >= 1 && object.maxPerHour <= 60)) throw new MonitorConfigError(`${file}: "workWake.maxPerHour" must be a whole number from 1 to 60`);
  return { enabled, wakeOnStart: object.wakeOnStart ?? WAKE_ON_START, maxPerHour: object.maxPerHour ?? 12 };
};

const scriptList = (value, fallback, file, field) => {
  if (value === undefined) return fallback;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string' || !entry.trim())) throw new MonitorConfigError(`${file}: "janitor.${field}" must be a list of names`);
  return value.map((entry) => entry.trim().replace(/^\.\//, ''));
};

// gate.jobCommands: regular expressions (as strings) for the project's own gate commands. A background Bash command that
// matches one becomes a gate row on the monitor, like the CLI's `gate MAIN` (lib/background-jobs.js).
const MAX_JOB_PATTERN = 200;
const jobCommandsOf = (value, file) => {
  if (value === undefined) return [];
  const bad = (why) => new MonitorConfigError(`${file}: "gate.jobCommands" ${why}`);
  if (!Array.isArray(value)) throw bad('must be a list of regular expressions (strings)');
  return value.map((source) => {
    if (typeof source !== 'string' || !source.trim() || source.length > MAX_JOB_PATTERN) throw bad(`entries must be non-empty strings of at most ${MAX_JOB_PATTERN} characters`);
    try { new RegExp(source); } catch (e) { throw bad(`holds an invalid regular expression ${JSON.stringify(source)}: ${e.message}`); }
    return source;
  });
};

// deploy.backupPattern: absent or "" means a deploy records no backup. Anything else must hold {stamp}: a pattern that is dropped or
// never filled in would lose the backup requirement or the stamp without a word.
const backupPatternOf = (value, file) => {
  if (value === undefined || value === '') return '';
  if (typeof value !== 'string' || !value.includes('{stamp}')) throw new MonitorConfigError(`${file}: "deploy.backupPattern" must be a string that holds {stamp}, or left out`);
  return value;
};

const gateTimeoutSeconds = (value, file) => {
  if (value === undefined) return DEFAULT_GATE_TIMEOUT_SECONDS;
  if (typeof value !== 'number' || !(value >= 0)) throw new MonitorConfigError(`${file}: "gate.timeoutSeconds" must be a number of seconds (0 = no limit)`);
  return value;
};

const streamEventsOf = (value, file) => {
  if (value === undefined) return true;
  if (typeof value !== 'boolean') throw new MonitorConfigError(`${file}: "gate.streamEvents" must be true or false`);
  return value;
};

// gate.remote (lib/remote-gate.js): the full gate on the owner's Linux server, checked here. Off unless "enabled" is a real true;
// the keys and the allowed-signers file live in the state folder unless named.
const REMOTE_HOST = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const REMOTE_USER = /^[a-z_][a-z0-9_-]{0,31}$/;
const remoteGateOf = (value, { file, stateDir, root, confined }) => {
  const raw = value === undefined ? {} : value;
  const bad = (key, why) => new MonitorConfigError(`${file}: "gate.remote${key ? `.${key}` : ''}" ${why}`);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('', 'must be an object');
  const enabled = raw.enabled ?? false;
  if (typeof enabled !== 'boolean') throw bad('enabled', 'must be true or false');
  const host = raw.host ?? '';
  if (typeof host !== 'string' || (host && !REMOTE_HOST.test(host))) throw bad('host', 'must be a host name');
  if (enabled && !host) throw bad('host', 'is needed when gate.remote.enabled is true');
  const user = raw.user ?? 'agentdesk-gate';
  if (typeof user !== 'string' || !REMOTE_USER.test(user)) throw bad('user', 'must be a user name');
  const runner = raw.runner ?? (host ? `${user}@${host}` : '');
  if (typeof runner !== 'string' || (runner && !/^[A-Za-z0-9@._-]+$/.test(runner))) throw bad('runner', 'must be the principal of the runner key in the allowed-signers file');
  const pathOf = (key, fallback) => {
    if (raw[key] !== undefined && (typeof raw[key] !== 'string' || !raw[key])) throw bad(key, 'must be a path');
    return confined(`gate.remote.${key}`, raw[key] ? path.resolve(root, raw[key]) : path.join(stateDir, 'remote-gate', fallback));
  };
  const allowedSkips = raw.allowedSkips ?? [];
  if (!Array.isArray(allowedSkips) || allowedSkips.some((entry) => typeof entry !== 'string' || !entry.trim())) throw bad('allowedSkips', 'must be a list of skip reasons or test names');
  const macLane = raw.macLane ?? '';
  if (typeof macLane !== 'string') throw bad('macLane', 'must be a command, or ""');
  // the runner cannot test what only macOS can: on, a merge would pass without those tests
  if (enabled && !macLane.trim()) throw bad('macLane', 'is needed when gate.remote.enabled is true: the command of the tests only macOS can run (this project: "npm run test:mac")');
  const recheckOneIn = raw.recheckOneIn ?? 10;
  if (!Number.isInteger(recheckOneIn) || recheckOneIn < 0) throw bad('recheckOneIn', 'must be a whole number (0 = never)');
  const timeoutSeconds = raw.timeoutSeconds ?? 3600;
  if (typeof timeoutSeconds !== 'number' || !(timeoutSeconds > 0)) throw bad('timeoutSeconds', 'must be a number of seconds');
  return { enabled, host, user, runner, identity: pathOf('identity', 'id_ed25519'), allowedSigners: pathOf('allowedSigners', 'allowed_signers'), allowedSkips, macLane: macLane.trim(), recheckOneIn, timeoutSeconds };
};

const KILL_GUARD_MODES = ['block', 'warn', 'off'];
const killGuardMode = (value, file, key = 'killGuard') => {
  if (value === undefined) return 'block';
  if (!KILL_GUARD_MODES.includes(value)) throw new MonitorConfigError(`${file}: "gate.${key}" must be one of ${KILL_GUARD_MODES.join(', ')}`);
  return value;
};

const PRICE_FIELDS = ['input', 'output', 'cacheWrite', 'cacheRead'];
const pricingOf = (value, file) => {
  if (value === undefined) return {};
  if (value === false) return false;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new MonitorConfigError(`${file}: "pricing" must be false or an object of { "model-id": { input, output, cacheWrite, cacheRead } } in US dollars per million tokens`);
  for (const [model, entry] of Object.entries(value)) {
    const bad = !entry || typeof entry !== 'object' || PRICE_FIELDS.some((field) => typeof entry[field] !== 'number' || !Number.isFinite(entry[field]) || entry[field] < 0);
    if (bad) throw new MonitorConfigError(`${file}: "pricing"."${model}" needs four numbers of 0 or more: ${PRICE_FIELDS.join(', ')} (US dollars per million tokens)`);
  }
  return value;
};

// The scheduler (lib/scheduler), the list «Ready now»: a view, it starts nothing. A number out of range falls back to the default.
// Keys of older versions (loadHard, budget, learning, …) are ignored.
const SCHEDULER_MODES = ['off', 'suggest'];
// A number may also be written as a string ("10"): it counts as that number.
const numericOf = (value) => (typeof value === 'string' && value.trim() !== '' ? Number(value) : value);
const numberIn = (value, min, max, fallback) => {
  const number = numericOf(value);
  return typeof number === 'number' && Number.isFinite(number) && number >= min && number <= max ? number : fallback;
};
const schedulerOf = (value, file) => {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  if (raw.mode !== undefined && !SCHEDULER_MODES.includes(raw.mode)) throw new MonitorConfigError(`${file}: "scheduler.mode" must be one of ${SCHEDULER_MODES.join(', ')}`);
  return {
    mode: raw.mode || 'suggest',
    maxHeavy: numberIn(raw.maxHeavy, 0, 16, 3), // Opus and Fable agents at once: shown as room, never a limit
    loadStart: numberIn(raw.loadStart, 0.5, 1000, null), // load average that counts as high; null: the machine's core count
  };
};

// How many tasks may be open (lib/task-new.js) and running at once. No "open" is no cap (null), the default. A wrong value stops: a
// cap that falls back in silence is no cap.
const taskCapOf = (value, file) => {
  const cap = { open: null, running: 3 };
  if (value === undefined) return cap;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new MonitorConfigError(`${file}: "taskCap" must be an object like { "open": 12, "running": 3 }`);
  for (const key of Object.keys(cap)) {
    if (value[key] === undefined) continue;
    if (!Number.isInteger(value[key]) || value[key] < 1 || value[key] > 1000) throw new MonitorConfigError(`${file}: "taskCap.${key}" must be a whole number from 1 to 1000`);
    cap[key] = value[key];
  }
  return cap;
};

// Without "backlogDir": `backlog`, or the other folder Backlog.md uses in the repo ('.backlog', one named in backlog.config.yml).
// One that leads out of the project is not taken by itself.
const defaultBacklog = (root, repo) => {
  const usual = path.resolve(repo, 'backlog');
  const other = otherBacklog({ root: repo, repo, backlogDir: usual }, { empty: true });
  return other && !leadsOutside(root, other) ? other : usual;
};

const commandOf = (value, file, key) => {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') throw new MonitorConfigError(`${file}: "${key}" must be a command, written as a string`);
  return value.trim();
};

const normalize = (raw, file, explicit) => {
  if (typeof raw.name !== 'string' || !raw.name.trim()) throw new MonitorConfigError(`${file}: "name" is required`);
  if (raw.root !== undefined && !explicit) throw new MonitorConfigError(`${file}: ${ROOT_ONLY_EXPLICIT}`);
  const root = raw.root ? path.resolve(raw.root) : path.dirname(path.dirname(file));
  if (isTooWideRoot(root)) throw new MonitorConfigError(`${file}: the project root would be ${root}; a monitor project cannot be the home folder, a folder around it or the disk root (everything below would belong to it)`);
  // A project file may only point inside its own root: a cloned repo's config must not be able to make the hooks write, or the
  // server read, anywhere else. A file named by AGENTDESK_CONFIG is the user's own choice and is not limited.
  const confined = (field, target) => {
    const problem = explicit ? '' : confinedProblem(root, field, target);
    if (problem) throw new MonitorConfigError(`${file}: ${problem}`);
    return target;
  };
  const confinedStore = (field, target) => {
    const leak = explicit ? null : leakingEntry(root, confined(field, target));
    if (leak) throw new MonitorConfigError(`${file}: ${leak.link}, inside "${field}", ${leak.why}; remove it, and if what it leads to matters put the real file or folder in its place`, 'STATE_LINK');
    return target;
  };
  const inRoot = (value, fallback) => path.resolve(root, typeof value === 'string' && value ? value : fallback);
  const port = requirePort(raw.port, file);
  const repo = confined('repo', inRoot(raw.repo, '.'));
  const stateDir = confinedStore('stateDir', inRoot(raw.stateDir, path.join('.monitor', 'state')));
  const gate = raw.gate && typeof raw.gate === 'object' ? raw.gate : {};
  const lanes = normalizeLanes(gate.lanes, file);
  // a list that is not one never falls back to "nothing" in silence: a port would be left unprotected
  const listOf = (value, field) => {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) throw new MonitorConfigError(`${file}: "${field}" must be a list`);
    return value;
  };
  const unscopedKinds = listOf(raw.janitor?.unscopedKinds, 'janitor.unscopedKinds');
  // only a real true or false: "false" in quotes must not leave the janitor on without a word
  const janitorEnabled = raw.janitor?.enabled ?? true;
  if (typeof janitorEnabled !== 'boolean') throw new MonitorConfigError(`${file}: janitor.enabled must be true or false`);
  const janitorAuto = raw.janitor?.auto ?? true;
  if (typeof janitorAuto !== 'boolean') throw new MonitorConfigError(`${file}: janitor.auto must be true or false`);
  const unknownKinds = unscopedKinds.filter((kind) => !KNOWN_UNSCOPED_KINDS.includes(kind));
  if (unknownKinds.length) throw new MonitorConfigError(`${file}: janitor.unscopedKinds may only hold ${KNOWN_UNSCOPED_KINDS.join(', ')} (got ${unknownKinds.join(', ')})`);
  const extraPorts = listOf(raw.protectedPorts, 'protectedPorts').map((p) => requirePort(p, file, 'protectedPorts[]'));
  return {
    file,
    root,
    notes: () => configNotes(raw), // what in the file has no effect: said by init, start and status, never refused
    name: raw.name.trim(),
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().replace(/^(.+) - AgentDesk$/, 'AgentDesk - $1') : `AgentDesk - ${raw.name.trim()}`,
    language: typeof raw.language === 'string' ? raw.language : 'en',
    // false: do not add a .claude/launch.json entry for the monitor and do not ask the session to open the page in the desktop app's browser pane
    openInBrowser: raw.openInBrowser !== false,
    // false: the page offers no desktop notifications (the bell is not shown)
    notifications: raw.notifications !== false,
    // false: a builder's confirmed launch no longer moves its task from To Do to In Progress (lib/task-status-events.js)
    statusFromEvents: raw.statusFromEvents !== false,
    port,
    repo,
    backlogDir: confined('backlogDir', typeof raw.backlogDir === 'string' && raw.backlogDir ? path.resolve(repo, raw.backlogDir) : defaultBacklog(root, repo)),
    worktreesDir: confined('worktreesDir', inRoot(raw.worktreesDir, 'worktrees')),
    mainBranch: mainBranchNameOf(raw.mainBranch, file),
    stateDir,
    archiveDir: confinedStore('archiveDir', inRoot(raw.archiveDir, path.join(path.relative(root, path.dirname(stateDir)) || '.', 'archive'))),
    // host names whose mention in a job's command marks it as running on the server (the Linux icon)
    remoteHosts: [...new Set(listOf(raw.remoteHosts, 'remoteHosts').filter((h) => typeof h === 'string' && h.trim()).map((h) => h.trim()))],
    protectedPorts: [...new Set([port, ...extraPorts])],
    permanentWorktrees: listOf(raw.permanentWorktrees, 'permanentWorktrees').map(String),
    gate: {
      lanes,
      hasOwnLanes: hasOwnLanes(gate.lanes),
      // TASK-n gates run the fast lane when the project has one; every other id (MAIN) runs the full lane
      taskLane: lanes.fast ? 'fast' : 'full',
      testDir: confined('gate.testDir', path.resolve(repo, typeof gate.testDir === 'string' && gate.testDir ? gate.testDir : 'test')),
      testNamesFile: typeof gate.testNames === 'string' && gate.testNames ? confined('gate.testNames', path.resolve(root, gate.testNames)) : '',
      // verify.js stops a gate that runs longer than this (a hung test would otherwise keep the checkout lock for ever); 0 = no limit
      timeoutSeconds: gateTimeoutSeconds(gate.timeoutSeconds, file),
      // a gate starts its tests only while the 1-minute load is at most this many times the core count (verify.js); 1 = the core count
      loadStartPerCore: numberIn(gate.loadStartPerCore, 0.1, 100, 1),
      // 0.2.2: the gate prints GATE-STEP / GATE-FAIL / GATE-DONE event lines (lib/gate-events.js); false = only with --events-only
      streamEvents: streamEventsOf(gate.streamEvents, file),
      jobCommands: jobCommandsOf(gate.jobCommands, file),
      // hooks/guard-kill.js, while a gate runs: 'block' refuses a Bash command that would kill the gate's processes, 'warn' lets it
      // run with a warning, 'off' does nothing
      killGuard: killGuardMode(gate.killGuard, file),
      // hooks/guard-checkout.js, while a gate holds a checkout: 'block' refuses git checkout/switch/reset --hard/merge/
      // rebase/pull in that checkout, 'warn' lets it run with a warning, 'off' does nothing
      checkoutGuard: killGuardMode(gate.checkoutGuard, file, 'checkoutGuard'),
      // the full gate of `merge` on a Linux runner, signed and checked here (lib/remote-gate.js); off by default
      remote: remoteGateOf(gate.remote, { file, stateDir, root, confined }),
      // `merge` (lib/merge-checks.js, TASK-652): a short command run before each full gate, whose red names the failing branch with no
      // full run; and the command that runs some test files (their paths are added to it), for a failed full gate: rerun, the same
      // files on the protected branch, and a bisect by those files. '' = not used (the default).
      quickCommand: commandOf(gate.quickCommand, file, 'gate.quickCommand'),
      filesCommand: commandOf(gate.filesCommand, file, 'gate.filesCommand'),
    },
    // defined: monitor.json has a "deploy" block, so the project deploys even with no backups and nothing on record yet (stagesOf)
    deploy: { backupPattern: backupPatternOf(raw.deploy?.backupPattern, file), ...(raw.deploy ? { defined: true } : {}) },
    janitor: {
      enabled: janitorEnabled, // false: nothing is closed or removed, by the watcher, a gate or --apply; the dry run still works
      auto: janitorAuto, // false: the server starts no run of its own (lib/janitor-runs.js)
      unscopedKinds,
      // true: nobody but a gate should run a dev server in the main checkout, so a leftover there is closed whatever its age.
      // false (default): the main checkout is where people work; a dev server there is never closed, only asked about.
      mainCheckoutGateOnly: raw.janitor?.mainCheckoutGateOnly === true,
      fixtureScripts: scriptList(raw.janitor?.fixtureScripts, DEFAULT_JANITOR_SCRIPTS.fixtureScripts, file, 'fixtureScripts'),
      nextLauncherScripts: scriptList(raw.janitor?.nextLauncherScripts, DEFAULT_JANITOR_SCRIPTS.nextLauncherScripts, file, 'nextLauncherScripts'),
      plumbingScripts: scriptList(raw.janitor?.plumbingScripts, DEFAULT_JANITOR_SCRIPTS.plumbingScripts, file, 'plumbingScripts'),
      // the project's names are ADDED to the built-in ones: listing "runtime" must not make node_modules block every worktree
      disposableIgnored: [...new Set([...DEFAULT_DISPOSABLE_IGNORED, ...scriptList(raw.janitor?.disposableIgnored, [], file, 'disposableIgnored')])],
    },
    requests: { staleAfterHours: staleAfterHours(raw.requests?.staleAfterHours, file) },
    // the session guard's "step asked of the owner with no card" check (lib/owner-steps.js); false, or { "enabled": false }, turns it off.
    // "verbs" ({ ar, en }) are added to the built-in step verbs, "skipVerbs" are removed from them
    // also written "closingCheck", which wins
    ownerSteps: [ownerStepsOf(raw.ownerSteps, file, 'ownerSteps'), ...(raw.closingCheck === undefined ? [] : [ownerStepsOf(raw.closingCheck, file, 'closingCheck')])].pop(),
    // the reminder to a main session that edits project files itself (lib/direct-edit.js); false, or { "enabled": false }, turns it off
    dispatchReminder: switchOf(raw.dispatchReminder, file, 'dispatchReminder'),
    // the reminders about task statuses, a shared git stash and new kinds of hook errors (hooks/session-guard.js); false turns them off
    coordinatorReminders: switchOf(raw.coordinatorReminders, file, 'coordinatorReminders'),
    // the main session's edits refused, except its memory folder, plan files and own scratchpad (lib/coordinator-role.js); false, or { "enabled": false }, turns it off
    editGuard: switchOf(raw.editGuard, file, 'editGuard'),
    // a TASK agent's result marked "not delivered" until the owner hears of it, and Stop's question about it (lib/result-delivery.js); false, or { "enabled": false }, turns it off
    resultGuard: switchOf(raw.resultGuard, file, 'resultGuard'),
    // «TASK-n is ready»: the feed line, the coordinator's reminder and the page's age (lib/scheduler/ready-watch.js)
    readyReminder: switchOf(raw.readyReminder, file, 'readyReminder'),
    // the coordinator told to reply in "language", and Stop's one request to rewrite a last message in another (lib/reply-language.js); false, or { "enabled": false }, turns it off
    replyLanguage: switchOf(raw.replyLanguage, file, 'replyLanguage'),
    // the role line on the Work tab (lib/role-line.js); false, or { "enabled": false }, turns it off
    roleLine: switchOf(raw.roleLine, file, 'roleLine'),
    // the server starts the next batch gate by itself (lib/auto-gate.js); off unless true, or { "enabled": true }
    autoGate: switchOf(raw.autoGate, file, 'autoGate', false),
    // the coordinator woken by changes in the running work (lib/work-events.js): `WORK` lines of the button watcher; false turns it off
    workWake: workWakeOf(raw.workWake, file),
    // the header's internet-connection icon (a ping to 1.1.1.1 every 10 s, lib/net-ping.js); false, or { "enabled": false }, turns it off
    net: { enabled: raw.net !== false && raw.net?.enabled !== false },
    usage: {
      // token usage per model, counted from what Claude Code reports (lib/usage.js); false turns the counting off
      enabled: raw.usage?.enabled !== false,
      // optional local price file in LiteLLM's format; without it the built-in list prices are used (lib/prices.js)
      pricesFile: typeof raw.usage?.pricesFile === 'string' && raw.usage.pricesFile ? confined('usage.pricesFile', path.resolve(root, raw.usage.pricesFile)) : '',
    },
    // cost estimate in the usage panel: false turns it off; an object replaces or adds list prices per model, in US dollars per
    // million tokens ({ "model-id": { input, output, cacheWrite, cacheRead } }); see lib/prices.js for the built-in table
    pricing: pricingOf(raw.pricing, file),
    scheduler: schedulerOf(raw.scheduler, file),
    taskCap: taskCapOf(raw.taskCap, file),
    pages: { map: typeof raw.pages?.map === 'string' && raw.pages.map ? confined('pages.map', path.resolve(root, raw.pages.map)) : '' },
  };
};

let cached = null;

// The config of the project this process belongs to. Throws MonitorConfigError (code NO_CONFIG when there is no file).
const loadConfig = (options = {}) => {
  const useCache = !options.cwd && !options.env && !options.forHook && !options.session;
  if (useCache && cached) return cached;
  const { file, explicit, bound } = locateConfigFile(options);
  if (!file) throw new MonitorConfigError(`no ${CONFIG_RELATIVE_PATH} found in ${shownPath(options.cwd || process.cwd())} or any parent folder. This project has no monitor yet: in its main folder run /agentdesk:init in a Claude Code session (a name and a port are optional), or ${cliCommand('init')}`, 'NO_CONFIG');
  const config = { ...normalize(readRawConfig(file), file, explicit), ...(bound ? { bound } : {}) }; // bound: { at }, only when a session's binding chose it
  if (useCache) cached = config;
  return config;
};

// One on/off key as the file says it now, for what the running server follows without a restart.
const readSwitch = (file, key, fallback = true) => switchOf(readRawConfig(file)[key], file, key, fallback);

const loadConfigFile = (file) => normalize(readRawConfig(file), file, false); // another project's, named by its file

// For hooks: null when the project simply has no monitor (they must then do nothing). A broken config still throws.
const loadConfigIfPresent = (options = {}) => {
  try { return loadConfig(options); }
  catch (e) { if (e instanceof MonitorConfigError && e.code === 'NO_CONFIG') return null; throw e; }
};

// The other monitors a session that is or was bound has to do with: its folder's, and those it was bound to before. For the guards, which
// protect every one of them, and for the rows this session opened there. [] for a session that was never bound; one that cannot be
// loaded is left out. config: the monitor in use, or null.
const otherMonitors = (config, options = {}) => {
  let binding = null;
  try { binding = bindingOf(options); } catch { binding = { earlier: [] }; }
  if (!binding) return [];
  const load = (read) => { try { return read(); } catch { return null; } };
  const found = [load(() => loadConfig({ ...options, ignoreBinding: true })), ...[binding.config, ...binding.earlier].filter(Boolean).map((file) => load(() => loadConfigFile(file)))];
  const seen = new Set(config ? [files.key(config.file)] : []);
  return found.filter((other) => other && !seen.has(files.key(other.file)) && seen.add(files.key(other.file)));
};

// The monitors whose gates a hook protects: the one in use and the others above. A binding that cannot be followed takes no
// protection away from the folder's project.
const guardedMonitors = (options) => {
  let config = null;
  let failure = null;
  try { config = loadConfigIfPresent(options); } catch (e) { failure = e; }
  const others = otherMonitors(config, options);
  if (failure && !others.length) throw failure;
  return [...(config ? [config] : []), ...others];
};

// CLI entry points: print the reason and stop, instead of a stack trace.
const bindingHint = (error) => (error.code === 'BINDING' ? `. ${require('./cli-command').bindingWays()}` : '');
// When a sandbox hides the records, a bound session's command would act on its folder's monitor without a word. On stderr, so that what
// a command prints for a program stays as it is. `start`, `stop`, `status` and `bind` say it in their own output.
const sayBindingUnknown = (scriptName) => {
  const unknown = envValue('AGENTDESK_CONFIG') ? '' : bindingUnknown(sessionIdIn());
  if (unknown) console.error(`${scriptName}: ${unknown}`);
};
const loadConfigOrExit = (scriptName) => {
  require('./node-version').requireNode();
  try { const config = loadConfig(); sayBindingUnknown(scriptName); return config; }
  catch (e) {
    if (!(e instanceof MonitorConfigError)) throw e;
    console.error(`${scriptName}: ${require('./config-broken').configErrorText(e)}`);
    return process.exit(2);
  }
};

module.exports = { normalize, loadConfig, locateConfigFile, readSwitch, loadConfigFile, loadConfigIfPresent, otherMonitors, guardedMonitors, bindingHint, sayBindingUnknown, loadConfigOrExit, findConfigFile, mainCheckoutOf, isTooWideRoot, leadsOutside, MonitorConfigError, CONFIG_RELATIVE_PATH, INIT_LANES };
