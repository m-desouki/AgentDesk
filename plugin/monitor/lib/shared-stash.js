// `git stash` in a repository with more than one worktree. The stash is one list for all of them, so a `git stash pop` in one can take what
// somebody put away in another. For the session guard's reminder after such a command; it reads command text and files, and runs no git.
const fs = require('fs');
const path = require('path');
const { mainCheckoutOf } = require('./config');
const { readHead } = require('./project-file');
const { gitCalls } = require('./checkout-guard');

const real = (target) => { try { return fs.realpathSync(target); } catch { return path.resolve(target); } };

// The commands that change the shared list; `list`, `show`, `apply` and the rest leave it as it is.
const CHANGES_LIST = new Set(['push', 'save', 'pop', 'drop', 'clear']);
const changesStash = ({ subcommand, rest }) => {
  if (subcommand !== 'stash' || rest.includes('-h') || rest.includes('--help')) return false;
  const action = rest[0];
  return !action || /^(?:-|\d*>)/.test(action) || CHANGES_LIST.has(action.replace(/[)}]+$/, ''));
};

// The folders of the linked worktrees of the repository checked out at `checkout`; one whose folder is gone does not count.
const linkedWorktreesOf = (checkout) => {
  const dir = path.join(checkout, '.git', 'worktrees');
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.flatMap((name) => {
    try {
      const gitFile = path.resolve(dir, name, readHead(path.join(dir, name, 'gitdir')).trim());
      return fs.existsSync(gitFile) ? [path.dirname(gitFile)] : [];
    } catch { return []; }
  });
};

// The main checkout of the repository a folder is in, '' when there is none.
const checkoutOf = (folder) => {
  for (let dir = folder; ; dir = path.dirname(dir)) {
    const main = mainCheckoutOf(dir);
    if (main) return real(main);
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    if (dir === path.dirname(dir)) return '';
  }
};

// How many worktrees (the main one included) share the stash this command changed in the project's repository; 0 when it changed none,
// or nobody shares it. A folder that is not there (`cd "$SCRATCH"`) is not known, and says nothing.
const stashSharers = (config, command, cwd) => {
  const repo = checkoutOf(real(config.repo));
  if (!repo || !gitCalls(command, cwd).some((call) => changesStash(call) && fs.existsSync(call.dir) && checkoutOf(real(call.dir)) === repo)) return 0;
  const linked = linkedWorktreesOf(repo).length;
  return linked ? linked + 1 : 0;
};

const stashText = (count) => `AgentDesk reminder: this repository has ${count} worktrees, and they all share one git stash, so a "git stash pop" in one can take what was put away in another. A work-in-progress commit on the branch is safer. If you stashed something, take back your own entry by its message ("git stash list"), not just the newest. Nothing was blocked. Said once per session.`;

module.exports = { stashSharers, linkedWorktreesOf, stashText };
