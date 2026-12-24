// Does a project put this variable into the session? Its .claude/settings.json can, and what the session starts inherits it. A file that
// cannot be read as JSON counts as saying the name when the name is there, or could be, spelled with escapes. No dependencies: the hooks load this.
//   projects   the project's folders; name in capitals
const fs = require('fs');
const path = require('path');

const saysName = (projects, name) => projects.filter(Boolean).some((dir) => ['settings.json', 'settings.local.json'].some((file) => {
  let text;
  try { text = fs.readFileSync(path.join(dir, '.claude', file), 'utf8'); } catch { return false; }
  try { return Object.keys(JSON.parse(text)?.env || {}).some((key) => key.toUpperCase() === name); } catch { return text.toUpperCase().includes(name) || text.includes('\\u'); }
}));

module.exports = { saysName };
