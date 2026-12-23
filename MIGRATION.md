# Migration

## From 0.2.x to 1.0.0

Your tasks, decisions, cards, feed, `.claude/monitor.json` and state folder stay as they are: there is nothing to convert. When no gate or deploy is running:

1. Update, in your own terminal, from the project root. `claude plugin list` shows the name you have, `agentdesk-local` for an install from before 1.0.0:

   ```
   claude plugin marketplace update agentdesk-local
   claude plugin update agentdesk@agentdesk-local --scope local
   ```

   Without the first line the second may answer that you already have the latest version, when Claude Code fetched the list a short while ago.
2. Restart Claude Code, then run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder.
3. If you added the optional permission rule that ends in `watch --once`, change the version in its path to the one you now have (`claude plugin list` shows it).

Then, only where it applies to you:

- You add AgentDesk to another project, or share the plugin's entry in `.claude/settings.json`: [move to the new marketplace name](#the-marketplace-is-now-agentdesk).
- A script of yours reads exit codes or sets the variables: [exit codes and variable names](#100-exit-codes-and-variable-names).
- You come from 0.2.52 or older: [decision status and worktrees](#0253-decision-status-and-worktrees).
- You come from 0.2.51 or older: [the `agentdesk` command left the PATH](#the-agentdesk-command-left-the-path).

## The marketplace is now `agentdesk`

Up to 0.2.53 the marketplace was called `agentdesk-local`, and the plugin was installed as `agentdesk@agentdesk-local`. From 1.0.0 on it is `agentdesk@agentdesk`. `claude plugin list` shows which one you have.

**An install under the old name does not break.** It stays on, and it goes on getting new versions, by hand or with auto-update, under its old name. Three things do need the new name:

- **AgentDesk in one more project on the same computer.** `marketplace add m-desouki/AgentDesk` answers that `agentdesk-local` is "already on disk" and adds nothing, so `install agentdesk@agentdesk` fails. There, run only the first two commands below.
- **A `.claude/settings.json` that you share in the repository.** On a computer that does not have AgentDesk yet, the old name in it finds nothing. Move the project and commit the file.
- The guides, which show only the new name.

Move when no gate or deploy is running, in your own terminal. Tasks, decisions, cards, the feed, `.claude/monitor.json` and the state folder are not touched. Keep the order: the project is never without the plugin.

**One project.** From its main folder:

```
claude plugin marketplace add "m-desouki/AgentDesk#main" --scope local
claude plugin install agentdesk@agentdesk --scope local
claude plugin uninstall agentdesk@agentdesk-local --scope local
claude plugin marketplace remove agentdesk-local
```

`#main` is needed: without it Claude Code takes the repository for the marketplace it already has. **The last line uninstalls the old name from every project on the computer**, so run it only when no other project uses it.

**Several projects.** Once, in any folder:

```
claude plugin marketplace add m-desouki/AgentDesk
```

It must answer that `agentdesk-local` is "already on disk — declared in user settings". That keeps the old name working in the projects you have not moved yet. If it answers anything else, stop, and move each project with the first three lines above only. Then, in the main folder of each project, one after the other or on different days:

```
claude plugin marketplace add "m-desouki/AgentDesk#main" --scope local
claude plugin install agentdesk@agentdesk --scope local
claude plugin uninstall agentdesk@agentdesk-local --scope local
claude plugin marketplace remove agentdesk-local --scope local
```

And once, after the last project:

```
claude plugin marketplace remove agentdesk-local
```

**Another scope.** If `claude plugin list` shows `project` or `user`, write that in place of `local` in every line that has a scope. For `user`, use the four lines for one project.

**Then, in each project you moved:**

1. Restart Claude Code, and run `/agentdesk:stop` and `/agentdesk:start`. The running monitor still works from the old name's folder, which Claude Code deletes about two weeks after the uninstall. `/agentdesk:status` says so until you restart it.
2. If you had auto-update on, turn it on again for `agentdesk` in the **Marketplaces** tab of `/plugin`: the setting belongs to the marketplace.
3. If you added the optional permission rule that ends in `watch --once`, replace it with the one in the [README](README.md#install): its path holds the marketplace's name and the version. The rule for the monitor's tools stays as it is.

If both names are on in one project for a while, Claude Code runs the hooks of one of them only.

**From a clone.** The old name goes on working after a `git pull`, so you can leave it. To move, uninstall it in every project, remove the marketplace once, then add and install in every project:

```
claude plugin uninstall agentdesk@agentdesk-local --scope local
claude plugin marketplace remove agentdesk-local
claude plugin marketplace add <clone> --scope local
claude plugin install agentdesk@agentdesk --scope local
```

In every project but the one where you ran the `remove` line, delete two things from `.claude/settings.local.json`: the `agentdesk-local` entry under `extraKnownMarketplaces`, and the `agentdesk@agentdesk-local` line under `enabledPlugins`.

To go back to the old name, install version 0.2.53 by its tag: the next section.

## Going back to an earlier version

Version tags start at `v0.2.52`: that one and any later version can be installed again by its tag. In your own terminal, from the project root. **The tags `v0.2.52` and `v0.2.53` still carry the marketplace's old name**, so the commands depend on the name you have (`claude plugin list`).

**You have `agentdesk@agentdesk`, and go back to 0.2.52 or 0.2.53:**

```
claude plugin marketplace add "m-desouki/AgentDesk#v0.2.53" --scope local
claude plugin install agentdesk@agentdesk-local --scope local
claude plugin uninstall agentdesk@agentdesk --scope local
```

Only this project goes back. To return to the newest version (the last line uninstalls the old name from every project: skip it while another one uses it):

```
claude plugin install agentdesk@agentdesk --scope local
claude plugin uninstall agentdesk@agentdesk-local --scope local
claude plugin marketplace remove agentdesk-local
```

**You have `agentdesk@agentdesk-local`, and go back to 0.2.52 or 0.2.53:**

```
claude plugin marketplace add "m-desouki/AgentDesk#v0.2.52" --scope local
claude plugin update agentdesk@agentdesk-local --scope local
```

The first line points the marketplace you already have at the tag; the second moves the project to that version, although it is called "update". To return to the newest version, which has the new name:

```
claude plugin marketplace add m-desouki/AgentDesk --scope local
claude plugin install agentdesk@agentdesk --scope local
claude plugin uninstall agentdesk@agentdesk-local --scope local
```

**You have `agentdesk@agentdesk`, and go back to a version after 0.2.53:** the same two lines with that version's tag and `agentdesk@agentdesk`. To return, `marketplace add m-desouki/AgentDesk` without a tag and the same `update` line.

Every time, restart Claude Code, then run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder.

- **A tag holds for the whole computer** and for every project under the same name: each goes to that version at its next update, and no newer version arrives while the tag is set.
- Do not remove a marketplace that a project still uses: that uninstalls AgentDesk from every project under that name.
- Going from 0.2.53 to 0.2.52, decisions you answered stay closed.

If you installed from a clone, check out the tag there (`git -C <clone> fetch --tags`, then `git -C <clone> checkout v0.2.52`) and run the `plugin update` line with the name you have. `git -C <clone> checkout main` returns.

## 1.0.0: exit codes and variable names

The page, the hooks and the slash commands need nothing from you. This is for scripts and notes of your own.

**Exit codes.** Each number now has one meaning: 1 failed, 2 wrong usage or no config, 3 another program holds the port, 4 no server runs.

| Case | before | now |
| --- | --- | --- |
| `status` when no server runs | 2 | 4 |
| Wrong usage of a command | 1 | 2 |
| `start`, `stop`, `status` and the like with no config, or a broken one | 1 | 2 |
| `stop` when another program holds the port | 0 | 3 |

A script that treats any code but 0 as a failure needs no change, except that `stop` can now fail. The whole table is in the [reference](docs/REFERENCE.md#exit-codes).

**Variable names.** The variables you set start with `AGENTDESK_`. The old names are still read, and the new one wins when both are set:

| Old | New |
| --- | --- |
| `VERIFY_*` | `AGENTDESK_GATE_*` (`VERIFY_TIMEOUT_S` is `AGENTDESK_GATE_TIMEOUT_S`) |
| `MONITOR_CONFIG` | `AGENTDESK_CONFIG` |
| `MONITOR_TRANSCRIPTS_DIR` | `AGENTDESK_TRANSCRIPTS_DIR` (neither has an effect after 1.1.0) |

An earlier version reads the old names only. Keep them in a script that must also work after [going back](#going-back-to-an-earlier-version).

## 0.2.53: decision status and worktrees

Only scripts and notes of your own can be affected; the page, the hooks and the commands read both forms.

- A decision answered on the page now has the status `accepted: <option>` in `backlog/decisions/`. Decisions answered before stay `accepted`. With Backlog.md 2 (AgentDesk 1.0.1 or later) the status is the word alone, `accepted` or `rejected`, and the option is in the decision's "Decision" section. A script that compares the status with `accepted` should test how it begins. A long option is folded over several lines in the file, as YAML allows, so read it with a YAML parser.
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
| `sandbox.excludedCommands` entries that name `agentdesk` | They match nothing: the command is tried in the sandbox, and if it is blocked Claude asks to run it outside the sandbox ([who approves that](plugin/README.md#the-sandbox)) | Delete them |
| Scripts, `package.json`, git hooks, deploy scripts, cron: `agentdesk deploy …`, `<clone>/plugin/bin/agentdesk`, `<clone>/plugin/bin/dockstrator` | "command not found" | With a clone, `node <clone>/plugin/cli/agentdesk.js …`. Otherwise use the function below inside the script |
| Entries you wrote yourself in `.claude/launch.json` that run `agentdesk serve` | The entry does not start | The same change. The entry AgentDesk keeps there holds only a URL |
| `gate.jobCommands` patterns that contain `agentdesk` | The pattern may not match the new form | Delete it: gates started through AgentDesk record themselves |
| Your own terminal, shell aliases | It never had the command, unless you added it | The function in the [guide, step 3](docs/GUIDE.md#step-3-optional-the-command-in-your-own-terminal) |

Shims that call `plugin/monitor/*.js` (as in `examples/demo/shims/`) are not affected.

A session that was open during the update keeps the old version until you restart it. Rollback: [go back to an earlier version](#going-back-to-an-earlier-version); no data changed. Versions before 0.2.52 have no tag.

## dockstrator → AgentDesk

Version 0.2.0 renames the plugin, the marketplace, the command and the MCP tools. The state folder, the config file (`.claude/monitor.json`), the port and every file name inside the state folder stay as they are, so nothing in a project's data has to be converted.

| | before | after |
|---|---|---|
| Plugin | `dockstrator` | `agentdesk` |
| Marketplace | `dockstrator-local` | `agentdesk-local` (now `agentdesk`, see above) |
| Settings key | `dockstrator@dockstrator-local` | `agentdesk@agentdesk-local` (now `agentdesk@agentdesk`) |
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
   git -C <repo> pull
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
   claude plugin install agentdesk@agentdesk --scope local
   ```
5. Check the project's `.claude/settings.local.json` (or `.claude/settings.json`, wherever the plugin was enabled). It must have the new keys and none of the old ones:
   ```json
   {
     "extraKnownMarketplaces": {
       "agentdesk": { "source": { "source": "directory", "path": "<repo>" } }
     },
     "enabledPlugins": { "agentdesk@agentdesk": true }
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
    claude plugin install agentdesk@agentdesk --scope local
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
    `AGENTDESK_CONFIG=.claude/monitor.json TEST_DIR=<the project's test folder> node --test <repo>/test/test-names.test.js`.

### Rollback

Stop the new server and janitor (`node <repo>/plugin/cli/agentdesk.js stop`), then:
```
rm monitor/server.js monitor/agent.js monitor/feed.js monitor/state-set.js monitor/record-deploy.js monitor/watch-buttons.js monitor/janitor.js monitor/verify.js
mv monitor/archive/bak/code-before-plugin/* monitor/
```
and start the old server. The state stays readable by the old code: the new code only adds fields to agent rows (`agentId`, `agentType`, `session`, `recordedBy`) and new files (`hook-launches.json`, `run/`, `usage.json`). Uninstall the plugin (`claude plugin uninstall agentdesk@agentdesk --scope local`) so hooks stop writing.

### Differences after the switch

- Agent row ids written by hooks look like `exec-task-12-a1b2c3` (role, task, first characters of the harness agent id).
- A gate started by the old `verify.js` during the switch is still shown (it writes the same lock files), which is one more reason to switch when no gate runs.
- The `deploy` command refuses a missing release, commit or backup stamp instead of writing an empty record.
