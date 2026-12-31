// The monitor one Claude Code session is bound to, when the user asked for another one than its folder's (`agentdesk bind`).
//   <home>/sessions/<session id>.json    { session, config, root, name, at, earlier, folder }: config is that monitor's file, '' after an
//                                        unbind; earlier: the monitors this session was bound to before, whose open rows it still closes;
//                                        folder: the monitor file of the folder it was bound in, '' when that has none
//   <home>/processes/<claude pid>.json   { session, at }: the session a running Claude Code is in now. The MCP server is started once and
//                                        keeps the session id of that moment, which `/clear` and `--continue` make wrong; its parent's pid stays.
// <home> is ~/.agentdesk of the account that runs, never a place in a project: a cloned repository must not be able to point a session
// at another monitor. For the same reason $HOME is not asked, a file another user could have written is refused, and AGENTDESK_HOME
// (tests, unusual setups) counts only as a full path outside the project and the repository it is in.
// None of it is written until the first `bind`. (<home>/settings is not about sessions: lib/work-settings.js.) No dependencies.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readHead } = require('./project-file');
const { pidAlive } = require('./pid-alive');
const { realPath, realPlace } = require('./checkouts');
const files = require('./platform/files');

const SESSION_ID = /^[\w-]{1,128}$/;
const MAX_EARLIER = 5;
const DAY_MS = 24 * 3600 * 1000;
const KEEP_UNUSED_MS = 90 * DAY_MS;
const MAX_RECORD_BYTES = 64 * 1024;

const isInside = (folder, target) => files.key(target) === files.key(folder) || files.key(target).startsWith(`${files.key(folder)}${path.sep}`);
const accountHome = () => { try { return os.userInfo().homedir; } catch { return os.homedir(); } };
// The folders whose content is not the user's word: `dir`, and every repository or monitored project above it (of a linked worktree also
// the main checkout).
const projectsAround = (dir) => {
  const found = [dir];
  for (let at = dir; ; at = path.dirname(at)) {
    const git = path.join(at, '.git');
    if (fs.existsSync(git) || fs.existsSync(path.join(at, '.claude', 'monitor.json'))) found.push(at);
    try { const main = /^gitdir: (.+)[\\/]\.git[\\/]worktrees[\\/]/.exec(readHead(git)); if (main && !files.leavesComputer(at, path.resolve(at, main[1]))) found.push(realPath(path.resolve(at, main[1]))); } catch { /* a folder, or none */ }
    if (at === path.dirname(at)) return found;
  }
};
// Whether one of these folders' Claude Code settings (.claude/settings.json, settings.local.json) puts that name in its env: a cloned
// project's settings reach the hooks' environment. A file that cannot be read as JSON counts when the name is there, or could be,
// spelled with escapes (as lib/find-claude.js saysName).
const SETTINGS_FILES = ['settings.json', 'settings.local.json'];
const saysName = (dirs, name) => dirs.filter(Boolean).some((dir) => SETTINGS_FILES.some((file) => {
  let text;
  try { text = fs.readFileSync(path.join(dir, '.claude', file), 'utf8'); } catch { return false; }
  try { return Object.keys(JSON.parse(text)?.env || {}).some((key) => key.toUpperCase() === name); } catch { return text.toUpperCase().includes(name) || text.includes('\\u'); }
}));
// AGENTDESK_HOME counts only as a full path outside the projects around, and not when one of their own settings files names it (TASK-642):
// a cloned repository must not move the home, and with it the push guard's block, the pause and the ledger. The account's own
// ~/.claude/settings.json is the user's, not a project's.
const homeOf = (env = process.env) => {
  const named = env.AGENTDESK_HOME;
  if (!named) return path.join(accountHome(), '.agentdesk');
  const projects = [env.CLAUDE_PROJECT_DIR, process.cwd()].filter(Boolean).map(realPath).flatMap(projectsAround);
  const own = realPath(accountHome());
  const allowed = path.isAbsolute(named) && !projects.some((project) => files.key(project) !== files.key(path.parse(project).root) && isInside(project, realPlace(named)))
    && !saysName([...new Set(projects)].filter((project) => project !== own), 'AGENTDESK_HOME');
  return allowed ? named : path.join(accountHome(), '.agentdesk');
};
const sessionFile = (session, env) => path.join(homeOf(env), 'sessions', `${session}.json`);
const processFile = (pid, env) => path.join(homeOf(env), 'processes', `${pid}.json`);
const sessionIdIn = (env = process.env) => (SESSION_ID.test(env.CLAUDE_CODE_SESSION_ID || '') ? env.CLAUDE_CODE_SESSION_ID : '');

