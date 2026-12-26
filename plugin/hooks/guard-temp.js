#!/usr/bin/env node
// Claude Code hook (PreToolUse, Bash): warns, and never refuses, when a command runs a script that sits directly in a shared temp
// folder. The rules are in monitor/lib/temp-guard.js. Only in a project that has .claude/monitor.json. on-bash.sh starts node only when
// the event text names a temp folder. A failure in here is written to <state>/logs/hooks.log and lets the command through. So does a check
// that takes longer than CAP_MS: a hook that runs out of its own time refuses the call in Code Mode, and this one only warns.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const CAP_MS = 2000; // well under the hook's timeout in hooks.json

const readStdin = () => { try { return fs.readFileSync(0).toString('utf8'); } catch { return ''; } };

const logFailure = (config, error) => {
  if (!config) return;
  try {
    const logsDir = path.join(config.stateDir, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    require('../monitor/lib/state-file').appendStateText(path.join(logsDir, 'hooks.log'), `${new Date().toISOString()} guard-temp: ${error && error.message}\n`);
  } catch { /* nowhere left to report; the session must go on */ }
};

const main = () => {
  let config = null;
  const check = () => {
    const event = JSON.parse(readStdin() || '{}');
    if (event.hook_event_name !== 'PreToolUse' || event.tool_name !== 'Bash') return;
    const command = event.tool_input && typeof event.tool_input.command === 'string' ? event.tool_input.command : '';
    const cwd = event.cwd || process.cwd();
    const { sharedScripts, warningText } = require('../monitor/lib/temp-guard');
    const scripts = sharedScripts(command, { cwd, env: process.env });
    if (!scripts.length) return;
    config = require('../monitor/lib/config').loadConfigIfPresent({ cwd, env: process.env, forHook: true, session: event.session_id });
    if (config) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: warningText(scripts) } }));
  };
  // vm's timeout is the one that stops synchronous code; a timer would only fire after it
  try { vm.runInNewContext('check()', { check }, { timeout: CAP_MS }); } catch (error) { logFailure(config, error); }
};

main();
process.exitCode = 0;
