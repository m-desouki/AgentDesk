// Claude Code keeps each install in .../cache/<marketplace>/agentdesk/<version>/, so the folder tells the marketplace's name (an install
// from the plugin directory has another one than an install from GitHub). A clone or --plugin-dir has no such folder: nothing is said there.
const { CLI_FILE } = require('./cli-command');

const marketplaceOf = (text) => (/[\\/]cache[\\/]([A-Za-z0-9][\w.-]*)[\\/]agentdesk[\\/][^\\/]+[\\/]/.exec(String(text || '')) || [])[1] || '';

// The server that answers runs from the folder of another install. Claude Code deletes that folder some time after the uninstall, and the
// page is read from it on every request. '' when it is the same name, or one of the two cannot be told.
const otherInstallLine = (serverCommand, restartCommand, file = CLI_FILE) => {
  const [theirs, own] = [marketplaceOf(serverCommand), marketplaceOf(file)];
  if (!theirs || !own || theirs === own) return '';
  return `the running server was started from another install of the plugin (${theirs}; this one is ${own}), whose folder Claude Code deletes some time after it is uninstalled. Restart it: ${restartCommand}. If a gate or a deploy is running, wait until it ends.`;
};

module.exports = { marketplaceOf, otherInstallLine };
