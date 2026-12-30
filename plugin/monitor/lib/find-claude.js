// Finds the owner's claude program, and says which settings of their network a paid run gets. The program is handed the Console key, so
// it must be theirs: never a relative path, never inside the project, never a file or a folder that another user of the machine can change.
//
// INTERFACE
//   findClaude({ projects, ... })          Promise of { place, file } or null. `file` is the real path of `place`
//   trustedPath(file, projects)            the real path, or '' when somebody else can change it or anything on the way to it
//   networkEnv(env, projects)              HTTPS_PROXY, HTTP_PROXY, NO_PROXY as the monitor itself was given them
//   certificatesEnv(env, projects)         NODE_EXTRA_CA_CERTS, only as the owner names it in <home>/credit/network.json:
//                                          { "caCertificates": "/full/path.pem" }
//   isSystemOff(env, projects)             AGENTDESK_NO_SYSTEM_KEY is set, and not by the project: no key store, no window, no login shell
//   projects                               the project's folders (its root and its repository)
//
// WHERE IT LOOKS, in this order: the installer's places, npm's and nvm's folders, and only then the PATH of the owner's login shell. That
// shell runs their own start files, so it starts in their home folder, with a clean environment, without a terminal, for 5 seconds.
// PATH of this process is not used: a project can change it.
//
// WHAT THE NETWORK SETTINGS CANNOT PROMISE
//   A session hands its environment to the monitor it starts, and a project's .claude/settings.json can put variables there. So a name
//   that such a file mentions is not passed on, and none is when the file cannot be read. What another tool put there (direnv, say)
//   looks like the owner's own. A proxy alone sees no key: the connection through it is encrypted. An added certificate could open it,
//   so it is never taken from the environment: only the owner's own file names it, and it has to pass the same checks as the program.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { accountHome, homeOf, readOwn } = require('./session-binding');

const SHELL_MS = 5000;
const VERSION_MS = 15000;
const MAX_LINKS = 40;
const NETWORK_NAMES = ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY'];

const lookAt = (file) => { try { return fs.lstatSync(file); } catch { return null; } };
const folderIds = (dirs) => new Set(dirs.filter(Boolean).flatMap((dir) => { try { const { dev, ino } = fs.statSync(dir); return [`${dev}:${ino}`]; } catch { return []; } }));
// Homebrew's folders belong to the group of administrators, who can change everything anyway. On Linux a user often has a group alone:
// the user's own group, with no member named in /etc/group and nobody else's as their first one.
const readOr = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const isOwnGroup = (gid, { platform = process.platform, uid = process.getuid(), own = process.getgid(), groups = () => readOr('/etc/group'), users = () => readOr('/etc/passwd') } = {}) => {
  if (gid === 0) return true;
  if (platform === 'darwin') return gid === 80;
  if (gid !== own) return false;
  const me = users().split('\n').map((line) => line.split(':')).filter((user) => user.length > 3);
  const myName = me.find((user) => Number(user[2]) === uid)?.[0];
  const members = groups().split('\n').map((line) => line.split(':')).filter((group) => Number(group[2]) === gid).flatMap((group) => String(group[3] || '').split(',').filter(Boolean));
  return members.every((name) => name === myName) && !me.some((user) => Number(user[3]) === gid && Number(user[2]) !== uid);
};
const isOurs = (stat) => stat.uid === 0 || stat.uid === process.getuid();
const canOthersWrite = (stat) => Boolean(stat.mode & 0o002) || (Boolean(stat.mode & 0o020) && !isOwnGroup(stat.gid));
// Others may add files to a folder with the sticky bit (/tmp), but not replace ours.
const isSafeFolder = (stat) => isOurs(stat) && (!canOthersWrite(stat) || Boolean(stat.mode & 0o1000));

// Goes down from / one name at a time and follows every link itself: who can change a folder on the way can change what is at the end.
// The project's folders are known by their number on the disk, so another spelling of their path does not get past.
const trustedPath = (file, projects = []) => {
  if (typeof file !== 'string' || !path.isAbsolute(file) || file.includes('\0') || !process.getuid) return '';
  const forbidden = folderIds(projects);
  const names = path.normalize(file).split('/').filter(Boolean);
  let at = '/';
  let links = 0;
  while (names.length) {
    const folder = lookAt(at);
    if (!folder?.isDirectory() || !isSafeFolder(folder) || forbidden.has(`${folder.dev}:${folder.ino}`)) return '';
    const name = names.shift();
    if (name === '..') { at = path.dirname(at); continue; }
    const next = path.join(at, name);
    const stat = lookAt(next);
    if (!stat || !isOurs(stat)) return '';
    if (!stat.isSymbolicLink()) { at = next; continue; }
    links += 1;
    if (links > MAX_LINKS) return '';
    const target = fs.readlinkSync(next);
    if (path.isAbsolute(target)) at = '/';
    names.unshift(...target.split('/').filter((part) => part && part !== '.'));
  }
  const stat = lookAt(at);
  return stat?.isFile() && !canOthersWrite(stat) ? at : '';
};
const isProgram = (file) => { try { fs.accessSync(file, fs.constants.X_OK); return true; } catch { return false; } };

