// Paths and private files on Windows. What differs from posix-files.js, and what is done about it:
// - Letter case and the kind of slash do not matter, and one folder has several names: key() is for comparing, never for opening.
// - There is no O_NOFOLLOW: openNoFollow() looks before and after. A junction counts as a link.
// - A file somebody has open cannot be replaced or deleted for that moment (EPERM): it is tried again for a short, limited time. What was there stays.
// - Modes say nothing: mode 600 reads back as 666. A private file gets an access list for this user alone with icacls, and PowerShell reads
//   the list back. Only what was read back counts; no answer, or one that is not whole, means "not private".
// Nothing is written to %TEMP% or AppData: what a program of the Store app creates there, other programs do not see.
// Both programs are started by their full path: Windows looks in the current folder first, and that can be a cloned repository.
// No dependencies: the hooks load this.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path').win32;
const { execFileSync } = require('child_process');
const { SYSTEM, cleanEnv } = require('./windows-system');

// ---- Names ----

// Upper case one character at a time, as the disk does it: never "ß" to "SS", which is another name.
const upper = (text) => Array.from(text, (char) => { const big = char.toUpperCase(); return big.length === char.length ? big : char; }).join('');
// Two paths with the same key are the same place, once both are full paths. The root of a drive is `C:`, so key(folder) + '\' begins the key
// of everything in it.
const key = (target) => upper(String(target).replaceAll('/', '\\').replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\(?=[a-z]:)/i, '').replace(/\\+$/, ''));

// Does `to` lie on another computer (or behind a device name) than `from`? A path that comes out of a repository's file must not be opened then:
// Windows signs in to a share by itself, so the look alone hands the user's name and a proof of the password to whoever runs it.
const shareOf = (target) => (/^\\\\[^\\]+(?:\\[^\\]+)?/.exec(key(target)) || [''])[0];
const leavesComputer = (from, to) => shareOf(to) !== '' && shareOf(to) !== shareOf(from);

// The full path in a link's text: `\x` in it is on the link's own drive.
const linkTarget = (link, text) => path.resolve(path.dirname(link), text);
// A folder's listing calls every special entry a link, a file that OneDrive keeps online too. One that cannot be asked counts as a link.
const isLinkEntry = (entry, file) => {
  if (!entry.isSymbolicLink()) return false;
  try { return fs.lstatSync(file).isSymbolicLink(); } catch { return true; }
};

// ---- Files somebody else has open ----

const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']); // also what a file says that is deleted and still open somewhere
const isBusy = (error) => BUSY.has(error.code);
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// The limit is a time and a number of tries: on a busy computer one pause of this process can be longer than the time, and it ended before a second try.
const patiently = (work, limitMs) => {
  const deadline = Date.now() + limitMs;
  const leastTries = limitMs > OPEN_MS ? 10 : 5; // what fits into the time when nothing pauses is 23 and 5
  for (let wait = 5, tries = 1; ; wait = Math.min(wait * 2, 50), tries += 1) {
    try { return work(); } catch (e) { if (!isBusy(e) || (tries >= leastTries && Date.now() + wait > deadline)) throw e; }
    sleep(wait);
  }
};
const OPEN_MS = 100; // a file that is really forbidden costs a reader this much each time; whoever writes next asks for more (waitMs)
const REPLACE_MS = 1000; // below the 3 seconds another writer waits for the lock

const open = (file, flags, mode, waitMs = OPEN_MS) => patiently(() => fs.openSync(file, flags, mode), waitMs);
const replace = (from, to) => patiently(() => fs.renameSync(from, to), REPLACE_MS);
const remove = (file) => patiently(() => fs.unlinkSync(file), REPLACE_MS);

// ---- Links ----

