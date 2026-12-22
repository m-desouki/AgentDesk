// A file the system will not let a command use (the command sandbox, its permissions, a full disk): said in one line instead of
// a stack trace. No dependencies.
const FILE_CODES = new Set(['EPERM', 'EACCES', 'EROFS', 'ENOSPC', 'EDQUOT', 'EISDIR', 'ENOTDIR', 'EEXIST']);
const isFileError = (error) => Boolean(error && error.path && FILE_CODES.has(error.code));
const fileErrorText = (error) => `${error.path} could not be used (${error.code}). If the command sandbox blocked it, ask the user to approve running this command outside the sandbox.`;

module.exports = { isFileError, fileErrorText };
