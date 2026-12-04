---
description: Give this project its own monitor - creates .claude/monitor.json with a name and a port of its own
argument-hint: <name> <port>
allowed-tools: Bash
---

Arguments: $ARGUMENTS (project name, then port).

1. If either is missing, ask the user for it. The port must be one no other project's monitor uses (ask; do not guess).
2. From the project root, run `agentdesk init --name <name> --port <port>` (or `node "${CLAUDE_PLUGIN_ROOT}/bin/agentdesk" init ...`). It refuses if the port is taken or the project already has a config.
3. Show the user the created `.claude/monitor.json` and what to adjust: `repo`, `gate.lanes`, `title`. Suggest adding `.monitor/` to `.gitignore`.
4. Do not edit any settings file and do not enable the plugin anywhere: enabling is done by the user, per project.
