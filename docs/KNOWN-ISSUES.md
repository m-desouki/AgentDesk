# Known issues

Problems met in real use, with what was done about each.
Status is **fixed** or **open**. Newest findings go at the end.

Picking up a fix:

- `plugin/monitor/index.html` is read on every request and the open page reloads itself: no restart.
- `plugin/monitor/server.js` and what it requires are loaded once: the server has to be restarted (`/agentdesk:stop`, then `/agentdesk:start`). Open pages reconnect by themselves.
- Scripts run per call (`card`, `feed`, `watch`, `gate`, `janitor`) use the new code the next time they run. The janitor watcher is long-lived and restarts with `stop`/`start`.
- The MCP tools, hooks, commands and the skill run from the copy Claude Code installed (`~/.claude/plugins/cache/…`), not from this repo: update the plugin there and start a new session.

## 1. Requests the coordinator had picked kept showing as waiting on the owner

**Status: fixed**.

A click the coordinator had already picked up stayed in "Waiting on you" and in `monitor_status` as open, sometimes for days after its work had shipped.

- `monitor_status` and `agentdesk status` list a request picked more than `requests.staleAfterHours` (default 6) ago under `staleRequests`, apart from `openRequests`, with its age and a "check before reporting" hint.
- A request left pending or picked past that age no longer blocks its card; a new click closes the old one as `superseded`.
- A card whose latest request is picked leaves "Waiting on you", the hand badge and the KPI, and is listed under a collapsed "In progress" group.
- A card whose request was picked longer ago than the stale age counts as waiting again, tagged "Old, check it", so forgotten work cannot hide in "In progress".

Still the coordinator's job: close every request as `done` or `rejected` when its work ships.

## 2. A decision answered in chat stayed on the page

**Status: fixed** (server restart needed).

What happened: the close command (`backlog decision edit decision-N -s accepted`) was chained after a step that failed, so it never ran. That part was operator error; the skill now says to run the close as a command of its own.

What the investigation found in the plugin:

- No general lag. The server watches the backlog folder and rebuilds 300 ms after a change; the page asks every 5 seconds (every second while a note sent in the last 2 minutes, or a click sent or changed in the last 2 minutes, waits on the coordinator; a click picked up later starts a new 2 minutes). Measured on a test instance: a status edit reaches `/api/state` in about 0.4 seconds, so the page shows it within about 5 seconds. If a file-watch event is lost, a full refresh runs every 30 seconds.
- A real hole in the file cache: a backlog file was re-read only when its mtime or size changed. "proposed" and "accepted" have the same length, so an edit that also kept the mtime (a coarse clock, a restored timestamp) was never seen, not even by the 30-second refresh. The cache now also compares the change time and the inode.
- A real hole in the rule: the backlog CLI accepts any text as a status, and only exactly `accepted`, `rejected` or `superseded` counted as closed. "Accepted in chat" or "done" left the card open. A status that starts with a closing word (accepted, approved, rejected, declined, superseded, done, closed, resolved, answered, cancelled, withdrawn) now closes it. The page no longer has its own copy of the rule; it uses `decision.open` from the server.

## 3. A suggestion stayed on the 💡 list while its work was already running

**Status: fixed** (server restart for the safety net; plugin update for the MCP tool).

The coordinator had to remember to archive the draft by hand after creating a task for it.

- One step to start work from a suggestion: `agentdesk card suggestion-start '{"id":"DRAFT-n"}'`, or the MCP tool `monitor_suggestion_start`. It runs `backlog draft promote`, so the draft becomes the task and is gone from the list, and it returns the new `TASK-n`. An optional `title` is checked against the draft first, because draft ids are reused.
- Safety net for a task created by hand: the server hides a suggestion when a live task has exactly its title and was created at or after the draft. An older task with the same title does not hide it, and a cancelled (archived) task brings it back. The draft file is still there in that case: archive it with `backlog draft archive DRAFT-n`.

Not covered: a task created by hand under a different title. Use `suggestion-start`.

## 4. The "Suggestions" count badge was unclear

**Status: fixed** (before this list was started).

The bulb's count looked like the amber "Waiting on you" badge. The tooltip now says "Suggestions: N". The count is the suggestions that are not deferred (and, since the fix for issue 3, not already started).

## 5. The button watcher ends after 5 minutes under the Monitor tool

**Status: the 5 minutes is the host tool's limit (documented); one crash in the watcher itself fixed**.

