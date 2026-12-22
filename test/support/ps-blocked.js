// Preload for a test: `ps` fails the way it does inside a command sandbox (spawn EPERM); every other program runs.
const childProcess = require('child_process');
const { execFileSync } = childProcess;
childProcess.execFileSync = (file, ...rest) => {
  if (file === 'ps') { const error = new Error('spawnSync ps EPERM'); error.code = 'EPERM'; throw error; }
  return execFileSync(file, ...rest);
};
