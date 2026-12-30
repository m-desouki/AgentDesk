// Work on Console credit as the monitor's server has it. The yes, the key and the runs are in a process of their own, the credit host (credit-host.js),
// so that a planned restart of the monitor does not end them; this finds that process, starts it when the owner turns the work on, and hands the page's
// requests on. While there is none, the work is off, and what is to be shown comes from the record (lib/credit-service.js, without a yes).
//
// INTERFACE
//   createCredit(options)   options as in lib/credit-service.js, and version: this monitor's. The same interface as there, and
//     begin()               look for the host of the monitor before this one. Only once this server has its port: a second server of the same project,
//                           which finds the port taken, must not disturb the host of the first
//     announce()            the monitor is about to restart: -> Promise of { isKept }, whether the yes outlives that
//   On Windows, and for a server that only shows recorded state, it is lib/credit-service.js itself: the yes ends with the server there.
//
//   Codes of its own: 'no-host' (it did not start, or ended meanwhile), 'host-left' (an earlier one that nobody can talk to still ends)
//
// WHERE IT STANDS
//   'looking'   not known yet: the record is only read
//   'none'      no host: settings and lists as in a server without a yes. Turning the work on, or adding a key in a window, starts one first.
//               The record is touched as it comes here, and then seldom, at irregular moments, for as long as it stays here: a host that hid its
//               file, or the folder of it, from the look still ends once it is back
//   'host'      connected
//   'left'      a host is there and cannot be talked to: its format or version is not accepted, or somebody else took its door. The record is touched
//               until it is gone (lib/credit-host-file.js); until then no other is started, and nothing can be turned on
//
// HOW IT IS STARTED
//   By /bin/sh running the fixed file credit-host-start.sh, which forbids files of its memory for good (ulimit -c 0) and then becomes node; the paths
//   reach it only as arguments, never in a command line. As a process group of its own, in the folder /, with an environment built from nothing: no
//   NODE_OPTIONS or NODE_PATH, and no name of the loader's, reaches it. Of this server's descriptors it gets none, but one end of a pipe.
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const service = require('./credit-service');
const { hostThere, endLeftHost, isAccepted, touchRecord, seldomAfter, TOUCH_EVERY_MS } = require('./credit-host-file');
const { openWire, isFromHost, isPlain, MAX_FROM_HOST } = require('./credit-wire');
const { listResults } = require('./credit-results');
const { fromHost } = require('./credit-from-host');
const { realPath } = require('./credit-spend');
const { networkEnv, isSystemOff } = require('./find-claude');
const { NO_DEBUGGER } = require('./no-debugger');

const HOST_SCRIPT = path.join(__dirname, '..', 'credit-host.js');
const START_SCRIPT = path.join(__dirname, '..', 'credit-host-start.sh');
const START_MS = 20 * 1000;
const HELLO_MS = 5 * 1000;
const FIND_MS = 3 * 1000;
const AGAIN_MS = 100;
const TOUCHES = 3; // one could fall together with a write of the host's own (lib/credit-host-file.js endLeftHost)
const MAX_BODY = 2000; // of a request handed on; the largest real one has some forty characters
const GOES_ON = ['HOME', 'USER', 'LOGNAME', 'TMPDIR', 'TZ', 'AGENTDESK_HOME', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY'];

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const sleepAside = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref(); }); // keeps no process alive

// { args, env } for /bin/sh. PATH: only for git, as in this server; only folders by their full path. The programs that see the key are not looked for there.
const hostCommand = ({ root, repo }, env = process.env) => {
  const projects = [root, repo];
  const config = env.AGENTDESK_CONFIG || env.MONITOR_CONFIG;
  return {
    args: [START_SCRIPT, process.execPath, ...NO_DEBUGGER, HOST_SCRIPT],
    env: {
      LANG: 'en_US.UTF-8',
      PATH: [...String(env.PATH || '').split(':').filter((dir) => path.isAbsolute(dir)), '/usr/bin', '/bin'].join(':'),
      ...Object.fromEntries(GOES_ON.filter((name) => env[name]).map((name) => [name, env[name]])),
      ...networkEnv(env, projects),
      ...(isSystemOff(env, projects) && { AGENTDESK_NO_SYSTEM_KEY: '1' }),
      CLAUDE_PROJECT_DIR: root,
      ...(config && { AGENTDESK_CONFIG: path.resolve(config) }),
    },
  };
};

