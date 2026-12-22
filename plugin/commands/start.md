---
description: "Type /agentdesk:start in each session - opens the monitor"
allowed-tools: Bash(agentdesk start), Bash(node "${CLAUDE_PLUGIN_ROOT}/bin/agentdesk" start), Bash(agentdesk watch --once), Bash(node "${CLAUDE_PLUGIN_ROOT}/bin/agentdesk" watch --once)
---

Start the coordinator monitor of the project this session is in. Never start it for another project.

1. Run `agentdesk start` with Bash. If the command is not on PATH, run `node "${CLAUDE_PLUGIN_ROOT}/bin/agentdesk" start`.
   Run it outside the sandbox: the janitor it starts needs `ps` and `lsof`, and both processes must outlive this command.
2. If it says the project has no `.claude/monitor.json`, stop and tell the user to run `/agentdesk:init` first. Do not create the file yourself without being asked.
3. If it reports a port conflict, do not stop the other program and do not change the port yourself. Report the conflict to the user: every project has its own port.
4. Arm the button watcher: run `agentdesk watch --once` with Bash `run_in_background: true` (not with the Monitor tool, which stops its command after 30 minutes at most). It waits with no time limit until the owner clicks, prints `OPEN`/`NEW` lines for the clicks and exits, and its exit notifies the session. After each batch: pick each request (`monitor_request_close`, status `picked`), then run it in the background again. Arm it again after every context compaction.
5. Tell the user the monitor URL that `start` printed.
6. If `start` printed a `browser pane:` line with an entry name and this session runs in the Claude desktop app (the `preview_start` tool is available), open the monitor in the built-in browser pane with that entry name (or with the URL), so it sits beside the chat. Skip this in a terminal session, and when the project's config has `"openInBrowser": false`.
