// Paths and private files, which Windows treats differently. The same questions on every system; the others keep the calls they always had.
module.exports = process.platform === 'win32' ? require('./windows-files') : require('./posix-files');
