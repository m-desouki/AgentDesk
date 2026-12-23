// Which Claude Code this project was last opened in, for the diagnostics of a problem report. Claude Code sets both variables for its hooks:
//   AI_AGENT                  "claude-code_2-1-355_harness": the version
//   CLAUDE_CODE_ENTRYPOINT    where it runs: "cli", "claude-desktop", ...
// The start of a session writes them to <state>/run/claude-code.json. Nothing else is kept.
const fs = require('fs');
const path = require('path');
const { readStateJsonOr } = require('./state-file');
const { writeJsonAtomic } = require('./safe-write');

const fileOf = (stateDir) => path.join(stateDir, 'run', 'claude-code.json');

const noteClaudeCode = (stateDir, env = process.env) => {
  const [, ...parts] = /^claude-code_(\d{1,4})-(\d{1,4})-(\d{1,6})_/.exec(env.AI_AGENT || '') || [];
  if (!parts.length) return;
  const entrypoint = /^[\w-]{1,40}$/.test(env.CLAUDE_CODE_ENTRYPOINT || '') ? env.CLAUDE_CODE_ENTRYPOINT : '';
  const known = { version: parts.join('.'), entrypoint };
  const before = readClaudeCode(stateDir);
  if (before && before.version === known.version && before.entrypoint === known.entrypoint) return;
  fs.mkdirSync(path.dirname(fileOf(stateDir)), { recursive: true });
  writeJsonAtomic(fileOf(stateDir), known);
};

const readClaudeCode = (stateDir) => readStateJsonOr(fileOf(stateDir), null);

module.exports = { noteClaudeCode, readClaudeCode };
