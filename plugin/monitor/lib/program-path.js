// Which program is started for `git` and `backlog`. On macOS and Linux the name is enough. Windows needs more:
// - Node 20 looks for a bare name in the folder the program is started in first. That folder is a project somebody else may have written, and
//   a git.exe planted there would run. So a program is started by its full path, and only a full path in PATH counts.
// - npm installs `backlog` as backlog.cmd, which node does not start without a shell, and in a shell the words of a card would be read as
//   commands. So the .cmd is read, and the script it names is run with this node.
// No dependencies beyond the file reader: a hook loads this.
const fs = require('fs');
const path = require('path');
const { readSmallFile } = require('./project-file');

const isWindows = () => process.platform === 'win32';
const isFile = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } };
const foldersOf = (env) => String(env.PATH || env.Path || '').split(path.delimiter).map((dir) => dir.replace(/^"|"$/g, '')).filter((dir) => path.isAbsolute(dir));
const NOT_THERE = path.join(__dirname, 'not-installed'); // no such folder: a start from it fails with ENOENT, as a missing program does

const found = new Map(); // `git` is started again and again
const programPath = (name, env = process.env) => {
  if (!isWindows()) return name;
  const key = `${name}\n${env.PATH || env.Path || ''}`;
  if (!found.has(key)) {
    const file = foldersOf(env).map((dir) => path.join(dir, `${name}.exe`)).find(isFile);
    if (!file) return path.join(NOT_THERE, `${name}.exe`);
    found.set(key, file);
  }
  return found.get(key);
};

// The script a .cmd of npm runs: "%~dp0\node_modules\backlog.md\cli.js" or "%dp0%\…", dp0 being the folder of the .cmd.
const SCRIPT_IN_CMD = /"%(?:~dp0|dp0%)[\\/]?([^"%\r\n]+\.[cm]?js)"/i;
const scriptOf = (cmd) => {
  let named;
  try { named = SCRIPT_IN_CMD.exec(readSmallFile(cmd) || ''); } catch { return ''; }
  const steps = named ? named[1].split(/[\\/]/) : [];
  if (!steps.length || steps.includes('..')) return ''; // a script outside the folder of the .cmd is not npm's
  const script = path.join(path.dirname(cmd), ...steps);
  return isFile(script) ? script : '';
};

// { program, args }: what execFile gets to run `backlog <args>`. The first folder of PATH that has one decides, as in a terminal.
const backlogCommand = (args, env = process.env) => {
  if (!isWindows()) return { program: 'backlog', args };
  for (const dir of foldersOf(env)) {
    const exe = path.join(dir, 'backlog.exe');
    if (isFile(exe)) return { program: exe, args };
    const script = scriptOf(path.join(dir, 'backlog.cmd'));
    if (script) return { program: process.execPath, args: [script, ...args] };
  }
  return { program: path.join(NOT_THERE, 'backlog.exe'), args };
};

// What to do about a `backlog` that is not found, after the sentence that says so. An app on Windows keeps the PATH it was started with.
const backlogHint = () => (isWindows() ? '. To install it, open PowerShell from the Start menu (not inside Claude), run `npm install -g backlog.md`, then close Claude and open it again' : '');

module.exports = { programPath, backlogCommand, backlogHint };
