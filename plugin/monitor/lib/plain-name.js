// The project's name, for a line that Claude or a terminal reads: one plain phrase, whatever the config file says. \p{Cf}: the marks that
// are not seen but change what is, such as those that turn the direction of the text. No dependencies.
const plainName = (name) => String(name).replace(/[\u0000-\u001f\u007f"'`\\<>\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

// Text from a file a cloned repository can bring (a config's error, a log line, a path), for the inside of double quotes in what Claude
// reads: one line, no mark that is not seen, no double quote that would end the quotes early.
const quotable = (text) => String(text).replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\p{Cf}/gu, '').replace(/"/g, '\'');
// An id or a name that is one word: as it is, else `fallback`. A sentence is never one word.
const oneWord = (value, fallback = '') => (/^[\p{L}\p{N}_.:-]{1,40}$/u.test(String(value ?? '')) ? String(value) : fallback);

module.exports = { plainName, quotable, oneWord };