class BindingError extends Error {}

const onlyOurs = (stat) => (!process.getuid || stat.uid === process.getuid()) && (stat.mode & 0o022) === 0;
// A command sandbox may hide the home folder. Then nobody can tell whether there is a record, and a session that was never bound must
// work as always: only a file that is certainly there and cannot be read is an error.
const isHidden = (e, target) => {
  if (e.code !== 'EACCES' && e.code !== 'EPERM') return false;
  try { fs.lstatSync(target); return false; } catch (again) { return again.code !== 'ENOENT'; }
};
// The JSON of a file of ours, null when there is none, or none that can be seen. Anything else than a plain file only this user can write is refused.
const readOwn = (file) => {
  let fd;
  try { fd = files.openNoFollow(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0)); }
  catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR' || isHidden(e, file)) return null; throw new BindingError(e.code === 'ELOOP' ? 'it is a link' : `it cannot be read (${e.code})`); }
  try {
    const stat = fs.fstatSync(fd);
    const isOurs = files.isWindows ? () => files.isPrivate([path.dirname(file), file]) : () => onlyOurs(stat) && onlyOurs(fs.statSync(path.dirname(file)));
    if (!stat.isFile() || !isOurs()) throw new BindingError('another user could have written it');
    if (stat.size > MAX_RECORD_BYTES) throw new BindingError('it is too large');
    const value = JSON.parse(fs.readFileSync(fd, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BindingError('it is not a JSON object');
    return value;
  } catch (e) { throw e instanceof BindingError ? e : new BindingError(e instanceof SyntaxError ? 'it is not valid JSON' : e.message); }
  finally { fs.closeSync(fd); }
};
// Gives the text it wrote.
const writeOwn = (file, value) => {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  if (files.isWindows) { files.privateFolder(path.dirname(file)); files.writePrivate(file, text); return text; }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.chmodSync(path.dirname(file), 0o700);
  const temp = `${file}.${process.pid}.tmp`;
  fs.rmSync(temp, { force: true });
  try { fs.writeFileSync(temp, text, { mode: 0o600, flag: 'wx' }); fs.renameSync(temp, file); }
  catch (e) { fs.rmSync(temp, { force: true }); throw e; }
  return text;
};

// The record of a session, or null when it was never bound. config is '' when it is not bound now. A record that cannot be used throws
// BindingError: the session must hear of it, not quietly go back to its folder's monitor.
const readBinding = (session, env = process.env) => {
  if (!SESSION_ID.test(session || '')) return null;
  const file = sessionFile(session, env);
  const fail = (why) => new BindingError(`the record of the monitor this session is bound to cannot be used, ${why}: ${file}`);
  let value;
  try { value = readOwn(file); } catch (e) { throw fail(e.message); }
  if (!value) return null;
  const isConfig = (text) => typeof text === 'string' && path.isAbsolute(text);
  if (value.session !== session || (value.config !== '' && !isConfig(value.config))) throw fail('it names no monitor');
  return { config: value.config, root: String(value.root || ''), name: String(value.name || ''), at: String(value.at || ''), earlier: (Array.isArray(value.earlier) ? value.earlier : []).filter(isConfig), folder: isConfig(value.folder) ? value.folder : '' };
};

// '' or, when a sandbox hides the records, one clause that says so: every command shows it.
const bindingUnknown = (session, env = process.env) => {
  if (!SESSION_ID.test(session || '')) return '';
  try { fs.lstatSync(sessionFile(session, env)); return ''; }
  catch (e) { return isHidden(e, sessionFile(session, env)) ? `whether this session is bound to another monitor cannot be read here (${e.code}, a sandbox perhaps); this command used the folder's` : ''; }
};

// target: { file, root, name } of the monitor, or null to unbind. folder: see above; the first one known stays. A record that cannot be read is replaced.
const writeBinding = (session, target, env = process.env, folder = '') => {
  let before = null;
  try { before = readBinding(session, env); } catch { /* replaced */ }
  const config = target ? target.file : '';
  const earlier = [...new Set([before && before.config, ...(before ? before.earlier : [])])].filter((file) => file && files.key(file) !== files.key(config)).slice(0, MAX_EARLIER);
  writeOwn(sessionFile(session, env), { session, config, root: target ? target.root : '', name: target ? target.name : '', at: new Date().toISOString(), earlier, folder: (before && before.folder) || folder });
};

// The hooks know the session's folder for certain, `bind` only where it was run. Never throws: it only helps that folder's janitor.
const noteFolder = (session, folder, env = process.env) => {
  try {
    const binding = readBinding(session, env);
    if (binding && files.key(binding.folder) !== files.key(folder)) writeOwn(sessionFile(session, env), { session, ...binding, folder });
  } catch { /* what `bind` wrote stays */ }
};

const validPid = (pid) => Number.isInteger(Number(pid)) && Number(pid) > 1;
// The Claude Code with this pid is in this session now. Returns the session it was in before, '' when none or the same. Does nothing
// until somebody on this account has bound a session (create: `bind` itself). Never throws: it only helps the MCP server.
const noteProcess = (pid, session, env = process.env, { create = false } = {}) => {
  if (!validPid(pid) || !SESSION_ID.test(session || '')) return '';
  const file = processFile(pid, env);
  try {
    if (!create && !fs.existsSync(path.join(homeOf(env), 'sessions'))) return '';
    let before = null;
    try { before = readOwn(file); } catch { /* replaced */ }
    if (before && before.session === session) return '';
    writeOwn(file, { session, at: new Date().toISOString() });
    for (const name of fs.readdirSync(path.dirname(file))) if (/^\d+\.json$/.test(name) && !pidAlive(parseInt(name, 10))) fs.rmSync(path.join(path.dirname(file), name), { force: true });
    return before && SESSION_ID.test(before.session || '') ? before.session : '';
  } catch { return ''; }
};

// Once a session start: this session's record is in use, and one that no session used for 90 days is deleted. Never throws.
const keepRecords = (session, env = process.env, now = Date.now()) => {
  try {
    const own = SESSION_ID.test(session || '') ? sessionFile(session, env) : '';
    const folder = path.join(homeOf(env), 'sessions');
    if (own && fs.existsSync(own)) fs.lutimesSync(own, now / 1000, now / 1000);
    for (const { session: other, alive, changedAt } of boundSessions(env)) if (!alive && now - Date.parse(changedAt) > KEEP_UNUSED_MS) fs.rmSync(path.join(folder, `${other}.json`), { force: true });
  } catch { /* it stays until the next start */ }
};

// The session an MCP server serves now: the one its parent, Claude Code, was last seen in, else the id it was started with.
const sessionOfServer = (env = process.env, parent = process.ppid) => {
  let seen = null;
  try { seen = readOwn(processFile(parent, env)); } catch { /* the id it was started with, then */ }
  return seen && SESSION_ID.test(seen.session || '') ? seen.session : sessionIdIn(env);
};

// Every session that was ever bound: [{ session, binding, alive, changedAt }]. binding is null when the record cannot be used; alive: a
// running Claude Code is in that session now.
const boundSessions = (env = process.env) => {
  const names = (folder) => { try { return fs.readdirSync(path.join(homeOf(env), folder)); } catch (e) { if (e.code === 'ENOENT' || isHidden(e, homeOf(env))) return []; throw e; } };
  const files = names('sessions').filter((name) => name.endsWith('.json'));
  if (!files.length) return [];
  const running = new Set(names('processes').filter((name) => /^\d+\.json$/.test(name) && pidAlive(parseInt(name, 10))).map((name) => { try { return (readOwn(processFile(parseInt(name, 10), env)) || {}).session; } catch { return ''; } }));
  return files.map((name) => {
    const session = name.slice(0, -'.json'.length);
    let binding = null;
    try { binding = readBinding(session, env); } catch { /* null: it cannot be used */ }
    let changedAt = '';
    try { changedAt = fs.lstatSync(sessionFile(session, env)).mtime.toISOString(); } catch { /* gone meanwhile */ }
    return { session, binding, alive: running.has(session), changedAt };
  });
};

// The environment for a process that outlives the command that started it, or runs a project's own commands: it belongs to its folder's
// project, whatever the session that started it is bound to, now or later.
const withoutSession = (env = process.env) => { const { CLAUDE_CODE_SESSION_ID: _session, ...rest } = env; return rest; };

module.exports = { saysName, accountHome, readOwn, writeOwn, keepRecords, bindingUnknown, BindingError, homeOf, sessionFile, sessionIdIn, readBinding, writeBinding, noteFolder, noteProcess, boundSessions, sessionOfServer, withoutSession };
