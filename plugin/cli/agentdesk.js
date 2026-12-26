#!/usr/bin/env node
// One entry point for a project's monitor. The project is the one that owns the working directory (.claude/monitor.json).
//   node <plugin>/cli/agentdesk.js <command> [args]      `help` prints the list, `--version` the version
// Each command runs its script as a child process, so the process list still shows `monitor/verify.js`, `monitor/janitor.js`...
// (the janitor recognises and protects them by those names).
require('../monitor/lib/node-version').requireNode(); // first: older versions stop here with one line
const path = require('path');
const { spawn } = require('child_process');

const { cliCommand } = require('../monitor/lib/cli-command');
const { NO_DEBUGGER } = require('../monitor/lib/no-debugger');

const MONITOR_DIR = path.join(__dirname, '..', 'monitor');
const COMMANDS = {
  start: { script: 'control.js', prefix: ['start'], help: 'start this project\'s server and janitor watcher (detached)' },
  stop: { script: 'control.js', prefix: ['stop'], help: 'stop them; in a git worktree it refuses, because the monitor is the main folder\'s: stop [--from-worktree]' },
  restart: { script: 'control.js', prefix: ['restart'], help: 'stop + start, then wait until /api/state answers 200; refuses in a git worktree like stop' },
  status: { script: 'control.js', prefix: ['status'], help: 'what is running, on which port, for which project' },
  diagnostics: { script: 'control.js', prefix: ['diagnostics'], help: 'the text to add to a problem report: numbers and states, and cleaned error messages (read them first)' },
  init: { script: 'control.js', prefix: ['init'], help: 'create .claude/monitor.json here: init [<name>] [<port>] (or --name, --port) [--repo <dir>] [--title "<title>"] [--language ar|en]; without a name the folder\'s is used, without a port the first free one from 6400' },
  bind: { script: 'bind.js', prefix: ['bind'], help: 'only when the user asks: use another project\'s monitor in THIS Claude Code session: bind <project folder>; without a folder, show which monitor it uses. Writes one small file under ~/.agentdesk (a command sandbox may block it: then it runs outside the sandbox, and the user is told)' },
  unbind: { script: 'bind.js', prefix: ['unbind'], help: 'back to the monitor of the session\'s folder' },
  'credit-key': { script: 'credit-key.js', help: 'for the owner, in a terminal of their own: the Console key for work on their Console credit: credit-key add|status|delete. add reads it hidden; it is never an argument. Where no key store exists, typing it is the yes to the amount it names' },
  survey: { script: 'survey.js', help: 'what this project already holds (branches, worktrees, uncommitted changes, plan files, backlog), read-only: survey [--json|--done]' },
  serve: { script: 'server.js', help: 'run the server in the foreground' },
  feed: { script: 'feed.js', help: 'post a feed line: feed "<text>" [--kind info|done|warn|need] [--ref TASK-n] [--truncate]; feed --tail [n] prints the latest entries' },
  agent: { script: 'agent.js', help: 'record an agent by hand: agent <id> <role> <status> [TASK-n] ["note"] [--model m]; or report on a row: agent <id>|--row <key>|--task TASK-n|--agent <agentId>|--match "words" [--progress 0-100] [--step "now doing"] [--expect 1-360] [--waiting-on TASK-n|none] [--add-task TASK-n] [--verdict pass|changes]' },
  wait: { script: 'wait.js', help: 'record why a task waits: wait TASK-9 --on task:TASK-8|release|checks|review|time:<ISO>|other --why "text"; wait TASK-9 --clear ends it' },
  card: { script: 'card.js', help: 'decision / user-action cards and request closing: card <verb> \'<json>\'' },
  deploy: { script: 'record-deploy.js', help: 'record a deploy: deploy <release> <commit> [backupStamp]' },
  'state-set': { script: 'state-set.js', help: 'locked edit of a state file' },
  watch: { script: 'watch-buttons.js', help: 'print the owner\'s button clicks: watch --once waits for a batch, prints it and exits (run it with Bash run_in_background, again after each batch); without --once it streams and never exits' },
  usage: { script: 'usage.js', help: 'tokens used per model since the monitor was activated here: usage [--json|--reset]' },
  janitor: { script: 'janitor.js', help: 'close leftover services of this project: janitor [--apply [--kinds=<list>]|--watch]; janitor --claim|--unclaim <pid|udid> [--note "who"] records or takes back that this project started one; closing refuses in a git worktree like stop' },
  'ready-stats': { script: 'ready-stats.js', help: 'is the list «Ready now» useful: three numbers from its log: ready-stats [--days 14] [--json]' },
  gate: { script: 'verify.js', help: 'run the gate: gate <TASK-n|MAIN> [checkout] [--no-stream|--events-only]; it prints GATE-STEP / GATE-FAIL / GATE-DONE lines, and --events-only prints only those (for the Monitor tool)' },
  merge: { script: 'lib/merge-guarded.js', help: 'merge a task\'s branch into the protected branch the main checkout is on, only if the full gate passes on the merge commit: merge TASK-n <branch>' },
};