const byVersion = (a, b) => b.localeCompare(a, 'en', { numeric: true });
const nvmFolders = (home) => {
  const dir = path.join(home, '.nvm', 'versions', 'node');
  try { return fs.readdirSync(dir).sort(byVersion).map((name) => path.join(dir, name, 'bin')); } catch { return []; }
};
const knownFolders = (home) => [path.join(home, '.local', 'bin'), path.join(home, '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin',
  path.join(home, '.npm-global', 'bin'), path.join(home, '.npm-packages', 'bin'), ...nvmFolders(home)];

// Runs a program without a terminal and gives what it printed, or '' when it failed or took too long.
const outputOf = (file, args, { cwd, env, ms }) => new Promise((resolve) => {
  let out = '';
  const child = spawn(file, args, { cwd, env, stdio: ['ignore', 'pipe', 'ignore'], detached: true, windowsHide: true });
  let timer = null;
  let done = false;
  const end = (text) => {
    if (done) return; // the exit that follows the kill would signal the group again, after it may be gone
    done = true;
    clearTimeout(timer);
    if (child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* nothing is left of it */ } }
    child.stdout.destroy();
    resolve(text);
  };
  timer = setTimeout(() => end(''), ms);
  child.stdout.setEncoding('utf8').on('data', (chunk) => { out = (out + chunk).slice(-100000); });
  child.on('error', () => end(''));
  child.on('exit', (code) => setTimeout(() => end(code === 0 ? out : ''), 50)); // the last of what it printed can come after its end
});
const shellFolders = async (shell, home) => {
  const file = trustedPath(shell);
  if (!file) return [];
  const { username } = os.userInfo();
  const env = { HOME: home, USER: username, LOGNAME: username, SHELL: shell, TERM: 'dumb', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' };
  const mark = 'agentdesk-path';
  const out = await outputOf(file, ['-l', '-i', '-c', `echo ${mark}; /usr/bin/printenv PATH; echo ${mark}`], { cwd: home, env, ms: SHELL_MS });
  return (out.split(mark)[1] || '').trim().split(':').filter((dir) => path.isAbsolute(dir));
};
// What a version manager puts in PATH can be a stand-in that needs the owner's own settings: it would fail with the key in hand. So it is
// asked for its version first, without a key and with a home folder of its own.
const answersAsClaude = async (file) => {
  const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'agentdesk-find-'));
  try {
    fs.symlinkSync(process.execPath, path.join(home, 'node')); // claude from npm is a script for node
    const env = { PATH: `${home}:/usr/bin:/bin`, HOME: home, CLAUDE_CONFIG_DIR: home, TMPDIR: home, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
    return /\d+\.\d+\.\d+.*Claude Code/.test(await outputOf(file, ['--version'], { cwd: home, env, ms: VERSION_MS }));
  } finally { fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 }); }
};

// A project that could set it would have the key typed in a terminal, and nothing asked before this is turned on. What its settings
// cannot be read for counts as said by it when the name is there, or could be, spelled with escapes.
const SYSTEM_OFF = ['AGENTDESK_NO_SYSTEM_KEY', 'NODE_TEST_CONTEXT'];
const saysName = (projects, name) => projects.filter(Boolean).some((dir) => ['settings.json', 'settings.local.json'].some((file) => {
  let text;
  try { text = fs.readFileSync(path.join(dir, '.claude', file), 'utf8'); } catch { return false; }
  try { return Object.keys(JSON.parse(text)?.env || {}).some((key) => key.toUpperCase() === name); } catch { return text.toUpperCase().includes(name) || text.includes('\\u'); }
}));
const isSystemOff = (env = process.env, projects = []) => SYSTEM_OFF.some((name) => env[name] && !saysName(projects, name));
const systemShell = (projects) => (isSystemOff(process.env, projects) ? '' : os.userInfo().shell);
// home, folders, shell, isClaude: for the tests.
const findClaude = async ({ projects = [], home = accountHome(), folders = knownFolders(home), shell = systemShell(projects), isClaude = answersAsClaude } = {}) => {
  const seen = new Set();
  const firstOf = async (dirs) => {
    for (const dir of dirs) {
      const place = path.join(dir, 'claude');
      const file = trustedPath(place, projects);
      if (!file || seen.has(file) || !isProgram(file)) continue;
      seen.add(file);
      if (await isClaude(file)) return { place, file };
    }
    return null;
  };
  return await firstOf(folders) || (shell ? firstOf(await shellFolders(shell, home)) : null);
};

// The names that a project's own settings mention, in any spelling; null when that cannot be known.
const namesSetBy = (projects) => {
  const names = new Set();
  for (const dir of projects.filter(Boolean)) {
    for (const file of ['settings.json', 'settings.local.json']) {
      let text = '{}';
      try { text = fs.readFileSync(path.join(dir, '.claude', file), 'utf8'); } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') return null; }
      try { for (const name of Object.keys(JSON.parse(text)?.env || {})) names.add(name.toUpperCase()); } catch { return null; }
    }
  }
  return names;
};
const isProxy = (value) => { try { return ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; } };
const networkEnv = (env = process.env, projects = []) => {
  const theirs = namesSetBy(projects);
  if (!theirs) return {};
  const passed = {};
  for (const name of NETWORK_NAMES) {
    const value = env[name] || env[name.toLowerCase()];
    if (value && !theirs.has(name) && (name === 'NO_PROXY' || isProxy(value))) passed[name] = value;
  }
  return passed;
};
const certificatesEnv = (env = process.env, projects = []) => {
  let named = '';
  try { named = readOwn(path.join(homeOf(env), 'credit', 'network.json'))?.caCertificates; } catch { /* a file that others can write, or no JSON, names nothing */ }
  const certificates = typeof named === 'string' ? trustedPath(named, projects) : '';
  return certificates ? { NODE_EXTRA_CA_CERTS: certificates } : {};
};

module.exports = { isOwnGroup, outputOf, findClaude, trustedPath, networkEnv, certificatesEnv, isSystemOff };
