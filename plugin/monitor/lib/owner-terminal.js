// Whether a command runs in the owner's own terminal and not under Claude Code or one of its agents. For the commands whose choice only
// the owner may make (agentdesk push-guard): an agent that could run them could take away the guard that holds it.
//
//   agentRunsThis({ env, ppid, listProcesses })   '' in the owner's terminal, else one clause that says why not
//   listProcesses(): [{ pid, ppid, name, command }] as lib/platform's namedProcesses() gives them, empty when `ps` may not be read;
//                    asked only when no variable already refuses
//
// Claude Code sets CLAUDECODE, CLAUDE_CODE_ENTRYPOINT and CLAUDE_CODE_SESSION_ID for every command it runs, its agents' too. A process
// can drop them, so the processes above this one are looked at as well: one of them named claude (the program of the terminal, of the
// desktop app and of the SDK), or the npm package of Claude Code, refuses. When the processes cannot be read (a command sandbox hides
// // them, or `ps` runs out of time on a busy computer) that is refused too: the owner's terminal can see them, and can try again. It reads
// names, so it stops mistakes and agents that follow their rules; it is not a lock against a program that hides what it is.
const path = require('path');

const AGENT_VARIABLES = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID'];
const MAX_DEPTH = 64;
const CLAUDE_NAMES = new Set(['claude', 'claude.exe']);
const CLAUDE_PACKAGE = /[\\/]@anthropic-ai[\\/]claude-code[\\/]/;

// The name of the program a process runs, by its executable or by the first word of its command (a program that names itself claude).
const isClaude = ({ name, command }) => {
  const first = String(command || '').trim().split(/\s+/)[0] || '';
  return CLAUDE_NAMES.has(String(name || '')) || CLAUDE_NAMES.has(path.basename(first)) || CLAUDE_PACKAGE.test(String(command || ''));
};

const variableSet = (env) => AGENT_VARIABLES.find((name) => typeof env[name] === 'string' && env[name] !== '');

// The first claude above, { lost: true } when the line of parents breaks before the first process (pid 1), or null.
const claudeAbove = (ppid, processes) => {
  const byPid = new Map(processes.map((one) => [one.pid, one]));
  const seen = new Set();
  for (let at = ppid, depth = 0; at > 1; depth += 1) {
    const one = byPid.get(at);
    if (!one || seen.has(at) || depth >= MAX_DEPTH) return { lost: true };
    if (isClaude(one)) return one;
    seen.add(at);
    at = one.ppid;
  }
  return null;
};

const agentRunsThis = ({ env = process.env, ppid = process.ppid, listProcesses = () => [] } = {}) => {
  const variable = variableSet(env);
  if (variable) return `${variable} is set: Claude Code or one of its agents runs this`;
  const processes = listProcesses();
  if (!processes.length) return 'the processes above this one could not be read (a command sandbox hides them, or the computer is too busy for `ps` to answer in time), so it cannot be told that no agent runs this. Run it again';
  const claude = claudeAbove(ppid, processes);
  if (claude?.lost) return 'the processes above this one cannot all be seen from here, so it cannot be told that no agent runs this';
  return claude ? `a claude process (pid ${claude.pid}) runs this` : '';
};

module.exports = { agentRunsThis, isClaude, AGENT_VARIABLES };
