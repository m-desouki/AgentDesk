// A command run inside a git worktree finds the project of the main folder (lib/config.js). For reading and recording that is right.
// `stop`, `restart` and `janitor --apply` act on what every session of the project shares, so an agent that tries the CLI in its own
// worktree would take the live monitor away from everyone. Those refuse there and say whose monitor it is; --from-worktree does it on
// purpose, and so does AGENTDESK_CONFIG, which names the project itself. No dependencies.
const fs = require('fs');
const path = require('path');
const { findConfigFile, mainCheckoutOf } = require('./config');
const { plainName } = require('./plain-name');
const { shownPath } = require('./cli-command');
const { envValue } = require('./env-names');

const FLAG = '--from-worktree';
const real = (dir) => { try { return fs.realpathSync.native(dir); } catch { return path.resolve(dir); } };

// The linked worktree this folder is in, when the config was found through its main checkout; '' otherwise.
const worktreeOf = (config, { cwd = process.cwd(), env = process.env } = {}) => {
  if (envValue('AGENTDESK_CONFIG', env)) return '';
  const found = findConfigFile(cwd);
  if (!found || real(found) !== real(config.file)) return ''; // the project was named another way (a bound session, CLAUDE_PROJECT_DIR)
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    if (real(dir) === real(config.root)) return '';
    const main = mainCheckoutOf(dir);
    if (main && real(main) !== real(dir)) return dir;
    if (dir === path.dirname(dir)) return '';
  }
};

// Why the command does not run here, or ''. what: what it would do to the shared monitor or project ("stop the monitor of").
const refusalFromWorktree = (config, { what, args = [], ...where }) => {
  const worktree = args.includes(FLAG) ? '' : worktreeOf(config, where);
  return worktree && `refused: ${shownPath(worktree)} is a git worktree, and this would ${what} its main folder: project "${plainName(config.name)}", port ${config.port}, ${shownPath(config.root)}. Every session of that project uses it. Nothing was changed. If that is what you want, run it in ${shownPath(config.root)}, or add ${FLAG}. To try a changed version of AgentDesk, use a project of its own.`;
};

module.exports = { FLAG, worktreeOf, refusalFromWorktree };
