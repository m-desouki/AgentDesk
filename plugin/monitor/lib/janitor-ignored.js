// Of the ignored paths `git worktree remove` would delete (git names a whole ignored folder as one "dir/"), the ones that would really
// be lost: a path counts as kept only when the main checkout has, at the same path, the same bytes (a file) or the same link (a link,
// never followed), for every file under it (a folder). An agent's card pictures are saved in both (TASK-667). Anything that cannot be
// read, or that leads out of the worktree, or a folder with more than maxFiles files, counts as lost: the question is asked.
const fs = require('fs');
const path = require('path');

const MAX_FILES = 2000;
const CHUNK = 64 * 1024;

const sameBytes = (a, b, size) => {
  const fa = fs.openSync(a, 'r');
  try {
    const fb = fs.openSync(b, 'r');
    try {
      const ba = Buffer.alloc(CHUNK), bb = Buffer.alloc(CHUNK);
      for (let at = 0; at < size;) {
        const na = fs.readSync(fa, ba, 0, CHUNK, at), nb = fs.readSync(fb, bb, 0, CHUNK, at);
        if (na !== nb || na === 0 || !ba.subarray(0, na).equals(bb.subarray(0, nb))) return false;
        at += na;
      }
      return true;
    } finally { fs.closeSync(fb); }
  } finally { fs.closeSync(fa); }
};

// true when everything at `rel` in tree is in main as it is; budget.left counts the files looked at
const keptInMain = (tree, main, rel, budget) => {
  const mine = path.join(tree, rel), theirs = path.join(main, rel);
  const a = fs.lstatSync(mine), b = fs.lstatSync(theirs, { throwIfNoEntry: false });
  if (!b) return false;
  if (a.isSymbolicLink()) return b.isSymbolicLink() && fs.readlinkSync(mine) === fs.readlinkSync(theirs);
  if (a.isDirectory()) {
    if (!b.isDirectory()) return false;
    return fs.readdirSync(mine).every((name) => keptInMain(tree, main, path.join(rel, name), budget));
  }
  if (!a.isFile() || !b.isFile() || a.size !== b.size) return false;
  budget.left -= 1;
  if (budget.left < 0) return false;
  return sameBytes(mine, theirs, a.size);
};

const lostIgnored = (files, tree, main, { maxFiles = MAX_FILES } = {}) => (files || []).filter((file) => {
  const rel = path.normalize(String(file).replace(/\/+$/, ''));
  if (!rel || rel === '.' || path.isAbsolute(rel) || rel === '..' || rel.startsWith(`..${path.sep}`)) return true;
  try { return !keptInMain(tree, main, rel, { left: maxFiles }); } catch { return true; }
});

module.exports = { lostIgnored };