`agentdesk watch` has no time limit and no idle exit: it polls `requests.jsonl` every 2 seconds for as long as it is left running. Claude Code's Monitor tool kills its command after `timeout_ms`, which is 5 minutes when not set and 30 minutes at most. The plugin cannot extend that.

- Do not run the watcher under the Monitor tool. Run `agentdesk watch --once` as a background Bash command (below).
- Nothing is lost between two watchers: a new watcher prints every request still pending as `OPEN`.
- Fixed in the watcher: an error thrown while reading `requests.jsonl` was uncaught and ended the process. It is now a failed look, tried again 2 seconds later.

**Built:** `agentdesk watch --once`. It waits until at least one request is pending (counting the ones already pending at start), prints them in the same line format, and exits 0. Clicks within 3 seconds of the first one go into the same batch; UNVERIFIED lines are printed but never end the wait. It is run with Bash `run_in_background`, which has no 30-minute cap, and its exit is one notification per batch. The coordinator picks each request and runs it again. While it waits it writes the same heartbeat as the streaming watcher, so the session guard counts it as alive; after it exits the heartbeat is removed, so a watcher that was not run again is reported. The streaming mode is unchanged.

## 6. An agent's cleanup killed a running gate's Chrome

**Status: fixed** (plugin update and a new session or `/reload-plugins`: hooks run from the installed copy).

The janitor marks a running gate's Chrome as PROTECTED, but a subagent that "cleaned up leftover headless Chrome" by name bypassed the janitor and killed it; the gate failed on a 400s timeout. The workaround was a line in every brief: close only what you started, never kill other Chrome or node.

- A `PreToolUse` hook on Bash (`plugin/hooks/guard-kill.js`, rules in `plugin/monitor/lib/kill-guard.js`). It acts only while a gate of this project is running (a live id lock in `<state>/locks`).
- Refused, with a message telling the agent to close only what it started: `pkill` / `killall` (or `pgrep` / `pidof` / `ps | grep` feeding a `kill`) by a generic Chrome or node name, or by any pattern that matches a process in the gate's tree right now; `kill` of a pid or process group in the gate's tree, or of what started the gate; `kill -1`; SIGKILL of the gate's own verify.js in any form (`kill -9`, its group, `pkill -9 -f verify.js`, a `pgrep` feeding `kill -9`); any kill by port (`lsof -ti:PORT | xargs kill`, `fuser -k`), because the guard cannot see whose port it is.
- Not refused: a pid outside the gate's tree, a pid the guard cannot read (`kill $PID`, `kill %1`), a specific pattern that matches nothing of the gate, the gate's own `verify.js` pid (stopping the gate on purpose), text that only mentions a kill, and everything when no gate runs.
- `gate.killGuard` in the project config: `block` (default), `warn`, `off`. Refusals are logged in `<state>/logs/kill-guard.log`.
- The skill and the README say briefs no longer need the manual line; keeping it does no harm.

Not covered: a kill inside a script file the agent runs (the hook reads the command text only) and tools other than Bash. Not built: `agentdesk janitor --close-mine <pid>`; an agent kills the pid it started directly.

## 7. Gate time estimate drifts as the project's test suite grows

**Status: fixed** (server restart for the page's estimate; the gate itself uses it from its next run).

One project's full lane grew from ~360s to ~450s after its browser tests were serialised; `usualSeconds` in the project's `.claude/monitor.json` stayed at 360, so the time bar of a running gate was wrong. It was set to 460 by hand.

Why the page did not follow by itself: it already took a median of recent passes, but from `checks.json`, which keeps one record per gate id. The full lane runs under one id (`MAIN`), so it had at most one sample, and none while `MAIN` was running or after a pass served from the cache; then the config number was used.

- `verify.js` records every pass that really ran in `<state>/gate-runs.json` (per lane, the last 20: seconds, time, id, commit) and prints what it expects when it starts.
- `plugin/monitor/lib/gate-estimate.js`: the median of the lane's last 5 passed runs; with fewer than 3, the configured `usualSeconds`. Records in `checks.json` still count, once each. Failed runs, cached passes and a task gate that fell back to the full lane never count.
- The page's time bar uses it and says where the number comes from: "(last 5 runs)" or "(from the config)".

`usualSeconds` is now only the starting value. On an existing project the full lane switches from the config to the median after its third recorded `MAIN` pass.

## 8. A decision the owner answered with a button stayed open (many times)

**Status: fixed** (server restart for the click and the page; plugin update for `monitor_request_close`).

The owner clicked "Approve" on a decision. The watcher printed the click, the coordinator did the work and closed the request as `done`, and the card stayed `proposed`: the "Waiting on you" panel kept showing it until someone ran `backlog decision edit decision-N -s accepted` by hand.

Root cause: nothing in the plugin ever wrote the decision. A `decide` click only appended a request to `requests.jsonl`; setting the decision's status was a manual step left to the coordinator ("apply the decision"), separate from closing the request, and `monitor_request_close` did not look at the decision at all. Every time that step was forgotten, or skipped because the answer was handled inside other work, the card stayed open. `to_decision` had the same gap (the `needs-decision` label was the coordinator's to add). `defer_decision` did not: the server applies it itself.

