// Git in the folder of a run on Console credit. A run writes files there and nobody has looked at them yet, so git asked there must start
// nothing that those files choose: the janitor, the page and the survey ask here first.
//
// INTERFACE
//   CREDIT_WORKTREE_NAME        the folder's name, as lib/credit-run.js makes it: the task, then the run's id
//   isCreditFolder(dir)         by that name alone
//   isLinkedTo(worktree, commonDir)   its .git is still the file that leads into this repository's own `worktrees` folder. commonDir: '' is never one
//   safeArgs(dir, commonDir, args)    the git arguments for a question about `dir`: as they came for any other folder, null when git must not be
//                               asked there. A null, and a git that fails, mean "not known": such a folder is kept
//
// WHAT IS OFF
//   Hooks and the file watcher. The attributes come from the commit, not from the .gitattributes in the folder, so a changed one starts none
//   of the filters in the owner's git config; those that the commit names still run. A git before 2.41 refuses --attr-source and so gives no
//   answer. git does not go into a submodule: a repository that a run put in its place has settings of its own.
const fs = require('fs');
const path = require('path');

const CREDIT_WORKTREE_NAME = /^credit-(TASK-\d+(?:\.\d+)*)-([0-9a-f]{8})$/;
// The one id a run on credit may have, and the one name of its folder: a folder this pattern does not know would be handed to git unguarded,
// never listed and never cleaned. The scheduler admits no other id today; this keeps it so if it ever does.
const CREDIT_TASK = /^TASK-\d+(?:\.\d+)*$/;
const creditFolderName = (task, id) => {
  const name = `credit-${task}-${id}`;
  if (!CREDIT_WORKTREE_NAME.test(name)) throw new Error(`no run on credit for ${JSON.stringify(String(task).slice(0, 40))}: only TASK-n ids get a credit folder`);
  return name;
};
const OFF = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '--attr-source=HEAD'];
const LOOKS_INTO_SUBMODULES = ['status', 'diff'];

const isCreditFolder = (dir) => CREDIT_WORKTREE_NAME.test(path.basename(dir || ''));
const isLinkedTo = (worktree, commonDir) => {
  try {
    const file = path.join(worktree, '.git');
    const pointer = Boolean(commonDir) && fs.lstatSync(file).isFile() && /^gitdir: (.+)\n?$/.exec(fs.readFileSync(file, 'utf8'));
    return Boolean(pointer) && path.dirname(fs.realpathSync(path.resolve(worktree, pointer[1]))) === path.join(fs.realpathSync(commonDir), 'worktrees');
  } catch { return false; }
};
const safeArgs = (dir, commonDir, args) => {
  if (!isCreditFolder(dir)) return args;
  if (!isLinkedTo(dir, commonDir)) return null;
  return [...OFF, ...args.flatMap((arg) => (LOOKS_INTO_SUBMODULES.includes(arg) ? [arg, '--ignore-submodules=dirty'] : [arg]))];
};

module.exports = { CREDIT_WORKTREE_NAME, CREDIT_TASK, creditFolderName, isCreditFolder, isLinkedTo, safeArgs };
