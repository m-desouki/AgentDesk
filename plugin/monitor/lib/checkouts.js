// The checkouts the monitor reads tasks from: the project's own folder, always, and its linked git worktrees when git can name them.
// The project's folder never depends on git: a project without a repository, or one git refuses to read, still has its tasks on disk.
// No dependencies.
const fs = require('fs');
const path = require('path');
const { readHead } = require('./project-file');
const files = require('./platform/files');

// The folder's one true path: links followed, and on a disk that ignores letter case, the case it was made with.
const realPath = (dir) => { try { return fs.realpathSync.native(dir); } catch { return path.resolve(dir); } };
// Whether two names lead to one folder that is there. Its number on the disk tells what a real path does not: on macOS
// /System/Volumes/Data/Users/x is /Users/x, with no link between them.
const isSameFolder = (one, other) => {
  try { const [a, b] = [one, other].map((dir) => fs.statSync(dir, { bigint: true })); return a.ino !== 0n && a.ino === b.ino && a.dev === b.dev; } catch { return false; }
};
// Whether the root that a server names (/api/whoami) is the root of this config, which may itself be written through a link. The server's
// word is not followed: a link in it can lead somewhere else than when that server started, and its project would be taken for this one.
const isRootOf = (answered, root) => typeof answered === 'string' && path.isAbsolute(answered) && [root, realPath(root)].some((own) => files.key(own) === files.key(path.resolve(answered)));
// Where a path really leads once every symlink on the way is followed, for a path that may not exist yet (its missing tail is
// kept as written). A dangling link counts as the place it names: writing to it would create that place. Walked one step at a
// time like the system does, because "link/.." is the parent of the link's target, not the folder that holds the link.
const MAX_LINKS = 40;
const followed = (target) => {
  try { return fs.realpathSync(target); } catch { /* missing, dangling or a loop: walked below */ }
  const steps = (text) => text.slice(path.parse(text).root.length).split(path.sep).filter((step) => step && step !== '.');
  let real = path.parse(target).root;
  let links = 0;
  const todo = steps(target);
  while (todo.length) {
    const step = todo.shift();
    if (step === '..') { real = path.dirname(real); continue; }
    const at = path.join(real, step);
    let link = null;
    try { link = files.linkTarget(at, fs.readlinkSync(at)); } catch { /* not a link */ }
    if (link === null) { real = at; continue; }
    links += 1;
    if (links > MAX_LINKS) return path.parse(target).root; // a loop leads nowhere: never inside
    if (path.isAbsolute(link)) real = path.parse(link).root;
    todo.unshift(...steps(link));
  }
  return real;
};
// The same with the case the disk has, as realPath gives it: that of the nearest folder that is there, and the rest as written.
const realPlace = (target) => {
  const place = files.isWindows ? followed(path.resolve(target)) : followed(target); // Windows takes `x\..` away before it looks at the disk
  for (let at = place; ; at = path.dirname(at)) {
    try { return path.join(fs.realpathSync.native(at), path.relative(at, place)); } catch { if (at === path.dirname(at)) return place; }
  }
};
// On Windows a folder has more names than its real one: letter case, a short name (LONGNA~1), a drive letter for a share.
const realTarget = files.isWindows ? realPlace : followed;
const isInside = (folder, target) => {
  const [outer, inner] = [folder, target].map(files.key);
  return inner === outer || inner.startsWith(outer.endsWith(path.sep) ? outer : `${outer}${path.sep}`);
};

// `git worktree list --porcelain` -> [{ path, branch, head }], the main checkout first, as git names them.
const COMMIT = /^[0-9a-f]{40,64}$/; // a new repository names zeros, and nothing but a commit id is passed on to git
const parseWorktreeList = (text) => String(text).split('\n\n').filter(Boolean).map((block) => {
  const fields = {};
  for (const line of block.split('\n')) { const [key, ...rest] = line.split(' '); fields[key] = rest.join(' '); }
  return { path: fields.worktree || '', branch: (fields.branch || '').replace('refs/heads/', '') || 'detached', head: COMMIT.test(fields.HEAD || '') && !/^0+$/.test(fields.HEAD) ? fields.HEAD : '' };
}).filter((tree) => tree.path);

// listing: what git printed ('' when there is no repository or git gave no answer). The answer always starts with the project's own
// folder, named by `repo`; then the worktrees directly in worktreesDir. Worktrees another tool keeps elsewhere are not this monitor's.
// inside: where the project sits in its repository ('' when it is the repository's top), the same place in every worktree.
const ownCheckouts = (listing, { repo, worktreesDir }) => {
  const project = realPath(repo);
  const trees = parseWorktreeList(listing).map((tree) => ({ ...tree, real: realPath(tree.path) }));
  // the deepest one: a worktree kept inside the main checkout can itself be the project's folder
  const holder = trees.filter((tree) => isInside(tree.real, project)).sort((a, b) => b.real.length - a.real.length)[0];
  const inside = holder ? path.relative(holder.real, project) : '';
  const home = realPath(worktreesDir);
  const linked = trees.filter((tree) => tree !== holder && files.key(path.dirname(tree.real)) === files.key(home));
  return [{ path: repo, branch: holder ? holder.branch : '', head: holder ? holder.head : '', main: true, inside: '' }, ...linked.map(({ path: dir, branch, head }) => ({ path: files.isWindows ? path.resolve(dir) : dir, branch, head, inside }))];
};

// Why `git worktree list` gave nothing: '' when the folder is simply not in a repository (a normal way to work), else 'missing' (no
// git on this machine), 'owner' (git refuses a folder that belongs to another user) or 'failed'.
const gitTrouble = ({ ok, code, stderr }) => {
  if (ok) return '';
  if (code === 'ENOENT') return 'missing';
  if (/not a git repository/i.test(stderr)) return '';
  return /dubious ownership/i.test(stderr) ? 'owner' : 'failed';
};

const firstText = (file) => { try { return readHead(file); } catch { return ''; } };

// Another backlog folder of this project that holds tasks, for a configured one that does not exist; '' when there is none.
const BACKLOG_SETTINGS = 'backlog.config.yml'; // Backlog.md writes it in the project's root when the folder has another name
const otherBacklog = ({ root, repo, backlogDir }) => {
  if (fs.existsSync(backlogDir)) return '';
  const named = (dir) => ((/^backlog_directory:[ \t]*(\S[^\n]*)$/m.exec(firstText(path.join(dir, BACKLOG_SETTINGS))) || [])[1] || '').trim().replace(/^['"]|['"]$/g, '');
  const hasTasks = (dir) => { try { return fs.readdirSync(path.join(dir, 'tasks')).some((name) => name.endsWith('.md')); } catch { return false; } };
  const places = [...new Set([repo, root])].flatMap((dir) => [named(dir), 'backlog', '.backlog'].filter(Boolean).map((name) => path.resolve(dir, name)));
  return places.find((dir) => isInside(root, dir) && hasTasks(dir)) || '';
};

// The .git folder that holds the project's branches, found from the project's folder upwards; its own `.git` when there is none yet
// (`git init` may come later).
const gitFolderOf = (repo, mainCheckoutOf) => {
  for (let dir = path.resolve(repo); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return path.join(mainCheckoutOf(dir) || dir, '.git');
    if (dir === path.dirname(dir)) return path.join(repo, '.git');
  }
};

module.exports = { realPath, isSameFolder, isRootOf, realTarget, realPlace, parseWorktreeList, ownCheckouts, gitTrouble, otherBacklog, gitFolderOf };
