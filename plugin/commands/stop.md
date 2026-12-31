---
description: "Type /agentdesk:stop - turns the monitor off"
---

Run `node "${CLAUDE_PLUGIN_ROOT}/cli/agentdesk.js" stop` and report what it printed. Run it as it is. If the sandbox blocks it (the output says so), do not work around it: say in one line what was blocked, then run the same command again outside the sandbox. Claude Code then asks the user (in Manual mode) or decides by the user's permission mode and rules. If it asks, that answer is the approval, so ask no separate question in chat; never widen it to another command. When a command must run outside the sandbox, name that command to the user and say why, also when Claude Code asks nothing. If that is refused, stop and say so.

It finds this project's server by the port in .claude/monitor.json (even if another shell started it), checks it belongs to this project, and waits until the port is free. It refuses while a gate of the project runs (`not stopped: a gate is running`): report that line, stop neither the gate nor the monitor another way, and run it again when the gate has finished. It never touches other projects or programs; it exits 3 when another of those holds the port, so say that this project's server was not the one there. `node "${CLAUDE_PLUGIN_ROOT}/cli/agentdesk.js" restart` does stop + start and waits for /api/state. Stop the button watcher task too if one is running in this session.

On Windows it asks the server to end itself, and ends no process. When it says `NOT stopped`, report its line and leave it at that: do not end the process yourself with `taskkill`, `Stop-Process` or `kill`.
