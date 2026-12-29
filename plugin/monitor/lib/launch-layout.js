// Puts one entry into the "configurations" list of a launch.json text, or changes the url and port of one that is there, and leaves the
// rest of the text as its owner wrote it (a file git tracks then shows only the entry as changed). Pure: no I/O. No dependencies.

// The strings and brackets of a valid JSON text, with where each begins and ends.
const TOKEN = /"(?:\\.|[^"\\])*"|[{}[\]]/g;

// The "configurations" list at the top of the text: { open, close, items: [{ from, to }] }, or null.
const listOf = (text) => {
  let depth = 0;
  let list = null;
  let from = 0;
  let last = '';
  for (const { 0: token, index } of text.matchAll(TOKEN)) {
    if (token === '{' || token === '[') {
      if (!list && depth === 1 && token === '[' && last === 'configurations') list = { open: index, close: -1, items: [], depth };
      else if (list && depth === list.depth + 1 && token === '{') from = index;
      depth++;
      last = '';
    } else if (token === '}' || token === ']') {
      depth--;
      if (list && depth === list.depth) return { ...list, close: index };
      if (list && depth === list.depth + 1) list.items.push({ from, to: index + 1 });
    } else {
      // a key is a string followed by a colon
      last = /^\s*:/.test(text.slice(index + token.length)) ? token.slice(1, -1) : '';
    }
  }
  return null;
};

// One entry written like `sample` (an entry of the file), or over lines when there is none. indent: of the line it begins on.
const written = (entry, sample, { indent, unit, eol }) => {
  if (sample && !sample.includes('\n')) {
    const colon = /":[ \t]/.test(sample) ? ': ' : ':';
    const comma = /,[ \t]"/.test(sample) ? ', ' : ',';
    const pad = /^\{[ \t]/.test(sample) ? ' ' : '';
    return `{${pad}${Object.entries(entry).map(([key, value]) => `${JSON.stringify(key)}${colon}${JSON.stringify(value)}`).join(comma)}${pad}}`;
  }
  return JSON.stringify(entry, null, unit).replace(/\n/g, `${eol}${indent}`);
};

// The white space at the start of the line that holds position `at`.
const indentOf = (text, at) => /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', at) + 1))[0];

// at: the index of the entry to change, or -1 to add it. '' when the text has no list to put it in.
const withEntry = (text, { at, entry }) => {
  const list = listOf(text);
  if (!list) return '';
  if (at >= 0) {
    const item = list.items[at];
    if (!item) return '';
    const own = text.slice(item.from, item.to)
      .replace(/("url"\s*:\s*)"(?:\\.|[^"\\])*"/, (_, key) => `${key}${JSON.stringify(entry.url)}`)
      .replace(/("port"\s*:\s*)\d+/, (_, key) => `${key}${entry.port}`);
    return `${text.slice(0, item.from)}${own}${text.slice(item.to)}`;
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const unit = /\n([ \t]+)\S/.exec(text)?.[1] || '  ';
  const last = list.items[list.items.length - 1];
  if (last) {
    const lead = /\s*$/.exec(text.slice(0, last.from))[0]; // what stands before the last entry stands before the new one
    const own = written(entry, text.slice(last.from, last.to), { indent: indentOf(text, last.from), unit, eol });
    return `${text.slice(0, last.to)},${lead}${own}${text.slice(last.to)}`;
  }
  if (!text.includes('\n')) return `${text.slice(0, list.open + 1)}${written(entry, JSON.stringify(entry), { indent: '', unit, eol })}${text.slice(list.close)}`;
  const outer = indentOf(text, list.open);
  const own = written(entry, '', { indent: `${outer}${unit}`, unit, eol });
  return `${text.slice(0, list.open + 1)}${eol}${outer}${unit}${own}${eol}${outer}${text.slice(list.close)}`;
};

module.exports = { withEntry };
