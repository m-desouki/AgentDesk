// A file the system will not let a command use (the command sandbox, its permissions, a full disk): said in one line instead of
// a stack trace. No dependencies.
const FILE_CODES = new Set(['EPERM', 'EACCES', 'EROFS', 'ENOSPC', 'EDQUOT', 'EISDIR', 'ENOTDIR', 'EEXIST']);
const isFileError = (error) => Boolean(error && error.path && FILE_CODES.has(error.code));
// staysInside: for a command that is approved ahead (`status`), whose output never asks Claude to leave the sandbox.
const fileErrorText = (error, { staysInside = false } = {}) => `${error.path} could not be used (${error.code}).${staysInside ? '' : ' If the command sandbox blocked it, run this command outside the sandbox, and tell the user which command and why.'}`;

module.exports = { isFileError, fileErrorText };
