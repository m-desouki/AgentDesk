// `guard install`: puts git-hooks/reference-transaction into the repository's hooks folder, and git-hooks/pre-push (the push guard,
// TASK-532) beside it. A pre-push hook AgentDesk did not write is left as it is, with a warning: the push guard's Bash hook still runs.
// Exit codes: 0 installed or updated, 1 refused or failed, 2 wrong arguments or no config.
const fs = require('fs');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const { protectedBranchesIn } = require('./branch-name');
const { cliCommand } = require('./cli-command');
const { loadConfig } = require('./config');
const { isInside, realTarget } = require('./path-rules');
const { readPlainFile } = require('./project-file');
const { programPath } = require('./program-path');

const SOURCE = path.join(__dirname, '..', '..', 'git-hooks', 'reference-transaction');
const PUSH_SOURCE = path.join(__dirname, '..', '..', 'git-hooks', 'pre-push');
const inQuotes = (text) => `'${text.replaceAll("'", "'\\''")}'`; // for sh

// A pattern of `case` that matches the ref in any letter case (the hook may have no `tr`), with every sign taken literally.
const casePattern = (ref) => [...ref].map((sign) => {
  if (/[a-z]/i.test(sign)) return `[${sign.toLowerCase()}${sign.toUpperCase()}]`;
  return /[0-9]|[^\x00-\x7f]/.test(sign) ? sign : `\\${sign}`;
}).join('');

const hookText = ({ file, branches }) => {
  const patterns = branches.map((name) => casePattern(`refs/heads/${name}`)).join('|');
  // the module text stands inside the single quotes of the hook's node script
  const moduleText = (name) => fs.readFileSync(path.join(__dirname, `${name}.js`), 'utf8').replaceAll("'", "'\\''");
  const filled = [
    [/^CONFIG_FILE=''$/m, `CONFIG_FILE=${inQuotes(file)}`],
    [/^NODE=''$/m, `NODE=${inQuotes(process.execPath)}`],
    [/^INSTALLED=''$/m, `INSTALLED=${inQuotes(JSON.stringify(branches))}`],
    [/^listed\(\) \{ return 1; \}$/m, `listed() { case $1 in ${patterns}) return 0 ;; esac; return 1; }`],
    [/^ *\/\/ @branch-name$/m, moduleText('branch-name')],
  ];
  // a function, so that no "$" in a value is read as a pattern of replace
  return filled.reduce((text, [mark, value]) => text.replace(mark, () => value), fs.readFileSync(SOURCE, 'utf8'));
};

// The pre-push hook: the config file, the node of the install, and the ledger rules (lib/push-approval.js) in its node script.
const pushHookText = ({ file }) => {
  const moduleText = fs.readFileSync(path.join(__dirname, 'push-approval.js'), 'utf8').replaceAll("'", "'\\''");
  const filled = [
    [/^CONFIG_FILE=''$/m, `CONFIG_FILE=${inQuotes(file)}`],
    [/^NODE=''$/m, `NODE=${inQuotes(process.execPath)}`],
    [/^ *\/\/ @push-approval$/m, moduleText],
  ];
  return filled.reduce((text, [mark, value]) => text.replace(mark, () => value), fs.readFileSync(PUSH_SOURCE, 'utf8'));
};

const MARK = '# agentdesk-git-guard';
const isOurHook = (text) => text.split('\n')[1] === MARK;
const versionLine = (text) => text.split('\n')[5]; // the line "# agentdesk-git-guard-version n"

