// One Console key works for one project: which project of this computer uses which key. <home>/credit/key-owners.json, for this user alone:
//   { salt, projects: { "<id>": { project, name, held: { print, since, mode, slot }, next: { print, token, slot, pid, at } } } }
//   id      the project's, as its credit record has it (lib/credit-spend.js): of its main checkout, so a worktree is the same project
//   print   HMAC-SHA256 of the key with this computer's random salt. The key cannot be worked out from it, and another project's key is
//           never read to compare. It is in no log, no answer and no page
//   held    the key this project uses. mode 'typed': it is in the server's memory alone, and stays this project's until it is deleted
//           or another one is typed
//   next    a key that is being saved: it is taken already, so two projects cannot save one key at the same moment
//   slot    which of the project's two items in the system's store: a new key goes into the other one, so a save that fails keeps the old key
//
// INTERFACE (all of it throws KeyError)
//   createKeyOwner({ root, name, env }) ->
//     account(slot)       the name of the item in the system's store
//     held()              { since, mode, slot } of this project's key, or null
//     take(key)           { token, slot }: the key is this project's from now, or 'key-used' with the other project's name
//     keep(token, mode)   it is in the store: it takes the place of the older key, which is free again. Returns the names of the items
//                         that projects whose folder is gone left in the store
//     giveBack(token)     it was not saved after all
//     takeTyped(key)      since. For a key that no store keeps
//     free(since)         this project uses no key, or not that one any more
//     countTag(key)       the tag that the limit counts this key's runs with (lib/credit-spend.js tagOf), worked out from the key and the salt.
//                         Unlike the print in the file, a program that does not have the key cannot choose it
//
// A project whose folder is gone holds no key: its note and its item go when another project has saved that key. If the folder comes back (a disk
// that was not connected), that project has no key any more and has to add one, so still no two share it.
// A file that cannot be read or holds something else is refused with 'key-record': nobody can tell then who uses the key.
// This stops a mistake. It is no boundary: a program of this account can change the file.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { projectIdOf, realPath, tagOf } = require('./credit-spend');
const { cutTo } = require('./plain-name');
const { withFileLock } = require('./file-lock');
const files = require('./platform/files');
const { pidAlive } = require('./pid-alive');
const { homeOf, readOwn, writeOwn } = require('./session-binding');

const SLOTS = ['a', 'b'];
const MODES = ['keychain', 'secret-tool', 'typed'];
const SAVING_MS = 2 * 60 * 1000; // no save takes longer: every program it starts has 15 seconds
const PRINT = /^[0-9a-f]{64}$/;

// project, folder: what the other project is called, with 'key-used'. The text is made of the code alone.
class KeyError extends Error {
  constructor(code, { project = '', folder = '' } = {}) { super(`Console key: ${code}`); Object.assign(this, { code, project, folder }); }
}

// The project's name in the window that asks: the project itself can choose it, so it is one short run of letters and digits. No sign of a
// currency, no quote, no line end and no mark that is not seen can pass, and the words of the window put it behind the cost.
const MAX_NAME = 40;
const nameInWindow = (...names) => names.map((text) => cutTo(String(text ?? '').replace(/[^\p{L}\p{N}._-]+/gu, ' ').trim(), MAX_NAME)).find(Boolean) || '-';

const isPlain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isTime = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value));
const isPrint = (value) => typeof value === 'string' && PRINT.test(value);
const isHeld = (held) => isPlain(held) && isPrint(held.print) && isTime(held.since) && MODES.includes(held.mode) && (held.mode === 'typed' || SLOTS.includes(held.slot));
const isNext = (next) => isPlain(next) && isPrint(next.print) && typeof next.token === 'string' && SLOTS.includes(next.slot) && Number.isInteger(next.pid) && isTime(next.at);
const isEntry = (entry) => isPlain(entry) && typeof entry.project === 'string' && path.isAbsolute(entry.project) && typeof entry.name === 'string'
  && (entry.held === undefined || isHeld(entry.held)) && (entry.next === undefined || isNext(entry.next));

const ownersFile = (root, env = process.env) => path.join(homeOf({ ...env, CLAUDE_PROJECT_DIR: root }), 'credit', 'key-owners.json');
const accountOf = (id, slot) => `agentdesk-${id}-${slot}`;
const load = (file) => {
  let found;
  try { found = readOwn(file); } catch { throw new KeyError('key-record'); }
  if (!found) {
    // readOwn takes a file that a sandbox hides for no file; a hidden one must not read as "nobody uses a key"
    try { fs.lstatSync(file); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return { salt: crypto.randomBytes(32).toString('hex'), projects: {} }; }
    throw new KeyError('key-record');
  }
  if (!isPrint(found.salt) || !isPlain(found.projects) || !Object.values(found.projects).every(isEntry)) throw new KeyError('key-record');
  return found;
};
const isFolderGone = (folder) => { try { fs.lstatSync(folder); return false; } catch (e) { return e.code === 'ENOENT' || e.code === 'ENOTDIR'; } };
const isSaving = (next, now) => Boolean(next) && pidAlive(next.pid) && Math.abs(now - Date.parse(next.at)) < SAVING_MS;

