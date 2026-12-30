// Pure rule for hooks/guard-task.js: does this shell command create a backlog task directly, past the cap of `agentdesk task new`?
// A draft (`--draft`, `backlog draft create`) is no open task, and `--help` creates nothing: both go on. `draft promote` makes a draft an open
// task, so it counts. Options may stand before the verb (`backlog task --plain create`).
// Like the kill guard, this is against mistakes, not a security boundary: a command hidden in a script file is not seen.
const { splitCommands, unwrap } = require('./kill-guard');
const { cliCommand } = require('./cli-command');

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
const RUNNERS = new Set(['npx', 'bunx', 'pnpx']);
const NO_TASK = new Set(['--draft', '--help', '-h']);
const MAX_DEPTH = 3;
const baseName = (word) => word.slice(word.lastIndexOf('/') + 1);

const createsTask = (text, depth = 0) => splitCommands(text).some((words) => {
  let { argv } = unwrap(words);
  if (!argv.length) return false;
  const tool = baseName(argv[0]);
  if (SHELLS.has(tool)) {
    const at = argv.findIndex((word) => /^-[a-z]*c$/.test(word));
    return at > 0 && depth < MAX_DEPTH && createsTask(argv[at + 1] || '', depth + 1);
  }
  if (tool === 'eval') return depth < MAX_DEPTH && createsTask(argv.slice(1).join(' '), depth + 1);
  if (RUNNERS.has(tool)) { argv = argv.slice(1); while (argv.length && argv[0].startsWith('-')) argv = argv.slice(1); }
  const [program = '', kind = '', ...rest] = argv;
  const verb = rest.find((word) => !word.startsWith('-'));
  const makes = /^tasks?$/.test(kind) ? verb === 'create' : /^drafts?$/.test(kind) && verb === 'promote';
  return /^backlog(?:\.md)?(?:@[\w.-]+)?$/.test(baseName(program)) && makes && !rest.some((word) => NO_TASK.has(word));
});

const refusalText = () => `AgentDesk: a task is not created with \`backlog task create\` or \`backlog draft promote\` here, because that skips the cap on open tasks. Use ${cliCommand('task new "title" -d "description"')}: it takes the same options and refuses only when the cap is reached. Do not work around it in another form; an idea for later goes to \`backlog draft create\`. A suggestion becomes a task with the monitor_suggestion_start tool or ${cliCommand('card suggestion-start \'{"id":"DRAFT-n"}\'')}, under the same cap.`;

module.exports = { createsTask, refusalText };
