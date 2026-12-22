# Migration

## 0.2.53: decision status and worktrees

Only scripts and notes of your own can be affected; the page, the hooks and the commands read both forms.

- A decision answered on the page now has the status `accepted: <option>` in `backlog/decisions/`. Decisions answered before stay `accepted`. A script that compares the status with `accepted` should test how it begins. A long option is folded over several lines in the file, as YAML allows, so read it with a YAML parser.
- `stop`, `restart` and `janitor --apply` refuse inside a git worktree. Run them in the main folder, or add `--from-worktree`.

## The `agentdesk` command left the PATH

Version 0.2.52 removes the plugin's `bin/` folder, because claude.ai and Cowork do not install a plugin that has one. The bare commands `agentdesk` and `dockstrator` are gone from the Bash tool's PATH. The script itself is the same and moved to `cli/agentdesk.js` in the plugin's folder:

```
node "<plugin folder>/cli/agentdesk.js" <command>
```

**Most projects have nothing to do.** After the update restart Claude Code, then run `/agentdesk:stop` and `/agentdesk:start`. The slash commands, the page, the MCP tools, the config, the state folder and the `launch.json` entry that `init` and `start` keep all work as before. At session start Claude is told the full path, and to use it where the project's notes say `agentdesk <command>`.

Look for the old name in these places (`grep -rnsE --exclude='*.sample' "agentdesk|dockstrator" CLAUDE.md AGENTS.md .claude package.json scripts .husky "$(git rev-parse --git-path hooks)"` finds most of them):

