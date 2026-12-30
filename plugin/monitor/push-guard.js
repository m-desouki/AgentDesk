#!/usr/bin/env node
// The push guard's mode for this project, chosen by the owner in a terminal of their own: agentdesk push-guard [warn|block|off]
//   without a mode   prints the mode, even under Claude Code (the project's config is still needed)
//   with a mode      writes it with the page's other settings (lib/work-settings.js, the same file and the same write as a click on the page)
//                    and changes nothing else there. Refused when Claude Code or an agent runs it (lib/owner-terminal.js), and when the
//                    input is not a terminal: the owner types it; a script or an agent's command pipes it. Printing needs neither.
// The project is the one that owns the working folder. Everything it prints is plain ASCII: some terminals show no Arabic.
const { DEFAULTS, readWorkSettings, changeWorkSettings, changeOf, changeText } = require('./lib/work-settings');
const { agentRunsThis } = require('./lib/owner-terminal');
const { cliCommand } = require('./lib/cli-command');

const MODES = ['warn', 'block', 'off'];
// Every write of the page's settings saves a pushGuard, warn too: only another mode was chosen. A choice of warn reads as the default, which it is.
const SOURCE = { true: 'set on the page or with this command', false: 'the default' };

const meaning = (mode) => changeText('set_push_guard', mode).replace(/^./, (first) => first.toUpperCase());
const nameOf = (config) => JSON.stringify(String(config.name || '').replace(/[^\x20-\x7e]/g, '').slice(0, 60) || 'this project');

// The exit status. listProcesses: lib/platform's namedProcesses, asked only when no variable already refuses.
const pushGuard = ({ args, config, env = process.env, isTTY = Boolean(process.stdin.isTTY), ppid = process.ppid, listProcesses = () => [], say = console.log, warn = console.error }) => {
  if (args.length > 1 || (args.length === 1 && !MODES.includes(args[0]))) {
    warn(`usage: ${cliCommand('push-guard [warn|block|off]')}\nwithout a mode it prints this project's mode`);
    return 2;
  }
  const before = readWorkSettings(config.root, env);
  const problem = before.problem ? `\nThe saved settings could not be used (${before.problem})` : '';
  if (!args.length) {
    say(`Push guard of ${nameOf(config)}: ${before.pushGuard} (${SOURCE[Boolean(before.isSet) && before.pushGuard !== DEFAULTS.pushGuard]}). ${meaning(before.pushGuard)}.${problem && `${problem}: the defaults hold${before.pushGuard === DEFAULTS.pushGuard ? '' : ' for the other settings'}.`}`);
    return 0;
  }
  const [mode] = args;
  const runner = agentRunsThis({ env, ppid, listProcesses });
  const ownTerminal = `Only the owner chooses the push guard. Run it in your own terminal, not in Claude Code:\n  ${cliCommand(`push-guard ${mode}`)}`;
  if (runner) { warn(`push-guard: refused, ${runner}. Nothing was changed.\n${ownTerminal}`); return 1; }
  if (!isTTY) { warn(`push-guard: refused, its input is not a terminal. Nothing was changed.\n${ownTerminal}`); return 1; }
  let changed;
  try { ({ changed } = changeWorkSettings(config.root, changeOf('set_push_guard', mode), env, { byOwner: true })); }
  catch (e) { warn(`push-guard: not saved (${e.code || e.message}). Nothing was changed.`); return 1; }
  if (!changed) { say(`Push guard of ${nameOf(config)} is already ${mode}. Nothing was changed.`); return 0; }
  say(`Push guard of ${nameOf(config)}: ${before.pushGuard} -> ${mode}. ${meaning(mode)}. The page shows it.${problem && `${problem}: the other settings are the defaults again, as after a click on the page.`}`);
  return 0;
};

if (require.main === module) {
  const config = require('./lib/config').loadConfigOrExit('push-guard');
  process.exitCode = pushGuard({ args: process.argv.slice(2), config, listProcesses: () => require('./lib/platform').namedProcesses() });
}

module.exports = { pushGuard, MODES };
