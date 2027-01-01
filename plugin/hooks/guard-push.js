#!/usr/bin/env node
// Claude Code hook (PreToolUse, Bash), for the main session and its agents alike: `git push` to a remote that is not a local folder,
// `gh pr merge`, `gh pr create`, `gh release create|upload|edit|delete`, `gh repo create --push`, `gh api` writes to repos/… and GraphQL
// mutations, and `npm|pnpm|yarn publish` (`npm pub` too) need the owner's own word in the
// session's last prompt (rules: monitor/lib/push-guard.js; ledger: monitor/lib/push-approval.js, written by session-guard.js).
// Setting: `agentdesk push-guard warn|block|off`, typed by the owner in a terminal of their own (monitor/push-guard.js), or "Push guard"
// in the gear of the page (on = warn, or off); kept in ~/.agentdesk/settings (lib/work-settings.js pushGuard), never in the project:
//   warn   (the default) nothing is refused; each would-be refusal gives the session a warning, a line in <state>/logs/push-guard.log and a
//          feed line
//   block  refused; a check that fails is refused too (fails closed)
//   off    nothing
// Only in a project that has .claude/monitor.json; the mode is read without validating that file, so a broken one keeps block (TASK-642).
// The strictest mode of the monitor in use and of the project around cwd holds. In warn mode a failure in here lets the command through
// and is written to hooks.log.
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

// The settings that hold for this command: the monitor the session uses (its folder's, or the one it is bound to) and the project around
// cwd and the session's folder (TASK-642). Read from the config files' place, without validating them: a broken or invalid
// .claude/monitor.json must not turn block off. A file that is no JSON gives its folder's root; one that names a root gives that one too.
const RANK = ['off', 'warn', 'block'];
const strictest = (modes) => modes.reduce((most, mode) => (RANK.indexOf(mode) > RANK.indexOf(most) ? mode : most), 'off');
const rootsOf = ({ cwd, env, session }) => {
  const { locateConfigFile, findConfigFile } = require('../monitor/lib/config');
  const files = new Set();
  try { const { file } = locateConfigFile({ cwd, env, forHook: true, session }); if (file) files.add(file); } catch { /* a binding that cannot be followed: the folders below still count */ }
  for (const dir of [env.CLAUDE_PROJECT_DIR, cwd].filter(Boolean)) { const file = findConfigFile(dir); if (file) files.add(file); }
  const roots = new Set();
  for (const file of files) {
    roots.add(path.dirname(path.dirname(file)));
    try { const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); if (raw && typeof raw.root === 'string' && raw.root) roots.add(path.resolve(raw.root)); } catch { /* its folder's root above */ }
  }
  return [...roots];
};
const modeOf = (roots) => {
  const { homeOf } = require('../monitor/lib/session-binding');
  const approval = require('../monitor/lib/push-approval');
  return strictest(roots.map((root) => approval.modeIn(homeOf(process.env), root)));
};

const main = () => {
  let config = null;
  let mode = '';
  let where = null;
  try {
    const event = JSON.parse(readStdin() || '{}');
    if (event.hook_event_name !== 'PreToolUse' || event.tool_name !== 'Bash') return;
    const command = event.tool_input && typeof event.tool_input.command === 'string' ? event.tool_input.command : '';
    if (!/push|publish|gh\b|\bnpm\b/.test(command)) return; // npm: `npm pub` publishes too
    const cwd = event.cwd || process.cwd();
    where = { cwd, env: process.env, session: event.session_id };
    const roots = rootsOf(where);
    if (!roots.length) return; // no monitored project
    mode = modeOf(roots);
    if (mode === 'off') return;
    // the log and the feed need the config; the verdict does not, so a broken config takes no check away
    let broken = '';
    try { config = require('../monitor/lib/config').loadConfigIfPresent({ ...where, forHook: true }); } catch (error) { broken = String(error && error.message).slice(0, 200); }
    const guard = require('../monitor/lib/push-guard');
    const verdict = guard.judge({ command, cwd, session: event.session_id, root: config ? config.root : roots[0], mode });
    if (!verdict.missing.length) return;
    if (config) {
      appendLog(config, 'push-guard.log', guard.logLine(verdict, { session: event.session_id, agent: event.agent_id }));
      const what = verdict.missing.map((action) => `\`${guard.shownText(action).slice(0, 80)}\``).join(', ');
      try {
        // the owner reads this line on the page: in the monitor's language (TASK-712)
        const { translate } = require('../monitor/lib/i18n-safe');
        const who = event.agent_id ? translate(config.language, 'server.pushGuard.agent', { id: String(event.agent_id).slice(0, 40) }) : '';
        const vars = { what, agent: who };
        const feed = verdict.mode === 'block' ? translate(config.language, 'server.pushGuard.refused', vars) : translate(config.language, 'server.pushGuard.ran', vars);
        require('../monitor/lib/safe-write').appendFeedLine(path.join(config.stateDir, 'feed.jsonl'), { id: crypto.randomBytes(6).toString('hex'), at: new Date().toISOString(), kind: 'warn', ref: '', text: feed });
      } catch { /* the feed is best effort */ }
    }
    const note = broken ? ` (.claude/monitor.json cannot be used, so this was not written to the log: ${require('../monitor/lib/redact').redact(broken)})` : '';
    if (verdict.mode === 'block') say({ permissionDecision: 'deny', permissionDecisionReason: guard.denyText(verdict) + note });
    else say({ additionalContext: guard.warnText(verdict) + note });
  } catch (error) {
    if (config) appendLog(config, 'hooks.log', `${new Date().toISOString()} guard-push: ${error && error.message}\n`);
    // block fails closed: the mode is read again when the failure came before it. When even that fails nothing tells this is a monitored
    // project (a file of the plugin gone, say): on-bash.sh then reads the setting, as below.
    if (!mode && where) { try { const roots = rootsOf(where); mode = roots.length ? modeOf(roots) : 'off'; } catch { /* not known */ } }
    if (mode === 'block') say({ permissionDecision: 'deny', permissionDecisionReason: `Refused by the AgentDesk push guard: it could not check this command (${String(error && error.message).slice(0, 200)}), and it is set to block. Ask the owner, or wait until the guard works again.` });
    else if (error && error.code === 'MODULE_NOT_FOUND') process.exitCode = 1; // a file of the plugin is gone: on-bash.sh reads the setting
  }
};

main();
process.exitCode = process.exitCode || 0;
