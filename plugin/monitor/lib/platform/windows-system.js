// Where the programs of Windows itself are, and what they are given. All that the plugin starts there comes from here: PowerShell and netstat
// (windows.js), whoami and icacls (windows-files.js). The hooks load this.
const nodePath = require('path');
const path = nodePath.win32;
const { saysName } = require('../project-env');

// A project's settings can put SystemRoot into the session, and a program planted there would be started: only a folder \Windows at the top of
// a drive counts, and not even that when the settings of the project, or of a folder above it, name the variable.
const USUAL_ROOT = 'C:\\Windows';
const foldersFrom = (dir) => { const found = []; for (let at = dir; at && !found.includes(at); at = nodePath.dirname(at)) found.push(at); return found; };
const systemRoot = (env = process.env, projects = [env.CLAUDE_PROJECT_DIR, process.cwd()]) => {
  const named = String(env.SystemRoot || env.SYSTEMROOT || '');
  return /^[A-Za-z]:\\Windows$/i.test(named) && !saysName([...new Set(projects.flatMap(foldersFrom))], 'SYSTEMROOT') ? named : USUAL_ROOT;
};
const ROOT = systemRoot();
const SYSTEM = path.join(ROOT, 'System32');

// PowerShell 7 leaves its own PSModulePath to the programs under it, and with that one 5.1 loads modules that are not its own.
// The variables of .NET that name a library to load go too, and the system folder is the one found above.
const NOT_PASSED = /^(?:psmodulepath|systemroot|windir|cor_.*|complus_.*)$/i;
const cleanEnv = (env = process.env) => ({ ...Object.fromEntries(Object.entries(env).filter(([name]) => !NOT_PASSED.test(name))), SystemRoot: ROOT, windir: ROOT });

module.exports = { SYSTEM, cleanEnv, systemRoot }; // systemRoot: for the tests
