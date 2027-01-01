# AgentDesk

AgentDesk is a local page that shows what your Claude Code agents are doing and what is waiting for you. Subagents appear on it by themselves, with their task, role, model and time. Test runs and deploys show there too, and when Claude needs a decision, a card appears that you answer with a click. The session you talk to stays a coordinator: it hands each edit to an agent, runs no more agents at once than you allow, and moves your main branch only with `agentdesk merge`, after the full test gate passed on the merge commit.

It runs on your machine only, needs no account, has no dependencies, and does nothing in a project until you set that project up.

This page says how to start and exactly what the plugin does on your machine. Pictures, a tour and the full guide are in the [main README](https://github.com/m-desouki/AgentDesk#readme).

## Requirements

Claude Code (terminal, or the Code tab of the desktop app) on macOS or Linux, Node.js 22 or later, and git. [Backlog.md](https://github.com/MrLesk/Backlog.md) is optional and adds tasks and decision cards. claude.ai chat and cloud sessions are not supported: the page has to run on the same machine as Claude Code. Windows is not supported either; there is an [early trial (Windows beta)](https://github.com/m-desouki/AgentDesk/blob/main/docs/WINDOWS-BETA.md). It also needs `ps` and `lsof`. Commands to check and install everything: the [guide](https://github.com/m-desouki/AgentDesk/blob/main/docs/GUIDE.md#step-1-check-the-requirements).

## Install

Add it from the Claude plugin directory. Or, in Claude Code 2.1.275 or later:

```
/plugin install agentdesk --marketplace m-desouki/AgentDesk
```

To install it for one project only, see the [guide](https://github.com/m-desouki/AgentDesk/blob/main/docs/GUIDE.md#step-2-add-the-plugin-to-your-project).

## Start

1. Once in each project, in a Claude Code session: `/agentdesk:init my-app 6400`. `my-app` and `6400` are examples: choose any name, and any free port number from 1024 to 65535 that no other project's monitor uses. Both are optional: without them it takes the folder's name and the first port from 6400 that is free and that no other project holds.
2. In each session: `/agentdesk:start`. It prints the page's address, here `http://127.0.0.1:6400`.
   If the project already has work under way, that first session records it on the page as tasks, and asks you only about what needs you. The tasks need Backlog.md (`backlog init`). Recording them starts and changes nothing.
3. `init` adds `.monitor/` to the project's `.gitignore`: the monitor's state stays out of git.

**From then on Claude starts work by itself.** It gives recorded tasks (they need Backlog.md) that nothing blocks to agents without asking each time, one task after another unless you turn on parallel work, which uses tokens. It is told not to start a task that waits for your decision, an idea you only noted (a draft), or the build of a visual change before you approve a picture of it. To hold it back, open the gear at the top of the page: **Pause new tasks**. **Work in parallel** is there too, with 2 to 10 agents at once. To decide each start yourself, write in your `CLAUDE.md`: "Do not start recorded tasks until I say so."

`/agentdesk:status` says whether it runs, and `/agentdesk:stop` turns it off.

## Update

- **Automatic, turned on once:** in a session type `/plugin`, open the **Marketplaces** tab, choose the marketplace you installed AgentDesk from and turn auto-update on. It is off by default for marketplaces that are not Anthropic's. New versions load the next time you start Claude Code, or with `/reload-plugins`.
- **By hand:** `claude plugin update agentdesk@agentdesk` in a terminal, from the project's root. After an install from the plugin directory, the part after `@` is another name: `claude plugin list` shows it. If it finds nothing new although a newer version is out, run `claude plugin marketplace update` with the name after `@` first. Then restart Claude Code or type `/reload-plugins`.

A monitor that is already running keeps the old version until you run `/agentdesk:stop` and then `/agentdesk:start`.

## Three things to try

- `/agentdesk:init my-app 6400`, then `/agentdesk:start`: the empty page opens.
- "Start two agents: one to review the login code, one to write tests for it." Both appear on the page by themselves.
- "I need to choose between SQLite and Postgres. Put the decision on the monitor with your recommendation." A card appears, and your click goes back to the session. (Decision cards need Backlog.md.)

## What the plugin does on your machine

In a project without `.claude/monitor.json` the hooks do nothing (the token counts below are dropped) and the tools answer with an error. The rest of this section is about projects you set up.

### Hooks

| When | What the hook does |
| --- | --- |
| A session starts, and after a compaction | In the coordinator session, first its five role lines and the line that names the language to reply in (see below). Then a note: the page's address, whether its server is up, that agents are recorded by themselves, how your clicks reach the session, that questions to you go on cards, where the ready tasks are listed, how to run the plugin's command, where the procedure is and, once each, that the plugin was installed under its marketplace's old name and that work the project already had is not recorded yet |
| You send a message | Gives the coordinator session its role lines and the reply-language line again, and a short paragraph of the record: tasks in progress, agents at work, the last gate, the Console credit. Saves the time of the message, never its text. Adds a reminder when a click of yours is unanswered, nothing is listening for clicks, a hook failed, a task became ready, or a task's status does not match who works on it (To Do while an agent builds it, In Progress with nobody on it for 12 hours). It reads the backlog's task files for that |
| A conversation is compacted | Asks the summary to keep the role lines word for word |
| An agent is about to start | Records the launch and **adds one line to the end of the agent's prompt**, `AgentDesk row key: r-…`, so its progress reaches the right row; the same line tells it to keep temp files in a folder of its own. In auto mode the prompt is not changed: the agent gets the line when it starts. Outside auto mode, a build of a task labelled `model-…` that names no model gets that model in the call. **Refuses** a launch from the main session over your number of agents at once, the first build of a task whose recorded dependencies are not Done, a build or fix on a task that waits for one an agent works on, an agent on a task a run on your Console credit has, the first build the credit would take while it comes first, and any new agent while the machine's load is in danger. Every other launch is left as it was |
| An agent starts, stops, is resumed or fails | Updates its row on the page. A builder's first confirmed launch moves its task from To Do to In Progress (`"statusFromEvents": false` turns it off) |
| A turn ends because a usage limit of your Claude plan is reached, and when work goes on after it | Notes which limit, the time, the reset time and when it was over, with one line in the updates each time. A record only: it starts and stops nothing, and work on your Console credit does not look at it |
| You interrupt Claude | Closes the rows of the agents that were running in the foreground of that session. A row comes back if its agent goes on |
| Any tool is called, and when it answers | For an agent it recorded: adds the tool's name and the agent's model to that agent's activity file, so the page knows it is alive. For the coordinator session it adds a line for the page's «Now» line (see Data it stores); for any other session of yours it does nothing. A small shell script, about 10 ms |
| A long background command starts (tests, a deploy) | Adds a row for it |
| The coordinator session calls `Edit`, `Write` or `NotebookEdit` | **Refuses it**, so the work goes to an agent with a TASK id. Its Claude memory folder, plan files and its own scratchpad folder stay open, and agents are never refused. `"editGuard": false` turns it off |
| The main session edits a project file itself while the edit guard is off | Reminds it, at most once in 30 minutes, to give the work to an agent. Never blocks. `"dispatchReminder": false` turns it off |
| The main session runs `git stash` and the repository has more than one worktree | Reminds it, once a session, that they all share one stash. Never blocks |
| A Bash command runs a script that sits directly in a shared temp folder (`$TMPDIR`, `/tmp`) | Warns that the file may be another session's. Never blocks |
| A Bash command uses git on a protected branch | **Refuses it**, at any time, when it merges into, pushes, resets, rebases or `update-ref`s a branch of `protectedBranches` (`["main"]` by default), and any git command with `--no-verify` or other hooks. The way onto that branch is `agentdesk merge`, which merges only after the full gate passed on the merge commit |
| A Bash command creates a backlog task | **Refuses it** when `taskCap.open` is set and that many tasks are open. Without the key nothing is refused |
| A Bash command runs **while a test gate is running** | **Refuses it** if it would kill the gate's processes or switch the checkout under test. `gate.killGuard` and `gate.checkoutGuard` change this to a warning or turn it off |
| Claude ends its turn | **Can keep Claude going**, once per item, when a click is unanswered, nothing is listening for clicks, or a question, a manual step or leftover work in the last message has no card or task. Asks once, after a building agent handed back, to set its task right when nothing was recorded since. Asks at most twice when a TASK agent's result has not reached you: no feed line, card or message names the task since it handed back (`"resultGuard": false` turns it off). Refuses the end of the turn when a task can start on a free agent place (also while other work runs), or a reviewed branch is ready for its gate and nothing of the project runs, and once when a closing line calls a task done, merged, passed or running against the record. Holds once a reply that is not in the monitor's language (`"replyLanguage": false` turns it off) |

The coordinator session is the main session of a project whose monitor was started, in the project's own folder: not an agent, not a session in a linked worktree. Its five role lines say that it hands work to agents and keeps the page true, that every edit goes to an agent with a TASK id, that it looks before it states anything, that it looks at each result itself before you get it, and that questions go on cards while a push, anything public, a permanent deletion or spending needs your typed words in the chat. The line under them asks it to write to you in the monitor's `language`.

`"coordinatorReminders": false` in `.claude/monitor.json` turns off the reminders about failed hooks, task statuses (the question after a hand-back too) and `git stash`, the record at each message, and the refusals at the end of a turn for ready work and for a false state word. `AGENTDESK_SESSION_GUARD=0` in the environment makes a session no coordinator: no role lines, no reminders, no end-of-turn hold and no edit guard. The hooks never approve a command and never change Claude's settings or permissions.

**The push guard.** One more Bash hook looks at each `git push` to a remote, `gh pr create`, `gh pr merge`, `gh release` and `npm publish` of the coordinator and its agents, and checks that your last message in that session asks for that kind of action in your own words. By default it only warns: a line to the session, on the page's feed and in `push-guard.log`. It refuses only once it is set to block, with `agentdesk push-guard block` typed in your own terminal from the project folder; That command refuses when it sees that Claude Code or an agent runs it. The guard reads command text: it catches mistakes, it is not a lock. **Push guard** under the gear sets it on (warn) or off, except from block: then the switch is disabled, and only `agentdesk push-guard warn` (or `off`) in your own terminal lowers it. `agentdesk guard install` adds an optional `pre-push` git hook with the same check for a push the Bash hook could not read, inside a Claude Code session. The rules are in the [reference](https://github.com/m-desouki/AgentDesk/blob/main/docs/REFERENCE.md#the-push-guard).

### Token counts

`hooks/record-tokens.mjs` is a module that Claude Code loads and calls for each answer of the model (Claude Code calls this a mod). It takes four token counts and the model's name, adds the time and an id, and a small program adds them to the project's totals. It does not look at the text of a prompt or an answer, stores and logs none of it, and changes nothing about a request. Claude Code calls it in every project where the plugin is on; in one without a monitor the numbers are dropped at once and stored nowhere. `"usage": { "enabled": false }` stores no counts. It needs Claude Code 2.1.287 or later in the terminal, 2.1.286 in the desktop app.

### Conversation files

It opens none. What it knows of a conversation is what Claude Code hands to the hooks: your message, Claude's last message of the turn, and the tool calls. What is kept from them is listed below.

### Project files it reads

Git status, history and worktrees, and Backlog.md files. When the monitor is set up, and when you ask for it, also what the project already has under way: branches, names of uncommitted files, stashes, and plan files by name (`TODO.md`, `PLAN.md`, `ROADMAP.md` and the like). Files that git ignores, such as `.env`, are never opened for this, and no remote is contacted.

### Data it stores

Plain files in the project's `.monitor/` folder: a one-line description, task, role, model and times of each agent (the first line of its brief when it has no description), while it runs the names of the tools it called (never their input or output), background jobs, updates, cards and the notes you type on them, test results and logs, deploy records, token counts, which task ids the list of ready work showed, and when a usage limit of your Claude plan was reached, resets and was over (of a limit message it cannot read, only common words are kept). Never your prompts or Claude's answers in full. A question Claude asks you with a tool is kept in a file only you can read, cut to 500 characters and with common secrets masked, until that turn ends, you interrupt it or the session ends. If Claude Code was killed first, it goes with the session's next message, or after a day while the monitor runs. Claude Code's version and where it runs are kept for the diagnostics. Common kinds of secrets in command lines are masked, as well as it can.

For the page's «Now» line, `run/coordinator/` in the state folder (`.monitor/state/run/coordinator/` by default) holds files only you can read about the coordinator session: `<session>.now`, one line per turn start, turn end and tool call (the time, the call's id, the tool's name), and `<session>.waits.json`, its background commands that still run, with the command and description masked. For Bash, Monitor, Agent and Task the line first holds up to 1 KB of the call's input as it is, unmasked; at each turn start, turn end and session end it is reduced to the step's kind and a few short values (such as a branch, a PR number or a TASK id), and only the last 80 lines are kept. If a session is killed mid-turn, that input stays until the files go, at a later prompt, after two days without use. The server masks secrets before anything reaches the page.

It also writes `.claude/monitor.json` (made by `init`), **one entry in `.claude/launch.json`** (kept by `init` and `start`, so that the desktop app can show the page beside the chat; `"openInBrowser": false` turns it off), and Backlog.md files if you use Backlog.md. Outside the project it writes to `~/.agentdesk`: `ports.json`, the list of each project's port and folder (written by `init` and `start`), and in six more cases, and to short-lived folders in the system's temporary folder: for a run on your Console credit and for finding the Claude Code program it uses, for a merge, for a gate on a remote server, while a key you type is handed over, and for the credit host's socket while the monitor restarts. A Console key goes into your system's key store. The first case is the push guard: at your messages to a session in a project you set up (and at other prompts, such as a scheduled one, but not at an agent's notification or a reminder that follows a message you typed), `owner-prompts/<session id>.json` records the session's id, an id of the message, the time, whether you typed it and the kinds of action it asks for (push, pull request, merge, release, publish), never its text; a file not changed for 30 days is deleted when a later message is recorded. The second is the lock that lets only one heavy test run go at a time on this computer: `locks` holds lock files and, for a gate run that takes it (by default a full gate), a small holder file with process numbers, the project's name, the task, the lane and times, emptied when the run ends cleanly (after a killed run it stays until a later run takes the lock). On macOS the lock files are empty and stay; on Linux and Windows (beta) the lock is a file, `heavy.lock`, with the process number, its start time, the project's name and the task, deleted when the run releases it, beside an empty `heavy.klock` that stays. The third is work on your Console credit (see below). If you change parallel work, the pause or the push guard: one small file per project in `settings`, with the project's folder, the settings and the time. If you bind a session to another project's monitor: small files with the session's id, the names and folders of the projects involved, and Claude Code's process number. From the first bind on, every session start notes its session id and process number there; a note goes when its process has ended, a session's record after 90 days without use. The sixth is the «Now» line: `coordinator/<session id>`, a small file that holds the path of that session's `.now` file, so the hooks write for no other session; it is made at your message and removed when the session ends.

Everything stays until you delete it (run `agentdesk credit-key delete` first if the project has a Console key, stop the monitor, delete `.monitor/` and `.claude/monitor.json`, remove the monitor's entry from `.claude/launch.json`, then delete `~/.agentdesk` once no other project uses AgentDesk), except what is said above to go by itself and the `sched-*` files of older versions, which the server deletes 30 days after their last change. More in the [privacy policy](https://github.com/m-desouki/AgentDesk/blob/main/PRIVACY.md).

### Network

No telemetry, no update check, no server of the developer's. The page is served on `127.0.0.1` only. Four things leave the machine:

- One `ping` to 1.1.1.1 every 10 seconds while the monitor runs, for the connection icon. `"net": false` turns it off.
- What a run on your Console credit sends to Anthropic, only while you have this turned on. Such runs start by themselves, each after one connection without a key or a request that shows whether the service can be reached (a proxy, when one is set, gets the host name and its own sign-in, as it does from claude itself).
- The remote gate, only while you have it on (`gate.remote`, off by default) or when you run `agentdesk remote-gate check`: each merge sends the merge commit, with the whole history of the repository, over `ssh` to the server you named, and gets the test log back. That server can read all of it.
- A problem report, only if you choose to send one: the window shows what will be sent, a button opens a filled-in form on GitHub, and it is published when you press Create there. The diagnostics go in that link unless you turn their switch off; their error messages are cleaned by pattern, which can miss a name or a value.

If you add your own optional map page, that page can load a map library and tiles in your browser.

### Programs it runs

| Program | Why |
| --- | --- |
| `node` | The plugin's own scripts: hooks, tools, the page's server, and the janitor, which while the monitor runs looks every 30 seconds whether a gate was killed and does a full round every 5 minutes |
| `ps`, `lsof` | To find this project's processes and ports, and, for work on your Console credit, to see which process asks for the key (on Linux `/proc` is read instead). `ps` lists **every process on the machine**; the list is used locally. On Windows (beta), PowerShell and `netstat` answer instead |
| `git` | To read status, history and worktrees. The janitor removes this project's clean, fully merged worktrees that were idle for 2 hours and whose task is Done, and their branches, never by force. It also deletes links in the worktrees folder that point nowhere, and runs `git worktree prune`, which clears git's records of worktrees whose folder is gone |
| Your test command | From `.claude/monitor.json`, when a gate runs |
| `caffeinate` (macOS), `systemd-inhibit` (Linux, if present) | Keeps the machine awake while a gate runs |
| `ping` | The connection icon |
| `ssh`, `ssh-keygen` | Only for the remote gate: to reach your server, and to check the signature of its result |
| `backlog` | If you use Backlog.md |
| `claude -p` | Only for work on your own Console credit, after you turned it on and said yes in a window of the system. From then on the server starts it by itself for each fitting task. A small shell script beside it ends it when the monitor is gone. While this is on, `claude --version` and, when claude is not in a usual place, your login shell (it runs your own start files) to find it. See below |
| `security`, `osascript` (macOS), `secret-tool`, `zenity`, `kdialog` (Linux) | Only for the Console key: to save it, delete it, read it once after your yes, and ask you when you turn this on or raise the limit |
| `xcrun simctl`, `adb` | If present: to find simulators and emulators this project started, and close them when the project lists their kind in `janitor.unscopedKinds` |

It stops processes too: its own server and janitor, a gate it started, and Next.js dev servers, test servers, headless browsers, emulators, simulators or test runs left behind that it can tie to this project. What it cannot tie to the project is left alone.

This janitor works while the monitor runs: its watcher every 5 minutes, before a gate, and from the server itself when an agent ends and every 10 minutes, where what it is not sure about becomes a decision card (`"janitor": { "auto": false }` stops only those server runs). `janitor` without `--apply` only lists what it would do. What it closed or removed is in the updates on the page and in `.monitor/state/janitor.jsonl`. `"janitor": { "enabled": false }` in `.claude/monitor.json`, then `/agentdesk:start`, turns it off. The [janitor page](https://github.com/m-desouki/AgentDesk/blob/main/docs/JANITOR.md) has the exact rules.

### Work on your Console credit

Off until you turn it on. It works only with a key from Anthropic's Claude Console. Once it is on, the monitor starts ready tasks by itself with your Console API key instead of your plan, until your limit is used up. The limit is a total for each key and does not start again each month. You say yes once, in a window of the system that names the amount, "with this key until you raise it", the models and the project, and again only when you raise the limit, or after a stop, a crash or a restart of the computer. A planned restart of the monitor (`restart`), also after an update, does not ask again. There is no question for each task.

- **First, in Console:** make a workspace for this project, set its spend limit, and make the key in it. That limit is the only one that always holds.
- **One key, one project.** Each project has a key of its own. A key that another project on this computer uses is refused, with that project's name: make a new key, or delete it there first. This stops mistakes; it is not a boundary.
- **Which tasks:** those with the `credit-ok` label. Claude adds it to tasks that need only reading and editing files, no command and no test. Everything else, and every doubt, stays on your subscription. A task that waits for you, that an agent has, or that depends on work not merged yet does not start. Each task starts once.
- **Which model:** the label of the task says it, never its text. An unknown label, or two of them, is Sonnet, and Claude is told. Your yes covers all four models, within the limit. A task whose model the rest of the limit does not cover does not start, and runs on no weaker model.

  | Label | Works | Reviews | The most a run can cost, set aside first (work / review) |
  | --- | --- | --- | --- |
  | `credit-haiku` | Haiku | Sonnet | $0.49 / $1.46 |
  | none | Sonnet | Sonnet | $1.46 / $1.46 |
  | `credit-opus` | Opus | Opus | $3.40 / $3.40 |
  | `credit-fable` | Fable | Fable | $6.80 / $6.80 |

- **A second look:** the monitor commits the work of a run that ended well on the run's own branch. A second run with a clean context and tools that only read reviews it, and after "needs changes" a third fixes it, at most twice. The answer is an opinion: it merges nothing, and Claude reviews the work as before. When a review cannot start, for example because the rest of the limit does not cover it, the result waits without one.
- **Where work goes:** credit first, or a share of 1, 3, 5, 7 or 9 of every 10 tasks started. It decides which side starts a task and never lets more be spent. With a share the credit waits while it is the subscription's turn, for ever if the subscription starts nothing, as when your plan is at its usage limit: choose credit first then. With no task that fits, or no credit left, your subscription does the work.
- **How many:** at most as many at once as you choose on the panel, 1 to 5, and 3 until you change it, beside the agents. Each run reserves the most it can cost before it starts, so more at once never spend past the limit. The pause for new tasks holds these too.
- **A slice at a time:** a run may spend $0.25 on Haiku, $0.50 on Sonnet, $1 on Opus or $2 on Fable. One that uses its slice up keeps what it wrote in a commit, and the next slice goes on while the work brings something new to the files; after a slice with nothing new comes one last one, and then the task ends as stuck. A task comes to six slices at most, and to no more than half of what is left when it starts, but never less than one slice. The last answer can pass that, never the limit itself, and what a lost connection cost counts only against the limit, not against these slices. One whose next slice the rest does not cover waits, with its work kept, until you raise the limit.
- **When it stops:** at the limit, after two failures in a row (work that still needs changes after the last fix is one, and so is a stuck task; a review that was cut short is none) or three runs in a row that change nothing, when Console refuses the key or the balance is empty, and while 6 results wait for a review. **Stop all**, turning it off, and deleting or replacing the key end the runs at once.
- **The key** is kept in the macOS keychain or a Linux secret service, never in a file of ours. A small process beside the monitor's server reads it once, after your yes, and keeps it in its memory, also across `restart` and updates, until you turn this off, stop the work or the monitor, or the monitor or the computer goes down. Where there is neither store, you type it in your terminal when you turn this on (`agentdesk credit-key add`), and that is the yes. The `claude` of a run asks that process for it, through the `apiKeyHelper` setting, over a connection inside this computer (a port on `127.0.0.1` that it opens for that run). It answers only the `claude` it started and what that one started, and the key is in no environment variable, on no command line and in no file. Another program of your account may still get at it, for example with a debugger of the system, and runs now come by themselves; [SECURITY.md](https://github.com/m-desouki/AgentDesk/blob/main/SECURITY.md) lists the ways.
- **Who else can read it.** On macOS the keychain may ask a second question, whether `security` may use the key: choose Allow. After Always Allow, any program of your account can read the key without a question. On Linux a secret service never asks: any program of your account can read the key at any time while your session is unlocked.
- **The run** reads, searches, edits and creates files in a new git worktree. It runs no commands, no tests and no hooks, and uses no web or MCP tools. It sends the task's text and the files it reads to Anthropic. Its work waits on a branch of its own, uncommitted when the run did not end well: look at the diff first, because a changed `CLAUDE.md` or script takes effect when you work in that folder. A run ends when the monitor ends, also when it is killed, and after 30 minutes at most, 60 for Opus and Fable. Only when the monitor and the small process that watches the run are killed in the same moment does it go on, until its own limit.
- **Which `claude`:** the one in the installer's, npm's or nvm's folders, or in the PATH of your login shell. Never one inside the project, or one that another user of the machine can change.
- **Your network settings:** `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` reach the run when the monitor was started with them. A name that the project's own `.claude/settings.json` or `.claude/settings.local.json` mentions is not passed on. An extra certificate file (`NODE_EXTRA_CA_CERTS`) is never taken from there: name it yourself in `~/.agentdesk/credit/network.json`, as `{ "caCertificates": "/full/path.pem" }`.
- **The limits** (the most a run can cost, as in the table; a guard inside of $1.50, $3, $6 or $12 for one task on Haiku, Sonnet, Opus or Fable with its reviews and fixes, which the last answer can take to $2.46, $3.96, $8.40 or $16.80 at most; and for each key the limit you choose for all that is ever spent with it: 0, where nothing starts, or $5 to $10,000, $10 until you change it) count our estimate. They are kept in a plain file in `~/.agentdesk/credit` and stop mistakes; they are not a boundary. The spend limit of the key's workspace in Console, a monthly one, is the only one that always holds, so give each project's key a workspace of its own. Another program of your account can use up the limit by writing tasks with the label, and with the key itself it can spend whatever that workspace allows. [SECURITY.md](https://github.com/m-desouki/AgentDesk/blob/main/SECURITY.md) says how.
- **What is stored:** `~/.agentdesk/credit` holds, for each project, its folder, the setting, the limit, where work goes, why it was stopped, the ids of the tasks that were tried, and the task, model, time and estimated cost of each run with the verdict of a review, and the number and sum of the known costs. One more file, `key-owners.json`, holds for each project its folder, its name, when its key was saved or typed, and a fingerprint of the key; the key cannot be worked out from it. While the monitor waits for a typed key, a small file there names the project and the amount. What a review found is in `credit-reviews.json` in the project's state folder, and what Claude said of an error in `credit-errors.json` beside it, short and with the key taken out, each for the last 20. The key itself is never in a file.

### The sandbox

[Claude Code's command sandbox](https://code.claude.com/docs/en/sandbox-setup) is off unless you turn it on. With it on, these need to run outside it:

| Command | Why | If it does not run outside |
| --- | --- | --- |
| `start`, `restart` | They need `ps`, `lsof` and `git`, and a server that stays running on a port your browser can reach | Nothing is started or stopped |
| `stop` | It needs `ps` to find the server | The server may keep running |
| `gate`, `janitor` | They need `ps` and `lsof` | No test result you can trust; nothing is closed by this run |
| `status` | Only to check the janitor. Claude does not run it outside; your own terminal shows it | The rest of the report is still given |
| `init` | Only when the sandbox keeps a file from being written | The setup is not finished |
| `bind`, `unbind` | They write one small file under `~/.agentdesk` | The session's monitor does not change |

**What Claude is told to do.** Run the command inside the sandbox first. If it is blocked, say what was blocked, then ask Claude Code to run that same command outside the sandbox.

**Who approves that request** depends on the permission mode. It is not always you.

| Mode | Who decides |
| --- | --- |
| Manual (default), `acceptEdits` | You are asked |
| `auto` | A classifier decides. You are normally not asked |
| `plan` | You, the classifier or nobody, depending on your setup ([how plan mode handles commands](https://code.claude.com/docs/en/permission-modes#analyze-before-you-edit-with-plan-mode)) |
| `dontAsk` | It is denied |
| `bypassPermissions` | It runs without asking |

A run with `-p` and nothing to answer a prompt is denied when it would need your approval.

**An allow rule can also approve it without asking you.** This includes a "Yes, and don't ask again" you chose earlier. The plugin itself pre-approves only two commands (`allowed-tools`): `status`, in `/agentdesk:status`, and the wait for your clicks (`watch --once`), in `/agentdesk:start`, each until your next message after that turn. Claude is told to run neither outside the sandbox, except the wait once it prints `BLOCKED` (at once on Linux with the sandbox on): there the sandbox has its own network and the wait cannot reach the monitor. What `/agentdesk:init`, `start` (with `restart`) and `stop` run is not pre-approved: Claude Code asks you or decides by your mode, as for any command.

**If you want no question for them**, add a rule of your own beside what is in `.claude/settings.local.json`, one per command: `Bash(node "/Users/you/.claude/plugins/cache/agentdesk/agentdesk/<version>/cli/agentdesk.js" start)`, and the same with `restart` or `stop` at the end. The `command:` line of `/agentdesk:status` shows your path. It holds the version, so change it after an update. Such a rule also lets the command run outside the sandbox without a question.

**What runs outside has your full access.** The server and the janitor stay outside until stopped, and the janitor stops processes and removes worktrees. A gate runs your test command outside the sandbox. The plugin's hooks and monitor tools are never inside it, with or without your approval.

**To refuse**, answer No when asked. To make sure you are asked or nothing leaves the sandbox:

- **Ask every time, in the modes that can ask:** add `{"permissions": {"ask": ["Bash(node *agentdesk.js*)"]}}` to your settings, beside what is there. An ask rule wins over allow rules, also in `auto` and `bypassPermissions`. It asks before every such command, including those that stay in the sandbox. It matches the command's text, so it is not a security boundary.
- **Never leave the sandbox:** turn on [strict sandbox mode](https://code.claude.com/docs/en/sandbox-setup#turn-off-unsandboxed-retries) in `/sandbox`, or set `sandbox.allowUnsandboxedCommands` to `false` in `~/.claude/settings.json`. This applies to all of Claude's retries, not only AgentDesk's. Commands you excluded from the sandbox yourself still run outside it.

After a refusal, what the table above lists does not happen. Agent rows and cards are still recorded. Without a running server there is no page and no clicks. You can run the command yourself in [your own terminal](https://github.com/m-desouki/AgentDesk/blob/main/docs/GUIDE.md#step-3-optional-the-command-in-your-own-terminal), outside Claude Code's sandbox.

### Limits

It is a tool for one user on one machine, not a security boundary. The page has no login. It checks where a request comes from and needs a token that changes at every start, but another program running as you could still make a click. Keep deletions, spending and production changes behind words you type in the chat. Details: [SECURITY.md](https://github.com/m-desouki/AgentDesk/blob/main/SECURITY.md).

## Help and contact

- [Guide and troubleshooting](https://github.com/m-desouki/AgentDesk/blob/main/docs/GUIDE.md), also [in Arabic](https://github.com/m-desouki/AgentDesk/blob/main/docs/ar/GUIDE.md)
- [Report a problem or an idea](https://github.com/m-desouki/AgentDesk/issues)
- [Report a security problem privately](https://github.com/m-desouki/AgentDesk/security)

MIT licence. An independent project, not affiliated with or endorsed by Anthropic.
