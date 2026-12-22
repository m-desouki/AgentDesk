# ADR 0001: One monitor per project, shipped as a Claude Code plugin

Status: accepted

## Context

The monitor grew inside one project. Its paths, port, gate commands, Arabic test-name map and deploy record format were constants in the code, and the coordinator recorded every agent by hand with a script after each step, which was slow and easy to forget. The owner wants the same dashboard for other projects, with a separate address for each and no mixing, and wants agent recording to be automatic.

## Decision

1. **The monitor moves to its own repository** with no project constants. Everything project-specific is read from `<project root>/.claude/monitor.json`.
2. **One server process per project**, on that project's port, reading that project's state folder. No multi-project server and no shared registry.
3. **The project is found by location**: walk up from the working directory (hooks: the session's `cwd`) to the nearest config file. No config means do nothing.
4. **A classic Claude Code plugin** (command hooks, a stdio MCP server, a skill, commands) wraps the monitor. Hooks record subagents; MCP tools replace the hand-run scripts. The plugin is enabled per project only.
5. **The MCP tools and the CLI run the same scripts** the coordinator ran by hand, so there is one implementation of each write.
6. **Running gates are detected by the project's own lock files**, not by searching the machine's process list.
7. **The janitor acts only inside the project root.** Kinds that cannot be tied to a folder are opt-in per project (`janitor.unscopedKinds`).

## Options considered

| Option | Why not |
| --- | --- |
| One server for all projects, with a project switcher | A bug or a wrong id would show or change another project's data. Separate processes, ports and folders make mixing structurally impossible, and one project's server can restart without touching the others. |
| A central registry of projects and ports in the home folder | Shared mutable state between projects, and one more place to edit by hand. Asking the port (`/api/whoami`) at start finds conflicts without it. |
| Adopt an existing observability project (agents-observe, Claude-Code-Agent-Monitor) | They show sessions and events. They have no pipeline, gates, deploy state, decision cards or Arabic owner page, and they add a database or a UI framework. We reused their findings about hook events instead (see THIRD_PARTY.md). |
| The newer in-process "mod" plugin format (a TypeScript hooks module) | Its strength is drawing inside the Claude interface. We need plain file writes from hooks and a browser page the owner already uses; command hooks and MCP are documented, stable and testable from a shell. |
| An MCP SDK dependency | The protocol subset needed (initialize, tools/list, tools/call over stdio) is about forty lines. No dependencies keeps install to "clone and enable". |
| Keep `pgrep verify.js` to find running gates | Two projects both run `verify.js MAIN`; the process list cannot tell them apart. |

## Consequences

- A new project needs one small file and one port. Nothing else is installed globally.
- Agent rows appear without coordinator action. Failure and Esc-cancel still need a manual mark, because no hook reports them.
- Descriptions are matched to agent ids by a short heuristic that `PostToolUse` then confirms. It rests on the hook payload fields documented today (`agent_id`, `agent_type`, `tool_use_id`, `tool_response.agentId`); a harness change there needs a change in one file.
- A gate started by an older `verify.js` that does not write lock files is not shown as running. All current gates write them.
- The janitor no longer closes orphaned headless Chrome or simulators for a project unless that project opts in. The project the monitor was first used on opts in, so its behaviour is unchanged.
- The page was Arabic only at the time (English came in 0.2.0) and still draws exactly two lanes (fast, full).
- Installed plugins are cached copies; changes to this repository reach a project through `claude plugin update` (or `--plugin-dir`).

## Action items

- [x] Switch the original project over (MIGRATION.md).
- [x] First real session with the plugin: confirm the hook payloads match the documented fields (`state/logs/hooks.log` stays empty, rows carry the right task).
- [x] Choose a licence before sharing the repository (MIT).
