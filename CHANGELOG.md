# Changelog

All notable changes. Versions follow [semantic versioning](https://semver.org): from 1.0.0 on, the names listed under [Stability](docs/REFERENCE.md#7-stability) change only with a new major version.

## 1.8.5 (2027-01-01)

**Update: one status bar at the top of the Work page says what the coordinator is doing now, the «Needs you» box is smaller and quieter, and typing in it is no longer lost.** The coordinator's answer shows in about a second, the push guard and the janitor read words and names more exactly, and a remote gate run is no longer cut after 30 minutes.

To update, run `claude plugin marketplace update agentdesk`, then `claude plugin update agentdesk@agentdesk` (`claude plugin list` shows the name you have). Then restart Claude Code and run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder. If you added the optional permission rule for the wait for your clicks, change the version in it. If you use the remote gate, copy the new `setup-server.sh`, `gate.sh` and `summarize.js` from the plugin's `monitor/remote-gate/` folder into one folder on the server, and run `setup-server.sh` there as root with the same two values as the first time (this computer's runner public key and the runner name). An old copy of these files installs the old `gate.sh` again.

### The page

- **The top of the Work page is one status bar.** It says what the coordinator does now (its own step, such as a push, a release, a test run or an agent start, and for how long), then «Healthy» or the first critical alert, then «Details n» ([guide](docs/GUIDE.md#the-now-line)). The coordinator's words take the room the health leaves; where they do not fit, the steps before give way first, a cut ends in «…» at a word (inside a single long name), and the words in full are in the tooltip and first under «Details». The «0 critical» and «n info» counts, the level headings and the order line are gone. The words are read from the plugin's hooks: `on-agent-tool.sh` and `on-bash.sh` keep one line per tool call of the coordinator session in `run/coordinator/`, and secrets are masked before anything reaches the page. The [privacy policy](PRIVACY.md#what-it-stores-and-where) names these files, what they hold (for a while also the beginning of some calls' input, unmasked) and when they are removed.
- **The «Needs you» box is smaller and matches the rest of the page.** It is a plain panel with a thin amber bar on its start edge and no amber background, and its heading, lines and buttons are as small as the other panels'. It is drawn only when it holds something. «Waiting for the coordinator», «Deferred» and «Ready to start» are small toggles in its heading, and a ready task's line shows its title and id, then the state of your click when there is one, then quietly, in the room left, its criteria count, age and tags (in a narrow line a tag is its icon; what does not fit is in the line's tooltip). The order line and the bottom hint are gone, and a slow internet connection no longer puts a line in the box (the header icon still turns amber). The five tiles now sit first on the Work page.
- **The «Needs you» box folds to its heading.** An arrow at the end of the heading puts every card and list under it away and leaves the count and the toggles. A new card does not open it; anything that takes you to a card does, and it then stays open. While it is folded and the work stops, the status bar says so on the Work page too. This browser keeps that choice.
- **The status bar and the toggles of «Needs you» are closed on every page load.** This browser no longer remembers which of them you opened.
- **Live operations lists the newest first** in each of its groups (running, waiting or failed, ended). The row of icons and model names above the table is gone, so the table starts higher; each icon says what it means in its tooltip and to a screen reader.
- **The model mark is a star in the model's colour, not a cloud** (Fable red, Opus purple, Sonnet blue, Haiku yellow). The badge of a task on your Console credit is a key alone, with no «API» word. The badge of a build started on the subscription past the credit is gone: its reason reads under «State now» when you open the task.
- **Four fixes to the page.** A decision whose note the coordinator holds keeps its place in «Needs you», marked «Your note is with the coordinator» with the coordinator's latest words (on a narrow line they show in the opened card), and is not counted; a message given when the coordinator picks the note up shows on the card, tagged «working on it». A step's button reads «I did it», with no green and no tick. In the Feed tab each task chip follows the end of its line. From 1000 to 1279 px every live operations row is one line: the phase column is narrower and cuts a long phase with «…», and the wait chip is «⌛ TASK-9».
- **Fixed: typing in «Needs you» lost text and the keyboard.** A redraw from the status tiles (a card's age ticking was enough) put an older draft back into the note or answer box and took the focus away. Every redraw of the box now keeps the newest text, the focus and the selection, and the card you type in is not folded behind «All». A long answer you opened with «Full answer» stays open until you close it.
- **The coordinator's answer shows on the open page in about a second.** While a note you sent in the last 2 minutes, or a click of yours sent or changed in the last 2 minutes, waits on the coordinator, a page in view asks the server every second instead of every 5; after that, and after a failed read, the usual pace.
- **Fixed: «Needs you» offered «Start» on a task that waits on another one.** A click on it was refused when an agent worked on that other task. Such a task now says which task it waits on, with «Defer» and «Cancel» and no «Start»; its details panel does the same, and it is not listed as ready.
- **Fixed: the page still said «critical» after the load had fallen** (this changes the plugin's hooks). When the load drops, the monitor waits 2 minutes before it lets work start again. During that wait the alert is now a grey information row, not a critical one, and gives the time at which new agents and tests start if the load stays low. The load tile follows the reading, and the refusal of an agent launch gives the same time.
- **Fixed: a long title in «Needs you» showed its end when it was cut** (an English title on the Arabic page, or the other way round). A title, and the short line after it, are now cut at their end, and an id on that line shows whole: the title gives way first.
- **The phrase to type in the chat is the size of the card's text**, and its Copy button is smaller.
- **Fixed: eight faults of the 1.8.4 page** (this changes the plugin's hooks): the janitor repeated its line about idle worktrees; the push guard's feed line was English on an Arabic page; a cut line of mixed Arabic and English showed the wrong end, out of order; the Agents tab said «no report» where the Work tab showed an estimate; the greyed «Most agents at once» did not say why; a task whose result never reached you was offered with «Start»; the Gates table had no counts for a gate on the server and put a running gate's percent under «Time»; a finished task still showed a click the coordinator had refused, with its question.
- **Fixed: the page raised its own error report after a click.** When a redraw took away the focused button (in «Needs you», for example), the page raised «TypeError in keepingFocus».

### The coordinator, the guards and the janitor

- **The coordinator is asked to re-arm the button watcher wherever it was missed** (this changes the plugin's hooks): the end of every turn of the coordinator session is held while no watcher runs, also right after the exit of its own watcher (no more 30 minutes between two reminders); after a watcher that ended `BLOCKED` it is held once and says so. Every prompt past the 2-minute grace says the watcher is not running, the prompt that brings the watcher's own exit says «re-arm it now», and so does the coordinator's first `monitor_request_close` while none runs. A second `watch --once` in the same session ends at once with one `ALREADY` line, and one whose output goes to `/dev/null` refuses to start. The page's «button watcher is down» line now names the cause (the coordinator did not re-arm it) and the remedy (type any message to the coordinator).
- **The push guard reads more of your words the way you mean them** (this changes the plugin's hooks). Some words that counted as your approval no longer do: a phrase of two or more words in quotes that open and close on the same line approves nothing; opening a pull request is no release; «ارفع» together with the word «version», or with a version number after «ل»/«لل»/«إلى»/"to" (plain digits with a dot, such as 1.8.5, not 1.8.5-beta or v2), is no push («ارفع الـ version»). «الـ PR» reads like «PR», and «اعمل الـ release notes» or a link asked for («ابعت الـ PR») approves nothing. A release named in the step before the order counts only when the order points back at it: «جهز 1.8.5 وانشرها» and "tag v1.8.5 and push it" approve a release, «راجع النسخة وارفع الفرع» and "tag v1.8.5 and push" only a push and a pull request, and "bump to 1.8.5 and publish to npm" those and the npm publish. A card step whose phrase names a publishing action now tells the session what the guard will read it as approving ([reference](docs/REFERENCE.md#the-push-guard)).
- **The load guard no longer pauses tests or stops a gate once the load has fallen** (under 0.8 times the danger line, which is 3 times the core count). If the load rises again before the guard lets go, a step whose time has come runs then. Tests already paused stay paused until the guard lets go, and new agents and gates still wait until then.
- **Fixed: the janitor asked about a clean, merged worktree of a Done task when a word followed its number** (`task-9-port`), saying its name had no task id. Such a worktree is now removed without a question after 24 idle hours (the branch stays), its task's agents and gate keep it, and a question about one no longer says the name has no task id.
- **The janitor no longer removes a worktree or its branch when further numbers follow the task's in the name.** Such a name (`TASK-9-2-port`, until now removed with its branch as TASK-9; `task-1.8-port`, a date) is never removed on a shortened reading, and an agent or gate of TASK-9.2 keeps it ([the janitor](docs/JANITOR.md)).

### Console credit and the remote gate

- **Builds keep to Console credit first again** (this changes the plugin's hooks). A `[sub: …]` reason past the credit now needs a kind from a closed list, written `[sub: kind: what]`: `browser` (the build makes pictures, a mockup or a recording), `network`, `ssh`, `outside`, `hooks` (also `settings`, `rules`), `release` or `unfinished`. A reason with no such kind, or with tests, checks, git, a worktree, commands, size or speed anywhere in it (file names and versions aside), is refused, and the hook says which; «needs browser tests» no longer starts a build on the subscription. A description that also mentions `[sub:]` in its words is read right (that mention was taken as an empty reason). The reason stays on the agent's row only when the launch would have been refused without it, so the count of first builds past the credit leaves out launches with the places full and fix rounds, and names the kinds (for example «3 hooks, 2 browser, 1 release»). A review, research or plan run that is done no longer keeps its task from the credit, so the build after it can start there, and the hook refuses exactly the builds the credit would start; a stopped, failed or stale review, research or plan run never lets a first build pass unrecorded.
- **Fixed: a remote gate run was cut after 30 minutes.** `gate.sh` did not turn off the time limit of `npm test` itself (1800 s), so a slow run on the gate server ended with no result before the gate's own 2700 s limit for each part. Its test containers now get `AGENTDESK_TEST_TIMEOUT_S=0`. The server runs its own copy of `gate.sh`: to get this one, update the server as the steps at the top of this version say.

## 1.8.4 (2026-12-31)

**Update: one «Needs you» box holds everything that asks you, the page says when Claude Code waits for your permission, and the report window can send the report itself.** «Remaining» and the load warning are also more truthful.

To update, run `claude plugin marketplace update agentdesk`, then `claude plugin update agentdesk@agentdesk` (`claude plugin list` shows the name you have). Then restart Claude Code and run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder. If you added the optional permission rule for the wait for your clicks, change the version in it. If you use the remote gate, run `setup-server.sh` again on the server, as root.

### The page

- **One «Needs you» box at the top of the Work page holds everything that asks you**: decisions, questions, steps, tasks that need a decision, permission waits, a stopped click watcher, a lost or slow internet connection, a refused key, work on credit that stopped, AgentDesk's own error and the alerts you can fix. They are in three groups (the work stops now, waits on your answer, when you are free), oldest first, one line each with its main button; a line opens in place with every option. The first 5 show, then **All**, and an answer you have not read always shows. While something stops the work, the top line says so on every tab instead of «Healthy». The hand button and its count in the header, the «Waiting on you» panel and the alert strip's «Needs you» level are gone; rows of the strip that ask nothing are now Info, and its text is smaller.
- **The page says when Claude Code waits for your permission**, or for your answer to a question: on the agent's row with the tool's name and how long ago, and in the «Needs you» box for the main session. It uses two new hooks, and only shows the wait: it does not answer the prompt or hold it up, and it keeps the tool's name, never what the tool was asked to do. After you click «Allow», the line stays until the command ends. Needs Claude Code 2.1.335 or later.
- **«Remaining» no longer calls a task «stalled» when it is in the gate or waiting for something.** Every task of a running gate shows in Live operations, a new group «Waiting for something» holds tasks that wait and says on what, and a task with a bug still shows its state.
- **The report window has «Send now»**: it shows the exact text, then sends it as a GitHub issue with your own signed-in `gh`. Without `gh` it says why, and the GitHub button stays. More of AgentDesk's own errors now raise the report alert (the monitor server's and the page's, not only a hook's).
- **A very high load shows as critical at once** (more than 3 times the number of cores), and the load guard acts after 20 seconds instead of a minute.
- **The mark of an agent that ran on your subscription after the Console credit limit is now two amber icons**, a sparkle and a person, with no text.
- **«Ready now» no longer lists DEPLOY in a project with no deploy.** A project deploys when `monitor.json` has a `deploy` block or a deploy is on record. If yours deploys without backups and has recorded none yet, add `"deploy": {}`.

### Cards, the janitor and tests

- **A clean-up card no longer recommends removing work that is not in main.** When a worktree has unmerged commits, changed files or ignored files that would be lost, its first and recommended option is «Look into them first», and «Remove their folders» says that the branch stays. A worktree you lock with `git worktree lock`, or one of a task that is not Done, is never asked about.
- **A test run no longer stays for ever**: the janitor keeps a run whose starter is still alive for one hour, then asks you about it (it does not close it by itself).
- **The coordinator corrects an open decision card in place** instead of opening a new one.
- **With the remote gate on, the MAIN gate runs on the server too.** `agentdesk gate MAIN` runs there with the same checks as a merge, and says so when the server gives no result instead of testing on this computer. Neither `next` nor the page asks for a MAIN gate over a merge that already passed its full gate, on the server or here.
- **A sharded remote gate refuses a part that ran fewer tests than the files it was given.**
- **The usual times learn from first runs only.** A resumed agent's later runs no longer count, and its first start and the time guessed at launch now stay on record. An agent resumed before this version lost its first run, so it is left out, and a usual time with fewer than 3 runs left is not shown until new runs gather. The page shows the same things as before.
- **The guards read commands more as the shell does**: a line continuation inside a word, an escaped blank, a `<<<` here-string and `env NAME=value` with any name are no longer misread.
- **Small faults a new user met are fixed**: `init` works with a main branch of another name and warns when `npm test` would fail; a port changed before the first start leaves no old `.claude/launch.json` entry; a check whose command does not start prints why; a lock wait shows a local time; and the expected time of a check no longer claims a setting you never made.

### Windows (beta)

Windows is still experimental and not supported.

- **`/agentdesk:status` and `/agentdesk:stop` are expected to work there**, and `stop` ends the server. Tasks and decision cards are expected to work with Backlog.md installed. See [the trial page](docs/WINDOWS-BETA.md).
- **The load is shown as not known** instead of 0.
- **The gate does not start**, because it cannot stop its tests there, and the kill and checkout guards refuse nothing.

### Old names

- **The steps for updating from 0.2.x and from the two old names are gone** from the documents. An install under the marketplace's old name `agentdesk-local` gets no note about it any more. A process or command under the old name `dockstrator` is no longer treated as AgentDesk's, and the variable `DOCKSTRATOR_HOOKS_USE_MONITOR_CONFIG` is no longer read: use `AGENTDESK_HOOKS_USE_MONITOR_CONFIG`.

The guides, in English and Arabic, were also brought up to date with what the program does.

## 1.8.3 (2026-12-30)

**Update: every alert is in one strip under the header, the Agents tab opens with «Whole project», a card's pictures open in your photos app, and a line-by-line review fixed many small faults.** The janitor no longer makes one card per old worktree, and more secrets are masked.

To update, run `claude plugin marketplace update agentdesk`, then `claude plugin update agentdesk@agentdesk` (`claude plugin list` shows the name you have). Then restart Claude Code and run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder. If you added the optional permission rule for the wait for your clicks, change the version in it. If work on your Console credit was on, turn it on again: this release mends how secrets are masked, so a credit host from before it is ended. If you use the remote gate, run `setup-server.sh` again on the server, as root.

### The page

- **Every alert of the page is in one strip under the header**. Three counts, Critical (red), Needs you (amber) and Info (grey), the most important alert and **All (N)**; open, every row sits under its level and each level folds on its own, kept in this browser. The header's «N alerts» pill is gone, and the rows that sat under the health cells (the alerts, the coordinator role line, «Ready now» and the last full gate) moved into the strip; the cells stay where they are. The role line is grey information now, also after the coordinator edited a file itself, and its button says **Show files**; «Ready now» has an **Open** button. A slow or lost internet connection also gets a Needs you row beside its amber or red icon, and high machine load a row beside the **Load** cell: Needs you when high, Critical in danger.
- **The Agents tab opens with «Whole project»**: gates passed and failed, decisions closed, agents that worked, and a bar of each model's share of the tokens since install, counted over the whole project instead of since midnight. The «Today» line under the Work tab's recent changes is gone. The gates come from a new counter, `gate-tally.json` in the state folder, which `agentdesk gate` and the remote gate bump for every gate that really ran and passed or failed; it starts at 0 with this version, and the panel says since when it counts.
- **A new decision card shows at the top of the waiting panel:** decisions are listed newest first, by their date and then their number, not in the order of their files.
- **A card's pictures open in your computer's photos app.** Each picture is now a button on the card, **Picture 1**, **Picture 2** and so on, with the file name when you point at it; a click opens the picture in Preview (macOS) or the default image app (Windows, Linux), where it zooms as far as you like. The viewer inside the page is gone. The monitor opens only a picture a card lists, with the same checks as a click on the page; an SVG opens in a new browser tab with its scripts off. When a picture cannot be opened, the page says so.
- **The release card shows releases made as one squashed commit outside the main branch.** A `v*` tag now counts when its content is in the main branch, not only when the tag is on it; `wait --on release` reads the same list, so such a release ends the wait. A wait recorded before this update may end at once, when a tag that now counts is not among those it saw.
- **The version on the release card** is set like the task id on the gate card, no longer larger and bold.
- **The release card no longer shows the date under the version.** The tooltip still says it.
- **In Arabic the model clouds stand at the far left of the key under the operations list**, reading Fable, Opus, Sonnet, Haiku from left to right, each cloud left of its name.
- **The Arabic page uses one word for each term.** Session, coordinator, agent (المساعد, no more «وكيل»), branch and the like stay Arabic. Repository, server, monitor, plugin, janitor, gate, merge and deploy keep Arabic with the English in parentheses where the page first names them. Commit, push, worktree, hook, tokens, main and cache are written in English. The push guard is «حارس الـ push».
- **The Arabic page and docs add “(terminal)”** beside the Arabic word for it, written with its article; the Arabic word stays.
- **The Arabic guide, reference and README use one word for each term.** Words such as repository, server, port and gate are in Arabic, with the English in brackets the first time in each file; commit, push, worktree, hook, tokens, main, rebase and cache stay in English.
- A task status edited in the backlog shows on the next `/api/state` also when a rebuild began just before the edit.
- A feed or requests file that cannot be opened for a moment keeps what was read before, with a warning, so answered cards no longer come back.
- A card whose write to the backlog kept failing is written again on a new click, or after an hour.
- A request that fails inside the monitor is answered at once instead of hanging.
- The monitor does less repeated work: an unchanged list of ready tasks no longer rebuilds the page, and opening a task's details no longer blocks it.
- Another website can no longer make your browser start the monitor's rebuilds.

### Work on your Console credit

- **Console credit first can no longer be passed with "needs tests".** A `[sub: reason]` that only names tests, git, a worktree or commands is refused like none, also where the tag used to skip the check: a run on the credit edits files and the reviewer runs the tests. The coordinator skill now says a task fits when the change is file edits, decided and labelled `credit-ok` when the task is created. The snapshot at each prompt counts only open tasks that could start on the credit without the label and says how many of the last 10 first builds went past the credit with `[sub:]`. An agent row started past the credit shows a small **sub** mark with its reason in the tooltip.
- **Fixes from the line-by-line review, in the work on Console credit.** A task that is still at work, or waits for a label or for money, keeps all its runs in the record when a month turns or sixty other runs end, so its next slice or its review is no longer refused as «it had all its slices» and paid work no longer stays unreviewed. A try after a pause that does not start no longer leaves its mark on the pause, which had stopped every waiting task and every new one until the next stop or yes. A monitor that only shows recorded state (a preview or a replay) no longer writes `stopped` into the real record when «Stop» is clicked, and no longer saves the area of `/map`. A stop while a higher limit is being asked about answers «refused» instead of an error, a run from before runs had tags goes on counting against the limit once it is a sum, a limit of 0 is no longer told to Claude as work that «stopped by itself», a record that names a folder outside the worktrees unlocks nothing there, a credit host file left behind by a killed host no longer blocks the credit for good once another program has its process number, and a credit host says «still here» right after the Mac wakes.

### The coordinator

- **A click the coordinator picked no longer stays «waiting on the coordinator» after its work ended.** At the end of a turn the coordinator is asked, at most twice per click in each of its two states (work ended; no task after 30 minutes), to close each click it picked whose tasks are all Done or merged after the click, or that no task does 30 minutes after the click; a `batch-end` line names the open clicks on the tasks it merged. The monitor also closes an approved decision's click by itself when a task labelled `decision-N` that existed before the click is merged after it, and a message the coordinator writes after that replaces the generated one.
- **"Ready now" no longer says merge, or start a fix, from a gate result older than the task's last build or review.**
- **Mockup pictures land where a card can show them.** The coordinator skill has the mockup agent save them under `backlog/docs/mockups/task-<n>/`, and a card refusing a picture from elsewhere says so, so the coordinator no longer copies it itself.
- **Agents run only the tests of what they changed.** The coordinator's brief tells builders and reviewers to run the affected test files and the project's quick checks, not the full suite, which runs in the gate.
- A killed gate no longer keeps the coordinator from hearing about idle work or a wait that no longer holds, and a wait on a deleted task ends.

### Gates and merges

- **A closed lid no longer counts as time.** The load guard no longer pauses tests and stops a gate the moment the Mac wakes, `npm test` no longer stops a run that slept through its limit (and at its limit it now ends the whole test tree, not the runner alone), a gate's load wait, a waiter for the machine lock, a gate lock held in a container and a short write lock no longer give up or break a live holder after a sleep, and a monitor restart is no longer read as a sleep that puts the idle wake off. A limit on the load wait (`AGENTDESK_GATE_LOAD_WAIT_S`) no longer ends the load guard's hold.
  The load guard also starts again a gate it stopped when the monitor was restarted during the danger, stops again tests their own run had resumed, and no longer pauses the test files a `merge` runs. A merge the files bisect blames gets its own failed record, a merge worktree of a quick check, a test-file run or the macOS lane is cleaned up when its merge died, one locked in a dev container on the same repository is no longer taken for dead from the Mac, and the auto gate stops a batch whose state it cannot write. The checkout guard knows `stash`, `restore`, `cherry-pick`, `revert`, `commit`, `am`, `bisect`, `apply`, `clean`, `checkout-index` and `read-tree -u`, and follows `cd -`, `pushd`/`popd` and subshells; the kill guard reads a here-document a shell runs and the options of `sudo`, `env`, `nice`, `command` and `exec`. `export-clean` also searches file names and link targets.
- **A red batch costs less.** Two optional commands for `merge`: `gate.quickCommand` (here `npm run guards`) runs before each full gate, and a branch that turns it red while main stays green is named failing without a full gate. `gate.filesCommand` runs the failing files of a failed full gate again and on main: a test that fails on main too, by the same name, no longer counts against the batch (main moves with a ledger line `mainAlsoFails`, and the feed names the tests); otherwise the bisect runs only those files, then one full gate on what moves. Whatever moves main still had a full gate on that commit. `npm run guards` also runs the config-key, dictionary-key, Windows-skip and hook-name list tests, and stops at its first red.
- **Merging main into a reviewed branch no longer costs a new review**. The automatic gate keeps a `pass` when all that was added since the review began is merges of the main branch with no hand edit, or with conflicts resolved only in the changelog and docs, and the feed says so. Any other change drops the verdict as before.
- **A sharded remote gate keeps the short runs of `merge`.** Its log, one TAP stream per shard, is read shard by shard (each must be sure, the count must be the record's, no failure in two shards) instead of making every such log unsure.
- **The runner is no longer distrusted for a fault of this computer**: when the local recheck fails where the runner passed, the failing files run once more here first (with `gate.filesCommand`); only a red or unsure rerun writes `remote-gate-distrust.json`.
- **The remote gate can run the suite in shards side by side,** one container per part, one test file at a time in each by default; the longest files are spread first (`test/durations.json`), so the long ones no longer end the run alone. Shards are off until root sets `shards=` in `/usr/local/libexec/agentdesk-gate/tuning` on the server; set it only after every Mac using the runner has this release. Without it the runner works as before. The signed record covers every part (its result, counts and files), and this computer accepts a pass only when every part passed, the counts add up, and together the parts ran each of the commit's test files exactly once; a killed part is no result. The same file sets files per part and memory per part (by default the memory is split so that the parts fit the server). A commit that cannot be cut runs whole. Run `setup-server.sh` again to install the new server files.
- **Remote gate server:** the Mac's key is now written in `/etc/ssh/agentdesk-gate/` (root's) and sshd reads it from there for the gate user, never from that user's home; run `setup-server.sh` again to move it. The ssh answer of each run ends at once instead of up to a minute late.
- **The remote gate tries once more when its ssh connection drops,** with a fresh nonce, and keeps what ssh said and how long the server was heard in `logs/remote-gate-<commit>-<nonce>.drop.log`. A signed answer, a runner error, a login or a timeout is never retried. On the server, a test container now gets three quarters of the server's memory, at most 8g, and the kernel kills a test before `cloudflared` or `sshd`; the signed record says when a run ran out of memory and its peak memory (optional fields, older Macs read it as before), and `merge` prints them. **The server part needs root to run `setup-server.sh` again on the server.**
- The automatic gate and the clean-up of a gate's load card know a process by its start time in any language and time zone: neither takes a running one for gone because the text differs.
- **A merge that was killed no longer stops the automatic gate for good.** Its temporary worktree now names the merge's process; the auto gate ignores one whose merge is gone and the janitor unlocks and removes it. A stop that comes between two gates also removes it. When the auto gate waits on a merge for long, the feed says which one (and how to remove an old worktree that names no process).
- **The macOS lane of the remote gate** has the gate's time limit, ends its whole process tree on a stop or at the limit, gets `node_modules` like a local gate, and the janitor no longer closes what it started.
- **The remote gate holds the task's gate lock** while it runs, so a task gate running at the same time does not overwrite its record.
- **A merge moves the protected branch only if the main checkout is still on it,** checked again right before the move.
- **The single and the batch merge judge an unclean checkout alike:** files the tests leave behind no longer stop a batch; files there before the tests stop both.
- **A merge whose `package-lock.json` differs from the main checkout's** is no longer tested with the main checkout's `node_modules`: its gate does not run and says why.
- **A gate killed while it waited** no longer keeps its task's worktree for hours: the janitor sees that its process is gone.
- **The auto gate still sees a review that asked for changes** after that reviewer's row was archived.
- A gate that waits long for the load or the machine keeps its own locks fresh, so a lock whose holder cannot be checked is not taken from it after 3 hours.
- **Gates, the janitor and the server agree on a process in any language and time zone.** Every start time is read in C and UTC, and its end is found by its date, not at 24 characters. Before, a gate started from a terminal with another language or `TZ` could take a running gate's lock, so two gates ran in one checkout; `stop` could miss a running janitor; and outside English the page showed no running gate and the load guard never acted. Locks, `run/server.json` and the credit host's file written before this update are still read: a holder that lives keeps them. The shell fallback of the kill and checkout guards reads them the same way.
- **The load guard never forgets a test tree it paused.** When `ps` gave no answer just as the danger ended, the tests stayed stopped until the gate's time limit failed it. It now resumes the gate's test group anyway and tries again on the next tick.
- **The load guard leaves a merge's gate alone** (it runs in a temporary worktree outside the project), and never starts again a gate whose folder is gone, which recorded a false failed gate.

### The janitor

- **The janitor no longer floods the page with one card per old worktree.** A worktree named `task-12` or `task-12-1` is read as TASK-12 or TASK-12.1, so once it is merged and clean it is removed by itself like the others; every safety stays (uncommitted files, commits not in main, ignored files, a working agent or gate). What is still asked about in one run goes on one card that names each, and a worktree that has an open card never gets a second one, also when the card was made but its id was not read.
  The janitor also removes a worktree only once its task is Done in the backlog. A background job that ended, a picture the main checkout has too, and work a later agent finished no longer hold a worktree. Each card says the real reason. A closed Mac waking for a few seconds no longer starts a run, and a sleep no longer kills a run or a card half-way.
  It now looks at every worktree git lists for the repository, wherever it lives, so the old `../<project>-wt/` folder is cleaned by the same rules, at most 25 worktrees a round, each written to the log as it goes. Only one janitor card is open at a time; it names at most 20 rows and says how many more wait. An `agents.json` that exists but cannot be read stops the round before anything is closed or removed; before, it counted as "nobody works".

### The push guard

- **A push guard set to block stays block when the saved settings file has a problem,** and only `agentdesk push-guard` in your terminal lowers it. A click and the command at the same moment no longer lose each other's change.
- Block now holds when `.claude/monitor.json` is broken or has a wrong value. The guard used to let the push through without a word; it now reads the mode from `~/.agentdesk` without the config and refuses.
- A token or password in a push command is masked in `push-guard.log`, on the feed and in the warning or refusal the session gets: any user part of a URL (`https://<token>@host`) and the value after `Authorization: token` or `Bearer`. Other logs that mask command lines mask these too.
- More publishing commands are seen: `pnpm --filter x publish`, `npm --tag beta publish`, `yarn npm publish`, npm's shortened `npm pub`, `gh repo create --push`, and any `gh api` call that writes to `repos/…` (also given as a full URL or `repositories/<id>/…`) or runs a GraphQL mutation (a body read from a file or a variable counts as one, and so does a write to an endpoint in a variable). Options are read as git, gh and npm read them, so a dry run turned off again (`--dry-run --no-dry-run`, `npm publish --dry-run false`, `--dry=false`, `--no-dry`), npm's shortened command after options with values (`npm --tag beta pub`), a shortened option (`--push-o --dry-run`), bundled flags (`-fo --dry-run`, `-iX PUT`) and a quoted `git -c` value with a space no longer hide a real push.
- A message that holds a command you ran in the app (`!`) or its output approves nothing: those blocks carry no id, so text faked inside them cannot be told from yours.
- A pasted block, a system reminder or the output of a command you ran in the app no longer lets the text after a fake closing tag inside it count as your words, and a prompt with a tag left open approves nothing.
- English sentences that forbid or report a push no longer approve one: "you can't just push it", "nobody should just push it", "I saw you push it", "don’t push it" with a curly apostrophe.
- An order after "and", "then", «ثم» or «و» counts on its own when the step before it starts with a known imperative (run, fix, test, review, «راجع», «أعد», «صلّح» …): "run the tests and push it" and «راجع التعديل ثم ادمجه وانشره» approve what they name. A negation or a question anywhere in the sentence still approves nothing, and so do sentences that only speak of a step: "it is forbidden to test and merge it", "I am going to review and merge it", «هعيد الفحص وادمجه», «فكرت اراجع وانشر».
- A prompt is recorded even when the config is broken, so an earlier go-ahead no longer stays for later turns.
- A session bound to another monitor is held to the strictest mode of that monitor and of the project it pushes from.
- `AGENTDESK_HOME` set in the `.claude/settings.json` or `settings.local.json` of a project, or of a folder above it, is ignored by the hooks and by the `pre-push` git hook, so a cloned project cannot move the home folder and lower the mode.
- The `pre-push` git hook reads a dry run only from git push's own flags after `push`, as git reads them; `git -c … -n push` is a real push.

### Guards

- **A Bash call starts 2 hook shells instead of 9.** The agent's sign of life and the six Bash checks (kill, checkout, branch, task, temp folder, push) run in one shell before the call, in the same order, and the first refusal ends them with the same answer; the sign of life and the background check run in one shell after it. On Windows each hook command is a Git Bash process that may flash a console window.
- A secret written as JSON (`"password":"…"`, `'api_key': '…'`, also with escaped quotes as in `curl -d "{\"password\":\"…\"}"`) is now masked in what the monitor stores and prints. Before, only `password=…` was. Also masked now: a password glued to `-p` in a MySQL or MariaDB command (`mysql -pS3cret` shows `mysql -p***`, also inside `bash -c "…"` or `$(…)`; not in prose: notes, steps and feed lines) and a URL password that holds `@` (`https://user:p@ss@host`). A bare JSON value such as `"max_tokens": 4096,` no longer takes the comma or `}` after it with it.
- The branch guard refuses a shortened `--no-verify` (`--no-verif`, `--no-v`), which git accepts.
- When the push guard itself fails, the shell fallback also counts `gh api`, `gh repo create` and `npm pub` as publishing.
- `agentdesk card toString '{}'` (or another name every object has) is refused as an unknown verb with exit code 2, instead of printing `card: [object Object]` and exiting 0.

### Fixed

- **Fixes from the line-by-line review, the small ones that were left.** A time that is missing, or ahead of the clock, no longer reads as new or as the year 2000, so the janitor keeps the work of a bound session and nothing is held for good. After the machine slept, the limit on agents at once still counts the agents that were at work (while the monitor runs), and a gate keeps its turn to start. The branch guard, the push words, the role line and the question and step readers no longer misread a BOM, `-m` text, «cancel» or a fence inside a line. A batch merge takes a branch stacked on an earlier one along with it and names it in that merge, the remote gate removes its worktree on a stop (also while it waits for the server) and reads test file names with any letters, commands inside `$( )` or `bash -c` are seen by the deploy and main-gate checks, and a reftable repository is said once. In Console credit, a late answer of the host goes only to the server that asked, a key that could not be deleted stays on record, a Stop while the key store is asked opens no question, and the record stays readable however many runs it holds. An Opus or Sonnet limit no longer silences the free-places line, which then names the limit reached, `stop` signals only the monitor it knows, and `WORK` times say UTC. On the page, short ages never say "60m" or "24h", the alert sound comes back after an interruption, a click that arrived is not reported as lost when the browser's clock is ahead, and «Defer loading…» or «No-code editor» are ordinary choices, not «later» or «no».
- **Fixes from the line-by-line review, in reading the backlog, the cards and task ids.** A task or decision saved with CRLF line ends keeps its checklists in the drawer and no longer shows its front matter; a front-matter list written at its key's column (`- TASK-9` under `dependencies:`) is read; a task file named only `task-12.md` opens and is moved to In Progress; a draft or decision whose id is spelled in another case can be clicked; an agent row whose task is a number no longer stops every state build. TASK-3 and TASK-003 are one task for «Remaining», waits, the status reminder, the agent limit, «Ready now» and the janitor, and `gate task-12` records TASK-12's gate. `card details` without `options` keeps the card's buttons and recommendation, a lowercase id is stored as the page reads it, `__proto__`-like ids and a step `task` that is not one id are refused, no decision is created while its explanation cannot be written, and a `backlog` that hangs is stopped after 60 s. «Deployed today» counts a merge made before the earlier deploy was recorded; a page asked for while its dictionary is missing is a 500, not a stopped server; a click whose request is recorded is answered as recorded when a later step fails; one failed safety tick no longer ends the 30-second rebuild.
- **Fixes from the line-by-line review, on the monitor page.** A credit record that cannot be read is said as broken in the gear, where the panel's drawing stopped and could leave its controls disabled until a reload. The page keeps reading the credit while it is off and its panel closed, so a key typed in a terminal or a change made in another window shows without opening the gear. The same search typed again after clearing the field shows its results, not the hint. A refused click whose redraw fails no longer leaves its card's buttons disabled. A time that cannot be read shows the dash instead of "NaN". "Yesterday" in the news feed is the calendar's day also the night after a clock change. A recommendation that could not be read once is asked for again, and again when the card changes. A failed gate or side agent with no end time is treated as old in every browser. "Send selected" is off when its note would be longer than the server takes. A new page version no longer reloads the page under the report or help window. A project name with " - " in it is whole in the header. The gates, credit, schedule and diagnostics reads end after 15 s, the schedule is read once at a time, and a drawing error in them is written to the console instead of being lost.
- **Fixes from the line-by-line review, in the commands, the button watcher and the config.** A `.claude/monitor.json` that is there but cannot be read is now said as a broken config, where the hooks went silent. A list in it that is not a list (`protectedPorts`, `permanentWorktrees`, `remoteHosts`, `janitor.unscopedKinds`) is refused instead of counting as empty. The streaming watcher no longer prints one click twice. An answer of the monitor that breaks off counts as no answer (`wait`, `next`, `status`, the watcher). `state-set` writes only the six files it names, and `--patch` finds keys with dots such as `TASK-12.2`. A note or step that begins with `--` stays text, and the task `none` takes a row's task off. `unbind`, `init --port 0`, the janitor's stop and its log, and a few reminders that one failing step took with it are fixed too.
- **On Windows, the programs the monitor starts no longer open console windows that flash,** such as the janitor run after an agent ends. Nothing changes on macOS or Linux.
- The clean export judges each home path and e-mail address by itself, so an allowed one no longer hides a real one on the same line, and fails on a deny-list line that is no regular expression. A state file that holds `null` no longer stops the server, task files with CRLF line ends are read, subtask ids such as TASK-12.10 keep their digits, an open decision is no longer overlooked in a folder of more than 400, and `backlog draft promote` and `backlog task --plain create` no longer pass the cap on open tasks; at the cap a suggestion now stays a suggestion when work on it is started.
- `init` refuses a name of spaces or a `--repo` outside the project before it writes anything, instead of writing settings every later command refuses; the name is trimmed. `stop` no longer ends with a raw `ESRCH` when the janitor ends by itself meanwhile. A pid of 0 or below in a record never counts as a running process.

### For people who work on AgentDesk

- The README's "Privacy and safety" list (English and Arabic) now names the remote gate, which it had left out.

## 1.8.2 (2026-12-29)

**Update: a new project gets a port no other project holds, the server says when a plugin update left it broken, the report window is one step, and the page is shorter and clearer.** The push guard also takes plain Arabic words for a merge and a release.

To update, run `claude plugin marketplace update agentdesk`, then `claude plugin update agentdesk@agentdesk` (`claude plugin list` shows the name you have). Then restart Claude Code and run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder. If you added the optional permission rule for the wait for your clicks, change the version in it.

### The page

- **The report window is one step.** It opens prepared: "We found the error and prepared the report", one optional note (from the gear: one question, "What happened?"), and a short list of what will be sent, with a green line that counts what the cleaning replaced. **Read the full text** shows the whole text with the marks highlighted, with **Edit text** and **Copy text**. The diagnostics are a switch, on by default, and go into the link. One button, **Open GitHub and send**, opens a new short form (`monitor_report.yml`: two boxes, labels `bug` and `from-monitor`) with everything filled in; the window then asks **I sent it** (hides the alert) or **I did not**. **No GitHub account? Copy the report** copies it all. The title no longer carries the whole error line or a masked value. A report too long for a link first drops the last diagnostics lines and is copied; the window says so in a neutral line, and a success never shows in red. Gone: the Cancel button (× stays), the editable diagnostics box with its copy button, and the "Added automatically" line.
- **A decision card shows its pictures as thumbnails.** A click opens one large inside the monitor, instead of a button that copies a command to open it.
- **"Ready now" says why a ready task has not started:** new tasks are paused, parallel work is off, the agent limit is reached, the machine load is very high, or places are free and the coordinator has not started it yet.
- **A task's details start with where it stands.** **State now** and **Task record** (build, review, gate and merge, with times and models) come before the description.
- **Running operations get the room.** When the rows do not fit, **Remaining** folds to its title and opens on a click.
- **Recent changes folds the lines the program writes by itself** (a gate or job started in the background, a task ready and not started, the cleanup's notes) into one grey line that opens on a click. **Important only** turns the folding off and on. Lines written before this update are not folded.
- **"Later" on a decision card now defers it.** The card stays in the deferred list, where **Restore** brings it back. A note typed with it reaches the coordinator.
- **The count on All tasks counts open tasks only,** and the archive button has no number.
- **The deploy box shows the latest release and its date** when no deploy is recorded, and a project with no deploy has no empty Deploys panel.
- **An agent's row shows the task's title** from the backlog; the agent's description is in the tooltip.
- **The agent count counts only agents at work.** One that delivered its report and only waits on a background command is greyed, says so and is not counted.
- The coordinator's role line and the last full gate share one line; the commit and date are in a tooltip.
- **Removed:** the **Recent agents** block (the Agents tab lists them) and the chip in **Remaining** that counted cards waiting for you (the button at the top counts them).
- The task id in the header's gate box is no longer bold.

### The coordinator

- **It hears about free places and ready tasks while work runs,** not only when everything has stopped: with each of your messages and each agent's report. A ready task that nobody started is named again every 5 minutes, and a task that waits for you can be recorded so (`--on owner`) and leaves "Ready now".
- **It is woken when the running work changes, not only by your clicks and ready tasks:** a batch or a gate starting or ending, a branch a batch left out (with what to do about it), an agent of another session or of the Console credit ending, a recorded wait that no longer holds, and ready work while nothing runs. This covers work the server starts by itself, which woke nobody before. A wait "on checks" is now refused while no gate or batch holds or queues the task. New setting `workWake`: a gate or batch start wakes too unless `wakeOnStart` is `false`, and `maxPerHour` (12) limits the less urgent wakes. A wait "on release" in a repository with no commits now says so.
- **Agents already running when the monitor was set up show as working,** and old In Progress tasks are not asked about until the existing work is recorded.
- It puts at most one mockup on a decision card, and a before/after comparison is one labelled picture.

### Setup, the server and gates

- **A new project no longer gets a port that another project holds.** `init` and `start` record each project's port in `~/.agentdesk/ports.json`; `init` picks a free one and refuses a held one.
- **`init` adds `.monitor/` to the project's `.gitignore`** and says so; `start` in an older project that does not ignore it warns once.
- **A server left broken by a plugin update is now said, and `/agentdesk:start` restarts it** when no gate or deploy runs.
- **`stop` refuses while a gate runs,** and a restart that fails no longer leaves the project without its janitor. `status` says when the janitor is not running.
- **A gate that waits for the machine gets the next turn.** New test runs of AgentDesk's own `npm test` now wait behind it, so runs one after another can no longer keep a gate waiting.
- A gate whose process was killed no longer leaves its tests running: the janitor closes them, frees its locks and records the run as interrupted.

### Guards

- **The push guard takes plain words for a merge and a release,** such as «ادمج طلب 12», «أطلق v1.2.0» or "push the work", and counts two actions joined in one message. A negation, a question or pasted text still approves nothing.
- The hook commands of the shell scripts are now plain `sh "<script>"; exit 0`. A guard that cannot run no longer fails with an exit code: the kill, checkout, push, branch, task and edit guards refuse or warn by their kind, and the temp-folder and background hooks let the call through without a warning.

### Fixed

- Work on your Console credit: with the runs on a credit host, a first build is now refused while the next turn is the credit's. The coordinator is also told how many credit places are free and how many open tasks lack the `credit-ok` label.
- Small clean-ups for a project with work under way: `survey` names an In Progress task with no branch and no commit; a damaged ledger of clicks is read from its copy; the reminder of waiting clicks no longer counts unverified lines; your own `.claude/launch.json` keeps its layout; a hand-recorded agent row not updated since a restart shows as unconfirmed.

### For people who work on AgentDesk

- A change no longer edits the user docs; they are updated once, at release, in both languages.
- The plugin's README names the remote gate under Network, and `ssh` and `ssh-keygen` among the programs it runs.

## 1.8.1 (2026-12-29)

**Update: an idea goes to a decision card before any work starts, the button watcher says so when a sandbox cuts it off from the monitor, a high load no longer holds new work, and the report button sees and hides more.** A gate's tests can no longer reach your running monitor, and the push guard keeps a release named after a merge. Everyone should update.

To update, run `claude plugin marketplace update agentdesk`, then `claude plugin update agentdesk@agentdesk` (`claude plugin list` shows the name you have). Then restart Claude Code and run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder. If you added the optional permission rule for the wait for your clicks, change the version in it.

### The page

- **An idea goes to the decisions list instead of starting at once.** On an idea card and in its details, **To decisions** replaces **Do it** (Later and Dismiss stay). The coordinator opens a decision card from the idea (Do it / No, and Defer); the idea leaves the suggestions panel while that card is open, and the work starts only when you say yes there. New click type `suggestion_to_decision`; `monitor_decision_create` takes `idea`.
- **Dismiss on an idea is applied by the server, like Later.** It keeps your reason in the draft's notes and archives the draft, so the idea cannot come back after 14 days; when that write fails, the click waits for the coordinator as before. The help window names all three buttons and says what **Later** does.
- **An idea parked for later that becomes a task loses the label `later`**, so it can start instead of staying held (`monitor_suggestion_start`).
- **The icon key above Running operations holds one line again.** «No result» and the dash for «no model» are gone from it. The rows keep their icons, and the dash in the model column now says in its tooltip that nobody works on the task or that the model is not known.
- **The report button sees every hook's errors and hides more before you send.** Errors of the push, temp-folder and task-creation guards (`guard-push`, `guard-temp`, `guard-task`) now reach the alert line, the report and the diagnostics; a hook not known by name shows as "A part of the plugin failed". The cleaning also hides OpenAI, Slack, Google and npm keys and JSON web tokens (everywhere secrets are masked), and in the report text relative paths, branch names, gate hosts, internal host names, IPv6 addresses and your full name. The window now says it tried to hide these and may miss some. **Ignore** and **Review report** both act on the newest error the line names, and **Open in GitHub** no longer hides the error for 7 days, since the page cannot know whether you pressed Submit.

### The coordinator

- **The button watcher no longer waits for ever where it cannot reach the monitor.** On Linux the command sandbox has its own network, so `watch --once` run inside it printed each click once as UNCHECKED, said wrongly that the server was not running, and never woke the session (issue 19). Now, when the server runs but cannot be reached from there, it prints one `BLOCKED` line and exits with code 3, and the coordinator runs it again outside the sandbox; a click is still never shown as real without the server's check. The diagnostics text has a line with the watcher's heartbeat, the clicks still pending and the sandbox state.
- **A high machine load holds only gates and full test suites.** New builds, reviews and fixes still start: the coordinator's instructions, its `next` answer, the ready feed line and reminder, and the end-of-turn check no longer stop them on high load. A load in danger still refuses a new agent, as before.
- **A fault in AgentDesk itself now comes with a suggestion to report it.** The coordinator opens one optional card per kind of fault, pointing to gear → **Report a problem** with a text ready to paste; only you send it. The note about new hooks-log errors names the same button.
- **The coordinator writes ideas again.** Its instructions say when: as soon as work or a review shows something worth your choice that nobody asked for, and in a short look after each release or finished batch, one idea per draft and never with an agent started only to hunt for them. The rule had been lost in a rewrite of the instructions, and no idea was written since.
- **The coordinator keeps the backlog through its commands only.** Its instructions now say it never writes, copies or moves files with Bash, `backlog/docs` included: the agent that made a file puts it there.

### Gates and guards

- **A gate's tests can no longer reach your running monitor.** The automatic gate gave its tests the project's own config, and one test stopped the real monitor with no word in its log. A gate's lane, the remote gate's macOS lane and `npm test` now drop `AGENTDESK_CONFIG` and every other variable that names a project or a state folder, and the server writes a dated line to `server.log` when a signal stops it.
- **A go-ahead that names a merge and then a release keeps both.** The push guard read «ادمج 18 وارفع 1.8.0» as a merge only, so it would have stopped the release.
- **The credit host starts with no shell command line built from paths.** It is started through a fixed script, `credit-host-start.sh`, that takes the paths only as arguments and still forbids files of its memory; two tests do the same. This answers the four code-scanning alerts on the public repository, which were all false positives.

### Other changes

- **The privacy policy names everything AgentDesk keeps outside the project.** [PRIVACY.md](PRIVACY.md), [plugin/README.md](plugin/README.md) and the guide now name the push guard's record of your messages in `~/.agentdesk/owner-prompts/` (whether you typed a message and which kinds of action it asks for, never its text), and say that the Console key is held by the credit host, a separate small process, not by the monitor's server. The steps to remove everything now include `~/.agentdesk`.
- **A checklist for an early Windows trial (beta).** [docs/WINDOWS-BETA.md](docs/WINDOWS-BETA.md), also in Arabic, gives a volunteer the steps to try on a real computer and says what does not work. Windows is still not supported, and the list has not been done on a real computer.

### For people who work on AgentDesk

- **A pull request whose macOS tests got no machine is run again by itself.** The retry that covered pushes to `main` now covers pull requests too, only when no job that ran failed, and never when the branch has a newer run.
- Two browser tests that failed now and then on GitHub's macOS machines (the credit page's limit and the agents tile's width) wait for what they click and for the new width, and a test checks that each Bash guard passes on the status of a node that aborted before it ran (a notice, never a refusal).

## 1.8.0 (2026-12-28)

**Update: work on your Console credit holds up far better, and new guards keep the coordinator to its role and your main branch to work that passed its gate.** A lost connection, a cut-off answer or a slow check no longer fails a paid run, your yes outlives a planned restart, and money goes out a slice at a time. The coordinator hands work to agents instead of editing files itself, says what it waits for, and its turn cannot end with ready work and nothing running. `agentdesk merge` moves main only to a commit that passed the full gate, an optional git hook holds to that, and a push guard checks the pushes and releases that Claude runs against your own words. Many faults are fixed, so everyone should update.

To update, run `claude plugin marketplace update agentdesk`, then `claude plugin update agentdesk@agentdesk` (`claude plugin list` shows the name you have). Then restart Claude Code and run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder. If `monitor.json` has a `deploy.backupPattern` without `{stamp}`, correct it or remove the key: it is now a config error. If you added the optional permission rule for the wait for your clicks, change the version in it. AgentDesk now needs Node.js 22 or newer: check with `node --version` before you update.

### Work on your Console credit

- **A lost connection or an overloaded service no longer fails a task on Console credit.** The work waits, tries again by itself after growing pauses, and goes on from what the task had changed. Before every start the monitor looks whether there is a connection at all, so an ordinary outage starts no run and costs nothing. Nothing is spent in a pause, a lost connection counts as one whole answer unless it is certain that no request got there, the limit holds, no new yes is asked for, and the page and `monitor_status` say so.
- **Your yes for work on Console credit outlives a planned restart.** A small process beside the monitor keeps the key, so a restart or an update no longer asks again. Stopping the work or the monitor, a crash, a reboot, or deleting or replacing the key still ends it. A run that has started no longer needs the plugin's files, so an update during a run does not break it. When a stop took your yes, one line on the main view says that the work is off and how to turn it on again; × hides it, also in your other open tabs.
- **A task on Console credit gets its money a slice at a time, and paid work is no longer lost at a cap.** A run may spend one slice: $0.25 on Haiku, $0.50 on Sonnet, $1 on Opus, $2 on Fable. When a run uses up its slice, its steps or its time, what it wrote is committed and is no failure, and the next slice goes on from it while the work brings something new to the files. A slice with nothing new gets one last slice, told to finish the smallest whole part; then the task ends as stuck, one failure, with its work kept and no review. A review gets one more slice to give its verdict. A task comes to six slices of its model and to no more than half of what is left when it starts, never under one slice; what a lost connection cost does not count against that. A task whose next slice the rest does not cover waits with its work kept until you raise the limit, and its row says what it needs. Opus now starts with $3.40 left and Fable with $6.80 (they needed $4.20 and $8.40).
- **A too-long answer no longer loses a paid run.** One answer may be 16,000 tokens and every run is told the limit. A run cut off for length, or whose tool call is cut off twice in a row, has its work committed and goes on once more, also where little credit is left: after a stop for cut tool calls the run counts what `claude` reports, plus the most a request it had already announced can cost. Because answers can be longer, Haiku now needs $0.49 and Sonnet $1.46 left to start (they needed $0.47 and $1.38).
- **The limit counts each key on its own.** A new key starts a fresh count and needs your yes again; adding the same key again carries on its count. A key that no longer matches the project's key record is refused with what to do, and an edit of that record ends your yes and never starts a fresh count.
- **A slow check of who asks for the key no longer ends a run.** On a busy Mac, when `ps` or `lsof` runs out of time while the monitor checks that the asker is the run's own `claude`, the check is made again with more time (10, 20, then 30 seconds, at most 60 in all) and `claude` waits. The key still goes out only after the check passes; a refused check or another asker gets nothing at once.
- **Runs say how they really ended.** When Console refuses the key, the run says so and is charged only what is known, and the runs beside it keep their own ending. A run that another one's end stopped (one did not use your key, or changed the git link of its folder) ends as `wrong-payer` or `tampered`, says what stopped the work and counts as no failed run. In the alerts a stop at a cap with work waiting for review is amber, a passing trouble neutral, a refused key one red alert naming the tasks it stopped, and a stop you asked for has none. The details of a task say why it ended with an error, short and without the key.
- **No build over unfinished work.** A stopped or failed agent holds its task from the credit while its worktree or branch (`worktree-agent-<id>`) has uncommitted changes or commits that are not on the main branch, new files included.
- **Your changes of the work on Console credit reach Claude's session.** Turning it on or off, another limit, where work goes, how many at once, and a key added or removed each print a line, so Claude looks at once at what now fits. Only the server writes these lines, once your yes went through; they never hold any part of the key.
- **«Credit first» now binds Claude too.** While the credit comes first (or it is its turn by the share) and has a free place, the first build Claude starts on the subscription for a task the credit would take is refused, and Claude is asked to label the task `credit-ok`. `[sub: reason]` (3 to 80 characters) in the description lets the agent start. Later builds, reviews, research, plans, fixes of a credit result, launches with no task id and every doubt are never refused.
- The credit panel's figures agree with each other: a run that ends while the page reads is never counted by half. `credit-key add` ends when its terminal closes.

### The page

- **Five cards across the top:** agents, gate, deploy, load and usage, in one row where they fit. The expected-finish cell is gone; the server still gives the estimate in `GET /api/schedule`. The header above is one row: name, health, tabs and tools.
- **A gate that waits for its turn is called waiting, not running.** The Gate card names the gate that runs and says "waiting" when every live gate only waits, with running and waiting gates apart in its tooltip. The Load tooltip, the "In use" chip, the diagnostics, the coordinator's correction and the kill guard's refusal say the same, and a task whose gate waits shows an hourglass.
- **A gate on your own server is shown as on the server.** While a remote gate runs there, the header chip says `Server (Linux): gate TASK-n` and does not light this machine, and its row in the Gates table says it runs on the gate server; its macOS lane and recheck run here and are listed as local.
- **One health list in the alert strip, with when each problem began.** The server finds more problems by itself: the button watcher down, results not delivered to you, the janitor failing or not running, ready tasks not started, the server started inside the command sandbox, and a guard that is off (grey when you turned it off on purpose). A problem shows after it has lasted a minute, gets one feed line, and leaves by itself when it is over. Each check stays silent where it cannot be sure ([guide](docs/GUIDE.md#alerts)).
- **Running operations say what happened, not what may come next.** A task whose build or review ended with nothing else on record reads "Handed back 4m ago". "Waits for the review" shows only when such a wait is recorded, and a recorded wait of any kind stands on the row in place of the next step's name. A finished task with no deploy on record reads "Done". The key above the list is one row: a word beside each icon that does not speak for itself, then the four model clouds with their names.
- **Remaining says why a task stands.** "Waiting for your decision", "You put it off", "Reason not recorded", and "Begun" under "Stalled, nobody on it" for a `To Do` task that was begun and has nobody on it.
- **A role line on the Work tab** shows how many agents the coordinator handed work to and how many times it edited files itself. `"roleLine": false` turns it off.
- **Cards say more.** A card can carry the exact words you must type in the chat, shown whole with a **Copy** button. A decision or step card can name up to 6 pictures, each with a button that copies the command to open it. A decision can begin with what it removes. On a card whose options can be combined, each option is a tick box and "Send selected" sends the ticked ones together.
- **A decision option says whether it means yes, no or later**, and the buttons follow it instead of guessing from the words. «لا» on a card is sent as a rejection; «لا ضرر», «لا مشاكل» and «لا مانع» (also with tashkeel) are a yes.
- **The waiting count only counts what waits on you.** A card whose note the coordinator already answered waits on the coordinator, and of several cards on one task only the newest counts.
- A task labelled `bug` shows a bug icon. «Read» on an answer in the decisions list closes the list. Every row of Live operations keeps its id and title on one edge, and the last agents stay reachable while the finished list is open.
- **Help** stands beside **Report a problem** at the foot of the gear's menu, each with an icon, and opens the window on how to use the page.
- **Up to 10 agents at once.** The number on the page now goes from 2 to 10. An older version that reads a saved 9 or 10 reads 8 and keeps the rest.
- The suggestions panel shows every draft of the project's backlog, also one without the `suggestion` label.
- Easier to read in a narrower window: from 481 to 560 px the running operations put the title on a line of its own, and from 544 to 760 px the gate card keeps the task id whole.

### The coordinator

- **The coordinator keeps its role.** Five role lines come at every prompt, every session start and in a compaction's summary. Its own `Edit`, `Write` and `NotebookEdit` calls are refused, so the work goes to an agent with a TASK id; its own scratchpad folder stays open to it. `"editGuard": false` turns this off. It is a reminder, not a wall.
- **The coordinator replies in the monitor's language** (`language` in `monitor.json`), with core terms such as gate, merge, TASK-n, file names and commands kept as they are. A last message still in the other language is held once and asked for again; short messages and messages full of code or file names are never held. `"replyLanguage": false` turns it off.
- **The coordinator gets the record at your every message:** the tasks in progress, the agents at work, the last gate and the Console credit. When its closing message says a task is done, merged, passed or running and the record shows otherwise, the turn is refused once with the real value; any doubt is left alone. `"coordinatorReminders": false` turns it off.
- **The coordinator's skill is rewritten:** shorter, one role, no conflicting steps. A task is one deliverable, with build, review, fixes, gate and merge as steps inside it, and a small side issue is fixed in the task instead of becoming a new one.
- **Record why a task waits:** `agentdesk wait TASK-n --on task:TASK-m|release|checks|review|time:…|other --why "…"` or the `monitor_task_wait` tool. The page shows it, and it ends by itself when a build starts, the awaited task is Done, a release tag lands or the time passes.
- **A build no longer starts before the tasks it depends on are Done.** A task's `dependencies:` that are not Done refuse its build and are named. Review, research and plan runs are never held.
- **No work behind a running task.** A build or fix on a task that waits on one an agent is working on is refused, and so is a decision card, a card's new details or a Start click that would start such work, unless the card says `startsNothing`.
- **After you reject a card, no second card for the same task** until you ask for one in your own words. "Later" is not a rejection.
- **The coordinator's turn cannot end with ready work and nothing running.** While a reviewed branch waits for its gate, or a task can start with a free agent place, and nothing that can still end is running, the end of the turn is refused with the items and the next step. It also names background waits that can never end. It never refuses when work is paused, the load is high, every place is taken, the usage limit is reached, or a card was made. `"coordinatorReminders": false` turns it off.
- **The coordinator looks at every result before you get it,** and a result that has not reached you is marked "Result not delivered to you" until a feed line, a card or the coordinator's message names the task. `"resultGuard": false` turns it off.
- **After a hand-back the page is made true:** when a building agent has handed back and its task still reads `To Do` or `In Progress` with nothing recorded since, the coordinator is asked once to start the next step, record what it waits for, or set the status.
- **A task that becomes ready is said once:** a feed line, and a reminder to the coordinator when the task was left alone beside a free place. `"readyReminder": false` turns it off.
- **A second matter in the same message needs its card**, and a question in the desktop app's wrap-up box needs a card too.
- **A builder's confirmed launch moves its task from To Do to In Progress.** A status you set by hand stays, and Done stays the coordinator's step. `"statusFromEvents": false` turns it off.
- **A task can name the model of its builds** with a label `model-haiku`, `model-sonnet`, `model-opus` or `model-fable`.
- **The coordinator creates fewer tasks,** and an optional cap on open tasks (`taskCap.open`) makes `agentdesk task new` refuse once it is reached.
- **No file can allow a push, anything public, a permanent deletion or spending.** Up to 1.7.0 the project's `CLAUDE.md` could allow them without your typed words. An agent or a run on your Console credit can edit `CLAUDE.md`, so they now always wait for your typed words in the chat. The list of what needs them is the same everywhere.
- **The limit of agents at once that you set on the page is enforced:** an agent the main session starts over it is refused (with parallel work off the limit is 1). In doubt nothing is refused, and if you never set parallel work or the number, there is no limit. If you turned parallel work off before this update with the number at 2, turn it on and off once more.
- **The monitor runs the janitor by itself** when an agent ends and every 10 minutes, and turns its questions into decision cards. `janitor.auto: false` turns it off.
- Agents are steered to their own temp folder: running a script from a shared temp folder gets a warning, never a refusal. Under danger-level load new agent launches are refused until it passes.

### Gates and merges

- **`agentdesk merge TASK-n <branch>` merges only what passed.** The merge is built in a temporary worktree and the full gate runs on that merge commit; main moves there only on a pass. `agentdesk merge TASK-a:<branch-a> TASK-b:<branch-b> …` merges several in order with one full gate, and on a fail bisects, keeps the longest passing part and names the failing task. Protected branches are set by `protectedBranches` (default `["main"]`).
- **A branch guard:** a git command from Claude that merges into, pushes, resets or rebases a protected branch is refused, and so is `--no-verify` or pointing git at other hooks.
- **A push guard.** A `git push` to a remote, `gh pr merge`, `gh pr create`, `gh release` and `npm publish` run by the coordinator or an agent are checked against your last message in that session: it must be yours and ask for that kind of action in your own words («انشر …», «ادمج …», "push …"). When in doubt it approves nothing. Warn is the default: a warning, a log line and a feed line, nothing refused. `agentdesk push-guard block`, typed in your own terminal, makes it refuse, and only `agentdesk push-guard warn` or `off` there lowers it again; the command refuses when it sees Claude Code or an agent run it (it catches mistakes; it is not a lock), and the page's switch is disabled while on block. The check of a push reads the command text, so it too catches mistakes and is not a lock. The optional `agentdesk guard install` also adds a `pre-push` hook for pushes the Bash hook cannot read, made inside a Claude Code session. See [The push guard](docs/REFERENCE.md#the-push-guard).
- **An optional git guard: `agentdesk guard install`** in the project's main folder adds a git hook that refuses to move a protected branch to a commit without a passed gate, so a hand-made commit, merge, pull or reset of main is refused. It never protects fewer branches than at install and reads its ledger from the `.git` folder, which no checkout can overwrite. It guards against mistakes; it is not a lock.
- **One heavy test run at a time on the computer.** Every full gate of every project takes a machine-wide lock; a waiting gate never fails, and the page says who holds the lock and about how long is left.
- **Load levels come from the core count.** Above three times the cores for a minute, the monitor holds new launches and gates of this project, slows and then pauses running tests, and after 5 minutes stops and requeues the heaviest task gate; everything resumes when the danger ends. A gate waiting on high load for 30 minutes gets a card to start now or wait. `AGENTDESK_LOAD_GUARD=off` turns the guard off.
- **A gate that the computer slept through is no longer a code failure.** It ends as "interrupted: the Mac slept" (exit 5). On battery the gate log warns at the start.
- **The monitor can start the next gate itself.** With `"autoGate": true`, when no gate runs and reviewed branches with a recorded `pass` wait, the server runs `agentdesk merge` for them, with their tips pinned. Off by default ([reference](docs/REFERENCE.md#the-monitor-starts-the-next-batch)).
- **The full gate can run on your own Linux server (off by default).** With `gate.remote.enabled`, `agentdesk merge` sends exactly the merge commit to a runner that tests it in a container without network, and merges only on a record signed by the runner's key that checks out here. A short macOS lane runs here after a pass, and one gate in ten is also run here. `plugin/monitor/remote-gate/setup-server.sh` sets up the server, and `agentdesk remote-gate check` tries it. With the remote gate, the automatic batch does not wait for your computer's load. Only a server key already in your `known_hosts` is taken, the runner's signature is checked before its log is unpacked, both ends refuse oversized logs and commits, and the image is pinned by digest. [SECURITY.md](SECURITY.md#the-remote-gate) and [PRIVACY.md](PRIVACY.md) say that the whole history goes to the server you name, and `start` warns when git does not ignore the state folder.
- A failed full gate stays an alert for as long as the main branch stands at that commit. A gate refuses an `AGENTDESK_GATE_LOAD_MAX`, `_WAIT_S` or `_POLL_S` that is not a number of 0 or more. A `full` lane that gives only its time or description keeps the built-in command.

### Other changes

- **Node.js 22 or newer is now required.** Node 20 is past its end of life; the tests run on Node 22 and 26. The remote gate's image is now built on Node 26: a server gets it when you build the image there again and run `setup-server.sh` again.
- **A `deploy.backupPattern` without `{stamp}` in `monitor.json` is now a config error**: nothing runs until you correct it or remove the key. An empty one still means no backup.
- A `language` in `monitor.json` that AgentDesk does not have, and a `true` or `false` written in quotes, are now named by `init`, `start` and `status`.
- Zero-padded task ids work: with Backlog's `zero_padded_ids`, `TASK-3` and `TASK-003` are the same task.
- The list of commands (`help`) names every option of `init`, `feed`, `agent` and `janitor`.

### Fixed

- A Done task no longer reads "not merged yet" after a squashed release, or when its branch has nothing newer than main.
- A step handed over with **Coordinator does it** comes back with the coordinator's message when it is rejected, and is closed for good when done; a click nobody picked up is listed as stale.
- **The janitor and your emulators and simulators:** it closes one only when the project lists its kind in `janitor.unscopedKinds`, and one that a working agent's task uses stays open.
- **The label `needs-decision` now holds a task that has begun, too:** its next fix, review or merge waits until the label is taken off.
- Two `start` at the same moment no longer begin two janitors. After a project folder was moved or renamed while its monitor ran, `start` and `stop` work again.
- **Later** on a suggestion is applied and answered at once by the monitor.
- `usage` says why `usage.pricesFile` could not be read, and your own `pricing` wins for the dated ids of a model.
- A monitor you stopped no longer asks Claude for a button watcher. A background job that still gives signs of life is no longer closed after 12 hours, and time the machine slept does not count as an agent's silence. An agent waiting for its own child agent is no longer taken for gone.
- `init` refuses an option it does not know (exit 2), as the reference says, instead of ignoring it: `--lang ar` no longer sets up an English project.
- `init` and the monitor find a Backlog.md folder of another name when `backlogDir` is not set, and an entry of your own in `.claude/launch.json` is never replaced.
- A new card no longer waits up to 30 seconds to show while other files keep changing: a change on disk is read within 2 seconds.
- `GET /api/schedule/ready-pass` runs one real pass every 3 seconds, so a loop of requests cannot keep the scheduler rebuilding.
- A broken `task-waits.json` is no longer written over by the server. A demo or test server no longer removes another server's temporary folders.
- On Windows, a path that does not exist yet is no longer refused as outside the project.
- The hidden key question no longer ends by an abort when its terminal closes (seen on Node 20), and a config file name with characters such as `(` or `+` is watched as written.
- The reference, the guide, the janitor page and the coordinator skill agree with the code where they did not.

### For people who work on AgentDesk

- `scripts/compare-page.js` compares the page with the published release before a release, and `scripts/page-truth.js` lists where a running monitor's page contradicts git or the backlog.
- `npm test` with no file named also runs `claude plugin validate plugin` where `claude` is on PATH; `node scripts/test.js <files>` runs only the named files; `npm run guards` runs the list-keeping tests in seconds; `npm run test:mac` is the macOS lane. Test runs use half the cores unless nothing else tests.
- `scripts/owner-text-check.js` fails when a note typed on the monitor appears word for word in added lines.
- `scripts/compare-page.js` keeps its result when a temp folder cannot be removed and only warns, and its Chrome writes almost no disk cache.
- `CHANGELOG.md` merges with git's union driver, and a test guards against repeated bullets.

## 1.7.0 (2026-12-24)

**Update if you use work on your Claude Console credit.** What a run writes in its folder can no longer make the monitor's own git questions start a program, and the monitor checks more strictly which program asks for the key.

**The limit for work on your credit is now a total, no longer per month.** The number you chose stays, and all that this project has spent on the credit since its first run counts against it. It does not start again with a new month, a restart or another key. If that is already as much as your limit, nothing starts on the credit after the update, and the panel says so: raise the number to go on. It can now go up to $10,000.

**Each task on your credit can now cost more than before:** a second run reviews it, and fixes can follow. It all counts toward that limit. Your yes now covers all four models, and the label of a task chooses among them: the window that asks says so.

The monitor also holds up better when the system's `ps` is slow or refused, and a card that the coordinator closed no longer reads like your own yes.

To update, run `claude plugin marketplace update agentdesk`, then `claude plugin update agentdesk@agentdesk` (`claude plugin list` shows the name you have). Then restart Claude Code and run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder. If you added the optional permission rule for the wait for your clicks, change the version in it.

### Added

- **Big and sensitive tasks on your Console credit.** A label chooses the model: `credit-haiku`, `credit-opus` or `credit-fable`, and Sonnet without one. The one yes covers all four within your limit. A task whose model the rest of the limit does not cover does not start, the panel says so, and it never runs on a weaker model instead.
- **A second look at every result on your credit.** When a run ends well, the monitor commits its work on the run's own branch, and a second run with a clean context and tools that only read reviews it: good, needs changes with what to fix, or not sure. After "needs changes" a run fixes it and it is reviewed again, at most twice. Sonnet reviews what Haiku and Sonnet did, Opus and Fable their own work. A review that is cut short is no failed task. The answer is an opinion. It merges nothing, and Claude still reviews the work as before. While it works, the task's row names the stage in one word (building, reviewing, fixing), and the coloured mark beside it is the model of the run that is on.
- A finished task on your credit stays under **Live operations** with a green check like other finished work, its cost and whether it still waits for review, or why it failed or was not reviewed. The green check is for merged work, for work that waits with nothing to change, and for every task that is Done once its result was taken over: it then says only "Finished". "Needs changes" and a missing review have the warning colour while the result waits. **Show earlier finished tasks**, under the rows, opens the older ones; the list of them is no longer in the credit panel.

### Changed

- **The spending limit on your credit is a total.** The panel, the gear's menu, the window that asks for your yes and what Claude is told say so. When it is used up, the panel says that the work stopped and that a higher limit starts it again. The spend limit in Claude Console is a different one: it is per month there.
- The **Daily** and **Weekly** token cells of the top strip are one cell, **Usage**, with what this project has used in all: the robot with the tokens of your sessions since the monitor was activated here, without cache reads, and, once a Console key is there, an amber key with the dollars spent from it (an estimate). The tooltip has the full numbers and the dates. A click opens the **Model usage** panel, which keeps today and the last 7 days.
- When 6 results wait for review and work on Console credit therefore starts nothing, the gear's menu, the credit panel and what Claude is told now say so.
- The credit panel no longer lists the running tasks: they are under **Live operations**, with **Stop all** over them. When something holds the starts (results that wait, a pause, the subscription's turn, a task the rest of the limit does not cover, missing labels), one line under the panel's switch says so.
- Claude is told to keep suitable tasks ready for your credit before it runs dry, to take each result over and remove its folder at once, and to spread the tasks over different files.
- When work on your credit stops by itself, Claude is told at your next message and in the monitor's facts: why, and that only you can turn it on again. After a restart of the monitor only the monitor's facts say it.
- A run on your credit sets more aside than before, for example $1.38 for Sonnet instead of $1.08: a price that Claude Code can pay for its cache, and the price of a model it can go on with by itself, count now. Each answer counts at the price of the model that gave it.

### Fixed

- **Work on your credit and git.** After a run that changed a `.gitattributes`, or that made a git repository inside its folder, the run counts as failed. The monitor, the janitor, the page and the survey of existing work ask git about a run's folder with hooks and such filters off. With a git older than 2.41 they cannot promise that, so there the state of these folders is not known and the janitor keeps them.
- **The key.** Security, macOS and Linux: the check of which program asks for the key during a run is stricter. 1.6.0 has the weaker check; nobody has shown it misused. On a very busy Mac a run also no longer fails only because that look was slow.
- **A card the coordinator closed could look like your own yes.** It now says who closed it and whether you chose anything, and its button reads **Hide card**. A decision counts as yours only by your click. Claude is told to answer a note and leave the card open: a note is never a yes. Nothing blocks a change of the status, which the Backlog program writes.
- **A slow or refused `ps`** (a command sandbox, a locked-down computer). The page gets its data, where every request failed before. A hanging `ps` no longer holds up the server or the hooks, what it does not say is never taken for "ended", and `start`, `stop`, `restart` and `status` say to run the command again and leave alone what they cannot check.
- **Start and stop.** `start` recognises this project's monitor when it is busy, hung, still starting or on the port from before you changed the settings, and no longer starts a second one beside it. `stop` and `status` find it too.
- A monitor that stopped or was killed during a run on your credit left an `agentdesk-credit-…` folder in the system's temp folder (no key in it). It is now removed when the monitor stops, or by a later start once it is a day old.
- The janitor now removes the worktree of a finished run on your credit, when it is merged, clean, idle for 2 hours, not locked, in no use and holds no ignored file. Before, it kept every one of them.
- The record of spending on your credit no longer grows with every month: the last 24 months are kept one by one, older ones as one sum.
- A click that no session picked up within `requests.staleAfterHours` (6 by default) now says so, and an old Start click no longer keeps the Start button away from its task.

## 1.6.0 (2026-12-24)

**Update if you use work on your Claude Console credit.** In 1.5.0 another program running as you could read the API key while that work was on. Two of the ways are closed now, see [Security](SECURITY.md#work-on-console-credit). The panel also gets a choice of where work goes and a list of the last finished tasks, and the header and the gear's menu are simpler.

**In a project where you never chose how many tasks run on your credit at once, the number is now 3,** also where parallel work is off. Choose it on the credit panel under **Most tasks at once**.

To update, run `claude plugin marketplace update agentdesk`, then `claude plugin update agentdesk@agentdesk` (`claude plugin list` shows the name you have). Then restart Claude Code and run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder. If you added the optional permission rule for the wait for your clicks, change the version in it.

### Added

- **Where work goes**, in the panel for work on your Console credit: credit first, or a share of 1, 3, 5, 7 or 9 of every 10 tasks started. The next task goes to the side that is behind, and the panel shows how the last 10 really went. The monitor tells Claude which tasks it keeps for the credit, so both sides follow one decision. With no task that fits, no credit left, a limit of 0, or a key that was deleted or refused, the subscription goes on alone. The other way round it does not: when it is the subscription's turn and it starts nothing, as when your plan is at its usage limit, the credit waits too. The panel says so, and credit first lets it go on. The choice never lets more be spent than the limit you agreed to.
- **Last finished tasks**, in the same panel: the last 3 tasks that ran on your credit, and a line that shows more. Each has its cost, how long it took and what became of its work: waits for review, merged, removed without merging, changed nothing, or failed and why. A click opens the task. "Merged" is said only when git proves it; after a squash or a cherry-pick it says "Review finished". Tasks from before the update show only what is known.
- The foot of the gear's menu shows the version that runs.
- **Keep it off**, in the panel for work on your Console credit: where your yes is missing, after a restart for example, one click turns the work off and the panel stops asking for it.
- **How do I make the key and set a limit?**, beside the key button of the credit panel: three steps with a link to each page of Claude Console. The gear, the panel and the window that asks for the key now say Claude Console, and that only Claude keys work.

### Changed

- While work on your Console credit is on, the **Agents** cell has two halves: the robot with the agents of your subscription and an amber key with the tasks running on the credit. A thin bar under each number shows how much of the most at once is in use, and a half at 0 is dimmed. The tooltip and the screen-reader name say the numbers and the limits in words and name the tasks.
- Tasks on your Console credit have a number of their own, **Most tasks at once** on the panel: 1 to 5. Parallel work and the number of agents no longer touch it. **In a project where you never chose it the number is 3, also where parallel work is off; there one task ran at a time before.** Nothing starts without your yes, and the month's limit holds as before.
- The gear's menu is shorter: three groups (work, spending, alerts in this browser) with one line for each row, and plus and minus for the number of agents. The long explanations moved to the tooltips. What holds work up, or could not be saved, still shows in its row.
- **Most agents at once** goes one by one from 2 to 8; until now 7 was left out. A line under it says what it counts. An older version of the plugin reads a saved 7 as 6.
- A result on your credit that is merged, with nothing uncommitted or ignored left in its folder, no longer counts toward the 6 that hold back new tasks. Before, it counted until its folder was removed.
- The switch **Run tasks on my credit** is on only while your yes holds. After a restart of the monitor, a stop or a new key it stayed on although nothing could start. It now shows off, with the reason under it, and turning it on asks for the yes again. This replaces the **Continue** button. If you replace the key while the work was on, the question comes at once.
- The middle robot of the plugin's icon stands at the start of the page's header, with nothing behind it, in place of the word AgentDesk, also in a window 340 to 519 px wide, which showed no name before. A title of your own (`title` in `.claude/monitor.json`) stays in words beside it.
- One mark in the header says how the page is. **Live** and its clock are gone. When the page has had no answer for a minute, the mark reads "Disconnected" with the time of the last update; while all is well that time is in its tooltip.

### Security

- While work on Console credit was on, another program running as you could read the API key from the memory of the monitor's server, with no window and no question. 1.5.0 has this. The server and `agentdesk credit-key` can no longer be opened with Node.js's debugger from outside, and while one is open on them they take no key and say why. A program running as you still has other ways to a key, such as the memory of a `claude` at work: [SECURITY.md](SECURITY.md) lists them, and the spend limit of the key's workspace in Console is what holds against it.
- While a task ran on your Console credit, the key was in the environment of its `claude` process, where other programs of your account could read it. Claude now gets the key from the monitor when it needs it, and it is in no environment, command line or file. If that fails, the task fails and the page says so.

### Fixed

- When many agents start or stop at the same moment, a row could be lost: a hook could take over the lock of a writer that had only just begun, or give up after 3 seconds. It now looks again before it takes a lock over and waits up to 7 seconds, and what it still cannot write is in `hooks.log` with the agent's id.
- After a new spending limit was saved, the credit panel could show the old one for a moment, when an answer from before the save came late or the next one was slow. The limit itself was saved.
- A key made for the whole organization, not for one workspace, is refused by Console. The page now says that the key must belong to one workspace; before, it said only that two tasks had failed.
- Deleting the Console key, on the page or with `agentdesk credit-key delete`, turns the work on your credit off. Until now the switch stayed on without a key. The limit you chose stays, and after a new key you turn the work on yourself. A key that Console refuses, or that cannot be read for a moment, turns nothing off.
- After you cancelled a question of the credit panel, a click made right away could be lost: the reason was shown before the buttons took clicks again.
- The Gates table fits a phone down to 320 px wide. Below 367 px its time column was partly outside the panel.
- The clock of a row under Live operations no longer runs under the model's icon when the time and the usual time both have hours ("1:01:16 / 1:30:00").
- An agent started after its task was set to Done is shown as working, not as finished.

## 1.5.0 (2026-12-24)

**Update if you want small tasks to run on your own Console credit, or answers to the notes you leave on cards.** Both are on the page. Work on Console credit is off until you turn it on.

**After the update parallel work is off, unless you saved a choice under the gear before.** The coordinator then takes one task after another. To have it as it was, open the gear at the top of the page, turn on **Work in parallel** and choose 3.

To update, run `claude plugin marketplace update agentdesk`, then `claude plugin update agentdesk@agentdesk` (`claude plugin list` shows the name you have). Then restart Claude Code and run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder. Do this before you choose 5, 6 or 8 agents: a server of an earlier version that is still running takes such a choice for a broken file. If you added the optional permission rule for the wait for your clicks, change the version in it.

### Added

- **Work on your Console credit**, in the gear's menu, off by default. The monitor starts small tasks by itself, paid with your Anthropic Console API key instead of your Claude plan. These runs are extra: they take no agent's place.
  - **One key for each project.** The key is kept in the macOS keychain or a Linux secret service, never in a file of ours; without either you type it in your terminal (`agentdesk credit-key add`). A key that another project on this computer uses is refused, with that project's name. This stops mistakes; it is not a boundary. While a run works, another program of your account can read it. Turn this on only in projects whose tasks you trust. [SECURITY.md](SECURITY.md#work-on-console-credit) says what could be spent, and the [guide](docs/GUIDE.md#how-many-agents-at-once-and-a-pause) has the rest.
  - **Your yes and the limit.** You choose a limit per month with a slider or by typing it, whole dollars from $5 to $500 ($10 until you change it), and say yes once, in a window of your system that names the amount and the project. After that there is no question for each task. You are asked again when you raise the limit, after the monitor restarted, and after the work was stopped. With a limit of 0 nothing starts. Once three runs have a known cost, the panel says about how many small tasks the rest is enough for. The limit counts our estimate. **Only a spend limit that you set for the key's workspace in Console always holds**, so set one before you add the key: best in a workspace for each project.
  - **How you see it.** A task that runs on your credit has an amber badge with a key and "API" on its row under Live operations. A line above the work says how many run now and has the **Stop all** button.
  - **Which tasks.** Only those with the `credit-ok` label, which Claude adds to tasks that need only reading and editing files. Each runs once, with Sonnet, in a git worktree of its own. A run ends once it has cost $0.50; its last answer can take it to $1.08 at most, both by our estimate, and a run starts only when that much is left. One runs at a time, or up to 3 with parallel work on.
  - **When it stops.** At the limit, after two failures in a row, after three runs in a row that change nothing, and when Console refuses the key or the balance is empty. It waits while 6 results have no review. Pausing new tasks holds it too, **Stop all** ends the runs at once, and a run also ends when the monitor ends.
  - **What it does not do yet.** It runs no commands and no tests, and uses no model but Sonnet. It does not take over when your plan's limit is reached. It never pushes, merges, deploys or deletes: the changes wait in the worktree for a review.
- **The coordinator's answer to your note shows on the card**, under the note. Until now an answer to a note you sent alone was saved but never shown. A new answer is marked "New", its card comes first and the hand gets a blue dot, until you press **Read**, take an option or send another note. A card that is closed before you read the answer stays until you do, for 7 days at most. Answers from before the update are not marked new.
- **Up to 8 agents at once.** Parallel work is now off until you turn it on. With it on you can choose 2, 3, 4, 5, 6 or 8 (before: 2, 3 or 4). More agents use up your plan's limit and the computer faster.
- **A record of your Claude plan's usage limit.** The updates say when a limit is reached in this project, when it resets, and when it is over, and Claude can read it with `monitor_status` (`planLimit`). It is a record only: nothing starts, stops or waits because of it, and work on Console credit does not look at it. It is read from Claude Code's own message, so an unknown wording is not counted, and only this project's sessions are seen. It was tried with Claude Code 2.1.355 and a stand-in for the API, not with a real limit. What is stored is in the [privacy policy](PRIVACY.md).

### Fixed

- When the plugin's folder was gone or could not be read while a session was open, every tool call could be refused: a shell such as dash (the `sh` of Debian and Ubuntu) ends with the exit code that refuses a call when a hook's script is missing. Such a hook now does nothing. That goes for the two guards of a running gate too, since nothing is left to do the check; a guard whose script is there refuses as before.
- Linux: a background job whose shell had started in the same moment as the monitor looked could be called ended while it ran, or its shell was not recognised. `ps` can give such a process an age of a million years; it now counts as just started, for the janitor too.
- Windows is still not supported. Where the plugin is installed there without Git Bash, its hooks are now written to do nothing and stay silent, instead of leaving an error notice at every tool call. This was not tried on such a computer.
- The Gates table was wider than its panel in a window of 1000 to about 1150 px, so the Time column was cut off. It now fits at every width from 480 px up.

### Changed

- **Parallel work is off until you turn it on, and the number starts at 2** (before: on, with 3 agents). A project with a saved choice keeps it. While it is off the number stays visible, faded, and cannot be changed.
- Closing a note (`monitor_request_close`, `card request-close`) as `done` or `rejected` now needs a `message`, the answer itself, up to 2000 characters. Closing it again with another message corrects the answer. Other clicks keep the optional message of up to 300 characters.
- For people who work on AgentDesk: the questions to the system about processes and ports are in one place now (`plugin/monitor/lib/platform/`), with the same commands as before. `npm test` runs `scripts/test.js`, which leaves out the test files listed in `test/windows-skips.json` when it runs on Windows; GitHub runs the others there in a job that may fail. All text files keep LF line endings.

## 1.4.1 (2026-12-23)

**Update if you open projects from somebody else, such as an unpacked archive, or use the pause for new tasks.** Such a project could make every tool call of an agent wait for 10 seconds (see Security below). And with 1.4.0 a change in the gear menu could remove a saved pause, so new tasks could start again.

One thing to know before you update: your home folder itself, and the folders around it, are no longer accepted as a project. Projects inside your home folder are not affected. If you had set one up there, set AgentDesk up again in the project's own folder.

To update, run `claude plugin marketplace update agentdesk`, then `claude plugin update agentdesk@agentdesk` (`claude plugin list` shows the name you have). Then restart Claude Code and run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder. If you added the optional permission rule for the wait for your clicks, change the version in it.

### Security

- A project from somebody else, such as an unpacked archive, could be made so that every tool call of an agent in it waited for 10 seconds, until Claude Code stopped the hook. Versions 1.1.0 to 1.4.0 have this. The search for the project's settings now ends after a few steps. The plugin also reads only the start of a project's `.git` file, so a huge one no longer holds it up.

### Fixed

- A change in the gear menu could remove a saved pause when the monitor's server could not see the folder of the settings. The change is refused now, and what was saved stays.
- `init` accepted the home folder as a project when `HOME` named it through a link or with a double slash. Folders are compared by their real paths now, also where `AGENTDESK_HOME` is refused inside a project.
- A folder around your home folder (`/Users`, `/home`) could be made a project, and so could the home folder itself while `HOME` named another one. Both are refused now, like the disk root.
- With a config named through a link (`AGENTDESK_CONFIG`), `status`, `start` and `stop` took the project's own server for another project's.
- A kill or checkout guard that could not run (node not on the PATH, node crashed, or a file of the plugin missing) let the command through while a gate was running. It now refuses the command and says why; with `warn` it only warns, and with `off` or no gate running nothing changes.
- Windows is still not supported, but installing the plugin there should no longer stop a session. Without Git Bash, Claude Code refuses a tool call when a hook before it fails, and one of ours runs before every call. That hook and the one that records an agent's launch now let the call go on when they fail. This follows the documentation of Claude Code and was not tried on Windows. The two guards that protect a running gate do not get this.
- The shell scripts of the plugin keep their line endings when git is set to convert them.

### Changed

- The plugin's own README now says that Claude starts ready tasks by itself after `/agentdesk:start`, at most 3 agents at once unless you change it, what it is told not to start, and how to hold it back. The main README says what it is told not to start too, and the plugin's description says in one sentence that ready tasks start by themselves.

## 1.4.0 (2026-12-23)

**Update if you want to set how many agents work at once, or to pause new work.** Both are now on the page, under one gear with the notifications, the sound and the problem report. It also helps if you merge by hand: a new branch or a reverted merge no longer shows an open task as merged.

After the update at most 3 agents work at once until you choose another number (see Changed below).

To update, run `claude plugin marketplace update agentdesk`, then `claude plugin update agentdesk@agentdesk` (`claude plugin list` shows the name you have). Then restart Claude Code and run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder. If you added the optional permission rule for the wait for your clicks, change the version in it.

### Added

- **How many agents work at once.** Parallel work is on by default, with at most 3 agents; you choose 2, 3 or 4, or turn it off for one task after another. The coordinator fills the free places with tasks that suit each other, and runs tasks that may touch the same files one after the other. A task that waits for your decision still waits.
- **A pause for new tasks.** No new task starts until you lift it. A task already under way goes on through its review, fixes, gate and merge as usual. What you ask for in the chat still starts.
- **One gear in the header** with a menu for both, and for desktop notifications, the sound and the report window. The language switch stays beside it. While new tasks are paused, a line above "Ready now" says so and has a **Resume** button. The Agents cell shows the limit too ("2 / 3").
- `monitor_status` gives both under `next.room` (`agents`, `paused`), and the button watcher reports a change to an idle session. `watch --once` therefore also ends when a setting changes (`DONE <id> set_agents 4 (…)`).

Both are kept per project in `~/.agentdesk/settings`, outside the project, so a repository you clone cannot set them. The folder is made at your first change. The monitor's server has to run outside the command sandbox to save them, and says so when it cannot.

### Fixed

- An open task was shown as merged when its branch was new and had no commit of its own (after `git pull` made a merge, or after `main` was merged into another branch), and when its merge had been reverted. Neither counts now; a merge undone with git's own revert message counts again once that revert is reverted, and one that was deployed before its revert stays deployed until the next deploy. What is still shown wrong is in [known issues, 16](docs/KNOWN-ISSUES.md#16-when-a-task-merged-by-hand-is-shown-wrong). A branch you only created on commits made elsewhere, or moved there (`git branch -f`, `git reset`), is no longer called merged: write `Commit: <hash>` in the task's notes.
- Turning notifications on while the browser blocks them was saved as "off", so they stayed off after you allowed them in the browser. Your choice is remembered now, and the gear has an amber mark while the browser blocks them.

### Changed

- The bell, the speaker and the speech bubble left the header; they are rows of the gear's menu.
- The coordinator skill and `/agentdesk:start` no longer leave the number of agents to the session: they follow these settings, and start no new task while the machine's load is high. Your `CLAUDE.md` still wins.

## 1.3.1 (2026-12-23)

**Update if you use AgentDesk in repositories you did not write.** Up to 1.3.0 a project's own files could hold up a hook of the plugin, and Claude Code with it, or make the monitor stop answering (see Security below). The rest are small fixes: truer names for background jobs, truer roles for agents, and fewer needless requests for a card at the end of a turn.

To update, run `claude plugin marketplace update agentdesk`, then `claude plugin update agentdesk@agentdesk` (`claude plugin list` shows the name you have). Then restart Claude Code and run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder. If you added the optional permission rule for the wait for your clicks, change the version in it.

### Security

- A pattern in a project's `gate.jobCommands` could hold up the hook that reads it. Each pattern has a time limit now; one that is stopped counts as no match, and its position in the list is named in the hooks log.
- A task file in a linked worktree with a made-up id could make the monitor stop answering. Only real task ids are matched with the agents now.

### Fixed

- The Deploys panel said "Nothing deployed yet today" in a project that never records a deploy, also on a day it had published a release. With no deploy on record at all it now says "No deploy recorded yet".
- With three or more task ids at the start of an agent's description, the role could be missed (`TASK-1, TASK-2 and TASK-3 review the diffs` was recorded as a builder), and with two when the word was `check` or the like. The role is now read after the whole list.
- An agent whose description starts with "review verdict" (work on verdicts) was recorded as a reviewer; it is a builder now. Other words after "review" still make a reviewer, and `[exec]` decides when the words mislead.
- The check at the end of a turn asked for a card twice without need: for a sentence that says your decision has arrived ("TASK-7 is still running: the agent received your decision"), and for one that asks about an open card by its title in quotes, up to the colon (`your decision on "…"`). A question or a request with no card is still caught, also beside such a sentence.
- The same check missed a review that waits for you ("TASK-8 is waiting for your review") and an answer named first ("TASK-7 is done, your approval is pending"). Both now ask for a card.
- A background test run was called "Building" in the Agents tab and in Live operations, and a failed one "Build failed" in the alerts. It is now called "Gate", a deploy "Deploying", any other background job "Side work", and the alert says "Background job failed".

### Changed

- The coordinator skill tells Claude to list every task of an agent at the start of its description (`TASK-12, TASK-13 …`). That form was already linked; an id in brackets later on is still only a reference.

## 1.3.0 (2026-12-23)

**Update if you use AgentDesk in repositories you did not write, or Claude Code in auto mode.** Up to 1.2.0 the text of a project's own files could reach Claude through what the commands print, as if it were the plugin's words (see Security below), and in auto mode Claude Code could refuse the call that starts an agent. Background jobs that an agent starts now close on the page when they end, and a review verdict can no longer land on another reviewer's row unnoticed.

To update, run `claude plugin marketplace update agentdesk`, then `claude plugin update agentdesk@agentdesk` (`claude plugin list` shows the name you have). Then restart Claude Code and run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder. If you added the optional permission rule for the wait for your clicks, change the version in it.

### Security

- What the commands print can hold text that a project's own files set, and Claude reads it: names, paths, titles, ids and the reasons in errors now stand in quotes on one line, cut to a sane length and without marks that are not seen, unless they are a single word. 1.2.0 did this for the hook messages only. The test name at the end of a `GATE-FAIL` line is in quotes too, and so is every path that is not one plain word; what stands in quotes can be pasted into a shell and runs nothing.

### Fixed

- A verdict given by task (`--task TASK-n --verdict …`, `monitor_review_verdict` with `task`) went to the newest reviewer row when two reviewers were on the task, without saying so. Now it takes the review of the latest round that has no verdict yet; when several could be meant, nothing is written and the rows are listed with their keys (exit code 2). A review that ended before the newest one started does not count, so a second round needs no key. `monitor_review_verdict` also takes `row`.
- `--row` with a key that no row has, beside `--task` or another selector, put a verdict on the row the selector found. For a verdict the call is now refused and nothing is written.
- On Claude Code 2.1.286 in the terminal the tokens were counted, and yet the page and `agentdesk usage` said that this version does not report them. That line is now left out once counts have arrived from the version that is running; counts from another version do not hide it.
- On Linux in a container without an init process, a process that had ended could stay a zombie and was still taken for running: a gate lock it held stayed held, and `restart` could be refused as if the gate still ran. It now counts as ended.
- The row of a background job (tests, a deploy) that an agent had started stayed `working` for up to 12 hours after the job ended, and after half an hour the feed asked you to check it or stop it. Claude Code tells the result of such a job to that agent alone, so no hook heard of it. The monitor now asks the system once a minute whether the job's process still runs, and the end of the agent's own turn counts too: the row closes within about a minute, as ended and with its result unknown here, never as done. On the page such a row is gray and says so, wherever it is listed; red stays for a job that was stopped or failed. A job that runs and prints nothing stays open for up to 12 hours from its start, and gets no silence notice any more. The session's own jobs get the same check when their result does not arrive within five minutes. Jobs that started before the update are not covered: a row that is still open closes after 12 hours, as before. For this the job's row keeps the number of its process ([what is stored](PRIVACY.md#what-it-stores-and-where)).
- A background job stopped with `TaskStop` was closed, but its row still said that it was running in the background. It now says that it was stopped.
- In auto mode Claude Code could refuse an Agent call once ("a hook changed this call's input after auto mode reviewed it"), and Claude had to send it again: the plugin had added the row key to the agent's prompt. In auto mode the call now stays as Claude wrote it, and the agent is told its row key when it starts. Agents that start together each get their own. In every other permission mode the key is in the prompt as before. In auto mode, agents of one type that start together in the foreground show their title only when one of them ends (before, also at the first progress report); agents in the background, the default, are not affected. A prompt that holds another agent's key is still changed, so there a refusal can come back ([known limits](docs/KNOWN-ISSUES.md#14-what-the-page-can-get-wrong-about-an-agents-end)).

## 1.2.0 (2026-12-23)

**Update: this version fixes a security fault that every version up to 1.1.0 has.** A repository you cloned could put a sentence of its own into the note Claude reads at session start (see Security below). And with an older Claude Code (seen on 2.1.145), 1.1.0 ran none of its hooks, so nothing was recorded: update (see Fixed). Also, no session transcript is read any more: tokens are counted from what Claude Code reports, which needs Claude Code 2.1.287 or later in the terminal, 2.1.286 in the desktop app. `init`, `start` and `stop` are no longer pre-approved, so you see one more question, and the note at session start is shorter.

To update, run `claude plugin marketplace update agentdesk`, then `claude plugin update agentdesk@agentdesk` (`claude plugin list` shows the name you have). Then restart Claude Code and run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder. If you added the optional permission rule for the wait for your clicks, change the version in it.

Coming from 1.0.1 or earlier, read [1.1.0](CHANGELOG.md#110-2026-12-23) too: it fixes another security fault.

### Security

- A repository you cloned could put sentences of its own into what the plugin tells Claude, as if they were the plugin's words: at session start through the state folder's name in `monitor.json` or an entry's name in `launch.json`, and in other hook messages through an error about `monitor.json`, the hooks log, a line of `requests.jsonl` or a gate's lock file. Every version up to 1.1.0 has this. A path, an error and a log line are now shown on one line in quotes, and an id or a name that is not a single word is quoted or left out.

### Changed

- Tokens are counted from what Claude Code reports to the plugin for each answer. **No session transcript is read any more**, for this or for anything else. The totals you have stay, and the page, `agentdesk usage` and `monitor_usage` show the same numbers in the same form ([token usage](docs/USAGE.md)).
- Counting needs Claude Code 2.1.287 or later in the terminal, 2.1.286 in the desktop app. With an older one nothing new is counted, and one line on the page and in `agentdesk usage` says which version is needed. It was tried in the terminal and with `claude -p`, not yet in the desktop app or the VS Code extension.
- Claude Code hands the counts to the plugin in every project where it is on. In a project without a monitor they are dropped at once and stored nowhere.
- A `usage.json` that cannot be read no longer stops the counting: it starts again from now, and the feed and `agentdesk usage` say what was lost.
- After the update, type `/reload-plugins` in the sessions that are open, or restart them, and restart the monitor (`/agentdesk:stop`, then `/agentdesk:start`). A session that still runs the old version is not counted once the new monitor runs.
- `agentdesk usage --reset` starts again from now. It used to count the transcripts again.
- `agentdesk usage --scan` does nothing any more and says what replaced it. `--no-scan` is still accepted. `AGENTDESK_TRANSCRIPTS_DIR` has no effect, and `usage` says so when it is set.
- The tokens of `/compact` itself are not counted. An answer you interrupt is counted with what Claude Code reports for it, which can be less than what was on screen.
- The note at session start gives facts only: which monitor, whether its server is up, that agents are recorded by themselves, how your clicks reach the session, that questions to you go on cards, what a click does not approve, and where the procedure is. How to work (agents do the work, ready tasks start without being told, the page opens beside the chat) is now said by `/agentdesk:start` and the coordinator skill. A session in which you do not type `/agentdesk:start` is still told to arm the button watcher at your first message, and a question without a card is still caught at the end of the turn. The rest it follows only once Claude loads the skill by itself: type `/agentdesk:start` in each session to be sure.
- **You will see one more question.** `/agentdesk:init`, `/agentdesk:start` and `/agentdesk:stop` no longer pre-approve the command they run, nor the `restart` that `start` may need: Claude Code asks you, or decides by your permission mode. A run with `-p` and nobody to answer is refused where it would ask. Only `status` and the wait for your clicks stay pre-approved, and Claude is told to run neither outside the sandbox: when the sandbox hides the janitor, `status` says that your own terminal shows it. If you want no question, add a rule of your own ([how](docs/GUIDE.md#the-command-sandbox)).
- `monitor_status` is no longer marked as read-only: asking it notes the call in the project's state folder. Claude Code may ask before it where it did not.
- The descriptions of the MCP tools say what each tool does and when it applies, and no longer tell Claude what it must do. The description of `/agentdesk:start` says that the session coordinates from then on.

### Fixed

- In 1.1.0 an older Claude Code (seen on 2.1.145) dropped all the plugin's hooks, because one of them is for an event it does not know, so nothing was recorded and no message said so; only `claude plugin list` showed that the plugin had failed to load. That event now has a file of its own, and the other hooks run. On 2.1.145 `claude plugin list` still says failed to load, for that one file.
- Progress reported with `--task TASK-n` (`monitor_progress` `task`) could land on another agent's row when several working agents shared the task. It now goes to the one whose first task it is; when that does not leave exactly one, nothing is written, the exit code is 2 and the rows are listed with their `--row` keys.
- An agent that had delivered its report while a background job of its own still ran showed as stopped when you interrupted the turn or the session stopped it, and as failed after an API error. Its row now ends as done. Work it gets after that report, a message queued for it included, is not covered by the report.
- The tests on GitHub: a new workflow is set to ask, 30 minutes later, for another run of the jobs on `main` that got no machine. It leaves alone a run in which a job ran and did not succeed. A newer push to `main` no longer cancels the tests of an older commit.

## 1.1.0 (2026-12-23)

**Update: this version fixes a security fault that every version up to 1.0.1 has.** A repository you cloned could make AgentDesk change the project's own files (see Security below). It also makes the name and the port of `init` optional, and follows agents from what Claude Code tells its hooks instead of its session transcripts.

To update, run `claude plugin marketplace update agentdesk`, then `claude plugin update agentdesk@agentdesk` (`claude plugin list` shows the name you have). Then restart Claude Code and run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder. If you added the optional permission rule for the wait for your clicks, change the version in it. If the monitor then says that the state folder holds a link, put the real file in its place when its content matters, else remove the link.

Coming from 1.0.0, read [1.0.1](CHANGELOG.md#101-2026-12-23) too: it is needed for Backlog.md 2 and fixes another security fault.

### Security

- A repository you cloned could make AgentDesk change the project's own files through a link under `.monitor` that stayed inside the project. A gate's log written through such a link was emptied and filled, a file of lines had lines added to it, and `.log` files of two weeks or older in a linked `logs` folder were replaced by compressed copies (that also happened with no link, in a project folder that `monitor.json` named as `stateDir`). A linked JSON file was replaced, and what it led to was not touched. Such a file link is now refused with a message that names it, and nothing is deleted or compressed in a linked folder or under a name that is not the monitor's own; a damaged day archive in a linked archive folder is still renamed in place. If you ran an older version in a repository you did not write, look for links under `.monitor` and for `.log.gz` files you did not make.

### Changed

Setting up:

- The name and the port of `/agentdesk:init` and `agentdesk init` are optional. Without a name it takes the folder's. Without a port it takes the first free one from 6400 that nothing listens on and that no monitor config it knows of names, and it says what it chose and how to change it. A name or a port you give is used as before. It does not see a stopped monitor in a folder that is neither beside this one nor bound to a session: `start` then says which project has the port.
- `init` with no arguments stopped with a usage error, exit 2. In a project that is not set up yet it now creates the settings file. In one that is set up already it exits 1, "set up already", as it does with a name and a port.
- The README and the guide give commands to check what AgentDesk needs and to install what is missing, on macOS, Debian and Ubuntu, and Fedora and RHEL ([install what is missing](docs/GUIDE.md#install-what-is-missing)).

Agents and background jobs:

- Agents and background jobs are followed from what Claude Code tells its hooks, no longer from the session transcripts. Transcripts are read to count tokens and for nothing else. The [privacy policy](PRIVACY.md) says what is read and kept.
- A background job can now end as "its result did not arrive": it no longer runs, and Claude Code never said how it ended.
- A question Claude asks you with a tool is kept in a file only you can read, and deleted when the turn or the session ends, when you interrupt it, or with your next message.
- A small shell script of the plugin now runs at every tool call. For an agent on the page it notes the tool's name; for your own session it does nothing ([what the plugin does](plugin/README.md#what-the-plugin-does-on-your-machine)).
- An older Claude Code sends its hooks less, and the page then knows less about an agent. The [guide](docs/GUIDE.md#9-hooks-what-fires-when) lists what each version adds.
- The diagnostics of a problem report take the version of Claude Code from what it tells the hooks.

### Fixed

Agents and background jobs:

- Pressing Esc closes the rows of the agents it stopped, at once (Claude Code 2.1.335 or later). An agent in the background keeps its row.
- Closing a session closes the rows of the agents that were still at work in it.
- An agent that waits for its own long job is no longer shown as stopped after an hour. One in the background that reports first and is woken by its job stays "working" until its last run ends; it was shown as done in between. A job that never ends, such as a dev server, keeps the row working for up to 12 hours. An agent that delivered its report is not shown as stopped when the turn or the session ends.
- A finished agent that is continued for another task is recorded under that task, in a row of its own, when the message's summary or its first line starts with exactly one other `TASK-n`, says `recorded as TASK-n`, or starts `Next task:` with it. A mention elsewhere in the line does not count. Its finished row stays with the first task.
- A job's result is taken from Claude Code's own report only, not from a text that quotes one, and a result that arrives late still counts.

The state folder:

- A named pipe, a device or a folder in the place of a file of the state folder no longer freezes a hook, a command or the server. Such a file, or one that is too large to read (64 MB for a JSON file, 256 MB for one with a line per event), is left as it is, never taken for an empty one, and a `.jsonl` file that large is not added to: the command says so and changes nothing, a hook writes one line to its log, and the page names the file when it holds what the page shows. `start`, `restart` and a gate say it when their log is such a file, and `restart` then stops nothing.
- An archive file of old gate records or step cards that is damaged is moved aside, no longer overwritten.

Messages and the page:

- Messages no longer say that running a command outside Claude Code's sandbox takes your approval: a command you allowed beforehand can run there without a question. Claude is told to name the command and say why ([who decides](plugin/README.md#the-sandbox)). No permission changed.
- A decision's drawer no longer shows a heading over an empty section, such as "Context" and "Consequences" after you answered a card on Backlog.md 2.
- `start` says which project has the port when another project's monitor takes it while `start` is waiting for its own server. It waited and then said only that the server did not answer.

## 1.0.1 (2026-12-23)

**If you use Backlog.md 2, update.** `npm install -g backlog.md` now installs version 2, and AgentDesk 1.0.0 does not work with it: a decision card did not open, the option you chose was not saved in the decision's file, and a suggestion could not be started. All three work now, and Backlog.md 1.55.3 works as before.

**A project that Backlog.md 2 has upgraded cannot safely go back to version 1.** Version 2 upgrades the project's files at the first `backlog` command, without asking, and 1.55.3 does not find the decisions that version 2 made. Commit the `backlog/` folder before that first command ([what version 2 changes](docs/GUIDE.md#step-5-if-you-want-tasks-and-decision-cards-backlogmd)).

To update, run `claude plugin marketplace update agentdesk`, then `claude plugin update agentdesk@agentdesk` (`claude plugin list` shows the name you have). Then restart Claude Code and run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder. If you added the optional permission rule for the wait for your clicks, change the version in it.

### Fixed

- **Security:** a link to a device, or a named pipe, where AgentDesk reads a file of your project could freeze the monitor, a hook at a prompt or at the end of a turn, `init`, `survey` or a gate. A repository you cloned can hold such a link; 1.0.0 has this fault, so update. AgentDesk now reads only plain files among the project's settings, tests, tasks, drafts and decisions, and in the `backlog/` folders only those of up to 1 MB that are really in the folder. For most folders an alert says when a file was left out. A `.claude/monitor.json` that links to a file elsewhere still works.

Backlog.md 2:

- A decision card opens with its text, and without Backlog.md's own section markers in it.
- The option you choose is saved in the decision's file. Version 2 takes no words after the status, so the status is `accepted` or `rejected` and the option goes into the "Decision" section, below any text that is there. If that section has text without Backlog.md's own markers, only the status is written.
- **Do it** on a suggestion turns it into a task again.
- Finished tasks that version 2 keeps in `backlog/completed/` are in the page's archive and in the search. The list there is now called "Archived tasks", not "Cancelled tasks", because it holds both. A step card about such a task has the "Task finished" tag.

The page:

- A failed task gate turns the task's row red whatever the branch is called. On a branch name AgentDesk did not recognise, the failure was only in the list of checks.
- A task that only a researcher or a planner is working on is one running row, with that agent's progress. It looked idle, and the agent was listed a second time below it.
- A waiting row says which task it waits for, not the name of a step nobody is doing. A researcher or planner who starts after a builder no longer makes the row, Remaining and Ready now forget it.
- Remaining says "Its check failed" for a `To Do` task whose gate failed, beside what the task waits for. It said "No prerequisites", or only the wait. For an idle `In Progress` task it names the task that one waits on.
- A finished build in its first review, or waiting for it, no longer shows 95%. The review now counts for a third of the build's time, until the project has review times of its own.

The end-of-turn check:

- It no longer takes "If you want it back, run `/agentdesk:start`", or "none of them is waiting for you", for something you are asked to do.
- It also catches a request that follows "nothing is needed from you and…", and an explanation of how to do something that ends in asking for your approval.

### Documentation

- The guides said that you decide whether a blocked command may run outside Claude Code's command sandbox. That is not always so: your permission mode and your allow rules can approve it without asking you. They now say [which commands need it, who approves, and how to refuse](docs/GUIDE.md#the-command-sandbox).
- The guides name the Backlog.md versions AgentDesk was tested with, 1.55.3 and 2.0.5. The tests on GitHub run with both.

## 1.0.0 (2026-12-23)

AgentDesk is a Claude Code plugin: a page on your own machine that shows what your agents are doing and what is waiting for you. You answer a card with a click, and the session carries on.
It is for one person on macOS or Linux, with Node.js 20 or later and git. To begin, follow [Install](README.md#install).
From 1.0.0 on, the settings, commands, tools and exit codes you rely on do not change until 2.0.0 ([Stability](docs/REFERENCE.md#7-stability)).

### If you update from 0.2.x

**The marketplace has a new name: `agentdesk`, formerly `agentdesk-local`.** An install you already have keeps working and still gets updates under the old name. You have to act to use AgentDesk in one more project on the same computer, or if your repository shares the old name in `.claude/settings.json`; for the rest, moving is a good idea but not urgent. [MIGRATION.md](MIGRATION.md#the-marketplace-is-now-agentdesk) has the commands for one project, for several, and for going back. New installs use `agentdesk@agentdesk`.

To update, run `claude plugin marketplace update agentdesk-local`, then `claude plugin update agentdesk@agentdesk-local` (`claude plugin list` shows the name you have). Then restart Claude Code and run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder. If you added the optional permission rule for the wait for your clicks, change the version in it.

**Exit codes now mean one thing each**: 1 failed, 2 wrong usage or no config, 3 another program on the port (`stop` too), 4 `status` when no server runs (was 2). If a script of yours reads an exit code of the command, or runs on a machine with more than one version of AgentDesk, read [MIGRATION.md](MIGRATION.md#100-exit-codes-and-variable-names). The whole move is in [From 0.2.x to 1.0.0](MIGRATION.md#from-02x-to-100).

### Added

- The reference says which names stay the same and what is internal ([Stability](docs/REFERENCE.md#7-stability)), and lists every command's exit codes and the names it had left out.
- A decision card can say which task it asks about (`task`), so a task its title only mentions keeps its own start card ([known issues](docs/KNOWN-ISSUES.md#13-a-decision-that-only-mentions-a-task-can-hide-its-start-card)).
- GitHub runs the tests on Linux and macOS, with Node.js 20 and the current long-term support release, on every pull request and every push to `main`. A badge in the READMEs shows the result.
- The READMEs say how to be told about new versions, and MIGRATION says how to go back to an earlier one.
- For maintainers: `scripts/release-notes.js` prints one version's notes for its GitHub release; CONTRIBUTING says how to make one.

### Changed

- `status`, and once per project the note at session start, say when the plugin was installed under the old name, with the commands to move. `start` and `status` say when the running monitor was started from the other name's install, which Claude Code deletes later.
- The variables you set are `AGENTDESK_GATE_*`, `AGENTDESK_CONFIG` and `AGENTDESK_TRANSCRIPTS_DIR`; the old names still work. `ownerSteps` can be written `closingCheck`.

### Fixed

- **Security:** a `mainBranch` value in `.claude/monitor.json` that starts with `-` was passed to git as an option, so the config of a cloned repository could create or empty a file of yours once its monitor was started. It must now be the name of a branch. 0.2.x has this fault; 0.2.x gets no fix, so update.
- The end-of-turn check also catches a question to you that has more text after it on the same line, and an Arabic "so I need your approval".
- A quoted title folded over two lines no longer keeps its opening quote.
- Titles and options in the other language than the page keep their own direction, quote marks included.
- A card that asks for a typed answer is called a question in the card list and the drawer too.
- A request picked from the command line now records the session that picked it.
- `init` finishes when the command sandbox or a file's permissions keep `.claude/launch.json` from being written: it says so, and `start` adds the entry later. A file that cannot be used is named in one line by `init`, `start`, `stop` and `bind`, with no stack trace.
- `init` writes `mainBranch` when git shows the main branch is not `main`.
- Before the monitor was ever started, the session hooks give no reminder: there is no page to put a card on yet.
- Where processes cannot be looked at, `status`, `start` and `stop` no longer advise stopping the janitor's process and deleting its record.
- A quoted value that never closes in a long task or decision file no longer slows the hooks down.

## 0.2.53 (2026-12-22)

If you update from 0.2.52: restart Claude Code, then run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder. If you added the optional permission rule for the wait for your clicks, change the version in it. If a script of yours reads decision files or runs `stop`, `restart` or `janitor --apply` in a worktree, read [MIGRATION.md](MIGRATION.md#0253-decision-status-and-worktrees). From 0.2.51 or older, read [the note on the `agentdesk` command](MIGRATION.md#the-agentdesk-command-left-the-path) too.

### Added

- **Every open task is in Live operations or in Remaining, never in neither.** A task somebody edits in a worktree, and one whose agent failed or finished while it stayed `To Do`, were in no list. A failed agent on such a task is now a red row with an alert for a day; after that, and for a finished or stopped one, Remaining says how the last run ended.
- **Sub-tasks (`TASK-12.1`) work everywhere**: rows, agents, gates, branches, merges, cards, dependencies and the janitor. They were missing, or counted for their parent.
- **The option you pick stays in the project**: a decision's status in `backlog/decisions/` now reads `accepted: <option>`, not only `accepted`. Its text is not touched.
- **The coordinator is reminded, once and without blocking anything,** of a task that is still `To Do` while an agent builds it, a task `In Progress` that nobody has touched for 12 hours with nothing that says why, and a `git stash` in a repository whose worktrees share it. `"coordinatorReminders": false` in `.claude/monitor.json` turns these off, with the line about failed hooks.
- **A session whose plugin is older than the running monitor is told so, once**, with both versions: reopen Claude Code to load the new one. Only sessions that loaded this version or a later one can say it.
- `init`, `start` and `status` name a key in `monitor.json` that AgentDesk does not know, with the one it looks like. It is never refused.
- `--version`, and "unknown command" with the nearest name instead of the whole usage. `--help` exits 0.
- `init` says that tasks and decision cards need Backlog.md when the project has none. In a folder without git, `init` and `survey` read its plan files (`TODO.md` and the like) too.
- The guides describe Remaining, the README says that recorded ready tasks start by themselves and how to stop that, and CONTRIBUTING has a list of checks by hand before a release.

### Changed

- **`stop`, `restart` and `janitor --apply` refuse from inside a git worktree.** They act on the main folder's monitor, which surprised whoever typed them in a branch's folder. The message names the project, the port and the folder; `--from-worktree` does it on purpose. The main folder, and `start`, are as before.
- **The Agents cell of the top strip is a number.** It was one cloud per working agent, cut in the middle from about five agents. The tooltip and the screen-reader label name each agent, its task and model. Background jobs (a gate, a long command, a wait) are no longer counted as agents, and no longer light the cloud.
- An open task whose branch you merged yourself is under Remaining as "merged, status not updated", when the project has no gate command of its own and AgentDesk ran no agent, gate or deploy for it. It was shown on its way through a full gate.
- A task in a status of your own (`Blocked`, `Review`) is no longer offered as a build in Ready now; it waits there with its status as the reason, and is under "Stalled" in Remaining.
- A hook that keeps failing in the same way is named to the coordinator once a session, not at every prompt.
- Usage messages show the command you can run, not an internal script.
- Removed: a label for the coordinator's model in the header, which never had data.

### Fixed

Data and safety:

- **Uninstalling: the guide's steps for one project removed AgentDesk from every project.** `claude plugin marketplace remove` does that, also with `--scope local`. It now stands apart, for when no project uses AgentDesk any more.
- **A new decision that got the id of a deleted one is no longer answered by the old click.** It was hidden, and its status set to the old choice. One case is left, within the same minute: see [known issues](docs/KNOWN-ISSUES.md#12-a-decision-id-used-again-at-once-can-take-the-old-answer).
- **A worktree's copy of a task no longer overrides the main folder.** A newer date in a branch won over the status, title or archive you set in main. Now a branch adds only what it changed itself since it was cut; when both changed, main's status, title and archive win, and ticked criteria and notes are joined.
- `init` prints no permission rule for the wait for your clicks when the plugin's own path has a `*` or a parenthesis, and says why: such a rule could allow other commands too.

Agents and tasks:

- **An agent ended by an API error is shown as failed**, with the error. Its row stayed "working" for up to an hour.
- An agent continued with a message starts with no progress; it kept the percentage and the step of its last run.
- The alert of a failed agent names its kind of work; it said "Build stopped" for a review or a research too.
- Two tasks that depend on each other say so in Remaining, with the other task's id. No reason was shown.
- A change made only in a worktree shows within about 35 seconds. It could take up to 45.
- A task file that cannot be read is named in its alert.
- Quotes in a title read as they were written: `Fix "x"` lost its last quote, and an apostrophe could show twice.

Cards and clicks:

- **One question, one card.** A `needs-decision` task named by an open decision card also had a start card, and was counted twice.
- A question card is called a question in Remaining, not a step.
- A step that was deferred, closed and opened again is no longer deferred from the start.
- Opening a step or decision card says when the page will not show it as waiting: the card is deferred, or an earlier click still answers it. It only said that the card is open.
- An answered question or step keeps its title in the list of clicks; it showed its id.
- West of UTC, a dismissed suggestion written by an older Backlog.md went on being counted.
- The end-of-turn check no longer asks for a card when an Arabic reply only explains that something may need your approval, or where your choice is written.

The page:

- An open details drawer follows its task: it showed the text of the moment it was opened.
- A long reason in Remaining ends in "…" with the full text in its tooltip; it was cut without a sign.
- In task details the path of a gate's log is shown whole, on its own left-to-right line. In Arabic a long one was cut and its parts read out of order.
- On a narrow page with an "Ends" estimate the seven cells at the top are four and three; "Weekly" stood alone on a third row.
- On a 390 px Arabic page the name of the open Agents tab is no longer cut.
- The language switch has a tooltip with the language's full name.

One session on another project's monitor:

- `status`, `monitor_status` and the session-start text say a session is bound with `bind`; they no longer say you asked for it, whoever ran it.
- The guide and the `bind` error say beforehand that `bind` writes one small file under `~/.agentdesk`, which the command sandbox may need your approval for.

Migration notes:

- The README points those who update from 0.2.51 or older to them, and their search now covers `AGENTS.md` and git hooks.

## 0.2.52 (2026-12-22)

If you update: restart Claude Code, then run `/agentdesk:stop` and `/agentdesk:start`. If your `CLAUDE.md`, permission rules or scripts say `agentdesk <command>`, read [MIGRATION.md](MIGRATION.md#the-agentdesk-command-left-the-path) first.

### Added

- **A project with work under way no longer starts with an empty page.** `init` counts what is there, and the first session records it once: tasks with their evidence and real status, a card only where you must decide, one feed line. It starts, merges, deletes and commits nothing. Older leftovers wait for you on one card. In a project set up before this version, ask the coordinator to "record the existing work".
- **One session can use another project's monitor.** Tell Claude "bind this session to the monitor of `<folder>`". Its agents, cards, clicks, end-of-turn check, tools and commands go there at once, without a restart; other sessions in the same folder are not touched, the guards still protect the gates of both projects, and the janitor of the session's own folder closes nothing while its agents work for the other one. `bind` shows it, `unbind` undoes it. If that monitor is gone, Claude says so and nothing moves elsewhere by itself. See the [guide](docs/GUIDE.md#one-session-for-another-projects-monitor).
- **The empty page of a new project says how to begin**, and **Remaining** says what tasks and decision cards need when the project has no Backlog.md folder.
- **Diagnostics in a problem report.** The report window has a folded, optional block with what a maintainer needs to understand a problem: versions, the errors of the last 24 hours (hooks, server and page), totals, and one line per task with its status, dependencies, place on the page, next step and last agents. You read it, edit it and copy it; nothing is sent automatically, and it is not in the link. The task lines hold `TASK-n` ids, numbers and fixed words only; error messages are cleaned by pattern, so read them first. The command `diagnostics` prints the same text, also when the server does not answer, and the bug report form has a box for it.
- **A monitor left on an old version says so.** After an update, `start` and `status` name the version of the running server and of the plugin, with the restart command. A new session is told once, and the report window on the page says it too. Only `/agentdesk:start` restarts it. `/api/whoami` names the server's version.
- **`init` prints two optional permission rules.** With them Claude Code no longer asks each time Claude uses the monitor's tools or goes back to waiting for your clicks. They allow only that. The rule for the clicks names the exact command, version included: after an update, change the version in it, or Claude Code asks about the wait again. `init` does not write them: you add them, or not. The READMEs and the guide explain them.
- **The janitor can be turned off.** `"janitor": { "enabled": false }` in `.claude/monitor.json`, then `/agentdesk:start`: no watcher, no cleanup before a gate, and `janitor --apply` closes nothing. `status` says `off`; the dry run still works. It is on by default, as before.
- The page's help window can be opened: a link beside the first line of a new project. Its button was hidden before.
- What the janitor does is written out in the READMEs and in SECURITY.md: when it runs, what it closes and never touches, how to preview it, where its log is. The janitor page starts with a summary, and has an Arabic version.
- A page for the plugin itself (`plugin/README.md`) that lists every hook, file, program and network use, and a [privacy policy](PRIVACY.md). Newly spelled out there: the entry kept in `.claude/launch.json`, that `ps` lists every process on the machine, `caffeinate` during a gate, and which commands the sandbox may block.
- The command `survey [--json|--done]`: the facts that taking over existing work starts from, read-only and local (open tasks against git, unmerged branches, worktrees, uncommitted changes, stashes, plan files), with the tasks that hold each finding already, so nothing is recorded twice.
- The command `ready-stats [--days 14] [--json]`: how often what started was in the top three of the list, how often the list was wrong, and how often a start came after the coordinator read it. It reads a small log (`ready-log.jsonl`, at most 1 MB, no titles).
- `card.js --help` lists the fields of each card command.
- Every MCP tool has a title and says whether it only reads, adds, or replaces and closes things.
- On Linux a gate keeps the machine awake with `systemd-inhibit`, where that exists and is allowed. Otherwise it runs as before, and its log says so.
- The manifest has a display name, an icon, and links to the source, the guide, support and the privacy policy. It has a contact address that is read.
- The guide says what to do when `claude plugin update` finds nothing new while the main folder of a project with several worktrees stays on the old version.

### Changed

- **The bare `agentdesk` command is gone from the PATH**, and so is its old alias `dockstrator`. claude.ai and Cowork do not install a plugin that has a `bin/` folder. The same script is now `node "<plugin folder>/cli/agentdesk.js" <command>`. `/agentdesk:init`, `start`, `status` and `stop` work as before, with permissions just as narrow. Claude is told the full path at session start, `status` prints it, and the guide has a one-line function for your own terminal.
- **"Next suggestion" is now "Ready now".** One line and one page: what can start now, what waits and for what, and the room left. The order is plain: the step closest to done, then the priority, then how many tasks wait on it, then who has waited longest. Work nobody moved for over 6 hours is under a fold, tasks no agent ever ran on included. It never offers a task that has an open card, is labelled `later`, or waits for a mockup or another task, and it follows the language of the page.
- **A decision card has an "All" button only when the options can be taken together.** The coordinator says so with `combinable: true` (`monitor_decision_create`, `monitor_card_details`, `card.js`). Without it, and on every card that is already open, there is no such button, and the server refuses an answer that names more than one option.
- The icons in the middle of the header (this machine, cloud, internet) always stay in place: lit when in use, dim when not. Their tooltips say "in use" or "not in use". Amber and red still mean a slow or lost connection.
- A high load is a warning, measured against the machine's core count (`scheduler.loadStart` sets another number). It no longer empties the list. The number of Opus and Fable agents is shown as room and holds nothing back.
- Two builds wait for each other only when they carry the same `area:` label. Files and past merges are no longer compared.
- `monitor_status` gives the coordinator the same list as "Ready now" (`next`), and the coordinator skill says to read it before dispatching.
- `visual` tasks without `mockup-ok` show in **Remaining** as waiting for a mockup.
- The pause icon of the "Deferred" group in the waiting panel is amber, so the group is easy to see.
- The coordinator skill now holds the basic rules of coordinating, so every project gets them: start ready tasks without being told and say what a waiting one waits for, keep statuses current, close settled cards, write cards that can be answered as they are, check before asking you to check, show a picture before a visual change, review the change in use, and say when an answer corrects an earlier one. A push, a change to anything public, a permanent deletion and spending need your typed words. The session-start note carries the two that matter first. Your `CLAUDE.md` still wins.
- The coordinator skill says when the main session answers a question itself and when it sends an agent, and the reply says which it was.
- Faults found on the way are no longer left in the chat: the coordinator files each one outside the task at hand as a backlog task with its evidence, accounts for what agents saw and left alone, and fixes the ready ones by priority.
- Claude no longer leaves the command sandbox before trying. It runs the command normally, and if the sandbox blocks it you are asked. In a sandbox that would cripple the page's server, `start` and `restart` now start and stop nothing and say why.
- Updating is explained the easy way first: turn auto-update on once in `/plugin`, or run one line, `claude plugin update agentdesk@agentdesk-local`. A running monitor keeps the old version until it is stopped and started.
- The plugin's description says what it does and what it needs, also that it stops leftover processes and removes merged worktrees. Its page adds that the janitor deletes links that point nowhere and runs `git worktree prune`, and that the old `sched-*` files are deleted after 30 days.
- Every line in `logs/server.log` starts with its time, the lines of a stack included.

### Removed

- The model choice for each suggestion and the `class:` and `owner-wait` labels, which no longer have an effect. The model table in the coordinator skill stays.
- The score, the exact search, the load forecast, the weekly budgets and the merge batches.
- The Comparison and "What it learned" tabs, all learning, and its Freeze, Unfreeze and Back to the priors buttons. `GET /api/schedule/compare` and `/api/schedule/learned` answer 410; `GET /api/schedule` stays, with a new shape.
- The `monitor_sched_why` tool. If the list is wrong, correct the task, or report it from the page. `monitor_review_verdict` stays: a verdict of `changes` sends the task back to a fix.
- `ownerWaiting.ready` in `/api/state`, which nothing read.
- The scripts `sched-learn.js`, `sched-backfill.js` and `sched-why.js`. `ready-stats` is the one command about the list.
- The `scheduler` keys `intervalSeconds`, `loadHard`, `maxGates`, `batchMax`, `timeCapMs`, `impact`, `budget`, `costPerRun`, `areaPaths` and `learning`. A config that still has them works; they are ignored. The `sched-*` files in the state folder are not read, and the server deletes them 30 days after their last change.

### Fixed

#### Tasks, cards and agents

- **Tasks show in a folder that is not a git repository.** The page read tasks only from the checkouts git listed, so without git it said "no tasks left" and warned of nothing. It now always reads the project's own backlog, and adds the worktrees git can name. The same goes for a project in a subfolder of a repository, and for one opened through a link or in another letter case. Running `git init` later doubles nothing.
- **An empty page says why.** A backlog folder or file that cannot be read, a backlog in another folder than the one the config names, and a git that is missing, refuses the folder or gives no answer are now alerts on the page.
- **An agent's row no longer takes the name and task of an older launch.** A launch that was refused stayed on file, and the next agent of the same type took it, hours later too. A row now takes a launch only when it is recent and the only one that fits; otherwise it says what is really known, and gets its own launch as soon as that is certain. Launches no agent came from are removed after two hours.
- **One agent on two tasks counts for both.** The second one was listed as if nobody worked on it. The description names them (`TASK-1 and TASK-2 …`, `TASK-1 …, and TASK-2 …`), or `monitor_agent` `addTask` / `agent --add-task TASK-n` adds one to a running agent. The row stays one line.
- A subagent started by another subagent is shown under its parent's task, never moves that task's stage, and stops counting for it when the parent ends.
- A card that is opened again comes back. A decision set back to `proposed` after its answer was applied was closed again within seconds by the old click, and a step opened again with the same id stayed hidden. An old click now settles only the card as it was when clicked, also after a server restart; a click whose status change was lost is still applied. Closing the old request leaves the reopened card alone, and a new click replaces a request that is still open.
- A card you bring back with Restore no longer says "Done" while it waits on you.
- Ages and dates are right when an older Backlog.md wrote them: it writes UTC without saying so, and it was read as local time ("5 hours ago" for 3). This also holds when a merge or an answered suggestion is matched to its task.
- "Tasks waiting on you" also says when the task waits on another one, and several open dependencies are counted: "Waiting on TASK-31 and 3 more", there and in Live operations.
- A task that is not started is called "Not started" in the task list, in search and in its details, as in **Remaining**. It said "Ready to start", also for one that waits on you or on another task.
- A task with no branch whose review passed says "To be closed", not "Done", until it is Done.
- An agent that checks, scans, verifies or evaluates is recorded as research, and "security and hygiene review of …" as a review, so its task no longer shows as being built. "Check and fix …" is still a build.
- Progress by row key works for an agent whose launch was refused and sent again: the row keeps the key that is already in the prompt.
- The Deploys panel no longer says "Nothing deployed yet today" under a release deployed today with no task in it.
- A failed gate with no test counts says "Gate TASK-12 failed", not "failing tests: 0".

#### On the page

- Arabic card text on the English page, and English text on the Arabic one, no longer scrambles the words beside it, such as "2 minutes ago". The same for agents' notes, suggestions, request messages and alerts.
- Small display faults on the page:
  - In a narrow window (390 px) the Gates headers no longer run into each other, the "cards waiting on you" button fits its row, and a status chip in Agents stays beside its title.
  - In the 570 px pane "Deployed", "Side work · Building" and the stage of an agent handing over its report are no longer cut.
  - On the Arabic page an estimate reads in the right order (≈, number, unit), an empty note box starts on the right, and a long English line keeps its beginning. A long Arabic line on the English page does too.
  - A folded list's arrow points in the reading direction and an open one points down, everywhere.
  - In a task's details, an icon and the word beside it no longer touch.
  - The chips of deferred cards can be seen in the light theme.
  - A decision's details highlight the recommended option, as its card does.
  - The person icon on a task that waits on you can be seen in the light theme.
  - In a narrow window a title in Agents no longer breaks inside a word.
- The short message after an action has a solid background, and with a side window open it sits over the window's title instead of its buttons.

#### Setup, commands and hooks

- A command run before the setup names `/agentdesk:init`, and a second `init` says that the project is set up already and what to run.
- The READMEs say how to add Backlog.md and what `backlog init` creates. Uninstalling starts with `/agentdesk:stop`.
- `card.js` and the card tools refuse a field they do not know and name the ones they have. A misspelled `options` made a card with no choices, without a word.
- `/agentdesk:status` only answers: it never restarts anything, and the end-of-turn check asks for no click watcher in that turn, nor in the turn of `/agentdesk:stop`. `/agentdesk:start` may restart a server that is older than the plugin without asking for permission, only when no gate or deploy runs, and says it did.
- `restart` refuses while a gate runs, and names it.
- A hook no longer hangs now and then on a very large event.
- One very long unbroken word in a plan file, a task, a command or a note no longer holds up `init`, `survey` or a hook for seconds. The same for a very long run of spaces or newlines in an agent's description or brief.
- The janitor knows the worktrees of a project that is reached through a link, and what runs in them. In a project without git it no longer logs that `git worktree list` failed.
- Secrets are masked before a text is cut to length, so half of one can no longer show in a note, a job row, a gate's log line or a problem report.
- Editing a file in any folder of `.monitor`, such as `share`, no longer sets off the reminder to give the work to an agent.
- In a demo project (`scripts/make-demo.js`) a click on a decision now reaches the decision's file.
- The demo's recommendation names one of the options on its card.

#### End-of-turn check

- The end-of-turn check no longer flags a sentence that says nothing is needed from you, or one about work that waits for the coordinator. "Your decision is needed, and nothing else is" is still an ask.
- The end-of-turn check no longer misses an ask that stands beside a denial: "I will not push; TASK-7 needs your decision" asks for a card. A denial cancels only the ask in its own clause, in Arabic too.
- The end-of-turn check no longer reads an Arabic status line as an order when it starts with a word that is both ("the work of …" and "run …").
- The end-of-turn check stays fast on a message with thousands of titles, and closing a request on a note with a very long run of spaces.

#### Linux

Each fault here was reproduced in a Debian 12 container first.

- **The janitor closed nothing for a user whose name is longer than 8 characters.** `ps` cuts such a name (`develop+`), so the user's own processes counted as somebody else's. It compares the numeric user id now; a process whose owner is not known is never closed.
- An orphan taken over by `systemd --user` or by `tini` is no longer kept for ever as "has a live parent".
- A server typed in a terminal is asked about, never closed, however its shell was started: `bash --login`, `--posix`, `--rcfile`, `--init-file` (the terminal in VS Code), the same for zsh, fish, dash and sh, and commands run by tmux or screen.
- **Two containers, or a sandbox with its own process numbers, no longer write over each other.** A lock whose writer runs in another one looked abandoned and was taken at once. Locks and pid files now say where they were written; one from elsewhere is only given up by age. `stop` never signals a pid that belongs to another container.
- **`agentdesk stop` and `restart` fail when they could not stop something**, with exit code 1. Without `ps` they used to exit 0, and `restart` said "ready" while the old server was still running. The message says whether the tool is not installed or a sandbox hides the processes, and names the real file.
- Work on this machine shows the machine's own system and logo, not always macOS.
- A backlog file, a branch or a worktree that was saved by replacing the file is seen at once every time, not only the first time.
- One clear line when git is missing, when the folder is not a git repository or has no commit (`init`, `start`, the gate; no more raw `fatal:` lines, in whatever language git speaks), when `lsof` is missing (the janitor then closes no service), and when Node.js is older than 20.

## 0.2.51 (2026-12-22)

### Added

- **The main session coordinates, agents do the work.** The coordinator skill and the session-start note now say so plainly: only agents are recorded, so direct work leaves the page looking idle. When the main session edits a project file itself it gets a reminder, at most once per 30 minutes. Nothing is blocked. Edits by agents, files outside the project, the backlog, the monitor's own folders, `.claude` and `CLAUDE.md` do not count. `"dispatchReminder": false` in `.claude/monitor.json` turns the reminder off.
- Which model for which work. The READMEs and the guide recommend Opus 5.6 at Medium effort for the coordinator session; AgentDesk cannot set it. The coordinator skill has a table of the model for each kind of work, to pass on every agent launch. It follows the scheduler's rules.
- The cost estimate knows the list prices of Claude Opus 5.6 and Claude Sonnet 5.6. The whole price table was checked again on 2026-12-22.

### Changed

- **Remaining** starts with a new group, "Tasks waiting on you": the tasks that a waiting card names, or that need your approval, with how many cards and which kinds. These tasks used to be left out of the list. The header counts in words: "4 tasks" are the tasks listed, "2 cards waiting on you" are the cards.

### Fixed

- **Things left with you no longer pass without a card.** The end-of-turn check saw only questions and instructions. It now also sees statements such as "TASK-7 needs your decision" or "waiting for your approval", and offers such as "if you'd like, I can …", in English and Arabic. It lists them all in one reminder.
- The same check reads the cards themselves: a card about one thing no longer hides a request about another, and a card call that failed no longer counts as a card.
- Work left for later ("the next step is …") in a message that names no task gets a reminder to record it. Closing an answered request reminds Claude to record what is still to do. A sentence that says nothing is left, or that describes how the code behaves, does not count. `"ownerSteps": false` turns off these checks together with the other end-of-turn checks for steps.
- Fewer false reminders. A section title inside an answer is no longer taken as a question to you; a title that asks for permission or a choice ("Shall I push now?") still is. An Arabic verb spelled with a hamza in a line about the writer ("I close the card myself") is no longer taken as a step for you.
- A message with nothing for you no longer gets a hidden comment added to it, because the Claude app shows that comment as plain text. Claude now just ends the turn, and is told not to repeat its answer after a reminder. A message that already has the comment is still not checked.
- **Remaining** no longer says "No prerequisites" for a task that waits on another one. It shows "Waiting on TASK-n" with an hourglass, as Live operations does. A task that is in Live operations is not listed a second time.
- Wrong task stages and suggestions, in the pipeline rows and the scheduler:
  - Only a builder's or a reviewer's run moves a task. A planner, researcher or background job neither finishes the build nor shows the task as building.
  - A review that asked for changes sends the task back to the build step and suggests a fix, not the task gate. A fix run that stopped, failed or went silent still says fix.
  - A finished fix is suggested for a second review, and the time left counts that review.
  - A task whose reviewer went silent stays at the review step. A stopped builder leaves it at the build step.
  - A builder's row that closes after its reviewer no longer asks for the review again.
  - A To Do task whose worktree changed nothing stays at the build step. Open dependencies also hold back the review or fix of a task with no pipeline row, unless the coordinator said it waits on nothing.

### Security

- The command on a step card is cleaned of characters you cannot see (control and zero-width characters, direction marks, a line break at the end) before the page shows it, so **Copy** adds nothing hidden. A long command is shown shortened on the card; Copy gives all of it. A command of several lines shows a mark where each line ends.

## 0.2.50 (2026-12-22)

### Added

- **Finished since your last message**: one folded line above the live operations says how many agents, gates and deploys ended since you last wrote in a session of this project, and how many failed. A click opens the list, failed ones first; "Read" hides it until something new finishes, and your next message starts a new list. The prompt hook saves only the time of your message in `<state>/owner-seen.json`, never its text.

### Changed

- Both READMEs are rewritten: what AgentDesk is for, three steps to install it, pictures of what you see, then privacy and limits. The full requirements, the clone and the demo moved to the guide. New screenshots.

## 0.2.49 (2026-12-22)

### Added

- A report about AgentDesk itself. When a hook fails, a line under the health strip offers a report: you read and edit the text, then a button opens a filled-in issue form on GitHub. Nothing is published until you press Submit there. Folder paths, the project's name, user and machine names, addresses and values that look like secrets are replaced first. A speech-bubble button in the header opens the same window at any time, for a problem or a suggestion.

### Changed

- **English is the default language.** A config with no `language`, or an unknown one, now shows the page in English, and `agentdesk init` without `--language` writes `en`. Add `"language": "ar"` to `.claude/monitor.json` to keep Arabic. A config that already names its language is not affected.
- The documentation, the code comments and the command texts were reviewed for readers from outside: wrong or old statements corrected, references to private history removed, and commands written the way an installed plugin runs them (`agentdesk agent`, `agentdesk janitor`).

## 0.2.48 (2026-12-22)

### Changed

- The three Bash hooks run a script file (`plugin/hooks/on-bash.sh`) instead of shell code written inside `hooks.json`, as the Claude plugin directory asks. What they do is the same: node still starts only for a command that a guard cares about.
- A question to the owner is asked once, on its card. The session is told, at its start, in the coordinator skill and in the end-of-turn reminder, to name the card in chat and not to repeat the question there.
- Both READMEs say that the built-in browser pane is the best place for the monitor, with a picture of it beside the chat.

### Added

- Issue forms for bug reports and suggestions.

## 0.2.47 (2026-12-22)

### Added

- An icon for the plugin: a coordinator robot with a headset and two helpers at a desk that shows their progress, with the monitor on the wall behind them (`plugin/.claude-plugin/icon.png`). The same scene opens both READMEs.

## 0.2.46 (2026-12-22)

### Security

- The four commands (`/agentdesk:init`, `start`, `status`, `stop`) ask only for the `agentdesk` command they run, not for every shell command.

### Changed

- The guides and READMEs, in both languages, match this version: installing straight from GitHub, updating, what Claude Code says about the plugin's hooks at install, the "Next suggestion" strip and the `scheduler` settings. The Arabic files are level with the English ones again.
- `/agentdesk:init` sets the page's language from the language the user writes in; before, it was always Arabic.
- The plugin page in the Claude app: each command's line gives the full command to type (`/agentdesk:start`, not only `/start`) and is short enough to be read whole. The skill's line says Claude uses it by itself.
- New screenshots of the current page, from made-up data.
- The MIT licence names its holder, Mohamed Desouki, who is also the plugin's author on its page.

## 0.2.45 (2026-12-22)

### Security

- A project's folders are checked after following symlinks. Before, a cloned repository with a committed link such as `.monitor -> ../elsewhere` could make the hooks write the monitor's state files outside the project. A configured folder that leads out, or a link inside the state or archive folder where the monitor writes that does, is now refused with the reason; a file named by `MONITOR_CONFIG` is still not limited.

### Fixed

- `THIRD_PARTY.md` named the wrong source for the three operating-system marks: they are Tabler Icons, and its MIT notice is now included.
- `SECURITY.md`, the guide and the READMEs say plainly that the connection icon pings 1.1.1.1 every 10 seconds (`"net": false` turns it off), instead of "no network client".
- The install commands and package links point at the real repository.

## 0.2.44 (2026-12-19)

### Changed

- The way to start is said where people look first: the plugin's description in Claude Code starts with "run /agentdesk:init once, then /agentdesk:start", each command says its step ("Step 1, once per project", "Step 2, in each session", "Any time"), `/agentdesk:init` ends by naming the next step, and both READMEs open with a "Start here" block.

## 0.2.43 (2026-12-19)

### Security

- An owner click is bound to the card's content: each card carries a fingerprint of its title, summary and options, and a click on a card whose text changed since the page drew it is refused ("card changed"). A click with no fingerprint, from a page opened before this release, is refused with "reload the page".
- The click token no longer appears in any JSON answer or header. The page gets it as an HttpOnly, SameSite=Strict cookie; the token file is written with mode 0600. Any local process can still load the page over loopback, so this narrows exposure, it is not a boundary (SECURITY.md).
- Every URL the monitor prints or writes uses `127.0.0.1` instead of `localhost`, which can resolve to `::1`.

### Added

- Every Agent launch gets a row key (`r-…`) at the end of its prompt; `monitor_progress row` and `agentdesk agent --row` report into that exact row, so two agents on one task no longer write into each other's row. Task and description matching still work.
- At each prompt the session is told about new error lines in the hooks log (each once, masked, never blocking).

### Fixed

- The coordinator skill gives `agentdesk agent …` commands instead of a repository path; the MCP server reports the plugin's real version.
- `agentdesk init` refuses a port outside 1024-65535 or one a sibling project's monitor already names, and suggests a free one. `agentdesk status` exits non-zero when the server is down (2) or the port is taken (3).
- The «Next suggestion» strip compares the load with the start limit, not the hard limit; an option worth zero or less is never picked; numbers written as strings in the config count as numbers.
- A day archive of agents that does not parse is set aside, not overwritten. "Today's decisions" counts the owner's click time, not the file time. The issued-requests ledger no longer grows while the server runs. Lowercase task ids (`task-9`) are read as `TASK-9`.

## 0.2.42 (2026-12-19)

### Fixed

- A broken `.claude/monitor.json` no longer turns every hook off without a word: the session is told at its start and at each prompt, with the parser's message.
- Progress sent with `task: TASK-n` no longer lands on the task's background gate or deploy row.
- An agent's role comes from a `[review]`, `[plan]`, `[exec]` or `[research]` tag in its description, or else from the word that opens it: "TASK-12 fix the review findings" is an executor, no longer a reviewer.
- A failed Agent launch no longer marks another agent failed when the match was only a guess, and a confirmed launch corrects a wrong guess even when the two descriptions are the same.
- Bare tokens (`sk-ant-…`, `ghp_…`, `github_pat_…`, `AKIA…`, `-u user:pass`) are masked, and so are agent notes, progress steps and feed lines.
- A drawing error on the page no longer reads as "monitor unreachable".
- The feed's «Older» button pages by a cursor, so entries that arrive meanwhile leave no hole; the kind filter looks at every loaded entry, not the first page.
- A failed merge, MAIN gate or deploy now gives the «Next suggestion» strip a next step instead of hiding it. A failed MAIN gate proposes one fix; the other tasks it covered wait for it.
- Agents closed by the sweep and background jobs end at their real last activity, not when the end was noticed, so usual times are no longer stretched.
- Feed lines from background jobs and corrupt-file warnings take the feed lock, so archiving can no longer drop them.
- A state file holding `null` or a string no longer stops the server: it is read like a broken file.
- The expected finish adds the MAIN gate and deploy only to tasks that ship, not to a longer local task.
- A gate's cached pass is tied to the lane command: changing the command runs the tests again. Lane commands with a pipe run with `pipefail`, so `npm test | tee log` fails when the tests fail. A lane that pipes into a command that stops reading early (`| head`) now fails too: drop that pipe. Every cached pass runs once more after the upgrade.
- The janitor keeps a worktree whose ignored files could not be listed, instead of removing it with them.
- The kill guard also refuses SIGKILL of a gate by pattern or process group, and kills by port (`lsof … | kill`, `fuser -k`) while a gate runs.

## 0.2.41 (2026-12-19)

### Changed

- In «Running operations», a task that finished its step and waits for the next one no longer shows the pause icon, which read as "stopped". A build waiting for its review shows an eye, a task waiting for its next pipeline step a clock, and a local task waiting only to be closed a green double check. The pause icon is kept for a task nobody works on: stopped, not started, or with a stale gate. The header counts these rows apart from the paused ones.

### Fixed

- A backlog task with a one-value `dependencies:` line (a string, not a list) no longer stops the «Next suggestion» strip: the scheduler threw on every cycle. The field is now read as a list, like `labels`.
- The `node_modules` link a gate makes in a worktree no longer shows as an untracked file (`node_modules/` in `.gitignore` matches folders only). Every gate in such a worktree was marked dirty and never cached, and the janitor never removed the merged worktree. The gate adds `/node_modules` to the shared `info/exclude` once.
- A gate that is stopped or runs out of time now waits up to 8 seconds for its test tree to end and then kills what is left, before it exits. The follow-up kill never ran before, so a slow server or a child that ignored SIGTERM kept its port and failed the next gate.
- The kill guard refuses `kill -9` (any form of SIGKILL) aimed at a gate's `verify.js` pid: it cannot clean up, so its whole test tree was left running. A plain `kill` still stops the gate.
- The expected finish no longer adds a gate, a merge, the MAIN gate and a deploy to a local (monitor-only) task, which has a build and a review only.
- The usual run times are measured to an agent's end, not to its last edit: a note added to a finished row no longer stretches its run.

## 0.2.40 (2026-12-19)

### Fixed

- The «Next suggestion» strip no longer proposes a task whose row shows the hourglass (it waits on another open task, issue #3), at any step: it lists it as held back, «Waits for TASK-n», like a task whose backlog dependencies are not Done. Before, only a task that had not started was held back, so a finished build waiting on another task was still proposed for review.

## 0.2.39 (2026-12-19)

### Fixed

- In the live operations table, a task whose own work is done and that waits on another task no longer shows the pause icon, which read as stopped. It shows an hourglass and names the task it waits on beside its title («Waiting on TASK-9»); the pause icon stays for a task that was really stopped, and the header counts the two apart. When the awaited task is Done the row goes back to its own step on the next build.

### Added

- The coordinator can say what a task waits on: `agent.js <id>|--task TASK-n|--agent|--match --waiting-on TASK-m` (`none` says it waits on nothing, not even on its backlog dependencies; it goes on a finished row and leaves its times alone, only on the task's newest row; also on the full form), or `waitingOn` on `monitor_agent` and `monitor_progress` (which now takes `waitingOn` alone). A new run starts without it. Without it, the first of the backlog task's `dependencies` that is not Done counts, only before the task's gate (no gate result, no merge), never for a stopped task, and never a task that depends back on this one. A wait the coordinator said keeps the row in the table past the 6-hour idle cut, and its agent row past the 24-hour archive (7 days from when it was said). The server decides it once per row (`pipeline.rows[].waitingOn`, `lib/waiting-on.js`) and passes only a `TASK-n` on the wire.

## 0.2.38 (2026-12-19)

### Fixed

- The usual time of a running agent no longer mixes every run of its role and model, so a long task (a merge of three branches) no longer looks many times late next to quick ones of the same role and model. Finished runs are now counted apart as task work (bound to a TASK-n) and side work (`timing.byKind`, `role|model|task` and `role|model|side`); a row compares only with its own kind, from three runs on, and shows no usual time (no amber, no alert) when there are fewer. The mixed median is never a fallback; `timing.stage` stays for the stage weights and the ETA. Job rows keep the 0.2.35 rule.

### Added

- The coordinator can set the expected time of a run, in whole minutes from 1 to 360: `[~60m]` in the Agent description (the hook keeps it as `expectedMs` and takes the tag out of the note; a malformed tag is left as it is), `agent.js <id>|--task|--agent|--match --expect 60` (also on the full form), or `expectedMinutes` on `monitor_progress` and `monitor_agent` (`monitor_progress` now takes `expectedMinutes` alone, without `progress`). It wins over the history for the clock, the over-time colour, the late alert (at twice it), the progress estimate and the ETA of the running stage, and never feeds the medians. A new run of the same id starts without it.
- The clock's tooltip says where the usual time comes from: set by the coordinator (with the history figure beside it when there is one), or the median of N runs of that model, role and kind.

## 0.2.37 (2026-12-19)

### Fixed

- A note sent alone from a card in the inbox panel now closes the panel once it arrived, the same way an option click does, and clears the draft. If the send fails, the panel stays open with the text.

## 0.2.36 (2026-12-19)

### Fixed

- The Stop hook's "question or step with no card" check no longer flags a line a card already covers when that card was opened in an earlier turn (or closed in this one). A line counts as covered when a phrase quoted in it («…», "…", “…” or backticks) is in a card's title, text or saved explanation, when a version or id quoted in it is in a card, when it names an open card's id, or when it (or a line next to it) says a card exists and an open card was opened or changed in the last 12 hours. Matching a card's title works as before.
- A question inside «…», "…", “…" or backticks (a check name such as «Is the pin in place?») no longer counts as a question to the owner. A real question on the same line still does.

## 0.2.35 (2026-12-19)

### Fixed

- A background-job row (a gate or a deploy recorded by the hook) no longer shows the usual time of finished agents with the same role and model, which meant nothing for a job. A main gate now compares with the lane it runs (the full lane by default), a task gate with its lane (the fast lane by default), and a deploy with the median of past deploys (`timing.job.deploy`, from three on). Any other job shows no usual time. The progress percentage and the over-time colour use the same value, and job rows no longer feed the role and model medians.

## 0.2.34 (2026-12-18)

### Changed

- The load in the header shows the 1-minute average (the first number `uptime` prints) instead of the 5-minute one, so the two agree. The tooltip still lists 1, 5 and 15 minutes. Alerts and scheduling keep their own averages.

## 0.2.33 (2026-12-18)

### Fixed

- The load shown in the header now follows the machine on every poll. On a quiet board it only changed with a full redraw, so it could lag by up to 40 seconds.

## 0.2.32 (2026-12-18)

### Added

- The Stop hook also catches a step asked of the owner as an instruction (not a question) with no card: a line that starts with a verb such as open, click, run, review, type (or the Arabic equivalents), or a shell code block. Conditions, suggestions, past tense and the agent's own plans, code, quotes and tables are skipped. Silence one message with `<!-- no-owner-step -->`, or the whole check with `"ownerSteps": false` in `.claude/monitor.json`. The word lists live in `plugin/monitor/lib/owner-steps-data.js`.

## 0.2.31 (2026-12-14)

### Fixed

- Manual-step cards no longer go stale. «Done» and «Skip» on a step close the card itself at once (it used to stay open until the coordinator closed it). A card whose task is Done or archived is flagged «Task finished» as a hint for the coordinator (it still shows and still counts). A card open for 7 days shows a quiet «Old — review it» tag.

## 0.2.30 (2026-12-12)

### Fixed

- The running-operations table showed one agent per task, so a second agent on the same task (a reviewer beside the executor) was counted in the header but on no row. Every working agent now shows: the task row keeps the chosen one, and each other gets a sub-row with its model, note, progress and step.

## 0.2.29 (2026-12-05)

### Changed

- Plugin and marketplace metadata now name the author and carry the version, so the plugin page shows a developer.

## 0.2.28 (2026-12-04)

First public release.

### Changed

- Test fixtures use neutral user names and made-up commit ids; the known-issues notes describe each fix in words.

## 0.2.x

- Live operations table with progress, ETA and a stall signal for silent agents.
- Gates: browser lock, one full gate at a time, load wait, checkout and kill guards, event lines for the Monitor tool, a usual time learned from past runs, optional low-priority test commands.
- Decisions with one button per option, notes on open cards, and clicks that settle a card at once.
- Session guard hook: pending clicks, a dead button watcher and unanswered questions are raised by the harness.
- Background jobs and deploys get their own rows; the where chip shows this machine or a remote host (`remoteHosts`).
- Header internet ping, a scheduler drawer with a learned tab, lucide line icons throughout, and a lighter `/api/state`.

## 0.2.0

Renamed to **AgentDesk** and reworked the page into an operations and monitoring console (light and dark, English and Arabic).

## 0.1.0

First version as a separate plugin: one config, port and state folder per project; hooks that record subagents; an MCP server with the coordinator's tools; gates with a cache and locks; a janitor that closes only what the project started; token usage per model.
