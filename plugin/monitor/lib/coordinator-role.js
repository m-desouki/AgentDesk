// The coordinator's role, in one place: the five lines the main session of a project with a monitor is given at every owner prompt and
// at every session start (also after a compaction or a resume), and asked to keep in the summary of a compaction (hooks/session-guard.js,
// hooks/record-agent.js). And the border that goes with them: the main session does not edit files itself (PreToolUse of Edit, Write
// and NotebookEdit, hooks/session-guard.js), except in its own Claude memory folder and its plan files. "editGuard": false in
// .claude/monitor.json turns the border off; the lines stay.
const os = require('os');
const path = require('path');
const fs = require('fs');
const { EDIT_TOOLS } = require('./direct-edit');

const ROLE_LINES = [
  'You are the coordinator of this project: you hand work to agents and keep the monitor true; you do not do the work yourself.',
  'Every edit, test, investigation, review, design or reading of results goes to an agent, or a run on the Console credit, whose description starts with a TASK id.',
  'Look before you state anything, and mark a guess as a guess.',
  'Work counts as done only when its result has reached the owner.',
  'Questions to the owner go on a card; a push, a change to anything public or a deletion needs the owner\'s typed words in the chat, never a click.',
];

const ROLE_HEADING = 'Your role in this session (AgentDesk):';
const roleText = () => [ROLE_HEADING, ...ROLE_LINES.map((line, at) => `${at + 1}. ${line}`)].join('\n');

// Given to the summary of a compaction: what PreCompact prints is added to its instructions.
const compactInstructions = () => [
  'Keep the following five lines, word for word, at the top of the summary under their heading; the session after the compaction works by them.',
  roleText(),
].join('\n');

// ---- the border -----------------------------------------------------------------------------------------------------------
const real = (target) => {
  try { return fs.realpathSync(target); } catch { /* not there yet: its folder may be */ }
  const parent = path.dirname(target);
  return parent === target ? target : path.join(real(parent), path.basename(target));
};
const isInside = (folder, target) => target.startsWith(`${folder}${path.sep}`);

const claudeDirOf = (env) => (env.CLAUDE_CONFIG_DIR ? path.resolve(env.CLAUDE_CONFIG_DIR) : path.join(os.homedir(), '.claude'));
// Claude Code's folder name for a project: every character that is not a letter or a digit becomes "-".
const projectSlugOf = (dir) => path.resolve(dir).replace(/[^A-Za-z0-9]/g, '-');

// The folders the main session may still write in: its memory folder (where Claude Code puts it for the project and the working
// folder; the session's own files are never looked at) and the plan files.
const openFolders = (event, env) => {
  const claudeDir = claudeDirOf(env);
  const memory = [event.cwd, env.CLAUDE_PROJECT_DIR].filter((dir) => typeof dir === 'string' && dir).map((dir) => path.join(claudeDir, 'projects', projectSlugOf(dir), 'memory'));
  return [...memory, path.join(claudeDir, 'plans')].map(real);
};

const targetOf = (event) => {
  const input = event.tool_input || {};
  const named = input.file_path || input.notebook_path;
  return typeof named === 'string' && named ? real(path.resolve(event.cwd || process.cwd(), named)) : '';
};

const REFUSAL = 'AgentDesk: the main session of a project with a monitor does not edit files itself. This border is deliberate, not a fault: give the work to an agent whose description starts with a TASK id (or to a run on the Console credit), and keep the monitor true. Do not work around it with Bash or another tool. Only your Claude memory folder and plan files stay open to you.';

// The refusal for this call, or '' when it may go on: not an edit, an agent's edit, the border turned off, or a file in an open folder.
const editRefusalOf = (config, event, env = process.env) => {
  if (!EDIT_TOOLS.includes(event.tool_name) || event.agent_id) return '';
  if (config.editGuard && config.editGuard.enabled === false) return '';
  const target = targetOf(event);
  if (target && openFolders(event, env).some((folder) => isInside(folder, target))) return '';
  return REFUSAL;
};

module.exports = { ROLE_LINES, ROLE_HEADING, roleText, compactInstructions, editRefusalOf, projectSlugOf, REFUSAL };
