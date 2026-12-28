'use strict';
// Is the state folder kept out of git? It holds the remote gate's private key and allowed_signers (<stateDir>/remote-gate/), the
// ledger, the feed and the logs: a `git add -A` would commit them. `start` prints this warning when git does not ignore it.
// -> the warning, or '' when the folder is ignored, lies outside the repository, or git cannot tell (no repository, no git).
const path = require('path');
const { spawnSync } = require('child_process');
const { programPath } = require('./program-path');

const REPO_VARIABLES = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_NAMESPACE', 'GIT_PREFIX'];

const stateNotIgnored = ({ repo, stateDir }) => {
  if (!repo || !stateDir) return '';
  const inside = path.relative(path.resolve(repo), path.resolve(stateDir));
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return '';
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !REPO_VARIABLES.includes(name)));
  const asked = spawnSync(programPath('git'), ['check-ignore', '-q', '--', inside], { cwd: repo, env, windowsHide: true, stdio: 'ignore', timeout: 10000 });
  if (asked.status !== 1) return ''; // 0: ignored; 128 or no git: cannot tell
  const top = inside.split(path.sep)[0];
  return `warning: git does not ignore the state folder ${inside}: a commit could take its files with it, among them the remote gate's key and allowed_signers (${path.join(inside, 'remote-gate')}). Add ${top}/ to .gitignore`;
};

module.exports = { stateNotIgnored };