- The click settles the card. On `decide` the server runs `backlog decision edit <id> -s <choice>` (with the option taken: `accepted: Blue`; Backlog.md 2 refuses that status, so there it is `-s accepted --decision=Blue`) before it answers the click, so the decision is closed in the very next page state; on `to_decision` it runs `backlog task edit <id> --add-label needs-decision`. The request is still written as `pending` and printed by the watcher: the coordinator acts on the answer as before.
- Safety net in the server, for a backlog CLI that is missing or fails: a decision whose latest `decide` request is `done`, or still open and fresh, is listed as closed whatever its file says (with `answer: <choice>` in the state), and the write is tried again on later state builds (up to 5 times, a minute apart; again after a restart). A request closed as `done` therefore can never leave its decision on the open list.
- Safety net in `card request-close` / `monitor_request_close`: closing a `decide` request as `done` sets a decision that is still open to the choice. If the backlog CLI refuses, the command fails and names the command to run. A decision already closed in other words ("accepted in chat") is left alone.
- A second click on a card whose first click is still being handled answers "already pending", as before.

Not an answer: a request the coordinator closed as `rejected`, one replaced by a newer click, and one left unanswered past `requests.staleAfterHours` whose backlog write also never worked (the card shows again, as in issue 1). After a `rejected` close the decision's file keeps the status the click gave it; reopen it with `backlog decision edit <id> -s proposed`. Setting an answered decision back to `proposed` brings its card back, also after a restart: `applied-decisions.json` in the state folder keeps, per decision, the click that reached its file, so an open file after that click is a reopening, and one whose click is not there is a lost write that is applied again. A replay instance (`MONITOR_STATE_DIR` / `MONITOR_REPLAY`) never writes to the backlog.

## 9. A decision with several options showed only "Approve" / "Reject" in "Waiting on you"

**Status: fixed** (server restart: the state gains `decision.options`; the page reloads by itself).

The owner could not find a decision. It ("which one first?") had a summary, 4 options and a recommendation in `details.json`, and its row in the "Waiting on you" panel showed the title with "Approve" / "Reject" / "Defer". "Approve" on a which-one question says nothing, and nothing on the row said that the options exist.

Not a regression from the earlier fixes: the row has drawn the plain pair since it was written; only the drawer knew about options. Two causes:

- The row never looked at the options. `/api/state` did not carry them (they came only with `/api/item/<id>`, which the drawer fetches), so the row could not draw them.
- Opening the details was a click on the row with no visible hint, and that click could be lost. The panel's rows were written again with `innerHTML` on every new state (every 5 seconds while agents work). A press that began on the old row and ended on the new one is a click on neither, so the drawer did not open. Reproduced in headless Chrome: mouse down on the title, one redraw, mouse up, no drawer. A click with no redraw in between always worked, at 1440 and at 390.

What changed:

- `/api/state` lists a decision's option labels (`options`: trimmed, once each; a label that is empty or longer than a note, 300 chars, is left out). A decision without options keeps its old shape.
- A decision with 2 or more options gets one button per option, in the row (a wrapping line under the title) and in the drawer, drawn by one function (`decisionButtons`). The click is the same `decide` request as before: `choice` `accepted` (or `rejected` for an option that itself means no), and the option's label in `note`. No schema change: `note` was already allowed on `decide`. An "All" button, which sends one note that lists the options, is there only when the coordinator set `combinable` on the card; the server refuses such a note on any other card. The server settles the decision as in issue 8, and the watcher prints the label: `NEW <id> decide decision-12 accepted "Option two"`.
- "Reject" and "Defer" stay next to the options, in the row and in the drawer (the drawer had dropped both when options were shown). A decision with no options, or one, keeps "Approve" / "Reject".
- The row has a "Details and recommendation" button that opens the drawer (also by keyboard); a click on the row still does.
- The rows of "Waiting on you" are written only when their HTML changed, so a press that spans a state refresh is still a click.
- After an answer, the drawer shows "You picked: <the option>" next to the request's status.

