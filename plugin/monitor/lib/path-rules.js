// Where a path leads, and what a project's own config may point at. One source for loadConfig (lib/config.js) and for the git guard:
// `guard install` writes this file's text into the hook, so it may require nothing but what node itself brings.
const fs = require('fs');
const path = require('path');

// Where a path really leads once every symlink on the way is followed, for a path that may not exist yet (its missing tail is
// kept as written). A dangling link counts as the place it names: writing to it would create that place. Walked one step at a
// time like the system does, because "link/.." is the parent of the link's target, not the folder that holds the link.
const MAX_LINKS = 40;
const realTarget = (target) => {
  try { return fs.realpathSync(target); } catch { /* missing, dangling or a loop: walked below */ }
  const steps = (text) => text.split(path.sep).filter((step) => step && step !== '.');
  // the root is where the walk starts, never one of its steps: on Windows it holds the drive ("C:\"), which would be walked twice
  const below = (text) => steps(text.slice(path.parse(text).root.length));
  let real = path.parse(target).root;
  let links = 0;
  const todo = below(target);
  while (todo.length) {
    const step = todo.shift();
    if (step === '..') { real = path.dirname(real); continue; }
    const at = path.join(real, step);
    let link = null;
    try { link = fs.readlinkSync(at); } catch { /* not a link */ }
    if (link === null) { real = at; continue; }
    links += 1;
    if (links > MAX_LINKS) return path.parse(target).root; // a loop leads nowhere: never inside
    if (path.isAbsolute(link)) real = path.parse(link).root;
    todo.unshift(...below(link));
  }
  return real;
};

const isInside = (folder, target) => target === folder || target.startsWith(folder.endsWith(path.sep) ? folder : `${folder}${path.sep}`);

const leadsOutside = (root, target) => !isInside(realTarget(root), realTarget(target));

// Why a project's own config may not point at `target`, or '' when it may. A file named by AGENTDESK_CONFIG is not held to this.
const confinedProblem = (root, field, target) => {
  if (!isInside(root, target)) return `"${field}" points outside the project root (${target}); that is only allowed in a file named by AGENTDESK_CONFIG`;
  // the written path can be inside while a symlink on the way (one a cloned repository brought along) leads out
  if (leadsOutside(root, target)) return `"${field}" (${target}) leads outside the project root through a symlink; that is only allowed in a file named by AGENTDESK_CONFIG`;
  return '';
};
const ROOT_ONLY_EXPLICIT = '"root" is only allowed in a file named by AGENTDESK_CONFIG; a project config\'s root is its own folder';

module.exports = { realTarget, isInside, leadsOutside, confinedProblem, ROOT_ONLY_EXPLICIT };
