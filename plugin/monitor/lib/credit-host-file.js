// One credit host for a project (credit-host.js), and where the next server finds it: <home>/credit/<project id>.host
//   { format, root, pid, space, procStart, version, since, socket }     socket: only while its door is open. Nothing secret
// The host takes the file before anything else and holds it as long as it lives: another one does not start meanwhile. Whoever can write it is
// a program of this account, and could write anything: so the pid in it is waited for, and never signalled.
//
// INTERFACE
//   FORMAT, OLDEST_ACCEPTED   see below
//   hostFile(root, env)
//   hostThere(root, env)      the file's content while its host is there, else null. A file that cannot be used counts as none: its host sees
//                             that itself within a second (lookAfter), and ends
//   hostWords(root, env)      one line for `status`, `start` and the start of a session: that it runs, since when and what ends it. '' when there is none
//   takeHostFile(root, facts, env)   for the host -> null when another one is there, or { isMine(), say(changes), stillHere(), drop() }. isMine: the
//                             file is the one it wrote, as it wrote it: also moved away and back, or written again with the same words, it is not
//   touchRecord(root, env)    ends a host nobody can talk to: it alone may change the record (lib/credit-spend.js keepOwn), so a touch is enough
//   endLeftHost(root, { ms, env })   the same until it is gone -> true, or false when it is still there after `ms`
//   isAccepted({ format, version })   may a server of this version work with that host
//   markNow(), sinceMark(mark)   a moment, and the ms since it: asleep or awake, so that "still here" is said again right after a sleep
//   lookAfter()               ms until the host's next look at its file and the record: at an irregular moment, so that nobody can count on a gap
//   seldomAfter()             ms until the next touch of a server that found no host (lib/credit-client.js): seldom, and at an irregular moment too
//
// FORMAT 1 IS FOR EVER, in these parts: this file with `pid`, `space`, `procStart` and `socket`; the message { "end": true }; and that any change of the
// record by another program ends the host. So every later version can end every earlier host. A format that is not known is ended like that.
const fs = require('fs');
const path = require('path');
const { cliCommand } = require('./cli-command');
const { creditFile, realPath } = require('./credit-spend');
const { inspectPids, pidAlive, pidIsLocal, pidSpace, withFileLock } = require('./file-lock');
const { randomInt } = require('crypto');
const { sameStart } = require('./platform');
const { readOwn, writeOwn } = require('./session-binding');

const FORMAT = 1;
// A host goes on with the code it was started with, also after an update. In every release that mends a fault of security in a file that the host
// loads (test/credit-host-files.json lists them) this becomes that release's version: a host from before it is ended, and the owner is asked again.
const OLDEST_ACCEPTED = '1.8.3';
const TOUCH_EVERY_MS = 250;
const SELDOM_MS = 5000; // a host that does not end by it: a file that names some other program
const QUIET_MS = 5 * 60 * 1000; // a host in another container, whose number says nothing here, says every half minute that it is there
// A move of the folder that holds the file and the record, or of the home folder, changes none of their marks. Back before the next look, they are
// as the host left them; so the moment of that look is not to be known, nor that of a touch by a server that found no host.
const LOOK_MS = [200, 1000];
const SELDOM_TOUCH_MS = [1000, 4000];
const between = ([least, most]) => randomInt(least, most + 1);
const lookAfter = () => between(LOOK_MS);
const seldomAfter = () => between(SELDOM_TOUCH_MS);

// How long ago, by the clock that stands still while the computer sleeps and by the one that does not: the longer of the two.
const markNow = () => ({ wall: Date.now(), steady: performance.now() });
const sinceMark = ({ wall, steady }) => Math.max(Date.now() - wall, performance.now() - steady);

const hostFile = (root, env = process.env) => creditFile(root, env).replace(/\.json$/, '.host');
const partsOf = (version) => (/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(String(version)) ? String(version).split('.').map(Number) : null);
const isAccepted = ({ format, version }) => {
  const [theirs, oldest] = [partsOf(version), partsOf(OLDEST_ACCEPTED)];
  if (format !== FORMAT || !theirs) return false;
  const at = theirs.findIndex((part, i) => part !== oldest[i]);
  return at < 0 || theirs[at] > oldest[at];
};