Not changed: the option buttons all look the same; the recommended one is not marked, because the recommendation is free text and is not tied to a label. An option is matched to "no" by its first word (`REJECT_OPTION` in the page), as the drawer already did.

## 10. An agent continued with SendMessage stayed "done" while it was working again

**Status: fixed** (plugin update and a new session or `/reload-plugins`: hooks run from the installed copy).

The coordinator continued a finished background agent with the SendMessage tool, several times. The harness resumes the same agent (same agent id), and the monitor kept showing its row as done until someone ran `agentdesk agent <id> executor working …` by hand.

What the harness sends on a resume:

- `PostToolUse` for the `SendMessage` tool. Its answer is one of two: "Message queued for delivery…" when the agent is still running, or "Resuming agent" with `resumedAgentId` (and `revivedAgentId`) when it had finished. Seen in the session's transcript for every resume.
- `SubagentStart` again, with the agent id and type of the first run. Seen in the state: a launch the permission classifier had refused at 12:49:49 (it never became an agent) was found claimed, without a PostToolUse confirmation, by an agent that had been running since 11:53 and was resumed at 12:50:41. Only a `SubagentStart` claims a launch that way.
- `SubagentStop` when the resumed run ends, as for a first run. Not checked against a recorded payload: the recorder keeps none.

Root cause, two parts:

- Nothing listened to `SendMessage`: the hooks matched only `Agent|Task`.
- The recorder took the second `SubagentStart` for a duplicate: a row for that agent id existed, so it returned. The `SubagentStop` that followed was dropped too, because a row that is not working is never finished again. Before returning, that start had already claimed the oldest waiting launch of the session, so the next new agent could start with no description or with another launch's (until its `PostToolUse` corrected it).

What changed (`plugin/hooks/record-agent.js`, `plugin/hooks/hooks.json`):

