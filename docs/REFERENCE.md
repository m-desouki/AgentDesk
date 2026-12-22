# AgentDesk reference

[العربية](ar/REFERENCE.md) · [README](../README.md) · [Guide](GUIDE.md)

1. [The config file](#1-the-config-file)
2. [Commands](#2-commands)
3. [Slash commands and the skill](#3-slash-commands-and-the-skill)
4. [MCP tools](#4-mcp-tools)
5. [Environment variables](#5-environment-variables)
6. [Local HTTP endpoints](#6-local-http-endpoints)

## 1. The config file

`<project root>/.claude/monitor.json`. One project, one file. Only `name` and `port` are required.

Paths are relative to the project root (the folder that holds `.claude/`), except `backlogDir` and `gate.testDir`, which are relative to `repo`. `repo`, `worktreesDir`, `stateDir`, `archiveDir`, `backlogDir`, `gate.testDir`, `gate.testNames`, `usage.pricesFile` and `pages.map` must stay inside the project root (`repo` and `worktreesDir` since 0.2.1). Symlinks are followed before this check (since 0.2.45): a folder that leads out, or a link inside the state or archive folder where the monitor writes that does, is refused with the reason. A file named by `MONITOR_CONFIG` is not limited. The home folder and the disk root are refused as a project root. A change to the file takes effect when the server is restarted (`agentdesk stop`, `agentdesk start`); commands read it on every run.

The numbers of `scheduler` and `requests.staleAfterHours` may also be written as strings (`"10"`): they count as those numbers. A scheduler number that is not a number, or out of its range, falls back to its default.

A complete example is in [`examples/demo/monitor.json`](../examples/demo/monitor.json).

### Top level

| Key | Type | Default | Example | Meaning |
| --- | --- | --- | --- | --- |
| `name` | string, required | none | `"my-app"` | The project's name, shown in command output and used in the default title |
| `port` | integer 1024-65535, required | none | `6400` | The project's own port. The server binds `127.0.0.1` only. No two projects may share one |
| `title` | string | `"AgentDesk - <name>"` | `"AgentDesk - My app"` | The browser tab title |
| `language` | `"en"` or `"ar"` | `"en"` | `"ar"` | Default language of the page (each viewer can switch), and the language of feed lines the janitor and the state guard write. Any other value counts as `en` |
| `openInBrowser` | boolean | `true` | `false` | `true`: `init` and `start` keep an entry for the monitor in `.claude/launch.json`, and at session start the session is asked to open the page in the Claude desktop app's browser pane. `false` turns both off |
| `repo` | path | `"."` | `"app"` | The main git checkout, if it is not the project root |
| `backlogDir` | path, relative to `repo` | `"backlog"` | `"docs/backlog"` | The Backlog.md folder |
| `worktreesDir` | path | `"worktrees"` | `"wt"` | Where task worktrees live. A folder named `TASK-12` there belongs to that task |
| `mainBranch` | string | `"main"` | `"trunk"` | The branch merges land on |
| `stateDir` | path | `".monitor/state"` | `"monitor/state"` | The state folder ([guide, section 10](GUIDE.md#10-the-state-folder-file-by-file)) |
| `archiveDir` | path | `archive` beside the state folder (`.monitor/archive`) | `"monitor/archive"` | Where old feed entries, requests and records are moved |
| `protectedPorts` | list of ports | `[]` | `[6420]` | Extra ports the janitor never touches, for example a Backlog.md board. The project's own port is always protected |
| `permanentWorktrees` | list of names | `[]` | `["deploy"]` | Worktree folders that are never removed and never listed as agents |
| `remoteHosts` | list of host names | `[]` | `["app.example.com"]` | A background job whose command mentions one of these hosts is shown with the server (Linux) icon instead of the local one. Deploy rows, `systemd-run` jobs and commands that use `ssh`, `scp`, `sftp` or `rsync` to a remote host are always shown as server jobs |

### `gate`

| Key | Type | Default | Example | Meaning |
| --- | --- | --- | --- | --- |
| `gate.lanes.full.command` | string | `"npm run verify"` | `"npm test"` | The command of the full gate (`MAIN` and any id that is not a task) |
| `gate.lanes.fast.command` | string | no fast lane | `"npm run test:fast"` | Optional faster command for `TASK-n` gates |
| `gate.lanes.<lane>.usualSeconds` | number | `300` (`360` for the built-in full lane) | `40` | How long the lane usually takes, for the time bar. Only a starting value: after 3 passed runs the median of the last 5 is used |
| `gate.lanes.<lane>.requiresScript` | string | `""` | `"test:fast"` | An npm script that must exist in the checkout for this lane to run. If it is missing, the full lane runs |
| `gate.lanes.<lane>.planCommand` | string | `""` | `"node scripts/test-lane.js plan touched"` | Run in the checkout before a non-full lane. Its last stdout line is `{"browserFiles": [...]}`. A non-empty list, or a plan that cannot be read, makes the gate take the project's browser lock: it waits for a running full gate (`waiting for browser lock (MAIN running)`), and a full gate waits for it. Gates with an empty list, or with no planCommand, take no browser lock |
| `gate.lanes.<lane>.explain` | string | `""` | `"Lint and unit tests"` | A free description of the lane, returned by `/api/gates` |
| `gate.testDir` | path, relative to `repo` | `"test"` | `"tests"` | The test folder, used to count tests |
| `gate.jobCommands` | list of strings | `[]` | `["\\bpnpm (run )?test\\b", "\\bpytest\\b"]` | Regular expressions for the project's own gate commands. A background Bash command of the main session that matches one becomes a gate row on the monitor, like `agentdesk gate MAIN` (since 0.2.1). It records the job only; the gate counters still come from `agentdesk gate` |
| `gate.testNames` | path | none | `"test-names.json"` | A `{ "file.test.js": "Readable name" }` map for the live test view. Files not in it get a name generated from the file name |
| `gate.timeoutSeconds` | number, `0` = no limit | `3600` | `1800` | A gate that runs longer is stopped and fails |
| `gate.streamEvents` | `true`, `false` | `true` | `false` | The gate prints `GATE-STEP` / `GATE-FAIL` / `GATE-DONE` event lines besides its output (since 0.2.2). `--no-stream` turns them off for one run; `--events-only` always prints them |
| `gate.killGuard` | `"block"`, `"warn"`, `"off"` | `"block"` | `"warn"` | What the kill guard does while a gate runs |
| `gate.checkoutGuard` | `"block"`, `"warn"`, `"off"` | `"block"` | `"warn"` | What the checkout guard does with `git checkout`/`switch`/`reset --hard`/`merge`/`rebase`/`pull` in a checkout a gate is testing |

Only the two lanes `fast` and `full` are allowed.

### `deploy`

| Key | Type | Default | Example | Meaning |
| --- | --- | --- | --- | --- |
| `deploy.backupPattern` | string with `{stamp}` | `""` | `"backups/before-deploy-{stamp}.sql.gz"` | If set, every deploy record must come with a backup stamp, and the record stores the pattern with the stamp filled in |

### `janitor`

| Key | Type | Default | Example | Meaning |
| --- | --- | --- | --- | --- |
| `janitor.enabled` | boolean | `true` | `false` | `false` turns the [janitor](JANITOR.md) off: no watcher, no cleanup before a gate, and `janitor --apply` closes nothing. The dry run still works. Run `start` after changing it. Anything but `true` or `false` is a config error |
| `janitor.unscopedKinds` | list of `"chrome"`, `"sim"`, `"emulator"` | `[]` | `["chrome"]` | Kinds the janitor may close from the project's claims registry even when no live ancestor ties them to the project. Without the opt-in only a live ancestor counts |
| `janitor.mainCheckoutGateOnly` | boolean | `false` | `true` | `true`: only gates run a dev server in the main checkout, so a leftover there is closed whatever its age. `false`: a dev server in the main checkout is never closed, only asked about |
| `janitor.fixtureScripts` | list of paths | `["scripts/qa-fixture-server.js"]` | `["tools/fixture.js"]` | Scripts the janitor recognises as a test fixture server |
| `janitor.nextLauncherScripts` | list of paths | `["scripts/start-next.js"]` | `[]` | Scripts that run Next.js in-process |
| `janitor.plumbingScripts` | list of paths | `["scripts/test-lane.js", "scripts/test-mariadb-isolated.js"]` | `["scripts/run-tests.js"]` | Wrappers that only start other things; skipped when looking for a process's owner |
| `janitor.disposableIgnored` | list of names | `[]`, added to the built-in list | `["runtime"]` | Ignored files that may be lost with a merged worktree. Built in: `node_modules`, `.next`, `dist`, `build`, `out`, `coverage`, `.turbo`, `.cache`, `.DS_Store`. Any other ignored file blocks the worktree's removal |

### `scheduler`

The list [Ready now](GUIDE.md#ready-now). A number outside its range, or not a number, falls back to the default; an unknown `mode` is a config error. The keys of older versions (`intervalSeconds`, `loadHard`, `maxGates`, `batchMax`, `timeCapMs`, `impact`, `budget`, `costPerRun`, `areaPaths`, `learning`) are ignored, without an error.

| Key | Type | Default | Range | Meaning |
| --- | --- | --- | --- | --- |
| `scheduler.mode` | `"suggest"`, `"off"` | `"suggest"` | | `off`: no list (the expected finish is still shown) |
| `scheduler.loadStart` | number | the machine's core count | 0.5-1000 | The load from which a warning shows. It never empties the list |
| `scheduler.maxHeavy` | number | `3` | 0-16 | The usual number of Opus and Fable agents at once, shown as room. It holds nothing back |

### `requests`, `usage`, `pages`

| Key | Type | Default | Example | Meaning |
| --- | --- | --- | --- | --- |
| `requests.staleAfterHours` | number above 0 | `6` | `12` | A click left unanswered this long is listed as stale and stops blocking its card: a new click replaces it |
| `ownerSteps` | boolean or object | `true` | `false` | The Stop hook's check for things the closing message leaves with the owner: a step, something waiting on them or an offer with no card, and work left for later with no task. `false` or `{ "enabled": false }` turns it off |
| `ownerSteps.verbs` | `{ "ar": [...], "en": [...] }` | none | `{ "en": ["reboot"] }` | Verbs added to the built-in step verbs (a line's first word must be one of them) |
| `ownerSteps.skipVerbs` | `{ "ar": [...], "en": [...] }` | none | `{ "en": ["keep"] }` | Built-in step verbs that never count in this project |
| `dispatchReminder` | boolean or object | `true` | `false` | The reminder to a main session that edits project files itself instead of giving the work to an agent, at most once per 30 minutes a session. `false` or `{ "enabled": false }` turns it off |
| `coordinatorReminders` | boolean or object | `true` | `false` | The reminders to the main session about a task status that does not match who works on it, `git stash` in a repository with several worktrees, and new errors in `logs/hooks.log`. Each is said once and blocks nothing. `false` or `{ "enabled": false }` turns them all off |
| `usage.enabled` | boolean | `true` | `false` | Count tokens per model |
| `usage.pricesFile` | path | none | `"prices.json"` | A local price file in LiteLLM's format, for a cost estimate ([USAGE.md](USAGE.md)) |
| `pricing` | `false`, or an object | `{}` (the built-in list prices) | `{ "claude-opus-5-5": { "input": 4, "output": 20, "cacheWrite": 5, "cacheRead": 0.2 } }` | Prices for the cost estimate, in US dollars per million tokens, per model id. An entry replaces the built-in price of that model or adds a model; all four numbers are required. `false` turns the estimate off. Wins over `usage.pricesFile` |
| `notifications` | boolean | `true` | `false` | `false` removes the desktop-notification bell from the page |
| `net.enabled` | boolean | `true` | `false` | `false` (or `"net": false`) stops the internet check, and its icon in the header chip stays dim. While it is on, the monitor sends one ICMP `ping` to 1.1.1.1 every 10 seconds; nothing else leaves the machine |
| `pages.map` | path | none | `"map.html"` | An optional extra page of your own, served at `/map` ([example](../examples/demo/map.html)) |

One more key, `root`, is accepted only in a file named by `MONITOR_CONFIG`: it sets the project root when the config file lives elsewhere (tests, replay instances).

## 2. Commands

The command is a script inside the plugin: `node "<plugin folder>/cli/agentdesk.js" <command> [args]`. It is not on the PATH. Claude gets the full path at session start, and `/agentdesk:status` prints it. The table writes it as `agentdesk <command>`, the name of the [shell function for your own terminal](GUIDE.md#step-3-optional-the-command-in-your-own-terminal). Every command acts on the project that owns the working directory. If the command sandbox blocks one of them, you decide whether it may run outside the sandbox.

| Command | What it does | Example |
| --- | --- | --- |
| `init --name <name> --port <port> [--repo <dir>] [--title "<title>"] [--language ar\|en]` | Creates `.claude/monitor.json` in the current folder. The port must be from 1024 to 65535 and not taken: init refuses a port that a program listens on or that the config of a folder beside this one names (a sibling project that is not running now), and names a free port to use instead. Its `existing work:` line counts what the project already has; the first session records it | `agentdesk init --name my-app --port 6400 --language en` |
| `start` | Starts the server and the janitor watcher, detached. With `janitor.enabled` `false`, starts the server only and stops a watcher that still runs. Refuses a port held by something else, and refuses to start inside a sandbox that blocks `ps`. When the server already runs and is older than the plugin, names both versions and the restart command | `agentdesk start` |
| `stop [--from-worktree]` | Stops what `start` started for this project, and nothing else. From inside a git worktree it refuses and names the project, port and folder it would act on; `--from-worktree` does it on purpose | `agentdesk stop` |
| `restart [--from-worktree]` | `stop`, then `start`, then waits until the page's data answers. Refuses while a gate of the project runs, and from a worktree like `stop` | `agentdesk restart` |
| `status` | Project, root, config, state folder, URL, whether the server and janitor run (`off` when `janitor.enabled` is `false`), both versions when the server is older than the plugin, open and stale requests. Exit code 0 when this project's server runs, 2 when no server runs, 3 when another program holds the port (`PORT CONFLICT`) | `agentdesk status` |
| `bind [project folder]`, `unbind` | Only inside a Claude Code session: makes this one session use another project's monitor, or its folder's again. `bind` alone shows which one it uses. Refused when `MONITOR_CONFIG` is set. See [the guide](GUIDE.md#one-session-for-another-projects-monitor) | `agentdesk bind ~/work/other-project` |
| `diagnostics` | The text a problem report can carry: versions, logged errors, totals and one line per task, in numbers and fixed words. When the server does not answer: versions, process and port state, and logged errors | `agentdesk diagnostics` |
| `survey [--json\|--done]` | What the project already has, read-only: open tasks and the statuses git contradicts, unmerged branches, worktrees, uncommitted changes, stashes, open points of plan files, and which tasks hold each already. Without git: the tasks and the plan files. `--json` adds the `evidence` text of each finding. `--done` writes nothing but the marker that the existing work is recorded | `agentdesk survey` |
| `serve` | Runs the server in the foreground | `agentdesk serve` |
| `watch` | Prints your clicks as they arrive (`NEW`, `OPEN`, `DONE`, `UNVERIFIED` lines), one line each: `NEW <id> <type> <target> <choice> "<note>"`, plus ` note: "<typed note>"` when an option was picked with a note, and `NEW <id> note <decision> "<typed note>"` for a note sent alone. Text is a JSON string, so a line break shows as `\n`. `--once`: waits until at least one request is pending (including ones pending at start), prints the batch and exits 0; run it with Bash `run_in_background` and again after each batch. Without `--once` it streams and never exits by itself | `agentdesk watch --once` |
| `feed "<text>" [--kind info\|done\|warn\|need] [--ref <id>]` | Posts one feed line, at most 300 characters. Text after a lone `--` is text whatever it looks like | `agentdesk feed "TASK-12 merged" --kind done --ref TASK-12` |
| `card decision '<json>'` | Creates a decision card (needs the `backlog` command). Prints the new id. Every `card` command refuses a field it does not know and names the ones it has | `agentdesk card decision '{"title":"Which chart library?","summary":"Two charts are needed.","options":[{"label":"Small SVG helper","effect":"No dependency"},{"label":"Full library","effect":"Adds 60 KB"}],"recommend":"Small SVG helper"}'` |
| `card details '<json>'` | Writes the explanation of an existing decision, task or draft. A `DRAFT-n` also needs its exact `title` | `agentdesk card details '{"id":"TASK-12","summary":"…","options":[],"recommend":"…"}'` |
| `card suggestion-start '<json>'` | Turns a suggestion draft into a task and prints the new task id | `agentdesk card suggestion-start '{"id":"DRAFT-3"}'` |
| `card action-open '<json>'` | Opens a step card, or a question with `"question": true`. Fields: `id`, `title`, `detail`, `command`, `risk`, `question`, `delegatable` | `agentdesk card action-open '{"id":"renew-key","title":"Renew the staging API key","detail":"…","risk":"Staging stops on Friday","delegatable":false}'` |
| `card action-done '<json>'` | Closes a step card | `agentdesk card action-done '{"id":"renew-key"}'` |
| `card request-close '<json>'` | Answers a click: `picked`, then `done` or `rejected`, with a short message | `agentdesk card request-close '{"id":"9c1d…","status":"done","message":"Started TASK-12"}'` |
| `gate <TASK-n\|MAIN> [checkout] [--no-stream\|--events-only]` | Runs the gate and records it. Exit code 0 on a pass. Prints `GATE-STEP <step>`, `GATE-FAIL <lane> <file>:<line> <test name>` and `GATE-DONE passed\|failed <seconds>` lines (since 0.2.2); `--events-only` prints only those on stdout and the rest on stderr, for the Monitor tool; `--no-stream` prints none | `agentdesk gate TASK-12 worktrees/TASK-12` |
| `deploy <release> <commit> [backupStamp]` | Records a finished deploy | `agentdesk deploy 2026-11-19-main abc1234` |
| `janitor [--apply\|--watch] [--from-worktree]` | Dry run by default; `--apply` closes leftovers; `--watch` repeats every 5 minutes. With `janitor.enabled` `false` only the dry run does anything. `--apply` and `--watch` refuse from a worktree like `stop` | `agentdesk janitor --apply` |
| `janitor --claim <pid\|udid> [--note "who"]` | Records that this project started a process or simulator | `agentdesk janitor --claim 43122 --note "TASK-12 browser test"` |
| `agent <id> <role> <status> [task] ["note"] [--model m]` | Sets an agent row by hand. Roles: `planner`, `executor`, `reviewer`, `researcher`. Statuses: `working`, `done`, `failed`, `stopped` | `agentdesk agent exec-task-12-a1b2c3 executor stopped TASK-12 "cancelled"` |
| `agent <id>\|--row <rowKey>\|--task TASK-n\|--agent <agentId>\|--match "<words>" [--progress <0-100>] [--step "<now doing>"] [--expect <1-360>] [--waiting-on TASK-n\|none] [--add-task TASK-n] [--verdict pass\|changes]` | Reports on an existing row; give at least one of the options. `--add-task` puts another task on a working agent's row. `--row` takes the row key the plugin added to the end of the agent's prompt (`AgentDesk row key: r-…`) and wins over `--task` / `--agent` / `--match` given with it. `--task` finds the newest working agent of the task, `--match` the one working row whose note contains the words. `--progress` and `--step` replace the page's own estimate (marked ≈); `--expect` sets the run's expected minutes; `--waiting-on` says which task this one waits on; `--verdict` records a reviewer's verdict (reviewer rows only) | `agentdesk agent --task TASK-12 --progress 40 --step "writing the tests"` |
| `ready-stats [--days 14] [--json]` | How well "Ready now" matched what started: starts in its top three, wrong lines, and starts after the coordinator read it | `agentdesk ready-stats` |
| `usage [--json\|--no-scan\|--reset]` | Tokens per model, with an estimated cost at API list prices. `--reset` counts again from the transcripts that still exist | `agentdesk usage --json` |
| `state-set <file> <key> '<json>'` | A locked edit of a state file (`agents`, `details`, `user-actions`, `deploy`, `checks`, `gate-cache`). Also `--patch <key.field> '<json>'` and `--delete <key>`. A last resort | `agentdesk state-set user-actions --patch renew-key.title '"Renew the key today"'` |
| `help` | Lists the commands | `agentdesk help` |

Two helper scripts in the repository, not part of the plugin:

| Script | What it does |
| --- | --- |
| `node scripts/make-demo.js <new folder> [--port n] [--language en\|ar]` | Builds a made-up project to look at the page with |
| `scripts/export-clean.sh [target] [ref]` | Copies the tracked files into a new folder with a single commit and a neutral author, and checks the copy for things that must not be published |

## 3. Slash commands and the skill

| Name | What it does |
| --- | --- |
| `/agentdesk:init <name> <port>` | Runs `agentdesk init`, shows the file, what to adjust and what the project already has |
| `/agentdesk:start` | Starts the monitor and arms the button watcher. The first time in a project with work under way it also records that work |
| `/agentdesk:status` | Reports `agentdesk status` |
| `/agentdesk:stop` | Stops the monitor and the watcher task |
| Skill `agentdesk:coordinator` | The coordinator's procedure: session start, taking over existing work, agents, the pipeline, feed lines, cards, closing requests, the janitor after each hand-back. Project rules in `CLAUDE.md` win over it |

## 4. MCP tools

The plugin's MCP server is named `monitor`, so a tool's full name is `mcp__plugin_agentdesk_monitor__<tool>`. Each tool acts on the session's project and returns an error in a project without a config.

| Tool | Arguments (required in bold) | What it does |
| --- | --- | --- |
| `monitor_status` | none | Project, URL, root, state folder, ids of working agents, `openRequests`, `staleRequests`, and `next`: the list "Ready now" in short (ready, waiting and for what, idle over 6 hours, room) |
| `monitor_feed` | **`text`**, `kind` (`info`, `done`, `warn`, `need`), `ref` | Posts one feed line |
| `monitor_agents` | none | The 40 most recent agent rows, working ones first |
| `monitor_agent` | `id` or `agentId`; **`role`** and **`status`**, or `addTask` (`TASK-n`) alone; `task`, `note`, `model`, `expectedMinutes` (1-360), `waitingOn` (`TASK-n` or `none`) | Corrects or completes an agent row: what hooks cannot know (failed, stopped, the task it now waits on). `addTask`: another task a working agent was given; both then count as being worked on |
| `monitor_progress` | `progress` (0-100), `expectedMinutes` (1-360) and/or `waitingOn` (`TASK-n` or `none`), `row` or one of `id` / `agentId` / `task` / `match`, `step` | An agent's own progress and what it is doing now; the page shows it instead of its estimate. `row`: the row key at the end of the agent's prompt; it wins over `task` and `match`, which are used only when no row has it. `expectedMinutes`: the run's expected time, set by the coordinator. `waitingOn`: the task this one waits on once its own work is done (also on a finished row) |
| `monitor_review_verdict` | **`verdict`** (`pass`, `changes`), one of `id` / `agentId` / `task` / `match` | Records a reviewer's verdict on its row: `changes` sends the task back to a fix |
| `monitor_decision_create` | **`title`**, **`summary`**, `options` (`[{label, effect}]`), `combinable`, `recommend` | Creates a decision card. `combinable: true` only when you may take all the options together: the card then has an "All" button. Default: no button |
| `monitor_card_details` | **`id`**, **`summary`**, `options`, `combinable`, `recommend`, `title` (for a `DRAFT-n`) | Writes the explanation of a decision, task or draft |
| `monitor_suggestion_start` | **`id`** (`DRAFT-n`), `title` | Turns a suggestion into a task and returns the `TASK-n` |
| `monitor_user_action_open` | **`id`**, **`title`**, `detail`, `command`, `risk`, `question`, `delegatable` | Opens a step card or a question, and says when the page will not show it as waiting (deferred, or an earlier click still answers it) |
| `monitor_user_action_done` | **`id`** | Closes a step card |
| `monitor_request_close` | **`id`**, **`status`** (`picked`, `done`, `rejected`), `message` | Answers one of your clicks |
| `monitor_record_deploy` | **`release`**, **`commit`**, `backupStamp` | Records a finished deploy |
| `monitor_usage` | none | Tokens per model as JSON, with the estimated cost (`costUsd`) per model and in total, the date the prices were checked and a note that it is not a bill |

Examples, as the coordinator would call them:

```json
{ "tool": "monitor_feed", "arguments": { "text": "TASK-12 passed its gate and is merged", "kind": "done", "ref": "TASK-12" } }
```

```json
{ "tool": "monitor_decision_create", "arguments": {
  "title": "Which chart library for the reports page?",
  "summary": "The page needs two charts: orders per day and revenue per category.",
  "options": [
    { "label": "A small SVG helper", "effect": "No new dependency, about one day of work." },
    { "label": "A full chart library", "effect": "Ready in an hour, adds about 60 KB." }
  ],
  "recommend": "The small SVG helper: the page stays light."
} }
```

```json
{ "tool": "monitor_user_action_open", "arguments": { "id": "pick-launch-day", "title": "Which day should the new sign-up flow go live?", "question": true } }
```

```json
{ "tool": "monitor_request_close", "arguments": { "id": "9c1d0e5f2a7b4c66", "status": "picked" } }
{ "tool": "monitor_request_close", "arguments": { "id": "9c1d0e5f2a7b4c66", "status": "done", "message": "Going with the SVG helper; TASK-12 created" } }
```

```json
{ "tool": "monitor_agent", "arguments": { "agentId": "a1b2c3d4e5f6", "role": "executor", "status": "stopped", "note": "Cancelled by the owner" } }
```

```json
{ "tool": "monitor_record_deploy", "arguments": { "release": "2026-11-19-main-abc1234", "commit": "abc1234" } }
```

To let the coordinator call these without a prompt each time, allow them in the project's settings. `init` prints this rule together with the one for `watch --once` ([guide, step 4](GUIDE.md#step-4-give-the-project-a-monitor)):

```json
{ "permissions": { "allow": ["mcp__plugin_agentdesk_monitor__*"] } }
```

## 5. Environment variables

| Variable | Used by | Meaning |
| --- | --- | --- |
| `MONITOR_CONFIG` | commands | Names the config file explicitly instead of searching from the working directory. Only such a file may set `root` or point its folders outside the project. Hooks ignore it |
| `AGENTDESK_HOOKS_USE_MONITOR_CONFIG=1` | hooks | Lets hooks obey `MONITOR_CONFIG` too (tests). The old name `DOCKSTRATOR_HOOKS_USE_MONITOR_CONFIG` is still read |
| `CLAUDE_PROJECT_DIR` | hooks, MCP server, commands | Set by Claude Code. Hooks and tools find the project from it, unless the session is bound to another monitor |
| `CLAUDE_CODE_SESSION_ID`, `CLAUDE_PID` | hooks, MCP server, commands | Set by Claude Code. They tell which session this is, for `bind` |
| `AGENTDESK_HOME` | hooks, MCP server, commands | Where bindings are kept, if not `~/.agentdesk`. A full path outside the project and the repository around it; anything else is ignored |
| `AGENTDESK_SESSION_GUARD=0` | hooks | Turns off the session guard's reminders: pending clicks, the button watcher, questions and steps without a card, the health line that names new errors in `logs/hooks.log`, and the reminders about task statuses and `git stash`. Background job rows are still recorded |
| `MONITOR_STATE_DIR` | server | Reads another state folder: a replay instance on a test port. It archives nothing and scans no usage |
| `MONITOR_INDEX` | server | Serves another page file from the monitor folder (previewing a page change on a test port) |
| `MONITOR_TRANSCRIPTS_DIR` | usage | Where to read session transcripts from, instead of Claude Code's own folder |
| `CLAUDE_CONFIG_DIR` | usage | Claude Code's config folder, if it is not `~/.claude` |
| `VERIFY_LANE=fast\|full` | gate | Forces a lane |
| `VERIFY_NO_CACHE=1` | gate | Runs even if the tree already passed |
| `VERIFY_TIMEOUT_S` | gate | Overrides `gate.timeoutSeconds` (`0` = no limit) |
| `VERIFY_LOCK_WAIT_S` | gate | How long to wait for another gate (default 900; `0` refuses at once) |
| `VERIFY_BROWSER_WAIT_S` | gate | How long one wait for the full lane or the browser lock may last, counted from when that wait starts (default 2700; `0` refuses at once). A `MAIN` gate does its load wait first, then takes the full lane |
| `VERIFY_NO_PREFLIGHT=1` | gate | Skips the janitor round before the gate |
| `VERIFY_LOAD_MAX` | gate | A `MAIN` gate waits while the 1-minute load average is above this (default 10; `0` = never wait) |
| `VERIFY_LOAD_WAIT_S` | gate | The longest such wait, then it runs anyway (default 600) |
| `VERIFY_LOAD_POLL_S` | gate | How often it looks at the load while waiting (default 30) |
| `VERIFY_NO_CAFFEINATE=1` | gate | Does not keep the machine awake during the gate: no `caffeinate -i -s -w <gate pid>` on macOS, no `systemd-inhibit` on Linux |
| `VERIFY_BACKGROUND_QOS=1` | gate | Opt-in. With `1`, `true`, `on` or `yes` (any case) the gate's test commands run at background priority (macOS `taskpolicy -b`, elsewhere `nice -n 10`; children, Chrome and Next inherit it), so the machine stays usable while a gate runs. Unset, or any other value, runs them at normal priority. Off by default because its cost on tests with tight timing limits is not measured yet; the gate log's `priority:` line says which mode ran |
| `TEST_DIR` | `test/test-names.test.js` | A project's test folder, to check that its test-name map is complete |

## 6. Local HTTP endpoints

The page uses these. The server listens on `127.0.0.1:<port>` only (IPv4 loopback; every URL it prints uses `127.0.0.1`, because `localhost` can resolve to `::1` first), and refuses a `Host` that is not `127.0.0.1:<port>` or `localhost:<port>`. They are not a public API and may change between releases.

| Endpoint | Method | Answer |
| --- | --- | --- |
| `/` | GET, HEAD | The page. It sets the click token as the cookie `agentdesk_token_<port>` (`HttpOnly`, `SameSite=Strict`, `Path=/`). The token is new at every server start and is never sent in a JSON answer or header. Local tools running as the owner read it from `<stateDir>/action-token` (mode `0600`, rewritten at each start). After a restart an open page asks for `HEAD /` once and sends the click again |
| `/api/whoami` | GET | `{ project, root, port, pid, version }`: which project answers on this port |
| `/api/state` | GET | Everything the page shows: tasks, decisions, step cards, suggestions, agents, feed, requests, pipeline, deploy, machine, usage. `?since=<rev>` answers `{ unchanged: true }` when nothing changed. Each decision, step card and suggestion carries `fp`, a 16-hex fingerprint (sha256 prefix) of its title, summary and options (labels and effects) |
| `/api/schedule` | GET | "Ready now" with the expected finish. `/api/schedule/compare` and `/api/schedule/learned` were removed and answer 410 |
| `/api/schedule/next` | GET | The same list in short, in English, for the coordinator (`monitor_status`); the read is logged |
| `/api/gates` | GET | Running and recent gates with their tests. `?limit=<n>` sets how many recent gates (1 to 60) |
| `/api/feed?before=<at>&id=<id>&limit=<n>` | GET | Feed entries older than the given one (`skip=<n>` still works) |
| `/api/item/<id>` | GET | The details of one task, decision, step or suggestion |
| `/api/diagnostics` | GET | `{ text }`: the diagnostics of a problem report ([SECURITY.md](../SECURITY.md) says what it holds) |
| `/api/requests/issued?ids=…` | GET | What the server recorded for those request ids (the watcher's check) |
| `/api/action` | POST | Records a click. Needs the page's `Origin`, the header `X-AgentDesk: 1` and the current token: the page's cookie, or the header `X-Monitor-Token` with the content of `action-token`. A wrong or old token is answered 403 `stale token`. Body: `type`, `target`, and `choice`, `note`, `comment` where they apply. A click on a decision, step or suggestion card also carries `fp`, the fingerprint the page got with that card: the server answers 400 `card changed` when the card's text changed since, and 400 `reload the page` when `fp` is missing (a page opened before this check). On a decision with two or more options `note` is the label of the picked option; any other text, such as the list the "All" button sends, is answered 400 `pick one option` unless the decision is `combinable`. `comment` is the owner's typed note on a decision (plain text, 1 to 2000 characters after trimming), allowed on `decide` and on `note`, the type for a note sent alone: it settles nothing, never blocks the card and is left out of `requests` (the newest one per open decision is in `notes`) |
| `/map`, `/api/map/points`, `/api/map/area` | GET, POST | Only when `pages.map` is set. `/map` sets the same token cookie as `/`; a POST to `/api/map/area` needs the page's `Origin`, `X-AgentDesk: 1` and that token. The GET answers of `/api/map/*` no longer carry `X-Monitor-Token` |
