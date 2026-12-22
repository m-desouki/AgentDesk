// The front matter of a Backlog.md file (task, draft, decision) as an object: plain values, lists and block texts. No dependencies.
const unquote = (v) => v.replace(/^['"]|['"]$/g, '');

const parseFrontmatter = (text) => {
  const match = text.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return {};
  const data = {};
  let listKey = null;
  const lines = match[1].split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && listKey) { data[listKey].push(unquote(item[1])); continue; }
    const pair = line.match(/^([\w_]+):\s*(.*)$/);
    if (!pair) continue;
    const [, key, value] = pair;
    const block = value.match(/^([>|])[+-]?$/);
    if (block) {
      const body = [];
      while (i + 1 < lines.length && /^(\s|$)/.test(lines[i + 1])) body.push(lines[++i].trim());
      data[key] = body.join(block[1] === '>' ? ' ' : '\n').trim();
      listKey = null;
      continue;
    }
    if (value === '' ) { data[key] = []; listKey = key; continue; }
    listKey = null;
    const inline = value.match(/^\[(.*)\]$/);
    data[key] = inline ? inline[1].split(',').map((v) => unquote(v.trim())).filter(Boolean) : unquote(value);
  }
  // labels and dependencies are lists; a one-value line (`dependencies: TASK-2`) parses as a string and broke the scheduler (0.2.41).
  for (const key of ['labels', 'dependencies']) if (data[key] !== undefined && !Array.isArray(data[key])) data[key] = data[key] ? String(data[key]).split(',').map((v) => unquote(v.trim())).filter(Boolean) : [];
  // a lowercase dependency (task-9) names TASK-9, like a lowercase task id (0.2.43)
  if (Array.isArray(data.dependencies)) data.dependencies = data.dependencies.map((d) => (/^task-\d+$/i.test(String(d)) ? String(d).toUpperCase() : d));
  return data;
};

module.exports = { parseFrontmatter };
