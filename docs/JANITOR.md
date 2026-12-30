# Service janitor

[Arabic](ar/JANITOR.md) · [README](../README.md) · [Guide](GUIDE.md)

> `monitor/…` below is `plugin/monitor/…` in this repository, `state/` is the project's `stateDir`, and `agentdesk <command>` is the [shell function from the guide](GUIDE.md#step-3-optional-the-command-in-your-own-terminal). Ports, the main checkout, the main branch, the worktrees folder, the permanent worktrees and the script names it recognises come from the project's `.claude/monitor.json`. Examples use sample values (monitor on 6400, a backlog board on 6420, `scripts/qa-fixture-server.js`).
>
> Scope: the janitor only acts on processes that started inside the project root and on the worktrees git lists for the project's repository, wherever they live (not the main checkout). A headless Chrome on a temp profile, an emulator or a simulator is closed only with proof that this project started it, and the last two only when the project also lists their kind (see "Proof of origin"). Running gates of the project are read from the process list and `checks.json` (a gate that waits for the machine lock has no `startedAt` yet and counts from its `queuedAt`).


Finds services we started and closes the ones whose work is finished, so leftovers (a booted iOS Simulator, a QA fixture server, headless Chrome...) stop eating CPU and timing out gates.

## In short

- **When it runs:** the watcher that `agentdesk start` starts runs a full round at once and then every 5 minutes, until `agentdesk stop`. A gate runs it before the tests, for dev servers, fixture servers and headless browsers only. The monitor server also runs a full round of its own when an agent's row ends and every 10 minutes (off with `janitor.auto: false`).
- **A gate killed outright** (`kill -9` of its process): its test processes are closed, its locks are freed, the run is recorded as interrupted and the updates say so. Proof is what that gate recorded (the pids and start times of the gate and of its test group), never a name. The watcher looks every 30 seconds. Not on Windows.
- **What it closes:** `next dev`, `next build` and `next start`, the test fixture server, headless Chrome, orphaned `node --test` runs and the search tests' Meilisearch, once they are older than 10 minutes and no gate or working agent uses them. Emulators and simulators only when the project lists them in `janitor.unscopedKinds`.
- **What it removes:** merged, clean worktrees that were idle for 2 hours, with their branch; links in the worktrees folder that point nowhere; git's records of worktrees whose folder is gone.
- **What it never touches:** other projects, other users' processes, your real browser, the monitor, protected ports, running gates, unmerged or uncommitted work. Without `lsof` it closes no process at all.
- **When it waits:** while an agent of a session [bound to another project's monitor](GUIDE.md#one-session-for-another-projects-monitor) works, or that monitor cannot be read, it closes nothing and removes no worktree in the folder that session is open in. The verdict is `KEEP`, with the reason. A row that stays `working` there after its agent has died holds the janitor of this folder back in the same way, for up to 7 days: mark it `stopped` on that monitor (`agentdesk agent <id> <role> stopped`, or ask Claude) to end that sooner. An agent row without news for 7 days no longer counts, nor does an unreadable monitor 7 days after the binding once the session has ended.
- **What it asks about:** a service you started from a terminal, one whose agent did not finish, a dev server in the main checkout whose starter is gone. These are printed as `ASK` for the coordinator, never closed. A worktree that cannot be removed safely and was idle for 24 hours also gets one line on the page (not a locked one, one git cannot read, or one whose credit run has not ended).
- **Preview:** `agentdesk janitor` lists what it would do and touches nothing.
- **Log:** `state/janitor.jsonl` has a line for what a round closed and one for what it removed, with the reason, and the updates on the page say it too. The watcher's own output is in `state/logs/janitor-watch.log`.

### Turning it off

In `.claude/monitor.json`:

```json
{ "janitor": { "enabled": false } }
```

Then run `/agentdesk:start` (or `agentdesk start`): it stops the watcher that still runs, and the page stays up. From then on nothing is closed or removed: there is no watcher, a gate skips its cleanup, and `janitor --apply` answers `off`. The dry run and `--claim` still work, and `status` shows `janitor:  off`. A leftover dev server can then make a gate fail. To turn it on again, set `true` or remove the key, and run `start`.

## Commands

```
agentdesk janitor            # dry run: prints a table, touches nothing
agentdesk janitor --apply    # closes leftovers, posts to the feed, appends to state/janitor.jsonl
agentdesk janitor --watch    # --apply every 5 minutes (run it in the background)
agentdesk janitor --apply --kinds=next-dev,fixture,chrome   # only these kinds (what verify.js runs before a gate)
agentdesk janitor --claim <pid|simulator udid> [--note "who"]   # record that this project started it
agentdesk janitor --unclaim <pid|udid>
```

Kinds for `--kinds`: `sim`, `emulator`, `fixture`, `chrome`, `next-dev`, `next-build`, `next-start`, `node-test`, `meili`. Any other word is a usage error (exit 2). The server also runs `janitor.js --apply --report`, which adds a last line for the server: how the round ended and which rows wait on a decision (`ASK`). It is internal.

Inside a git worktree, `--apply` and `--watch` refuse without `--from-worktree`.

It needs `ps` and `lsof`. In a session where the command sandbox blocks them, Claude is told to run it outside the sandbox and to say which command and why. [You are not always the one who approves](GUIDE.md#the-command-sandbox).

## What it looks at (read-only inventory)
`ps`, `lsof` (cwd and listening ports), `xcrun simctl list devices booted`, `adb devices`:
booted iOS simulators, Android emulator (qemu / emulator), `scripts/qa-fixture-server.js`, headless Chrome with a temp-dir `--user-data-dir` (also playwright-core launches: `--remote-debugging-pipe` or a `playwright_chromiumdev_profile` temp profile, headed or not), `next dev` (also the project's own `node scripts/start-next.js --dev`, and the `next-server` child), `next build` / `next start`, the Meilisearch the search tests start (loopback address, index in a temp dir), `node --test`, and `verify.js` gates (only to protect them).

A process is classified by its executable and script, never by a word in its arguments: an agent prompt, a `grep`, or a shell wrapper (`zsh -c source … eval '…'`) that mentions `node --test` or `qa-fixture-server.js` is not a service. Only `sh -c <one direct command>` counts as the command it runs.
Each row shows pid, ppid, age, CPU%, command and the TASK (from the worktree in its cwd, or inherited from the nearest ancestor that has one).

## Proof of origin (headless Chrome, emulators, simulators)
These cannot always be tied to a folder: a browser's driver script exits, a simulator has no parent at all. Age alone would close other projects' browsers or your own simulator, so the janitor needs proof:
- a live ancestor (or its own cwd / command line) inside the project root. For an emulator or a simulator this counts only when its kind is listed, see below; or
- an entry in `state/janitor-claims.json`: `{ pid, start time }` for a process, `{ udid, boot time }` for a simulator. A pid counts only together with its start time, so a reused pid proves nothing.

The registry is filled three ways: every `--apply` round and, in `--watch`, a light pass every 30 seconds record the browsers and emulators that have a live ancestor in the project right now; a running gate (`verify.js`) records the ones in its own process tree every 10 seconds; and `--claim <pid|udid>` records one by hand. A simulator claim made before booting covers the next boot; once seen booted it is pinned to that boot, so a simulator the owner boots later is not ours. A claim on a simulator ends after 7 days.

The registry only counts for kinds the project lists in `janitor.unscopedKinds`. For a listed kind without proof the verdict is UNSURE.

An emulator or a simulator of a kind that is not listed (`emulator`, `sim`) is never closed, wherever it was started and whoever claimed it: an emulator is PROTECTED, and simulators are not even looked at. Headless Chrome that is not listed is still judged when a live ancestor ties it to the project, and is PROTECTED otherwise.

What `--claim` does for a kind that is not listed: for a pid it is refused with an error that names `janitor.unscopedKinds`. For a simulator's udid the claim is written down, but it has no effect until the project lists `sim`.

## Verdicts
- PROTECTED: never touched. The monitor (the project's `port`), the ports in `protectedPorts` (for example a Backlog.md board on 6420), anything listening on those ports, `watch-buttons.js`, the plugin's hooks and MCP server, a `backlog browser`, the janitor and its ancestors, every `verify.js` gate with its whole process tree and its ancestors, processes of another user (compared by numeric user id; an owner that cannot be read counts as another user), anything whose cwd/command is outside this project, and any real browser (Chrome without `--headless`, or a profile outside a temp dir, Firefox, other apps), and every emulator whose kind is not listed in `janitor.unscopedKinds`.
- Without `lsof` the folder and the ports of a process are unknown: no service is closed, and the first line of the output says so. Worktrees are still looked at.
- UNSURE: a headless Chrome, emulator or simulator of a listed kind with no proof of origin. Printed as `UNSURE <pid|udid>` and never closed: it may be another project's or the owner's. If it is this project's, claim it.
- Started from a terminal: a service whose owner (see below) is a shell at a prompt (no script and no `-c`, whatever its other options) or a multiplexer (tmux, screen) was typed by a person. Where the rules would say CLOSE it is ASK instead, in the main checkout and in a worktree alike.
- `next dev` in the main checkout depends on `janitor.mainCheckoutGateOnly`.
  - `false` (default): the main checkout is where people work. A dev server there is KEEP while whatever started it is alive (an IDE, a preview), and ASK once that is gone and it is older than 10 minutes. Never CLOSE.
  - `true`: only gates run one there, so it is CLOSE whatever its age (a gate's own servers are PROTECTED as part of its process tree). Only one that started after a running MAIN gate did is KEPT, and one typed in a terminal is ASK.
  A `next dev` in a worktree follows the normal rules below. A command line that merely mentions "next dev" (an agent prompt) is not matched: the launcher must be node/next/npm/sh.
- KEEP: younger than 10 minutes; a gate is running for its TASK; its TASK has a fresh `working` agent (updated in the last 6 hours), which holds for an emulator or simulator of that TASK too, however long it has been up; an emulator or simulator without a TASK id while any gate runs, since the gate may be using it; a `node --test` that still has a live owner (see below); a task-less headless Chrome whose driver process is still alive, for up to 30 minutes; a simulator/emulator up less than 30 minutes while a working agent's note mentions a simulator or emulator (in English or Arabic).
- ASK: the TASK has an agent entry that is not `done` and not freshly working (`failed`, `stopped`, or `working` but silent for 6+ hours; a row nobody touched for 7 days no longer counts), or a simulator/emulator is mentioned by such an agent, or is older than 30 minutes while a working agent mentions it. Printed as `ASK <pid> <TASK>` and never killed. The coordinator decides.
- CLOSE: everything else older than 10 minutes that is provably this project's. Since 0.2.1 a service with no TASK id is ASK instead while any agent is working (it may be theirs, say a `next dev` on a `fix/…` branch). An emulator or simulator of a listed kind that nothing above spares follows the same rules: ASK when the agent of its TASK did not finish, ASK without a TASK id while any agent is working, else it is a leftover and is closed.

Owner: the nearest ancestor that is not plumbing (npm, `sh -c`, `scripts/test-lane.js`, a test runner or another service). No owner means the chain reaches process 1 (launchd, init), so whatever started the tree is gone. On Linux an orphan can also be taken by `systemd --user`, or by `tini` / `docker-init`; those count as no owner (for tini: only a child that started later than tini itself). A job you run as a `systemd --user` unit therefore looks like an orphan too, as a launchd job does on macOS. That is how a test tree whose `verify.js` was killed is found: npm and sh are still above `node --test`, but nobody owns them. Such a tree is closed once it is older than 10 minutes and no gate or working agent covers its TASK.

Left alone on purpose: an orphaned `qa-fixture-server.js` younger than 10 minutes (agents start them detached, so "parent is launchd" does not mean leftover), and playwright "drivers" (playwright-core runs in the test process, there is no separate driver).

## Git worktrees (`worktrees/`)
Every run without `--kinds` also looks at every worktree `git worktree list` gives for the repository, wherever it lives (an old `../<project>-wt/` folder too), except the main checkout and a running merge's temporary one (second table). One directly in `worktrees/` is named by its folder; one elsewhere by its path from the project (`../my-app-wt/task-12`); the rules read the folder name. Rule: `decideWorktree` in `lib/janitor-rules.js`.

Who works comes from `state/agents.json`. Only a missing file means nobody; a file that cannot be read (a syntax error, `EMFILE`, `EIO`, no object in it) stops the round before it closes or removes anything, with the line `agents.json could not be read (…): nothing was closed or removed` and exit status 1.
- REMOVE: the branch is fully merged (`git rev-list --count main..HEAD` is 0), `git status --porcelain` is empty, no ignored file would be lost except dependencies and build output (`janitor.disposableIgnored`; `git worktree remove` deletes ignored files without a word; in the worktree of a run on Console credit every ignored file is worth keeping, dependencies and build output too), it is on a branch, its task is Done in the backlog (its file in `backlog/tasks/` says so, or it is under `backlog/completed/`; a task in progress, or one the backlog does not have, keeps its worktree as KEEP, with no question), its name starts with a TASK id, is `task-<n>` (TASK-n) or `task-<n>-<m>` (TASK-n.m, only when the backlog has that sub-task) as a whole, or is `credit-TASK-<n>-<8 hex digits>` (the worktree of a run on Console credit), no gate runs for that TASK, no agent entry for it is `working` or unfinished, and nothing happened for 2 hours (worktree directory, its git `HEAD`/`index`, last commit, last agent update, last gate). Done with `git worktree remove` and `git branch -d`, never `--force` / `-D`, so git itself refuses anything unsafe. When it refuses the branch, the worktree is removed, the branch stays and the log says so.
- PROTECTED: the worktrees in `permanentWorktrees` (a `deploy` checkout, say), and anything locked with `git worktree lock` (a run on Console credit locks its worktree).
- A credit worktree is also kept while the run's own row in `agents.json` has not ended, and when `agents.json` is missing or cannot be read. In such a worktree git runs without hooks and takes the attributes from the commit, so that nothing the run wrote starts a program; when its `.git` no longer leads into this repository, or git is older than 2.41, the state is not known and the worktree stays (`KEEP`, "git could not read its state").
- KEEP / ASK: unmerged commits, uncommitted or untracked files, ignored files worth keeping (`.env.local`, local reports), a detached HEAD, a name without a TASK id (`task-12-wake` or `task-12b` has none), or an unfinished agent are never removed. An ignored file is not lost when the main checkout has the same bytes at the same path (a link: the same link; for a folder, every file in it; more than 2000 files counts as lost); a card's pictures are saved in both. An unfinished agent is a row that stopped or failed; not a background job (`kind: job`) that ended as `stopped`, which is how a job ends, and not one whose work a later row of the same role on the task finished (`done`). Idle for more than 24 hours they become ASK: one `ASK worktree <name>` line and one feed line (`--kind warn`) naming them. Reported names are remembered in `state/janitor-worktrees.json`, so the 5-minute loop does not repeat them; a name is forgotten when it stops being ASK.
- `git worktree prune` runs first (registered worktrees whose directory is gone). A symlink in `worktrees/` whose target is missing is unlinked (git does not know about those). Both are skipped for a path on a volume that is not mounted (`/Volumes/<name>` missing): that worktree is out of reach, not gone.
- Each removal is appended to `state/janitor.jsonl` (`worktrees` with the removed branch's tip commit) the moment it is done, so a round stopped half-way loses no record; `pruned` and one feed line follow at the end of the round. A round removes at most 25 worktrees and stops removing after 2 minutes of it (time awake); the rest go in later rounds. Command lines written to the log are masked for values that look like secrets. The dry run prints what would happen and touches nothing.

## How it closes things
- Process: SIGTERM, then SIGKILL after 10 seconds if still alive. The pid is re-checked before each signal (same command, and at least as old as it was in the plan, so a recycled pid is never signalled), and the plan is rebuilt right before killing so a gate or agent that started in between saves the service.
- iOS simulator: `xcrun simctl shutdown <udid>`. Android emulator: `adb emu kill` (SIGTERM if it survives).
- `--apply` posts `node monitor/feed.js "🧹 ..."` (in the project language: what was closed and the CPU freed) and appends one JSON line to `state/janitor.jsonl`. Nothing closed means no feed line.

## Runs by the server
With `janitor.auto` (on by default) the server runs `janitor.js --apply` when an agent row ends and every 10 minutes (`lib/janitor-runs.js`). One `--apply` round runs at a time in a project (`state/run/janitor-round.lock`): the server's, the watcher's, a gate's and a hand run wait for each other, and a watcher round that finds it taken is skipped. Each server run ends as one line of `state/janitor.jsonl`, `{ at, run, trigger, reason }`, where `run` is `ok`, `failed` or `refused` (a sandbox, a missing tool, another run at work). `/api/state` says the last one as `janitorRuns`. Each `ASK` row gets a decision card, once for as long as the janitor keeps asking (`state/janitor-cards.json`): a worktree at once, a service only once good runs at least 10 minutes apart ask about it, and every good one between them. The rows that are due in one run share one card that names each with its reason; a single row keeps its own card. Only one janitor card is open at a time: while it is unanswered no other is made, and the rows that came since wait for it to be answered or superseded. A card names at most 20 rows and says how many more wait (the dry run lists them all). A row that already has an open card of the janitor's gets no other one, also when `card.js` made the card and then failed or printed no id: the open decision with the same title is taken as its card. When the janitor stops asking about every row of a card, the card nobody answered is set to `superseded`; while one of them is still asked, it stays. A row whose card id an older janitor never read is matched to its card by title, so that card is superseded too, and a card found again by its title that has no text gets it (`card.js details`). The card says each row's real reason in the project's language: commits not in main, changed files, the ignored files that would be lost, a detached HEAD, no TASK id, the agent that did not finish.

A timer that fires more than its interval (at least a minute) later than planned means the machine slept: that run is skipped, so no run starts in the few seconds a closed Mac wakes now and then; the next tick on time runs, and `/api/state` shows the skip as `janitorRuns.skipped`. A run's limit (5 minutes) and a card's (60 seconds) count the time the machine was awake: a sleep in the middle kills neither.

## Pre-gate cleanup (verify.js)
Before spawning npm (and not on a cache hit), `monitor/verify.js` runs `janitor.js --apply --kinds=next-dev,fixture,chrome`, so a leftover `next dev` cannot make a gate fail with "Another next dev server is already running". It uses the same rules: anything owned by a running gate (whole tree) or a fresh working agent is never touched. It is best effort; a failure is logged as `janitor pre-flight failed (exit N): <the last lines of its stderr>` and the gate still runs. The result line is the second line of `state/logs/<TASK>.log`. `ASK` rows are added to that line. This run skips `simctl` and `adb`. With `janitor.enabled` `false` it does not run, and the line says so.

## What a gate records (verify.js)
The commit, the tree and the cache key are read after both locks are held, and looked at again when the run ends, so the record in `checks.json` and the entry in `gate-cache.json` name exactly what was tested. If HEAD moved while the tests ran, or the HEAD reflog gained entries (a checkout that left and came back), the gate fails with a note (nobody knows which commit they covered). A full-lane gate (any lane with `machineLock`) then takes the machine lock, so one heavy run of any project runs on the computer at a time (`~/.agentdesk/locks/heavy.klock`, see the reference). A `MAIN` gate, and every gate that took the machine lock, then waits while the load average is above `AGENTDESK_GATE_LOAD_MAX` (10), at most `AGENTDESK_GATE_LOAD_WAIT_S` (600 s), and on macOS keeps the machine awake with `caffeinate -i -s -w <pid>`; these are lines in the gate log after the pre-flight line. A full-lane gate takes the project's `lane-full` lock after the id, checkout and machine locks and after that wait, so only one full suite runs at a time in the project. A checkout that was edited during the run can pass but is not cached. A gate on a checkout with uncommitted or untracked files records `dirty: true` (a `git status` that fails counts as dirty). A gate id must be a plain name. A gate that runs longer than `gate.timeoutSeconds` (default 3600, `AGENTDESK_GATE_TIMEOUT_S`) is stopped and fails. The limit counts the test command only, not the waits before it.

## One gate per id and per checkout (verify.js, lib/gate-lock.js)
Two gates in the same checkout collide (`.next`, the dev-server lock, ports), and two gates with the same id share `state/logs/<ID>.log`. So a gate that has to run (no cache hit) first takes two lock files in `state/locks/`, always in this order: `id-<ID>.lock`, then `dir-<name>-<hash of the real path>.lock`. Each holds the pid, its start time, the id and the target.
- Busy: the second gate prints `waiting, another gate is running…` and waits (`AGENTDESK_GATE_LOCK_WAIT_S`, default 900 seconds; `0` refuses at once). It writes nothing to the log or to `checks.json` while it waits. When it gets the locks it checks the cache again, so the same tree returns the first gate's pass.
- Wait ran out: exit 1 and `not run: another gate is still running…`. The other gate's record and log are untouched.
- Stale: a lock whose pid is gone (or was recycled: different start time) is taken over. The removal is done under `<lock>.break` and the lock is re-read there, so two waiters cannot both take it.
- Stopping a gate (SIGTERM from `timeout`, Ctrl-C, SIGHUP): verify.js stops the whole npm process group (SIGKILL after 8 seconds), records `stopped` with `note: stopped by …` (a gate stopped by its time limit is `failed`), releases the locks and exits by the same signal. `kill -9` cannot be caught: the tree becomes an orphan (closed by the rule above) and the lock goes stale.
- Each lock also names the process space it was written in (on Linux: the pid namespace). A lock from another container or sandbox cannot be checked, so it is trusted for 3 hours, then treated as stale. The short locks around a state file write work the same way with 2 minutes.
- When `ps` is blocked (a sandbox) a live pid cannot be told from a reused one: such a lock is trusted for 3 hours, then treated as stale.
- Stuck lock by hand: check `pgrep -fl monitor/verify.js`, then delete the file in `state/locks/`.

## Restarting the watcher
`agentdesk stop` then `agentdesk start`. The watcher runs detached; its output goes to `state/logs/janitor-watch.log`, which only gets a full table when something changed since the last round and is moved to `janitor-watch.log.1` at start once it passes 5 MB. Its pid file (`state/run/janitor.json`) holds the start time too: `stop` only signals a process that still has that pid, that start time and `janitor.js` in its command line.

## Counting gates and agents from a process list
`countServices(procs)` in `monitor/lib/janitor-rules.js` takes the parsed `ps` list and returns `{ agents, gates }`; it does not count `pgrep`/`grep` or shell wrappers. The default `agents` pattern is a guess; pass your own regex. (macOS `pgrep` has no `-c`: use `pgrep -f 'monitor/verify.js' | wc -l`.)

## Files
- `monitor/janitor.js`: inventory, table, kills, feed, log.
- `monitor/lib/janitor-rules.js`: pure rules (no I/O), reused by the tests.
- `monitor/lib/janitor-claims.js`: the claims registry (proof of origin).
- `monitor/lib/gate-lock.js`, `monitor/lib/file-lock.js`: the gate locks, and the lock helper every state writer shares.
- `test/janitor.test.js`, `test/janitor-ownership.test.js`, `test/gate-lock.test.js`, `test/verify.test.js`: `npm test` (fake process lists and temp projects, no real kills).
