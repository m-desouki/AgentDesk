// Which files of a project are read. They come with a repository somebody else may have written, and the server, the hooks and the
// commands read them again and again: a link to a device never ends, a named pipe never answers, a link can lead out of the project,
// and a huge file takes the memory. No dependencies.
//   readFolderFile   a file a backlog folder lists: a plain file, up to 1 MB, that is really in that folder
//   readSmallFile    a file another folder lists (test sources): the same without the folder, which may hold links on purpose
//   readHead         the first 4 KB of a plain file, when that is all it can need (.git, a backlog's settings)
//   readPlainFile    one known file (monitor.json, package.json): any size, and a link to a file elsewhere is the user's choice
const fs = require('fs');
const path = require('path');

const MAX_FILE_BYTES = 1024 * 1024;
// stat: of the file itself, links followed.
const isReadableFile = (stat) => stat.isFile() && stat.size <= MAX_FILE_BYTES;
// full: the file's real path; root: its folder's.
const isInFolder = (root, full) => path.dirname(full) === root;
// git on Windows checks files out with \r\n, and Windows editors put a mark (BOM) at the start: the same text without both.
const plainText = (text) => (text.startsWith('\uFEFF') ? text.slice(1) : text).replace(/\r\n/g, '\n');

// The text, or null when the file is not one to read. A file that is gone or not permitted throws, as fs does.
const readSmallFile = (file) => (isReadableFile(fs.statSync(file)) ? plainText(fs.readFileSync(file, 'utf8')) : null);
const readFolderFile = (dir, name) => (isInFolder(fs.realpathSync(dir), fs.realpathSync(path.join(dir, name))) ? readSmallFile(path.join(dir, name)) : null);
// The text, or an error for a pipe or a device. A folder keeps the error fs has for it (EISDIR).
// asWritten: the text byte for byte, mark and \r\n kept, for a caller that writes the file back in its owner's layout.
const readPlainFile = (file, { asWritten = false } = {}) => {
  const stat = fs.statSync(file);
  if (!stat.isFile() && !stat.isDirectory()) throw Object.assign(new Error('it is not a plain file'), { code: 'ENOTFILE' });
  const text = fs.readFileSync(file, 'utf8');
  return asWritten ? text : plainText(text);
};

const HEAD_BYTES = 4096;
const readHead = (file, bytes = HEAD_BYTES) => {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0)); // opening a pipe does not wait for its other end
  try {
    if (!fs.fstatSync(fd).isFile()) throw Object.assign(new Error('it is not a plain file'), { code: 'ENOTFILE' });
    const buffer = Buffer.alloc(bytes);
    return buffer.toString('utf8', 0, fs.readSync(fd, buffer, 0, bytes, 0));
  } finally { fs.closeSync(fd); }
};

module.exports = { MAX_FILE_BYTES, plainText, isReadableFile, isInFolder, readSmallFile, readFolderFile, readHead, readPlainFile };