const createKeyOwner = ({ root, name = '', env = process.env }) => {
  const project = realPath(root);
  const id = projectIdOf(root);
  const file = () => ownersFile(root, env);
  // work(record) changes it and gives back what to answer; `false` writes nothing.
  const change = (work) => {
    const target = file();
    try {
      if (files.isWindows) files.privateFolder(path.dirname(target)); // the mode says nothing there
      else fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    } catch { throw new KeyError('not-saved'); }
    let isInside = false;
    try {
      return withFileLock(`${target}.lock`, () => {
        isInside = true;
        const record = load(target);
        const answer = work(record);
        if (answer !== false) writeOwn(target, record);
        return answer;
      }, { what: target });
    } catch (e) { throw e instanceof KeyError ? e : new KeyError(isInside ? 'not-saved' : 'busy'); }
  };
  const printOf = (record, key) => crypto.createHmac('sha256', record.salt).update(key).digest('hex');
  // 'key-used' when another project uses this key; else the ids of the projects that had it and whose folder is gone.
  const goneUsers = (record, print) => {
    const now = Date.now();
    const users = Object.entries(record.projects).filter(([otherId, { held, next }]) => otherId !== id && (held?.print === print || (next?.print === print && isSaving(next, now))));
    const other = users.map(([, entry]) => entry).find((entry) => !isFolderGone(entry.project));
    if (other) throw new KeyError('key-used', { project: nameInWindow(other.name, path.basename(other.project)), folder: nameInWindow(path.basename(other.project)) });
    return users.map(([otherId]) => otherId);
  };
  // Never the time of the key before it: the server tells the two apart by it.
  const sinceAfter = (held) => new Date(Math.max(Date.now(), held ? Date.parse(held.since) + 1 : 0)).toISOString();
  const shownName = nameInWindow(name, path.basename(project));
  const put = (record, { held, next }) => {
    if (held || next) record.projects[id] = { project, name: shownName, ...(held && { held }), ...(next && { next }) };
    else delete record.projects[id];
  };

  return {
    account: (slot) => accountOf(id, slot),
    held: () => { const held = load(file()).projects[id]?.held; return held ? { since: new Date(held.since).toISOString(), mode: held.mode, slot: held.slot } : null; },
    take: (key) => change((record) => {
      const print = printOf(record, key);
      goneUsers(record, print);
      const { held, next } = record.projects[id] || {};
      if (isSaving(next, Date.now())) throw new KeyError('busy');
      const mine = { print, token: crypto.randomBytes(8).toString('hex'), slot: SLOTS.find((slot) => slot !== held?.slot), pid: process.pid, at: new Date().toISOString() };
      put(record, { held, next: mine });
      return { token: mine.token, slot: mine.slot };
    }),
    keep: (token, mode) => change((record) => {
      const { held, next } = record.projects[id] || {};
      if (next?.token !== token) throw new KeyError('busy'); // it took too long, and somebody else began
      const gone = goneUsers(record, next.print); // looked at again: a save that took long does not hold the key any more
      for (const other of gone) delete record.projects[other];
      put(record, { held: { print: next.print, since: sinceAfter(held), mode, slot: next.slot } });
      return gone.flatMap((other) => SLOTS.map((slot) => accountOf(other, slot)));
    }),
    giveBack: (token) => change((record) => {
      const { held, next } = record.projects[id] || {};
      if (next?.token !== token) return false;
      put(record, { held });
      return true;
    }),
    takeTyped: (key) => change((record) => {
      const print = printOf(record, key);
      for (const other of goneUsers(record, print)) delete record.projects[other];
      const { held } = record.projects[id] || {};
      const isSame = held?.mode === 'typed' && held.print === print; // typed again, for a higher limit: the runs at work go on
      const since = isSame ? held.since : sinceAfter(held);
      put(record, { held: { print, since, mode: 'typed' } });
      return since;
    }),
    countTag: (key) => tagOf(printOf(load(file()), key)),
    free: (since) => {
      const entry = load(file()).projects[id];
      if (!entry) return; // nothing is written for a project that never had a key
      change((record) => {
        const { held, next } = record.projects[id] || {};
        if (since && held && held.since !== since) return false;
        put(record, { next: isSaving(next, Date.now()) ? next : undefined });
        return true;
      });
    },
  };
};

module.exports = { createKeyOwner, ownersFile, nameInWindow, KeyError, SLOTS };
