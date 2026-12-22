---
description: "Type /agentdesk:start in each session - opens the monitor"
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/cli/agentdesk.js" start), Bash(node "${CLAUDE_PLUGIN_ROOT}/cli/agentdesk.js" restart), Bash(node "${CLAUDE_PLUGIN_ROOT}/cli/agentdesk.js" watch --once)
---

Start the coordinator monitor of the project this session is in. Never start it for another project.

1. Run `node "${CLAUDE_PLUGIN_ROOT}/cli/agentdesk.js" start` with Bash. Run it as it is. If the sandbox blocks it (the output says so), do not work around it: tell the user what was blocked and let them approve running this one command outside the sandbox.
2. If it says the project has no `.claude/monitor.json`, stop and tell the user to run `/agentdesk:init` first. Do not create the file yourself without being asked.
3. If it reports a port conflict, do not stop the other program and do not change the port yourself. Report the conflict to the user: every project has its own port.
   If it says the running server is older than the plugin, tell the user both versions. Then look for a running gate or deploy: `monitor_agents` lists those started in the background, `monitor_status` says whether the MAIN gate runs, and the page shows all of them. If none runs, run `node "${CLAUDE_PLUGIN_ROOT}/cli/agentdesk.js" restart` and tell the user you restarted the monitor. If one runs, or you cannot tell, do not restart: say that the restart waits for it. Never use `restart` for anything else here.
4. Arm the button watcher: run `node "${CLAUDE_PLUGIN_ROOT}/cli/agentdesk.js" watch --once` with Bash `run_in_background: true` (not with the Monitor tool, which stops its command after 30 minutes at most). It waits with no time limit until the owner clicks, prints `OPEN`/`NEW` lines for the clicks and exits, and its exit notifies the session. After each batch: pick each request (`monitor_request_close`, status `picked`), then run it in the background again. Arm it again after every context compaction.
5. Tell the user the monitor URL that `start` printed.
6. If `start` printed a `browser pane:` line with an entry name and this session runs in the Claude desktop app (the `preview_start` tool is available), open the monitor in the built-in browser pane with that entry name (or with the URL), so it sits beside the chat. Skip this in a terminal session, and when the project's config has `"openInBrowser": false`.
7. If `start` printed an `existing work:` line, the project had work under way before the monitor was set up and the page does not show it. Record it now, as the section "Taking over existing work" of the `agentdesk:coordinator` skill says: tasks for what is there, a card only where the owner must decide, one feed line. It starts nothing and happens once; later the user can ask for it in words ("record the existing work").