const read = (root, env) => {
  let held = null;
  try { held = readOwn(hostFile(root, env)); } catch { return null; }
  return held && Number.isInteger(held.pid) && held.pid > 1 && held.root === realPath(root) ? held : null;
};
const isThere = (held, root, env) => {
  if (held.pid === process.pid) return false; // a number that is ours by now, or a made up one
  const isFresh = () => { try { return Date.now() - fs.statSync(hostFile(root, env)).mtimeMs < QUIET_MS; } catch { return false; } };
  if (!pidIsLocal(held)) return isFresh();
  if (!pidAlive(held.pid)) return false;
  // a host that could not say when it began (`ps` gave nothing) is known by its touches alone: the number may be any other program by now
  if (!held.procStart) return isFresh();
  const start = held.procStart && inspectPids([held.pid]).get(held.pid)?.start;
  // where `ps` says nothing the number counts; so does a start time a host of an older version wrote in its own language (sameStart)
  return sameStart(held.procStart, start) !== false;
};
const hostThere = (root, env = process.env) => { const held = read(root, env); return held && isThere(held, root, env) ? held : null; };

// Any program can write the file, so its values are checked before they are said.
const hostWords = (root, env = process.env) => {
  const held = hostThere(root, env);
  if (!held) return '';
  const since = Date.parse(held.since);
  return `running (pid ${held.pid}, version ${partsOf(held.version) ? held.version : '?'}${Number.isNaN(since) ? '' : `, since ${new Date(since).toISOString()}`}): it keeps the owner's yes for work on Console credit over a restart; ${cliCommand('stop')} ends it`;
};

const takeHostFile = (root, { version, since }, env = process.env) => {
  const file = hostFile(root, env);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  let mine = { format: FORMAT, root: realPath(root), pid: process.pid, space: pidSpace(), procStart: inspectPids([process.pid]).get(process.pid)?.start || '', version, since };
  // As the record is marked (lib/credit-spend.js keepOwn): the same words are not enough, for a file moved away from a look and back keeps them.
  // A move, a copy back or a write of another changes the number or the time of change, which nobody can set back
  let mark = '';
  let written = '';
  const stateNow = () => { try { const { dev, ino, ctimeNs } = fs.lstatSync(file, { bigint: true }); return [dev, ino, ctimeNs].join(' '); } catch { return 'none'; } };
  const markOwn = (text) => {
    written = text;
    let fd;
    try {
      fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      const { dev, ino, ctimeNs } = fs.fstatSync(fd, { bigint: true });
      mark = fs.readFileSync(fd, 'utf8') === text ? [dev, ino, ctimeNs].join(' ') : 'none of ours';
    } catch { mark = 'none of ours'; } finally { if (fd !== undefined) fs.closeSync(fd); }
  };
  const isMine = () => { try { return JSON.stringify(readOwn(file)) === JSON.stringify(mine) && stateNow() === mark; } catch { return false; } };
  const locked = (work) => withFileLock(`${file}.lock`, work, { what: file });
  const isTaken = locked(() => { if (hostThere(root, env)) return false; markOwn(writeOwn(file, mine)); return true; });
  if (!isTaken) return null;
  return {
    isMine,
    say: (changes) => locked(() => { if (!isMine()) return; mine = Object.fromEntries(Object.entries({ ...mine, ...changes }).filter(([, value]) => value !== undefined)); markOwn(writeOwn(file, mine)); }),
    // the touch changes the time of change too: marked again, if it was still ours just before
    stillHere: () => locked(() => { if (!isMine()) return; try { fs.utimesSync(file, new Date(), new Date()); markOwn(written); } catch { /* isMine says so */ } }),
    drop: () => { if (isMine()) fs.rmSync(file, { force: true }); },
  };
};

const touchRecord = (root, env = process.env) => { try { fs.utimesSync(creditFile(root, env), new Date(), new Date()); } catch { /* there is none: the host sees that too */ } };
const endLeftHost = async (root, { ms, env = process.env }) => {
  const began = Date.now();
  while (hostThere(root, env)) {
    const waited = Date.now() - began;
    if (waited > ms) return false;
    touchRecord(root, env); // again and again: one touch could fall together with a write of the host's own
    await new Promise((resolve) => { setTimeout(resolve, waited < 10000 ? TOUCH_EVERY_MS : SELDOM_MS); });
  }
  return true;
};

module.exports = { markNow, sinceMark, QUIET_MS, FORMAT, OLDEST_ACCEPTED, TOUCH_EVERY_MS, LOOK_MS, SELDOM_TOUCH_MS, lookAfter, seldomAfter, hostFile, hostThere, hostWords, takeHostFile, touchRecord, endLeftHost, isAccepted };
