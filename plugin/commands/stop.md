---
description: "Type /agentdesk:stop - turns the monitor off"
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/cli/agentdesk.js" stop)
---

Run `node "${CLAUDE_PLUGIN_ROOT}/cli/agentdesk.js" stop` and report what it printed. Run it as it is. If the sandbox blocks it (the output says so), do not work around it: tell the user what was blocked and let them approve running this one command outside the sandbox.

It finds this project's server by the port in .claude/monitor.json (even if another shell started it), checks it belongs to this project, and waits until the port is free. It never touches other projects or programs. `node "${CLAUDE_PLUGIN_ROOT}/cli/agentdesk.js" restart` does stop + start and waits for /api/state. Stop the button watcher task too if one is running in this session.
