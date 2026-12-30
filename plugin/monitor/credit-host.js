#!/usr/bin/env node
// The credit host: a small process beside the monitor's server that keeps the owner's yes for work on Console credit, and the key, while the
// monitor restarts. It does all of that work (lib/credit-service.js): it opens the windows, reads the key, starts the runs and settles them. The server
// starts it when the owner turns the work on (lib/credit-client.js) and never has the key. Not for Windows. Nobody starts this by hand: without the
// pipe of a server it ends.
//
// WHAT ENDS IT, with every run at work
//   - the server is gone and had not said, just before, that it restarts: a stop, a crash, a kill. Only a server that goes within PLANNED_MS
//     of that word (control.js stops it right after) leaves the door open, and the next server then has 60 seconds to come. So a program that
//     announces again and again with the token of local tools does not make every later crash or kill a planned restart;
//   - another program changed the project's credit record, or the host's file (lib/credit-spend.js keepOwn, lib/credit-host-file.js). So the owner's
//     stop reaches it also where the server cannot talk to it, and nobody can take that back;
//   - a message that is none (lib/credit-wire.js), { "end": true }, a signal, an error that nobody expected;
//   - it was found at its door, and the server that run/server.json names is gone: whoever is there now is no monitor.
//   That the yes ends, and the key goes, without the process ending: lib/credit-service.js "WHAT PROVES THE YES".
//
// THE DOOR
//   Only after the restart was announced AND the pipe of the old server has closed: a socket in a new folder of this account alone, named in the host's
//   file, for the first who comes. Then it is gone. Who only announces changes nothing: the word counts for the end of the pipe for PLANNED_MS,
//   and for the door for 60 seconds. They are counted by both clocks, for one of them can stand still while the computer sleeps. Every word is a
//   line in the server's log.
//
// WHAT IT LOADS
//   Everything at its start: after an update its folder may be gone. The project it reads with the server's own code (lib/reader-mode.js).
const { debuggerOpen } = require('./lib/no-debugger'); // first: this process holds the key
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { format } = require('util');
const { loadConfig } = require('./lib/config');
const { createCreditService } = require('./lib/credit-service');
const spend = require('./lib/credit-spend');
const { FORMAT, takeHostFile, lookAfter, markNow, sinceMark } = require('./lib/credit-host-file');
const { openWire, isForHost, MAX_TO_HOST } = require('./lib/credit-wire');
const { inspectPids, pidAlive } = require('./lib/file-lock');
const { sameStart } = require('./lib/platform');
const { appendStateText, readStateJson } = require('./lib/state-file');
const { aboutThisInstall } = require('./lib/problem-report');
const { stampErrors } = require('./lib/server-errors');
const reader = require('./lib/reader-mode');
// what these load only when they need it
require('./lib/node-version'); require('./lib/config-broken'); require('./lib/i18n-safe'); require('./lib/cli-command');

const PIPE = 3;
const DOOR_MS = 60 * 1000;
const PLANNED_MS = 10 * 1000; // control.js: the stop of the server, after the word, takes some 5 seconds at most and 8 with a kill
const SERVER_GRACE_MS = 10 * 1000; // control.js writes run/server.json just after it started the server
const SERVER_ASK_MS = 30 * 1000; // `ps` for the start of the server's process; its number is looked at with every look
const SERVER_MISSED_MS = 3000; // that long, and four looks in a row, without the server
const STILL_HERE_MS = 30 * 1000;
const MAX_FOLDER = 70; // the path of a socket may have about 100 characters

