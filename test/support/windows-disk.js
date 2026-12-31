// Loads the plugin's modules as they run on Windows, on any system: `path` is path.win32, process.platform is win32 while they load, and
// `fs` works on a folder that plays the disks (C:\x is <folder>/C/x, \\srv\share\x is <folder>/UNC/srv/share/x). It has what node has there:
// letter case does not matter, no O_NOFOLLOW, every mode reads 666, realpath keeps the case as typed and realpath.native gives the disk's.
// whoami, icacls and PowerShell answer from a small list of who may use what. It is a model of the rules, not Windows: what only Windows can
// show is in the tests that run there.
const childProcess = require('child_process');
const fs = require('fs');
const Module = require('module');
const path = require('path');
const { MONITOR_DIR, tmpDir } = require('../helpers');

const win = path.win32;
const ME = 'S-1-5-21-1-2-3-1001';
const EVERYONE = 'S-1-1-0';

// at: the folder of a disk that another process made (windows-node.js); who may use what is kept beside it, so that every process knows it.
const windowsDisk = (t, { at = '' } = {}) => {
  const base = at || tmpDir('windows-disk-');
  const listFile = `${base}/access.json`;
  if (!at) t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const busy = new Map(); // real path -> how many times it still says EPERM
  const opened = []; // every path that was asked for, as Windows names it
  const lists = new Map(); // real path -> { owner, allow: [SID], inherits }
  if (at && fs.existsSync(listFile)) for (const [file, list] of JSON.parse(fs.readFileSync(listFile, 'utf8'))) lists.set(file, list);
  const keepLists = () => { if (at) fs.writeFileSync(listFile, JSON.stringify([...lists])); };
  const changes = new Map(); // real path -> how often its list was changed: on Windows that moves ctime, whatever system this runs on
  let changeCount = 0n;
  const programs = [];
  const state = { looksWork: true, icaclsWorks: true };

  const stepsOf = (name) => {
    const full = win.resolve(String(name).replace(/^\\\\\?\\(?=[a-z]:)/i, ''));
    const { root } = win.parse(full);
    const top = /^[a-z]:/i.test(root) ? [root[0].toUpperCase()] : ['UNC', ...root.split('\\').filter(Boolean)];
    return [...top, ...full.slice(root.length).split('\\').filter(Boolean)];
  };
  // Each step by the name the disk has. follow: the links on the way, as the system itself does when it opens something.
  const real = (name) => {
    let at = base;
    for (const step of stepsOf(name)) {
      let names = [];
      try { names = fs.readdirSync(at); } catch { /* not there */ }
      at = path.join(at, names.find((one) => one === step) || names.find((one) => one.toLowerCase() === step.toLowerCase()) || step);
    }
    return at;
  };
  const named = (file) => {
    const [top, ...rest] = path.relative(base, file).split(path.sep);
    return top === 'UNC' ? `\\\\${rest.join('\\')}` : `${top}:\\${rest.join('\\')}`;
  };
  const asWindows = (e, name) => { if (e && e.path) e.path = String(name); return e; };
  const wrap = (method) => (name, ...rest) => {
    if (typeof name === 'number') return fs[method](name, ...rest);
    const file = real(name);
    opened.push(String(name));
    if (busy.get(file) > 0 && ['openSync', 'unlinkSync'].includes(method)) { busy.set(file, busy.get(file) - 1); throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM', path: name }); }
    try { return fs[method](file, ...rest); } catch (e) { throw asWindows(e, name); }
  };
  const withMode = (read) => (...args) => {
    const stat = read(...args);
    if (stat && typeof stat.ctimeNs === 'bigint' && typeof args[0] !== 'number') stat.ctimeNs += changes.get(real(args[0])) || 0n;
    if (stat) stat.mode = typeof stat.mode === 'bigint' ? stat.mode | 0o666n : stat.mode | 0o666;
    return stat;
  };
  const disk = Object.fromEntries(['openSync', 'readFileSync', 'writeFileSync', 'readdirSync', 'mkdirSync', 'rmSync', 'unlinkSync', 'existsSync', 'lutimesSync', 'chmodSync'].map((method) => [method, wrap(method)]));
  for (const method of ['statSync', 'lstatSync', 'fstatSync']) disk[method] = withMode(wrap(method));
  disk.readlinkSync = (name) => named(wrap('readlinkSync')(name));
  disk.realpathSync = (name) => {
    const found = named(fs.realpathSync(real(name)));
    return found.toLowerCase() === win.resolve(name).toLowerCase() ? win.resolve(name) : found;
  };
  disk.realpathSync.native = (name) => named(fs.realpathSync(real(name)));
  const twoNames = (method) => (from, to) => {
    const target = real(to);
    if (busy.get(target) > 0) { busy.set(target, busy.get(target) - 1); throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM', path: from, dest: to }); }
    const source = real(from);
    fs[method](source, target);
    if (lists.has(source)) { lists.set(target, lists.get(source)); keepLists(); }
  };
  for (const method of ['renameSync', 'linkSync', 'copyFileSync']) disk[method] = twoNames(method);
  const { O_NOFOLLOW: _nofollow, O_NONBLOCK: _nonblock, O_NOCTTY: _noctty, ...constants } = fs.constants;
  const windowsFs = { ...fs, ...disk, constants };

  // ---- who may use what ----
  const listOf = (file) => {
    if (lists.has(file)) return lists.get(file);
    const above = path.dirname(file).startsWith(base) && path.dirname(file) !== base ? listOf(path.dirname(file)) : { allow: [ME, EVERYONE] };
    return { owner: ME, allow: above.allow };
  };
  const setList = (file, list) => { lists.set(file, list); keepLists(); changes.set(file, changeCount += 1n); };
  const answers = {
    'whoami.exe': () => `"pc\\someone","${ME}"\r\n`,
    'icacls.exe': ([name, ...args]) => {
      if (!state.icaclsWorks) throw new Error('icacls: access is denied');
      const list = listOf(real(name));
      if (args[0] === '/remove:g') setList(real(name), { ...list, allow: list.allow.filter((sid) => !args.includes(`*${sid}`)) });
      else setList(real(name), { ...list, allow: [...(list.explicit || []), /^\*([^:]+):/.exec(args[2])[1]] });
      return '';
    },
    'powershell.exe': (_args, { env }) => {
      if (!state.looksWork) throw new Error('blocked by a rule');
      return [`me ${ME}`, ...env.AGENTDESK_LOOK_AT.split('|').flatMap((name) => { const { owner, allow } = listOf(real(name)); return [`owner ${owner}`, ...allow.map((sid) => `Allow ${sid}`), 'end']; })].join('\n');
    },
  };
  const windowsChildProcess = { ...childProcess, execFileSync: (program, args, options) => { programs.push([program, ...args]); return answers[win.basename(program)](args, options); } };

  // i18n-safe.js requires a full path, which path.win32 made of this system's
  const ownModule = (request) => { const file = request.replaceAll('\\', '/'); return file.startsWith(`${MONITOR_DIR}/`) ? file : request; };
  // A module of plugin/monitor as Windows loads it. All of one disk share their modules, and nobody else sees them.
  const cache = {};
  // isMain: a script, which begins its work when it is the program that was started.
  const load = (name, { isMain = false } = {}) => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    const loadBefore = Module._load;
    const before = { ...require.cache };
    for (const file of Object.keys(require.cache)) if (file.startsWith(MONITOR_DIR)) delete require.cache[file];
    Object.assign(require.cache, cache);
    Module._load = (request, ...rest) => (request === 'path' ? win : request === 'fs' ? windowsFs : request === 'child_process' ? windowsChildProcess : loadBefore(ownModule(request), ...rest));
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    try { return loadBefore(path.join(MONITOR_DIR, name), module, isMain); }
    finally {
      Object.defineProperty(process, 'platform', platform);
      Module._load = loadBefore;
      for (const file of Object.keys(require.cache)) if (file.startsWith(MONITOR_DIR)) { cache[file] = require.cache[file]; delete require.cache[file]; }
      for (const file of Object.keys(before)) if (file.startsWith(MONITOR_DIR)) require.cache[file] = before[file];
    }
  };
  const write = (name, text = '') => { fs.mkdirSync(path.dirname(real(name)), { recursive: true }); fs.writeFileSync(real(name), text); };
  return {
    load, real, write, opened, programs, state, fs: windowsFs,
    mkdir: (name) => fs.mkdirSync(real(name), { recursive: true }),
    link: (name, to) => { fs.mkdirSync(path.dirname(real(name)), { recursive: true }); fs.symlinkSync(real(to), real(name)); },
    read: (name) => fs.readFileSync(real(name), 'utf8'),
    hold: (name, times) => busy.set(real(name), times),
    // explicit: entries of its own, which icacls /inheritance:r leaves there
    allow: (name, { owner = ME, allow = [ME], explicit = [] } = {}) => setList(real(name), { owner, allow: [...allow, ...explicit], explicit }),
    usersOf: (name) => listOf(real(name)).allow,
  };
};

module.exports = { windowsDisk, ME, EVERYONE };