const isOursAlone = (folder) => { try { const stat = fs.lstatSync(folder); return stat.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o077) === 0; } catch { return false; } };

// -> Promise of { hello, view(), ask(call, body), look(), end(), close() }, or an Error with a code. onGone: it was there and is not any more.
// clean: lib/credit-from-host.js. What the host says reaches nobody else before it
const meetHost = (stream, { root, ms, onChange, onGone, clean }) => new Promise((resolve, reject) => {
  const asked = new Map();
  let hello = null;
  let view = null;
  let isMet = false;
  let count = 0;
  let wire = null;
  const refuse = (code) => { wire?.close(); clearTimeout(timer); reject(Object.assign(new Error(`credit host: ${code}`), { code })); };
  const timer = setTimeout(() => refuse('no-host'), ms);
  const host = {
    get hello() { return hello; }, view: () => view,
    ask: (call, body) => new Promise((settle) => { count += 1; asked.set(count, ([status, value]) => settle([status, clean.reply(call, value)])); wire.say({ id: count, call, body }); }),
    look: () => wire.say({ look: true }), end: () => wire.say({ end: true }), close: () => wire.close(),
  };
  const onMessage = (message) => {
    if (message.failed) { refuse(['debugger', 'host-left', 'unusable'].includes(message.failed) ? message.failed : 'no-host'); return; }
    if (message.hello && !hello) {
      hello = message.hello;
      if (isAccepted(hello) && hello.root === realPath(root)) return;
      wire.say({ end: true });
      refuse('host-left');
    } else if (message.view) {
      view = clean.view(message.view);
      if (hello && !isMet) { isMet = true; clearTimeout(timer); resolve(host); }
    } else if (message.reply) { const settle = asked.get(message.reply); if (typeof settle === 'function') settle([message.status, message.value]); asked.delete(message.reply); }
    else if (message.change && isMet) onChange(message.change);
  };
  wire = openWire(stream, { isGood: isFromHost, maxLine: MAX_FROM_HOST, onMessage, onGone: () => {
    for (const settle of asked.values()) settle([409, { error: 'no-host' }]);
    asked.clear();
    if (isMet) onGone(); else refuse('no-host');
  } });
});

