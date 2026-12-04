// Masks values that look like secrets in text the monitor stores or prints (command lines in the janitor log, an agent's
// last message). Best effort by pattern; it never guarantees that a secret cannot appear. No dependencies.
const SECRET_NAME = '(?:[\\w-]*(?:token|secret|passwd|password|api[-_]?key|access[-_]?key|private[-_]?key|credential)[\\w-]*|authorization|auth|key|pwd)';
const NAMED_VALUE = new RegExp(`(--?${SECRET_NAME}|\\b${SECRET_NAME})(\\s*[=:]\\s*|\\s+)("[^"]*"|'[^']*'|[^\\s"'&]+)`, 'gi');
const BEARER = /\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const URL_PASSWORD = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+):[^\s/@]+@/gi;
const MASK = '***';

// `key=value`, `--token value`, `Authorization: Bearer x`, `scheme://user:pass@host`. A bare word after a name is only masked
// when the name is a flag or is followed by = or : (so "the key idea" stays readable).
const redact = (text) => String(text ?? '')
  .replace(URL_PASSWORD, `$1:${MASK}@`)
  .replace(BEARER, `$1 ${MASK}`)
  .replace(NAMED_VALUE, (match, name, separator, value) => {
    if (value === MASK || /^(bearer|basic)$/i.test(value)) return match;
    const isFlag = name.startsWith('-');
    if (!isFlag && !/[=:]/.test(separator)) return match;
    return `${name}${separator}${MASK}`;
  });

module.exports = { redact };
