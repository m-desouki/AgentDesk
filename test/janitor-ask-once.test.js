// TASK-712 (f02): the feed line about worktrees idle for more than a day is posted once, also when a round between two others does
// not ask about them (the server's runs and the watcher share what was announced), and again after a day without the question.
process.env.MONITOR_CONFIG = process.env.MONITOR_CONFIG || require('path').join(__dirname, 'fixture-project', '.claude', 'monitor.json');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { git, makeProject, runScript, readJson } = require('./helpers');

test('one feed line per worktree the janitor asks about, however often it runs', { skip: process.platform === 'win32' && 'the closing janitor is off on Windows' }, () => {
  const project = makeProject({ withGit: true, config: { language: 'en' } });
  const dir = path.join(project.root, 'worktrees', 'leftover');
  git(project.root, 'worktree', 'add', '-q', '-b', 'leftover', '--', dir, 'main');
  fs.writeFileSync(path.join(dir, 'unsaved.txt'), 'work\n');
  const old = new Date(Date.now() - 48 * 3600000);
  const gitDir = git(dir, 'rev-parse', '--absolute-git-dir');
  // two days idle: the commit, the folder and git's own files
  process.env.GIT_COMMITTER_DATE = old.toISOString();
  try { git(dir, 'commit', '-q', '--allow-empty', '-m', 'old'); } finally { delete process.env.GIT_COMMITTER_DATE; }
  // the files too: git rewrites an index that is older than a file it tracks, and that would be activity of now
  const age = () => {
    const touch = (files, at = old) => { for (const file of files) fs.utimesSync(file, at, at); };
    touch(git(dir, 'ls-files').split('\n').map((name) => path.join(dir, name)), new Date(old.getTime() - 3600000));
    git(dir, 'status');
    touch([dir, ...['HEAD', 'index', 'logs/HEAD'].map((name) => path.join(gitDir, name))]);
  };
  const feed = () => { try { return fs.readFileSync(path.join(project.stateDir, 'feed.jsonl'), 'utf8').split('\n').filter((line) => line.includes('leftover')); } catch { return []; } };
  const round = () => { age(); const ran = runScript(project, 'janitor.js', ['--apply']); assert.equal(ran.status, 0, ran.stderr); };
  round();
  assert.equal(feed().length, 1, 'announced');
  // a round that does not ask (here: the worktree is locked for it), then one that does again
  git(project.root, 'worktree', 'lock', '--', dir);
  round();
  git(project.root, 'worktree', 'unlock', '--', dir);
  round();
  assert.equal(feed().length, 1, 'still one line');
  // not asked about for more than a day: news again
  const file = path.join(project.stateDir, 'janitor-worktrees.json');
  const state = readJson(file);
  assert.ok(state.reported['worktrees/leftover'] || state.reported.leftover, 'remembered');
  for (const entry of Object.values(state.reported)) entry.seen = entry.at = old.toISOString();
  fs.writeFileSync(file, JSON.stringify(state));
  round(); // the first round after that day is itself one that asks
  assert.equal(feed().length, 2);
  round();
  assert.equal(feed().length, 2);
  // what an earlier version wrote has no `seen`: not said again
  const before = readJson(file);
  for (const entry of Object.values(before.reported)) { delete entry.seen; entry.at = old.toISOString(); }
  fs.writeFileSync(file, JSON.stringify(before));
  round();
  assert.equal(feed().length, 2);
});
