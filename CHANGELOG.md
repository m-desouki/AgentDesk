# Changelog

All notable changes. Versions follow [semantic versioning](https://semver.org): from 1.0.0 on, the names listed under [Stability](docs/REFERENCE.md#7-stability) change only with a new major version. The 0.2.x releases promised nothing.

## Unreleased

- **The coordinator writes ideas again.** Its instructions say when: as soon as work or a review shows something worth your choice that nobody asked for, and in a short look after each release or finished batch, one idea per draft and never with an agent started only to hunt for them. The rule had been lost in a rewrite of the instructions, and no idea was written since.
- **The three buttons of an idea do what they say.** **Do it** on an idea parked for later gives a task without the label `later`, so it starts instead of staying held. **Dismiss** is applied by the server, like **Later**: it keeps your reason in the draft's notes and archives the draft, so the idea cannot come back after 14 days; when that write fails, the click waits for the coordinator as before. The help window names all three buttons and says what **Later** does.
- **Node.js 22 or newer is now required.** Node 20 is past its end of life; the tests run on Node 22 and 26. The remote gate's image is now built on Node 26: a server gets it when you build the image there again and run `setup-server.sh` again.
- **A pull request whose macOS tests got no machine is run again by itself.** The retry that covered pushes to `main` now covers pull requests too, only when no job that ran failed, and never when the branch has a newer run.
- **The header chip no longer calls a gate on your server local work.** While a remote gate runs on the server, the chip says `Server (Linux): gate TASK-n` and does not light this machine; its macOS lane and its recheck run here and are listed as local. A gate that only waits for its turn is said as waiting, not as "In use: Local", and the kill guard names the waiting gate when the hit is on its process. The row of a running server gate in the Gates table says it runs on the gate server, not that it started before an update.
- **The page no longer lowers block on the push guard.** While the mode is block, the page's switch shows it on, is disabled and names the command: `agentdesk push-guard warn` (or `off`). The server refuses a click, or any request with the page's token, that would set warn or off, says why, and leaves the file as it was. Between warn and off the switch works as before.
- **The remote gate's image is pinned.** The Dockerfile names its base image by digest and checks the sha256 of the Chrome zip before unpacking it; a different file stops the build. A server's image changes only when you build it again.
- **The remote gate checks the runner's signature before it unpacks anything, and has limits on both ends.** The log of a run is unpacked only after the signature checks out, and to at most 256 MB: a small answer that unpacks to gigabytes is refused. Both ssh calls now take only a server key that is already in your `known_hosts` (`StrictHostKeyChecking=yes`); an unknown or changed key stops the gate before anything is sent, with a line that says how to check and add it. On the server, `gate.sh` refuses a run log over 256 MB ("log too large"), a commit that unpacks to more than 1 GB or holds more than 200,000 files, and checks the commit out byte for byte as committed (its own `.gitattributes` cannot grow the files), `setup-server.sh` refuses to write as root through a symbolic link in the gate user's home, and the image installs the backlog CLI with `--ignore-scripts`. The server's scripts and image change only when you run `setup-server.sh` again or rebuild the image. [SECURITY.md](SECURITY.md#the-remote-gate) and [PRIVACY.md](PRIVACY.md) now say that the whole history goes to the server you name, and where the keys are kept; `start` warns when git does not ignore the state folder.
- **`GET /api/schedule/ready-pass` runs one real pass every 3 seconds.** A call while one runs, or within 3 seconds after it, gets that pass's plan, so a loop of requests cannot keep the scheduler rebuilding.
- **You set the push guard to block from your own terminal.** `agentdesk push-guard block` (or `warn`, `off`) in the project's folder saves the mode in the same file and the same way as the page, changes nothing else there, and says in one line what changed; the page shows it. Without a mode it prints the mode. Setting it is refused when the command sees that Claude Code or an agent runs it (`CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_SESSION_ID`, or a `claude` process above it) or that its input is not a terminal. This catches mistakes; it is not a lock against a program that hides what it is. See [The push guard](docs/REFERENCE.md#the-push-guard).
- **The Gate cell at the top no longer calls a waiting gate running.** It names the gate that runs; when every live gate only waits for its turn it says "waiting", and its tooltip lists running and waiting gates apart.
- **A gate that waits for its turn is no longer called running anywhere else it was.** The Load tooltip and the header's "In use" chip, the coordinator's correction, the reason the automatic gate waits, the diagnostics text and the kill guard's refusal say it is waiting; what is held back does not change.
- **The coordinator gets the record at your every message, and a false state word is stopped once.** Each of your messages brings it the tasks in progress, the agents at work, the last gate and the Console credit. When its closing message says a task is done, merged, passed or running (or the Arabic words) and the record shows otherwise, the turn is refused once with the real value; any doubt is left alone. `"coordinatorReminders": false` turns both off.
- **On Windows, a path that does not exist yet is no longer refused as outside the project.** The check read the drive letter twice (`C:\C:\…`).
- **The push guard reads «ادمجهم» as no merge, and «ارفع اللقطة» as a push.** A plural pronoun or two pronouns after a merge word («ادمجهم», "merge them", "merge this into that") approve no merge; one («ادمجه», "merge it") and a bare number ("merge 270") still do. A snapshot or the repo («لقطة», «الريبو», snapshot, repo) is now an object a push word may have: «ارفع لقطة ci/demo-4», «ارفع على الريبو».
- **The push guard reads «ادمج» like «ارفع».** A merge word approves a merge only with no object, a pronoun alone or a git object (a pull request, #12, task-532, a branch, main): «ادمج الملفين», «ادمجهم مع بعض» and "merge the two files" approve nothing.
- **A push guard, in warning mode for now.** A `git push` to a remote, `gh pr merge`, `gh pr create`, `gh release` and `npm publish`, run by the coordinator or an agent, are checked against your last message in that session: it must be yours and name the action in your own words («انشر …», «ادمج …», "push …"). For now a push without that only gets a warning, a log line and a feed line; nothing is refused. "Push guard" in the gear of the page turns it off, and a later switch will make it refuse. The check reads the command text, so it catches mistakes and is not a lock. The optional `agentdesk guard install` also puts in a `pre-push` hook that sees scripted pushes made inside a Claude Code session. See [The push guard](docs/REFERENCE.md#the-push-guard).
- **The coordinator replies in the monitor's language.** One line under its role lines, at every session start, every prompt and in a compaction's summary, names the monitor's `language` in `monitor.json` (Arabic or English; not the switch each viewer has on the page) for every message you read, with core terms such as gate, deploy, commit, merge, push, TASK-n, file names, commands and model names kept as they are. When the coordinator's last message of a turn is still in the other language, the turn is held once and the same answer is asked for again: only prose counts (code, links, paths, ids, quoted words and the core terms are taken out), fewer than a fifth of its letters, and fewer than 10, must be in the monitor's language, and a message with fewer than 30 such letters is never held. On 920 last messages of one session it held 6 of the 7 English ones (the seventh is a short line) and none of the 913 Arabic ones; an Arabic reply full of English file names, test names, titles or log lines stays silent. `"replyLanguage": false` turns it off.
- **The one rerun after cut tool calls now also happens where little credit is left.** The stopped run counts what `claude` reports after the stop (plus the most a request it had already announced can cost) instead of one whole answer more, and its internal diagnostic text is no longer shown.
- **A tool call that is cut off no longer uses up a run on Console credit.** Claude asked again until the cap; now the second cut call in a row ends the run as too long: what it wrote is committed and it goes on once.
- **A card no longer waits up to 30 seconds to show while other files keep changing.** The server read a change only after 0.3 seconds with no other change, so a file written again and again (its own record of ready tasks, at every pass of the list) left a new card to the 30-second refresh. It now reads it within 2 seconds.
- **Running operations say what happened, not what may come next.** A task whose build or review ended with nothing else on record reads "Handed back 4m ago" with the hand-over icon, no longer "Review". "Waits for the review" shows only when such a wait is recorded (`agentdesk wait TASK-n --on review`); a passing verdict still names the next step, a review that was stopped or went silent no longer reads as waiting, and a finished task with no deploy on record reads "Done", not "Deployed and verified". A recorded wait of any kind (a task, the checks, a release, a time, another reason) stands on the row in place of the next step's name, until a later step or a running gate outdates it. The key above the table is one row: a word beside each icon that does not speak for itself, then the four model clouds with their names, which left the heading line; the full sentence shows on hover and on keyboard focus, and on narrower windows or wider fonts the model names move to a second line.
- **The coordinator no longer ends a turn with ready work and nothing running.** While a reviewed branch waits for its gate, or a task can start with a free agent place, and no agent, gate, background job or wait that can still end is running, the end of the coordinator's turn is refused. The refusal names the items and the one next step. It also names background waits that can never end: a `while pgrep -f` loop that matches itself or another waiter, which is how four reviewed branches sat for 5.5 hours one night. It names recorded waits that wait on each other too. A reviewed branch counts only when the server's batch gate would take it (no `hold` label, a recorded `pass` verdict); with `autoGate` on, reviewed branches are left to the server. It never refuses when work is paused, the load is high, every agent place is taken, the plan's usage limit is reached, the message asks you something or a card was made, the session set itself a wake-up, or something cannot be read. The same situation is refused at most twice a session. `"coordinatorReminders": false` turns it off.
- **One health list in the alert strip, with when each problem began.** The server now finds six more problems by itself and the page shows them in the same lines as the other alerts: the button watcher down, results not delivered to you, the janitor failing or not running, ready tasks not started, the server started inside the command sandbox, and a guard that is off (grey info when you turned it off on purpose; amber when the git guard is from another version). A problem shows only after it has lasted a minute, gets one feed line when it shows, and leaves by itself when it is over. Each check stays silent where it cannot be sure: nothing about the watcher or ready tasks while no coordinator session is at work, no ready task while work is paused, at the agent limit, under load, or held by a wait, a label or a missing mockup, and no result in its first 10 minutes or after the coordinator acted on it; after the computer sleeps every wait counts from the wake, and a guard you turned off on purpose is a muted line that the header does not count. Every alert line now ends with when it began ([guide](docs/GUIDE.md#alerts)).
- **A slow check of who asks for the key no longer ends a credit run.** On a busy Mac, when `ps` or `lsof` runs out of time while the monitor checks that the asker is the run's own `claude`, the check is made again with more time (10, 20, then 30 seconds, at most 60 in all) and `claude` waits, instead of ending as "Claude could not get the key from the monitor". The key still goes out only after the check passes; a refused check or another asker gets nothing at once.
- **A second matter in the same message needs its card.** The card tools take `matters`: how many things the coordinator's final message leaves with you. When a card of the turn says 2 or more and fewer cards stand for them (the turn's own cards, or open cards the message names by id), the turn is stopped once to open the missing card. Without `matters` nothing changes; no word of the message is guessed at.
- **A task that becomes ready is said once.** When a task's last dependency or recorded wait ends, the feed says "TASK-n is ready", the coordinator is told once, after 3 minutes with an agent free and the task untouched (by the button watcher or at your next message), and «Remaining» shows how long it has been ready and not started. A task left ready for 30 minutes while an agent place is free is told to the coordinator once too. Held tasks are never named. Off with `"readyReminder": false`.
- **A task on Console credit gets its money a slice at a time, and paid work is no longer lost at a cap.** A run may spend one slice: $0.25 on Haiku, $0.50 on Sonnet, $1 on Opus, $2 on Fable (Opus and Fable had $2 and $4 per run). When a run uses up its slice, its steps or its time, what it wrote is committed and is no failure, and the next slice goes on from it while the work brings something new to the files. A slice with nothing new gets one last slice, told to finish the smallest whole part; then the task ends as stuck, one failure, with its work kept and no review. A review gets one more slice to give its verdict. A task comes to six slices of its model and to no more than half of what is left when it starts, never under one slice; what a lost connection cost no longer counts against that. A task whose next slice the rest does not cover waits with its work kept until you raise the limit, and its row says what it needs. Opus now starts with $3.40 left and Fable with $6.80 (they needed $4.40 and $8.80), and a task the rest does not cover says what it needs.

- **Icons on the two links at the foot of the settings menu.** “Report a problem” has a bug beside it and “Help” a question mark in a circle.
- **The role line says what it counts.** Its second number is now labeled "edited files itself" («عدل ملفات بنفسه») instead of "did itself": it counts only the coordinator's direct file edits, not merges, pushes or backlog changes. The counting is unchanged.
- **The full gate can run on your own Linux server (off by default).** With `gate.remote.enabled`, `agentdesk merge` sends a git bundle of exactly the merge commit and a fresh nonce over ssh to a runner that tests it in a container without network, and merges only on a record signed by the runner's own key whose signature, commit, tree, nonce, log and skips all check out here; this computer stays the only writer of the ledger. A short macOS lane (`gate.remote.macLane`, here `npm run test:mac`) runs here after a pass, and one gate in ten is also run here: a different result stops trusting the runner. `plugin/monitor/remote-gate/setup-server.sh` sets up the server (a user with rootless Docker, a key that may only run the gate), and `agentdesk remote-gate check` tries it without merging.
- **A task can name the model of its builds.** Label it `model-haiku`, `model-sonnet`, `model-opus` or `model-fable` when you create it: a build or fix the main session starts with no `model` then gets that one. A `model` in the call wins, and nothing is refused. In auto mode the call is not changed; Claude is told which model to pass.
- **Remaining says more exactly why a task is standing.** A task with one decision card reads "Waiting for your decision", one you deferred by a click "You put it off" (the `later` label alone keeps the old words), and a stalled task with nothing recorded "Reason not recorded". A `To Do` task that was begun (a run, a branch, a checked criterion or a finished sub-task) and has nobody on it is now under "Stalled, nobody on it" as "Begun", no longer under "Not started".
- **«Credit first» now binds Claude too.** While work on your Console credit is on, ready, has a free place and it is the credit's turn (always with Credit first, by the share otherwise), the launch hook refuses the first build Claude starts on the subscription for a task the credit would take (To Do, not held, never run there, dependencies completed) and asks it to label the task `credit-ok`. `[sub: reason]` (3 to 80 characters) in the description lets the agent start; the tag leaves the note and the reason is kept on its row as `creditReason`. Later builds of a task, reviews, research, plans, forks, agents started by agents, resumed ones, reviews and fixes of a credit result, the built-in helpers, launches with no task id and every doubt (the monitor not answering, a file that cannot be read, the credit off) are never refused.
- **The monitor can start the next gate itself.** With `"autoGate": true` in `monitor.json`, when no gate runs and reviewed branches wait for theirs, the server runs `agentdesk merge TASK-a:<branch-a> …` for them (one full gate, bisected on a fail) without waiting for the coordinator's turn. Only branches whose every review since the last build has the recorded verdict `pass`, and that have not moved since the review began (by their reflog), go in, with the tips picked pinned for the whole bisect (`merge … --tip=TASK-n:<sha>`); it waits for a running gate or merge, a load that is not safe and the load guard; each set of branch tips is tried once, or twice when the first run stopped without a result; the start and the end are feed lines. Off by default ([reference](docs/REFERENCE.md#the-monitor-starts-the-next-batch)).
- **With the remote gate, the automatic batch does not wait for your computer's load.** With `gate.remote.enabled`, `autoGate` starts a batch at any load level; only the load guard (load in danger) still holds it, because the macOS lane runs on your computer.
- **Small fixes found by the first CI run on Linux.** The icon key shows one machine icon, not two equal ones, where your computer and the server draw the same; on Node 20 the hidden key question no longer ends by an abort when its terminal closes; a config file name with characters such as `(` or `+` is watched as written. For people who work on AgentDesk: the CI jobs have 35 minutes and run the tests at node's own width.
- **Easier to read in a narrow window.** From 481 to 560 px the running operations take the phone layout, so a title has a line of its own, and on a phone a note in the other language keeps the empty number slot on the same side as the other rows. From 544 to 760 px the gate card is titled «الفحص» (Gate) alone, keeps the task id whole on one line and shows the percentage as a thin bar under it. The threshold mark on the load bar stands out, the load card's screen-reader name says its level, and a bug task has its bug icon in the ready and Done lists and in All tasks, level with the number in Remaining.
- **A decision option now says whether it means yes, no or later.** The coordinator sets `kind` on each option, and the buttons and the refusal of a second card after a rejection follow it instead of guessing from the words. An option without one, on any older card, is read as before, except that «اتركها كما في التصميم», «سيبه زي ما هو» and "leave it as is" are no longer taken for a refusal.
- **The overlap check now covers every way into work behind a running task.** Writing a decision's explanation again with another `task` or other options (`monitor_card_details`) is refused as a new card would be, unless the card or the call says `startsNothing`, which the card now keeps. The Start click on such a task is refused with the reason, and a step card about one opens with a note that no build or fix starts on it. A run on your Console credit holds like an agent and is named as one. A row left "working" after its agent died no longer refuses a card, and a review or research run on the asked task no longer lets one through.
- **A task on Console credit that another one's end stopped is recorded with that reason.** When one run did not use your key, or changed the git link of its folder, the runs beside it were recorded as stopped by you. They now end as `wrong-payer` or `tampered`, say what stopped the work, and count as no failed run; a folder that was not changed that way is still checked for merged work.
- **The coordinator may write in its own scratchpad folder.** The edit guard now lets the coordinator session's `Edit`, `Write` and `NotebookEdit` through inside the scratchpad folder Claude Code made for that session, and nowhere else new: project files, another session's folder, the temp folder itself, `/tmp`, and a way out through a link or `..` stay refused. Without a session id, or when the folder is a link or others can write in it, nothing is opened.
- **The coordinator creates fewer tasks.** A small side issue in the files a task touches is fixed in that task, a reviewer's FIX items go back to the same builder, and what of one hand-back's leftovers earns a task goes into one grouped task (or joins an open one). A new task is for a problem that affects your real use (a wrong result, a false block, lost data, security); nits and wording are dropped, with the reason said.
- **The monitor runs the janitor by itself.** The server now runs `janitor --apply` when an agent ends and every 10 minutes, one run at a time, records each run in `janitor.jsonl` as `ok`, `failed` or `refused`, puts the last result in `/api/state`, and turns the janitor's `ASK` lines into decision cards. Turn it off with `janitor.auto: false`. The coordinator no longer runs it after each hand-back.
- **A result that has not reached you is marked.** When a TASK agent the coordinator started hands back, its result is "not delivered" until a later feed line or card names the task, or the coordinator's message does. The page shows "Result not delivered to you" on the task, and the end of the coordinator's turn asks about it, at most twice per hand-back. The task may be named as `TASK-n`, `#n` or the number alone; a Done or archived task is no longer marked. Helpers with no task, agents started by agents and the monitor's own feed lines do not count, and no report text is kept. `"resultGuard": false` turns it off.
- For people who work on AgentDesk: the gate's test run uses node's own parallelism again when no other test run or gate is seen as it starts (half the cores otherwise, as before), and the slept-gate, button-watcher and header tests no longer sit through long fixed waits.
- **More «لا» options are read right.** «لا ضرر», «لا مشاكل» and «لا مانِع» or «لا بَأس» with tashkeel on the second word are a yes, and «لا مانع لدي لكن لا» is a no.
- **A broken `task-waits.json` is no longer written over by the server.** When a recorded wait ended while the file did not read as JSON, for example while someone was editing it, the server replaced the file with its previous copy. It now leaves the file as it is and removes the ended waits once it reads again.
- **A build no longer starts before the tasks recorded before it are Done.** When a task has `dependencies:` in the backlog that are not Done, the launch hook refuses the start of its build and names them, in the project language, whether an agent works on them or not. A task with none starts as usual. A review, research or plan run is never held, and neither is a fix, merge or gate once a build of the task is on record. A dependency that is archived or has no task file does not hold the start; the launch gets a line naming it.
- **Zero-padded task ids work.** With Backlog's `zero_padded_ids`, `TASK-3` and `TASK-003` are now the same task for `agentdesk wait`, `agentdesk agent` and the start refusals, which record and print the id as the project stores it. A recorded wait also no longer ends when the task is set In Progress (a build that starts still ends it), and the page joins an agent's row to its task when the launch wrote the number without its zeros.
- **The page says so when a stop took your yes for work on Console credit.** After the monitor was stopped, or the computer restarted, one line on the main view says that the work is off and how to turn it on again; × hides it. There is none when you turned it off or never turned it on. A hidden alert now disappears in your other open tabs too, and a run that you stopped yourself is no longer amber in the panel.
- **The Console credit no longer builds over work left in an agent's own worktree.** A stopped or failed agent now holds its task while its isolation worktree or branch (`worktree-agent-<id>`) has uncommitted changes or commits that are not on the main branch. A new file counts too when git is set not to show untracked files.
- **The page is made true after a hand-back.** When a building agent has handed back and its task is still `To Do` or `In Progress` with nothing recorded since, the end of the coordinator's turn asks once: start the next step, record what it waits for, or set the status. It is silent when something already explains the status, after a review, research or plan, and while anything of the session still runs. `"coordinatorReminders": false` turns it off.
- **Pick several options of one decision.** On a card whose options can be combined, each option is now a tick box that stays on the card, and "Send selected" sends the ticked ones together. "All" stays.
- **Several reviewed tasks in one gate.** `agentdesk merge TASK-a:<branch-a> TASK-b:<branch-b> …` merges them in order (one merge commit per task) and runs the full gate once on the last one. On a pass the protected branch moves there; on a fail it bisects, moves the branch to the longest passing part, names the failing task and tries the ones after it again. A branch that conflicts is left out and named. The git guard sees a pass line for every commit the branch moves to, and the gate's log and record name the tasks of the batch. `merge TASK-n <branch>` is unchanged.
- **A demo or test server no longer removes another server's temporary folders.** At its start a server removes only the old folders of runs on Console credit that belong to its own state folder. Folders left by earlier versions carry no owner and stay until the system clears its temp folder.
- **A gate that the computer slept through is no longer a code failure.** A closed lid on battery sleeps a Mac whatever `caffeinate` says. A gate that does not pass after such a sleep now ends as "interrupted: the Mac slept" (exit 5, `GATE-DONE interrupted`, a neutral row on the page, a feed line). On battery the gate log warns at the start.
- **An optional cap on open tasks.** With `taskCap.open` set, `agentdesk task new "title" -d "…"` creates a backlog task only while fewer tasks than that are open, and a hook refuses a direct `backlog task create` from the coordinator session and from agents. There is no cap by default. `taskCap.running` is stored, not enforced. `agentdesk status` and the page show the last commit that passed the full gate and the number of open tasks.
- The coordinator skill now says that a task is one deliverable, with build, review, fixes, gate and merge as steps in it, instead of separate tasks for each.
- **Up to 10 agents at once.** The number on the page now goes from 2 to 10 (it stopped at 8). The default and the usual number of Opus and Fable agents do not change. An older version that reads a saved 9 or 10 reads 8 and keeps the rest, a pause too.
- **No file can allow a push, anything public, a permanent deletion or spending any more.** Up to 1.8.0 the coordinator skill, `/agentdesk:start` and the session-start note let the project's `CLAUDE.md` allow them without your typed words. An agent or a run on your Console credit can edit `CLAUDE.md`, so they now always wait for your typed words in the chat. `CLAUDE.md` can still add to what needs them.
- The list of what needs your typed words is the same everywhere (a push, anything public, a permanent deletion, spending and anything else that cannot be undone): the role lines, the session-start note, `/agentdesk:start` and the skill.
- **The coordinator looks at every result before you get it.** When an agent's result comes back, the plugin reminds the coordinator session to open what it names and give its own view beside the agent's. The role lines no longer contradict each other: a full review goes to an agent, the look at a result is the coordinator's. `"coordinatorReminders": false` turns the reminder off.
- **A question in the desktop app's wrap-up box needs a card too**, as the skill always said; from 0.2.1 the end-of-turn check let it pass. A card made in the turn about another matter no longer silences a question.
- A launch by the coordinator session with no TASK id or no model gets one line saying so; nothing is refused.
- New rules in the skill: a gate waits while the load is high or an agent runs a full test suite, a gate that failed on a time limit under load is rerun once before it counts, and before saying two tasks can run together the coordinator compares the files their branches change (`git diff --name-only`). `/agentdesk:start` now points to the skill instead of repeating its rules in other words.
- The idle-task reminder no longer offers to set a task back to To Do; only the owner does that.
- **If you installed the git guard, run `agentdesk guard install` again in the project's main folder.** A hook from an earlier version keeps running its old script. The guard now reads its ledger from `.git/agentdesk/gate-ledger.jsonl`, which `agentdesk merge` writes beside the one in the state folder: git replaces an ignored file with the copy a commit holds, so a merged commit could bring a ledger whose pass line let a second merge through. A commit gated before the update has no line there; merge it again with `agentdesk merge`. `agentdesk start` and `agentdesk merge` now warn when the hook is ours but from another version; they never refuse because of it.
- For people who work on AgentDesk: `npm test` with no file named, and so the gate, now also runs `claude plugin validate plugin` where `claude` is on PATH, without your sign-in.
- For people who work on AgentDesk: `scripts/compare-page.js` keeps its result when a temp folder cannot be removed and only warns, and its Chrome writes almost no disk cache.
- Groundwork for Windows, which is still not supported: the monitor can read processes and ports there, with PowerShell and `netstat`. It ends no process on Windows, so the closing janitor, the gate and work on your Console credit refuse there and say so.
- More groundwork for Windows: under Git Bash the plugin's hooks now find the project by a Windows path (`C:\Users\…`) and start no other program for an ordinary tool call. The kill and checkout guards do nothing there, because no gate can start, and the start of a session says so. On every system a hook's script now runs in the shell that Claude Code started, not in a second one. The worktrees that a brief names are found there too when their paths are written with `\`. Only tried on a stand-in so far, not on a Windows computer.
- Paths on Windows are compared without regard to letter case or the kind of slash, nothing is written through a link or a junction, a state file that another program has open is replaced a moment later, and the file with the click token, a question kept for the end of a turn, the gear's settings and the record of Console credit are for the user alone. What cannot be proven to be so is not written, and without a proven token file the server takes no clicks. Not tried on Windows yet. Nothing changes on macOS and Linux.
- Groundwork for Windows: `stop` and `restart` there ask this project's server to end itself, with the token it wrote at its start, and end no process; a server that does not prove to be this project's is left running, and the command says so. `init` and `start` skip a port that Windows keeps for itself, `start` lists what is off there (the gate and its two guards, the janitor, `bind`, work on Console credit), the machine's load is shown as not known, and `backlog` as npm installs it can be started. Windows is still not supported, and none of this was tried on a Windows computer.
- Backlog files, `.claude/monitor.json` and `.claude/launch.json` with Windows line ends (CRLF) or a byte order mark are read like any other, on every system.
- On Windows a file that another program holds for a moment no longer costs a change that a hook records.

## 1.8.0 (2026-12-25)

**Update: a lost connection no longer fails your work on Console credit, and the page shows at a glance what runs and what waits.** The top of the page is now one quiet line, a running task has one bar with the time left, and a task that does not run says in a word what it waits for. The limit of agents at once that you set is now enforced, and many faults are fixed, so everyone should update.

To update, run `claude plugin marketplace update agentdesk`, then `claude plugin update agentdesk@agentdesk` (`claude plugin list` shows the name you have). Then restart Claude Code and run `/agentdesk:stop` and `/agentdesk:start` in the project's main folder. If `monitor.json` has a `deploy.backupPattern` without `{stamp}`, correct it or remove the key: it is now a config error. If you added the optional permission rule for the wait for your clicks, change the version in it. AgentDesk now needs Node.js 22 or newer: check with `node --version` before you update.

### A new look for Live operations

- **The top of the page is one quiet line.** The six cells (agents, expected finish, gate, deploy, load, usage) and the blue line about work on your credit are gone. **Usage** stays, and beside it, only while a task runs on your credit, **Stop work on credit**. What the other cells said when it mattered is now a line that shows only then: high load, a gate or a deploy that runs, merged work that waits for a deploy, the limit of agents reached or passed, a full gate that was stopped, and work on your credit that stopped by itself, with the reason. The expected finish of everything together is gone, also from `GET /api/schedule`.
- **A running task has one bar.** The filled part is its progress and a white mark shows where the time stands. The last column says how much time is left, such as "15 min left", or "6 min late" in amber, with the elapsed and the usual time under it.
- **A task that does not run says in a word what it waits for**, with no bar and no percentage: a review, a fix, you, its gate, the merge, the deploy, and for a task on your Console credit also the service or its turn. New among them is **Ready for release**: the work and its review are good, and only the merge, the full gate or the deploy is left. It shows after a good review, or for a task recorded as finished whose work has not been released yet; hover over the row to see which.
- **A task on your Console credit has an estimate of its time**, from at least 3 earlier runs on the credit, marked ≈. A time in the task's description, such as `[~30m]`, wins. Without enough runs the page says "no estimate yet".

### A lost connection no longer fails a task on your credit

- **A lost connection or an overloaded service no longer fails a task on Console credit.** The work waits, tries again by itself after growing pauses, and goes on from what the task had changed. Before every start the monitor looks whether there is a connection at all, so an ordinary outage starts no run and costs nothing. Nothing is spent in a pause, a lost connection counts as one whole answer unless it is certain that no request got there, the limit holds, no new yes is asked for, and the page and `monitor_status` say so.
- The details of a task on Console credit say why it ended with an error: the status and what Claude said, short and without the key. A request that a safety check refused has its own words.

### The limit of agents is held

- The number of agents at once that you set on the page is now enforced: an agent the main session starts over it is refused (with parallel work turned off the limit is 1), and Claude is told who works and what to do. In doubt nothing is refused, and as long as you never set parallel work or the number, there is no limit. If you turned parallel work off before this update with the number at 2, turn it on and off once more, so that the limit of 1 holds.

### Other changes

- **Your changes of the work on Console credit reach Claude's session.** Turning it on or off, another limit, where work goes, how many at once, and a key added or removed each print a line, like the other settings of the page, so Claude looks at once at what now fits. Only the server writes these lines, once your yes went through; they never hold any part of the key.
- **A `deploy.backupPattern` without `{stamp}` in `monitor.json` is now a config error**, also one that is not a text: nothing runs until you correct it or remove the key. Before, the stamp or the need for a backup was lost without a word. An empty one still means no backup.
- The suggestions panel shows every draft of the project's backlog, also one without the `suggestion` label, and the coordinator now knows when and how to write an idea.
- A `language` in `monitor.json` that AgentDesk does not have is now said by `init`, `start` and `status`; the page stays in English, as before.
- A `true` or `false` written in quotes in `monitor.json` still has no effect, and `init`, `start` and `status` now say so and name the default that is used.
- **Help** stands beside **Report a problem** at the foot of the gear's menu and opens the window on how to use the page. The window now also names questions and tasks that need a decision.
- The list of commands (`help`) names every option of `init`, `feed`, `agent` and `janitor`.
- The coordinator's skill says that evaluations, comparisons and small pictures are an agent's work too.

### Fixed

- A failed full gate stays an alert for as long as the main branch stands at that commit; before, the alert went after a day.
- A step handed over with **Coordinator does it** comes back with the coordinator's message when the click is closed as rejected, and is closed for good when it is done; a Defer or Restore made while no watcher ran is now printed by the next one; and a click nobody picked up is listed as stale too.
- **The janitor and your emulators and simulators.** It closes one only when the project lists its kind in `janitor.unscopedKinds`; before, an Android emulator started from the project's folder could be closed without that. One that a working agent's task uses stays open however long it runs, and so does one without a task while any gate runs. When the agent of its task did not finish, the janitor asks.
- A `full` gate lane in `monitor.json` that gives only its time or its description keeps the built-in command; before, it was refused.
- **The label `needs-decision` now holds a task that has begun, too.** Its next fix, review or merge, and the review of a result from your credit, wait until the label is taken off, and the task is listed as waiting on you. A task on your credit waits the same way before its review or fix there, and goes on by itself once the label is off. Before, only the start waited. Your click on Start frees the build alone, and merged work still gets its gate and its deploy.
- Two `start` at the same moment no longer begin two janitors. When a start cannot tell whether another one is at it, it still succeeds and says that the janitor was not started.
- The reference, the guide, the janitor page and the coordinator skill now agree with the code where they did not (gates, the janitor, Ready now, settings).
- **Later** on a suggestion, and back, is now applied and answered at once by the monitor; one that cannot be recorded changes nothing. Any other click on a suggestion is listed as waiting for the coordinator until the coordinator closes it.
- The coordinator now has a rule for what to do when you press **Cancel** on a task or **Dismiss** on a suggestion.
- A gate refuses an `AGENTDESK_GATE_LOAD_MAX`, `_WAIT_S` or `_POLL_S` that is not a number of 0 or more, instead of using the default without a word; and `init`, `start` and `status` name `requiresScript` and `planCommand` when they stand in the `full` lane, where they have no effect.
- `usage` says why `usage.pricesFile` could not be read, your own `pricing` now also wins over the file for the dated ids of a model, and the note under the costs names the prices that were used.
- A monitor you stopped no longer asks Claude for a button watcher.
- A background job that still gives signs of life is no longer closed 12 hours after its start, one that was closed for silence still takes its result, and the time the machine slept does not count as an agent's silence.
- After a project folder was moved or renamed while its monitor ran, `start` and `stop` work again; they end only a process proven to be this project's.
- `init` refuses an option it does not know (exit 2), as the reference says, instead of ignoring it: `--lang ar` no longer sets up an English project.
- `init` and the monitor find a Backlog.md folder of another name (`.backlog`, or the one in `backlog.config.yml`) when `backlogDir` is not set, and an entry of your own in `.claude/launch.json` is never replaced.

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
