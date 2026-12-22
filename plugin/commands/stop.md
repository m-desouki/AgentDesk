---
description: "Type /agentdesk:stop - turns the monitor off"
allowed-tools: Bash(agentdesk stop), Bash(node "${CLAUDE_PLUGIN_ROOT}/bin/agentdesk" stop)
---

Run `agentdesk stop` (or `node "${CLAUDE_PLUGIN_ROOT}/bin/agentdesk" stop`) outside the sandbox and report what it printed. It finds this project's server by the port in .claude/monitor.json (even if another shell started it), checks it belongs to this project, and waits until the port is free. It never touches other projects or programs. `agentdesk restart` does stop + start and waits for /api/state. Stop the button watcher task too if one is running in this session.
