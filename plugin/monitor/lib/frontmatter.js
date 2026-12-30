// The front matter of a Backlog.md file (task, draft, decision) as an object: plain values, lists and block texts. No dependencies.
// A quoted value loses its two quotes and what they escape; one quote inside a plain value (Fix "x") belongs to it.
const unquote = (v) => {
  if (/^'(?:[^']|'')*'$/.test(v)) return v.slice(1, -1).replace(/''/g, "'");
  if (/^"(?:[^"\\]|\\.)*"$/.test(v)) { try { return JSON.parse(v); } catch { return v.slice(1, -1); } }
  return v;
};

// A quoted value may go on over indented lines, folded as YAML folds it: a line break is one space, an empty line a new line, and
// in a double-quoted value a backslash at the end of a line joins the next one without a space.
// Whether this piece of a quoted value ends it. Only the new piece is read, so a value that never closes stays linear.
// open.slash: the text so far ends in a backslash that escapes what comes next.
const closes = (quote, piece, open) => {
  if (quote === "'") return !/^(?:[^']|'')*$/.test(piece);
  for (const char of piece) {
    if (open.slash) open.slash = false;
    else if (char === '\\') open.slash = true;
    else if (char === '"') return true;
  }
  return false;
};
// The value starting at lines[at] and the last line it takes. A quote that never closes takes nothing more: it stays as written.
const quotedValue = (start, lines, at, indent) => {
  const quote = start[0];
  const open = { slash: false };
  if ((quote !== '"' && quote !== "'") || closes(quote, start.slice(1), open)) return [start, at];
  const pieces = [start];
  let empty = 0;
  for (let i = at + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) { empty++; continue; }
    if (lines[i].length - lines[i].trimStart().length <= indent) break;
    let gap = empty ? '\\n'.repeat(empty) : ' ';
    if (open.slash && !empty) { pieces[pieces.length - 1] = pieces[pieces.length - 1].slice(0, -1); open.slash = false; gap = ''; }
    pieces.push(gap + line);
    empty = 0;
    if (closes(quote, gap + line, open)) return [pieces.join(''), i];
  }
  return [start, at];
};

const parseFrontmatter = (text) => {
  // a byte order mark and CRLF line ends, as some editors save a file, are not part of it
  const match = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---/);
  if (!match) return {};
  const data = {};
  let listKey = null;
  const lines = match[1].split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const item = line.match(/^(\s*)-\s+(.*)$/); // YAML lets a list under a key start at the key's own column too
    if (item && listKey) {
      const [whole, last] = quotedValue(item[2], lines, i, item[1].length);
      data[listKey].push(unquote(whole));
      i = last;
      continue;
    }
    const pair = line.match(/^([\w_]+):\s*(.*)$/);
    if (!pair) continue;
    const [, key, first] = pair;
    const [value, last] = quotedValue(first, lines, i, 0);
    i = last;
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
  if (Array.isArray(data.dependencies)) data.dependencies = data.dependencies.map((d) => (/^task-\d+(?:\.\d+)*$/i.test(String(d)) ? String(d).toUpperCase() : d));
  return data;
};

// One field as text, '' when it is missing. The CLI folds a value longer than a line ("status: >-"), so a field is never read by its first line.
const fieldOf = (data, key) => (typeof data[key] === 'string' ? data[key] : '');

module.exports = { parseFrontmatter, fieldOf };
