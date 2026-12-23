// A file the system will not let a command use (the command sandbox, its permissions, a full disk): said in one line instead of
// a stack trace.
const { shownPath } = require('./cli-command');
const { inQuotes } = require('./plain-name');
const FILE_CODES = new Set(['EPERM', 'EACCES', 'EROFS', 'ENOSPC', 'EDQUOT', 'EISDIR', 'ENOTDIR', 'EEXIST']);
const isFileError = (error) => Boolean(error && error.path && FILE_CODES.has(error.code));
// staysInside: for a command that is approved ahead (`status`), whose output never asks Claude to leave the sandbox.
const fileErrorText = (error, { staysInside = false } = {}) => `${shownPath(error.path)} could not be used (${error.code}).${staysInside ? '' : ' If the command sandbox blocked it, run this command outside the sandbox, and tell the user which command and why.'}`;
// Any other error of the system or of Node (a name that is too long, say): its message holds the path as the config wrote it. An error of the
// plugin's own code has no code and keeps its stack trace.
const isSystemError = (error) => Boolean(error && typeof error.code === 'string' && (error.syscall || error.code.startsWith('ERR_')));
const systemErrorText = (error) => inQuotes(error.message, 500);

module.exports = { isFileError, fileErrorText, isSystemError, systemErrorText };
