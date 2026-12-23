// The marketplace was called agentdesk-local up to 0.2.53. Whoever added it under that name keeps it, and still gets updates: Claude Code
// goes by the name the marketplace had when it was added. It keeps each install in .../cache/<marketplace>/agentdesk/<version>/, so the
// folder tells the name. A clone or --plugin-dir has no such folder: nothing is said there.
const fs = require('fs');
const path = require('path');
const { readStateJsonOr } = require('./state-file');
const { updateJson } = require('./safe-write');
const { CLI_FILE } = require('./cli-command');

const OLD_NAME = 'agentdesk-local';
const NAME = 'agentdesk';
const NUDGES_FILE = 'hook-nudges.json';
const GUIDE_URL = 'https://github.com/m-desouki/AgentDesk/blob/main/MIGRATION.md#the-marketplace-is-now-agentdesk';

const marketplaceOf = (text) => (/[\\/]cache[\\/]([A-Za-z0-9][\w.-]*)[\\/]agentdesk[\\/][^\\/]+[\\/]/.exec(String(text || '')) || [])[1] || '';

// #main because Claude Code takes the repository without it for the marketplace it already has, and adds nothing.
const MOVE_COMMANDS = [
  'claude plugin marketplace add "m-desouki/AgentDesk#main" --scope local',
  `claude plugin install agentdesk@${NAME} --scope local`,
  `claude plugin uninstall agentdesk@${OLD_NAME} --scope local`,
];

// For `status`; none under any other name.
const oldNameLines = (file = CLI_FILE) => (marketplaceOf(file) === OLD_NAME ? [
  `name:     installed from the marketplace's old name, ${OLD_NAME}; it is ${NAME} now. This install works and still gets updates. To move this project, in your own terminal, in its main folder:`,
  ...MOVE_COMMANDS.map((command) => `            ${command}`),
  `          then restart Claude Code and run /agentdesk:start. Several projects, another scope, going back: ${GUIDE_URL}`,
] : []);

// For the session-start text, once per project; '' otherwise.
const oldNameNote = (config, { file = CLI_FILE } = {}) => {
  if (marketplaceOf(file) !== OLD_NAME) return '';
  const nudgesFile = path.join(config.stateDir, NUDGES_FILE);
  try { if (readStateJsonOr(nudgesFile, {}).oldMarketplaceSaidAt) return ''; } catch { /* none yet */ }
  let first = false;
  updateJson(nudgesFile, (nudges) => {
    first = !nudges.oldMarketplaceSaidAt;
    nudges.oldMarketplaceSaidAt = nudges.oldMarketplaceSaidAt || new Date().toISOString();
  }, {}, { onCorrupt: 'reset' });
  return first ? `AgentDesk is installed here under its marketplace's old name, ${OLD_NAME}; the name is ${NAME} now. Tell the user this once, in one or two sentences: nothing is broken, this install still gets updates, and the guides now show the new name. To move, they run in their own terminal, in this project's main folder: ${MOVE_COMMANDS.map((command) => `\`${command}\``).join(', then ')}. Then they restart Claude Code and type /agentdesk:start. For several projects or another scope: ${GUIDE_URL}. Do not run these commands yourself unless asked. \`status\` shows them again.` : '';
};

// The server that answers runs from the folder of the other name. Claude Code deletes that folder some time after the uninstall, and the
// page is read from it on every request. '' when it is the same name, or one of the two cannot be told.
const otherInstallLine = (serverCommand, restartCommand, file = CLI_FILE) => {
  const [theirs, own] = [marketplaceOf(serverCommand), marketplaceOf(file)];
  if (!theirs || !own || theirs === own) return '';
  return `the running server was started from another install of the plugin (${theirs}; this one is ${own}), whose folder Claude Code deletes some time after it is uninstalled. Restart it: ${restartCommand}. If a gate or a deploy is running, wait until it ends.`;
};

module.exports = { marketplaceOf, oldNameLines, oldNameNote, otherInstallLine, MOVE_COMMANDS };
