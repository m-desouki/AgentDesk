// Ids of tracked work in a text: TASK-12, draft-3, ABC-12, #12. Names of standards look the same (UTF-8, SHA-256) and do not count.
// An Arabic letter may be joined to the front of one. No dependencies.
const TRACKER_ID = /(?<![\p{Script=Latin}\p{N}_-])(?:task-\d+(?:\.\d+)*|(?:draft|decision)-\d+|[A-Z][A-Z0-9]{1,9}-\d+)(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_&/#])#\d{1,6}(?![\p{L}\p{N}_])/gu;
const STANDARD = /^(?:UTF|UCS|SHA|ISO|AES|RSA|DES|MD|CRC|RFC|CVE|CWE|PEP|HTTP|TLS|SSL|IEEE|IEC|ECMA|ES|WCAG|ASCII|BASE|WIN|CP|EC|ED|HS|RS|PS|GPT|UTC|GMT|MP|USB|ARM|INT|UINT|FLOAT)-/;

const trackerIdsOf = (text) => (String(text || '').match(TRACKER_ID) || []).filter((id) => !STANDARD.test(id));

module.exports = { trackerIdsOf };
