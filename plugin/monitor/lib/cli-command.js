// The command line that runs this copy of the plugin's CLI: node "<plugin>/cli/agentdesk.js" <args>.
// There is no `agentdesk` on the PATH (claude.ai and Cowork do not install a plugin with a top-level bin/), so every text a hook,
// a tool or a script gives to Claude or to the owner names the real path. It works from any folder and for any install scope, and
// its quoting is the one the permission rules use (allowed-tools in commands/*.md, and the ones `init` prints), so a rule there matches the command as it is copied.
const path = require('path');
const { cutTo, inDoubleQuotes } = require('./plain-name');

const CLI_FILE = path.join(__dirname, '..', '..', 'cli', 'agentdesk.js');
// A path from a config or a record, for a text Claude reads or a command it runs: one line, without marks that are not seen, quoted for the
// shell. Only a path longer than any real one is cut.
const MAX_PATH = 400;
const shownPath = (target) => inDoubleQuotes(cutTo(String(target).replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\p{Cf}/gu, ''), MAX_PATH));
// The same path in a list: without quotes while it is one plain word.
const listedPath = (target) => (/^[\p{L}\p{N}_.:/@+-]{1,140}$/u.test(String(target)) ? String(target) : shownPath(target));
const cliCommand = (args = '') => `node ${inDoubleQuotes(CLI_FILE)}${args ? ` ${args}` : ''}`;

// The permission rules that end the questions after the setup: the monitor's own tools, and the one command that waits for clicks.
// The path is exact, its version included, so the rule is added again after an update. A star in place of the version would also match
// spaces and further words: `node "<this CLI>" stop "/x/cli/agentdesk.js" watch --once` then runs without a question.
// The same holds for a star in the install path itself, and a parenthesis there may end the rule early: such a path gets no Bash rule.
const fitsInRule = (cliFile = CLI_FILE) => !/[*()]/.test(cliFile);
const allowRules = (cliFile = CLI_FILE) => [
  'mcp__plugin_agentdesk_monitor__*',
  ...(fitsInRule(cliFile) ? [`Bash(node ${inDoubleQuotes(cliFile)} watch --once)`] : []),
];

// What a session does when the monitor it is bound to cannot be used.
const bindingWays = () => `Ask the user: \`${cliCommand('bind <project folder>')}\` binds the session to a monitor again, \`${cliCommand('unbind')}\` goes back to the monitor of its folder. Each writes one small file under ~/.agentdesk, which the command sandbox may block: if it does, run that one command outside the sandbox, and tell the user which command and why`;

module.exports = { shownPath, listedPath, CLI_FILE, cliCommand, fitsInRule, allowRules, bindingWays };
