// The coordinator's role, in one place: the five lines the coordinator session is given at every owner prompt and at every session
// start (also after a compaction or a resume), and asked to keep in the summary of a compaction (hooks/session-guard.js,
// hooks/record-agent.js). And the border that goes with them: the coordinator session does not edit files itself (PreToolUse of Edit,
// Write and NotebookEdit, hooks/session-guard.js), except in its own Claude memory folder and its plan files. "editGuard": false in
// .claude/monitor.json turns the border off; the lines stay.
// The border is a reminder the harness keeps, not a wall: Bash, MCP tools and any other tool that writes are not looked at.
//
// The coordinator session (isCoordinatorSession): the main session (no agent_id) of a project whose monitor was started (the server's
// action token is there) while AGENTDESK_SESSION_GUARD is not 0, working in the project's own checkout: config.root or a folder under it
// that is not another checkout (a linked worktree, or any other folder with a .git, is a worker's place); or a session the user bound to
// this monitor (`agentdesk bind`), wherever its folder is. The session that ran /agentdesk:start is not on record, and its id would not
// do: /clear and a resume give the same coordinator a new one, and the role would be lost just when it must be kept.
const os = require('os');
const path = require('path');
const fs = require('fs');
const { EDIT_TOOLS } = require('./direct-edit');

const ROLE_LINES = [
  'You are the coordinator of this project: you hand work to agents and keep the monitor true; you do not do the work yourself.',
  'Every edit, test, investigation, review or design goes to an agent, or a run on the Console credit, whose description starts with a TASK id.',
  'Look before you state anything, and mark a guess as a guess.',
  'Check every result yourself and give your own view as coordinator, apart from the agent\'s; work counts as done only when its result has reached the owner.',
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

// ---- the coordinator session ----------------------------------------------------------------------------------------------
const started = (config) => fs.existsSync(path.join(config.stateDir, 'action-token'));
// The project's own checkout: config.root, or a folder under it with no .git (folder or file) on the way up to it.
const inOwnCheckout = (config, cwd) => {
  const root = real(config.root);
  const here = real(path.resolve(cwd));
  if (here !== root && !isInside(root, here)) return false;
  for (let at = here; at !== root; at = path.dirname(at)) if (fs.existsSync(path.join(at, '.git'))) return false;
  return true;
};
const isCoordinatorSession = (config, event, env = process.env) => {
  if (event.agent_id || env.AGENTDESK_SESSION_GUARD === '0' || !started(config)) return false;
  return Boolean(config.bound) || inOwnCheckout(config, event.cwd || process.cwd());
};

const claudeDirOf = (env) => (env.CLAUDE_CONFIG_DIR ? path.resolve(env.CLAUDE_CONFIG_DIR) : path.join(os.homedir(), '.claude'));
// Claude Code's folder name for a project: every character that is not a letter or a digit becomes "-".
const projectSlugOf = (dir) => path.resolve(dir).replace(/[^A-Za-z0-9]/g, '-');

// The folders the coordinator session may still write in: its memory folder and the plan files. Claude Code names the memory folder
// after the project's root (of a linked worktree, the main checkout's), not after the folder the session started in: the project's
// root, as written and as its real path, comes with the working folder and CLAUDE_PROJECT_DIR. The session's own files are never looked at.
const openFolders = (config, event, env) => {
  const claudeDir = claudeDirOf(env);
  const named = [event.cwd, env.CLAUDE_PROJECT_DIR, config.root, config.root && real(config.root)].filter((dir) => typeof dir === 'string' && dir);
  const memory = [...new Set(named.map(projectSlugOf))].map((slug) => path.join(claudeDir, 'projects', slug, 'memory'));
  return [...memory, path.join(claudeDir, 'plans')].map(real);
};

const targetOf = (event) => {
  const input = event.tool_input || {};
  const named = input.file_path || input.notebook_path;
  return typeof named === 'string' && named ? real(path.resolve(event.cwd || process.cwd(), named)) : '';
};

const REFUSAL = 'AgentDesk: the coordinator session of a project with a running monitor does not edit files itself. This border is deliberate, not a fault: give the work to an agent whose description starts with a TASK id (or to a run on the Console credit), and keep the monitor true. Do not work around it with Bash or another tool. Only your Claude memory folder and plan files stay open to you. If this file is not project work, tell the owner instead of retrying.';

// The refusal for this call, or '' when it may go on: not an edit, not the coordinator session, the border turned off, or a file in an
// open folder.
const editRefusalOf = (config, event, env = process.env) => {
  if (!EDIT_TOOLS.includes(event.tool_name) || !isCoordinatorSession(config, event, env)) return '';
  if (config.editGuard && config.editGuard.enabled === false) return '';
  const target = targetOf(event);
  if (target && openFolders(config, event, env).some((folder) => isInside(folder, target))) return '';
  return REFUSAL;
};

module.exports = { ROLE_LINES, ROLE_HEADING, roleText, compactInstructions, isCoordinatorSession, editRefusalOf, openFolders, projectSlugOf, REFUSAL };