const [name, ...args] = process.argv.slice(2);
const command = Object.hasOwn(COMMANDS, name || '') ? COMMANDS[name] : null;
if (['--version', '-v', 'version'].includes(name)) {
  console.log(require('../.claude-plugin/plugin.json').version);
  process.exit(0);
}
// `guard install` puts git-hooks/reference-transaction into the repository's hooks folder. Not in COMMANDS, so `help` does not list it:
// a listed command needs its row in the exit code tables of both references (test/exit-codes.test.js), and the Arabic one is still to come.
const installGuard = () => {
  const fs = require('fs');
  const { loadConfig } = require('../monitor/lib/config');
  const stop = (status, text) => { console.error(`agentdesk guard: ${text}`); process.exit(status); };
  if (args.length !== 1 || args[0] !== 'install') stop(2, `usage: ${cliCommand('guard install')}`);
  let config = null;
  try { config = loadConfig(); } catch (e) { stop(2, e.message); }
  try {
    const git = (...words) => path.resolve(config.repo, require('child_process').execFileSync('git', ['-C', config.repo, 'rev-parse', ...words], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim());
    const shared = git('--git-common-dir');
    // The hook serves every worktree and names one config file, which must not go away with a worktree.
    if (git('--git-dir') !== shared) stop(1, `${config.repo} is a git worktree; run this in the main folder. Nothing was changed`);
    const hooks = git('--git-path', 'hooks');
    const isIn = (folder) => { const way = path.relative(folder, hooks); return way !== '..' && !way.startsWith(`..${path.sep}`) && !path.isAbsolute(way); };
    if (![shared, config.repo, fs.realpathSync(config.repo)].some(isIn)) stop(1, `the hooks folder ${hooks} (core.hooksPath) is outside this repository and may serve others. Nothing was changed`);
    const target = path.join(hooks, 'reference-transaction');
    const found = fs.lstatSync(target, { throwIfNoEntry: false });
    const isOurs = found?.isFile() && fs.readFileSync(target, 'utf8').split('\n')[1] === '# agentdesk-git-guard';
    if (found && !isOurs) stop(1, `${target} is a hook AgentDesk did not write. Nothing was changed`);
    const source = fs.readFileSync(path.join(__dirname, '..', 'git-hooks', 'reference-transaction'), 'utf8');
    const inQuotes = (text) => `'${text.replaceAll("'", "'\\''")}'`; // for sh
    const fresh = `${target}.new-${process.pid}`; // written beside it and renamed: git never runs half a hook
    fs.mkdirSync(hooks, { recursive: true });
    fs.writeFileSync(fresh, source.replace(/^CONFIG_FILE=''$/m, () => `CONFIG_FILE=${inQuotes(config.file)}`).replace(/^NODE=''$/m, () => `NODE=${inQuotes(process.execPath)}`), { mode: 0o755 });
    fs.chmodSync(fresh, 0o755);
    fs.renameSync(fresh, target);
    console.log(`${isOurs ? 'updated' : 'installed'}: ${target}`);
  } catch (e) { stop(1, `not installed: ${e.message}`); }
  process.exit(0);
};
if (name === 'guard') installGuard();

const wantsHelp = !name || ['help', '--help', '-h'].includes(name);
if (!command && !wantsHelp) {
  const near = require('../monitor/lib/nearest-word').nearestWord(name, Object.keys(COMMANDS));
  console.error(`agentdesk: unknown command ${JSON.stringify(name.slice(0, 60))}${near ? `, did you mean "${near}"?` : ''}\n${cliCommand('help')} prints the list`);
  process.exit(2);
}
if (!command) {
  const lines = Object.entries(COMMANDS).map(([key, value]) => `  ${key.padEnd(11)} ${value.help}`);
  console.log(`usage: ${cliCommand('<command> [args]')}\n${lines.join('\n')}`);
  process.exit(0);
}

const child = spawn(process.execPath, [...NO_DEBUGGER, path.join(MONITOR_DIR, command.script), ...(command.prefix || []), ...args], { stdio: 'inherit' });
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => { try { child.kill(signal); } catch { /* already gone */ } });
child.on('error', (e) => { console.error(`agentdesk: could not start ${command.script}: ${e.message}`); process.exit(1); });
child.on('close', (status, signal) => {
  if (signal) { process.removeAllListeners(signal); process.kill(process.pid, signal); return; }
  process.exit(status === null ? 1 : status);
});
