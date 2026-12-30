// The project's name, for a line that Claude or a terminal reads: one plain phrase, whatever the config file says. \p{Cf}: the marks that
// are not seen but change what is, such as those that turn the direction of the text. No dependencies.
const plainName = (name) => String(name).replace(/[\p{Cc}"'`\\<>\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

// Text from a file a cloned repository can bring (a config's error, a log line, a path), for the inside of double quotes in what Claude
// reads: one line, no mark that is not seen, no double quote that would end the quotes early.
const quotable = (text) => String(text).replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\p{Cf}/gu, '').replace(/"/g, '\'');
// An id or a name that is one word: as it is, else `fallback`. A sentence is never one word.
const oneWord = (value, fallback = '') => (/^[\p{L}\p{N}_.:-]{1,40}$/u.test(String(value ?? '')) ? String(value) : fallback);

// Text as it is inside a regular expression: no character of it means anything there.
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Double quotes as the shell reads them: nothing inside runs or ends the quotes when the text is pasted, a last backslash included.
const escaped = (text) => `"${text.replace(/[\\"$`]/g, '\\$&')}"`;
// An interactive bash or zsh reads `!` as its history also inside double quotes, and a backslash before it would stay in the text: each one
// goes between single quotes. Not on Windows, whose shells know no such thing.
const inDoubleQuotes = (text, platform = process.platform) => (platform === 'win32' ? escaped(text) : text.split('!').map(escaped).join("'!'"));

// The two forms in which a command prints such text. inQuotes: on one line, in quotes, cut to max characters before the backslashes go in,
// so that no cut splits one from what it protects. named: a name, an id, a branch
// or a short path as it is while it has no space in it and is not long, else in quotes too.
const cutTo = (text, max) => { const chars = [...text]; return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : text; };
// inQuotes is what is read, not run: it keeps `!` as it is.
const inQuotes = (text, max = 200) => escaped(cutTo(quotable(text ?? '').trim(), max));
const named = (value, max = 64) => { const text = String(value ?? ''); return text.length <= max && /^[\p{L}\p{N}_.:/@+-]+$/u.test(text) ? text : inQuotes(text, max); };

module.exports = { escapeRegExp, plainName, quotable, oneWord, cutTo, inDoubleQuotes, inQuotes, named };