const lstatOf = (file) => { try { return fs.lstatSync(file, { bigint: true }); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const isLink = (stat) => Boolean(stat && stat.isSymbolicLink());
const linkError = (file) => Object.assign(new Error(`ELOOP: a link, open '${file}'`), { code: 'ELOOP', syscall: 'open', path: file });
const LOOKS = 3;
// Opens the file itself, or throws ELOOP. Looked at again after the opening, when a link put there in between would show; only then is it
// emptied (O_TRUNC). A file that another writer replaced in between is opened again.
const openNoFollow = (file, flags, mode, waitMs) => {
  for (let look = 1; ; look += 1) {
    if (isLink(lstatOf(file))) throw linkError(file);
    const fd = open(file, flags & ~fs.constants.O_TRUNC, mode, waitMs);
    try {
      const now = lstatOf(file);
      if (now && !isLink(now) && now.ino === fs.fstatSync(fd, { bigint: true }).ino) {
        if (flags & fs.constants.O_TRUNC) fs.ftruncateSync(fd);
        return fd;
      }
      if (isLink(now) || look === LOOKS) throw linkError(file);
    } catch (e) { fs.closeSync(fd); throw e; }
    fs.closeSync(fd);
  }
};

// ---- Files for this user alone ----

const runSystem = (names, args, { limitMs = 5000, env = {} } = {}) => (
  execFileSync(path.join(SYSTEM, ...names), args, { encoding: 'latin1', timeout: limitMs, windowsHide: true, cwd: SYSTEM, stdio: ['ignore', 'pipe', 'ignore'], env: { ...cleanEnv(), ...env } })
);

// Accounts are named by their number (SID): their names are in the language of the computer.
const SYSTEM_SID = 'S-1-5-18';
const ADMINISTRATORS_SID = 'S-1-5-32-544';
let ownSid = '';
const userSid = () => {
  if (!ownSid) ownSid = (/"(S-1-[\d-]+)"/.exec(runSystem(['whoami.exe'], ['/user', '/fo', 'csv', '/nh'])) || [])[1] || '';
  if (!ownSid) throw new Error('the number of this account cannot be read');
  return ownSid;
};

// For each path: `owner <SID>`, a line `Allow <SID>` or `Deny <SID>` for each entry, and `end`; before them `me <SID>`. All of it plain ASCII.
// No cmdlet: PowerShell 7 leaves settings behind with which 5.1 cannot load Get-Acl. No double quote: the command line would need it escaped.
const LOOK_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  '$sid=[System.Security.Principal.SecurityIdentifier]',
  "$out=@('me '+[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value)",
  "foreach($p in $env:AGENTDESK_LOOK_AT.Split('|')){"
    + 'if([System.IO.Directory]::Exists($p)){$acl=[System.IO.Directory]::GetAccessControl($p)}else{$acl=[System.IO.File]::GetAccessControl($p)}',
  "$out+='owner '+$acl.GetOwner($sid).Value",
  "foreach($rule in $acl.GetAccessRules($true,$true,$sid)){$out+=[string]$rule.AccessControlType+' '+$rule.IdentityReference.Value}",
  "$out+='end'}",
  '[Console]::Out.Write($out -join [char]10)',
].join(';');

// One list for each path: the accounts, others than this user, the system and its administrators, that own it or may use it in any way. null for a path
// nothing certain is known of.
const parseOthers = (text, count) => {
  const [first, ...lines] = String(text).split(/\r?\n/);
  const me = (/^me (S-1-[\d-]+)$/.exec(first) || [])[1];
  const found = [];
  let now = null;
  if (me) for (const line of lines) {
    const [, word, sid] = /^(owner|Allow|Deny) (S-1-[\d-]+)$/.exec(line) || [];
    if (word === 'owner' && !now) now = { sids: [sid], allowed: 0 };
    else if (word === 'Allow' && now) { now.sids.push(sid); now.allowed += 1; }
    else if (line === 'end' && now) { found.push(now.allowed ? [...new Set(now.sids)].filter((one) => ![me, SYSTEM_SID, ADMINISTRATORS_SID].includes(one)) : null); now = null; }
    else if (word !== 'Deny' || !now) return Array(count).fill(null);
  }
  return found.length === count && !now ? found : Array(count).fill(null);
};
const LOOK_MS = 10000; // the first PowerShell after a start of the computer is slow
const othersWithAccess = (targets) => {
  try { return parseOthers(runSystem(['WindowsPowerShell', 'v1.0', 'powershell.exe'], ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', LOOK_SCRIPT], { limitMs: LOOK_MS, env: { AGENTDESK_LOOK_AT: targets.join('|') } }), targets.length); }
  catch { return targets.map(() => null); }
};

// Is every one of these proven to be for this user alone? The answer holds while the entry is the same and unchanged (a change of its access list counts as
// a change); a no is asked again after a minute.
const ASK_AGAIN_MS = 60000;
const known = new Map(); // key -> { mark, isPrivate, at }
const markOf = (target) => { try { const stat = fs.lstatSync(target, { bigint: true }); return stat.isSymbolicLink() ? '' : `${stat.ino} ${stat.ctimeNs}`; } catch { return ''; } };
const isPrivate = (targets) => {
  const marks = targets.map(markOf);
  if (marks.includes('')) return false;
  const answerOf = (target, at) => { const one = known.get(key(target)); return one && one.mark === marks[at] && (one.isPrivate || Date.now() - one.at < ASK_AGAIN_MS) ? one : null; };
  const asked = targets.map((target, at) => ({ target, mark: marks[at] })).filter((_one, at) => !answerOf(targets[at], at));
  if (asked.length) othersWithAccess(asked.map(({ target }) => target)).forEach((others, at) => known.set(key(asked[at].target), { mark: asked[at].mark, isPrivate: Boolean(others && !others.length), at: Date.now() }));
  return targets.every((target) => known.get(key(target)).isPrivate);
};

const notPrivate = (target) => Object.assign(new Error(`it cannot be shown that only this Windows user can use ${target}`), { code: 'ENOTPRIVATE' });
const icacls = (target, ...args) => runSystem(['icacls.exe'], [target, ...args]);
const keepForUser = (target, { isFolder = false } = {}) => icacls(target, '/inheritance:r', '/grant:r', `*${userSid()}:${isFolder ? '(OI)(CI)F' : 'F'}`);

// The folder, made if it is not there, for this user alone; what is created in it later is so too. Throws ENOTPRIVATE when that is not proven.
const privateFolder = (dir) => {
  fs.mkdirSync(dir, { recursive: true });
  if (isPrivate([dir])) return;
  if (isLink(lstatOf(dir))) throw notPrivate(dir);
  try {
    keepForUser(dir, { isFolder: true });
    const [others] = othersWithAccess([dir]);
    if (others && others.length) icacls(dir, '/remove:g', ...others.map((sid) => `*${sid}`)); // entries of its own, which are not inherited
  } catch { /* judged below */ }
  known.delete(key(dir));
  if (!isPrivate([dir])) throw notPrivate(dir);
};

// Writes the file so that at no moment anybody else can read it, or throws and leaves what was there. The text is written only when the empty file is proven
// private, into the file that was opened before; the private folder around it keeps others from putting one of theirs in its place.
const writePrivate = (file, text) => {
  const dir = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const temp = path.join(dir, 'new');
  let fd;
  try {
    fs.mkdirSync(dir);
    try { keepForUser(dir, { isFolder: true }); } catch { throw notPrivate(dir); }
    fd = fs.openSync(temp, 'wx');
    try { keepForUser(temp); } catch { throw notPrivate(file); }
    if (!isPrivate([dir, temp])) throw notPrivate(file);
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    replace(temp, file);
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* the first error counts */ }
    for (const target of [dir, temp]) known.delete(key(target));
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* empty, and private */ }
  }
};

module.exports = {
  isWindows: true, key, leavesComputer, linkTarget, isLinkEntry, isBusy, open, openNoFollow, replace, remove, isPrivate, privateFolder, writePrivate,
  parseOthers, // for the tests
};
