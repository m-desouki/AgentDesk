// Is a file the main session just edited project work that belongs to an agent? Only subagents are recorded on the monitor, so
// hooks/session-guard.js reminds a coordinator that edits project files itself. Paths only: the file is never read.
const fs = require('fs');
const path = require('path');
const { mainCheckoutOf } = require('./config');
// the names as the disk spells them, also for a file that is not there yet: compared as text below
const { realPlace: real } = require('./checkouts');
const files = require('./platform/files');

const EDIT_TOOLS = ['Edit', 'Write', 'NotebookEdit'];

// The monitor's own folders beside its state: all of `.monitor`, or only `share` when the state folder was moved somewhere else.
const besideState = (stateDir) => { const parent = path.dirname(stateDir); return path.basename(parent) === '.monitor' ? parent : path.join(parent, 'share'); };

const isInside = (folder, target) => files.key(target) === files.key(folder) || files.key(target).startsWith(`${files.key(folder)}${path.sep}`);

// A file in a linked worktree counts as the same file of the main checkout, wherever the worktree is.
const inMainCheckout = (file) => {
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const main = mainCheckoutOf(dir);
    if (main) return path.join(real(main), path.relative(dir, file));
  }
  return file;
};

// The file's path from the project root, or '' when it gets no dispatch reminder: another place, the backlog, the monitor's own
// folders, .claude or a CLAUDE.md. That does not open them to the coordinator: coordinator-role.js refuses its edits there too.
const directEditOf = (config, event) => {
  if (!EDIT_TOOLS.includes(event.tool_name)) return '';
  const input = event.tool_input || {};
  const named = input.file_path || input.notebook_path;
  if (typeof named !== 'string' || !named) return '';
  const root = real(config.root);
  const file = inMainCheckout(real(path.resolve(event.cwd || config.root, named)));
  if (!isInside(root, file) || files.key(path.basename(file)) === files.key('CLAUDE.md')) return '';
  const inProject = path.relative(root, file);
  const own = [config.backlogDir, config.stateDir, config.archiveDir, besideState(config.stateDir), path.join(config.root, '.claude')];
  return own.some((folder) => isInside(folder, path.join(config.root, inProject))) ? '' : inProject;
};

module.exports = { EDIT_TOOLS, directEditOf };
