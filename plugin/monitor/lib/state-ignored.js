'use strict';
// Is the state folder kept out of git? It holds the remote gate's private key and allowed_signers (<stateDir>/remote-gate/), the
// ledger, the feed and the logs: a `git add -A` would commit them. `init` adds `.monitor/` to the project's .gitignore; `start` prints
// this warning once when git does not ignore the folder (a project set up before that).
// -> the warning, or '' when the folder is ignored, lies outside the repository, or git cannot tell (no repository, no git).
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { updateJson } = require('./safe-write');
const { readStateJsonOr } = require('./state-file');
const { programPath } = require('./program-path');

const OWN_FOLDER = '.monitor';
const IGNORE_LINE = `${OWN_FOLDER}/`;
const HAS_LINE = /^\/?\.monitor\/?\s*$/m;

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

// For `init`: adds the line to <root>/.gitignore (made when missing) and keeps what is there, line endings too. Nothing when git ignores
// the folder already or cannot tell (no repository), when the state is not in .monitor/, or when the line is there. -> what to say, or ''.
const ignoreState = ({ root, repo, stateDir }) => {
  if (path.relative(root, stateDir).split(path.sep)[0] !== OWN_FOLDER || !stateNotIgnored({ repo, stateDir })) return '';
  const file = path.join(root, '.gitignore');
  const byHand = (why, todo = 'add that line yourself') => `warning: ${IGNORE_LINE} was not added to .gitignore (${why}): ${todo}`;
  try {
    let text = '';
    try {
      if (!fs.lstatSync(file).isFile()) return byHand('it is a link or no plain file');
      text = fs.readFileSync(file, 'utf8');
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (HAS_LINE.test(text)) return byHand('the line is there, and git still does not ignore the folder', 'look for a later "!" rule, or for files of it that are committed');
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    fs.appendFileSync(file, `${text && !text.endsWith('\n') ? eol : ''}${IGNORE_LINE}${eol}`);
  } catch (e) { return byHand(e.code); }
  return `added ${IGNORE_LINE} to .gitignore: git leaves the monitor's state out (committing that file is yours)`;
};

const warnedFile = (stateDir) => path.join(stateDir, 'state-ignored.json');
const forgetWarning = (stateDir) => { try { fs.rmSync(warnedFile(stateDir), { force: true }); } catch { /* it stays quiet */ } };

// true only the first time it is asked for this state folder; also true when that cannot be remembered.
const isFirstWarning = (stateDir, now = Date.now()) => {
  const file = warnedFile(stateDir);
  if (readStateJsonOr(file, {}).warnedAt) return false;
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    updateJson(file, () => ({ warnedAt: new Date(now).toISOString() }), {}, { onCorrupt: 'reset' });
  } catch { /* said again next time */ }
  return true;
};

module.exports = { stateNotIgnored, ignoreState, isFirstWarning, forgetWarning };
