#!/usr/bin/env node
// Records why a task waits, where the page can read it (lib/task-waits.js), or takes that back.
// usage: wait.js TASK-9 --on task:TASK-8|release|checks|review|time:<ISO>|owner|other --why "text"
//        wait.js TASK-9 --clear
const path = require('path');
const { execFileSync } = require('child_process');
require('./lib/state-file').endOnRefusal('wait');
const { cliCommand } = require('./lib/cli-command');
const config = require('./lib/config').loadConfigOrExit('wait');
const { storedIdOf } = require('./lib/task-id');
const { isRootOf } = require('./lib/checkouts');
const { getAnswer } = require('./lib/http-answer');
const { WaitError, taskIdOf, parseOn, parseWhy, setWait, clearWait, statusInFolder } = require('./lib/task-waits');
const { readReleases } = require('./lib/shipped');

const USAGE = `usage: ${cliCommand('wait TASK-9 --on task:TASK-8|release|checks|review|time:<ISO>|owner|other --why "text"')}\n       ${cliCommand('wait TASK-9 --clear')}`;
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

// A repository with no commit yet has no main branch to list tags of: say that, not only that git failed (TASK-639).
const hasCommits = () => { try { execFileSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: config.repo, timeout: 10000, stdio: 'ignore', windowsHide: true }); return true; } catch { return false; } };
const gitAnswer = (args) => {
  try { return { ok: true, out: execFileSync('git', args, { cwd: config.repo, encoding: 'utf8', timeout: 10000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }) }; }
  catch { return { ok: false, out: '' }; }
};
const releaseTags = async () => {
  try { return (await readReleases({ run: gitAnswer, main: config.mainBranch })).map((release) => release.name); }
  catch {
    if (!hasCommits()) return fail(`the repository has no commits yet, so ${config.mainBranch} has no release tags and the end of this wait could not be seen: nothing was written`, 1);
    return fail(`git could not list the release tags of ${config.mainBranch}, so the end of this wait could not be seen: nothing was written`, 1);
  }
};

// `--on checks` says a gate or a batch holds the task. The server is asked whether one runs, or is queued, that holds it (TASK-637: on
// 2026-12-29 a task was recorded as "waits inside the running batch" when no batch ran, and it left the ready list for three hours).
// No answer (the server is down, another project's on the port): the wait is written, with a note.
const askHolds = async (task) => {
  try {
    const { status, body } = await getAnswer({ host: '127.0.0.1', port: config.port, path: `/api/work/holds?task=${encodeURIComponent(task)}`, timeout: 15000 }, { deadlineMs: 20000 });
    const answer = JSON.parse(body);
    return status === 200 && typeof answer.holds === 'boolean' && isRootOf(answer.root, config.root) ? answer : null;
  } catch { return null; }
};

const run = async () => {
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
  if (wait.on === 'checks') {
    const answer = await askHolds(id);
    if (answer && !answer.holds) fail(`no gate or batch holds ${id} now (${answer.why}): nothing was written. Record what really holds it, or start its gate.`, 1);
    if (!answer) console.error(`wait: the monitor server did not say whether a gate or batch holds ${id}; written all the same`);
  }
  setWait(config.stateDir, id, { ...wait, status, ...(wait.on === 'release' ? { tags: await releaseTags() } : {}) });
  return console.log(`wait: ${id} waits on ${wait.target || wait.until || wait.on}`);
};

run().catch((e) => {
  if (e instanceof WaitError) fail(e.message);
  if (e.code === 'CORRUPT_STATE') fail(e.message, 1);
  process.nextTick(() => { throw e; }); // an error nobody expected ends the command as before
});
