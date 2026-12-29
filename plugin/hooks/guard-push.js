#!/usr/bin/env node
// Claude Code hook (PreToolUse, Bash), for the main session and its agents alike: `git push` to a remote that is not a local folder,
// `gh pr merge`, `gh pr create`, `gh release create|upload|edit|delete` and `npm|pnpm|yarn publish` need the owner's own word in the
// session's last prompt (rules: monitor/lib/push-guard.js; ledger: monitor/lib/push-approval.js, written by session-guard.js).
// Setting: `agentdesk push-guard warn|block|off`, typed by the owner in a terminal of their own (monitor/push-guard.js), or "Push guard"
// in the gear of the page (on = warn, or off); kept in ~/.agentdesk/settings (lib/work-settings.js pushGuard), never in the project:
//   warn   (the default) nothing is refused; each would-be refusal gives the session a warning, a line in <state>/logs/push-guard.log and a
//          feed line
//   block  refused; a check that fails is refused too (fails closed)
//   off    nothing
// Only in a project that has .claude/monitor.json. In warn mode a failure in here lets the command through and is written to hooks.log.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const readStdin = () => { try { return fs.readFileSync(0).toString('utf8'); } catch { return ''; } };
const appendLog = (config, name, text) => {
  try {
    const logsDir = path.join(config.stateDir, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    require('../monitor/lib/state-file').appendStateText(path.join(logsDir, name), text);
  } catch { /* nowhere left to report; the session must go on */ }
};
const say = (output) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...output } }));

const main = () => {
  let config = null;
  let mode = 'warn';
  try {
    const event = JSON.parse(readStdin() || '{}');
    if (event.hook_event_name !== 'PreToolUse' || event.tool_name !== 'Bash') return;
    const command = event.tool_input && typeof event.tool_input.command === 'string' ? event.tool_input.command : '';
    if (!/push|publish|gh\b/.test(command)) return;
    const cwd = event.cwd || process.cwd();
    config = require('../monitor/lib/config').loadConfigIfPresent({ cwd, env: process.env, forHook: true, session: event.session_id });
    if (!config) return;
    const { homeOf } = require('../monitor/lib/session-binding');
    const approval = require('../monitor/lib/push-approval');
    mode = approval.modeIn(homeOf(process.env), config.root);
    if (mode === 'off') return;
    const guard = require('../monitor/lib/push-guard');
    const verdict = guard.judge({ command, cwd, session: event.session_id, root: config.root });
    if (!verdict.missing.length) return;
    appendLog(config, 'push-guard.log', guard.logLine(verdict, { session: event.session_id, agent: event.agent_id }));
    const what = verdict.missing.map((action) => `\`${action.text.slice(0, 80)}\``).join(', ');
    const feed = `Push guard${verdict.mode === 'block' ? '' : ' (warning only)'}: ${what} ${verdict.mode === 'block' ? 'was refused' : 'ran'} without the owner's typed go-ahead in this turn${event.agent_id ? ` (agent ${String(event.agent_id).slice(0, 40)})` : ''}`;
    try { require('../monitor/lib/safe-write').appendFeedLine(path.join(config.stateDir, 'feed.jsonl'), { id: crypto.randomBytes(6).toString('hex'), at: new Date().toISOString(), kind: 'warn', ref: '', text: feed }); } catch { /* the feed is best effort */ }
    if (verdict.mode === 'block') say({ permissionDecision: 'deny', permissionDecisionReason: guard.denyText(verdict) });
    else say({ additionalContext: guard.warnText(verdict) });
  } catch (error) {
    if (config) appendLog(config, 'hooks.log', `${new Date().toISOString()} guard-push: ${error && error.message}\n`);
    if (mode === 'block') say({ permissionDecision: 'deny', permissionDecisionReason: `Refused by the AgentDesk push guard: it could not check this command (${String(error && error.message).slice(0, 200)}), and it is set to block. Ask the owner, or wait until the guard works again.` });
    else if (error && error.code === 'MODULE_NOT_FOUND') process.exitCode = 1; // a file of the plugin is gone: on-bash.sh reads the setting
  }
};

main();
process.exitCode = process.exitCode || 0;
