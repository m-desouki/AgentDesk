---
description: "Type /agentdesk:status - is it running, and where"
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/cli/agentdesk.js" status)
---

Run `node "${CLAUDE_PLUGIN_ROOT}/cli/agentdesk.js" status` and report the result. A `PORT CONFLICT` line means another project or program is on this project's port: report it, change nothing. A `version:` line means the running server is older than the plugin: report both versions and say that `/agentdesk:start` restarts it when no gate or deploy is running. This command only reads: do not run the restart command it prints. A `session:` line means this session is bound to another project's monitor: say so. The `command:` line is what the user can run in their own terminal, in place of `<command>`: `status`, `stop`, `gate MAIN` and so on.
