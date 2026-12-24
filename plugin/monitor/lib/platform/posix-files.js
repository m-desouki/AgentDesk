// macOS and Linux: one plain call of fs each, or nothing to do. What each one is for: windows-files.js. No dependencies.
const fs = require('fs');

const { O_NOFOLLOW = 0 } = fs.constants;

module.exports = {
  isWindows: false,
  key: (target) => target,
  leavesComputer: () => false,
  linkTarget: (_link, text) => text,
  isLinkEntry: (entry) => entry.isSymbolicLink(),
  isBusy: () => false,
  open: (file, flags, mode) => fs.openSync(file, flags, mode),
  openNoFollow: (file, flags, mode) => fs.openSync(file, flags | O_NOFOLLOW, mode),
  replace: (from, to) => fs.renameSync(from, to),
  remove: (file) => fs.unlinkSync(file),
};
