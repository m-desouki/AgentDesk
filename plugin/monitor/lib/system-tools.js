// Is a command this monitor needs (ps, lsof, git) usable here, and if not, which of the possible reasons is the true one? (toolProblem, lib/platform)
// "Not installed" and "the sandbox hides processes" ask for different steps, so a message must never guess between them.
const fs = require('fs');
const { spawnSync } = require('child_process');
const { shownPath } = require('./cli-command');
const { inQuotes } = require('./plain-name');
const { toolProblem } = require('./platform');
const { programPath } = require('./program-path');

const OPTIONS = { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true };

// '' when `dir` is a git checkout with a commit, else one clause.
const gitProblem = (dir, { run = spawnSync } = {}) => {
  if (!fs.existsSync(dir)) return `${shownPath(dir)} does not exist`;
  const ask = (...args) => run(programPath('git'), args, { ...OPTIONS, cwd: dir, env: { ...process.env, LC_ALL: 'C' }, windowsHide: true }); // its message is read below: English, whatever the machine speaks
  if (ask('rev-parse', '--verify', '--quiet', 'HEAD').status === 0) return '';
  const missing = toolProblem('git', { run });
  if (missing) return missing;
  const inside = ask('rev-parse', '--git-dir');
  if (inside.status === 0) return `the git repository in ${shownPath(dir)} has no commit yet`;
  if (/not a git repository/i.test(String(inside.stderr || ''))) return `${shownPath(dir)} is not a git repository`;
  return `git cannot read ${shownPath(dir)} (${inQuotes(String(inside.stderr || (inside.error && inside.error.message) || 'no answer').trim().split('\n')[0])})`;
};

module.exports = { toolProblem, gitProblem };
