# AgentDesk reference

[العربية](ar/REFERENCE.md) · [README](../README.md) · [Guide](GUIDE.md)

Which names on this page stay the same across versions: [Stability](#7-stability).

1. [The config file](#1-the-config-file)
2. [Commands](#2-commands)
3. [Slash commands and the skill](#3-slash-commands-and-the-skill)
4. [MCP tools](#4-mcp-tools)
5. [Environment variables](#5-environment-variables)
6. [Local HTTP endpoints](#6-local-http-endpoints)
7. [Stability](#7-stability)

## 1. The config file

`<project root>/.claude/monitor.json`. One project, one file. Only `name` and `port` are required. `init`, `start` and `status` name a key they do not know; `$schema` and keys that start with `//`, `_` or `#` are taken as comments.

Paths are relative to the project root (the folder that holds `.claude/`), except `backlogDir` and `gate.testDir`, which are relative to `repo`. `repo`, `worktreesDir`, `stateDir`, `archiveDir`, `backlogDir`, `gate.testDir`, `gate.testNames`, `usage.pricesFile` and `pages.map` must stay inside the project root (`repo` and `worktreesDir` since 0.2.1). Symlinks are followed before this check (since 0.2.45): a folder that leads out, or a link inside the state or archive folder where the monitor writes that does, is refused with the reason. A file named by `AGENTDESK_CONFIG` is not limited. The home folder, a folder around it and the disk root are refused as a project root. A change to the file takes effect when the server is restarted (`agentdesk stop`, `agentdesk start`); commands read it on every run.

The numbers of `scheduler` and `requests.staleAfterHours` may also be written as strings (`"10"`): they count as those numbers. A scheduler number that is not a number, or out of its range, falls back to its default. A `true` or `false` in quotes is not one: the default of that key stays, and `init`, `start` and `status` say so for `openInBrowser`, `notifications`, `statusFromEvents`, `usage.enabled`, `net` and `janitor.mainCheckoutGateOnly`. `janitor.enabled` in quotes is an error.

A complete example is in [`examples/demo/monitor.json`](../examples/demo/monitor.json).

### Top level

| Key | Type | Default | Example | Meaning |
| --- | --- | --- | --- | --- |
| `name` | string, required | none | `"my-app"` | The project's name, shown in command output and used in the default title |
| `port` | integer 1024-65535, required | none | `6400` | The project's own port. The server binds `127.0.0.1` only. No two projects may share one |
| `title` | string | `"AgentDesk - <name>"` | `"AgentDesk - My app"` | The browser tab title. `X - AgentDesk` is shown as `AgentDesk - X` |
| `language` | `"en"` or `"ar"` | `"en"` | `"ar"` | Default language of the page (each viewer can switch), and the language of feed lines the janitor and the state guard write. `AR` or `ar-SA` counts as `ar`; a language AgentDesk does not have counts as `en` |
| `openInBrowser` | boolean | `true` | `false` | `true`: `init` and `start` keep an entry for the monitor in `.claude/launch.json`, the note at session start names that entry, and after `/agentdesk:start`, or with the coordinator skill, Claude opens the page in the Claude desktop app's browser pane. `false` turns all of it off |
| `repo` | path | `"."` | `"app"` | The main git checkout, if it is not the project root |
| `backlogDir` | path, relative to `repo` | `"backlog"` | `"docs/backlog"` | The Backlog.md folder. Not set, and with no `backlog` folder, `.backlog` or the folder named in `backlog.config.yml` is used when it is there |
| `worktreesDir` | path | `"worktrees"` | `"wt"` | Where task worktrees live. A folder named `TASK-12` there belongs to that task |
| `mainBranch` | string | `"main"` | `"trunk"` | The branch merges land on |
| `protectedBranches` | list of branch names | `["main"]` | `["main", "release"]` | The branches `agentdesk merge TASK-n <branch>` may move, and only to a merge commit that passed the full gate. The main checkout must be on one of them. It does not follow `mainBranch`. With an empty list, a name written with `refs/` or `heads/` in front, or another value, `merge` and the [git guard](#the-git-guard) refuse. The branch guard (a Bash hook) protects them at any time too: a Bash command of Claude that merges into, pushes, resets, rebases or `update-ref`s one of them is refused, and so is any git command with `--no-verify` or one that points git at other hooks (`-c core.hooksPath=…`, `git config core.hooksPath …`, `GIT_CONFIG_KEY_n` in front of git). The folder comes from `cd`, `-C`, `--git-dir`, `--work-tree` and `GIT_DIR`, with `NAME=value` given earlier in the same command. In a folder only the shell knows (`cd "$D"`) merge, pull, reset and rebase go through; a push to a branch only the shell knows (`HEAD:$B`) is refused. With an unusable value the guard refuses every git command that may change a branch; when monitor.json cannot be read it takes `["main"]` |
| `stateDir` | path | `".monitor/state"` | `"monitor/state"` | The state folder ([guide, section 10](GUIDE.md#10-the-state-folder-file-by-file)) |
| `archiveDir` | path | `archive` beside the state folder (`.monitor/archive`) | `"monitor/archive"` | Where old feed entries, requests and records are moved |
| `protectedPorts` | list of ports 1024-65535 | `[]` | `[6420]` | Extra ports the janitor never touches, for example a Backlog.md board. The project's own port is always protected. Another value in the list is a config error |
| `permanentWorktrees` | list of names | `[]` | `["deploy"]` | Worktree folders that are never removed and never listed as agents |
| `remoteHosts` | list of host names | `[]` | `["app.example.com"]` | A background job whose command mentions one of these hosts is shown with the server (Linux) icon instead of the local one. Deploy rows, `systemd-run` jobs and commands that use `ssh`, `scp`, `sftp` or `rsync` to a remote host are always shown as server jobs |
| `statusFromEvents` | boolean | `true` | `false` | A builder's confirmed launch moves its task from To Do to In Progress in the backlog file. `false` turns it off |

**Task status from events.** When the recorder confirms a builder's launch (an executor whose description starts with the task's id, for example `TASK-9 build the export`), it sets that task's backlog status from To Do to In Progress. Only that move, and only on a board whose statuses include In Progress: any other status is left as it is, and Done stays the coordinator's step, because a task is done when its result has reached you. It writes only the main checkout's file of the task, never while a `backlog` command runs in the project (it tries again at the next agent event), and each task once: a status you set by hand afterwards is not changed again, and the task's row shows a tag that it differs. While the task is still In Progress after its builder finished, the row says it is finished and not handed over yet. It cannot see work done without an agent. The moves are kept in `task-status.json` in the state folder. `statusFromEvents: false` turns it off.

### `gate`

| Key | Type | Default | Example | Meaning |
| --- | --- | --- | --- | --- |
| `gate.lanes.full.command` | string | `"npm run verify"` | `"npm test"` | The command of the full gate (`MAIN` and any id that is not a task). A `full` lane without it keeps the built-in command |
| `gate.lanes.fast.command` | string | no fast lane | `"npm run test:fast"` | Optional faster command for `TASK-n` gates |
| `gate.lanes.<lane>.usualSeconds` | number | `300` (`360` for the built-in full lane) | `40` | How long the lane usually takes, for the time bar. Only a starting value: after 3 passed runs the median of the last 5 is used |
| `gate.lanes.<lane>.requiresScript` | string | `""` | `"test:fast"` | An npm script that must exist in the checkout for this lane to run. If it is missing, the full lane runs (so on `full` it changes nothing, and `init`, `start` and `status` say so) |
| `gate.lanes.<lane>.planCommand` | string | `""` | `"node scripts/test-lane.js plan touched"` | Run in the checkout before a non-full lane. Its last stdout line is `{"browserFiles": [...]}`. A non-empty list, or a plan that cannot be read (or takes over 120 seconds), makes the gate take the project's browser lock: it waits for a running full gate (`waiting for browser lock (MAIN running)`), and a full gate waits for it. Gates with an empty list, or with no planCommand, take no browser lock. On `full` it has no effect, and `init`, `start` and `status` say so |
| `gate.lanes.<lane>.machineLock` | boolean | `true` on `full`, `false` on `fast` | `true` | Takes the machine lock: one heavy run of any project at a time on this computer (see "One heavy test run at a time" below). The gate log says when it is off |
| `gate.lanes.<lane>.explain` | string | `""` | `"Lint and unit tests"` | A free description of the lane, shown as a tooltip on the page and returned by `/api/gates` |
| `gate.testDir` | path, relative to `repo` | `"test"` | `"tests"` | The test folder, used to count tests and to find the file and line of a failed one |
| `gate.jobCommands` | list of strings | `[]` | `["\\bpnpm (run )?test\\b", "\\bpytest\\b"]` | Regular expressions for the project's own gate commands. A background Bash command of the main session that matches one becomes a gate row on the monitor, like `agentdesk gate MAIN` (since 0.2.1). It records the job only; the gate counters still come from `agentdesk gate`. A pattern has 100 ms for a command (all of them together 250 ms); one that needs longer is stopped, counts as no match and is named in `logs/hooks.log` of the state folder. An entry over 200 characters, or not a valid expression, is a config error |
| `gate.testNames` | path | none | `"test-names.json"` | A `{ "file.test.js": "Readable name" }` map for the live test view. Files not in it get a name generated from the file name |
| `gate.timeoutSeconds` | number, `0` = no limit | `3600` | `1800` | A test command that runs longer is stopped and the gate fails. The waits before it (locks, load) do not count, nor does its own wait for another full test run of `npm test` (up to this long again) |
| `gate.streamEvents` | `true`, `false` | `true` | `false` | The gate prints `GATE-STEP` / `GATE-FAIL` / `GATE-DONE` event lines besides its output (since 0.2.2). `--no-stream` turns them off for one run; `--events-only` always prints them |
| `gate.killGuard` | `"block"`, `"warn"`, `"off"` | `"block"` | `"warn"` | What the kill guard does while a gate runs |
| `gate.checkoutGuard` | `"block"`, `"warn"`, `"off"` | `"block"` | `"warn"` | What the checkout guard does with `git checkout`/`switch`/`reset --hard`/`merge`/`rebase`/`pull` in a checkout a gate is testing |

Only the two lanes `fast` and `full` are allowed.

### `deploy`

| Key | Type | Default | Example | Meaning |
| --- | --- | --- | --- | --- |
| `deploy.backupPattern` | string with `{stamp}` | `""` | `"backups/before-deploy-{stamp}.sql.gz"` | If set, every deploy record must come with a backup stamp, and the record stores the pattern with the stamp filled in. A value without `{stamp}` is a config error: nothing runs until you correct it or remove the key |

### `janitor`

| Key | Type | Default | Example | Meaning |
| --- | --- | --- | --- | --- |
| `janitor.enabled` | boolean | `true` | `false` | `false` turns the [janitor](JANITOR.md) off: no watcher, no cleanup before a gate, and `janitor --apply` closes nothing. The dry run still works. Run `start` after changing it. Anything but `true` or `false` is a config error |
| `janitor.unscopedKinds` | list of `"chrome"`, `"sim"`, `"emulator"` | `[]` | `["chrome"]` | Kinds the janitor may close from the project's claims registry even when no live ancestor ties them to the project. Without the opt-in only a live ancestor counts for `chrome`, and an emulator or simulator is never closed. Another kind in the list is a config error |
| `janitor.mainCheckoutGateOnly` | boolean | `false` | `true` | `true`: only gates run a dev server in the main checkout, so a leftover there is closed whatever its age. `false`: a dev server in the main checkout is never closed, only asked about |
| `janitor.fixtureScripts` | list of paths | `["scripts/qa-fixture-server.js"]` | `["tools/fixture.js"]` | Scripts the janitor recognises as a test fixture server |
| `janitor.nextLauncherScripts` | list of paths | `["scripts/start-next.js"]` | `[]` | Scripts that run Next.js in-process |
| `janitor.plumbingScripts` | list of paths | `["scripts/test-lane.js", "scripts/test-mariadb-isolated.js"]` | `["scripts/run-tests.js"]` | Wrappers that only start other things; skipped when looking for a process's owner |
| `janitor.disposableIgnored` | list of names | `[]`, added to the built-in list | `["runtime"]` | Ignored files that may be lost with a merged worktree. Built in: `node_modules`, `.next`, `dist`, `build`, `out`, `coverage`, `.turbo`, `.cache`, `.DS_Store`. Any other ignored file blocks the worktree's removal |

### `scheduler`

The list [Ready now](GUIDE.md#ready-now). A number outside its range, or not a number, falls back to the default; an unknown `mode` is a config error. The keys of older versions (`intervalSeconds`, `loadHard`, `maxGates`, `batchMax`, `timeCapMs`, `impact`, `budget`, `costPerRun`, `areaPaths`, `learning`) are ignored, without an error.

| Key | Type | Default | Range | Meaning |
| --- | --- | --- | --- | --- |
| `taskCap.open` | whole number | none (no cap) | 1-1000 | How many tasks may be open (not Done). At the cap `agentdesk task new` refuses, and a hook refuses a direct `backlog task create` from the coordinator session and from agents. Without it there is no limit and nothing is refused |
| `taskCap.running` | whole number | `3` | 1-1000 | How many tasks may run at once. Only stored for now: nothing enforces it |
| `scheduler.mode` | `"suggest"`, `"off"` | `"suggest"` | | `off`: no list |
| `scheduler.loadStart` | number | the machine's core count | 0.5-1000 | The load from which Ready now shows a warning. It never empties the list, and the alert about high load does not follow it (10 and 20) |
| `scheduler.maxHeavy` | number | `3` | 0-16 | The usual number of Opus and Fable agents at once, shown as room. It holds nothing back. How many agents of any model may work at once is not set here but [on the page](GUIDE.md#how-many-agents-at-once-and-a-pause) |

### `requests`, `usage`, `pages`

| Key | Type | Default | Example | Meaning |
| --- | --- | --- | --- | --- |
| `requests.staleAfterHours` | number above 0 | `6` | `12` | A click left unanswered this long is listed as stale and stops blocking its card: a new click replaces it |
| `ownerSteps` | boolean or object | `true` | `false` | The Stop hook's check for things the closing message leaves with the owner: a step, something waiting on them or an offer with no card, and work left for later with no task. `false` or `{ "enabled": false }` turns it off |
| `ownerSteps.verbs` | `{ "ar": [...], "en": [...] }` | none | `{ "en": ["reboot"] }` | Verbs added to the built-in step verbs (a line's first word must be one of them) |
| `ownerSteps.skipVerbs` | `{ "ar": [...], "en": [...] }` | none | `{ "en": ["keep"] }` | Built-in step verbs that never count in this project |
| `closingCheck` | boolean or object | `true` | `false` | Another name for `ownerSteps`, with the same `closingCheck.verbs` and `closingCheck.skipVerbs`. It wins when both are there |
| `dispatchReminder` | boolean or object | `true` | `false` | The reminder to a main session that edits project files itself instead of giving the work to an agent, at most once per 30 minutes a session. `false` or `{ "enabled": false }` turns it off |
| `coordinatorReminders` | boolean or object | `true` | `false` | The reminders to the main session about a task status that does not match who works on it, `git stash` in a repository with several worktrees, and new errors in `logs/hooks.log`. Each is said once and blocks nothing. `false` or `{ "enabled": false }` turns them all off |
| `editGuard` | boolean or object | `true` | `false` | Refuses the coordinator session's own `Edit`, `Write` and `NotebookEdit` calls, so that the work goes to an agent with a TASK id. The coordinator session: the main session of a project whose monitor was started, in the project's own folder; not a linked worktree, not before the first start, not with `AGENTDESK_SESSION_GUARD=0` ([guide](GUIDE.md)). It refuses only these three tools: Bash, MCP tools and other tools that write are not stopped, so it is a reminder, not a security border. An agent's edits, the session's Claude memory folder (`~/.claude/projects/<project>/memory/`) and plan files (`~/.claude/plans/`) are not refused. `false` or `{ "enabled": false }` turns it off; the role lines the session is given stay |
| `roleLine` | boolean or object | `true` | `false` | The coordinator's role line on the Work tab (see [The role line](#the-role-line)). `false` or `{ "enabled": false }` turns it off and nothing is counted |
| `usage.enabled` | boolean | `true` | `false` | Count tokens per model |
| `usage.pricesFile` | path | none | `"prices.json"` | A local price file in LiteLLM's format, for a cost estimate ([USAGE.md](USAGE.md)) |
| `pricing` | `false`, or an object | `{}` (the built-in list prices) | `{ "claude-opus-5-5": { "input": 4, "output": 20, "cacheWrite": 5, "cacheRead": 0.2 } }` | Prices for the cost estimate, in US dollars per million tokens, per model id. An entry replaces the built-in price of that model or adds a model; all four numbers are required. `false` turns the estimate off. Wins over `usage.pricesFile`, for the dated ids of the model too |
| `notifications` | boolean | `true` | `false` | `false` removes the desktop notifications row from the gear's menu |
| `net.enabled` | boolean | `true` | `false` | `false` (or `"net": false`) stops the internet check, and its icon in the header chip stays dim. While it is on, the monitor sends one ICMP `ping` to 1.1.1.1 every 10 seconds; nothing else leaves the machine |
| `pages.map` | path | none | `"map.html"` | An optional extra page of your own, served at `/map` ([example](../examples/demo/map.html)) |

One more key, `root`, is accepted only in a file named by `AGENTDESK_CONFIG`: it sets the project root when the config file lives elsewhere (tests, replay instances).

### The role line

One row on the Work tab, above «Ready now»: how many agents the coordinator session handed work to and what it did itself, since the monitor's start. It counts the session that was heard from last. Handed out: its `Agent` launches that went through (a refused or failed one is not counted; a background launch counts at once, a foreground one when its agent ends). Did itself: its `Edit`, `Write` and `NotebookEdit` calls, refused ones marked, and `Bash` commands that write files (`>`, `>>`, `tee`, `sed -i`, `cp` or `mv` into the project), also when the command then failed. A `sed -i` whose files come from `xargs` or `find -exec` shows as `*`. The reading of `Bash` is conservative: a script or another program that writes is not seen, and neither is a target named by a variable. Devices, temporary folders outside the project, the session's memory folder and plan files are not counted. Agents never count. When the session did something itself the row turns red and «Show» lists time, tool and file. `"roleLine": false` turns it off.

## 2. Commands

The command is a script inside the plugin: `node "<plugin folder>/cli/agentdesk.js" <command> [args]`. It is not on the PATH. Claude gets the full path at session start, and `/agentdesk:status` prints it. The table writes it as `agentdesk <command>`, the name of the [shell function for your own terminal](GUIDE.md#step-3-optional-the-command-in-your-own-terminal). Every command acts on the project that owns the working directory. If the command sandbox blocks one of them, Claude is told to run it outside the sandbox and to say which command and why; [who approves that](GUIDE.md#the-command-sandbox) depends on your permission mode and rules.

| Command | What it does | Example |
| --- | --- | --- |
| `init [<name>] [<port>] [--name <name>] [--port <port>] [--repo <dir>] [--title "<title>"] [--language ar\|en]` | Creates `.claude/monitor.json` in the current folder. Without a name the folder's name is used. Without a port it takes the first free one from 6400 that nothing listens on and that no config it knows of names (folders beside this one, and monitors a session was bound to); a stopped monitor elsewhere is not seen, and `start` then reports the clash. A port you give must be from 1024 to 65535 and not taken: init refuses a port that a program listens on or that the config of a folder beside this one names (a sibling project that is not running now), and names a free port to use instead. Its `existing work:` line counts what the project already has; the first session records it | `agentdesk init --name my-app --port 6400 --language en` |
| `start` | Starts the server and the janitor watcher, detached. With `janitor.enabled` `false`, starts the server only and stops a watcher that still runs. Refuses a port held by something else, and refuses to start inside a sandbox that blocks `ps`. When the server already runs and is older than the plugin, names both versions and the restart command | `agentdesk start` |
| `stop [--from-worktree]` | Stops what `start` started for this project, and nothing else. From inside a git worktree it refuses and names the project, port and folder it would act on; `--from-worktree` does it on purpose | `agentdesk stop` |
| `restart [--from-worktree]` | `stop`, then `start`, then waits until the page's data answers. Refuses while a gate of the project runs, and from a worktree like `stop` | `agentdesk restart` |
| `status` | Project, root, config, state folder, URL, whether the server and janitor run (`off` when `janitor.enabled` is `false`), both versions when the server is older than the plugin, open and stale requests. Exit code 0 when this project's server runs, 4 when no server runs, 3 when another program holds the port (`PORT CONFLICT`) | `agentdesk status` |
| `bind [project folder]`, `unbind` | Only inside a Claude Code session: makes this one session use another project's monitor, or its folder's again. `bind` alone shows which one it uses. Refused when `AGENTDESK_CONFIG` is set. See [the guide](GUIDE.md#one-session-for-another-projects-monitor) | `agentdesk bind ~/work/other-project` |
| `credit-key add [id]\|status\|delete` | For you, in your own terminal: the Console key for work on your Console credit. `add` reads it hidden and saves it in the system's store (the macOS keychain, or a Linux secret service), or, where there is no such store, names the project that waits for a key, the amount for that key and the models, and hands the key to its monitor: that is your yes, and tasks then start by themselves (`id` is needed when more than one project waits). `delete` asks in a window of the system. `add`, `status` and `delete` are about the project of the folder you are in, and a key that another project on this computer uses is refused with its name. The key is never an argument | `agentdesk credit-key add` |
| `diagnostics` | The text a problem report can carry: versions, logged errors, totals and one line per task, in numbers and fixed words. When the server does not answer: versions, process and port state, and logged errors | `agentdesk diagnostics` |
| `survey [--json\|--done]` | What the project already has, read-only: open tasks and the statuses git contradicts, unmerged branches, worktrees, uncommitted changes, stashes, open points of plan files, and which tasks hold each already. Without git: the tasks and the plan files. `--json` adds the `evidence` text of each finding. `--done` writes nothing but the marker that the existing work is recorded | `agentdesk survey` |
| `serve` | [Internal](#7-stability). Runs the server in the foreground | `agentdesk serve` |
| `watch` | Prints your clicks as they arrive (`NEW`, `OPEN`, `DONE`, `UNVERIFIED`, `UNCHECKED` lines), one line each: `NEW <id> <type> <target> <choice> "<note>"`, plus ` note: "<typed note>"` when an option was picked with a note, and `NEW <id> note <decision> "<typed note>"` for a note sent alone. Text is a JSON string, so a line break shows as `\n`. `OPEN` is a click that was already waiting, `DONE <id> <type> <target>` a defer or a changed setting of the page that the server applied itself (a setting with its meaning in parentheses), `UNVERIFIED` a line the server did not write, `UNCHECKED` one that cannot be checked while the server is down; do not act on the last two. `--once`: waits until at least one request is pending (including ones pending at start) or a setting has changed, prints the batch and exits 0; run it with Bash `run_in_background` and again after each batch. Without `--once` it streams and never exits by itself | `agentdesk watch --once` |
| `feed "<text>" [--kind info\|done\|warn\|need] [--ref <id>] [--truncate]`, `feed --tail [n]` | Posts one feed line, at most 300 characters; a longer one is refused, or cut with `--truncate`. `--tail` prints the latest entries (10) and posts nothing. Text after a lone `--` is text whatever it looks like | `agentdesk feed "TASK-12 merged" --kind done --ref TASK-12` |
| `card decision '<json>'` | Creates a decision card (needs the `backlog` command). Prints the new id. `task` (`TASK-n`, several with commas, or `none`) says which tasks the question is about; without it every task the title names counts. Every `card` command refuses a field it does not know and names the ones it has | `agentdesk card decision '{"title":"Which chart library?","summary":"Two charts are needed.","options":[{"label":"Small SVG helper","effect":"No dependency"},{"label":"Full library","effect":"Adds 60 KB"}],"recommend":"Small SVG helper"}'` |
| `card details '<json>'` | Writes the explanation of an existing decision, task or draft. A `DRAFT-n` also needs its exact `title`; a decision may take `task`, as in `card decision`, and keeps the one it has when none is given | `agentdesk card details '{"id":"TASK-12","summary":"…","options":[],"recommend":"…"}'` |
| `card suggestion-start '<json>'` | Turns a suggestion draft into a task and prints the new task id | `agentdesk card suggestion-start '{"id":"DRAFT-3"}'` |
| `card action-open '<json>'` | Opens a step card, or a question with `"question": true`. Fields: `id`, `title`, `detail`, `command` (a shell command to copy), `phrase` (the exact words to type in the chat: one line, up to 200 characters; the card shows them with a **Copy** button and then has no reply box and no hand-over to the coordinator), `risk`, `question`, `delegatable`, `task` (the `TASK-n` the step blocks). The id of a closed card opens it again as new, without your earlier **Defer**. `pictures` as in `monitor_decision_create` | `agentdesk card action-open '{"id":"renew-key","title":"Renew the staging API key","detail":"…","risk":"Staging stops on Friday","delegatable":false}'` |
| `card action-done '<json>'` | Closes a step card | `agentdesk card action-done '{"id":"renew-key"}'` |
| `card request-close '<json>'` | Answers a click: `picked`, then `done` or `rejected`, with a short message (up to 300 characters). A note sent alone needs a `message` when it is closed: the answer, up to 2000 characters, which its card shows; closing it again with another message corrects the answer. Fields: `id`, `status`, `message`, `by` (who answers), `asks` (`true`: the answer to a note is a question to the owner) | `agentdesk card request-close '{"id":"9c1d…","status":"done","message":"Started TASK-12"}'` |
| `gate <TASK-n\|MAIN> [checkout] [--no-stream\|--events-only]` | Runs the gate and records it. Exit code 0 on a pass. A gate that does not pass after the machine slept during its tests ends as interrupted (exit 5): the record says `stopped` with `interrupted: "sleep"`, not a failure. On a Mac on battery the log warns that a closed lid will sleep it. Prints `GATE-STEP <step>`, `GATE-FAIL <lane> <file>:<line> "<test name>"` and `GATE-DONE passed\|failed\|interrupted <seconds>` lines (since 0.2.2; `<step>` is `started <lane> lane`, `cached`, `waiting-for-lock`, `waiting-for-machine-lock` (another heavy run of any project holds the machine lock), `waiting-for-browser-lock`, `waiting-for-load`, `waiting-for-test-lock` (the gate's command waits for another full test run of AgentDesk's own `npm test`), `lint-passed` (after a `Biome lint … passed` line) or `summary`; a test whose place is unknown shows `unknown:0`); `--events-only` prints only those on stdout and the rest on stderr, for the Monitor tool; `--no-stream` prints none | `agentdesk gate TASK-12 worktrees/TASK-12` |
| `guard install` | Puts the [git guard](#the-git-guard) into the repository's hooks folder; run it in the project's main folder | `agentdesk guard install` |
| `deploy <release> <commit> [backupStamp]` | Records a finished deploy | `agentdesk deploy 2026-11-19-main abc1234` |
| `janitor [--apply\|--watch] [--from-worktree]` | Dry run by default; `--apply` closes leftovers; `--watch` repeats every 5 minutes. With `janitor.enabled` `false` only the dry run does anything. `--apply` and `--watch` refuse from a worktree like `stop` | `agentdesk janitor --apply` |
| `janitor --claim <pid\|udid> [--note "who"]`, `janitor --unclaim <pid\|udid>` | Records that this project started a process or simulator, or takes that back. `--kinds=<list>` limits a run to some [kinds](JANITOR.md) | `agentdesk janitor --claim 43122 --note "TASK-12 browser test"` |
| `agent <id> <role> <status> [task] ["note"] [--model m]` | Sets an agent row by hand. Roles: `planner`, `executor`, `reviewer`, `researcher`. Statuses: `working`, `done`, `failed`, `stopped` | `agentdesk agent exec-task-12-a1b2c3 executor stopped TASK-12 "cancelled"` |
| `agent <id>\|--row <rowKey>\|--task TASK-n\|--agent <agentId>\|--match "<words>" [--progress <0-100>] [--step "<now doing>"] [--expect <1-360>] [--waiting-on TASK-n\|none] [--add-task TASK-n] [--verdict pass\|changes]` | Reports on an existing row; give at least one of the options. `--add-task` puts another task on a working agent's row. `--row` takes the row key the plugin gave the agent (`AgentDesk row key: r-…`, at the end of its prompt, or told at its start in auto mode) and wins over `--task` / `--agent` / `--match` given with it. With `--verdict`, a key that no row has is refused instead of falling back to them: nothing is written and the exit code is 1. `--task` finds the working agent of the task; among several, the one whose first task it is wins over those that have it as a further task, and when that does not leave exactly one nothing is written, the exit code is 2 and the rows are listed with their `--row` keys and descriptions. With `--waiting-on` alone it takes the task's newest row. With `--verdict` alone it takes the review of the latest round: the newest reviewer row together with those that still ran when it started, and of these the one without a verdict yet (a review that had ended before belongs to an earlier round); when that does not leave exactly one, nothing is written, the exit code is 2 and the rows are listed. `--match` finds the one working row whose note contains the words. `--progress` and `--step` replace the page's own estimate (marked ≈); `--expect` sets the run's expected minutes; `--waiting-on` says which task this one waits on; `--verdict` records a reviewer's verdict (reviewer rows only) | `agentdesk agent --task TASK-12 --progress 40 --step "writing the tests"` |
| `wait <TASK-n> --on task:TASK-n\|release\|checks\|review\|time:<ISO>\|other --why "<text>"`, `wait <TASK-n> --clear` | Records why a task waits, one wait for each task, with a reason of at most 200 characters. The time needs its zone. It ends by itself: a build or fix started on the task (a review, research or plan run leaves it), its status changed in the main checkout (another status set only in a worktree is not seen), or the board shows it Done (a Done set in a worktree counts), the awaited task is Done, a new `v*` tag is on the main branch (`release`), or the moment has passed (`time`). `--clear` ends it by hand | `agentdesk wait TASK-9 --on task:TASK-8 --why "needs its new table"` |
| `ready-stats [--days 14] [--json]` | [Internal](#7-stability). How well "Ready now" matched what started: starts in its top three, wrong lines, and starts after the coordinator read it | `agentdesk ready-stats` |
| `usage [--json\|--no-scan\|--scan\|--reset]` | Tokens per model, with an estimated cost at API list prices. `--reset` forgets the counts and starts again from now. `--scan` does nothing any more and says so: Claude Code reports the counts as it works. `--no-scan` changes nothing | `agentdesk usage --json` |
| `state-set <file> <key> '<json>'` | [Internal](#7-stability). A locked edit of a state file (`agents`, `details`, `user-actions`, `deploy`, `checks`, `gate-cache`). Also `--patch <key.field> '<json>'` and `--delete <key>`. A last resort: the files it edits are [internal](#7-stability) | `agentdesk state-set user-actions --patch renew-key.title '"Renew the key today"'` |
| `help` | Lists the commands | `agentdesk help` |
| `--version` | Prints the plugin's version | `agentdesk --version` |

#### The git guard

`agentdesk guard install`, run in the project's main folder, puts a `reference-transaction` hook into the repository's hooks folder (Git 2.28 or newer; an older one never runs it). The hook refuses to move a protected branch to a commit for which `agentdesk/gate-ledger.jsonl` in the repository's git folder (`.git`) has no line with `"result": "pass"`; one such line is enough. `agentdesk merge` writes that line there, and in `gate-ledger.jsonl` of the state folder, before it moves the branch. The hook never reads the one in the state folder: git replaces an ignored file with the copy a commit holds, so a merged commit could bring its own lines there. A `git commit`, `merge`, `pull` or `reset` on the branch by hand is refused, and `merge`, `pull` and `reset` may have changed the files by then: see `git status`. It also refuses to delete or rename the branch, and to move it when the ledger is missing or a line of it cannot be read. `git pack-refs` and `git gc` work as usual.

The protected branches are the list `protectedBranches` in `.claude/monitor.json`, `["main"]` when it is not set, whatever `mainBranch` says. The hook and `merge` read it the same way. When the list cannot be used (empty, or a name that git would not take for a branch, or one written with `refs/` or `heads/` in front) or the config file cannot be read, the hook refuses every change of a branch, because it cannot tell which are protected.

The hook never protects fewer branches than the list it was installed with: it protects that list and the list the config names now. `git merge` and `git commit` write the files before the branch moves, so a commit that takes a branch out of `protectedBranches` would otherwise unprotect the branch it lands on. To protect fewer branches, edit the list and run `guard install` again.

`agentdesk start` and `agentdesk merge` warn (and go on) when the hook in the repository is ours but from another version of AgentDesk: run `guard install` again.

#### Several merges in one gate

`agentdesk merge TASK-a:<branch-a> TASK-b:<branch-b> …` merges several reviewed branches with one full gate instead of one gate each (`merge TASK-n <branch>` for a single branch is unchanged). On the protected branch's commit, in a temporary worktree, it merges each branch in the order given, one merge commit per task (`Merge TASK-n: branch <branch>`). A branch that conflicts is left out (its merge is aborted) and named; the others go on. The full gate runs once, on the last merge commit; its gate id is the last task, and its log and its `checks.json` record name every task of the batch (`batch`, shown on the task's page). On a pass the protected branch moves there. On a fail it bisects: the merge commits form a chain, so each first part of the batch is a commit, and the gate runs on the middle one until the longest passing part and the first failing task are known. The branch moves to the passing part (if any), the failing task is reported and not merged, and the tasks after it are tried again as a new batch on the new commit. Every gate run writes its ledger line (with `batch`), so the branch only ever moves to a commit with a passed line and the git guard accepts it. Each task that lands gets the `checks.json` record of the gate that passed it. One task failing among eight costs about five gates instead of eight; a batch that passes costs one. A HEAD or the branch that moves during a gate, or a gate without a result, stops it: what already moved stays. Exit 0 when every task was merged, 1 otherwise.

The hook remembers where the config file and node are: run the command again after moving the project or updating the plugin. When that node is gone (an upgrade removed it), the hook takes the one on the `PATH`, then `/opt/homebrew/bin/node` or `/usr/local/bin/node`. With no node at all it refuses a change of the branches that were protected at install, and of every branch when the config file is gone or was changed since, or when the branch name has a sign outside ASCII (the shell compares letter case only in ASCII); install Node.js and run `guard install` again.

A hook AgentDesk did not write is never replaced. A hooks folder outside the repository is refused, and so is a `core.hooksPath` in the working tree (`.githooks`, `.husky`): the hook holds paths of your computer, and git may track that folder.

It guards against mistakes, it is not a lock:

- git does not ask it on a forced copy onto the branch (`git branch -C <other> main`);
- a forced rename onto it (`git branch -M <other> main`) is refused, but git has deleted `<other>` by then (`git fsck --lost-found` finds its commits);
- `git replace <commit of main> <other>` is not covered: the branch does not move, yet git shows and checks out `<other>` in its place;
- nor is `git tag main <commit>`: the branch does not move, but `main` becomes ambiguous to `git log` and `git rev-parse` (`agentdesk merge` names `refs/heads/main`, so it is not misled);
- a push into the repository that the hook refuses is not reported as a rejected ref: the pusher sees `send-pack: unexpected disconnect while reading sideband packet`, and may not see the reason;
- whoever can write in the repository can remove the hook, turn it off (`core.hooksPath`), or add a line to the ledger. That includes the tests of the branch under merge: the gate runs them as the same user, so a hostile test could write a pass line.

To take the guard away, delete the `reference-transaction` file from the hooks folder. Exit codes: 0 installed or updated, 1 refused or failed, 2 wrong arguments or no config.

### Exit codes

A number means the same in every command.

| Command | `0` done | `1` failed | `2` wrong usage, no config | `3` port taken | `4` not running | `5` interrupted |
| --- | --- | --- | --- | --- | --- | --- |
| `help`, `--version` | printed | | | | | |
| `init` | the file was created | refused: the port is taken, or a project is already there | a wrong option or word | | | |
| `start`, `restart` | the server runs, also when the janitor watcher could not start (a `warning:` line says so) | not started: a command sandbox, or this project's server may run but does not answer on the port in the settings; `restart` also while a gate runs or from a worktree | no config | another program holds the port | | |
| `stop` | this project's monitor does not run any more | something could not be stopped, or run from a worktree | no config | another program holds the port: nothing of it was stopped | | |
| `status` | this project's server runs | | no config | another program holds the port (`PORT CONFLICT`) | this project's server does not run | |
| `diagnostics` | printed | | no config | | | |
| `bind` | bound, or shown | refused: not run by a Claude Code session, or `AGENTDESK_CONFIG` is set | wrong arguments, or the named folder has no config | | | |
| `unbind` | unbound, or was not bound | not run by a Claude Code session | wrong arguments | | | |
| `credit-key` | the key was saved, handed over or deleted, or its status printed | cancelled, not saved, nothing waits for a key, or more than one project does | wrong arguments, or not a terminal | | | |
| `serve` | stopped by `SIGTERM` or `SIGINT` | stopped by an error | no config | another program holds the port | | |
| `gate` | passed | failed, or not run | wrong arguments, a time limit or lock wait that is not a number of seconds, or no config | | | interrupted: the Mac slept while the tests ran and the gate did not pass; no verdict on the code, run it again |
| `task` | `task new`: the task was created | the cap on open tasks is reached, or the backlog command failed | wrong arguments, or no config | | | |
| `merge` | the protected branch moved to the merge commit that passed the gate (a batch: every task was merged) | not merged (a batch: some task failed, was left out, or nothing moved): the gate failed or gave no result, a HEAD or the branch moved during it, a conflict, nothing to merge, or the main checkout is not on a protected branch | wrong arguments, a `protectedBranches` that is not a list of branch names, or no config | | | |
| `guard` | the hook was installed or updated | refused or failed: a git worktree, a hooks folder in the working tree or outside the repository, a hook AgentDesk did not write, or a `protectedBranches` that cannot be used | wrong arguments, or no config | | | |
| `watch`, `survey`, `feed`, `card`, `agent`, `wait`, `deploy`, `state-set`, `usage`, `janitor`, `ready-stats` | done (`watch --once`: a batch was printed) | the action could not be done or was refused | wrong arguments, or no config | | | |

"No config" means there is no `.claude/monitor.json` for the folder, it cannot be used, or the session's binding cannot be followed. `agent --task` that fits several working rows also exits 2. A word that is not a command exits 2, Node older than 20 exits 1. `start`, `stop`, `restart`, `status`, `diagnostics`, `serve`, `watch` and `janitor` ignore an extra word they do not read. A command stopped by a signal (`gate`, `watch` without `--once`, `janitor --watch`) ends by that signal.

Four helper scripts in the repository, not part of the plugin:

| Script | What it does |
| --- | --- |
| `node scripts/make-demo.js <new folder> [--port n] [--language en\|ar]` | Builds a made-up project to look at the page with |
| `scripts/export-clean.sh [target] [ref]` | Copies the tracked files into a new folder with a single commit and a neutral author, and checks the copy for things that must not be published, the owner's words included |
| `node scripts/owner-text-check.js [tree] [--all] [--project <folder>]` | Fails when a note or comment the owner typed on the monitor (20 characters or more, more than one word) is word for word in the lines added since the merge base with `main`, uncommitted changes of tracked files included; `--all` searches every tracked file. Line breaks, runs of spaces, comment markers (`//`, `#`, `*`), Arabic vowel marks and tatweel do not matter. It prints `file:line` and the request id, never the text. It reads `requests.jsonl` and its archives of the main checkout; it says that it skipped, and passes, outside a git checkout, where there are no requests (CI, another computer) and, without `--all`, where there is no merge base with `main`. A state file it cannot read fails it (exit 2). `npm test` (so this repository's gate) runs it, and `export-clean.sh` runs it with `--all` |
| `node scripts/release-notes.js <version>` | Prints the CHANGELOG section of one version, for the notes of its GitHub release |
| `node scripts/test.js [options]` (`npm test`) | Runs the test files with `node --test`, after `owner-text-check.js` when no file is named; on Windows it leaves out those listed in `test/windows-skips.json`. One such run at a time on the computer: see below |

**One heavy test run at a time on this computer.** Two or three suites at once load the computer until tests with time limits fail, so every full gate of every project, and AgentDesk's own `npm test`, first takes the machine lock: the system's lock on the file `~/.agentdesk/locks/heavy.klock` (in `AGENTDESK_HOME` when that is set). The file is never deleted; the lock belongs to the process that holds it open, and the system frees it the moment that process ends, however it ends, so there is nothing stale to break. On macOS the gate (`verify.js`) holds it itself and never passes it to a child, so a dev server its tests leave behind keeps nothing; `npm test` passes it to `node --test`, so killing the `npm test` above the tests does not free it while they run. Linux and Windows use the file lock `~/.agentdesk/locks/heavy.lock` (pid and start time of its holder) until the system lock has been tried there; `AGENTDESK_MACHINE_LOCK_MECH=kernel` turns it on for that try (`flock` on Linux, libuv's exclusive open on Windows). Before the first use the lock is tested: if a second open is not refused (a network home folder, say), the file lock is used. This is in addition to each project's own locks. The order is: the id lock, the checkout lock, the machine lock, the load wait, then `lane-full`; nobody waits for the machine lock while holding `lane-full` or a browser share. A full gate first waits, holding no lane lock, until its project's task gates have left their browser files; if one is still running 10 seconds after `lane-full` is taken, the gate gives the machine lock back until it ends. `gate.lanes.<lane>.machineLock` says which lanes take it (full yes, fast no). A waiting gate reports `GATE-STEP waiting-for-machine-lock`; the page row says who holds the lock (`~/.agentdesk/locks/heavy.holder.json`: the project name, never a path; for display only) and about how long it has left, or that the holder is unknown; the record says `phase: "queued"` and has no `startedAt` until the tests start. The wait is left out of the recorded seconds and the usual time (`machineWaitedSeconds` in the record), and does not count against the lock waits of the gates behind it with the same id or checkout (`state/locks/id-<ID>.queued`). The wait never fails a run: after `AGENTDESK_GATE_MACHINE_WAIT_S` (3600) seconds of waiting (a closed lid does not use it up), or at once when the holder is past its own limit (a gate's `gate.timeoutSeconds` plus 300 seconds, 4 hours when that is 0; `npm test` its own limit `AGENTDESK_TEST_TIMEOUT_S` plus 300 seconds, 4 hours when that is 0, both counted from the start of the tests), the run takes the second-level lock `heavy-2.klock` the same way, so runs that gave up still go one at a time, and then runs and says so in the log, in the feed and in amber on the page. The first holder after a gate that was killed outright waits up to 120 seconds for the test group that gate left running. A gate gives its command `AGENTDESK_MACHINE_LOCK_TOKEN`, so a gate or `npm test` inside it re-enters the lock and does not wait for it; a holder that cannot write its holder file (a command sandbox) gives `AGENTDESK_MACHINE_LOCK=off` instead, and says so. A gate whose lane takes the machine lock also gives its command `AGENTDESK_TEST_TIMEOUT_S=0`: an `npm test` inside it has the gate's limit. While that `npm test` waits for the old lock, the gate's limit and the cap the machine waiters judge it by grow by the wait; both waits of an `npm test` are left out of the recorded seconds. `npm test` prints `test lock: waiting for another heavy test run on this computer: <project> (<task>), since <time>`, then a short line every minute, and `test lock: taken after <n>s of waiting` (or `test lock: gave up after <n>s`) when it starts. For one release `npm test` also takes the old lock `~/.agentdesk/test-suite.lock`, which branches cut earlier know, under a gate too, so the `npm test` of such a branch does not run beside a full gate's tests. `node --test <files>` takes no lock. A gate whose command waits for the test lock reports `GATE-STEP waiting-for-test-lock` and leaves that wait out of its recorded seconds (`waitedSeconds`). `npm test` has its own time limit, counted from the start of the tests: `AGENTDESK_TEST_TIMEOUT_S` (1800; `0` = none), so no `timeout 600 npm test` is needed, and none should be put around it or a gate: such a limit counts the wait too. Where the file is missing and cannot be made (a command sandbox before any AgentDesk process outside it made it; the monitor server makes it when it starts), or the folder could be written by another user, or the lock file is a link, or the file lock cannot be made in the folder, the run says so and goes on at once without the lock. A sandboxed run can hold the lock on a file that exists; the monitor server makes both levels and their holder files when it starts, once `~/.agentdesk` (or `AGENTDESK_HOME`) is there; it does not make that folder itself. A run that gave up and cannot take the second level says that it runs without any lock. `AGENTDESK_MACHINE_LOCK_MECH=file` on macOS says that it does not keep out the runs on the system lock, and leaves a live holder's file as it is. An `AGENTDESK_HOME` that is not an absolute path or lies inside the project or the current folder is not used: the run says so and uses `~/.agentdesk`. `AGENTDESK_MACHINE_LOCK=off` skips the machine lock for one run (a gate records it, and the page and the feed say it runs without the lock); `AGENTDESK_TEST_LOCK=off` skips both locks of `npm test`, says so, and keeps its time limit; `AGENTDESK_TEST_LOCK_DIR` keeps the old lock in another folder (the tests of the lock use it).

## 3. Slash commands and the skill

| Name | What it does |
| --- | --- |
| `/agentdesk:init [name] [port]` | Runs `agentdesk init`, shows the file, what to adjust and what the project already has |
| `/agentdesk:start` | Starts the monitor and arms the button watcher; from then on the session coordinates, by the skill below. The first time in a project with work under way it also records that work |
| `/agentdesk:status` | Reports `agentdesk status` |
| `/agentdesk:stop` | Stops the monitor and the watcher task |
| Skill `agentdesk:coordinator` | The coordinator's procedure: session start, taking over existing work, agents, the pipeline, feed lines, cards, closing requests, the janitor after each hand-back. Project rules in `CLAUDE.md` win over it, except on what needs the owner's typed words, which no file can allow |

Only two commands are approved ahead: `status` in `/agentdesk:status`, and `watch --once` in `/agentdesk:start`. For the others Claude Code asks you or decides by your permission mode ([the command sandbox](GUIDE.md#the-command-sandbox)).

## 4. MCP tools

The plugin's MCP server is named `monitor`, so a tool's full name is `mcp__plugin_agentdesk_monitor__<tool>`. Each tool acts on the session's project and returns an error in a project without a config.

| Tool | Arguments (required in bold) | What it does |
| --- | --- | --- |
| `monitor_status` | none | Project, URL, root, state folder, ids of working agents, `openRequests`, `staleRequests`, and `next`: the list "Ready now" in short (ready, waiting and for what, idle over 6 hours, room). In `room`, `agents` says how many agents work of how many you allow at once, and `paused: true` is there during a [pause](GUIDE.md#how-many-agents-at-once-and-a-pause): tasks not yet started wait, those under way go on. `planLimit` is there once a usage limit of the Claude plan was met in this project ([how it is known](GUIDE.md#9-hooks-what-fires-when)): `now`, the limits still reached (`kind`: `5-hour`, `weekly`, `opus` or `sonnet`; `wholePlan`; `reachedAt`; `resetsAt`, `null` when not readable), `last`, the latest one that is over (also `overAt` and `overBy`: `turn`, `resumed`, `time` or `age`), and `unrecognised`, the shape of messages it could not read. It sees this project's sessions only |
| `monitor_feed` | **`text`**, `kind` (`info`, `done`, `warn`, `need`), `ref`, `truncate` | Posts one feed line |
| `monitor_agents` | none | The 40 most recent agent rows, working ones first |
| `monitor_agent` | `id` or `agentId`; **`role`** and **`status`**, or `addTask` (`TASK-n`) alone; `task`, `note`, `model`, `expectedMinutes` (1-360), `waitingOn` (`TASK-n` or `none`) | Corrects or completes an agent row: what hooks cannot know (failed, stopped, the task it now waits on). `addTask`: another task a working agent was given; both then count as being worked on |
| `monitor_progress` | `progress` (0-100), `expectedMinutes` (1-360) and/or `waitingOn` (`TASK-n` or `none`), `row` or one of `id` / `agentId` / `task` / `match`, `step` | An agent's own progress and what it is doing now; the page shows it instead of its estimate. `row`: the row key at the end of the agent's prompt, or told at its start in auto mode; it wins over `task` and `match`, which are used only when no row has it. `task`: the task's working agent, as `agent --task` finds it; when several rows fit, an error lists them and nothing is written. `expectedMinutes`: the run's expected time, set by the coordinator. `waitingOn`: the task this one waits on once its own work is done (also on a finished row) |
| `monitor_task_wait` | **`task`**, and `on` (`task:TASK-n`, `release`, `checks`, `review`, `time:<ISO>`, `other`) with `why`, or `clear` alone | Records why a task waits, or ends the wait, as the command `wait` does |
| `monitor_review_verdict` | **`verdict`** (`pass`, `changes`), one of `row` / `id` / `agentId` / `task` / `match` | Records a reviewer's verdict on its row: `changes` sends the task back to a fix. `task` works like `--task` with `--verdict` above: when several reviewers could be meant, the error lists their rows and keys. A `row` that no record has is refused |
| `monitor_decision_create` | **`title`**, **`summary`**, `options` (`[{label, effect}]`), `combinable`, `recommend`, `task`, `startsNothing`, `removes`, `ownerAsked`, `pictures` | Creates a decision card. `combinable: true` only when you may take all the options together: the card then has an "All" button. Default: no button. `task`: the tasks the question is about, or `none`. The card is refused while such a task (without `task`, one the title names) depends or waits on one an agent is working on, unless `startsNothing: true` says no option starts work on it. The launch hook refuses a build or fix on such a task too. `removes`: what you have today and lose with this choice, up to 20 short texts; the card's summary and recommended option then begin with "This removes: …". After you reject a card, another card for the same task is refused until you ask for it again: `ownerAsked` then carries your words (3 to 300 characters). Putting a choice off ("Later", "Not now") is no rejection, and the rejection ends when you accept a card for the task after rejecting (where a click is not on file, only a newer card that carries your words ends it). `pictures`: up to 6 image files under `backlog/docs`, as paths from the project root; the page shows no picture, the card gets one button per file that copies `open "<absolute path>"` (the quoted path alone where there is no macOS). A path with any of `$` `` ` `` `%` `&` `"` `'` `!` `^` `;` `\|` `<` `>` `(` `)`, a curly quote or a control character is refused |
| `monitor_card_details` | **`id`**, **`summary`**, `options`, `combinable`, `recommend`, `title` (for a `DRAFT-n`), `task` (for a decision), `removes`, `pictures` | Writes the explanation of a decision, task or draft. `removes` left out keeps the list; `[]` takes it off. `pictures` works the same way: left out, the list stays; `[]` takes it off. A task or draft refuses `pictures` |
| `monitor_suggestion_start` | **`id`** (`DRAFT-n`), `title` | Turns a suggestion into a task and returns the `TASK-n` |
| `monitor_user_action_open` | **`id`**, **`title`**, `detail`, `command`, `phrase`, `risk`, `question`, `delegatable`, `task`, `pictures` | Opens a step card or a question, and says when the page will not show it as waiting (deferred, or an earlier click still answers it). `pictures` as in `monitor_decision_create`; a card opened anew keeps none unless given again |
| `monitor_user_action_done` | **`id`** | Closes a step card |
| `monitor_request_close` | **`id`**, **`status`** (`picked`, `done`, `rejected`), `message` | Answers one of your clicks. For a note, `message` is the answer its card shows: required, up to 2000 characters. A card whose note is closed (`done` or `picked`) waits on the coordinator and leaves your count until its text changes. Each card goes by its own note: two unanswered decisions on one task both count, and an older one is muted only if its own note was closed. A note closed before this version mutes nothing; `asks: true` (optional) says the answer is a question to you, so the card keeps waiting on you |
| `monitor_record_deploy` | **`release`**, **`commit`**, `backupStamp` | Records a finished deploy |
| `monitor_usage` | none | Tokens per model as JSON, with the estimated cost (`costUsd`) per model and in total, the date the prices were checked and a note that it is not a bill. `note` is there when Claude Code is too old to count (it names the version needed), when counts were lost with a broken `usage.json`, or when the price file cannot be read |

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

An old name still works. When both are set, the new one wins, except for the hooks switch in the table, which is on when either name is `1`; a new name set to nothing counts as unset, so the old one is read.

| Variable | Used by | Meaning |
| --- | --- | --- |
| `AGENTDESK_CONFIG` (old: `MONITOR_CONFIG`) | commands | Names the config file explicitly instead of searching from the working directory. Only such a file may set `root` or point its folders outside the project. Hooks ignore it |
| `AGENTDESK_HOOKS_USE_MONITOR_CONFIG=1` (old: `DOCKSTRATOR_HOOKS_USE_MONITOR_CONFIG`) | hooks | Lets hooks obey `AGENTDESK_CONFIG` too (tests). On when either name is `1`, so `AGENTDESK_HOOKS_USE_MONITOR_CONFIG=0` does not turn off `DOCKSTRATOR_HOOKS_USE_MONITOR_CONFIG=1` |
| `CLAUDE_PROJECT_DIR` | hooks, MCP server, commands | Set by Claude Code. Hooks and tools find the project from it, unless the session is bound to another monitor |
| `CLAUDE_CODE_SESSION_ID`, `CLAUDE_PID` | hooks, MCP server, commands | Set by Claude Code. They tell which session this is, for `bind` |
| `AGENTDESK_HOME` | hooks, MCP server, commands, server | Where bindings and the page's settings are kept, if not `~/.agentdesk`. A full path outside the project and the repository around it; anything else is ignored |
| `AGENTDESK_NO_SYSTEM_KEY=1` | server, `credit-key` | For tests. Uses neither the system's key store nor its windows: the Console key is typed in a terminal when this work is turned on or its limit is raised, no window asks, and `claude` is not looked for in your login shell's PATH. Ignored when the project's own `.claude/settings.json` or `.claude/settings.local.json` names it |
| `AGENTDESK_KEEP_TEMP` | server | At its start a server removes, from the temp folder, the old folders of credit runs that a killed server with the same state folder left; those of another state folder stay. The monitor no longer removes the folders that earlier versions left, which name no state folder, nor those left before the state folder was moved or renamed: they stay until the system clears its temp folder. Any non-empty value stops that removal too. Tests set it |
| `AGENTDESK_SESSION_GUARD=0` | hooks | Turns off the session guard's reminders: pending clicks, the button watcher, questions and steps without a card, the health line that names new errors in `logs/hooks.log`, the reminders about task statuses and `git stash`, the reminder after the main session edits a file, and the notes about stopped Console-credit work and, at a prompt, an older plugin. Background job rows are still recorded |
| `AGENTDESK_TRANSCRIPTS_DIR` (old: `MONITOR_TRANSCRIPTS_DIR`) | usage | Has no effect any more: no session transcript is read. `usage` says so when it is set |
| `AGENTDESK_GATE_LANE=fast\|full` (old: `VERIFY_LANE`) | gate | Forces a lane |
| `AGENTDESK_GATE_NO_CACHE=1` (old: `VERIFY_NO_CACHE`) | gate | Runs even if the tree already passed |
| `AGENTDESK_GATE_BATCH=TASK-a,TASK-b` | gate | Set by `merge` with several tasks: the tasks whose merges this run tests; the log and the record name them |
| `AGENTDESK_GATE_TIMEOUT_S` (old: `VERIFY_TIMEOUT_S`) | gate | Overrides `gate.timeoutSeconds` (`0` = no limit) |
| `AGENTDESK_GATE_LOCK_WAIT_S` (old: `VERIFY_LOCK_WAIT_S`) | gate | How long to wait for another gate (default 900; `0` refuses at once) |
| `AGENTDESK_GATE_BROWSER_WAIT_S` (old: `VERIFY_BROWSER_WAIT_S`) | gate | How long one wait for the full lane or the browser lock may last, counted from when that wait starts (default 2700; `0` refuses at once). A `MAIN` gate does its load wait first, then takes the full lane. Time the holder of the lock spends waiting for another full test run of `npm test` is not counted. |
| `AGENTDESK_GATE_NO_PREFLIGHT=1` (old: `VERIFY_NO_PREFLIGHT`) | gate | Skips the janitor round before the gate, and the gate keeps no record of its own headless browsers and emulators for the janitor |
| `AGENTDESK_GATE_LOAD_MAX` (old: `VERIFY_LOAD_MAX`) | gate | A `MAIN` gate, and every gate that takes the machine lock (after taking it), waits while the 1-minute load average is above this (default 10; `0` = never wait). A value of this one or the two below that is not a number of 0 or more is refused by every gate (exit 2) |
| `AGENTDESK_GATE_LOAD_WAIT_S` (old: `VERIFY_LOAD_WAIT_S`) | gate | The longest such wait, then it runs anyway (default 600) |
| `AGENTDESK_GATE_LOAD_POLL_S` (old: `VERIFY_LOAD_POLL_S`) | gate | How often it looks at the load while waiting (default 30) |
| `AGENTDESK_GATE_MACHINE_WAIT_S` | gate, `npm test` | The longest wait for the machine lock, counted in poll steps (a closed lid does not use it up), then the run goes on without it and says so (default 3600). Not a number of 0 or more: refused by every gate (exit 2) |
| `AGENTDESK_MACHINE_LOCK=off` | gate, `npm test` | Skips the machine lock for this run, and says so in the log; a gate also in its record, so the page and the feed show it |
| `AGENTDESK_MACHINE_LOCK_MECH` | gate, `npm test` | `kernel` turns on the system lock on Linux (`flock`) and Windows for a first try there; `file` forces the file lock. Unset: the system lock on macOS, the file lock elsewhere |
| `AGENTDESK_TEST_TIMEOUT_S` | `npm test` | AgentDesk's own suite stops after this many seconds, counted from the start of the tests (default 1800; `0` = no limit), also with `AGENTDESK_TEST_LOCK=off`. A gate whose lane takes the machine lock sets it to `0` for its command, which has the gate's limit. Waiters for the machine lock judge the run by it plus 300 seconds |
| `AGENTDESK_GATE_NO_CAFFEINATE=1` (old: `VERIFY_NO_CAFFEINATE`) | gate | Does not keep the machine awake during the gate: no `caffeinate -i -s -w <gate pid>` on macOS, no `systemd-inhibit` on Linux |
| `AGENTDESK_GATE_BACKGROUND_QOS=1` (old: `VERIFY_BACKGROUND_QOS`) | gate | Opt-in. With `1`, `true`, `on` or `yes` (any case) the gate's test commands run at background priority (macOS `taskpolicy -b`, elsewhere `nice -n 10`; children, Chrome and Next inherit it), so the machine stays usable while a gate runs. Unset, or any other value, runs them at normal priority. Off by default because its cost on tests with tight timing limits is not measured yet; the gate log's `priority:` line says which mode ran |

Internal, not promised: `MONITOR_STATE_DIR` (the server reads another state folder, for a replay instance on a test port; it archives nothing and does not start the token count), `MONITOR_INDEX` (the server serves another page file from the monitor folder), `MONITOR_REPLAY` (JSON that marks a replay instance: it writes no token file, refuses page settings and work on Console credit, and writes nothing to the backlog; other clicks, such as a decision or a note, are still taken and recorded in the state folder it reads; its `files` and `gates` can stand in for the running test files and add gates shown as running), `MONITOR_NET_FAKE` (JSON that fixes the internet connection the page shows; read only when `MONITOR_STATE_DIR` is set), `MONITOR_COPIES_TTL_MS` (for tests: at least how long, in milliseconds, what was read from the other working copies is kept before it is read again; default 15000) and `AGENTDESK_STALL_MIN` (minutes a working agent may be quiet before the server shows it as silent; default 30).

## 6. Local HTTP endpoints

The page uses these. The server listens on `127.0.0.1:<port>` only (IPv4 loopback; every URL it prints uses `127.0.0.1`, because `localhost` can resolve to `::1` first), and refuses a `Host` that is not `127.0.0.1:<port>` or `localhost:<port>`. They are not a public API: they are [internal](#7-stability) and may change in any version.

| Endpoint | Method | Answer |
| --- | --- | --- |
| `/` | GET, HEAD | The page. It sets the click token as the cookie `agentdesk_token_<port>` (`HttpOnly`, `SameSite=Strict`, `Path=/`). The token is new at every server start and is never sent in a JSON answer or header. Local tools running as the owner read it from `<stateDir>/action-token` (mode `0600`, rewritten at each start). After a restart an open page asks for `HEAD /` once and sends the click again |
| `/api/whoami` | GET | `{ project, root, port, pid, pidSpace, version }`: which project answers on this port; `pidSpace` says where `pid` is valid (another container or sandbox has its own). While the page's scripts do not compile, also `pageError` and `pageErrorSince`; while the state cannot be built, also `buildError`, `failingSince` and `hint` (empty unless the error is a refused permission) |
| `/api/state` | GET | Everything the page shows: tasks, decisions, step cards, suggestions, agents, feed, requests, pipeline, deploy, machine, usage, and in `work` the settings for starting work with the number of working agents. `?since=<rev>` answers `{ unchanged: true }` when nothing changed. Each decision, step card and suggestion carries `fp`, a 16-hex fingerprint (sha256 prefix) of its title, summary and options (labels and effects) |
| `/api/schedule` | GET | "Ready now". `/api/schedule/compare` and `/api/schedule/learned` were removed and answer 410 |
| `/api/schedule/next` | GET | The same list in short, in English, for the coordinator (`monitor_status`); the read is logged |
| `/api/gates` | GET | Running and recent gates with their tests. `?limit=<n>` sets how many recent gates (1 to 60) |
| `/api/feed?before=<at>&id=<id>&limit=<n>` | GET | Feed entries older than the given one (`skip=<n>` still works) |
| `/api/item/<id>` | GET | The details of one task, decision, step or suggestion |
| `/api/diagnostics` | GET | `{ text }`: the diagnostics of a problem report ([SECURITY.md](../SECURITY.md) says what it holds) |
| `/api/credit` | GET | Work on Console credit: whether it is on and may start tasks, why it was stopped, the limit and our estimate of what was spent with the project's current key (`spentUsd`, since `since`), which is what counts against the limit (a new key starts a fresh count, the same key added again goes on with its own), what was spent with every key in all (`allUsd`) and this month (`monthUsd`), both only to be shown, about how many tasks the rest is enough for (`tasksLeft`, null until three costs are known), how many tasks wait for a higher limit (`tooDear`), where work goes and the sides of the last 10 tasks started, whether a key of this project is saved and since when, and the tasks that ran (`runs`), each with what became of its work (`review`) and what the reviewing model said (`verdict`, `findings`), and for an error its HTTP `status` and a short `reason`. `service` says that the service does not answer (`kind`: `network` or `overloaded`) and when the next try is (`until`), and a run that waits has `waits`: `kind` is one of these two, with `until`, or `owner` (a label holds the task) or `turn` (no place is free yet), without `until`. Never the key |
| `/api/credit/<setting\|key\|stop>` | POST | The clicks for it. They need a cookie that only the page is given; the token of local tools is refused. Turning it on, raising the limit and deleting the key also wait for a yes in a window of the system. Where work goes (`source`, `ofTen`) is set without a window, since it lets nothing more be spent. No address starts a single task. `plugin/monitor/lib/credit-service.js` describes them |
| `/api/requests/issued?ids=…` | GET | What the server recorded for those request ids (the watcher's check) |
| `/api/action` | POST | Records a click. Needs the page's `Origin`, the header `X-AgentDesk: 1` and the current token: the page's cookie, or the header `X-Monitor-Token` with the content of `action-token`. A wrong or old token is answered 403 `stale token`. Body: `type`, `target`, and `choice`, `note`, `comment` where they apply. A click on a decision, step or suggestion card also carries `fp`, the fingerprint the page got with that card: the server answers 400 `card changed` when the card's text changed since, and 400 `reload the page` when `fp` is missing (a page opened before this check). On a decision with two or more options `note` is the label of the picked option; any other text, such as the list the "All" button sends, is answered 400 `pick one option` unless the decision is `combinable`. `comment` is the owner's typed note on a decision (plain text, 1 to 2000 characters after trimming), allowed on `decide` and on `note`, the type for a note sent alone: it settles nothing, never blocks the card and is left out of `requests` (the newest one per open decision is in `notes`, with the coordinator's `answer`, `answeredAt`, `stamp` and `isNew` once it is answered; a closed decision is there while its answer is new, for 7 days at most, with `closed`: its `status`, and `mine` with the `choice` and `note` of the owner's click when that click closed it, or `clicked` when they took an option after their note and the status says something else). `read_answer` marks such an answer as read: `target` is the decision and `fp` the answer's `stamp`, with no other field; an answer corrected since is answered 400 `card changed`, and no line is added to `requests.jsonl`. The settings of the page are `set_parallel` (`target` `on` or `off`), `set_agents` (`2`, `3`, `4`, `5`, `6`, `7` or `8`) and `set_pause` (`on` or `off`), with no other field; any other value is answered 400 `invalid setting`, and one that cannot be saved 500 `setting not saved` with a `hint` |
| `/map`, `/api/map/points`, `/api/map/area` | GET, POST | Only when `pages.map` is set. `/map` sets the same token cookie as `/`; a POST to `/api/map/area` needs the page's `Origin`, `X-AgentDesk: 1` and that token. The GET answers of `/api/map/*` no longer carry `X-Monitor-Token` |

## 7. Stability

The names in the first list below stay: this promise holds from version 1.0.0. The 0.2.x releases before it promised nothing; [MIGRATION.md](../MIGRATION.md#from-02x-to-100) says what changed on the way.

What is promised:

- The keys of [`.claude/monitor.json`](#1-the-config-file), with their types and what they do.
- The [commands](#2-commands), except those marked internal, with their arguments and options, and the [slash commands](#3-slash-commands-and-the-skill).
- The names of the [MCP tools](#4-mcp-tools) and of their parameters.
- The lines `watch` prints (`NEW`, `OPEN`, `DONE`, `UNVERIFIED`, `UNCHECKED`) and the lines `gate` prints (`GATE-STEP`, `GATE-FAIL`, `GATE-DONE`): the first word and the order of the fields. The explanation in parentheses at the end of a line is wording and may change.
- The documented [exit codes](#exit-codes).
- The [environment variables](#5-environment-variables) in the table, under the new and the old names. The `CLAUDE_*` ones belong to Claude Code and follow it.
- The status of a decision answered on the page, in `backlog/decisions/`: `accepted: <option>` (`rejected: <option>`), with `; ` between the options of a combined answer and `…` at the end of a very long one. Without a listed option it is `accepted` or `rejected` alone. With Backlog.md 2 it is always the word alone, and the option is in the decision's "Decision" section; when that section holds text without Backlog.md's own markers, the option is not written there.

A new version may add keys, commands, options, tools, parameters, kinds of line and step names, so a script should skip what it does not know.

**Removing or renaming** a promised name takes a new major version. From 1.0.0 on, a renamed name keeps working under its old name until that version, and a warning names the replacement. The `MONITOR_*` and `VERIFY_*` variable names, renamed before 1.0.0, are read without a warning.

**Internal**, and free to change in any version: the commands `serve`, `state-set` and `ready-stats`, the variables `MONITOR_STATE_DIR`, `MONITOR_INDEX`, `MONITOR_REPLAY`, `MONITOR_NET_FAKE`, `MONITOR_COPIES_TTL_MS` and `AGENTDESK_STALL_MIN`, the `--json` output of commands, what MCP tools answer, the files of the state folder and their formats (including what `state-set` edits), the wording of hook messages and of the session-start note, the [HTTP endpoints](#6-local-http-endpoints), the markup of the page, and whatever a command or tool prints that the list above does not name.

**Your data survives an update**: tasks, decisions, cards and the feed you already have stay, also when the format of the file that holds them changes.

