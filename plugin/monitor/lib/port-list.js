// Which project of this account has which port: <home>/ports.json (home: ~/.agentdesk, or AGENTDESK_HOME), { "<port>": "<project folder>" }.
// `init` picks no port another project holds, and `start` records the port it serves, which also lists projects set up before the list was.
// An entry counts only while that project's monitor.json still names the port, so nothing has to be removed when a project is deleted,
// moved or given another port. A folder that is not there now (a drive not mounted) is kept and counts again when it is back.
const fs = require('fs');
const path = require('path');
const { CONFIG_RELATIVE_PATH } = require('./config');
const { readPlainFile } = require('./project-file');
const { homeOf } = require('./session-binding');
const { writeJsonAtomic } = require('./safe-write');
const { withFileLock } = require('./file-lock');

const MAX_LIST_BYTES = 1024 * 1024;

const portsFile = (env = process.env) => path.join(homeOf(env), 'ports.json');
const realFolder = (dir) => { try { return fs.realpathSync(dir); } catch { return path.resolve(dir); } };

// A config that is there and cannot be read or parsed may still name the port.
const stillNames = (root, port) => {
  try { return Number(JSON.parse(readPlainFile(path.join(root, CONFIG_RELATIVE_PATH))).port) === port; }
  catch (e) { return e.code !== 'ENOENT' && e.code !== 'ENOTDIR'; }
};
const isList = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const entriesOf = (list) => (isList(list) ? Object.entries(list).filter(([port, root]) => /^\d+$/.test(port) && typeof root === 'string' && path.isAbsolute(root)) : []);
// { port: folder } of the entries of other projects that count.
const othersIn = (list, root) => {
  const own = realFolder(root);
  return new Map(entriesOf(list).filter(([port, other]) => realFolder(other) !== own && stillNames(other, Number(port))).map(([port, other]) => [Number(port), other]));
};

// Why a list file is not used: it decides which port a project gets, so only a plain file that no other user can write counts.
const distrustOf = (stat) => {
  if (stat.isSymbolicLink()) return 'it is a link';
  if (!stat.isFile()) return 'it is not a plain file';
  if (stat.size > MAX_LIST_BYTES) return 'it is too large';
  if (process.getuid && stat.uid !== process.getuid()) return 'another user owns it';
  // Windows reports every writable file as writable by all
  if (process.platform !== 'win32' && (stat.mode & 0o022) !== 0) return 'other users can write it';
  return '';
};
// { list, distrust }: an empty list for a file that is missing or not used (distrust says why). One that does not parse is not used either:
// writing over a hand edit gone wrong would lose the other projects' entries.
const readList = (file) => {
  const none = (distrust = '') => ({ list: {}, distrust });
  let fd;
  try {
    const link = distrustOf(fs.lstatSync(file));
    if (link) return none(link);
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    const distrust = distrustOf(fs.fstatSync(fd));
    if (distrust) return none(distrust);
    const list = JSON.parse(fs.readFileSync(fd, 'utf8'));
    return isList(list) ? { list, distrust: '' } : none('it is not a JSON object');
  } catch (e) {
    if (e instanceof SyntaxError) return none('it is not valid JSON');
    return none(e.code === 'ENOENT' ? '' : `it cannot be read (${e.code})`);
  }
  finally { if (fd !== undefined) fs.closeSync(fd); }
};

// A list that is missing or not used holds nothing: the other checks of `init` stand.
const listedPorts = (root, env = process.env) => othersIn(readList(portsFile(env)).list, root);
// The ports listed for this very project: before `start` claims its port, the one `init` or the last start used.
const listedPortsOf = (root, env = process.env) => entriesOf(readList(portsFile(env)).list)
  .filter(([, dir]) => realFolder(dir) === realFolder(root)).map(([port]) => Number(port));

// Puts `port` in the list for `root`, in place of any other port of that project. A port another project holds is left to it: { holder },
// and `write` (init) is not run; else `write` runs under the list's lock, so two setups at once cannot take one port.
// { distrust: why } for a list that is not used, and { failed: code } when it could not be written (a command sandbox): in both the file is
// left as it is and `write` has run all the same.
const claimPort = (port, root, { write, env = process.env } = {}) => {
  const file = portsFile(env);
  let holder = '';
  let distrust = '';
  let isWritten = false;
  let writeError = null;
  const run = () => { if (!write || isWritten) return; try { write(); isWritten = true; } catch (e) { writeError = e; throw e; } };
  try {
    fs.mkdirSync(homeOf(env), { recursive: true, mode: 0o700 });
    withFileLock(`${file}.lock`, () => {
      const read = readList(file);
      distrust = read.distrust;
      if (distrust) { run(); return; }
      holder = othersIn(read.list, root).get(port) || '';
      if (holder) return;
      run();
      const own = realFolder(root);
      const kept = entriesOf(read.list).filter(([, other]) => realFolder(other) !== own);
      writeJsonAtomic(file, { ...Object.fromEntries(kept), [port]: own }, 0o600);
    }, { what: file });
  } catch (e) {
    if (writeError) throw writeError;
    run();
    return { holder: '', distrust, failed: e.code || 'locked' };
  }
  return { holder, distrust, failed: '' };
};

module.exports = { portsFile, listedPorts, listedPortsOf, claimPort };