- The `PostToolUse` matcher is `Agent|Task|SendMessage`. An answer that names a `resumedAgentId` puts that agent's row back to working. A "queued" answer, or an agent the monitor has no row for, changes nothing.
- A `SubagentStart` for an agent id that already has a row is a resume: the same row goes back to working, and no launch is claimed.
- Either signal alone is enough, and both together count once (a row that is already working is left alone).
- The row keeps its id, task, role, model and note. `startedAt` moves to the resume, as when `agentdesk agent` restarts an id; `endedAt` of the earlier run is cleared; `resumedAt` and a `resumes` count are added. No second row.
- Since then: a message that gives the agent another task starts a row of its own for the new run, and the finished row stays with its task ([hooks](GUIDE.md#9-hooks-what-fires-when)).
- The next `SubagentStop` marks it done.
- A row the coordinator had closed by hand (`failed`, `stopped`) also goes back to working: the agent is running, whatever the old verdict said.

Not changed: a launch refused by the permission classifier stays in `hook-launches.json` for 24 hours (no `PostToolUseFailure` comes for it), and the next new agent of the session can claim it until its own `PostToolUse` corrects the row.

## 11. Faults on Linux

**Status: fixed** (restart the server and the janitor), with the limits below.

Tried on Linux: the full test suite in a Debian 12 container (Node 22, procps 4.0), where each fault was also reproduced, and monitors in daily use on an Ubuntu 24.04 server with 0.2.51. Not tried: `systemd-inhibit`, a machine that reaches its inotify limit, a Linux desktop, other distributions.

- `ps` prints `develop+` for a user name longer than 8 characters, so the janitor took the user's own processes for another user's and closed nothing. It compares the numeric uid with its own.
- An orphan does not always go to process 1. `systemd --user` and `tini` take it, and it was kept as "has a live parent".
- Only `bash`, `bash -l` and `bash -i` were known as a terminal, so a server typed in the terminal of VS Code (`bash --init-file …`) could be closed.
- A pid means nothing in another container or in a sandbox started with its own pid namespace. The writer of a lock looked dead there and its lock was taken while it was writing. A lock now carries the process space of its writer; one from elsewhere is given up by age only: 2 minutes for a state file, 3 hours for a gate.
- `stop` without `ps` said that nothing was stopped and exited 0; `restart` then found the old server and called it ready.
- Node's recursive `fs.watch` on Linux watches files, not names. A file replaced by rename was seen once and then never again, until the 30-second refresh. The server watches the folders now (`lib/watch-tree.js`).

Still open:

- A janitor started in another container counts as running while its log moves (15 minutes at most after it ended); until then `start` does not start a second one.
- In a container with its own network, `start` cannot see a server that another container runs for the same folder, and starts one of its own.
- A lock left on Linux by version 0.2.51 or older does not say where it was written, so it is given up by age as well.

## 12. A decision id used again at once can take the old answer

**Status: open**.

Backlog.md gives the id of a deleted decision to the next one. An old click no longer answers the new decision: a click made before the decision's own date does not count. That date is written to the minute, so when the old decision is clicked, deleted and replaced within one minute, the new one can still take the old answer. The same holds for a whole day when the date was written by hand without a time.

If it happens, set the status back: `backlog decision edit decision-N -s proposed`.

## 13. A decision that only mentions a task can hide its start card

**Status: fixed for cards that say what they are about**.

A task labelled `needs-decision` has no start card while a decision card asks about it, so one question never has two cards. The monitor cannot tell from a title whether a task is the question or only mentioned in it. The card can say it: `task` on `monitor_decision_create` or `card decision` takes `TASK-n`, several with commas, or `none`. Without it, every task the title names counts, as before. To put it right on an open card: `card details` with `"task"` (and the `summary` and `options` again).

## 14. What the page can get wrong about an agent's end

**Status: known limits.**

- An agent killed inside a tool call while its session goes on, and never named in a list of what runs, leaves the live lists after 45 minutes and is closed as stopped after 12 hours.
- A launch that was refused can give its task to the next agent of the same type, and one that names no type to an agent of any type, until that agent reports progress or its call answers. When neither ever happens, the row keeps the wrong task. An interrupt before that can also close such an agent's row, until its next event.
- When one message brings the reports of two agents and a job's result between them, the result is not taken from the message, because it cannot be told from one that a report quotes. The job is then closed as "its result did not arrive".
- Two agents of one type that start together in the foreground have no title or task until one of them ends or reports progress (in auto mode: until one ends): the start does not say which launch it belongs to.
- In auto mode the plugin leaves an Agent call as Claude wrote it, with one exception: a prompt that already holds the row key of another agent, in a copied brief, gets a key of its own. Claude Code can refuse that call once ("a hook changed this call's input after auto mode reviewed it"), and Claude then sends it again. A brief without the `AgentDesk row key:` line avoids it.
- When the window is closed, an agent's end time is its last sign of life, not the moment it was cut off.
- An agent whose launch is not certain is not closed at the end of a turn while another agent runs: it may be that agent's helper.
- A gate or a deploy an agent started, whose process the monitor cannot see and whose end nobody reports, is closed after 12 hours. So is the row of any background job that still runs 12 hours after its start.

## 15. Tokens that are not counted

**Status: known limits.**

- Claude Code before 2.1.287 (2.1.286 in the desktop app) does not report the tokens of an answer to a plugin. Nothing new is counted there; the page and `agentdesk usage` say so. Where counts arrive from such a version all the same (seen with 2.1.286 in the terminal), they are counted and the line is not shown.
- The counting was tried in the terminal and with `claude -p`, not yet in the desktop app or the VS Code extension.
- The summary of a compaction, sessions in which Claude Code runs no plugin module, and the last answers of a session that was killed are not counted ([what is not counted](USAGE.md#what-is-not-counted)).
- At the update from 1.1.0 or earlier: the answers between the old server's last read and the moment a session loads the new version are missed. Type `/reload-plugins` in open sessions, or restart them, soon after the update.

## 16. When a task merged by hand is shown wrong

**Status: known limits.**

A merge whose message names no task counts for the task's branch when it brought in the branch's last commit. An open task is then still called merged in these cases, because git holds nothing that tells them apart:

- The first part was merged, and nothing of the second part is committed on the branch yet.
- Newer work for the task is committed on another branch.
- The merge was reverted with a message of its own, without git's line "This reverts commit …".

The other way round, a true merge is not shown when the commits were made elsewhere and the task's branch was only created on the last of them, or moved there (`git branch task-12` after committing on `main`, `git branch -f`, `git reset`). Nor is work that was reverted and came back in another way than by reverting the revert, such as a cherry-pick onto `main`: the reverted merge stays "not merged", also when the task names it. If the work came back with a new merge commit, name that one as below. Of one commit message, only the first 100 "This reverts commit" lines are read. A branch of the same name fetched from a remote counts, and so does one whose reflog is missing, expired or switched off: then a new branch without commits can still be called merged.

To say it yourself, write `Commit: <hash>` in the task's notes ([how a merge is matched](GUIDE.md#4-the-life-of-a-task)).
