#!/usr/bin/env node
// Claude Code hook (PreToolUse, Bash): while a gate of this project is running, refuse a command that would kill the gate's own
// processes: a kill by name or pattern of Chrome / node, or a kill of a pid in the gate's tree (docs/KNOWN-ISSUES.md, item 6).
// The rules are in monitor/lib/kill-guard.js; this file only gathers the facts: the command, the gates running now (the live id
// locks in this project's state folder) and the process list.
//
// Same guard as the recorder: only in a project that has .claude/monitor.json, only that project's gates.
// A hook must never break or slow the session: on-bash.sh starts node only when the event text holds the word "kill" at all (this
// hook sees every Bash call), and a command that cannot kill leaves at once, before anything is loaded; every failure
// is written to <state>/logs/hooks.log and lets the command through. gate.killGuard in the config: block (default), warn, off.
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

// [{ pid, ppid, name, command }] from two `ps` calls (an executable path may hold spaces, so name and command cannot share one).
// Empty when ps is not allowed: the guard then judges by the command text alone.
const listProcesses = () => {
  const { execFileSync } = require('child_process');
  const ps = (format) => { try { return execFileSync('ps', ['-axww', '-o', format], { encoding: 'utf8', timeout: 4000, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };
  const procs = new Map();
  for (const line of ps('pid=,ppid=,comm=').split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) procs.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), name: m[3].trim().slice(m[3].trim().lastIndexOf('/') + 1), command: m[3].trim() });
  }
  for (const line of ps('pid=,command=').split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m && procs.has(Number(m[1]))) procs.get(Number(m[1])).command = m[2];
  }
  return [...procs.values()];
};

const main = () => {
  let config = null;
  try {
    const event = JSON.parse(readStdin() || '{}');
    if (event.hook_event_name !== 'PreToolUse' || event.tool_name !== 'Bash') return;
    const command = event.tool_input && typeof event.tool_input.command === 'string' ? event.tool_input.command : '';
    const guard = require('../monitor/lib/kill-guard');
    if (!guard.mentionsKill(command)) return;
    const analysis = guard.analyze(command);
    if (!analysis.hasKill) return;
    config = require('../monitor/lib/config').loadConfigIfPresent({ cwd: event.cwd || process.cwd(), env: process.env, forHook: true });
    if (!config || config.gate.killGuard === 'off') return;
    const gates = require('../monitor/lib/gate-lock').liveGateHolders(path.join(config.stateDir, 'locks'));
    if (!gates.length) return; // no gate is running: nothing to guard
    const reasons = guard.decide(analysis, { procs: listProcesses(), gatePids: gates.map((gate) => gate.pid) });
    if (!reasons.length) return;
    const warnOnly = config.gate.killGuard === 'warn';
    const message = guard.blockMessage(reasons, [...new Set(gates.map((gate) => gate.id))]);
    const { redact } = require('../monitor/lib/redact');
    logLine(config, 'kill-guard.log', `${warnOnly ? 'warned' : 'blocked'} agent=${event.agent_type || 'main'} ${JSON.stringify(redact(command).slice(0, 300))} :: ${reasons.join(' | ')}`);
    const output = warnOnly
      ? { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: message.replace(/^Blocked by/, 'Warning from') } }
      : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: message } };
    process.stdout.write(JSON.stringify(output));
  } catch (error) { logLine(config, 'hooks.log', `guard-kill: ${error && error.message}`); }
};

main();
process.exitCode = 0;
