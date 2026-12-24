// Preload for a test: `ps` fails the way it does inside a command sandbox (spawn EPERM); every other program runs.
const childProcess = require('child_process');
const { execFile, execFileSync } = childProcess;
const refuse = () => { const error = new Error('spawn ps EPERM'); error.code = 'EPERM'; throw error; };
childProcess.execFileSync = (file, ...rest) => {
  if (file === 'ps') refuse();
  return execFileSync(file, ...rest);
};
childProcess.execFile = (file, ...rest) => (file === 'ps' ? refuse() : execFile(file, ...rest));