const createCredit = ({ version, ...options }) => {
  if (process.platform === 'win32' || options.isReadOnly) return { ...service.createCreditService(options), begin: () => {}, announce: async () => ({ isKept: false }) };
  const { root } = options;
  const env = options.env || process.env;
  const closed = new Map();
  let where = 'looking';
  let isClosed = false;
  let host = null;
  let local = service.createCreditService({ ...options, isReadOnly: true });
  const stand = (place, isReadOnly) => { local?.close(); where = place; local = isClosed ? null : service.createCreditService({ ...options, isReadOnly, isWithoutYes: true }); };
  const toHost = (found) => { local?.close(); local = null; host = found; where = 'host'; };
  let whenGone = () => {};
  const onGone = () => { host = null; if (!isClosed) ready = find(); whenGone(); };
  const endOld = () => new Promise((resolve) => { whenGone = resolve; host.end(); });
  const clean = fromHost({ worktreesDir: options.worktreesDir, reviewsFile: path.join(options.stateDir, service.REVIEWS_FILE) });
  const meet = (stream, ms) => meetHost(stream, { root, ms, onChange: options.onChange || (() => {}), onGone, clean });

  // A host whose file was hidden from the look ends at a touch of the record, and with no host nobody minds one. A move of the folder that holds both
  // hides the record from the touch too, so the touches go on, seldom and at irregular moments, for as long as this stays at 'none'. Not once a host is
  // started here: the record is its own then. One that was hidden ends all the same, at the first write of the new one
  let touching = 0;
  const touchHidden = async () => {
    touching += 1;
    const mine = touching;
    for (let i = 0; ; i += 1) {
      if (isClosed || where !== 'none' || starting || mine !== touching) return;
      touchRecord(root, env);
      await sleepAside(i < TOUCHES - 1 ? TOUCH_EVERY_MS : seldomAfter());
    }
  };
  // The host that is there, or none; one that nobody can talk to is ended first.
  const find = async () => {
    if (where !== 'looking') stand('looking', true);
    const until = Date.now() + FIND_MS;
    for (;;) {
      const there = hostThere(root, env);
      if (isClosed) return;
      if (!there) { stand('none', false); touchHidden(); return; }
      if (typeof there.socket === 'string' && path.isAbsolute(there.socket) && isOursAlone(path.dirname(there.socket))) {
        try { toHost(await meet(net.connect(there.socket), HELLO_MS)); return; } catch { break; }
      }
      if (Date.now() > until) break; // its door does not open for us: the server before this one did not announce a restart, or somebody was faster
      await sleep(AGAIN_MS);
    }
    where = 'left';
    endLeftHost(root, { ms: Infinity, env }).then(() => { if (!isClosed && where === 'left') { stand('none', false); touchHidden(); } }).catch((e) => console.error('credit: the host of an earlier monitor could not be ended', (e && e.code) || 'error'));
  };
  let begun = null;
  let ready = new Promise((resolve) => { begun = resolve; }).then(() => find());

  // Gives '' when it is there, else the code of why not.
  let starting = null;
  const start = () => {
    starting = starting || (async () => {
      local.close(); // the host alone writes the record from here on
      where = 'looking';
      const { args, env: given } = module.exports.hostCommand(options, env);
      try {
        const child = spawn('/bin/sh', args, { cwd: '/', env: given, detached: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe'], windowsHide: true });
        child.on('error', () => {});
        child.unref();
        toHost(await meet(child.stdio[3], START_MS));
        return '';
      } catch (e) {
        console.error('credit: the credit host did not start', e.code || 'error');
        ready = find(); // it may be there half
        await ready;
        return ['debugger', 'unusable', 'host-left'].includes(e.code) ? e.code : 'no-host';
      }
    })().finally(() => {
      starting = null;
      if (!isClosed && where === 'none') touchHidden(); // the one that find() began above ended at once: the start was still counted
    });
    return starting;
  };

  const settled = async () => { let last; do { last = ready; await last; await starting; } while (last !== ready); };
  const handOn = async (call, body) => {
    const [status, value] = await host.ask(call, body);
    return [status, call === 'state' || call === 'setting' ? withVersion(value) : value];
  };
  const withVersion = (value) => (value.runs && host && host.hello.version !== version ? { ...value, hostVersion: host.hello.version } : value);
  const POSTS = ['setting', 'key', 'stop'];
  const handle = async (action, body, proofs) => {
    if (!POSTS.includes(action)) return [404, { error: 'not found' }];
    if (!proofs.hasCookie) return [403, { error: 'stale token' }];
    if (!isPlain(body) || JSON.stringify(body).length > MAX_BODY) return [400, { error: 'invalid' }];
    await settled();
    const isOff = action === 'stop' || body.enabled === false; // it ends already
    if (where === 'left') return isOff ? [200, action === 'stop' ? { stopping: true } : await local.state()] : [409, { error: 'host-left' }];
    const asksOwner = (action === 'setting' && body.enabled === true) || (action === 'key' && body.do === 'add');
    // off and on again after an update: the new yes goes to a host of this version
    if (where === 'host' && asksOwner && host.hello.version !== version && !host.view().beside.isOn && !host.view().beside.running.length) { await endOld(); await settled(); }
    if (where === 'none' && asksOwner) { const why = await start(); if (why) return [409, { error: why }]; }
    if (where === 'host') return handOn(action, body);
    return local.handle(action, body, proofs);
  };
  const state = async () => {
    await settled();
    if (where !== 'host') return local.state();
    const [status, value] = await handOn('state', {});
    if (status !== 200) throw Object.assign(new Error('the credit host gave no state'), { code: value.error });
    return value;
  };
  return {
    state, handle,
    begin: () => begun(),
    announce: async () => { await settled(); return where === 'host' ? (await host.ask('restart', {}))[1] : { isKept: false }; },
    beside: () => (host ? host.view().beside : local.beside()),
    results: (isDone) => listResults(host ? host.view().parts : local.parts(), { closed, isClosed: isDone }),
    look: () => (host ? host.look() : local.look()),
    // in one step, for an 'exit' handler. The pipe closes with this process: the host then ends, or waits for the next server when that was announced
    close: () => { isClosed = true; host?.close(); host = null; local?.close(); },
  };
};

module.exports = { createCredit, hostCommand, meetHost, HOST_SCRIPT, START_SCRIPT };
