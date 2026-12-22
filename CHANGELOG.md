# Changelog

All notable changes. Versions follow [semantic versioning](https://semver.org); while the version is below 1.0 a minor release may change behaviour.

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
