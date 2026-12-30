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
  restart: { script: 'control.js', prefix: ['restart'], help: 'stop + start, then wait until /api/state answers 200; refuses in a git worktree like stop unless --from-worktree' },
  status: { script: 'control.js', prefix: ['status'], help: 'what is running, on which port, for which project' },
  diagnostics: { script: 'control.js', prefix: ['diagnostics'], help: 'the text to add to a problem report: numbers and states, and cleaned error messages (read them first)' },
  init: { script: 'control.js', prefix: ['init'], help: 'create .claude/monitor.json here: init [<name>] [<port>] (or --name, --port) [--repo <dir>] [--title "<title>"] [--language ar|en]; without a name the folder\'s is used, without a port the first one from 6400 that is free and no other project holds' },
  bind: { script: 'bind.js', prefix: ['bind'], help: 'only when the user asks: use another project\'s monitor in THIS Claude Code session: bind <project folder>; without a folder, show which monitor it uses. Writes one small file under ~/.agentdesk (a command sandbox may block it: then it runs outside the sandbox, and the user is told)' },
  unbind: { script: 'bind.js', prefix: ['unbind'], help: 'back to the monitor of the session\'s folder' },
  'credit-key': { script: 'credit-key.js', help: 'for the owner, in a terminal of their own: the Console key for work on their Console credit: credit-key add [id]|status|delete. add reads it hidden (id: the project, when more than one waits for a key); it is never an argument. Where no key store exists, typing it is the yes to the amount it names' },
  'push-guard': { script: 'push-guard.js', help: 'for the owner, in a terminal of their own: the push guard\'s mode for this project: push-guard warn|block|off, saved with the page\'s settings; without a mode it prints the mode. Setting is refused when it sees Claude Code or an agent run it, or its input is not a terminal' },
  survey: { script: 'survey.js', help: 'what this project already holds (branches, worktrees, uncommitted changes, plan files, backlog), read-only: survey [--json|--done]' },
  serve: { script: 'server.js', help: 'run the server in the foreground' },
  feed: { script: 'feed.js', help: 'post a feed line: feed "<text>" [--kind info|done|warn|need] [--ref TASK-n] [--truncate]; feed --tail [n] prints the latest entries' },
  agent: { script: 'agent.js', help: 'record an agent by hand: agent <id> <role> <status> [TASK-n] ["note"] [--model m]; or report on a row: agent <id>|--row <key>|--task TASK-n|--agent <agentId>|--match "words" [--progress 0-100] [--step "now doing"] [--expect 1-360] [--waiting-on TASK-n|none] [--add-task TASK-n] [--verdict pass|changes]' },
  task: { script: 'lib/task-new.js', help: 'create a backlog task, only under the cap on open tasks ("taskCap.open"): task new "<title>" [-d "<description>"] [options of backlog task create]' },
  wait: { script: 'wait.js', help: 'record why a task waits: wait TASK-9 --on task:TASK-8|release|checks|review|time:<ISO>|other --why "text"; wait TASK-9 --clear ends it' },
  card: { script: 'card.js', help: 'decision / user-action cards and request closing: card <verb> \'<json>\'' },
  deploy: { script: 'record-deploy.js', help: 'record a deploy: deploy <release> <commit> [backupStamp]' },
  'state-set': { script: 'state-set.js', help: 'locked edit of a state file' },
  watch: { script: 'watch-buttons.js', help: 'print the owner\'s button clicks: watch --once waits for a batch, prints it and exits (run it with Bash run_in_background, again after each batch); without --once it streams and never exits' },
  usage: { script: 'usage.js', help: 'tokens used per model since the monitor was activated here: usage [--json|--reset]' },
  janitor: { script: 'janitor.js', help: 'close leftover services of this project: janitor [--apply [--kinds=<list>]|--watch]; janitor --claim|--unclaim <pid|udid> [--note "who"] records or takes back that this project started one; closing refuses in a git worktree like stop unless --from-worktree' },
  'ready-stats': { script: 'ready-stats.js', help: 'is the list «Ready now» useful: three numbers from its log: ready-stats [--days 14] [--json]' },
  gate: { script: 'verify.js', help: 'run the gate: gate <TASK-n|MAIN> [checkout] [--no-stream|--events-only]; it prints GATE-STEP / GATE-FAIL / GATE-DONE lines, and --events-only prints only those (for the Monitor tool)' },
  merge: { script: 'lib/merge-guarded.js', help: 'merge a task\'s branch into the protected branch the main checkout is on, only if the full gate passes on the merge commit: merge TASK-n <branch>; several in one gate (bisects on a fail): merge TASK-a:<branch-a> TASK-b:<branch-b> ... [--tip=TASK-a:<sha>]' },
  'remote-gate': { script: 'lib/remote-gate.js', help: 'ask the Linux runner of gate.remote without merging or recording anything: remote-gate info; remote-gate check [<commit>] runs the full suite there and checks its signed answer' },
  guard: { script: 'lib/guard-install.js', help: 'put a git hook into the repository that refuses to move a protected branch to a commit without a passed gate: guard install' },
};

const [name, ...args] = process.argv.slice(2);
const command = Object.hasOwn(COMMANDS, name || '') ? COMMANDS[name] : null;
if (['--version', '-v', 'version'].includes(name)) {
  console.log(require('../.claude-plugin/plugin.json').version);
  process.exit(0);
}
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

const child = spawn(process.execPath, [...NO_DEBUGGER, path.join(MONITOR_DIR, command.script), ...(command.prefix || []), ...args], { stdio: 'inherit', windowsHide: true });
// A Ctrl-C or a closed terminal reaches the whole process group, so the child has it already: a copy would make it stop twice. The handler
// stays all the same, so that this process does not end before the child. Without a terminal, and for SIGTERM, the signal is handed on.
const fromTerminal = (signal) => signal !== 'SIGTERM' && process.stdin.isTTY;
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => { if (fromTerminal(signal)) return; try { child.kill(signal); } catch { /* already gone */ } });
child.on('error', (e) => { console.error(`agentdesk: could not start ${command.script}: ${e.message}`); process.exit(1); });
child.on('close', (status, signal) => {
  if (signal) { process.removeAllListeners(signal); process.kill(process.pid, signal); return; }
  process.exit(status === null ? 1 : status);
});