| Where it may be written | What happens after the update | What to do |
| --- | --- | --- |
| `CLAUDE.md`, `AGENTS.md`, agent briefs, memory notes: `agentdesk gate …`, `agentdesk janitor …` | The main session translates it. A subagent is not told, and would get "command not found" | Write "the AgentDesk `gate` command", or name the MCP tool (`monitor_feed`, `monitor_progress`, …) |
| Permission rules in `.claude/settings.json` or `settings.local.json`: `Bash(agentdesk …)`, `Bash(node …/bin/agentdesk …)` | They match nothing, so Claude Code asks again | Delete them. Approve the new command when asked, with "don't ask again" if you want a rule. That rule holds the version's folder, so expect the question once after each update. Do not put a `*` in place of the version: such a rule allows more than this command |
| `sandbox.excludedCommands` entries that name `agentdesk` | They match nothing: the command is tried in the sandbox, and you are asked if it is blocked | Delete them |
| Scripts, `package.json`, git hooks, deploy scripts, cron: `agentdesk deploy …`, `<clone>/plugin/bin/agentdesk`, `<clone>/plugin/bin/dockstrator` | "command not found" | With a clone, `node <clone>/plugin/cli/agentdesk.js …`. Otherwise use the function below inside the script |
| Entries you wrote yourself in `.claude/launch.json` that run `agentdesk serve` | The entry does not start | The same change. The entry AgentDesk keeps there holds only a URL |
| `gate.jobCommands` patterns that contain `agentdesk` | The pattern may not match the new form | Delete it: gates started through AgentDesk record themselves |
| Your own terminal, shell aliases | It never had the command, unless you added it | The function in the [guide, step 3](docs/GUIDE.md#step-3-optional-the-command-in-your-own-terminal) |

Shims that call `plugin/monitor/*.js` (as in `examples/demo/shims/`) are not affected.

A session that was open during the update keeps the old version until you restart it. Rollback: install the earlier version again; no data changed.

## dockstrator → AgentDesk

Version 0.2.0 renames the plugin, the marketplace, the command and the MCP tools. The state folder, the config file (`.claude/monitor.json`), the port and every file name inside the state folder stay as they are, so nothing in a project's data has to be converted.

| | before | after |
|---|---|---|
| Plugin | `dockstrator` | `agentdesk` |
| Marketplace | `dockstrator-local` | `agentdesk-local` |
| Settings key | `dockstrator@dockstrator-local` | `agentdesk@agentdesk-local` |
| Command | `dockstrator <command>` | `agentdesk <command>` (gone from the PATH in later versions, see above) |
| Slash commands, skill | `/dockstrator:start`, `dockstrator:coordinator` | `/agentdesk:start`, `agentdesk:coordinator` |
| MCP tools | `mcp__plugin_dockstrator_monitor__monitor_feed` … | `mcp__plugin_agentdesk_monitor__monitor_feed` … |
| Environment variable | `DOCKSTRATOR_HOOKS_USE_MONITOR_CONFIG` | `AGENTDESK_HOOKS_USE_MONITOR_CONFIG` (the old name is still read) |
| Request header of the page | `X-Dockstrator` | `X-AgentDesk` (page and server change together; an open tab reloads itself) |

Do the switch when no gate is running and no agent is mid-task. Run the shell steps in your own terminal, from the project root. `<repo>` is the absolute path of this repository.

1. Stop the monitor with the old command, while it still knows the processes it started:
   ```
   dockstrator stop
   ```
   If the project starts the server another way (a preview entry, a shim), stop it there. Stop the button watcher task in the session too.
2. Update the code. If the repository folder is renamed (for example `dockstrator` → `agentdesk`), do it now:
   ```
   git -C <repo> pull        # or check out the 0.2.0 commit
   mv /path/to/dockstrator /path/to/agentdesk     # optional
   ```
3. Remove the old plugin and marketplace from the project:
   ```
   claude plugin uninstall dockstrator@dockstrator-local --scope local
   claude plugin marketplace remove dockstrator-local
   ```
   The second line removes the plugin from every project on this machine. With several projects, run it once, after the last of them has switched.
4. Add the new ones:
   ```
   claude plugin marketplace add <repo> --scope local
   claude plugin install agentdesk@agentdesk-local --scope local
   ```
5. Check the project's `.claude/settings.local.json` (or `.claude/settings.json`, wherever the plugin was enabled). It must have the new keys and none of the old ones:
   ```json
   {
     "extraKnownMarketplaces": {
       "agentdesk-local": { "source": { "source": "directory", "path": "<repo>" } }
     },
     "enabledPlugins": { "agentdesk@agentdesk-local": true }
   }
   ```
   Remove any `dockstrator@dockstrator-local` and `dockstrator-local` entries that are left. Never enable the plugin in `~/.claude/settings.json`.
6. Permission rules that name the old MCP tools no longer match. In the same settings files, replace `mcp__plugin_dockstrator_monitor__` with `mcp__plugin_agentdesk_monitor__` in `permissions.allow` / `permissions.deny`.
7. Shims: a project that calls the scripts through its own wrapper files (as in `examples/demo/shims/`) only needs a change if the repository folder moved. Each shim names the repository folder once; point it at the new folder. The same goes for any `.claude/launch.json` entry and for scripts that call `plugin/bin/dockstrator` by path: use `plugin/cli/agentdesk.js`.
8. Project instructions (`CLAUDE.md`, agent briefs, memory notes): replace `dockstrator <command>` as the section above says, `/dockstrator:` with `/agentdesk:` and the MCP tool prefix as in step 6.
9. Start a new Claude Code session in the project (plugins and MCP servers are loaded at session start), then run `/agentdesk:start` and `/agentdesk:status`. The first one also arms the button watcher.
10. Check: the page loads on the same port with the same cards and feed; `/mcp` lists the server under the `agentdesk` plugin; one click on the page is printed by the watcher; a small agent appears on the page by itself.

Rollback: stop the monitor, check out the previous commit of the repository (and rename the folder back if it was renamed), repeat steps 3 to 5 with the names swapped, start again. The state folder needs no change in either direction.

## Moving a project from an in-repo monitor to the plugin

For a project that still runs its own copy of the monitor scripts inside its repository (a `monitor/` folder with `server.js`, `feed.js`, `verify.js` and so on). Do the switch only when no gate is running and no agent is mid-task. Run the shell steps in your own terminal, from the project root. `<repo>` is the path of this repository.

What stays: the project's port, its state folder, its feed archive, and every command its instructions use today (`node monitor/feed.js …`, `node monitor/verify.js …`).
What changes: the code behind those commands lives in this repository, and agents are recorded by hooks.

### 1. Before

1. Check nothing is running: `<stateDir>/locks` is empty and no agent is `working` on the page.
2. Back up the state (small files only; logs and reports are not needed):
   `rsync -a --exclude logs --exclude reports monitor/state/ monitor/archive/bak/state-before-plugin-$(date +%Y%m%d)/`
3. Note the pids of the old processes: `pgrep -fl 'monitor/(server|janitor|watch-buttons)\.js'`.

### 2. Add the project config

4. Copy `<repo>/examples/demo/monitor.json` to `.claude/monitor.json` and edit it: the project's name, its current port, `stateDir` and `archiveDir` pointing at the folders it already uses, its gate commands, the ports to protect and the permanent worktrees.
5. Dry checks, which change nothing and can run while the old monitor is still up:
   - `node <repo>/plugin/cli/agentdesk.js status` shows the project's name and state folder, and "PORT CONFLICT … another program (or an older monitor)" (expected: the old server still has the port).
   - `node <repo>/plugin/cli/agentdesk.js janitor` (a dry run) gives the same verdicts as the old `node monitor/janitor.js`.

### 3. Switch

6. Stop the old server, the old janitor watcher and the old button watcher (pids from step 3).
7. Move the old code aside and put the shims in its place. The state folder is not touched.
   ```
   mkdir -p monitor/archive/bak/code-before-plugin
   mv monitor/server.js monitor/index.html monitor/agent.js monitor/feed.js monitor/state-set.js monitor/record-deploy.js \
      monitor/watch-buttons.js monitor/janitor.js monitor/verify.js monitor/archive/bak/code-before-plugin/
   cp <repo>/examples/demo/shims/*.js monitor/
   ```
   Set `AGENTDESK_DIR` in each shim to `<repo>`.
8. Start the new one: `node <repo>/plugin/cli/agentdesk.js start` (server and janitor watcher).
9. Arm the button watcher again: `node <repo>/plugin/cli/agentdesk.js watch --once` (or `node monitor/watch-buttons.js --once`) with Bash `run_in_background`.

### 4. Enable the plugin for this project

10. Trial first, no settings changed: start the session with `claude --plugin-dir <repo>/plugin`.
11. To keep it, from the project root:
    ```
    claude plugin marketplace add <repo> --scope local
    claude plugin install agentdesk@agentdesk-local --scope local
    ```
    Do not enable it in `~/.claude/settings.json`: a monitor belongs to one project.

### 5. Check

12. `http://127.0.0.1:<port>` loads with the same counts as before; an open tab reloads itself.
13. `curl -s 127.0.0.1:<port>/api/whoami` names the project and its root.
14. Dispatch one small agent with `TASK-n` at the start of its description: its row appears under the agents list by itself and turns to done when it hands back. `<stateDir>/logs/hooks.log` does not exist or is empty.
15. Click one button on the page (defer and restore a card): the watcher prints it.
16. Run one task gate: the live test view shows it, and `<stateDir>/checks.json` records it.

### 6. After

17. Update the project's instructions (`CLAUDE.md`, agent briefs): agents are recorded automatically, so recording them by hand becomes "correct an agent row with `monitor_agent` only when a hook cannot know (failed, stopped)". The feed, card and deploy commands keep working as written; the MCP tools are the shorter way.
18. A project test that checked its test-name map runs as
    `MONITOR_CONFIG=.claude/monitor.json TEST_DIR=<the project's test folder> node --test <repo>/test/test-names.test.js`.

### Rollback

Stop the new server and janitor (`node <repo>/plugin/cli/agentdesk.js stop`), then:
```
rm monitor/server.js monitor/agent.js monitor/feed.js monitor/state-set.js monitor/record-deploy.js monitor/watch-buttons.js monitor/janitor.js monitor/verify.js
mv monitor/archive/bak/code-before-plugin/* monitor/
```
and start the old server. The state stays readable by the old code: the new code only adds fields to agent rows (`agentId`, `agentType`, `session`, `recordedBy`, `lastMessage`) and new files (`hook-launches.json`, `run/`, `usage.json`). Uninstall the plugin (`claude plugin uninstall agentdesk@agentdesk-local --scope local`) so hooks stop writing.

### Differences after the switch

- Agent row ids written by hooks look like `exec-task-12-a1b2c3` (role, task, first characters of the harness agent id).
- A gate started by the old `verify.js` during the switch is still shown (it writes the same lock files), which is one more reason to switch when no gate runs.
- The `deploy` command refuses a missing release, commit or backup stamp instead of writing an empty record.
