---
description: "Type /agentdesk:init my-app 6400 (name, port) - only once"
argument-hint: <name> <port>
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/cli/agentdesk.js" init *)
---

Arguments: $ARGUMENTS (project name, then port).

1. If either is missing, ask the user for it. The port must be one no other project's monitor uses (ask; do not guess).
2. From the project root, run `node "${CLAUDE_PLUGIN_ROOT}/cli/agentdesk.js" init --name <name> --port <port> --language <ar|en>` (`ar` when the user writes Arabic, else `en`; the page has a switch for it too). It refuses if the port is taken or the project already has a config. Run it as it is. If the sandbox blocks it (it says `nothing was set up`, or that a file could not be used), do not work around it and do not write or move the files yourself: say in one line what was blocked, then run the same command again outside the sandbox. If Claude Code asks, that answer is the approval, so ask no separate question in chat; never widen it to another command. If that is refused, stop and say what was not set up. When it failed after `.claude/monitor.json` was written, the second run says the project is set up already: then go on with the start.
3. Show the user the created `.claude/monitor.json` and what to adjust: `repo`, `gate.lanes`, `title`, and `mainBranch` (init writes it when git shows the main branch is not `main`; when it wrote none and the user's main branch has another name, say to add it). Say that it also added an entry to `.claude/launch.json`, if it did. When it says the entry was not added, pass that on in one sentence: the setup is complete, and /agentdesk:start adds it. Suggest adding `.monitor/` to `.gitignore`.
4. Read its `existing work:` line. When it lists something, tell the user in one sentence what was found, and that after the start you record it on the page as tasks, without starting, merging or deleting anything. When it says none was found, add nothing about it. When a `tasks:` line follows, tell the user what it says: tasks and decision cards need Backlog.md (`backlog init`), best done before the start.
5. Pass on its `optional:` lines as they are: the two permission rules, that they allow only the monitor's own tools and the command that waits for clicks, and that the second names this version: after an update the version in it is changed, or Claude Code asks about the wait again. The user adds them, or not; do not write them yourself. If the output says there is no rule for the wait, pass that on too.
6. End with the next step, in the user's language: "Next: run /agentdesk:start to start the monitor."
7. Do not edit any settings file and do not enable the plugin anywhere: enabling is done by the user, per project.
