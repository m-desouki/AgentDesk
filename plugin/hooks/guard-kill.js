#!/usr/bin/env node
// Claude Code hook (PreToolUse, Bash): while a gate of this project is running, refuse a command that would kill the gate's own
// processes: a kill by name or pattern of Chrome / node, or a kill of a pid in the gate's tree (docs/KNOWN-ISSUES.md, item 6).
// The rules are in monitor/lib/kill-guard.js; this file only gathers the facts: the command, the gates running now (the live id
// locks in this project's state folder) and the process list.
//
// Same guard as the recorder: only in a project that has .claude/monitor.json, only that project's gates. In a session the user bound to
// another monitor: the gates of both, since it works in the one's folder and for the other.
// A hook must never break or slow the session: on-bash.sh starts node only when the event text holds the word "kill" at all (this
// hook sees every Bash call), and a command that cannot kill leaves at once, before anything is loaded; every failure
// in here is written to <state>/logs/hooks.log and lets the command through. When node itself cannot run this file, on-bash.sh decides.
// gate.killGuard in the config: block (default), warn, off.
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
  let warning = '';
  const say = (output) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...output } }));
  try {
    const event = JSON.parse(readStdin() || '{}');
    if (event.hook_event_name !== 'PreToolUse' || event.tool_name !== 'Bash') return;
    const command = event.tool_input && typeof event.tool_input.command === 'string' ? event.tool_input.command : '';
    const guard = require('../monitor/lib/kill-guard');
    if (!guard.mentionsKill(command)) return;
    const analysis = guard.analyze(command);
    if (!analysis.hasKill) return;
    for (config of require('../monitor/lib/config').guardedMonitors({ cwd: event.cwd || process.cwd(), env: process.env, forHook: true, session: event.session_id })) {
      if (config.gate.killGuard === 'off') continue;
      const gates = require('../monitor/lib/gate-lock').liveGateHolders(path.join(config.stateDir, 'locks'));
      if (!gates.length) continue; // no gate is running: nothing to guard
      const reasons = guard.decide(analysis, { procs: listProcesses(), gatePids: gates.filter((gate) => !gate.elsewhere).map((gate) => gate.pid) });
      if (!reasons.length) continue;
      const warnOnly = config.gate.killGuard === 'warn';
      const message = guard.blockMessage(reasons, [...new Set(gates.map((gate) => gate.id))]);
      const { redact } = require('../monitor/lib/redact');
      logLine(config, 'kill-guard.log', `${warnOnly ? 'warned' : 'blocked'} agent=${event.agent_type || 'main'} ${JSON.stringify(redact(command).slice(0, 300))} :: ${reasons.join(' | ')}`);
      if (!warnOnly) { say({ permissionDecision: 'deny', permissionDecisionReason: message }); return; }
      warning = warning || message.replace(/^Blocked by/, 'Warning from');
    }
    if (warning) say({ additionalContext: warning });
  } catch (error) { logLine(config, 'hooks.log', `guard-kill: ${error && error.message}`); }
};

main();
process.exitCode = 0;
