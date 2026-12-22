// Masks values that look like secrets in text the monitor stores or prints (command lines in the janitor log, an agent's
// last message, notes and feed lines). Best effort by pattern; it never guarantees that a secret cannot appear. No dependencies.
// Every pattern here takes time in proportion to the length of the text, also on one unbroken run of a million characters. So a
// long name is read once as a whole word, which holds one of these words anywhere: a lookahead never goes back into what it
// matched, and \2 is that whole word.
const SECRET_WORD = '(?:token|secret|passwd|password|api[-_]?key|access[-_]?key|private[-_]?key|credential)';
const LONG_NAME = `(?<![\\w-])(?=[\\w-]*${SECRET_WORD})(?=([\\w-]+))\\2`;
const SHORT_NAME = '(?:--?|\\b)(?:authorization|auth|key|pwd)';
const NAMED_VALUE = new RegExp(`(${LONG_NAME}|${SHORT_NAME})(\\s*[=:]\\s*|\\s+)("[^"]*"|'[^']*'|[^\\s"'&]+)`, 'gi');
const BEARER = /\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const URL_PASSWORD = /([a-z0-9+.-]:\/\/[^\s/:@]+):[^\s/@]+@/gi; // the last character of the scheme is enough
// (0.2.42) Tokens that are secrets by their shape alone, with no name before them: Anthropic keys, GitHub tokens, AWS access
// key ids. The prefix stays, so a reader still sees what kind of value was there.
const BARE_TOKENS = [
  /\b(sk-ant-)[A-Za-z0-9_-]{8,}/g,
  /\b(gh[pousr]_)[A-Za-z0-9]{16,}/g,
  /\b(github_pat_)[A-Za-z0-9_]{16,}/g,
  /\b((?:AKIA|ASIA))[0-9A-Z]{16}\b/g,
];
// curl -u user:pass / --user user:pass (the user name stays)
const USER_PASSWORD = /((?:^|\s)(?:-u|--user)(?:\s+|=))(?!\d+:\d+\b)(["']?)([^\s:"']+):[^\s"']+\2/g; // not `-u 1000:1000` (uid:gid)
const MASK = '***';
// In prose (notes, feed lines) "auth: fixed the redirect" or "key: the cache" is a heading, not a secret: these short names
// only count with = there.
const PROSE_HEADINGS = /^(auth|key|authorization)$/i;
// After "name: " in prose, only a value shaped like a secret is masked: "tokens: 1200 used" and "secret: the plan" stay readable.
const looksSecret = (value) => /^["']/.test(value) || (value.length >= 8 && /\d/.test(value) && /[A-Za-z]/.test(value));

// `key=value`, `--token value`, `Authorization: Bearer x`, `scheme://user:pass@host`, `-u user:pass`, and the bare tokens above.
// A bare word after a name is only masked when the name is a flag or is followed by = or : (so "the key idea" stays readable).
// prose: text people wrote (a note, a feed line), where a short name followed by ": " is not taken for a secret.
const redact = (text, { prose = false } = {}) => BARE_TOKENS.reduce((out, pattern) => out.replace(pattern, `$1${MASK}`), String(text ?? ''))
  .replace(USER_PASSWORD, `$1$2$3:${MASK}$2`)
  .replace(URL_PASSWORD, `$1:${MASK}@`)
  .replace(BEARER, `$1 ${MASK}`)
  .replace(NAMED_VALUE, (match, name, _word, separator, value) => {
    if (value === MASK || /^(bearer|basic)$/i.test(value) || value.endsWith(MASK)) return match;
    const isFlag = name.startsWith('-');
    if (!isFlag && !/[=:]/.test(separator)) return match;
    if (prose && !isFlag && !separator.includes('=') && (PROSE_HEADINGS.test(name) || (!/pass|pwd/i.test(name) && !looksSecret(value)))) return match; // a password is masked whatever it looks like
    return `${name}${separator}${MASK}`;
  });

module.exports = { redact };
