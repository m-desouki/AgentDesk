#!/usr/bin/env node
// Claude Code hook (PreToolUse, Bash): refuses a direct `backlog task create` or `backlog draft promote` from the coordinator session and from any subagent, and
// names `agentdesk task new`, which keeps the cap on open tasks. The rule is in monitor/lib/task-create-guard.js.
// Only where the config sets "taskCap.open": without a cap there is nothing to skip.
// Only in a project whose monitor was started (the server's action token is there), and not while AGENTDESK_SESSION_GUARD is 0.
// on-bash.sh starts node only when the event text holds both words. A failure in here is written to <state>/logs/hooks.log and lets the
// command through.
const fs = require('fs');
const path = require('path');

const readStdin = () => { try { return fs.readFileSync(0).toString('utf8'); } catch { return ''; } };

const logFailure = (config, error) => {
  if (!config) return;
  try {
    const logsDir = path.join(config.stateDir, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    require('../monitor/lib/state-file').appendStateText(path.join(logsDir, 'hooks.log'), `${new Date().toISOString()} guard-task: ${error && error.message}\n`);
  } catch { /* nowhere left to report; the session must go on */ }
};

// A subagent counts wherever it works, a main session only as the coordinator (lib/coordinator-role.js).
const isGuarded = (config, event) => (event.agent_id
  ? process.env.AGENTDESK_SESSION_GUARD !== '0' && fs.existsSync(path.join(config.stateDir, 'action-token'))
  : require('../monitor/lib/coordinator-role').isCoordinatorSession(config, event));

const main = () => {
  let config = null;
  try {
    const event = JSON.parse(readStdin() || '{}');
    if (event.hook_event_name !== 'PreToolUse' || event.tool_name !== 'Bash') return;
    const command = event.tool_input && typeof event.tool_input.command === 'string' ? event.tool_input.command : '';
    const { createsTask, refusalText } = require('../monitor/lib/task-create-guard');
    if (!createsTask(command)) return;
    config = require('../monitor/lib/config').loadConfigIfPresent({ cwd: event.cwd || process.cwd(), env: process.env, forHook: true, session: event.session_id });
    if (!config || config.taskCap.open === null || !isGuarded(config, event)) return;
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: refusalText() } }));
  } catch (error) {
    logFailure(config, error);
    if (error && error.code === 'MODULE_NOT_FOUND') process.exitCode = 1; // a file of the plugin is gone: on-bash.sh says so
  }
};

main();
process.exitCode = process.exitCode || 0;
