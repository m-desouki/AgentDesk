// Is a command this monitor needs (ps, lsof, git) usable here, and if not, which of the possible reasons is the true one?
// "Not installed" and "the sandbox hides processes" ask for different steps, so a message must never guess between them.
const fs = require('fs');
const { spawnSync } = require('child_process');
const { shownPath } = require('./cli-command');
const { inQuotes } = require('./plain-name');

const OPTIONS = { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] };
const PROBES = {
  ps: { args: () => ['-ww', '-o', 'pid=,lstart=', '-p', String(process.pid)], works: (out) => out.trim().startsWith(String(process.pid)), package: 'procps' },
  lsof: { args: () => ['-a', '-d', 'cwd', '-Fn', '-p', String(process.pid)], works: (out) => /^n\//m.test(out), package: 'lsof' },
  git: { args: () => ['--version'], works: (out) => /^git version/.test(out), package: 'git' },
};

// '' when the tool answers about this very process, else one clause that says why not.
const toolProblem = (tool, { run = spawnSync } = {}) => {
  const probe = PROBES[tool];
  const res = run(tool, probe.args(), OPTIONS);
  if (res.error && res.error.code === 'ENOENT') return `\`${tool}\` is not installed (on Debian and Ubuntu it is in the package ${probe.package})`;
  if (probe.works(String(res.stdout || ''))) return '';
  if (/unrecognized option|invalid option|illegal option|BusyBox/i.test(String(res.stderr || ''))) return `the \`${tool}\` installed here does not know the options AgentDesk needs (BusyBox has a reduced one; install the package ${probe.package})`;
  if (tool === 'git') return '`git` is installed but does not run here';
  return `\`${tool}\` is installed but may not look at processes here: a sandbox hides them, so run this command outside the sandbox, and tell the user which command and why`;
};

// '' when `dir` is a git checkout with a commit, else one clause.
const gitProblem = (dir, { run = spawnSync } = {}) => {
  if (!fs.existsSync(dir)) return `${shownPath(dir)} does not exist`;
  const ask = (...args) => run('git', args, { ...OPTIONS, cwd: dir, env: { ...process.env, LC_ALL: 'C' } }); // its message is read below: English, whatever the machine speaks
  if (ask('rev-parse', '--verify', '--quiet', 'HEAD').status === 0) return '';
  const missing = toolProblem('git', { run });
  if (missing) return missing;
  const inside = ask('rev-parse', '--git-dir');
  if (inside.status === 0) return `the git repository in ${shownPath(dir)} has no commit yet`;
  if (/not a git repository/i.test(String(inside.stderr || ''))) return `${shownPath(dir)} is not a git repository`;
  return `git cannot read ${shownPath(dir)} (${inQuotes(String(inside.stderr || (inside.error && inside.error.message) || 'no answer').trim().split('\n')[0])})`;
};

module.exports = { toolProblem, gitProblem };
