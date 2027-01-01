<div align="center">

# AgentDesk

**AgentDesk is a Claude Code plugin: one Claude session hands the work to agents, and a web page on your own machine shows what runs, what waits for you and what reached your main branch.**

Run several agents at once and you soon lose track: which one is still working, which one waits for your answer, and what really got into your code. AgentDesk keeps all of that on one page, and your main branch moves only to work that passed its tests.

[![Tests](https://github.com/m-desouki/AgentDesk/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/m-desouki/AgentDesk/actions/workflows/test.yml)

[Install](#install) · [What you see](#what-you-see) · [What keeps you safe](#what-keeps-you-safe) · [Privacy](#privacy-and-safety) · [Guide](docs/GUIDE.md) · [العربية](README.ar.md)

<a href="docs/images/demo.mp4"><img src="docs/images/demo.gif" width="860" alt="A 43-second demo of the monitor: agents work in parallel, a decision is answered with one click, a change passes the test gate and is merged, then the Agents tab shows the whole project. Click for the MP4."></a>

</div>

You talk to one Claude session, the coordinator. It works the way a team lead does: it gives each job to an agent and brings you the result.

- **See everything.** Agents, tasks, test gates, deploys and what the project used, on one page that updates by itself. [What you see](#what-you-see)
- **Decide with a click.** Decisions, questions and steps come as cards, and your answer goes straight back to the session. [Cards](#cards-that-wait-for-you)
- **A coordinator that stays a coordinator.** The session hands every edit to an agent, brings each result to you, and runs as many agents at once as you allow, or none while you pause. [How it works](#how-it-works)
- **The main branch stays green.** `agentdesk merge` runs the full test gate on the merge commit and moves the branch only on a pass. Several reviewed branches share one gate, and the gate can start by itself or run on a Linux server of yours. [Merging](#the-main-branch-moves-only-on-a-passed-gate)
- **Optional: work on your Console credit.** The monitor starts tasks that fit on your own Claude Console key, up to a limit you choose, and a second model reviews each result. [Console credit](docs/GUIDE.md#work-on-your-console-credit)

`agentdesk` commands in this page are not on your PATH after the install. The slash commands and Claude need nothing more; to type one in your own terminal, add [the one-line function](docs/GUIDE.md#step-3-optional-the-command-in-your-own-terminal), or use the full command that `/agentdesk:status` prints on its `command:` line.

It is free, has no dependencies, needs no account, and keeps its data in your project folder.

<img src="docs/images/beside-chat-en.webp" width="860" alt="The chat on the left and the monitor in the browser pane on the right">

*Beside the chat, in the Claude desktop app: the recommended way to use it. The page is real with demo data; the chat is drawn.*

### Before you install, know this

- **It starts work by itself.** After `/agentdesk:start` the session starts recorded tasks that nothing blocks without asking each time, and that uses your plan's limits. **Pause new tasks** under the gear holds it; to decide each start yourself, write in your `CLAUDE.md`: "Do not start recorded tasks until I say so."
- **It refuses some things.** In a project you set up, the coordinator's own file edits and any git command that would move the main branch by hand are refused. Every guard and its switch is in [What keeps you safe](#what-keeps-you-safe).
- **Paid work is off until you turn it on.** Work on your Console credit needs your key and a yes in a window of the system. Until then nothing is spent beyond what your Claude sessions use anyway.
- **It stays on your machine.** The page listens on `127.0.0.1` only. No telemetry, no account; one `ping` to 1.1.1.1 feeds the connection icon (`"net": false` turns it off).

## Install

You need Claude Code on macOS or Linux, Node.js 22 or later, git, `ps` and `lsof`. Counting tokens needs Claude Code 2.1.287 or later (2.1.286 in the desktop app). Backlog.md is optional: without it there are no tasks and no decision cards. ([Full requirements](docs/GUIDE.md#step-1-check-the-requirements))

### Before you start

Check what you have. The last command prints two paths.

```bash
claude --version
node --version
git --version
command -v ps lsof
```

Install only what is missing. Each block is for one thing.

<details>
<summary><b>macOS</b></summary>

Claude Code:

```bash
curl -fsSL https://claude.ai/install.sh | bash
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc && source ~/.zshrc
```

git (a window opens; let it finish):

```bash
xcode-select --install
```

Node.js: download the macOS installer (.pkg) from [nodejs.org](https://nodejs.org/en/download) and open it. Or, if you have [Homebrew](https://brew.sh/):

```bash
brew install node
```

`ps` or `lsof` not found: they are part of macOS (`/bin/ps`, `/usr/sbin/lsof`), so put those folders back on your PATH:

```bash
echo 'export PATH="$PATH:/usr/sbin:/bin"' >> ~/.zshrc && source ~/.zshrc
```

</details>

<details>
<summary><b>Debian or Ubuntu</b></summary>

git, `ps`, `lsof` and `curl`:

```bash
sudo apt update
sudo apt install -y curl ca-certificates git procps lsof
```

Claude Code:

```bash
curl -fsSL https://claude.ai/install.sh | bash
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc && source ~/.bashrc
```

Node.js 24, from NodeSource (the `nodejs` package of your distribution can be older than 22):

```bash
setup="$(mktemp)" && curl -fsSL https://deb.nodesource.com/setup_24.x -o "$setup" && sudo bash "$setup" && sudo apt install -y nodejs
```

As root, leave out `sudo`.

</details>

Fedora, RHEL, other cases and what each program is for: [install what is missing](docs/GUIDE.md#install-what-is-missing). After installing Claude Code, run `claude` once and sign in.

**1. Add the plugin.** In a terminal, from your project's root:

```bash
claude plugin marketplace add m-desouki/AgentDesk --scope local
claude plugin install agentdesk@agentdesk --scope local
```

**2. Set the project up, once.** In a new Claude Code session in the project, run:

```
/agentdesk:init my-app 6400
```

`my-app` and `6400` are examples: choose any name, and any free port number from 1024 to 65535 that no other project's monitor uses. Both are optional: `/agentdesk:init` alone takes the folder's name and the first port from 6400 that is free and that no other project holds, and prints them.

**Tasks and decision cards (optional)** need [Backlog.md](https://github.com/MrLesk/Backlog.md). In a terminal, from your project's root:

```bash
npm install -g backlog.md
backlog init
```

`backlog init` asks a few questions, then creates the `backlog/` folder and, if you choose agent instructions, a file for them such as `AGENTS.md`. Tested with Backlog.md 1.55.3 and 2.0.5. The command above installs the newest version. For a project already on version 1 that is not ready to be upgraded, use `npm install -g backlog.md@1.55.3`: version 2 upgrades the project's files at the first command, with no safe way back ([what version 2 changes](docs/GUIDE.md#step-5-if-you-want-tasks-and-decision-cards-backlogmd)). A `permission denied` (`EACCES`) error from `npm`: see [the fix](docs/GUIDE.md#if-npm-install--g-says-permission-denied).

**3. Start it, in each session.**

```
/agentdesk:start
```

In the desktop app the page opens beside the chat. In a terminal, open the address it prints (`http://127.0.0.1:6400` with the port above) in any browser. `init` adds `.monitor/` to the project's `.gitignore`. If the page does not open, run `/agentdesk:status`: it says whether the monitor is running, and where.

**Fewer permission questions (optional).** Claude Code asks before Claude uses the monitor's tools, and each time it waits for your clicks again. `init` prints two rules that end this. Add them yourself to the project's `.claude/settings.local.json`, beside what is there:

```json
{
  "permissions": {
    "allow": [
      "mcp__plugin_agentdesk_monitor__*",
      "Bash(node \"/Users/you/.claude/plugins/cache/agentdesk/agentdesk/<version>/cli/agentdesk.js\" watch --once)"
    ]
  }
}
```

The first allows the monitor's own tools: this project's cards, tasks, updates, agent rows, records and token counts. The second allows one exact command, the one that waits for your clicks; copy its path from what `init` printed. Nothing else is allowed by them: `/agentdesk:init`, `start` and `stop` still ask before they run ([a rule of your own](docs/GUIDE.md#the-command-sandbox) can end that). The path holds the version, so after an update change it in the rule; until then Claude Code asks about the wait again, and nothing breaks.

**A project with work under way** does not start empty: see [taking over a project](#taking-over-a-project-already-under-way). Run `backlog init` first.

**Your tests are not `npm test`?** Put your command in `.claude/monitor.json`: see [gates](docs/GUIDE.md#6-gates).

**Your main branch is not `main`?** Set both keys in that file, for example `"mainBranch": "master"` and `"protectedBranches": ["master"]`: the second does not follow the first.

**A second project** adds the plugin there too and runs `init` with its own port: see [several projects](docs/GUIDE.md#11-several-projects-upgrading-uninstalling).

From here, work as usual: ask Claude to start agents, and they appear on the page by themselves. The [guide](docs/GUIDE.md#2-first-time-setup) walks through the first setup with the output to expect at each step.

## What you see

### The whole day on one page

<img src="docs/images/monitor-en.webp" width="860" alt="The monitor in a wide window: usage, live operations, deploys and recent changes">

*In a wide window the page uses two columns: the work, then deploys and news.*

| On the page | What it tells you |
| --- | --- |
| **Needs you** | One box at the top of the Work page with everything that asks you: decisions, questions, steps, permission waits, a stopped click watcher, a lost internet connection, a refused key. The arrow at the end of its heading folds it away. See [Cards that wait for you](#cards-that-wait-for-you) |
| **The status bar** | One bar under the five cells: what the coordinator does now, then "Healthy" or the first critical alert with its count. **Details N** opens the alerts that ask nothing of you, the critical ones first: a failed gate or agent, a run far past its usual time, a result that has not reached you, each with when it began |
| **The top of the page** | Five cells: agents at work, the gate, the deploy, the machine's load and what the project has used |
| **The role line** | An information row of the opened bar: how many agents the coordinator handed work to, and how many times it edited files itself; **Show files** lists the edits |
| **The status line** | An information row of the opened bar: when the full gate last passed (point at it to see the commit), and how many tasks are open, against your cap when you set one |
| **Ready now** | An information row of the opened bar: what could start now, in order, and what each other task waits for. A click opens the whole list |
| **Finished since your last message** | What ended while you were away, the failed ones first |
| **Live operations** | Each running task, the newest first: its progress and stage, its model (a star in the model's colour), and the elapsed time against the usual time. A task that does not run shows what it waits for. ≈ marks an estimate |
| **Remaining** | Open tasks that are not running, and what each one waits for |
| **Gates** | Test runs, live and past |
| **Deploys and recent changes** | The last release and a feed of short updates |

Also on the page:

- Click a task's row for its plan, acceptance criteria, notes and gate result, updated as they change.
- A task labelled `bug` shows a bug icon on its row, so a bug is told from other work at a glance.
- The **Whole project** panel, on the Agents tab, counts over the whole project: gates passed and failed, decisions closed, agents, and each model family's share of the tokens.
- When your Claude plan reaches its 5-hour, weekly, Opus or Sonnet limit, the updates say which one and when it resets, and later that it is over. While the whole plan is at its limit, the coordinator is no longer told to fill the free agent places.
- Search tasks, decisions and suggestions, archived tasks and closed decisions too.
- The bulb holds ideas that Claude writes down, with **To decisions** (a decision card asks you before work starts), **Later** and **Dismiss**. It needs Backlog.md.

### Cards that wait for you

<img src="docs/images/panel-waiting-en.webp" width="860" alt="The Needs you box: a question and a stopped watcher under The work stops now, decisions, a task and steps under Waits on your answer, and the arrow that folds the box">

When Claude needs you, a line appears in the **Needs you** box at the top of the Work page. The box is in three groups, oldest first in each: **The work stops now** (a question, a permission wait, a stopped watcher, the internet down), **Waits on your answer** (decisions, tasks that need one, steps) and **When you are free** (a stale guard, git). A slow connection shows only as the amber network icon in the header. Each line has its main button; open it for every option, the recommendation, the pictures, a note, Defer and Skip. The first 5 show, **All (N)** shows the rest, and the box is gone when nothing waits. The browser tab's title counts them, with a sound and a notification when you turn those on. A line can be:

- **A decision**, with the options, what each one does and a recommendation.
- **A question** to answer in your own words.
- **A step** only you can do, such as renewing a key.

Click or type, and the session receives it and carries on. A card can also:

- let you tick several options of one decision and send them with **Send selected**, when they can be taken together;
- say what you lose with a choice, in a line that starts "This removes:";
- show the exact words to type in the chat, with **Copy**, for what needs your own words;
- carry up to six pictures, one button each on the card; a click opens the picture in your computer's photos app;
- take a note from you beside its buttons, and show the coordinator's answer to it.

You need not watch the page: under the gear you can turn on desktop notifications and a sound for a new card or a failed gate.

### Light or dark, English or Arabic

| Dark | Light |
| --- | --- |
| <img src="docs/images/monitor-en.webp" width="420" alt="The page in dark"> | <img src="docs/images/monitor-light-en.webp" width="420" alt="The page in light"> |

- **Theme:** the page follows the theme you chose in the Claude app. In an ordinary browser it follows your system. There is nothing to set.
- **Language:** English by default, or Arabic, right to left, if you set the project up in Arabic. Switch it in the header, or set `"language"` in `.claude/monitor.json`.

## What it does for you

**It keeps the record.** Agents are recorded when they start and finish: task, role, model, time. Tokens are counted per model from what Claude Code reports for each answer. The page shows tokens; `agentdesk usage` adds an estimated cost in US dollars per model (only an estimate: a Pro or Max subscription is not charged per token).

**It follows a task to the end.** Build → review → task gate → merge with the full gate → deploy → verified live, worked out from the agents, the test results, git and the deploy record.

- **A Done status alone does not mean merged.** A Done task whose branch has newer work of its own is not shown as merged. A merge undone with `git revert` no longer flags an open task or counts as deployed.
- **A forgotten status shows.** When a task's merge is on the main branch while the backlog still has it as open, its row says "Merged on main, status not updated".

### Taking over a project already under way

The first session lists what is there: branches, worktrees, uncommitted changes, stashes, plan files and open tasks. It records that work as tasks and asks you, on a card, only about what needs you. It starts and changes nothing in this step. Agents that were already running get their rows too. Tasks and cards need Backlog.md. Later, ask Claude to "record the existing work".

### The main branch moves only on a passed gate

`agentdesk merge TASK-n <branch>` merges the task's branch in a temporary worktree, runs the full gate on that merge commit, and moves the main branch there only when it passes. A merge or push onto the main branch by hand is refused ([the branch guard](#what-keeps-you-safe)).

- **Several branches, one gate.** `agentdesk merge TASK-a:<branch-a> TASK-b:<branch-b> …` tests them together. On a fail it splits the batch until it finds the task to blame, merges the part that passes and tries the rest again.
- **The gate can start by itself.** With `"autoGate": true` the monitor runs that batch when no gate runs and reviewed branches wait. Off by default, because it moves the branch without anyone asking at that moment.
- **On your own Linux server.** With `gate.remote` the full suite runs in a container without network on a server of yours, and only a signed result that matches the commit can merge.
- **A git hook as well.** `agentdesk guard install` adds a git hook that refuses to move the main branch to any commit without a passed gate, whoever runs git.

<img src="docs/images/gates-en.webp" width="860" alt="The Gates table: a fast gate that runs, a full gate that waits for the machine lock, and past passes">

**It runs your tests as a gate.** It shows the run live, remembers a pass for the same tree, never runs two gates in one checkout, and lets only one heavy test run use the computer at a time, across your projects. When the machine is busy, a gate waits before its tests and keeps its place.

**It shows what is ready now**: the tasks that can start, in order, what each of the others waits for, and how much room the machine has. When a task becomes ready, the feed and the coordinator are told once. The list itself starts nothing.

**It cleans up.** Agents leave things running. The janitor runs with the monitor: its watcher every 5 minutes, before each test gate, and from the server when an agent ends and every 10 minutes. What it is not sure about becomes a decision card:

- **Closes** Next.js dev servers, test servers, headless browsers and test runs that started in this project and that nobody uses any more. **Removes** a worktree only when it is merged, clean, idle for 2 hours and its task is Done.
- **Never touches** other projects, your own browser, a running gate, or work that is not merged. When in doubt it reports and leaves it alone.
- **Preview:** ask Claude to run the janitor without `--apply`. It lists what it would do and closes nothing. What it did is in the updates and in `.monitor/state/janitor.jsonl`.
- **Turn it off:** `"janitor": { "enabled": false }` in `.claude/monitor.json`, then `/agentdesk:start`.

All the rules are on the [janitor page](docs/JANITOR.md).

### What starts by itself

- **Your session** starts recorded tasks that nothing blocks, after `/agentdesk:start` or once Claude loads the plugin's coordinator skill, without asking each time. That uses tokens. It is told not to start a task that waits for your decision, an idea you only noted (a draft), or the build of a visual change before you approve a picture of it. It takes one task after another unless you turn on parallel work under the gear, with 2 to 10 agents at once. There you can also [pause new tasks](docs/GUIDE.md#how-many-agents-at-once-and-a-pause). To decide each start yourself, write in your `CLAUDE.md`: "Do not start recorded tasks until I say so."
- **The monitor itself** starts nothing unless you turn on one of two things: [work on your Console credit](docs/GUIDE.md#work-on-your-console-credit), where it starts tasks that fit, paid with your own key from Anthropic's Claude Console (the only kind of key it takes), and `autoGate`, where it starts the next batch gate and merge.
- **Nothing** deploys, pushes or publishes by itself. AgentDesk also does not record every tool call; for full traces, use an observability tool beside it.

<img src="docs/images/panel-credit-en.webp" width="480" alt="The Claude Console credit panel, turned on: the key is saved, $14.20 of the $50 limit for this key is spent, at most 2 tasks at once, and 3 of every 10 tasks go to the credit (Share)">

While tasks run on your credit, a bar under the **Needs you** box says how many run and how many results wait for review, with **Stop all**. The runs show under Live operations with a credit badge (a key) and their cost.

<img src="docs/images/credit-run-en.webp" width="860" alt="Work on Console credit in progress: the bar with Stop all, and the rows that run on credit with a key under Live operations">

### What keeps you safe

In a project you set up, these guards act by themselves. Each reads what Claude is about to do; they guard against mistakes and are no security boundary.

| Guard | What it does | When | To change it |
| --- | --- | --- | --- |
| **Edit guard** | Refuses the coordinator session's own `Edit`, `Write` and `NotebookEdit`, so the work goes to an agent with a TASK id. Its memory folder, plan files and its own scratchpad stay open | Always, in the coordinator session | `"editGuard": false` |
| **Branch guard** | Refuses a git command of Claude's that merges into, pushes, resets or rebases a protected branch, and any git command with `--no-verify` | Always | `protectedBranches` names the branches |
| **Git guard** | A git hook that refuses to move a protected branch to a commit without a passed full gate, whoever runs git | After `agentdesk guard install` | Delete the hook file |
| **Launch checks** | Refuse an agent over your number at once, the first build of a task whose recorded dependencies are not Done, a build on work that waits for a running task, an agent on a task your credit runs, and, while your credit comes first, a first build the credit would take | Always; the limit once you choose parallel work on or off | The gear's settings |
| **Kill and checkout guards** | Refuse a command that would kill a running gate's tests, or change the checkout it tests (`checkout`, `reset --hard`, `merge`, `commit`, `cherry-pick`, `revert` and the like) | While a gate runs | `gate.killGuard`, `gate.checkoutGuard`: `"warn"` or `"off"` |
| **Push guard** | Checks a push, pull request, release or publish of Claude's against your last message: it must ask for that kind of action in your own words. Warns by default; refuses only once set to block | Always | **Push guard** under the gear (on or off; disabled while block); block: `agentdesk push-guard block` |
| **Task cap** | Refuses a new task once as many tasks as your cap are open | Only with `taskCap.open` | Leave it unset |
| **End-of-turn checks** | Hold the coordinator's turn when a click or a question without a card would be missed, a result has not reached you (up to twice), ready work waits while nothing runs, a closing line calls a task done or merged against the record, or the reply is not in the monitor's language | Coordinator session | `coordinatorReminders`, `resultGuard`, `replyLanguage`: `false`; all with `AGENTDESK_SESSION_GUARD=0` |
| **Load guard** | When the load stays above three times the core count: refuses new agents, holds new gates, then slows, pauses and requeues this project's task test runs. Once the load has fallen it pauses and stops nothing more, and the page says when new work starts | Machine load in danger | `AGENTDESK_LOAD_GUARD=off` |
| **Machine lock** | One heavy test run at a time on this computer, across projects | Full gates and AgentDesk's own `npm test` | `gate.lanes.<lane>.machineLock` |
| **Janitor** | Closes leftover dev servers, headless browsers and test runs of this project, and removes merged, idle worktrees | With the monitor | `"janitor": { "enabled": false }` |

**The push guard.** A Bash hook checks each `git push` to a remote, `gh pr create`, `gh pr merge`, `gh release` and `npm publish` of the coordinator and its agents against your last message in that session: it must ask for that kind of action in your own words («انشر», «ادمج», "push it", "merge it"). By default it only warns, on the feed and in its log. It refuses only once it is set to block, with `agentdesk push-guard block` typed in your own terminal from the project folder; That command refuses when it sees that Claude Code or an agent runs it. The guard reads command text: it catches mistakes, it is not a lock. **Push guard** under the gear sets it on (warn) or off, except from block: then the switch is disabled, and only `agentdesk push-guard warn` (or `off`) in your own terminal lowers it. The rules are in the [reference](docs/REFERENCE.md#the-push-guard).

## How it works

<p align="center"><img src="docs/images/agentdesk-scene.webp" width="240" alt="A coordinator robot with a headset and two helper robots at a desk with progress bars, in front of a large monitor"></p>

**You talk to one Claude Code session, the coordinator. It only coordinates; agents do the work.** It starts an agent for each job, runs the gates, merges, and keeps the page up to date. Once the monitor runs, the plugin gives it a few lines on its role at every prompt and session start, and refuses its own file edits (`Edit`, `Write`, `NotebookEdit`; Bash is not stopped): the work goes to an agent with a TASK id. Sessions in a linked worktree are left alone. Its Claude memory folder, plan files and its own scratchpad folder stay open; `"editGuard": false` in `.claude/monitor.json` turns the refusal off ([settings](docs/REFERENCE.md)).

<img src="docs/images/how-it-works-en.webp" width="860" alt="You talk to the Claude Code session, the coordinator. It starts agents, which hooks record on the AgentDesk page, and sends updates and cards there. Your clicks go back to the session.">

**Which model?** A recommendation, not a requirement: run the coordinator session on Opus 5.6 at Medium effort. The coordinator picks each agent's model by the kind of work, for example a light model for a rename and a stronger one for a hard build. You choose the session's model and effort in Claude Code; AgentDesk cannot set them. [More in the guide](docs/GUIDE.md#which-model-for-which-work).

- **One config file**, `.claude/monitor.json`, turns AgentDesk on for a project. Without it the plugin does nothing there.
- **Hooks** record the agents and tell the session that it is the coordinator.
- **A skill** gives the session its working rules. Rules in your own `CLAUDE.md` come first, except that no file can allow a push, anything public, a permanent deletion, spending or anything else that cannot be undone without your typed words in the chat.
- **A watcher** in the session waits for your clicks and prints them there.

Each project has its own port and its own files, so several projects on one machine never mix. More in the [guide](docs/GUIDE.md#1-the-idea-in-five-lines).

## Works with

| Where | Details |
| --- | --- |
| ✅ Claude Code | In the terminal, and in the Code tab of the Claude desktop app |
| ✅ macOS, Linux | Developed on macOS. The full test suite runs on Ubuntu and macOS in GitHub Actions at every change; a Linux desktop has not been tried |
| ❌ Windows | Not supported. [Early trial (beta) and what does not work](docs/WINDOWS-BETA.md) |
| ❌ claude.ai web chat, cloud sessions | The page must run on the same machine as Claude Code |
| ❌ Codex, Gemini CLI, Cursor, Copilot | The plugin is built on Claude Code's own hooks and tools |

Any way of running Claude Code works: a subscription or an API key. AgentDesk costs nothing; the agents you run use your plan's limits or your API credit as always. If you turn on [work on your Console credit](docs/GUIDE.md#work-on-your-console-credit), those tasks are paid from it, up to a total that you choose for each key. If you give it only a share of the tasks, it does not step in when your plan is at its limit: it waits until the subscription starts a task again, or until you choose credit first.

## Privacy and safety

**Your data stays on your machine.** The server listens on `127.0.0.1` only. There is no telemetry and no update check, and the page loads nothing from the network. Two things touch it, and two more only if you turn them on:

- **The connection icon** sends one `ping` to 1.1.1.1 every 10 seconds. `"net": false` turns it off.
- **A problem report**, only if you choose to send one. The window shows what will be sent, with the diagnostics on a switch, a button opens a filled-in form on GitHub, and it is published only when you press Create there.
- **Work on your Console credit**, off until you turn it on. Each task's text and the project files it reads go to Anthropic, and such tasks then start by themselves ([SECURITY.md](SECURITY.md#work-on-console-credit)).
- **The remote gate**, off until you turn it on (`gate.remote`) or run `agentdesk remote-gate check`. Each merge sends the merge commit, with the whole history of the repository, over `ssh` to the server you named, and gets the test log back. That server can read all of it ([how it works](docs/REFERENCE.md#the-remote-gate)).

### What the plugin does in your sessions

A plugin runs code on your machine, so here is what it does. In a project without `.claude/monitor.json` the hooks do nothing.

- **Reads** what Claude Code hands to its hooks (messages, tool calls, when agents start and stop), to follow agents and background jobs and to notice a question that has no card. For each answer of the model it takes the token counts and the model's name, not the text; in a project without a monitor it drops them at once. It never opens Claude Code's session files. From your message it saves only the time, never the text.
- **Adds** one line with a row key to the prompt of each agent it records (in auto mode, to what the agent is told at its start), and reminders to the session. The coordinator session also gets its role lines and the line about your reply language at each prompt, at session start and in the summary of a compaction. At the end of a turn it can hold Claude: once when a click or a question without a card would be missed, up to twice when a result has not reached you, once when ready work waits while nothing runs, and once when the reply is not in the monitor's language. `AGENTDESK_SESSION_GUARD=0` turns off the role lines, the reminders and those holds for a session.
- **Refuses** what [What keeps you safe](#what-keeps-you-safe) lists: the coordinator's own file edits, git commands onto a protected branch, launches over your limits, a new task over your cap, and, while a gate runs, a command that would kill its tests or switch its checkout. Each has its switch there.
- **Stores** plain files in the project's `.monitor/` folder: agents and background jobs with a one-line description, updates, cards, test results and token counts. Never your prompts or Claude's answers in full. It also keeps one entry in `.claude/launch.json`, so that the desktop app can show the page.

**The full list is on the [plugin's own page](plugin/README.md#what-the-plugin-does-on-your-machine)**: every hook, file, program and network use, and which commands may need to run outside the sandbox and [who approves that](plugin/README.md#the-sandbox). See also the [privacy policy](PRIVACY.md).

### Know the limits

AgentDesk is a tool for one user, not a security boundary. **A click is a convenience, not proof that it was you**: any program running under your user could make one. Keep deletions, spending and production changes behind words you type in the chat, and say so in your `CLAUDE.md`.

Details are in [SECURITY.md](SECURITY.md), the [full hook list](docs/GUIDE.md#9-hooks-what-fires-when) and the [known issues](docs/KNOWN-ISSUES.md).

## Update or remove

To be told about new versions, open [the repository](https://github.com/m-desouki/AgentDesk) on GitHub and choose **Watch** > **Custom** > **Releases**.

**Automatic, turned on once.** In a Claude Code session type `/plugin`, open the **Marketplaces** tab, choose `agentdesk` and turn auto-update on. It is off by default for every marketplace that is not Anthropic's, and a plugin's author cannot turn it on for you. From then on Claude Code fetches new versions in the background. They load the next time you start Claude Code, or at once with `/reload-plugins`.

**By hand.** In a terminal, from your project's root:

```bash
claude plugin update agentdesk@agentdesk
```

If it answers that you already have the latest version and the [changelog](CHANGELOG.md) shows a newer one, run `claude plugin marketplace update agentdesk` first.

Then restart Claude Code, or type `/reload-plugins`.

**Either way, restart the monitor too.** A monitor that is already running keeps the old version until you run `/agentdesk:stop` and then `/agentdesk:start`.

What changed is in the [changelog](CHANGELOG.md). To remove it, delete your Console key first if you saved one, then see [Uninstalling](docs/GUIDE.md#11-several-projects-upgrading-uninstalling).

## Documentation

| I want to | Read |
| --- | --- |
| Set it up step by step, tour the page, fix a problem | [Guide](docs/GUIDE.md) |
| Look up a setting, a command or a tool | [Reference](docs/REFERENCE.md) |
| Know which names will not change until 2.0.0 | [Stability](docs/REFERENCE.md#7-stability) |
| Know what the janitor may close, and turn it off | [Janitor](docs/JANITOR.md) |
| Know how tokens are counted | [Token usage](docs/USAGE.md) |
| Try the demo or change the code | [Contributing](CONTRIBUTING.md) |

Found a problem or have an idea? Use **Report a problem** under the gear at the top of the page, or [open an issue](https://github.com/m-desouki/AgentDesk/issues/new/choose).

## Licence

[MIT](LICENSE). Icon notices are in [THIRD_PARTY.md](THIRD_PARTY.md). AgentDesk is an independent project, not affiliated with or endorsed by Anthropic.
