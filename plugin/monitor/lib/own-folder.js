// Before files of a listed folder are deleted, renamed or compressed: is the folder really the monitor's own? The state folder comes with a
// repository somebody else may have written, and a link in its place, or in the place of a folder above it, can stay inside the project and
// lead to its sources or to .git. Whoever deletes also takes only names of its own format, and judges a file by lstat. No dependencies.
const fs = require('fs');
const path = require('path');

// root: the project's root, itself perhaps behind a link that is the user's own. A state folder outside it is the user's choice too
// (AGENTDESK_CONFIG): then the state folder is what the path is checked from.
const isOwnFolder = (dir, { stateDir, root = stateDir }) => {
  const from = dir.startsWith(`${root}${path.sep}`) ? root : stateDir;
  try { return fs.lstatSync(dir).isDirectory() && fs.realpathSync(dir) === path.join(fs.realpathSync(from), path.relative(from, dir)); }
  catch { return false; }
};
// The plain files (or, with `folders`, the folders) of such a folder whose name fits and that are older than olderThanMs: [{ name, file }]. None when the folder is not ours.
const oldFilesIn = (dir, where, { fits, olderThanMs, now = Date.now(), folders = false }) => {
  if (!isOwnFolder(dir, where)) return [];
  return fs.readdirSync(dir).filter((name) => fits.test(name)).map((name) => ({ name, file: path.join(dir, name) })).filter(({ file }) => {
    try { const stat = fs.lstatSync(file); return (folders ? stat.isDirectory() : stat.isFile()) && now - stat.mtimeMs > olderThanMs; } catch { return false; } // gone meanwhile
  });
};

module.exports = { isOwnFolder, oldFilesIn };
