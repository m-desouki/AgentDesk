#!/usr/bin/env node
// Records why a task waits, where the page can read it (lib/task-waits.js), or takes that back.
// usage: wait.js TASK-9 --on task:TASK-8|release|checks|review|time:<ISO>|other --why "text"
//        wait.js TASK-9 --clear
const path = require('path');
const { execFileSync } = require('child_process');
require('./lib/state-file').endOnRefusal('wait');
const { cliCommand } = require('./lib/cli-command');
const config = require('./lib/config').loadConfigOrExit('wait');
const { storedIdOf } = require('./lib/task-id');
const { WaitError, taskIdOf, parseOn, parseWhy, setWait, clearWait, statusInFolder, releaseTagArgs, tagsOf } = require('./lib/task-waits');

const USAGE = `usage: ${cliCommand('wait TASK-9 --on task:TASK-8|release|checks|review|time:<ISO>|other --why "text"')}\n       ${cliCommand('wait TASK-9 --clear')}`;
// 2: the arguments are wrong, nothing was tried
const fail = (message, code = 2) => { console.error(`wait: ${message}${code === 2 ? `\n${USAGE}` : ''}`); process.exit(code); };

const parseArgs = (argv) => {
  const out = { words: [], clear: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--clear') out.clear = true;
    else if (argv[i] === '--on' || argv[i] === '--why') {
      if (argv[i + 1] === undefined) throw new WaitError(`${argv[i]} needs a value`);
      out[argv[i].slice(2)] = argv[++i];
    } else if (argv[i].startsWith('-')) throw new WaitError(`unknown option ${JSON.stringify(argv[i].slice(0, 60))}`);
    else out.words.push(argv[i]);
  }
  if (out.words.length > 1) throw new WaitError('one task at a time, and the reason goes after --why, in quotes');
  return out;
};

const releaseTags = () => {
  try { return tagsOf(execFileSync('git', releaseTagArgs(config.mainBranch), { cwd: config.repo, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] })); }
  catch { return fail(`git could not list the release tags of ${config.mainBranch}, so the end of this wait could not be seen: nothing was written`, 1); }
};

const run = () => {
  const { words, clear, on, why } = parseArgs(process.argv.slice(2));
  const stored = (task) => storedIdOf(config.backlogDir, task);
  const id = stored(taskIdOf(words[0]));
  if (clear) {
    if (on !== undefined || why !== undefined) throw new WaitError('--clear goes alone');
    return console.log(clearWait(config.stateDir, id) ? `wait: ${id} waits no more` : `wait: ${id} had no wait`);
  }
  if (on === undefined) throw new WaitError('say what it waits on with --on, or end the wait with --clear');
  const given = parseOn(on, id);
  const wait = { ...given, target: given.target && stored(given.target), why: parseWhy(why) };
  const statusOf = (task) => statusInFolder(path.join(config.backlogDir, 'tasks'), task)
    || (['completed', path.join('archive', 'tasks')].some((folder) => statusInFolder(path.join(config.backlogDir, folder), task)) ? 'Done' : '');
  const status = statusOf(id);
  for (const [task, itsStatus] of [[id, status], ...(wait.target ? [[wait.target, statusOf(wait.target)]] : [])]) if (itsStatus === 'Done') fail(`${task} is Done, so there is nothing to wait for: nothing was written`, 1);
  setWait(config.stateDir, id, { ...wait, status, ...(wait.on === 'release' ? { tags: releaseTags() } : {}) });
  return console.log(`wait: ${id} waits on ${wait.target || wait.until || wait.on}`);
};

try { run(); }
catch (e) {
  if (e instanceof WaitError) fail(e.message);
  if (e.code === 'CORRUPT_STATE') fail(e.message, 1);
  throw e;
}
