#!/usr/bin/env node
// Claude Code hook (PreToolUse, Bash): while a gate of this project holds a checkout (its dir lock in the state folder's locks/), refuse
// git checkout / switch / reset --hard / merge / rebase / pull in that checkout. The rules are in
// monitor/lib/checkout-guard.js; this file only gathers the facts: the command, the directory it acts on, and the live dir locks.
//
// Same guard as the kill guard: only in a project that has .claude/monitor.json, only that project's gates. A hook must never break
// or slow the session: on-bash.sh starts node only when the command text names one of the moves at all, a command without a git move
// leaves before the config is read, and every failure is written to <state>/logs/hooks.log and lets the command through.
// gate.checkoutGuard in the config: block (default), warn, off.
const fs = require('fs');
const path = require('path');

const readStdin = () => { try { return fs.readFileSync(0, 'utf8'); } catch { return ''; } };

const logLine = (config, file, line) => {
  if (!config) return;
  try {
    const logsDir = path.join(config.stateDir, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    fs.appendFileSync(path.join(logsDir, file), `${new Date().toISOString()} ${line}\n`);
  } catch { /* nowhere left to report; the session must go on */ }
};

// The checkouts a directory belongs to, as a gate names them: its git top level, and the directory itself.
const checkoutsOf = (dir) => {
  const found = [];
  try { found.push(require('child_process').execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()); } catch { /* not a git folder, or git is missing */ }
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

const main = () => {
  let config = null;
  try {
    const event = JSON.parse(readStdin() || '{}');
    if (event.hook_event_name !== 'PreToolUse' || event.tool_name !== 'Bash') return;
    const command = event.tool_input && typeof event.tool_input.command === 'string' ? event.tool_input.command : '';
    const moves = require('../monitor/lib/checkout-guard').gitMoves(command, event.cwd || process.cwd());
    if (!moves.length) return;
    config = require('../monitor/lib/config').loadConfigIfPresent({ cwd: event.cwd || process.cwd(), env: process.env, forHook: true });
    if (!config || config.gate.checkoutGuard === 'off') return;
    const locksDir = path.join(config.stateDir, 'locks');
    let names = [];
    try { names = fs.readdirSync(locksDir); } catch { return; } // no locks folder: no gate has ever run
    if (!names.some((name) => /^dir-.*\.lock$/.test(name))) return;
    const gateLock = require('../monitor/lib/gate-lock');
    for (const move of moves) {
      const holder = gateHolding(gateLock, locksDir, checkoutsOf(move.dir));
      if (!holder) continue;
      const guard = require('../monitor/lib/checkout-guard');
      const warnOnly = config.gate.checkoutGuard === 'warn';
      const message = guard.blockMessage(move, holder);
      const { redact } = require('../monitor/lib/redact');
      logLine(config, 'checkout-guard.log', `${warnOnly ? 'warned' : 'blocked'} agent=${event.agent_type || 'main'} gate=${holder.task || '?'} ${JSON.stringify(redact(command).slice(0, 300))}`);
      const output = warnOnly
        ? { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: message.replace(/^Blocked by/, 'Warning from') } }
        : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: message } };
      process.stdout.write(JSON.stringify(output));
      return;
    }
  } catch (error) { logLine(config, 'hooks.log', `guard-checkout: ${error && error.message}`); }
};

main();
process.exitCode = 0;