// One line for `start` and `merge` when the repository holds our hook from an older version, which may lack a check this one has
// (before the list of the install was written into it, a commit could take its branch out of protectedBranches), or from a newer one.
// Never a refusal.
const warningIn = (config, hooksOut) => {
  try {
    const hooks = path.resolve(config.repo, String(hooksOut).trim());
    const text = fs.readFileSync(path.join(hooks, 'reference-transaction'), 'utf8');
    if (!isOurHook(text) || versionLine(text) === versionLine(fs.readFileSync(SOURCE, 'utf8'))) return '';
    return `agentdesk guard: warning: ${path.join(hooks, 'reference-transaction')} was written by a different version of AgentDesk than this one, and may lack its checks; run \`${cliCommand('guard install')}\` again in the project's main folder`;
  } catch { return ''; } // no repository, or no hook
};
const staleHookWarning = (config) => {
  try { return warningIn(config, execFileSync(programPath('git'), ['-C', config.repo, 'rev-parse', '--git-path', 'hooks'], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); } catch { return ''; }
};
// The same for the server, which must go on answering while git hangs: '' also when git did not answer in a few seconds. Never rejects.
const staleHookWarningAsync = (config) => new Promise((resolve) => {
  try {
    execFile(programPath('git'), ['-C', config.repo, 'rev-parse', '--git-path', 'hooks'], { windowsHide: true, encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' }, (e, stdout) => resolve(e ? '' : warningIn(config, stdout)));
  } catch { resolve(''); }
});

const main = () => {
  const args = process.argv.slice(2);
  const stop = (status, text) => { console.error(`agentdesk guard: ${text}`); process.exit(status); };
  if (args.length !== 1 || args[0] !== 'install') stop(2, `usage: ${cliCommand('guard install')}`);
  let config = null;
  try { config = loadConfig(); } catch (e) { stop(2, e.message); }
  try {
    const git = (...words) => path.resolve(config.repo, execFileSync('git', ['-C', config.repo, 'rev-parse', ...words], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim());
    const shared = git('--git-common-dir');
    // The hook serves every worktree and names one config file, which must not go away with a worktree.
    if (git('--git-dir') !== shared) stop(1, `${config.repo} is a git worktree; run this in the main folder. Nothing was changed`);
    const hooks = git('--git-path', 'hooks');
    const isIn = (folder) => isInside(realTarget(folder), realTarget(hooks));
    if (!isIn(shared)) {
      if (isIn(git('--show-toplevel'))) stop(1, `the hooks folder ${hooks} (core.hooksPath) is in the working tree: the hook holds paths of this computer, and git may track that folder. Nothing was changed`);
      stop(1, `the hooks folder ${hooks} (core.hooksPath) is outside this repository and may serve others. Nothing was changed`);
    }
    const target = path.join(hooks, 'reference-transaction');
    const found = fs.lstatSync(target, { throwIfNoEntry: false });
    const isOurs = found?.isFile() && isOurHook(fs.readFileSync(target, 'utf8'));
    if (found && !isOurs) stop(1, `${target} is a hook AgentDesk did not write. Nothing was changed`);
    const branches = protectedBranchesIn(JSON.parse(readPlainFile(config.file).replace(/^\uFEFF/, '')));
    const fresh = `${target}.new-${process.pid}`; // written beside it and renamed: git never runs half a hook
    fs.mkdirSync(hooks, { recursive: true });
    fs.writeFileSync(fresh, hookText({ file: config.file, branches }), { mode: 0o755 });
    fs.chmodSync(fresh, 0o755);
    fs.renameSync(fresh, target);
    console.log(`${isOurs ? 'updated' : 'installed'}: ${target}`);
    const pushTarget = path.join(hooks, 'pre-push');
    const pushFound = fs.lstatSync(pushTarget, { throwIfNoEntry: false });
    const isOurPush = pushFound?.isFile() && isOurHook(fs.readFileSync(pushTarget, 'utf8'));
    if (pushFound && !isOurPush) console.error(`agentdesk guard: warning: ${pushTarget} is a hook AgentDesk did not write, so the push guard's git hook was not installed (its Bash hook still runs)`);
    else {
      const pushFresh = `${pushTarget}.new-${process.pid}`;
      fs.writeFileSync(pushFresh, pushHookText({ file: config.file }), { mode: 0o755 });
      fs.chmodSync(pushFresh, 0o755);
      fs.renameSync(pushFresh, pushTarget);
      console.log(`${isOurPush ? 'updated' : 'installed'}: ${pushTarget}`);
    }
  } catch (e) { stop(1, `not installed: ${e.message}`); }
};

module.exports = { staleHookWarning, staleHookWarningAsync, pushHookText };
if (require.main === module) main();
