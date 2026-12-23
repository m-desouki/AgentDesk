// Which Claude Code this project was last opened in, for the diagnostics of a problem report and to say when it is too old to count tokens. Claude Code sets both variables for its hooks:
//   AI_AGENT                  "claude-code_2-1-355_harness": the version
//   CLAUDE_CODE_ENTRYPOINT    where it runs: "cli", "claude-desktop", ...
// The start of a session writes them to <state>/run/claude-code.json. Nothing else is kept.
const fs = require('fs');
const path = require('path');
const { readStateJsonOr } = require('./state-file');
const { writeJsonAtomic } = require('./safe-write');

const fileOf = (stateDir) => path.join(stateDir, 'run', 'claude-code.json');

// '2.1.355' from AI_AGENT, or '' when it names none. Claude Code also sets it for what its modules start, the token writer included.
const versionOf = (env = process.env) => (/^claude-code_(\d{1,4})-(\d{1,4})-(\d{1,6})_/.exec(env.AI_AGENT || '') || []).slice(1).join('.');

const noteClaudeCode = (stateDir, env = process.env) => {
  const version = versionOf(env);
  if (!version) return;
  const entrypoint = /^[\w-]{1,40}$/.test(env.CLAUDE_CODE_ENTRYPOINT || '') ? env.CLAUDE_CODE_ENTRYPOINT : '';
  const known = { version, entrypoint };
  const before = readClaudeCode(stateDir);
  if (before && before.version === known.version && before.entrypoint === known.entrypoint) return;
  fs.mkdirSync(path.dirname(fileOf(stateDir)), { recursive: true });
  writeJsonAtomic(fileOf(stateDir), known);
};

const readClaudeCode = (stateDir) => readStateJsonOr(fileOf(stateDir), null);

// The first version that hands token counts to a plugin (hooks/record-tokens.mjs). The desktop app brings its own copy of Claude Code.
const TOKENS_SINCE = { terminal: '2.1.287', desktop: '2.1.286' };
const isOlder = (version, than) => {
  const [a, b] = [version, than].map((text) => text.split('.').map(Number));
  const at = a.findIndex((part, i) => part !== b[i]);
  return at >= 0 && a[at] < b[at];
};
// { have, need } when the last session here ran in a Claude Code that is too old to count tokens, else null. countedBy: the versions
// whose counts arrived (usage.json). One of them does report them, whatever the documentation says, so nothing is said about it.
const tooOldForTokens = (stateDir, countedBy = []) => {
  const { version, entrypoint } = readClaudeCode(stateDir) || {};
  if (!/^\d+\.\d+\.\d+$/.test(version || '') || countedBy.includes(version)) return null;
  const need = entrypoint === 'claude-desktop' ? TOKENS_SINCE.desktop : TOKENS_SINCE.terminal;
  return isOlder(version, need) ? { have: version, need } : null;
};

module.exports = { versionOf, noteClaudeCode, readClaudeCode, tooOldForTokens, TOKENS_SINCE };
