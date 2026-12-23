// Which files of a project are read. They come with a repository somebody else may have written, and the server, the hooks and the
// commands read them again and again: a link to a device never ends, a named pipe never answers, a link can lead out of the project,
// and a huge file takes the memory. No dependencies.
//   readFolderFile   a file a backlog folder lists: a plain file, up to 1 MB, that is really in that folder
//   readSmallFile    a file another folder lists (test sources): the same without the folder, which may hold links on purpose
//   readPlainFile    one known file (.git, monitor.json, package.json): any size, and a link to a file elsewhere is the user's choice
const fs = require('fs');
const path = require('path');

const MAX_FILE_BYTES = 1024 * 1024;
// stat: of the file itself, links followed.
const isReadableFile = (stat) => stat.isFile() && stat.size <= MAX_FILE_BYTES;
// full: the file's real path; root: its folder's.
const isInFolder = (root, full) => path.dirname(full) === root;

// The text, or null when the file is not one to read. A file that is gone or not permitted throws, as fs does.
const readSmallFile = (file) => (isReadableFile(fs.statSync(file)) ? fs.readFileSync(file, 'utf8') : null);
const readFolderFile = (dir, name) => (isInFolder(fs.realpathSync(dir), fs.realpathSync(path.join(dir, name))) ? readSmallFile(path.join(dir, name)) : null);
// The text, or an error for a pipe or a device. A folder keeps the error fs has for it (EISDIR).
const readPlainFile = (file) => {
  const stat = fs.statSync(file);
  if (!stat.isFile() && !stat.isDirectory()) throw Object.assign(new Error('it is not a plain file'), { code: 'ENOTFILE' });
  return fs.readFileSync(file, 'utf8');
};

module.exports = { MAX_FILE_BYTES, isReadableFile, isInFolder, readSmallFile, readFolderFile, readPlainFile };
