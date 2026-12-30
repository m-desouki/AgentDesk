// The gate's janitor pre-flight line (verify.js): what the janitor closed, or why it could not run.
// A failed pre-flight says why: "skipped (exit 1)" alone would hide a crash of the janitor.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { redact } = require('./redact');
const { shownPath } = require('./cli-command');
const { inQuotes } = require('./plain-name');
const { readPlainFile } = require('./project-file');

const STDERR_LINES = 5;
const STDERR_CHARS = 600;

const lastLines = (text) => {
  const lines = redact(String(text || '').split('\n').map((line) => line.trim()).filter(Boolean).slice(-STDERR_LINES).join(' | '));
  return lines.length > STDERR_CHARS ? `…${lines.slice(-STDERR_CHARS)}` : lines;
};

// res: what spawnSync returned ({ status, signal, stdout, stderr, error })
const describePreflight = (res) => {
  if (res.error) return `janitor pre-flight failed (${inQuotes(redact(res.error.message))})`;
  if (res.status === 0) {
    const closed = String(res.stdout || '').split('\n').filter((line) => /^closed |^failed |^ASK /.test(line)).join('; ');
    return `janitor pre-flight: ${closed || 'nothing to close'}`;
  }
  const why = lastLines(res.stderr);
  return `janitor pre-flight failed (${res.signal ? `stopped by ${res.signal}` : `exit ${res.status}`})${why ? `: ${inQuotes(why, STDERR_CHARS + 1)}` : ''}`;
};

// A worktree made by `git worktree add` has no node_modules, so its gate died in half a second on "Cannot find module ...".
// Before the lane runs: a target whose package.json declares dependencies but has no
// node_modules gets a relative symlink to the main checkout's node_modules (the convention the project's worktrees already use);
// when the main checkout has none either, the gate fails at once and says what to run.
// Returns { ok, line }: line is '' when there was nothing to do.
const declaresDependencies = (dir) => {
  try {
    const pkg = JSON.parse(readPlainFile(path.join(dir, 'package.json')));
    return ['dependencies', 'devDependencies', 'optionalDependencies'].some((key) => pkg[key] && Object.keys(pkg[key]).length > 0);
  } catch { return false; } // no package.json, or one that cannot be read: not ours to judge
};
const realOf = (dir) => { try { return fs.realpathSync(dir); } catch { return path.resolve(dir); } };
const sameFile = (a, b) => { try { return readPlainFile(a) === readPlainFile(b); } catch { return true; } };
// For a merge: a lock file on one side only is a difference too; one that cannot be read is not known to be the same.
const textOrNone = (file) => { try { return readPlainFile(file); } catch (error) { return error.code === 'ENOENT' ? null : undefined; } };
const lockDiffers = (a, b) => { const left = textOrNone(a), right = textOrNone(b); return left === undefined || right === undefined || left !== right; };

// The link is a symlink, and a `node_modules/` ignore line matches folders only: git listed it as `?? node_modules`, so every gate in a
// linked worktree was "dirty" (no cache, "+ uncommitted changes") and the janitor never removed the merged worktree (0.2.41).
// `/node_modules` in the shared info/exclude covers the link in every worktree; it is added once, never twice.
const excludeLink = (target) => {
  try {
    const git = (...args) => String(execFileSync('git', args, { cwd: target, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })).trim();
    // only a checkout's own top folder: a target inside another repo must not write that repo's exclude file
    if (realOf(git('rev-parse', '--show-toplevel')) !== realOf(target)) return;
    const file = path.resolve(target, git('rev-parse', '--git-path', 'info/exclude'));
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (text.split(/\r?\n/).some((line) => line.trim() === '/node_modules')) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}/node_modules\n`);
  } catch { /* not a git checkout, or no right to write: the gate still runs, only marked dirty */ }
};
const isLink = (p) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };

// merge: the gate of `merge` (TASK-644, audit A4-13). It tests a commit for the ledger, so modules of another package-lock.json would
// make its pass a pass of other code: with a lock file that differs from the main checkout's, nothing is linked and the gate does not run.
const ensureNodeModules = ({ target, mainRepo, merge = false }) => {
  if (!declaresDependencies(target)) return { ok: true, line: '' };
  const link = path.join(target, 'node_modules');
  if (fs.existsSync(link)) { if (isLink(link)) excludeLink(target); return { ok: true, line: '' }; }
  let dangling = false;
  try { fs.lstatSync(link); dangling = true; } catch { /* nothing there */ }
  if (dangling) return { ok: false, line: `node_modules in ${shownPath(target)} is a broken link: remove it and run npm ci there, or link it to ${shownPath(path.join(mainRepo, 'node_modules'))}` };
  const mainModules = path.join(mainRepo, 'node_modules');
  if (merge && realOf(target) !== realOf(mainRepo) && lockDiffers(path.join(target, 'package-lock.json'), path.join(mainRepo, 'package-lock.json'))) {
    return { ok: false, line: `its package-lock.json differs from the one in ${shownPath(mainRepo)}, so that checkout's node_modules would test other modules than the merge has: a merge that changes dependencies is not gated with linked modules (merge it by hand after a gate in a worktree where npm ci ran)` };
  }
  if (realOf(target) === realOf(mainRepo) || !fs.existsSync(mainModules)) {
    return { ok: false, line: `${shownPath(target)} has no node_modules${realOf(target) === realOf(mainRepo) ? '' : ` and ${shownPath(mainRepo)} has none to link`}: run npm ci in ${shownPath(target)}` };
  }
  try { fs.symlinkSync(path.relative(target, mainModules), link, 'dir'); } catch (error) {
    return { ok: false, line: `worktree has no node_modules and linking ${shownPath(mainModules)} failed (${inQuotes(redact(error.message))}): run npm ci in ${shownPath(target)}` };
  }
  excludeLink(target);
  const lockNote = sameFile(path.join(target, 'package-lock.json'), path.join(mainRepo, 'package-lock.json')) ? '' : ' (its package-lock.json differs from the main checkout: run npm ci there if a module is missing)';
  return { ok: true, line: `worktree has no node_modules; linked to ${shownPath(mainModules)}${lockNote}` };
};

module.exports = { describePreflight, ensureNodeModules };
