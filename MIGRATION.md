# Migration

## Going back to an earlier version

Every release from 1.0.0 on has a tag, such as `v1.8.2`, and can be installed again by it. In your own terminal, from the project root, with the tag you want:

```
claude plugin marketplace add "m-desouki/AgentDesk#v1.8.2" --scope local
claude plugin update agentdesk@agentdesk --scope local
```

The first line points the marketplace you already have at the tag; the second moves the project to that version, although it is called "update". To return to the newest version:

```
claude plugin marketplace add m-desouki/AgentDesk --scope local
claude plugin update agentdesk@agentdesk --scope local
```

Every time, restart Claude Code, then run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder.

- **A tag holds for the whole computer** and for every project under the same name: each goes to that version at its next update, and no newer version arrives while the tag is set.
- Do not remove a marketplace that a project still uses: that uninstalls AgentDesk from every project under that name.

If you installed from a clone, check out the tag there (`git -C <clone> fetch --tags`, then `git -C <clone> checkout v1.8.2`) and run the `plugin update` line. `git -C <clone> checkout main` returns.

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
