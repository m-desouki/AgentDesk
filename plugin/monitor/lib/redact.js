// Masks values that look like secrets in text the monitor stores or prints (command lines in the janitor log, an agent's
// last message, notes and feed lines). Best effort by pattern; it never guarantees that a secret cannot appear. No dependencies.
// Every pattern here takes time in proportion to the length of the text, also on one unbroken run of a million characters. So a
// long name is read once as a whole word, which holds one of these words anywhere: a lookahead never goes back into what it
// matched, and \2 is that whole word.
const SECRET_WORD = '(?:token|secret|passwd|password|api[-_]?key|access[-_]?key|private[-_]?key|credential)';
const LONG_NAME = `(?<![\\w-])(?=[\\w-]*${SECRET_WORD})(?=([\\w-]+))\\2`;
const SHORT_NAME = '(?:--?|\\b)(?:authorization|auth|key|pwd)';
// (TASK-669) A name written as JSON ("password":"…", 'api_key': '…'): the quote that closes the name may stand before : or =, and it
// stays with the separator. A quoted value may hold an escaped quote (\"): it is read as runs with no backslash, joined by escaped
// characters, so each character has one way to be read; when that form finds no closing quote, the plain one is tried once.
const QUOTED_VALUE = (q) => `${q}[^${q}\\\\]*(?:\\\\.[^${q}\\\\]*)*${q}|${q}[^${q}]*${q}`;
// JSON inside a quoted shell argument (curl -d "{\"password\":\"x\"}"): every quote is \" and every backslash \\. The value ends at
// the first \" that is not itself escaped in the inner JSON (\\\" is a quote inside the value). Each step reads one fixed shape.
const ESCAPED_VALUE = String.raw`\\"(?:[^"\\]|\\\\(?:\\\\|\\"|[^"\\])|\\[^"\\])*\\"`;
// After a quoted name a bare value is JSON (4096, null, true): it ends at , } or ] so the rest of the object stays as it was. A list or
// an object ([1,2], {"a":1}) is not taken for the value.
const JSON_SEPARATOR = String.raw`\\?["']\s*[=:]\s*`;
const JSON_QUOTED_VALUE = `${ESCAPED_VALUE}|${QUOTED_VALUE('"')}|${QUOTED_VALUE("'")}`;
const JSON_VALUE = `${JSON_QUOTED_VALUE}|(?![[{]|\\\\")[^\\s"'&,}\\]]+`;
const PLAIN_VALUE = `${ESCAPED_VALUE}|${QUOTED_VALUE('"')}|${QUOTED_VALUE("'")}|[^\\s"'&]+`;
const namedValue = (jsonValue, jsonSeparator = JSON_SEPARATOR) => new RegExp(`(${LONG_NAME}|${SHORT_NAME})(?:(${jsonSeparator})(${jsonValue})|(\\s*[=:]\\s*|\\s+)(${PLAIN_VALUE}))`, 'gi');
const NAMED_VALUE = namedValue(JSON_VALUE);
// In prose a quoted name only takes a quoted value, which is always masked: a bare one ("token": 1200 used) is left to be read on, so a
// name in it (password=…) is still found, as it was before names could be quoted.
const NAMED_VALUE_PROSE = namedValue(JSON_QUOTED_VALUE);
// A quoted value left readable in prose is read once more for names in it, by the plain form only (its JSON part never matches).
const NAMED_VALUE_PLAIN = namedValue('(?!)', '(?!)');
const BEARER = /\b(bearer|basic)\s+([A-Za-z0-9._~+/=-]{8,})/gi;
const PLAIN_WORD = /^[A-Za-z][a-z]+$/;
// The password ends at the last @ before the host (https://bob:p@ss@host): a run to the next / ? # space, quote, < > ( ) [ ] { } , ; | &
// backslash or backtick (where a URL in JSON, a list, markdown or a command ends: "author":"a@b.com" after it stays), read back to its
// last @. When that run holds no @, the password itself holds one of those characters (https://u:pa,ss@host): then it runs to the
// first @, as before. The user part holds no / and every URL starts with //, so a run never reaches past the next URL.
const URL_PASSWORD = /([a-z0-9+.-]:\/\/[^\s/:@]+):(?:[^\s/?#"'<>,`()[\]{};|&\\]*@|[^\s/@]+@)/gi; // the last character of the scheme is enough
// A URL's userinfo with no password part is a token as often as a name (https://<token>@github.com): all of it (TASK-642).
const URL_USERINFO = /([a-z0-9+.-]:\/\/)(?![^\s/:@]*\*\*\*@)[^\s/:@]+@/gi; // not one masked already (ghp_***@)
// An Authorization header: the value after its scheme, whatever its shape (`-H "Authorization: token <secret>"`) (TASK-642).
const AUTH_HEADER = /\b(authorization\s*:\s*(?:token|bearer|basic|digest)\s+)(?!\*\*\*)([^\s"']+)/gi;
// (0.2.42) Tokens that are secrets by their shape alone, with no name before them: Anthropic keys, GitHub tokens, AWS access
// key ids. The prefix stays, so a reader still sees what kind of value was there.
const BARE_TOKENS = [
  /\b(sk-ant-)[A-Za-z0-9_-]{8,}/g,
  /\b(gh[pousr]_)[A-Za-z0-9]{16,}/g,
  /\b(github_pat_)[A-Za-z0-9_]{16,}/g,
  /\b((?:AKIA|ASIA))[0-9A-Z]{16}\b/g,
  // Slack bot and user tokens, Google API keys, npm tokens, and a JSON web token (three base64url parts; the first one always
  // starts with eyJ, the encoded `{"`). Not \b before it: \b holds after every dash, and a long run of -eyJ would be read again from each.
  /\b(xox[abposr]-)[A-Za-z0-9-]{10,}/g,
  /\b(AIza)[0-9A-Za-z_-]{30,}/g,
  /\b(npm_)[A-Za-z0-9]{30,}/g,
  /(?<![A-Za-z0-9_-])(eyJ)[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];
// OpenAI-style keys (sk-, sk-proj-, sk-svcacct-, sk-admin-; also sk-or-v1-, sk-live-): only a long run that holds a digit, and a
// capital letter, no dash, or one dash-separated part of 20+ characters with a digit (sk-or-v1-<hex>), so dashed lower-case names like
// sk-learn-models or sk-refactor-payment-flow-2 stay. The run is matched whole and only then looked at, so a run that is no key is
// read once.
const SK_KEY = /\b(sk-(?:proj-|svcacct-|admin-)?)([A-Za-z0-9_-]{20,})/g;
const isKeyBody = (body) => /\d/.test(body) && (/[A-Z]/.test(body) || !body.includes('-') || body.split('-').some((part) => part.length >= 20 && /\d/.test(part)));
// (TASK-669) mysql -pS3cret: MySQL and MariaDB tools take the password glued to -p, and -p stays. Only a -p word that comes after the
// tool's word in the same command: before it, or in another command, -p is a port (ssh -p2222, docker -p3306:3306) or a flag
// (mkdir -pv, cp -pr). psql takes no password on the command line, so it is not here. The text is read once, char by char, the way
// a shell splits it: a quoted part belongs to its word (-p"a;b", -pS3"cr"et are masked whole), | ; & and a line end close a command,
// a backslash before a line end does not. A line end also closes a quote that was left open, so one stray quote cannot hide the rest.
// A command inside a quoted word (bash -c "mysql -pX db", ssh host '…') is read once more by the same scanner, one level deep only;
// one in $( ), ( ) or backticks is read in place: the tool's word may start with them (x=$(mysql, (mysql, `mysql).
// After -name, -u or --user the word mysql is a value, not the tool (find / -name mysql -prune).
const TOOL_WORD = /^(?:[A-Za-z_]\w*=)?(?:\$\(|\(|`)*(?:mysql[a-z]*|mariadb(?:-[a-z]+)?)$/i;
const NAME_FLAG = /^(?:-i?name|-i?path|-u|--user|--name)$/;
const QUOTE_START = /["']/;
const isSpace = (c) => c === ' ' || c === '\t' || c === '\r';
const maskGluedPasswords = (text, nested = false) => {
  let out = '';
  let copied = 0;
  let wordStart = -1;
  let toolSeen = false;
  let afterNameFlag = false;
  let quote = null;
  // A quoted part that holds a space and closes the word: the command in it is read on its own.
  const maskQuotedCommand = (word, end) => {
    const open = word.search(QUOTE_START);
    if (nested || open < 0 || word.length - 1 <= open || word[word.length - 1] !== word[open] || !/\s/.test(word)) return;
    const inside = word.slice(open + 1, -1);
    const masked = maskGluedPasswords(inside, true);
    if (masked === inside) return;
    out += text.slice(copied, wordStart + open + 1) + masked;
    copied = end - 1;
  };
  const endWord = (end) => {
    if (wordStart < 0) return;
    const word = text.slice(wordStart, end);
    if (toolSeen && word.length > 2 && word.startsWith('-p') && !word.startsWith(`-p${MASK}`)) {
      out += text.slice(copied, wordStart + 2) + MASK;
      copied = end;
    } else {
      if (!toolSeen && !afterNameFlag && TOOL_WORD.test(word.slice(word.lastIndexOf('/') + 1))) toolSeen = true;
      maskQuotedCommand(word, end);
    }
    afterNameFlag = NAME_FLAG.test(word);
    wordStart = -1;
  };
  const endCommand = (end) => { endWord(end); toolSeen = false; afterNameFlag = false; quote = null; };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '\n') endCommand(i);
    else if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && text[i + 1] !== '\n') i += 1;
    } else if (c === '\\' && text[i + 1] === '\n') { endWord(i); i += 1; }
    else if (isSpace(c)) endWord(i);
    else if (c === '|' || c === ';' || c === '&') endCommand(i);
    else {
      if (wordStart < 0) wordStart = i;
      if (c === '"' || c === "'") quote = c;
      else if (c === '\\') i += 1;
    }
  }
  endWord(text.length);
  return copied === 0 ? text : out + text.slice(copied);
};
// curl -u user:pass / --user user:pass (the user name stays)
const USER_PASSWORD = /((?:^|\s)(?:-u|--user)(?:\s+|=))(?!\d+:\d+\b)(["']?)([^\s:"']+):[^\s"']+\2/g; // not `-u 1000:1000` (uid:gid)
const MASK = '***';
// In prose (notes, feed lines) "auth: fixed the redirect" or "key: the cache" is a heading, not a secret: these short names
// only count with = there.
const PROSE_HEADINGS = /^(auth|key|authorization)$/i;
// After "name: " in prose, only a value shaped like a secret is masked: "tokens: 1200 used" and "secret: the plan" stay readable.
const looksSecret = (value) => /^\\?["']/.test(value) || (value.length >= 8 && /\d/.test(value) && /[A-Za-z]/.test(value));
// After a quoted name a quoted value with a space in it is prose ("token": "1200 used"); one without is masked.
const looksSecretIn = (value, jsonSeparator) => (jsonSeparator ? !/\s/.test(value) : looksSecret(value));

// `key=value`, `"key":"value"`, `--token value`, `Authorization: Bearer x`, `scheme://user:pass@host`, `-u user:pass`, and the bare tokens above.
// A bare word after a name is only masked when the name is a flag or is followed by = or : (so "the key idea" stays readable).
// prose: text people wrote (a note, a feed line), where a short name followed by ": " is not taken for a secret.
const maskNamedValue = (prose, nested) => (match, name, _word, jsonSeparator, jsonValue, plainSeparator, plainValue) => {
  const separator = jsonSeparator ?? plainSeparator;
  const value = jsonValue ?? plainValue;
  // a value masked already stays as it is, also quoted ("password":"***"): masking twice must change nothing (TASK-692)
  if (value === MASK || /^(bearer|basic|token|digest)$/i.test(value) || value.endsWith(MASK) || value.replace(/^\\?["']|\\?["']$/g, '') === MASK) return match;
  const isFlag = name.startsWith('-');
  if (!isFlag && !/[=:]/.test(separator)) return match;
  if (prose && !isFlag && !separator.includes('=') && (PROSE_HEADINGS.test(name) || (!/pass|pwd/i.test(name) && !looksSecretIn(value, jsonSeparator)))) { // a password is masked whatever it looks like
    return jsonSeparator && !nested ? `${name}${separator}${value.replace(NAMED_VALUE_PLAIN, maskNamedValue(prose, true))}` : match;
  }
  return `${name}${separator}${MASK}`;
};
const maskByPattern = (text, prose) => BARE_TOKENS.reduce((out, pattern) => out.replace(pattern, `$1${MASK}`), String(text ?? ''))
  .replace(SK_KEY, (match, prefix, body) => (isKeyBody(body) ? `${prefix}${MASK}` : match))
  .replace(USER_PASSWORD, `$1$2$3:${MASK}$2`)
  .replace(URL_PASSWORD, `$1:${MASK}@`)
  .replace(URL_USERINFO, `$1${MASK}@`)
  .replace(AUTH_HEADER, (match, head, value) => (prose && !looksSecret(value) ? match : `${head}${MASK}`)) // prose: "authorization: basic steps" stays
  // prose: a plain word after it stays ("basic authentication", "Bearer certificate"); anything else is masked: mixed case inside, a
  // digit, any of ._~+/=- (Basic dXNlcjpwYXNz). The report window's maskTyped reads it by the same rule (TASK-692).
  .replace(BEARER, (match, scheme, value) => (prose && PLAIN_WORD.test(value) ? match : `${scheme} ${MASK}`))
  .replace(prose ? NAMED_VALUE_PROSE : NAMED_VALUE, maskNamedValue(prose, false));
// The -p scanner runs last, on text whose other secrets are masked already: a quote it reads as open (mysql -p'S3cret …) can then
// swallow no name that a pattern above would have found (export TOKEN='abc def'). prose: "the mysql -people page" is not a command.
const redact = (text, { prose = false } = {}) => (prose ? maskByPattern(text, true) : maskGluedPasswords(maskByPattern(text, false)));

module.exports = { redact };
