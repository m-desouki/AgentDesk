// The throwaway folder of a run on Console credit (lib/credit-run.js: agentdesk-credit-<owner>-XXXXXX in the system's temp folder) stays behind when
// its server is killed. It holds no key. <owner> stands for the server's state folder: the temp folder is shared, and a demo or test server must not
// remove another's. A server removes its own old ones at its start, and only what it is sure of: exactly that name, a real folder
// of this user's that only they can write to, untouched for a day, with nothing in it but what credit-run.js puts there. A folder that a run wrote into stays. Nothing is
// deleted by walking a tree: each known file is unlinked and each folder removed only when empty, so a surprise stops the removal.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { homeOf, readOwn } = require('./session-binding');
const { pidAlive } = require('./pid-alive');

const PREFIX = 'agentdesk-credit-';
// claude looks for a saved sign-in by these names: each stands in as a program that finds none. [name, exit code]
const STAND_INS = [['security', 44], ['osascript', 1], ['secret-tool', 1]];
const standIn = (code) => `#!/bin/sh\nexit ${code}\n`;
const EMPTY_FOLDERS = ['home', 'config', 'tmp']; // claude's own: empty when the run was cut before claude wrote anything
const FOLDERS = ['bin', ...EMPTY_FOLDERS];
const OLD_MS = 24 * 60 * 60 * 1000;
const A_RUN_IS_OVER_MS = 7 * OLD_MS; // far past the longest run: an open record that old says nothing, its pid is another program's now
const AT_EACH_START = 20;

// What mkdtemp makes the folder's name of. A state folder reached through a link is the same owner. With no state folder the name says no owner,
// and nothing removes it.
const prefixOf = (stateDir) => {
  if (!stateDir) return PREFIX;
  let real = path.resolve(stateDir);
  try { real = fs.realpathSync(real); } catch { /* not made yet: the path as it is */ }
  return `${PREFIX}${crypto.createHash('sha256').update(real).digest('hex').slice(0, 12)}-`;
};

// Is a run on, in any project of this user? Each server writes the run into its project's record before it makes the folder. true also when the
// records cannot be read: then nothing is known.
const mayBeRunning = (env, now) => {
  const records = path.join(homeOf(env), 'credit');
  try {
    return fs.readdirSync(records).filter((name) => name.endsWith('.json')).some((name) => {
      const record = readOwn(path.join(records, name));
      return !record || (record.runs || []).some((run) => run.spentUsd === null && !(now - Date.parse(run.at) > A_RUN_IS_OVER_MS) && pidAlive(run.pid));
    });
  } catch (e) { return e.code !== 'ENOENT'; }
};

// What to remove, the files first and the folder itself last: [[remove, path]]. null when the folder is not certainly a leftover.
const removalOf = (folder, { uid, now }) => {
  const ours = (file) => { const stat = fs.lstatSync(file); return stat.uid === uid ? stat : null; };
  // nobody else may write into it: what is checked here would not be what is removed
  const isOldFolder = (dir) => { const stat = ours(dir); return Boolean(stat) && stat.isDirectory() && (stat.mode & 0o022) === 0 && now - stat.mtimeMs > OLD_MS; };
  if (!isOldFolder(folder)) return null;
  const files = [];
  const folders = [];
  for (const name of fs.readdirSync(folder)) {
    const dir = path.join(folder, name);
    if (!FOLDERS.includes(name) || !isOldFolder(dir)) return null;
    const inside = fs.readdirSync(dir);
    if (EMPTY_FOLDERS.includes(name) && inside.length) return null;
    for (const entry of inside) {
      const file = path.join(dir, entry);
      const stat = ours(file);
      const code = STAND_INS.find(([known]) => known === entry)?.[1];
      const isExpected = stat && (entry === 'node' ? stat.isSymbolicLink() : code !== undefined && stat.isFile() && stat.size === standIn(code).length && fs.readFileSync(file, 'utf8') === standIn(code));
      if (!isExpected) return null;
      files.push([fs.unlinkSync, file]);
    }
    folders.push([fs.rmdirSync, dir]);
  }
  return [...files, ...folders, [fs.rmdirSync, folder]];
};

// Removes up to `limit` of the folders of this state folder's server and gives their number. Those of another, or of no owner, stay. It waits between two folders, so the server goes on answering. It never rejects.
const removeLeftovers = async ({ stateDir, tmp = os.tmpdir(), env = process.env, now = Date.now(), uid = process.getuid?.(), limit = AT_EACH_START } = {}) => {
  let removed = 0;
  try {
    if (uid === undefined || !stateDir) return 0; // no owner to compare with (Windows), or no folders of its own
    const prefix = prefixOf(stateDir);
    const names = (await fs.promises.readdir(tmp)).filter((name) => name.startsWith(prefix) && /^[A-Za-z0-9]{6}$/.test(name.slice(prefix.length))); // what mkdtemp adds
    if (!names.length || mayBeRunning(env, now)) return 0;
    for (const name of names) {
      if (removed >= limit) break;
      await new Promise(setImmediate);
      try {
        const steps = removalOf(path.join(tmp, name), { uid, now });
        if (!steps) continue;
        for (const [remove, file] of steps) remove(file);
        removed += 1;
      } catch { /* gone meanwhile, or not as it looked: it stays */ }
    }
  } catch { /* the temp folder cannot be read: the next start looks again */ }
  return removed;
};

module.exports = { prefixOf, STAND_INS, standIn, removeLeftovers };
