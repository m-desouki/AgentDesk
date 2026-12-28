// The questions Claude asked with a tool in the current turn, for the check at its end (hooks/session-guard.js): <state>/run/asked/<session>.json.
// This is text of the conversation, so it has a file of its own: readable by its owner only (on Windows that is proven before a word is written, and nothing is kept when it cannot be), with no previous copy beside it, and deleted at
// the end of the turn, on an interrupt, at the end of the session and at the next prompt. When Claude Code is killed in between, the server
// deletes it after a day. The text is masked and cut before it gets here.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { readStateJsonOr } = require('./state-file');
const { oldFilesIn } = require('./own-folder');
const files = require('./platform/files');

const KEEP_MS = 24 * 60 * 60 * 1000;
const OWN_NAME = /^[\w-]{1,128}\.json(?:\.[0-9a-f]{8}\.tmp)?$/;
const LEFT_OVER = /^[\w-]{1,128}\.json\.\d+\.[0-9a-f]{8}\.tmp$/; // on Windows: the private folder of a write that was cut off (files.writePrivate)
const KEEP_WRAP_UPS = 5;
const askedDir = (stateDir) => path.join(stateDir, 'run', 'asked');
const fileOf = (stateDir, session) => path.join(askedDir(stateDir), `${/^[\w-]{1,128}$/.test(session || '') ? session : 'session'}.json`);

// { asked: the newest question, wrapUps: the asks of the host app's own question box }
const readAsked = (stateDir, session) => readStateJsonOr(fileOf(stateDir, session), null) || {};
const dropAsked = (stateDir, session) => { try { files.remove(fileOf(stateDir, session)); } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e; } };
const noteAsked = (stateDir, session, { asked = '', wrapUp = '' }) => {
  const before = readAsked(stateDir, session);
  const next = { ...before, ...(asked ? { asked } : {}), ...(wrapUp ? { wrapUps: [...(before.wrapUps || []), wrapUp].slice(-KEEP_WRAP_UPS) } : {}) };
  const file = fileOf(stateDir, session);
  if (files.isWindows) { fs.mkdirSync(path.dirname(file), { recursive: true }); files.writePrivate(file, JSON.stringify(next)); return; }
  const temp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try { fs.writeFileSync(temp, JSON.stringify(next), { mode: 0o600, flag: 'wx' }); fs.renameSync(temp, file); }
  finally { fs.rmSync(temp, { force: true }); }
};
const pruneAsked = (stateDir, { root, now } = {}) => {
  for (const { file } of oldFilesIn(askedDir(stateDir), { stateDir, root }, { fits: OWN_NAME, olderThanMs: KEEP_MS, now })) fs.rmSync(file, { force: true });
  if (!files.isWindows) return;
  for (const { file } of oldFilesIn(askedDir(stateDir), { stateDir, root }, { fits: LEFT_OVER, olderThanMs: KEEP_MS, now, folders: true })) fs.rmSync(file, { recursive: true, force: true });
};

module.exports = { noteAsked, readAsked, dropAsked, pruneAsked };
