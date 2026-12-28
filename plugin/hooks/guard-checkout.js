#!/usr/bin/env node
// Claude Code hook (PreToolUse, Bash): while a gate of this project holds a checkout (its dir lock in the state folder's locks/), refuse
// git checkout / switch / reset --hard / merge / rebase / pull in that checkout. The rules are in
// monitor/lib/checkout-guard.js; this file only gathers the facts: the command, the directory it acts on, and the live dir locks.
//
// Same guard as the kill guard: only in a project that has .claude/monitor.json, only that project's gates (in a session bound to another
// monitor: the gates of both). A hook must never break
// or slow the session: on-bash.sh starts node only when the command text names one of the moves at all, a command without a git move
// leaves before the config is read, and every failure in here is written to <state>/logs/hooks.log and lets the command through.
// When node itself cannot run this file, on-bash.sh decides.
// gate.checkoutGuard in the config: block (default), warn, off.
const fs = require('fs');
const path = require('path');

const readStdin = () => { try { return fs.readFileSync(0).toString('utf8'); } catch { return ''; } };

const logLine = (config, file, line) => {
  if (!config) return;
  try {
    const logsDir = path.join(config.stateDir, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    require('../monitor/lib/state-file').appendStateText(path.join(logsDir, file), `${new Date().toISOString()} ${line}\n`);
  } catch { /* nowhere left to report; the session must go on */ }
};

// The checkouts a directory belongs to, as a gate names them: its git top level, and the directory itself.
const checkoutsOf = (dir) => {
  const found = [];
  try { found.push(require('child_process').execFileSync(require('../monitor/lib/program-path').programPath('git'), ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 4000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim()); } catch { /* not a git folder, or git is missing */ }
  found.push(dir);
  return [...new Set(found.filter(Boolean))];
};

// The live gate holding the dir lock of one of these checkouts, or null.
const gateHolding = (gateLock, locksDir, checkouts) => {
  for (const checkout of checkouts) {
    const { holder } = gateLock.readHolder(gateLock.lockFile(gateLock.dirLockName(checkout), locksDir));
    if (holder && gateLock.holderAlive(holder)) return holder;
  }
  return null;
};

// The refusal or warning of one project for these moves, or null.
const judge = (config, moves, event, command) => {
  if (config.gate.checkoutGuard === 'off') return null;
  const locksDir = path.join(config.stateDir, 'locks');
  let names = [];
  try { names = fs.readdirSync(locksDir); } catch { return null; } // no locks folder: no gate has ever run
  if (!names.some((name) => /^dir-.*\.lock$/.test(name))) return null;
  const gateLock = require('../monitor/lib/gate-lock');
  for (const move of moves) {
    const holder = gateHolding(gateLock, locksDir, checkoutsOf(move.dir));
    if (!holder) continue;
    const queued = /^[A-Za-z0-9][\w.-]{0,63}$/.test(String(holder.task)) && fs.existsSync(path.join(locksDir, `id-${holder.task}.queued`));
    const message = require('../monitor/lib/checkout-guard').blockMessage(move, holder, { queued });
    const warnOnly = config.gate.checkoutGuard === 'warn';
    const { redact } = require('../monitor/lib/redact');
    logLine(config, 'checkout-guard.log', `${warnOnly ? 'warned' : 'blocked'} agent=${event.agent_type || 'main'} gate=${holder.task || '?'} ${JSON.stringify(redact(command).slice(0, 300))}`);
    return warnOnly ? { additionalContext: message.replace(/^Blocked by/, 'Warning from') } : { permissionDecision: 'deny', permissionDecisionReason: message };
  }
  return null;
};

const main = () => {
  let config = null;
  let warning = null;
  const say = (output) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...output } }));
  try {
    const event = JSON.parse(readStdin() || '{}');
    if (event.hook_event_name !== 'PreToolUse' || event.tool_name !== 'Bash') return;
    const command = event.tool_input && typeof event.tool_input.command === 'string' ? event.tool_input.command : '';
    const moves = require('../monitor/lib/checkout-guard').gitMoves(command, event.cwd || process.cwd());
    if (!moves.length) return;
    for (config of require('../monitor/lib/config').guardedMonitors({ cwd: event.cwd || process.cwd(), env: process.env, forHook: true, session: event.session_id })) {
      const answer = judge(config, moves, event, command);
      if (answer && answer.permissionDecision) { say(answer); return; }
      warning = warning || answer;
    }
    if (warning) say(warning);
  } catch (error) { logLine(config, 'hooks.log', `guard-checkout: ${error && error.message}`); }
};

main();
process.exitCode = 0;
