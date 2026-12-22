// The checkouts the monitor reads tasks from: the project's own folder, always, and its linked git worktrees when git can name them.
// The project's folder never depends on git: a project without a repository, or one git refuses to read, still has its tasks on disk.
// No dependencies.
const fs = require('fs');
const path = require('path');

// The folder's one true path: links followed, and on a disk that ignores letter case, the case it was made with.
const realPath = (dir) => { try { return fs.realpathSync.native(dir); } catch { return path.resolve(dir); } };
const isInside = (folder, target) => target === folder || target.startsWith(folder.endsWith(path.sep) ? folder : `${folder}${path.sep}`);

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
  const linked = trees.filter((tree) => tree !== holder && path.dirname(tree.real) === home);
  return [{ path: repo, branch: holder ? holder.branch : '', head: holder ? holder.head : '', main: true, inside: '' }, ...linked.map(({ path: dir, branch, head }) => ({ path: dir, branch, head, inside }))];
};

// Why `git worktree list` gave nothing: '' when the folder is simply not in a repository (a normal way to work), else 'missing' (no
// git on this machine), 'owner' (git refuses a folder that belongs to another user) or 'failed'.
const gitTrouble = ({ ok, code, stderr }) => {
  if (ok) return '';
  if (code === 'ENOENT') return 'missing';
  if (/not a git repository/i.test(stderr)) return '';
  return /dubious ownership/i.test(stderr) ? 'owner' : 'failed';
};

// The first few KB of a regular file, '' when there is none: the project's own content, read at every state build.
const firstText = (file) => {
  let fd;
  try {
    if (!fs.statSync(file).isFile()) return '';
    fd = fs.openSync(file, 'r');
    const buffer = Buffer.alloc(4096);
    return buffer.toString('utf8', 0, fs.readSync(fd, buffer, 0, buffer.length, 0));
  } catch { return ''; } finally { if (fd !== undefined) fs.closeSync(fd); }
};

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

module.exports = { realPath, parseWorktreeList, ownCheckouts, gitTrouble, otherBacklog, gitFolderOf };