const main = () => {
  const pipe = new net.Socket({ fd: PIPE, readable: true, writable: true });
  const fail = (code) => { pipe.end(`${JSON.stringify({ failed: code })}\n`, () => process.exit(1)); setTimeout(() => process.exit(1), 1000); };
  const config = loadConfig();
  const { root } = config;
  // No output of the server's is inherited: the lines go where its own go, one by one, for that file is moved when it is large.
  const log = path.join(config.stateDir, 'logs', 'server.log');
  for (const method of ['log', 'warn', 'error']) console[method] = (...args) => { try { appendStateText(log, `${format(...args)}\n`); } catch { /* there is no place to say it */ } };

  stampErrors(); // also the lines before require('./server'): the diagnostics read only lines with a time
  if (debuggerOpen()) { fail('debugger'); return; }
  const version = aboutThisInstall().version;
  const since = new Date().toISOString();
  let held;
  // the handlers below are not there yet, and no output of this process is read: an error here would leave no word. The code alone, as below
  try { held = takeHostFile(root, { version, since }); } catch (e) { console.error('credit host: its file could not be written', (e && e.code) || 'error'); fail('no-host'); return; }
  if (!held) { fail('host-left'); return; }

  let credit = null;
  let door = null; // { server, folder }
  const closeDoor = () => { door?.server.close(); if (door) fs.rmSync(door.folder, { recursive: true, force: true }); door = null; };
  process.on('exit', () => { try { credit?.close(); } catch (e) { console.error('credit host: the work was not closed', (e && e.code) || 'error'); } closeDoor(); held.drop(); });
  let isEnding = false;
  const end = (why, code = 0) => { if (isEnding) return; isEnding = true; console.log(`credit host: ended (${why})`); process.exit(code); };
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => end(signal));
  // the code alone: a message could quote anything
  process.on('unhandledRejection', (e) => end(`an error, ${(e && e.code) || (e && e.name) || 'unknown'}`, 1));
  process.on('uncaughtException', (e) => end(`an error, ${(e && e.code) || (e && e.name) || 'unknown'}`, 1));

  let record;
  // later, and not in the middle of the write that found it
  try { record = spend.keepOwn(root, () => setImmediate(end, 'another program changed the record')); } catch { held.drop(); fail('unusable'); return; }

  let peer = null;
  let atDoor = null; // { since, askedAt, misses, missedSince }: the server came by the door
  let announced = null; // { wall, steady }
  const sinceAnnounced = () => Math.max(Date.now() - announced.wall, performance.now() - announced.steady);
  const isLate = () => sinceAnnounced() > DOOR_MS;
  const say = (message) => peer?.say(message);

  const changes = []; // made while no server was there
  const tell = (change) => { if (peer) say({ change }); else changes.push(change); };
  let told = '';
  let isAsked = false;
  const showView = () => {
    isAsked = false;
    if (!peer || !credit) return;
    const text = JSON.stringify({ beside: credit.beside(), parts: credit.parts() });
    if (text !== told) { told = text; say({ view: JSON.parse(text) }); }
  };
  const askView = () => { if (!isAsked) { isAsked = true; setImmediate(showView); } };

  reader.isReader = true;
  reader.makeCredit = (options) => { credit = createCreditService({ ...options, isReadOnly: false, onChange: tell, onMove: askView }); return credit; };
  require('./server');

  const answer = async ({ id, call, body }) => {
    if (call === 'restart') {
      const isKept = credit.beside().isOn;
      if (isKept) announced = { wall: Date.now(), steady: performance.now() };
      console.log(`credit host: a restart of the monitor was announced${isKept ? `; the yes waits for the next server if this one ends within ${PLANNED_MS / 1000} seconds` : ', and there is no yes to keep'}`);
      return [200, { isKept }];
    }
    if (call !== 'state') return credit.handle(call, body, { hasCookie: true }); // the server has looked for it: lib/credit-wire.js
    try { return [200, await credit.state()]; } catch (e) { console.error('credit: the state could not be read', (e && e.code) || 'error'); return [500, { error: 'internal error' }]; }
  };
  // from: the connection the question came on. A late answer must not reach the next server, which counts its ids from 1 too.
  const hear = (message, from) => {
    if (message.end) { end('asked to'); return; }
    if (message.look) { credit.look(); return; }
    answer(message).then(([status, value]) => { showView(); if (peer === from) from.say({ reply: message.id, status, value }); });
  };
  const meet = (stream) => {
    told = '';
    const wire = openWire(stream, { isGood: isForHost, maxLine: MAX_TO_HOST, onMessage: (message) => hear(message, wire), onGone: (why) => {
      peer = null;
      if (why !== 'closed') { end('a message that is none'); return; }
      if (!announced || sinceAnnounced() > PLANNED_MS) { end('the monitor is gone'); return; }
      openDoor();
    } });
    peer = wire;
    say({ hello: { format: FORMAT, root: spend.realPath(root), version, since, pid: process.pid } });
    showView();
    for (const change of changes.splice(0)) say({ change });
  };

  const openDoor = () => {
    atDoor = null;
    const temp = [os.tmpdir(), '/tmp'].map((dir) => { try { return fs.realpathSync(dir); } catch { return ''; } }).find((dir) => dir && dir.length <= MAX_FOLDER) || '/tmp';
    const folder = fs.mkdtempSync(path.join(temp, 'agentdesk-host-')); // mode 0700
    const socket = path.join(folder, 's');
    const server = net.createServer((stream) => {
      if (peer || !announced || isLate()) { stream.destroy(); return; }
      announced = null;
      closeDoor();
      held.say({ socket: undefined });
      atDoor = { since: performance.now(), askedAt: -Infinity, misses: 0, missedSince: 0 };
      meet(stream);
    });
    door = { server, folder };
    server.on('error', () => end('its door did not open'));
    server.listen(socket, () => { fs.chmodSync(socket, 0o600); held.say({ socket }); });
  };

  // The server that control.js wrote down for this project, as far as anybody can tell. One look that fails says nothing.
  const isServerThere = () => {
    let known;
    try { known = readStateJson(path.join(config.stateDir, 'run', 'server.json')); } catch { return false; }
    if (!Number.isInteger(known?.pid) || !pidAlive(known.pid)) return false;
    if (performance.now() - atDoor.askedAt < SERVER_ASK_MS || !known.procStart) return true;
    const start = inspectPids([known.pid]).get(known.pid)?.start;
    if (sameStart(known.procStart, start, known.startFormat) === false) return false; // a record of an older version is read by sameStart
    atDoor.askedAt = performance.now();
    return true;
  };
  let said = markNow(); // by both clocks: after a sleep the file is as old as the sleep was long, and a server that looks then finds no host
  const look = () => {
    if (!record.check()) return; // it ends
    if (!held.isMine()) { end('its file is not its own any more'); return; }
    // no run could get the key from it any more (lib/credit-service.js isRunnable); the next yes starts a new host
    if (!fs.existsSync(process.execPath) && !credit.beside().running.length) { end('the Node.js it was started with is gone, as after an update of it; turn the work on again'); return; }
    if (sinceMark(said) > STILL_HERE_MS) { said = markNow(); held.stillHere(); }
    if (announced && isLate()) { if (peer) announced = null; else { end('no monitor came back'); return; } }
    if (atDoor && performance.now() - atDoor.since > SERVER_GRACE_MS) {
      if (isServerThere()) atDoor.misses = 0;
      else if ((atDoor.misses += 1) === 1) atDoor.missedSince = performance.now();
      if (atDoor.misses > 3 && performance.now() - atDoor.missedSince >= SERVER_MISSED_MS) { end('the monitor is gone, and something else holds the connection'); return; }
    }
    showView();
  };
  // At irregular moments (lib/credit-host-file.js lookAfter): a folder moved away and back between two looks keeps every mark
  const lookLater = () => { setTimeout(() => { try { look(); } finally { lookLater(); } }, lookAfter()); };
  lookLater();
  meet(pipe);
};

if (require.main === module) {
  // the pipe alone says that a server started this
  let isPipe = false;
  try { isPipe = fs.fstatSync(PIPE).isSocket(); } catch { /* nothing is there */ }
  if (process.platform === 'win32' || !isPipe) { process.stderr.write('The monitor starts this by itself.\n'); process.exit(2); }
  main();
}
