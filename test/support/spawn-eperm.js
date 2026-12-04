// Preload for a test: every execFile fails the way it does inside a sandbox (spawn EPERM, thrown at once).
const childProcess = require('child_process');
childProcess.execFile = () => { const error = new Error('spawn EPERM'); error.code = 'EPERM'; throw error; };
