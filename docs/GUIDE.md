# AgentDesk guide

[العربية](ar/GUIDE.md) · [README](../README.md) · [Reference](REFERENCE.md)

Everything about using AgentDesk, in the order you meet it. For the exact list of config keys, commands and tools, see [REFERENCE.md](REFERENCE.md).

## Contents

1. [The idea in five lines](#1-the-idea-in-five-lines)
2. [First-time setup](#2-first-time-setup)
3. [A tour of the page](#3-a-tour-of-the-page)
4. [The life of a task](#4-the-life-of-a-task)
5. [Cards and clicks, end to end](#5-cards-and-clicks-end-to-end)
6. [Gates](#6-gates)
7. [The janitor and the kill guard](#7-the-janitor-and-the-kill-guard)
8. [Token usage](#8-token-usage)
9. [Hooks: what fires when](#9-hooks-what-fires-when)
10. [The state folder, file by file](#10-the-state-folder-file-by-file)
11. [Several projects, upgrading, uninstalling](#11-several-projects-upgrading-uninstalling)
12. [Limits and known issues](#12-limits-and-known-issues)
13. [Troubleshooting and FAQ](#13-troubleshooting-and-faq)
14. [Glossary](#14-glossary)

## 1. The idea in five lines

- You (the **owner**) talk to one Claude Code session, the **coordinator**. It does not write the code itself; it starts **agents** (subagents) for the work. It answers a simple fact itself and sends an agent for a question that needs investigation or judgement, and its reply says which of the two it was.
- AgentDesk runs a small **server** on your machine for the project and serves one **page**. You follow the page, not the chat.
- The plugin's **hooks** record every agent. The coordinator uses the plugin's **MCP tools** to post updates and to ask you things on **cards**.
- Your clicks on cards are written to a file. A **watcher** inside the session prints them, and the coordinator acts on them.
- A **janitor** closes what agents leave behind. A **gate** runs the project's tests, and the main branch moves only to a merge commit whose full gate passed.

Everything lives in plain files in the project's **state folder**. There is no database and no account.

## 2. First-time setup

Each step lists what you should see. Paths are examples: the repository is at `~/tools/agentdesk` and the project at `~/code/my-app`.

### Step 1. Check the requirements

```
claude --version
node --version
git --version
command -v ps lsof
backlog --version
```

Node.js must be v22 or newer, and `command -v ps lsof` prints two paths. Anything missing: [install what is missing](#install-what-is-missing). `backlog --version` is optional: 1.55.3 or newer.

| | Needed | Tested with |
| --- | --- | --- |
| Claude Code | A recent version with plugin support: plugin hooks, a plugin MCP server, and Bash background commands | 2.1.145, 2.1.286, 2.1.312 (macOS), 2.1.326 (Linux) and 2.1.355. Nothing older than 2.1.145 was tried. Counting tokens needs 2.1.287 or later (2.1.286 in the desktop app). Older versions tell the hooks less: see [section 9](#9-hooks-what-fires-when) |
| Node.js | 22 or later | 22 and 26 |
| git | Any recent version | 2.56 |
| System | macOS or Linux. Windows is not supported; there is an [early trial (beta)](WINDOWS-BETA.md) with what does not work | Developed on macOS. On Linux: see [what was tried](#12-limits-and-known-issues) |
| `ps`, `lsof` | On the PATH. macOS: `/bin/ps` and `/usr/sbin/lsof`, part of the system; if the check fails, see [macOS](#macos) below. Linux: some installs, and most container images, need the packages `procps` (Fedora and RHEL: `procps-ng`) and `lsof`. BusyBox's own `ps` is not enough | procps 4.0 |
| Backlog.md | Optional: tasks, decision cards and suggestions. The feed, agents, step cards, gates, janitor and usage work without it | 1.55.3 and 2.0.5 |

AgentDesk itself is light: one small Node.js server, one watcher, and plain files. The watcher looks every 30 seconds whether a gate was killed, and does a full cleanup round every 5 minutes. How strong a machine you need depends on how many agents you run and on your project's own tests.

Optional programs. Without one, only the thing it does is missing:

| Program | What it does | Where it comes from |
| --- | --- | --- |
| A web browser on the same machine | Shows the page. The Claude desktop app has one built in | Already on most desktops |
| `ping` | The internet connection icon | macOS has it. Debian and Ubuntu: `iputils-ping`. Fedora and RHEL: `iputils` |
| `caffeinate` | Keeps a Mac awake while a gate runs | Part of macOS |
| `systemd-inhibit` | The same on Linux | Part of systemd |

`curl` is needed only by some of the install commands below; AgentDesk does not run it.

#### Install what is missing

Copy only the blocks for what is missing. After installing Claude Code, run `claude` once and sign in ([account requirements](https://code.claude.com/docs/en/setup#authenticate)). Then run the check above again.

#### macOS

Claude Code, with its [official installer](https://code.claude.com/docs/en/setup), and its folder added to the PATH:

```bash
curl -fsSL https://claude.ai/install.sh | bash
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc && source ~/.zshrc
```

git comes with Apple's Command Line Tools. A window opens; let it finish:

```bash
xcode-select --install
```

Or, with Homebrew: `brew install git`.

Node.js is not part of macOS. Download the macOS installer (.pkg) of an LTS version from [nodejs.org](https://nodejs.org/en/download) and open it. Or, with Homebrew:

```bash
brew install node
```

No Homebrew yet? Its [official command](https://brew.sh/) installs it; at the end, run the lines it prints under "Next steps":

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
```

`ps` and `lsof` are part of macOS (`/bin/ps`, `/usr/sbin/lsof`). If `command -v` does not print them, a folder is usually missing from your PATH:

```bash
echo 'export PATH="$PATH:/usr/sbin:/bin"' >> ~/.zshrc && source ~/.zshrc
```

Only if `ls /usr/sbin/lsof` says the file is not there, install `lsof` with Homebrew, which does not put it on the PATH by itself:

```bash
brew install lsof
echo "export PATH=\"\$PATH:$(brew --prefix lsof)/bin\"" >> ~/.zshrc && source ~/.zshrc
```

There is no `procps` package to install on macOS.

#### Debian and Ubuntu

git, `ps`, `lsof`, and `curl` for the two installers:

```bash
sudo apt update
sudo apt install -y curl ca-certificates git procps lsof
```

Claude Code, with its [official installer](https://code.claude.com/docs/en/setup), and its folder added to the PATH:

```bash
curl -fsSL https://claude.ai/install.sh | bash
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc && source ~/.bashrc
```

Node.js 24. The `nodejs` package of your distribution can be older than 22, so this takes it from [NodeSource](https://github.com/nodesource/distributions). Then `node --version` must print v24:

```bash
setup="$(mktemp)" && curl -fsSL https://deb.nodesource.com/setup_24.x -o "$setup" && sudo bash "$setup" && sudo apt install -y nodejs
```

As root (usual in a container), leave out `sudo`. On other Linux distributions, install the same programs with your package manager, and Node.js from [nodejs.org](https://nodejs.org/en/download).

#### Fedora and RHEL

git, `ps` and `lsof`. `curl`, which the two installers use, is already there (do not add it: on RHEL it conflicts with `curl-minimal`):

```bash
sudo dnf install -y git procps-ng lsof
```

Claude Code, with its [official installer](https://code.claude.com/docs/en/setup), and its folder added to the PATH:

```bash
curl -fsSL https://claude.ai/install.sh | bash
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc && source ~/.bashrc
```

Node.js 24. The `nodejs` package of your distribution can be older than 22, so this takes it from [NodeSource](https://github.com/nodesource/distributions). Then `node --version` must print v24:

```bash
setup="$(mktemp)" && curl -fsSL https://rpm.nodesource.com/setup_24.x -o "$setup" && sudo bash "$setup" && sudo dnf install -y nodejs
```

As root (usual in a container), leave out `sudo`. On other Linux distributions, install the same programs with your package manager, and Node.js from [nodejs.org](https://nodejs.org/en/download).

#### If `npm install -g` says permission denied

With Node.js from NodeSource, `npm install -g` (used for Backlog.md in step 5) fails with `EACCES`. Do not add `sudo`. Give npm a folder of your own, as [npm's guide](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally) does:

```bash
npm config set prefix ~/.local
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc && source ~/.bashrc
```

The macOS installer from nodejs.org can give the same error: use the same two commands with `~/.zshrc` in place of `~/.bashrc`.

### Step 2. Add the plugin to your project

From the project root, in a normal terminal (not inside a session):

```
cd ~/code/my-app
claude plugin marketplace add m-desouki/AgentDesk --scope local
claude plugin install agentdesk@agentdesk --scope local
```

Expected: the first command reports that the marketplace `agentdesk` was added, the second that `agentdesk` was installed. `.claude/settings.local.json` in the project now declares the marketplace and enables `agentdesk@agentdesk`.

Scopes: `local` is this project on this machine; `project` writes `.claude/settings.json`, which is shared with the repository; never use `user`, because a monitor belongs to one project. Without `--scope`, `marketplace add` uses your user settings.

What the plugin's hooks read, change and refuse is in the [plugin's page](../plugin/README.md#what-the-plugin-does-on-your-machine) and [section 9](#9-hooks-what-fires-when).

### Step 3. Optional: the command in your own terminal

You can skip this: the four slash commands and Claude itself need nothing more. The plugin puts no command on your PATH. It is a script inside the plugin's folder, and Claude is told its full path at session start. To use it in your own terminal too, add this line to `~/.zshrc` or `~/.bashrc` and open a new terminal:

```
agentdesk() { node "$(ls -t ~/.claude/plugins/cache/*/agentdesk/*/cli/agentdesk.js | head -1)" "$@"; }
```

It runs the version installed last, so it keeps working after an update. **Wherever this guide shows `agentdesk <command>`, it means this function.** Without it, use the full command that `/agentdesk:status` prints on its `command:` line. If you moved Claude Code's folder with `CLAUDE_CONFIG_DIR`, put that folder in place of `~/.claude`.

To try the demo or to work on the code, clone the repository outside your project:

```
git clone https://github.com/m-desouki/AgentDesk.git ~/tools/agentdesk
```

Nothing to install or build: it has no dependencies. Its command is `node ~/tools/agentdesk/plugin/cli/agentdesk.js <command>`. To install the plugin from the clone, give `marketplace add` the folder `~/tools/agentdesk` in place of `m-desouki/AgentDesk` in step 2. To try it for one session without changing any settings: `claude --plugin-dir ~/tools/agentdesk/plugin`.

To look at the page without a project of your own, run `node scripts/make-demo.js /tmp/agentdesk-demo --language en` in the clone, then the two lines it prints.

### Step 4. Give the project a monitor

Start a session in the project (a new one, if it was open during step 2) and run:

```
/agentdesk:init my-app 6400
```

`my-app` and `6400` are examples: choose any name, and any free port number from 1024 to 65535 that no other project's monitor uses. Both are optional: `/agentdesk:init` alone takes the folder's name and the first port from 6400 that is free and that no other project of yours holds, and prints them.

or, in a terminal in the project root:

```
agentdesk init --name my-app --port 6400 --language en
```

Expected output of the command:

```
created "/Users/you/code/my-app/.claude/monitor.json"
browser pane: added the "monitor" entry in .claude/launch.json (Claude desktop app: open it beside the chat)
added .monitor/ to .gitignore: git leaves the monitor's state out (committing that file is yours)
existing work: none found, the page starts empty
tasks: this project has no Backlog.md folder. Tasks, decision cards and existing work recorded as tasks need it: `npm install -g backlog.md`, then `backlog init` here, best before the first start
state will live in "/Users/you/code/my-app/.monitor"
next: /agentdesk:start in a session, or node "/Users/you/.claude/plugins/cache/agentdesk/agentdesk/<version>/cli/agentdesk.js" start
optional: Claude Code asks before Claude uses the monitor's tools and before it waits for your clicks again. To allow only these two, add to .claude/settings.local.json (the second rule names this version: after an update, change the version in it, or Claude Code asks about the wait again):
  {"permissions":{"allow":["mcp__plugin_agentdesk_monitor__*","Bash(node \"/Users/you/.claude/plugins/cache/agentdesk/agentdesk/<version>/cli/agentdesk.js\" watch --once)"]}}
```

and the file:

```json
{
  "name": "my-app",
  "port": 6400,
  "language": "en",
  "repo": ".",
  "stateDir": ".monitor/state",
  "gate": { "lanes": { "full": { "command": "npm test" } } }
}
```

`/agentdesk:init` picks the language you write in. In a terminal, without `--language`, `init` writes `"language": "en"`; add `--language ar`, or change the value to `ar`, for an Arabic default. Edit the file now if your tests run with another command, or if the git checkout is in a sub-folder (`repo`). If your main branch is not called `main`, set both keys, for example `"mainBranch": "master"` and `"protectedBranches": ["master"]`: the second does not follow the first, and without it `agentdesk merge` refuses on `master`, and the branch guard protects only `main`. Every key is in [REFERENCE.md](REFERENCE.md#1-the-config-file). In a git project `init` also adds the line `.monitor/` to `.gitignore` (it makes the file when there is none), so git leaves the monitor's state out; committing that file is yours. It adds nothing when git ignores the folder already or there is no git repository.

The two `optional:` rules end most permission questions after the setup. Without them Claude Code asks the first time Claude uses each of the monitor's tools, and again when it goes back to waiting for your clicks: `/agentdesk:start` may start that wait without asking for that turn only. `init` writes nothing into your settings. To use the rules, add them to `.claude/settings.local.json` beside what is there (`claude plugin install` has already written to it):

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

- `mcp__plugin_agentdesk_monitor__*` allows the monitor's own tools. They work on this project's cards, tasks, decisions, updates, agent rows and records, and read its token counts. In a [bound session](#one-session-for-another-projects-monitor) they do so for the other project. The star covers every tool of this monitor, also one that a later version adds.
- The `Bash(…)` rule allows one exact command, the one that waits for your clicks and prints them. Copy the path from your own `init` output. It holds the version: after an update, change the version in the rule. Until then Claude Code asks about the wait again; nothing breaks. Do not put a `*` in its place: it would also match other AgentDesk commands, such as `stop`. `init`, `start`, `restart`, `stop`, gates and every other command still ask, also from the slash commands; [a rule of your own](#the-command-sandbox) can end that.

In a project with history the `existing work:` line counts what was found, and the first session records it ([step 7](#a-project-that-already-has-work-under-way)).

`init` refuses a port that is in use, the home folder or a folder around it, a folder inside another monitored project, a folder that contains one, and a project that is set up already.

**Commit `.claude/monitor.json`?** Yes, if others work on the project or you clone it elsewhere: it holds the name, the port and the gate command, and no secret. The port must then be free on every machine. Leave it out of a public repository when it names hosts of yours (`remoteHosts`). Never commit `.monitor/`. **`.claude/launch.json`** can go either way: commit it if it has entries of your own. The one AgentDesk adds is only the page's address, and `start` writes it again where it is missing. An entry of your own, also one named `monitor`, is never changed.

A key in `monitor.json` that AgentDesk does not know has no effect. `start`, `status` and a second `init` name it, with the known key it looks like.

### Step 5. If you want tasks and decision cards: Backlog.md

AgentDesk reads tasks, decisions and suggestions from [Backlog.md](https://github.com/MrLesk/Backlog.md) files in the project's `backlog/` folder. If the project has none yet:

```
npm install -g backlog.md
backlog init
```

`npm install -g backlog.md` installs the newest version, which is right for a new project. Use `npm install -g backlog.md@1.55.3` only for a project already on version 1 that is not ready to be upgraded: see the paragraph on version 1 below. If `npm` says `permission denied`, see [the fix](#if-npm-install--g-says-permission-denied).

`backlog init` asks a few questions. It creates the `backlog/` folder and, if you choose agent instructions, a file for them such as `AGENTS.md`; with `--defaults` it creates `AGENTS.md` without asking.

**A project that already uses Backlog.md 1.** Version 2 upgrades the project's files at the first `backlog` command, without asking, and a click on the page can be that command. Commit the `backlog/` folder first, then run `backlog task list` yourself. It moves finished tasks from `backlog/archive/tasks/` to `backlog/completed/`, turns a task's `project` into a label, and rewrites its own section in `AGENTS.md` and `CLAUDE.md`. Use one version for a project: 1.55.3 does not find the decisions that version 2 made. Version 2 also has no MCP server any more; AgentDesk never used it.

The project does not have to be a git repository (`backlog init --no-git`): tasks, cards and agents work the same, and only branches, merges and worktrees are missing.

Without Backlog.md everything else still works; the page just has no task lists, and `agentdesk card decision` answers `backlog decision create failed: "No Backlog.md project found"`.

### Step 6. Start it

In the session run `/agentdesk:start` (it also arms the watcher of step 7), or in a terminal:

```
agentdesk start
```

Expected output:

```
project my-app ("/Users/you/code/my-app")
server started (pid 24967)
janitor watcher started (pid 25021)
monitor: http://127.0.0.1:6400
browser pane: has the "monitor" entry in .claude/launch.json (Claude desktop app: open it beside the chat)
button watcher: run `node "/Users/you/.claude/plugins/cache/agentdesk/agentdesk/<version>/cli/agentdesk.js" watch --once` with Bash run_in_background (it must print into this session); run it again after each batch
```

Open `http://127.0.0.1:6400`. A new project shows "To begin, ask Claude in the chat to start an agent; it appears here by itself" and "No updates yet". Without a `backlog/` folder, **Remaining** says what tasks and decision cards need.

Check it at any time:

```
$ agentdesk status
project:  my-app
root:     "/Users/you/code/my-app"
config:   "/Users/you/code/my-app/.claude/monitor.json"
state:    "/Users/you/code/my-app/.monitor/state"
url:      http://127.0.0.1:6400
server:   running (pid 24967)
janitor:  running (pid 25021)
command:  node "/Users/you/.claude/plugins/cache/agentdesk/agentdesk/<version>/cli/agentdesk.js" <command>
requests: 0 open, 0 stale
```

A `PORT CONFLICT` line means something else holds the port. AgentDesk never stops another program: pick another port in the config. `agentdesk status` exits with 0 only when this project's server runs (1: it runs but its page does not answer or its code folder is gone, 3: port conflict, 4: not running), so a script can check it.

After an update, `start` and `status` also say when the running server is older than the plugin, with both versions and the command that restarts it. In a session `/agentdesk:start` restarts it for you, only when no gate or deploy is running. Nothing else restarts it by itself.

A session that was open during the update keeps the version Claude Code loaded when it started. When that is older than the running server, the session is told once, at its start, at your next message or with `monitor_status`, to reopen Claude Code (in a terminal, `/reload-plugins` does it too). Only sessions that loaded this version or a later one can say it.

### Step 7. Open a session and arm the watcher

Start Claude Code in the project (`claude`, or the desktop app's Code tab). At session start the plugin tells Claude that the project has a monitor, whether its server is up, and how your clicks reach the session. Then type:

```
/agentdesk:start
```

From then on the session coordinates: it gives the work to agents, starts recorded tasks that nothing blocks, and asks you on cards. If you do not type it, agents are still recorded, Claude is still told at your first message to arm the watcher when none is running, and a question without a card is still caught at the end of the turn. The way of working then comes only when Claude loads the `coordinator` skill by itself, and the page does not open beside the chat until then.

The command starts the server if needed and arms the watcher: `agentdesk watch --once` as a background Bash command. It has no time limit; it waits until you click or the running work changes ([what wakes it](#5-cards-and-clicks-end-to-end)), prints the news and exits, and that exit wakes the coordinator. The coordinator picks the requests and runs it again, and arms it again after every context compaction. Clicks made in between are not lost: the next watcher prints them as `OPEN`.

#### The command sandbox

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

After a refusal, what the table above lists does not happen. Agent rows and cards are still recorded. Without a running server there is no page and no clicks. You can run the command yourself in [your own terminal](#step-3-optional-the-command-in-your-own-terminal), outside Claude Code's sandbox.

#### A project that already has work under way

When `init` found history, `start` and the note at session start say that the existing work is not recorded yet. Agents that are still running show on the page at once, without being recorded, and the page carries a line until `agentdesk survey --done`. The coordinator then does this once, before anything new:

1. It writes down what your conversation was doing before the setup. An agent looks at the rest with `agentdesk survey`, which only reads: open Backlog.md tasks against git, unmerged branches, worktrees, uncommitted changes, stashes, and plan files such as `TODO.md`. In a folder without git it reads the tasks and the plan files, four folders deep. Nothing is fetched, and files that git ignores are not opened.
2. It records about 15 tasks at most, each with its evidence (a branch, a line of a plan file) and its real status. Old branches (no commit for 30 days) are one task together, `To Do`: they have commits, but nobody is on them.
3. It opens a card only where you are needed: work that stopped on a decision, the older leftovers (one card for all of them), and statuses in your backlog that git contradicts or that nothing shows, such as a task `In Progress` with no branch. It does not change those statuses itself. A merged branch is matched to a task only when the task names it. To drop a leftover archives its task; its branch, changes and stash stay until you ask for their deletion in words.
4. One line under "Recent changes" says what was found and recorded.

Nothing is started, merged, deleted or committed in this step. Afterwards the coordinator goes on with what was under way: what the conversation was on, and branches with a commit in the last 30 days. Everything older, with the `To Do` tasks you had before, waits for your answer on the leftovers card; new tasks among it carry the label `later`.

Without Backlog.md the tasks cannot be stored. You then get one line and one step card with what was found and how to add Backlog.md; click **I did it** on it afterwards and the work is recorded.

To do it at any other time, also in a project set up before this existed, ask the coordinator to "record the existing work". Each task names its evidence, so what is recorded already is not recorded twice.

### Step 8. Try the loop once

Ask the coordinator to post an update and open a card, or do it from a terminal:

```
$ agentdesk feed "Hello from the walkthrough" --kind info
feed: posted 3f04bcc4199c

$ agentdesk card action-open '{"id":"renew-key","title":"Renew the staging API key","detail":"Create a new key in the provider dashboard."}'
card: user action renew-key is open
```

The line appears under "Recent changes" within 5 seconds and in the **Needs you** box at the top of the Work page. Click **I did it** on its line. The watcher prints one line into the session:

```
NEW 5f0c2a9b7d1e4c33 user_done renew-key
```

and the coordinator answers it (`monitor_request_close` with `picked`, then `done`) and closes the card if your click has not already (`monitor_user_action_done`; Done and Skip close it themselves).

Then ask the coordinator to start a small agent with the task id at the start of its description (`TASK-12 …`). Its row appears under "Live operations" by itself and turns to done when it hands back.

### Step 9. Tell the coordinator how you work

The plugin ships a `coordinator` skill with the general procedure. Your own rules belong in the project's `CLAUDE.md`: the language to write in, which model for which work, and above all **what else needs your typed OK in the chat** and can never be approved by a click (schema changes, production settings). `CLAUDE.md` wins over the skill, with one exception: it can add to what needs your typed words, never take from it (see the last point below).

What the skill already asks of every coordinator, so you need not write it:

- It starts a recorded task by itself once nothing blocks it, a backlog you had before included. How many agents work at once, and a pause, are [settings of the page](#how-many-agents-at-once-and-a-pause). To decide each start yourself, write in `CLAUDE.md`: "Do not start recorded tasks until I say so." It does not start an idea (a draft), a task labelled `needs-decision`, or a visual change before you approve a picture of it. A task that waits says what it waits for.
- A small fault it or an agent finds in the files a task touches is fixed in that task, and what a reviewer says to fix goes back to the same builder. A fault makes a new task in the backlog, in the same turn and with the evidence, only when it affects your real use (a wrong result, a false block, lost data, security) and cannot be fixed in the current task or joined to an open one; what of one hand-back's leftovers earns a task goes into one grouped task (or joins an open one). Nits and wording are dropped, with the reason said. A new task is then done like any ready task, in the order of [Ready now](#ready-now). For a fault in AgentDesk itself it points you to the page's report button.
- It keeps each task's status current, and closes a card once its matter is settled, also when you answered in the chat.
- It has an agent check a thing before asking you to, and writes cards you can answer without asking back.
- A review also tries the change in use. An answer that corrects an earlier one says so.
- A push, a change to anything public, a permanent deletion, spending and anything else that cannot be undone wait for your typed words in the chat; a click is not enough. **No file can allow them, `CLAUDE.md` included**: an agent or a run on your Console credit can edit any file of the project, so a line there is no proof that you wrote it. (Older versions let `CLAUDE.md` allow them.)
- Before an agent's result reaches you, the coordinator looks at it itself (the diff, the files or the pictures) and gives its own view beside the agent's, saying whose is whose and what it did not check.
- Before it says that two tasks can run at the same time, it compares the files they change (`git diff --name-only` of their branches); a gate waits while the machine's load is high or an agent runs a full test suite. A high load holds gates and full test suites only: new builds, reviews and fixes still start. A load in danger (above three times the core count) also refuses new agents.

#### Which model for which work

A recommendation, not a requirement:

- **The coordinator session:** Opus 5.6 at Medium effort. You choose both in Claude Code, for example with `/model` and `/effort`. AgentDesk cannot set the session's model or effort.
- **The agents:** the coordinator picks each agent's model by the kind of work and passes it when it starts the agent. The `coordinator` skill holds the table: Haiku for mechanical work, Sonnet for everyday work, Opus for big builds, Fable or Opus for big designs, security and hard builds. Your `CLAUDE.md` wins over it.

## 3. A tour of the page

The page is one operations and monitoring console. It asks the server for `/api/state` every 5 seconds (every second while the page is in view and a note you sent in the last 2 minutes, or a click of yours sent or changed in the last 2 minutes, waits on the coordinator; less often while the tab is hidden, and every 2 seconds for the test view while a gate runs). It fills the window: the columns share the height, and the list panels grow and scroll inside themselves, so a tall window shows more rows. Nothing on it is editable except the buttons described here. Every fact is shown once.

The page is dark or light with no switch, in the Claude app's own warm greys and cream, and follows the browser's `prefers-color-scheme`. Only accents carry colour: amber, green, red and the model badges. The Arabic text is Modern Standard Arabic; task ids (`TASK-n`), branch and model names stay as they are.

<img src="images/monitor-en.webp" width="860" alt="The page">

### Header

The header is one row: the icon and the project's name, the tabs (Work, Feed, Agents), the tools (all tasks, archive, search, suggestions), and at the end one compact group of the where chip, the gear and the language switch. When a narrow window cannot hold it, the gaps close and the inactive tabs keep only their icon.

| Item | What it shows | Where the data comes from | Click |
| --- | --- | --- | --- |
| **Title** | The middle robot of the plugin's icon, which stands for `AgentDesk`, and in a window from 900 px the project (the `name` in the config). A `title` of your own stays in words beside the icon. The browser tab shows `AgentDesk - <project>`, with the waiting count in front | `.claude/monitor.json` | |
| **Where** chip | In the group at the end of the row. Three icons that always keep their place: **lit** (blue) when in use, **dim** when not. **Your machine**, shown as the logo of its system (macOS, Linux, Windows (beta)): a gate, tests, a dev server, a headless browser, a simulator or high load. **Cloud**: agents are thinking on the model's servers. **Wifi**: the internet connection, lit when it answers in under 150 ms with nothing lost; amber with a faded outer arc when it is slow or losing packets; red and crossed after 3 failed pings in a row; dim when the check is off or has no answer yet. `"net": false` in the config turns the check off | Process list as the janitor classifies it, `agents.json`; the connection part: a `ping` to 1.1.1.1 every 10 seconds | Tooltip says what is in use and what is not, what runs where, and the latency or how long the connection has been down |
| **Language** switch | Names the other language: one Arabic letter on an English page, `EN` on an Arabic one. It is the last item of the row (the left-most on an Arabic page). Its tooltip has the full name. The choice is kept in this browser (`localStorage`); the default is `language` in the config | | Reloads the page in that language |
| **Gear** | The settings and the report window, see [The gear](#the-gear). An amber mark on it: the browser blocks the notifications you turned on. A grey mark: the sound is muted. Its tooltip says which | | Opens the menu |
| **Tabs** | Work, Feed, Agents, at every width. Under 480 px the inactive tabs show only their icon | | Switches the view |
| **All tasks** | Icon and count of open tasks (any status but `Done`); the list shows every task | Backlog.md task files in the repo and its worktrees | Opens the list; a row opens its details |
| **Archive** | Icon, with no number: agents older than a few hours, and archived tasks, finished or cancelled | `agents.json`, `backlog/archive/tasks`, `backlog/completed` | Opens the list |
| **Search** (magnifier, or the `/` key) | Finds tasks, decisions and suggestions by id or by words, archived tasks and closed decisions included. Every word has to match; case, diacritics and Arabic letter forms do not matter; a bare number finds the id that ends with it | The state the page already has | A result opens its details |
| **Bulb** | Suggestions: icon and number, in the same plain style as the archive | Backlog.md drafts | Opens the suggestions panel |

What waits on you is not in the header: it is the [Needs you box](#the-needs-you-box) at the top of the Work page. Suggestions open from the bulb; `Esc` or a click outside closes the panel.

<img src="images/search-en.webp" width="560" alt="Search: the word order typed, and four tasks that match, each with its status and age">

<img src="images/all-tasks-en.webp" width="560" alt="All tasks: each task with its status, how long ago, whether it is merged, and its gate mark">

<img src="images/archive-en.webp" width="560" alt="The archive: archived agents with their task, model and result, and archived tasks">


If the page gets no answer for a minute, the icons of the **Where** chip turn grey and the [status bar](#the-status-bar) says so.

The browser tab's title starts with the number of cards waiting on you, for example `(3) AgentDesk - my-app`, and has no number at 0. A card you have clicked leaves the count at once, before the coordinator answers.

### The gear

The menu has three groups: **Work** (the first four rows: Pause new tasks, Work in parallel, Most agents at once, Push guard), **Spending** (Claude Console credit) and **Alerts in this browser** (notifications and sound).

<img src="images/panel-settings-en.webp" width="480" alt="The gear's menu in three groups. Work: pause new tasks, work in parallel, most agents at once set to 3, push guard on. Spending: Claude Console credit, $14.20 of $50. Alerts in this browser: desktop notifications and sound. At the foot: report a problem, help, and the version">

| Row | What it does | Where it is kept |
| --- | --- | --- |
| **Pause new tasks** | No new task starts until you lift it, see the same section | For this project, by the page's server |
| **Work in parallel** | Off until you turn it on, see [How many agents at once](#how-many-agents-at-once-and-a-pause) | For this project, by the page's server |
| **Most agents at once** | Plus and minus go one by one from 2 to 10; with the keyboard, the arrow keys. Faded while parallel work is off | For this project, by the page's server |
| **Push guard** | On (warn, the default) or off; disabled while block, which is set with `agentdesk push-guard block`. See [The push guard](#the-push-guard) | For this project, by the page's server |
| **Claude Console credit** | Off until you turn it on: the monitor starts tasks that fit by itself, paid with your own API key, up to a total for each key that you choose. The row shows what was spent of the limit, or why nothing starts, and opens a panel with the key, the limit and where work goes, see the same section | For this project, in `~/.agentdesk/credit`; the key in the system's store |
| **Desktop notifications** | Off until you turn them on: a new card waiting on you, a gate that failed, a deploy that finished. The browser asks for permission only when you turn this on. If the browser blocks them, the row says so and your choice is remembered: they work as soon as you allow them there. Nothing is shown while the page is in front and focused. `"notifications": false` in the config removes the row | In this browser |
| **Sound** | A beep for a new card that waits on you and for a failed gate | In this browser |
| **Report a problem** | A problem or a suggestion for the AgentDesk project | Opens the [report window](#a-report-about-agentdesk) |

Beside **Report a problem** at the foot of the menu, **Help** closes the menu and opens a short window on how to use the page; `Esc` or its close button closes it.

<img src="images/help-window-en.webp" width="560" alt="The Help window: what to watch, and a table of what each kind of card means and what to do">


`Esc`, a click outside or a second click on the gear closes the menu; so does switching to another tab. In a low window it scrolls.

Each row is one line. What it does in full is in its tooltip, and a screen reader reads it with the switch. A line appears under a row only when it matters now: new tasks are paused, the number of agents just went up, the browser blocks notifications, a choice could not be saved or read, work on your credit is held up, parallel work is off (the line under **Most agents at once** says that **Work in parallel** must be on to change the number), or work on your credit is on (**Subscription agents only, beside credit tasks.** under **Most agents at once**: the number counts the agents of your subscription only). The foot shows the version that runs.

### The status bar

The alerts that ask nothing of you are in one status bar under the tiles, on every tab; what asks you is a line of the [Needs you box](#the-needs-you-box). Closed, the bar is one 36 px line: first [what the coordinator does now](#the-now-line), then the health in small plain text: the first critical alert in red with a small count before it ("1 critical") when there is one, else "Healthy" in green. Off the Work page, while the work stops on a line of the box, it says "Needs you: the work stops on N things" in amber instead; on the Work page the box right under the bar says that, and the bar says it there only while the box is folded. When nothing needs you on the Work page, a muted "· Nothing needs you" follows. **Details N** sits at the end. The coordinator's words take the room the health leaves (an alert keeps up to half the bar). Where they do not fit, the steps before give way first and a cut ends in «…» at a word (inside a single long name); the words in full are then in their tooltip and on the first line under **Details**. When the monitor has not answered for a minute the health says "Disconnected" with the time of the last update. Its tooltip has the alerts and when the monitor last answered.

**Details N** or the health opens the list under the bar; **Hide** closes it. Open, it is one list: the critical rows first (a red bar at the start and a red tint), then the information rows. Every row is the same height and every button the same small size. The bar is closed on every page load: opened, it stays open while you stay on the page, and nothing of it is kept in this browser. The rows keep their own buttons: **View** jumps to the place, **×** hides a failure, **Open** opens «Ready now», **Show files** lists the coordinator's own edits.

What the rows are:

- **Critical:** the [alerts](#alerts) in red: a failed step, gate or side agent, the monitor not answering, results not delivered, the machine's load in danger (not once it [has fallen](#alerts) and the guard is only waiting);
- **Info:** what asks nothing (a task over its usual time, ready tasks not started, a credit run that ended at its cap, a high load), a guard turned off on purpose, [the role line and the status line](#the-role-line-and-the-status-line) and [Ready now](#ready-now).

<img src="images/top-strip-en.webp" width="860" alt="The status bar open: the failed build and the result that was not delivered in red on top, then the edit guard, the role line, Ready now and the last full gate">

### The Now line

At the start of the status bar, on every tab, a few words say what the coordinator is doing right now, so the page is never silent while work goes on. It reads the coordinator session's own hooks: nothing depends on the coordinator remembering to write it. It has no counts and no button: the Agents and Gate tiles say what else runs, and the Agents tile jumps to Live operations.

- **Busy:** «Now · Coordinator: waiting for GitHub checks on PR 23 · for 4 min», then the last two or three steps in faint text («before: opened a PR · pushed release-1.8.4»). A step is named by what the call does: push a branch, open, merge or wait for the checks of a PR, publish a release or to npm, run tests, merge, commit, start an agent for a task, write to an agent, update the monitor, wait, read files. Any other call shows the tool's name (for Bash, the program it ran) and how long it has run.
- **Between calls**, while the model thinks or writes: «working on your message · last step 40 s ago».
- **The coordinator's turn is over** but agents or a gate still run: «the coordinator waits for your message, for N min».
- **Nothing runs** (no open turn, no background wait, no agent, gate or credit run): «Nothing is running now · the coordinator waits for your message, for N min · last: …», the newest thing that ended.
- **No sign for 15 minutes** in an open turn (a session that crashed or was closed without its last event): the dot turns amber and the line says so.

A background command of the coordinator (`run_in_background`, `Monitor`) is a wait on the line until Claude Code reports it ended. What it cannot show: the model's thinking between calls, progress inside one long command (only its start and its time), the intent behind a command it does not know, and sessions not bound to this monitor. Only the coordinator session writes it: another session of the project (a second window, a worktree's) writes nothing. For Bash, Monitor, Agent and Task the hooks keep the first 1 KB of the call's input in `run/coordinator/` (only you can read it; what is written, edited or sent is never kept), and at each of your messages, each turn's end and the session's end it is reduced to the name of the step. The server masks secrets before anything reaches the page, and the page gets only the kind of step and short checked values such as a PR number, a branch or a TASK id. With no record (an older plugin) the bar says nothing about the coordinator and starts with the health.

### Health strip

Five cells in one row at the top of the Work tab, first on the page, above the status bar. Each has an icon, a label and one value. A cell is a button: it jumps to the part of the page that explains it.

| Cell | Value |
| --- | --- |
| **Agents** | How many agents are working (a dash when none works), with a thin bar that shows that number out of the most that may work at once (1 when parallel work is off). The tooltip says that limit in words and names each agent with its task and model. Background jobs (a gate, a deploy, a long command or a wait) and unclaimed edits in a worktree are not counted, and neither is an agent that delivered its report and only waits on a background command. An agent counts even when another one is on the same task, so the number can be higher than the running rows of Live operations. While work on your Console credit is on (your yes holds), the cell shows two halves: the robot with the number of working agents, and an amber key with the number of tasks running on the credit, a half at 0 dimmed. With a key saved and the work off, the key's half stays, dimmed, and says "off" |
| **Gate** | The running gate's id with its percentage and a thin bar. When none runs, the id of the last gate, with "passed", "failed" or "stopped" beside the label; a dash when there is no gate on record. A gate that waits for the machine or the load shows its id with "waiting" |
| **Deploy** | The label says where the deploy stands: **Deployed** with a green check, **To deploy** with the number of merged tasks that wait (the tooltip names them), or **Deploying** with a spinner. With no deploy on record it says **Deploy** with the latest release tag and its day (a `v*` tag whose content is in the main branch, a release squashed into one commit beside it included), else "Not deployed" |
| **Load** | The 1-minute load average with a bar and a mark where "high" starts (the machine's core count, or `scheduler.loadStart`). The cell turns amber when the load is high and red in danger (above 3 times the core count). Once the load has fallen under 0.8 times that danger line and the load guard is still waiting out its 2 minutes, the cell follows the reading again (calm, or amber when high), and the tooltip adds when new agents and tests start if the load stays low. The tooltip has the level, the 1, 5 and 15 minute averages, the cores and the gates that run. See [the load levels](REFERENCE.md) |
| **Usage** | What this project has used in all, in two figures. The robot: the tokens of its sessions since the monitor was activated here, without cache reads (input, output, cache write), in short form such as 222.9M; a dash before anything is counted. The amber key: the dollars of its tasks on your Console credit with the project's current key, since the first one with it, an estimate; the bill is in Console. It shows once a key is saved or something was spent, "$0.00" before the first task, and the tokens of those tasks are not in the robot's number. The tooltip has the full numbers and the dates. A click opens the **Model usage** panel on the Agents tab, which has today and the last 7 days too |

While a task runs on your Console credit, a bar under the «Needs you» box, above the columns, says how many run and how many results wait for review, with the button **Stop all**. It stops the running tasks, and nothing new starts on the credit until you turn it on again.

The page shows tokens, not dollars, except for work on your Console credit. See [section 8](#8-token-usage).

<img src="images/credit-run-en.webp" width="860" alt="Work on Console credit in progress: the bar with Stop all, and the rows that run on credit with a key under Live operations">

### The role line and the status line

Three grey info rows in the opened status bar: the role line, then «Ready now», then the status line.

**The role line** says how the coordinator keeps to its role since the monitor started: "Coordinator: handed out 12, edited files itself 0". Handed out counts the agents it started that went through. Edited files itself counts its own `Edit`, `Write` and `NotebookEdit` calls (refused ones marked) and Bash commands that write into the project. When that number is above 0, **Show files** lists the time, the tool and the file of each. The row stays grey information whatever the numbers: one edit is no alarm. Agents never count. `"roleLine": false` turns it off; the exact rules are in the [reference](REFERENCE.md#the-role-line).

<img src="images/role-line-en.webp" width="860" alt="The details of the status bar: the role line with its list of files open, Ready now with Open, and the last full gate">

**The status line** holds the two facts no work may skip: "Last full gate passed <time>" (or "Last full gate that passed: none yet"), from the ledger that `agentdesk merge` writes, and "Tasks: 14 of 20", the open tasks of the backlog against the cap of `taskCap.open`, or the number alone when no cap is set. A pass from an earlier day shows the day before the time. Point at the gate text, or move to it with Tab, to see the commit and the full date and time. `agentdesk status` counts the same way.

### Alerts

In the [status bar](#the-status-bar), one row per thing that needs attention, the critical ones first, each with a **View** button that jumps to its place. With nothing to show the bar says "Healthy" and its tooltip "Nothing needs attention". Alerts are computed on the page from the same state; an alert that asks you to act is a line of the [Needs you box](#the-needs-you-box), not of the bar. The kinds:

- a task step that failed, or a side agent that failed;
- a gate that failed, with the number of failed tests: for a day, and the full gate for as long as the main branch stands at that commit;
- a task running for more than twice its usual time, with the ratio ("×2.4 over its usual time"); several such tasks share one line. Side agents raise none;
- high machine load: an **Info** row when it is high and a **Critical** row in danger, while the **Load** cell turns amber or red. When the load has fallen under 0.8 times the danger line and the guard has not let go yet, the row is a grey **Info** row, not a Critical one: it says the load has fallen and at about what time new agents and tests start if it stays low, and the cell takes the colour of the reading. If the load rises again, the red row comes back;
- tasks or decisions that may be on disk and are not on the page: a backlog folder or file that cannot be read (the file is named), or a backlog in another folder than `backlogDir`;
- git missing, refusing the folder or giving no answer, so branches, merges and the task copies in worktrees may be missing (a folder that is simply not a git repository is no alert);
- work on your credit that stopped by itself, with the reason; **View** opens its panel in the gear;
- Claude Code waiting for your permission, or for your answer to a question, in the main session (in the **Needs you** box). A subagent's wait shows on its own row instead.
- the monitor not answering.

The server adds its own health list to the same lines (`health` in `/api/state`). A problem there shows only after it has lasted a minute, gets one line in the feed when it shows, and leaves by itself when it is over. Where a check cannot be sure it says nothing:

- the page does not work (red): the folder the server runs from was deleted by a plugin update; a page that is already open shows it, and `/agentdesk:start` restarts the server;
- the button watcher is down (red): no beat for 5 minutes, past the gap between two batches, while a coordinator session is at work (your message or a turn in the last 30 minutes); with nobody at work nothing is said. The line names the cause (the coordinator did not re-arm it) and the remedy: type any message to the coordinator, whose next prompt then asks it to re-arm the watcher, or run `/agentdesk:start` when its session is closed;
- results not delivered (red, one line naming the tasks): a TASK agent's result came back more than 10 minutes ago, has not reached you, and nothing was done on the task since (no newer run, no agent on it, no recorded wait); a reviewer whose verdict is recorded does not count;
- the janitor is not working (amber): its runs failed, or it did not run, for 30 minutes; turned off with `janitor.auto: false` it says nothing;
- ready tasks not started (amber, one line naming them): a task in «Ready now» whose build could start has waited 15 minutes, while a coordinator session is at work; not while work is paused, the agent limit is reached or the load is in danger, and never for a task with a recorded wait, a `needs-decision`, `later`, `hold`, `draft` or `mockup` label, a deferral, or `visual` without `mockup-ok`;
- the server was started inside the command sandbox (amber): it may not list processes, so some commands fail;
- the git guard in the repository is from another AgentDesk version (amber); a guard you turned off (`editGuard`, `resultGuard`, `coordinatorReminders`, `AGENTDESK_LOAD_GUARD=off`) is a grey **Info** row of the bar. You set it on purpose, so it does not turn the top line amber or red, and the bar still says healthy.

After the computer slept, every wait above counts from the wake, not from before the sleep: the janitor, the watcher and the coordinator stood still too.

Every line ends with when the problem began, as a clock time and how long ago; a line with no time on record shows when the page first saw it.

<img src="images/health-list-en.webp" width="860" alt="The status bar open with what the server found: a result not delivered in red on top, then the edit guard turned off on purpose, each with since when">

When only the schedule cannot be refreshed, a bar at the top says since when, and the figures that come from it (the gate figures) turn grey: they are old. After a minute without any answer the icons in the header go grey. The page goes on by itself once the server answers again; no reload is needed.

<img src="images/disconnected-en.webp" width="860" alt="The page without an answer: the status bar reads Disconnected with the last update, a bar on top says the schedule could not be refreshed, and the first red row says the monitor is not updating">


### Waiting for your permission

While Claude Code asks you before it runs something, the agent's row says «waiting for your permission» (for a question or a plan to approve, «waiting for your answer»), with the tool's name and how long ago; for the main session the line is in the **Needs you** box. It only shows it: you answer in Claude Code, and the monitor neither answers nor delays the prompt. Claude Code sends no event when you click Allow, so the line stays until the command ends. A wait that nothing ends is dropped after 12 hours. While it shows, the agent is not called stalled or silent. Needs Claude Code 2.1.335; a sandboxed command that asks for network access is not seen.

### Ready now

A grey info row in the opened status bar says what could start now: up to three marks (a build, a fix, a review, a task gate, a merge, the MAIN gate, a deploy) and how many there are in all. The line is for viewing only: it starts, merges and deploys nothing. When nothing is ready it says so quietly, and it is hidden when there is no open work.

When a build, fix or review is ready and has not started, the line also says why: new tasks are paused, parallel work is off, the agent limit is reached, or the machine load is very high. Otherwise it gives the free places, how many tasks need an agent, how long the oldest has been ready, and that the coordinator has not started them yet. A task that is held, or has a recorded wait, is not counted here.

Click it to open one page with three parts:

<img src="images/ready-now-en.webp" width="860" alt="The Ready now page: Can start now, Waiting on other work, and Room">

- **Can start now:** in order, each with its priority, why it is ready and how many tasks wait on it. What is closest to done comes first (a merge before a review, a review before a build; a fix counts as the step that failed; the deploy is last, it is yours to call), then the priority, then the number of tasks waiting on it, and only then who has waited longest. Work that nobody moved for over 6 hours is under a fold.
- **Waiting on other work:** each task and what holds it: an open dependency, a card or a decision of yours, a mockup that is not approved, a task you set aside or labelled `later`, two tasks that depend on each other, a status of your own such as `Blocked` or `Review`, the running MAIN gate, or work in the same area. The rule is the one **Remaining** uses, so the two agree, and **Ready to start** in the Needs you box counts the builds of this list.
- **Room:** the Opus and Fable agents working now, and the machine's load against its number of cores. A high load is a warning; it never empties the list.

It reads Backlog.md tasks. The `priority` field (`high`, `medium`, `low`) and these labels steer it:

| Label | Effect |
| --- | --- |
| `area:<name>` | The part of the project it touches: of two builds in one area, the second waits for the first (a ready one that nobody moved for over 6 hours holds none back) |
| `needs-decision` | Waits for your decision: not started, and work already begun stops before its next step (fix, review, merge, a result from your credit) until the label is taken off. Merged work goes on |
| `later` | Set aside: not started or taken further |
| `hold` | Waits before the merge and the deploy (one such task holds the deploy for all), and never starts on your Console credit |
| `mockup`, or `visual` without `mockup-ok` | Waits for an approved mockup: not built |

Once work is merged, its labels, cards and dependencies no longer keep it out of the MAIN gate or the deploy; only `hold` holds the deploy.

When a task becomes ready (its last dependency or recorded wait ended), the feed says «TASK-n is ready» once an agent could start it, the coordinator is told, and again every 5 minutes while it stays unstarted, and Remaining shows how long it has been ready without a start (`readyReminder`, on by default). With each of your messages and each agent's report the coordinator also hears how many agent places are free and what can start now. A step of yours that has no card can be recorded as the wait of its task (`--on owner`), and «Ready now» then leaves the task out. The coordinator gets the same list from `monitor_status` and decides what to start. What the list itself does is set by the [`scheduler` keys](REFERENCE.md#scheduler); `"mode": "off"` removes the line. `agentdesk ready-stats` says how well the list matched what really started in the last 14 days.

### How many agents at once, and a pause

The settings under **Work** in the gear's menu, for this project, tell the coordinator how much to start. The page's server stores them; Claude reads them with `monitor_status`, and a session that is idle hears of a change through the button watcher.

- **Work in parallel:** off by default, which means one task after another. Turned on, at most 2 to 10 agents work at once (2 unless you change it); while it is off the number shows faded and cannot be changed. The coordinator fills the free places with tasks that suit each other. Tasks that may touch the same files run one after the other. Every working agent counts, reviewers too; background jobs and gates do not. More agents at once use your plan's limits faster and load the computer more. Lowering the number stops nobody: the agents already at work go on. Once you have chosen here, by turning parallel work on or off or by the number, it is a real limit: an agent that the main session starts over it is refused (with parallel work off the limit is 1), and the coordinator is told who works, and waits or ends a finished one. A pause alone sets no limit. Agents that an agent starts itself, and work on your Console credit, are not refused, and neither is a finished agent that goes on after a message. In doubt an agent starts: one that delivered its report and only waits on a background command, or that gave no sign for 12 minutes (45 inside one long tool call), takes no place, so now and then one more than your number can work.
- **Pause new tasks:** no new task starts until you lift the pause. A task already under way goes on through its review, fixes, gate and merge as usual; only tasks not yet started wait. What you ask for in the chat, or start with a **Start** button, still starts. While it is on, a line above "Ready now" says so and has a button that lifts it.

<img src="images/pause-bar-en.webp" width="860" alt="The line New tasks are paused with its Resume button">

Neither one approves anything: a task that waits for your decision, or for a picture you have not approved, goes on waiting. A high load of the machine holds only gates and full test suites: new builds, reviews and fixes still start. A load in danger (above three times the core count) also refuses new agents. Apart from the refusals named here, AgentDesk does not enforce this: it tells the coordinator, as the rest of the `coordinator` skill does, and your `CLAUDE.md` wins.

The settings are kept in `~/.agentdesk/settings`, not in the project, so a cloned repository cannot bring its own. They belong to the project's folder: a copy in another folder, or a project you move, starts with the defaults. If one cannot be saved (the server was started inside the command sandbox, for example), its row goes back to the saved value, says so and offers to try again.

### Work on your Console credit

**Work on your Claude Console credit** (Console below) works only with a key from Anthropic's Claude Console. It is extra, and off until you turn on **Run tasks on my credit** in its panel under the same gear. Then the server starts ready tasks by itself, paid with your Console API key, until your limit is used up. You say yes once, in a window of the system that names the amount, "with this key until you raise it", the models and the project, and again when you raise the limit, or after a stop, a crash or a restart of the computer. A restart of the monitor with `agentdesk restart`, also after an update, does not ask again.

<img src="images/panel-credit-en.webp" width="480" alt="The Claude Console credit panel, turned on: the key is saved, $14.20 of the $50 limit for this key is spent, at most 2 tasks at once, and 3 of every 10 tasks go to the credit (Share)">

- **Spending limit for this key** on the panel is a total for each key: everything spent on the credit in this project with its current key counts against it, and what the runs at work have set aside. It does not start again with a new month or after a restart. Each key is counted on its own: a new key starts a fresh count, and needs your yes again; what earlier keys spent stays in the record and in the list of tasks but no longer counts. Deleting a key and adding the same one again does not start the count again: keys are told apart by the fingerprint described under **One key, one project**, never by the key itself. When what is left does not cover one more task, the work on your credit stops, the panel says so, and raising the limit starts it again. Choose it with the slider (up to $100, in steps of $5) or type it: whole dollars from $5 to $10,000. It is $10 until you change it. Nothing changes before you press **Save**: a lower limit then holds at once, a higher one asks in a window of the system while tasks may start. 0 means no spending: no task starts, those at work may finish, their results stay, and this cannot be turned on until you choose a higher limit. $1 to $4 is refused, because one run of Sonnet sets aside $1.46 and its review as much again. Once at least three runs of this project have a known cost, the panel also says about how many tasks the rest is enough for, from their average. That is an estimate too.
- **One key, one project.** Each project has a key of its own in the system's store, and its git worktrees use the same one. A key that another project on this computer uses is refused, with that project's name, also where the key is only typed. Make a new key in Console for this project, or first delete the key in the other one: on its page, or with `agentdesk credit-key delete` in its folder. Deleting or replacing a key frees it. A project whose folder is gone, or on a disk that is not connected, does not hold its key: another project may take it, and if the folder comes back that project needs a new key. To compare, AgentDesk keeps a fingerprint of each key in `~/.agentdesk/credit/key-owners.json`; the key cannot be worked out from it. If that file is damaged, no key is saved, used or deleted until you delete the file and add each project's key again; the keys of the other projects stay in the system's store until each is saved again or deleted with `agentdesk credit-key delete`. This stops mistakes and is not a boundary: other computers do not know of it, and any program of your account can change the file.
- **Before you add the key**, three steps in Console, which **How do I make the key and set a limit?** on the panel also shows:
  1. On the [workspaces page](https://platform.claude.com/settings/workspaces) click **Create workspace** and name it after the project. Only an admin of the organization in Console can do this.
  2. On the [spend limits page](https://platform.claude.com/spending/spend-limits), under **Workspace limits**, choose the workspace, then click **Set limit** beside **Monthly spend limit**.
  3. On the [keys page](https://platform.claude.com/keys/api-keys) click **Create key**, and in **Scope** choose that same workspace, not **Organization**: a key for the whole organization is refused here. Copy the key before you close the window; it is shown only once.

  With one workspace for each project, each has a limit that Console holds to. The limit here counts our estimate in a plain file in `~/.agentdesk/credit` and stops mistakes; only the one in Console always holds. The two count differently: the one in Console is per month and starts again each month, the one here is a total for each key. Another program of your account may still get at the key, for example with a debugger of the system while your yes holds, and runs come by themselves. Another program of your account could use it up by writing tasks with the label, and with the key itself it could spend whatever that workspace allows, or your whole balance where no limit is set. A task that comes with a pull counts the same, so turn this on only where you trust the tasks. See [SECURITY.md](../SECURITY.md#work-on-console-credit).
- **Which tasks:** only those with the `credit-ok` label, which Claude adds to tasks that need only reading and editing files. Without it, and whenever something is in doubt, a task stays on the subscription. A task that waits for you, that somebody began, or that depends on work not merged yet does not start. Each task starts once.
- **Which model:** the label of the task says it, never its text. Claude gives `credit-opus` to big tasks and `credit-fable` to sensitive ones. An unknown label, or two of them, is Sonnet, and Claude is told.

  | Label | Works | Reviews | The most a run can cost, set aside first (work / review) |
  | --- | --- | --- | --- |
  | `credit-haiku` | Haiku | Sonnet | $0.49 / $1.46 |
  | none | Sonnet | Sonnet | $1.46 / $1.46 |
  | `credit-opus` | Opus | Opus | $3.40 / $3.40 |
  | `credit-fable` | Fable | Fable | $6.80 / $6.80 |

- **Your yes covers all four models**, Haiku, Sonnet, Opus and Fable, within the limit, and the window of the system says so. A task whose model the rest of the limit does not cover does not start, and the panel says how many wait for that. It never runs on a weaker model instead.
- **The money comes a slice at a time:** a run may spend $0.25 on Haiku, $0.50 on Sonnet, $1 on Opus and $2 on Fable, and its prompt says so. A run that uses up its slice, its steps or its time is no failure: what it wrote is committed, and the next slice goes on from it while the work brings something new to the files (a file changed and changed back is nothing new). The first slice may go to reading alone. A slice that brings nothing new gets one last slice, told to finish the smallest whole part and say what is open; if that one brings nothing new either, the task ends as stuck, which counts as a failure, keeps its work in a commit and gets no review. A review that uses up its slice gets one more to give its verdict. One task, its reviews and fixes counted at their own price, may come to six slices of its model, $1.50 on Haiku, $3 on Sonnet, $6 on Opus and $12 on Fable, and to no more than half of what is left of the limit when it starts, but never less than one slice. The last answer can take it to $2.46, $3.96, $8.40 or $16.80 at most, by our estimate, and never over the limit. What a lost connection cost counts against the limit, not against these slices. When what is left does not cover the next slice of a task that brings news, it waits with its work kept and nothing set aside, and goes on when you raise the limit or another task gives back what it set aside; its row says what it needs and what is left. A stop, turning the work off or a restart of the monitor ends that wait, and the work stays in its commit for a review. A task whose model what is left does not cover does not start; the panel says what the cheapest of them needs and what is left.
- **A second look:** when a run ends well, the monitor commits its work on the run's own branch, and a second run reviews it. That one starts with a clean context, gets the task and the diff, and has tools that only read. It says good, needs changes and what, or not sure. After "needs changes" a run fixes it and it is reviewed again, at most twice. These steps go on while new tasks are paused; **Stop all** ends them. The answer is an opinion that helps Claude look in the right place: it approves and merges nothing. Where no review could start, or it was cut short, the task's details say so and why, also for a fix that came after an earlier review.
- **Where work goes:** chosen in the same panel. **Credit first**, as at the start: every task that fits starts on the credit. **Share**: **Of every 10 tasks, on my credit**, 1, 3, 5, 7 or 9 of every 10 tasks started. The next task goes to the side that is behind over the last 10, and the panel shows the real count. A task counts once, on the side that first began it. The share counts tasks, not dollars, so a large task counts like a small one. Claude is told which tasks are kept for the credit and starts the others. When no ready task fits the credit, the subscription goes on alone and the count comes out lower than you chose; when no other task is ready, the subscription takes a fitting one. **With a share the credit can wait for ever:** once it is the subscription's turn it starts nothing until the subscription has started a task. So it stands still while your plan is at its usage limit, or while no Claude session starts tasks. The panel says so then; choose **Credit first** to go on. When the limit is used up, or the work on the credit is stopped, every task is the subscription's. The choice asks for no new yes, because it never lets more be spent than the limit you agreed to.
- **Claude keeps to the choice:** while the work on the credit is on, ready (not stopped or paused, with money left for a task), has a free place, and it is the credit's turn (always with Credit first), the launch hook refuses the first build that Claude starts on the subscription for a task the credit would take (To Do, no label that holds it, never run on the credit, every dependency completed) and tells it to give the task the `credit-ok` label. A page or code change with its tests is `credit-ok`: browser tests and page checks are the reviewer's, and a task with one hooks or rules line has that line split off. When the build itself truly needs what a run there lacks, Claude starts the agent again with the reason in its description, `[sub: kind: what]`, the kind from a closed list: `browser` (the build makes pictures, a mockup or a recording), `network`, `ssh`, `outside` (files outside the repo, live processes), `hooks` (also `settings` and `rules`: hooks, settings, keys or rules files), `release` (merge or release) and `unfinished` (an agent's unfinished worktree), then at least 3 characters of what the build does, 80 at most in all, for example `[sub: hooks: edits session-guard.js]`. A reason with no kind of the list, or with tests, checks, git, a worktree, commands, size or speed anywhere in it (a file name such as `session-guard.js`, or a version, aside), is refused, and the hook says which. `[sub:]` only answers that refusal: research, plans, reviews and fixes need none. The tag leaves the note like `[~30m]`, and the reason stays on the agent's row as `creditReason` only when the launch would have been refused without it (with the places full, or on a fix round, it is no bypass); the reason reads under «State now» when you open the task (a row with no task says it in its tooltip). A review, research or plan run that is done no longer keeps its task from the credit, so the build after it can go there. At each of your prompts Claude also reads how many open tasks could start on the credit without the label (To Do, not held, no agent on them, never run there) and how many of the last 10 first builds went past the credit with `[sub:]`, by kind (for example 3 hooks, 2 browser, 1 release). Never refused: a task already built once (its fix rounds, gate and merge), a review, research or plan run, agents started by agents, an agent that goes on after a message, a fork, a review or fix of a result from the credit (each task runs there once), the built-in helpers (reading pages, searching, questions about the tool), a launch with no task id, and any doubt (the monitor does not answer within a moment, a file cannot be read, the credit is off).
- **Beside the agents:** these runs take no agent's place. **Most tasks at once** on the panel says how many run together, 1 to 5, and 3 until you change it. It has nothing to do with **Most agents at once** in the gear's menu, which counts the agents of your subscription, and it raises no limit: a run starts only when what is left of the limit covers the most it can cost, and the runs at work count toward the 6 results that wait for a review. A lower number stops nothing that runs. Pausing new tasks holds them too. One task never has both: a hook refuses an agent on a task the credit is on, and the credit leaves a task an agent has.
- **When the service does not answer:** a lost connection or an overloaded service is no failed task. The work waits and tries again by itself, after 1 minute at first and then after longer pauses, up to an hour. Nothing runs, nothing new starts and nothing is spent meanwhile, and no new yes is asked for. The line under the switch says so and when the next try is. What the task had changed is kept, and the next try goes on from it. Before every start the monitor looks whether there is a connection at all, with one connection that carries no key and no request: without one, no run starts, nothing is counted and no pause of a task is used up. A connection lost during a run can hide an answer that is on the bill, so each one counts as one whole answer at the most it can cost, unless it is certain that no request got there. After 12 pauses, or sooner when the task reached what one task may cost, it ends, and the work on your credit goes on with the others. If the monitor ends in a pause, a task that had changed nothing starts anew after your next yes; one that had changed files waits for a review. The details of a task say why it ended, with what Claude said of the error.
- **When an answer is too long:** one answer of a run may hold 16,000 tokens at most, thinking included, and every run is told to write files in parts. Claude asks the model to go on a few times when an answer is cut off. When it gives up, what the run had written is kept and the same run goes on once from it, at once, told why the last one stopped; its cost counts in full. A second time the task ends, the panel says that an answer was too long, and it counts as a failure. An answer that is cut off inside a tool call is not one that Claude gives up on by itself, so the monitor ends the run at the second such answer in a row, and the same follows. Where the cut answers use up the run's slice first, what it had written is kept the same way, and the next slice goes on from it.
- **When it stops:** at the limit, until you raise it, after two failures in a row (work that still needs changes after the last fix is one, and so is a stuck task; a review that was cut short is none, and so is a run that used up its slice) or three runs in a row that change nothing, when Console refuses the key or the balance is empty. While 6 results wait for a review nothing new starts; a result that is merged, with nothing uncommitted left in its folder, no longer counts. The panel says why, under its switch or at the limit, and the row in the gear's menu says it when results wait. The running tasks are under **Live operations**, not in the panel. The switch is on only while your yes holds: after a stop, a crash of the monitor, a restart of the computer or a new key it is off, and turning it on asks for the yes again. `agentdesk restart` changes nothing here, and running tasks go on: a small process beside the monitor keeps your yes and the key, in its memory only, until one of these ends it. `agentdesk status` shows it while it runs. After an update it keeps its version until you turn the work off and on; the panel says so. If you do not want it now, **Keep it off** beside that line turns the work off, without a question, and the panel stops asking for a yes. Deleting the key, on the page or with `agentdesk credit-key delete`, turns the work off; the limit you chose stays. If you replace the key while the work was on, the question comes at once. **Stop all**, over the work, turning it off, and deleting or replacing the key end the runs at once. A run also ends when the monitor is stopped or killed; only when that process and the one that watches the run are killed in the same moment does it go on, until its own limit, at most the amount in the table.
- **What it never does:** push, publish, deploy, merge or delete. A run has no commands; its changes wait on a branch in a worktree of their own for the usual review. One that changed settings, hooks, CI files, `CLAUDE.md` or `AGENTS.md`, or a file for keys, or made a git repository in its folder, counts as failed.

### Live operations

One table with one row per running task and per side agent (an agent with no task). Columns: id, operation (the task's title from the backlog; the agent's own description is in the row's tooltip), progress and stage, model, and elapsed time against the usual time. Running rows are on top, then the ones that wait or failed, then what ended; in each group the newest is first. The model column has a star in the model's colour (Fable red, Opus purple, Sonnet blue, Haiku yellow). Every icon says what it means in its tooltip, the stars their model's name.

- Every row has a **percentage and a bar**. A task's bar has one segment for each stage (build, review, task gate, merge, full gate, deploy, live check; a task with no branch: build, review, done). Under it are the stage, such as "2/7", and what the agent says it does or the name of the stage. The percentage is the finished stages plus the running stage's share, each weighted by the time it really took once it is finished, else by its usual time, and with no record by a short default (a review: a third of the build).
- A percentage marked **≈** is an estimate worked out by the page; without ≈ it rests on what the agent reported itself. A side agent that has reported nothing says "no report" and has an empty bar. A background job (a gate, a deploy, a long command) goes by its clock against its usual time, or has a moving bar when there is no history.
- The last column is the **elapsed time against the usual time**, such as "4:10 / 7:48", and the elapsed time turns amber once it passes the usual time. A row that does not run says instead how long ago that was.
- The **usual time** of an agent's run is, in this order: the time the coordinator set for it (`[~60m]` in the Agent description, `agentdesk agent <id>|--task TASK-n --expect 60`, or `expectedMinutes` on `monitor_progress` / `monitor_agent`; whole minutes, 1 to 360; a new run starts without it); else the median of at least 3 finished runs with the same role, model and kind of work (task runs and side runs are counted apart); else none, and the clock runs without colour or alert. The clock's tooltip says which one it is. Gates and deploys keep their lane and deploy medians.
- **A task that runs on your Console credit** has the credit badge (a key) and reports no percentage. A time in the task's description (`[~60m]`) is its usual time.
- **A row that does not run** keeps its percentage and bar, and its icon says what kind of wait it is. Under the bar, or in the tooltip, it says what it waits for: the recorded wait ("Waits for the checks", "Waits for the release", "Waits until 18:00", "Waits for the review", "Waiting on TASK-9", or the reason given), "Handed back 4m ago" when a run ended and nothing else is on record, "No agent on it right now", or the next step, such as "Gate passed, waiting for merge". A step that failed is named ("Review failed"). A finished task reads "Done", or "Deployed and verified" when its deploy is on record.
- **An agent that delivered its report** and only waits on a background command has a grey row that says so, and is not counted as working.
<img src="images/live-operations-en.webp" width="860" alt="Live operations: running rows with their stage bars, and rows that wait with what they wait for">

- A task whose own work is done and that **waits on another task** shows an hourglass and says «Waiting on TASK-9», not the pause icon (which stays for a task that was really stopped). The task it waits on is what the coordinator said (`agent.js --task TASK-12 --waiting-on TASK-9`, or `waitingOn` on `monitor_agent` / `monitor_progress`; `none` says it waits on nothing, a new run starts without it), else, before the task's gate, the first of the backlog task's `dependencies` that is not Done (never one that depends back on this task). Once that task is Done the row goes back to its own step. Until then «Ready now» lists it under «Waiting on other work»: «Waits for TASK-9».
- **A task that ended on your Console credit** stays here with the credit badge (a key) and its cost, our estimate, its reviews and fixes included. One that ended well has the green check and says "Finished · Waits for review" until Claude has taken its result; an amber sign takes the place of the check when the reviewing model found something to change, and a small sign beside the words says that it was not sure. For 30 minutes after that it says "Finished and merged", with the green check, when git proves that, and "Finished, folder removed" when only the folder is gone, which does not prove a review. Once the task is Done and its result was taken over, it has the green check and says only "Finished", like other finished work: that claims no review, and the tooltip keeps what the review said and what became of the folder. One that did not start, failed or was stopped says why, and one that no second model looked at says "Finished, not reviewed"; none of these has the green check. What the reviewing model said, what became of the work, the model and how long it took are in the tooltip. A click opens the task. Such rows are not counted in the number beside the heading.
- **Show earlier finished tasks**, under the rows, opens the tasks that ran on your credit before those, up to 20 in all, with the same facts, what the review said and when each ended. The monitor says "Merged" only when a commit made on the run's branch is in the main branch. After a squash or a cherry-pick nothing links the two, so it says "Finished, folder removed" until the task is Done. Tasks that ran before this was recorded show only what is known.
- **A bug** (a task with the Backlog label `bug`; the title is never read for it) shows a bug icon where the status sign stands, in the same colour. A row that waits for your answer keeps its sign, with the bug before the number. In Remaining the bug always goes before the number, and the tile keeps the sign of the row's state. The task's details say "Bug".
- A finished pipeline leaves the table after 30 minutes.

### Remaining

Every open task (any status but `Done`) that Live operations does not show, in five groups, and a sixth while work on Console credit has a result to review. An open task is always in one of the two lists, never in both. The number beside the title counts the tasks. The block folds, and stays folded. In a wide window, when the running rows and the open block do not fit the column together, it folds by itself to its title; a click opens it.

| Group | What is in it |
| --- | --- |
| **Tasks waiting on you** | A card names the task, or it is labelled `needs-decision`. The row counts the cards; one decision card and nothing else reads "Waiting for your decision". A begun task with the label waits here too, without a start card of its own. A decision card about a `needs-decision` task takes the place of its own start card: one question, one card. It is about the tasks in its `task` field, else every task its title names |
| **Waiting for a review** | A result of work on your Console credit waits for review. It shows only then ("A result on your credit waits for review") |
| **Not started** | `To Do`, with the reason: waiting on a task, waiting for a mockup, two tasks that depend on each other (the other one is named), a decision you answered that is being carried out, or no prerequisites. Nothing on record shows work on it: no agent run, no branch, no checked criterion, no finished sub-task |
| **Waiting for something** | A begun `To Do` task or an `In Progress` one, with nobody on it, that waits on something known: a wait the coordinator recorded, or an open task. The row says it as a word with its icon: "Waiting on TASK-n" (hourglass); "Waiting to merge" (merge) while a gate or a batch holds or queues the task, with the recorded reason beside it; any other wait, a wait for the checks that nothing holds now included, "Waiting: " and its recorded reason. A wait set before the task's latest step, or for a review it is past, is not shown. Your cards, deferring, a result on credit and a merge with no status come first; a `To Do` task never begun stays in **Not started** |
| **Stalled, nobody on it** | A `To Do` task that was begun (an agent ran on it, it has a branch, a checked criterion or a finished sub-task) and has nobody on it: the row says "Begun", then "Nobody on it", or what else holds it: a task, a mockup, a failed or stopped run, a failed check. Also `In Progress` with nobody on it (with the task it waits on, when there is one, else "Reason not recorded"), or a status of your own (`Blocked`, `Review`), or a branch that was merged while the task stayed open, in a project with no gate command of its own where AgentDesk ran nothing for it ("merged, status not updated"): the page never offers to build those |
| **Deferred** | You deferred it or the decision that names it ("You put it off"), or it is labelled `later` ("Starts only on your decision") |

A task whose agent failed is first a red row in Live operations with an alert, for a day; then it is here.

Every task in a running gate is a row of Live operations at the gate step: a batch files its gate under its last task, and the other tasks of the batch (a stacked branch too) show that gate, and so do the tasks of the server's own batch during its quick checks, a rerun or its bisect. A branch the batch left out, or one it found failing, is not in it any more.

<img src="images/remaining-en.webp" width="560" alt="Remaining in five groups: tasks waiting on you, not started, waiting for something, stalled with nobody on it, and deferred, each row with its reason; a waiting row says what it waits for, and a bug has its sign before the number">


#### Agents report their own progress

An agent can say how far it is and what it is doing, and the row shows that instead of an estimate:

```
agentdesk agent --row r-1a2b3c4d --progress 40 --step "writing the tests"
agentdesk agent --task TASK-12 --progress 40 --step "writing the tests"
agentdesk agent --match "words of the agent's description" --progress 60 --step "running the gate"
```

`--row` is the surest: the plugin gives every Agent launch a row key and adds one line to the end of the agent's prompt, `AgentDesk row key: r-…` (in auto mode the agent gets this line when it starts instead, and the call is not changed). The key is kept on the agent's row, so it finds that row and no other, even with two agents on one task; a launch that was refused and sent again keeps the key its prompt already has; given with `--task`, `--agent` or `--match` it wins, and those are used only when no row has the key. `--task TASK-n` finds the working agent of that task, and among several the one whose first task it is, over those that have it as a further one (when that does not leave exactly one, nothing is written, the exit code is 2 and the message lists the rows with their `--row` keys and descriptions, so the agent can repeat its call); `--match` finds the one working row whose note contains the words; `--agent <id>` takes the id the Agent tool returned, and a plain row id works too. `--progress` is a whole number from 0 to 100: of the stage the agent runs for a task, or of the whole job for side work. `--step` is a line of at most 80 characters. Only these two fields change; a new run of the same agent starts without them. The same is available to the coordinator as the `monitor_progress` tool, and the best place to ask for it is the agent's brief: "report your progress at each milestone".

### Gates

A table of gates: result, id, lane (Fast or Full, each with its own icon), commit, passed / failed / skipped, the duration drawn against the lane's usual time (the bar turns amber past the usual mark), and the time. A gate that is running shows its steps and the tests running now, with failed tests grouped by file. Data: `checks.json`, `gate-runs.json`, `logs/<id>.log`. The page asks for the last gates through `/api/gates?limit=n`.

### Finished since your last message

One folded line above the live operations: how many agents, gates and deploys ended since you last wrote in a session of this project, and how many of them failed. It shows only when something ended. Click it for the list, the failed ones first; a row with a task opens that task. **Read** hides what is listed (in this browser) until something new finishes, and your next message starts a new list. Clicks on the monitor are not messages. Data: `agents.json`, `checks.json`, `deploy.json` and `owner-seen.json`, which holds only the time of your message, never its text.

### Deploys and recent changes

- **Deploys:** the last recorded release (name, time, how long ago, how long the deploy took), or "Nothing deployed yet today". A project with no deploy on record has no Deploys panel: the header cell shows the latest release instead.
- **Recent changes:** the feed, newest first, one line each with a kind (update, done, warning, needs you). A reference chip (`TASK-12`, `decision-7`) opens that item. **All** opens the Feed tab. Entries older than 3 days move to monthly archive files. Data: `feed.jsonl`. The lines the program writes by itself (a gate or job started in the background, a task ready and not started, the cleanup's notes) are folded into one grey line that opens on a click. **Important only**, in the panel's head, turns the folding off and on; the choice is kept in this browser. Nothing is removed.

### The Feed and Agents tabs

**Feed** is the full timeline, grouped by day; **Older** loads more. Chips at the top (**All**, **Needs you**, **Warning**, **Done**, **Update**) show one kind only. At the top of **Agents**, across its whole width, **Whole project** counts the whole project, not one day: gates passed, gates failed, decisions closed and agents that worked, then a bar of each model family's share of the tokens since install (cache reads left out), with a legend of each family's tokens and percentage. The line under the title says since when ("Since install · 19 December", the day the token count started). The gates come from a counter in `gate-tally.json` that `agentdesk gate` and the remote gate bump for every gate that really ran and passed or failed (a pass from the cache, a stopped gate or one the Mac slept through is not counted); it starts at 0 the first time the monitor runs with it, so in a project older than that its two cells say "counted since" that day. Decisions closed: every closed decision in `backlog/decisions` and every file in `backlog/archive/decisions`. Agents: the rows of `agents.json` and of its day archives (`archive/agents-before-*.json`) that are agents, not gates, deploys or waits. Under it, **Agents** lists every agent of the last 24 hours: role (planner, builder, reviewer), the task or its own note, model, last activity, changed files, worktree and a status (working, done, failed, stopped, idle, no updates). Finished ones fold into a group after 30 minutes. Beside the list, **Recently finished** shows the tasks that became Done most recently, each with how many of its acceptance criteria are ticked ("4 of 4 criteria"), how long ago, and its gate mark (**Not checked yet** when no gate ran on it). Data: `agents.json` (written by the hooks) plus git worktrees. The tab also holds the **Model usage** panel: tokens per model for Today, Last 7 days or Since activation (input, output, cache, total, with a bar for each model's share). See [section 8](#8-token-usage).

<img src="images/panel-feed-en.webp" width="560" alt="The Feed tab">

<img src="images/panel-agents-en.webp" width="560" alt="The Agents tab: the Whole project panel above the agents of the last 24 hours">

<img src="images/panel-usage-en.webp" width="560" alt="Tokens per model">

### The Needs you box

<img src="images/panel-waiting-en.webp" width="860" alt="The Needs you box: a question and a stopped watcher under The work stops now, decisions, a task and steps under Waits on your answer, and the arrow that folds the box">

Everything that asks you is one box near the top of the Work page: first the five cells, then the status bar, then the box. It is drawn only when it holds a card, a deferred item, a click waiting for the coordinator or a task ready to start; with nothing in it there is no box at all, and the status bar says "· Nothing needs you". While it has lines under **The work stops now**, the status bar says so in amber on the other tabs ("Needs you: the work stops on 2 things"), never "Healthy", and a click on it brings you to the box. It replaced the hand button of the header, its panel, and the «Needs you» level of the old alerts list.

The arrow alone at the far end of the box's heading, behind a thin line, folds the whole box to that heading: every card and list under it is put away, and the hand, the title, the count and the toggles stay. Click it again to open the box with the lists as they were. A folded box stays folded when something new comes: only the count and the «new answers» mark change. A toggle of the heading opens the box with its list, and whatever takes you to a card (the status bar's «Needs you», a card's details opened from the feed, the search, another list or a notification) opens the box first, and it then stays open. While a folded box holds a line under **The work stops now**, the status bar says so on the Work page too, and a click on it opens the box. The choice is kept in this browser; in a browser that refuses to store it, the box starts open. A box with no cards, only toggles, has no arrow.

Three groups, the oldest first in each:

- **The work stops now:** a typed question, Claude Code waiting for your permission in the main session, the button watcher down, the page's own folder gone, the internet down, a refused key, credit work that stopped, a credit yes that a stop took;
- **Waits on your answer:** decisions (the janitor's too), tasks that need a decision, steps, a test run that outlived the agent that started it;
- **When you are free:** a step whose task is finished or that is a week old, a git guard from another version, git, the sandbox, the janitor, an error in AgentDesk itself. A slow internet connection is not a line here: it shows only as the amber network icon in the header.

Each line is one row: what it is, its title and one short line, how long ago, and its main button (**Choose (n)**, **Answer**, **I did it**, **Start**, **Copy the start command**, **Open the credit**, **Read the answer**). The chevron, or a click on the line, opens it in place with what the card has: every option, the recommendation, the pictures, the note box, Defer and Skip; an alert opens to its whole text, since when, and **Hide this alert**. Steps that share a «Prefix:» are one line, opened to each step under its short title. A card with an answer you have not read comes first in its group and always shows, and the count beside the title says how many new answers there are. The first 5 lines show; **All (N)** shows the rest and **Fewer** folds them again (kept in this browser). While the pointer is over the lines none of them moves; a new one comes last until the pointer leaves. The folds **Waiting for the coordinator**, **Deferred** and **Ready to start** are small toggles at the end of the box's heading, each with its count; there is no bar at the foot. An opened fold shows under the cards as a group bar and lines in the box's own style, with the button in the same column as the cards' buttons: **Restore** for a deferred card, **Start** for a ready task (with **To decisions**, **Defer** and **Cancel** before it). A ready task's line shows after its id the state of your click when there is one (such as a rejected Start with its reason), then, in the room left, how many of its criteria are ticked (2/5), its age and its tags (check, merge, status note); in a narrow line a tag is its icon. What does not fit is in the line's tooltip. With no card but a fold, the box is its heading alone, with "Nothing needs you" in muted text. The folds are closed on every page load and stay open only while you stay on the page; nothing of them is kept in this browser.

A test run still going an hour after the agent that started it ended (the janitor's question, decision-443) gets a line with **Stop it**. That button sends a request to the coordinator, who checks the process and stops it by its id; the monitor never stops a process itself. Once the request is in, the line waits under **Waiting for the coordinator**. The server sends that list as `orphanTests`; until it does, no such line shows.

| Row | Buttons | What a click does |
| --- | --- | --- |
| **Task** that needs a decision ("Start TASK-12: …?") | Start, Defer, Cancel | Start asks the coordinator to begin. A task that waits on another one, or whose result has not reached you, has no Start: its line says which task it waits on, or that the result was not delivered, and it is not under **Ready to start**. Cancel asks for a reason and has the task archived, not deleted |
| **Decision** | Approve, Reject, Defer. A decision with two or more options has one button per option instead of Approve, and a "Details and recommendation" link. When the coordinator marked the options as ones you can take together, each option that is not a "no" is a tick box instead, with **Send selected (n)** and **All** under them. A card whose choice takes something away starts its summary and recommended option with "This removes: …" | The choice is sent to the coordinator with the option's label. A tick sends nothing; **Send selected** sends the ticked options as one answer, and **All** every option that is not a "no". The click also closes the decision, except on an option that only puts the choice off ("Later"): that defers the card, which stays open in the Deferred group (with tick boxes, when only such options are taken) |
| **Question** | A text box and Send | Your text is sent as the answer |
| **Step** for you | I did it, Coordinator does it, Skip, Defer; Copy next to a command. A step that needs your own words in the chat shows them whole, with **Copy**, and has no reply box and no hand-over | I did it tells the coordinator you did it. "Coordinator does it" hands the step to the coordinator (hidden when the step cannot be handed over, or when it needs your words). Skip shows the risk and asks for a reason |
| **Ready** task | Start, To decisions, Defer, Cancel | "To decisions" marks the task as needing a decision |
| **In progress** group | none new | Cards you already answered and the coordinator picked up. Not counted as waiting |
| **Deferred** group | Restore | Brings the card back |

Any card, a decision or a step, can carry up to six pictures, files under `backlog/docs`. The card shows one button for each, **Picture 1**, **Picture 2** and so on; pointing at one shows the file name. A click opens the picture in your computer's own photos app (Preview on macOS, the default image app on Linux and Windows (beta)), where you can zoom it as far as you like. The monitor opens only a picture a card lists. An SVG picture opens in a new browser tab instead, with its scripts turned off. When the picture cannot be opened, the page says so.

<img src="images/card-phrase-en.webp" width="480" alt="A step card that shows the exact words to type in the chat, with a Copy button">

<img src="images/card-pictures-en.webp" width="480" alt="A decision card with two buttons, Picture 1 and Picture 2">

<img src="images/card-ticks-en.webp" width="480" alt="A decision whose options are tick boxes, with Send selected and All">

<img src="images/card-removes-en.webp" width="480" alt="A decision whose summary starts with This removes">

After a click the row shows the request's state: waiting for the coordinator → in progress → done or rejected, with the coordinator's message (a finished task no longer shows a rejected click). Defer and Restore are applied by the server at once and need no answer, and so are **Later** on an idea and **Back to suggestions**: the server adds or removes the label `later` on the draft. **Dismiss** on an idea is applied by the server too: it adds your reason to the draft's notes and archives the draft. When Backlog.md is missing or that write fails, the click on an idea waits for the coordinator instead. A request the coordinator picked but never closed for 6 hours (`requests.staleAfterHours`) is tagged "Old, check it". A click no session picked up for that long is tagged "No session picked it up", with a tooltip that says what helps: open the project's Claude session and type `/agentdesk:start`. In both cases the card counts as waiting again, and its buttons (a task's Start too) work again.

### A report about AgentDesk

The hooks never stop your session when they fail; they write the error to `logs/hooks.log` in the state folder. The monitor server writes its own errors to `logs/server.log`, and the page notes errors of its own code. When there are errors from the last 24 hours (for the server: errors it has a name for, such as a janitor run or an automatic gate that failed; for the page: errors since you opened this tab, kept across a reload, never an extension's), a line of the **Needs you** box says **Something went wrong in AgentDesk**, with two buttons. An error that already has an alert of its own (a janitor that keeps failing, a state file that does not parse) is not named twice. The coordinator is told too, once per kind of error, at your next message.

- **Review report** opens the report window, already prepared: "We found the error and prepared the report", one optional note, and a short **What will be sent** list (the error text, the version and system, and the diagnostics with an on/off switch). A green line counts what the cleaning replaced with marks. **Read the full text** opens the whole text with the marks highlighted; **Edit text** and **Copy text** are there too. Two buttons send it. **Send now** first shows the exact title and text that will go, then **Send the report** sends it as an issue with your own `gh` (GitHub's command line tool) signed in on this machine, to the same repository; the window then links the new issue. Without `gh`, or with `gh` not signed in, it sends nothing and says why. **Open GitHub and send** opens the project's short monitor form with both of its boxes filled in, diagnostics included, and its labels `bug` and `from-monitor`; nothing is published until you press **Create** there. Either way the report is public, under your GitHub account, and nothing is sent without your click.
- **Ignore** hides that same newest error for 7 days in this browser; when another error is left, the line then names it.

After the button the window says one click is left on GitHub and asks: **I sent it** hides the alert of that error for 7 days, **I did not** goes back to the report, and **Open it again** opens the page again. The page cannot see GitHub, so it asks instead of guessing. **No GitHub account? Copy the report** puts the whole report on the clipboard, for you to send another way.

The window never opens by itself. **Report a problem** under the gear opens it at any time, for a problem the page did not notice (it then asks one question, "What happened?") or for a suggestion.

<img src="images/report-window-en.webp" width="560" alt="The report window: we found the error and prepared the report, an optional note, what will be sent with the diagnostics switch on, the green line that counts the replaced items, and the Send now and Open GitHub and send buttons">


Before the text reaches the page, folder paths and relative paths, the project's name, branch names, your user name and full name, the machine's name, addresses and internal host names, and values that look like secrets (API keys and tokens of Anthropic, OpenAI, GitHub, Slack, Google, npm and AWS, and JSON web tokens) are replaced with marks such as `<project>`. This works by pattern and can miss something, so read the full text before you send it. The title of the report is the hook's name and the first part of the message, without masked values. What you type yourself is masked by the same kind of patterns (keys and values after names such as token or password, absolute paths, email addresses, links and private network addresses); the page does not know your names, so a bare name stays, and this too can miss something. When the report is too long for a link, the diagnostics lose their last lines first and the whole report is copied; when even that does not fit, the form opens with the title only and the window says plainly that the report was copied for you to paste.

#### Diagnostics

A report often needs more than a sentence: which version ran, what the page showed for a task, and why. **Diagnostics** in the report window holds that. The switch is on by default: the text is read from the server when the window opens and goes into the **Details from the monitor** box of the GitHub form with the link. Turn the switch off to leave it out. You can read it under **Read the full text**. The text, diagnostics included, reaches GitHub in the address of the page when it opens; it is published only when you press Create there.

It holds versions, the errors of the last 24 hours, totals, and one line for each of up to 15 tasks:

```
TASK-12 doing | needs TASK-9:done | page live:review/wait | next start-review(held:deps) | branch yes, gate none, merged no | agents executor/opus/done/27m
```

That is the task's status, the tasks it depends on, where the page shows it, the scheduler's next step and what holds it, its branch and gate, and its last three agents as role, model, status and age. The task lines hold no titles, names or paths. Error messages are free text cleaned by pattern, and the cleaning can miss a name or a value, so read them under **Read the full text** before you send, or turn the switch off.

When the page does not open, run `node "<plugin folder>/cli/agentdesk.js" diagnostics` in the project folder (`/agentdesk:status` prints the full path). It prints the same text without the errors of the page. When the server does not answer, it prints the versions, whether the process and the port are there, and the logged errors.

**For maintainers.** When a report has no diagnostics, ask for the output of the `diagnostics` command and for the `TASK-n` that looked wrong, with what the page showed for it and what was expected. Do not ask for the state folder or the logs: they hold titles, notes and paths. A place such as `renderHealth 3471:12` is a line and column of the page as it is served (`curl http://127.0.0.1:<port>/`), not of `index.html`.

### The suggestions panel (bulb icon)

Every Backlog.md draft of the project is an idea here, with or without a label; one labelled `later` is listed among those for later. An idea is something that would help the project and that nobody asked for. The coordinator writes one as soon as work or a review shows it, one idea per draft, and takes a short look after a release or a finished batch, with at most three new ones open at a time; it starts no agent just to look for ideas. **To decisions** sends the idea to the coordinator, who opens a decision card from it (Do it / No, and the page's Defer); the idea leaves this panel while that card is open, and work starts only when you say yes there (the draft becomes a task, and an idea parked for later loses the label `later` on the way, so the task can start). No archives the draft. **Later** parks it and **Back to suggestions** returns it, **Dismiss** asks for a reason, and the server keeps it in the draft's notes and archives the draft. Answering is optional.

<img src="images/suggestions-en.webp" width="560" alt="The suggestions panel: two ideas from the coordinator with their priority, each with To decisions, Later and Dismiss">


### The details drawer

<img src="images/task-details-en.webp" width="560" alt="The details of a task: gate result, merge and deploy state">

Clicking any row opens a side panel. A task starts with **State now** (the progress, stage, model and clock of its row, while it has one in Live operations) and **Task record** (builds, reviews, plans, research runs, deploys, gates, the merge and the news lines about it, with their times, and the models and durations where they are on record). Then, for a task, its description, acceptance criteria, plan, notes, gate result and merge/deploy state; for a decision your last note with the coordinator's answer, the summary, the options with their effects and the recommendation; for a step the detail and the command (Skip shows the risk). The same buttons as the row are at the top. While it is open it follows the files: a ticked criterion or a new note shows within seconds, at the same scroll place. `Esc` closes it.

<img src="images/panel-decision-en.webp" width="480" alt="Details of a decision">

### Narrow windows

The three tabs (Work, Feed, Agents) are there at every width. In a narrow window the tables scroll sideways; under 480 px the inactive tabs show only their icon.

<img src="images/narrow-en.webp" width="560" alt="Narrow">

## 4. The life of a task

AgentDesk does not move a task along by itself. The coordinator session moves it: it starts the agents that do the work and runs `agentdesk merge`. The monitor steps in only where you turned it on: `autoGate` starts the merge of reviewed branches, and work on your Console credit starts tasks. When a builder's launch is confirmed, its task goes from To Do to In Progress in the backlog (`statusFromEvents`, on by default). AgentDesk works out where the task stands from what it can see, on every refresh:

| Step | The page shows it when | Who does it |
| --- | --- | --- |
| 1. **Build** | An agent that is not a reviewer has a fresh `working` row for the task | The coordinator starts an agent whose description begins with the task id; the hooks record it |
| 2. **Review** | A reviewer agent is working on the task; or the builder finished and no reviewer started yet (waiting) | The coordinator starts a reviewer |
| 3. **Task gate** | `checks.json` has a running gate for the task id; passed or failed after it ends | The coordinator runs `agentdesk gate TASK-n <worktree>` |
| 4. **Merge** | The task gate passed and the task's branch is not merged yet (waiting) | The coordinator runs `agentdesk merge TASK-n <branch>` (or a batch, or the monitor does with `autoGate`): the merge is built in a temporary worktree and goes on to step 5 before the main branch moves |
| 5. **Full gate** | The full gate runs on that merge commit; on a pass the main branch moves to it and AgentDesk sees the merge in git. On a fail nothing moves and the task stays at its gate | `agentdesk merge` runs it, on this computer or on the remote runner. A merge that passed it needs no MAIN gate of its own. `agentdesk gate MAIN` still runs a full gate of the main checkout by hand, on the remote runner too when it is on |
| 6. **Deploy** | The full gate passed on a commit that contains the merge; an agent whose id starts with `deploy-` shows it as running | The coordinator (or a deploy agent) deploys in the project's own way |
| 7. **Verified live** | The last deploy record contains the merge. Finished when the task's Backlog status is `Done` or the deploy agent ended | The coordinator calls `monitor_record_deploy` (or `agentdesk deploy <release> <commit>`), checks the live result and sets the task to Done. With `deploy.backupPattern` set, every deploy record needs a backup stamp |

Rules worth knowing:

- A task whose Backlog status is `Done` is finished, whatever the records say.
- A sub-task (`TASK-12.1`) is a task like any other: its own row, agents, gate (`agentdesk gate TASK-12.1 …`), branch and cards. It neither moves nor finishes its parent.
- A task file that exists in several worktrees: the main folder's copy counts, and a branch adds only what it changed itself since it was cut. When both changed something, the main folder's status, title and archive win, and ticked criteria and notes of both are shown. Archived or completed in the main folder means gone from the list. A change made only in a worktree shows within about 35 seconds, one in the main folder at once.
- A task with no branch and no merge is "local": build → review → done, with no gate, merge or deploy.
- The task branch is found by name: `task-12`, `TASK-12` or `task/TASK-12`. A merge is matched to its task by `(backlog id TASK-n)` in the merge subject, then by the `TASK-n:` prefix of the merged commit. A merge that names no task counts for the task's branch when it brought in the branch's last commit, unless git's reflog shows that the branch was only created or moved there and has no commit of its own. A merge that was undone with `git revert` and git's own message does not count, until that revert is reverted. A merge you made by hand with none of these is not guessed at: when all of the task's work is in it, write `Commit: <hash>` on a line of its own in the task's notes (the merge commit or the last commit it brought in, at least 7 characters). Change or remove the line when more work follows or the merge is reverted. A squash or a fast-forward leaves no merge commit, so it cannot be named this way.
- A failure shows on its step in red: a failed agent, a failed gate. The task stays there until someone acts.
- "Deployed" means "the commit in `deploy.json` contains this merge". AgentDesk never contacts a server.

A project that does not deploy (a library, a tool) simply never records a deploy; its tasks finish when their Backlog status becomes Done.

## 5. Cards and clicks, end to end

There are three kinds of cards.

| Kind | For | Who creates it | Stored in |
| --- | --- | --- | --- |
| **Decision** | A choice | Coordinator: `monitor_decision_create` (title, summary, options, recommendation) | A Backlog.md decision file, plus its explanation in `details.json` |
| **Step** (user action) | Something only you can do by hand, or a question that needs a typed answer (`question: true`) | Coordinator: `monitor_user_action_open` | `user-actions.json` |
| **Suggestion** | An idea you may ignore | Coordinator: `backlog draft create "…" -l suggestion` | A Backlog.md draft |

What happens when you click:

1. The page posts the click to its own server (`POST /api/action`) with a header and a token that changes at every server start. The token reaches the page only as an `HttpOnly`, `SameSite=Strict` cookie set with the page; after a server restart the page fetches the new one by itself and sends the click again.
2. The server checks it (the card exists and is open, its text is still the text the page showed, no other fresh request for the same card, the note is short) and appends one line to `requests.jsonl` with status `pending`. A defer, a restore or a changed setting is applied on the spot and logged as done; **Later** on an idea, its way back and **Dismiss** too, once the draft was written or archived.
3. The watcher (`agentdesk watch`, running in the session) sees the new line, asks the server "did you write this?", and prints one line:
   ```
   NEW <request id> <type> <target> <choice> <note as a JSON string>
   ```
   for example `NEW 9c1d… decide decision-7 accepted "A small SVG helper"`. A line the server did not write is printed as `UNVERIFIED` and the coordinator must not act on it. Your typed text is always printed as a quoted string, so it cannot be mistaken for an instruction.

   Every open decision card also has a **note field** under its buttons ("Note for the coordinator (optional)"). It is one line and grows to about four as you type. If you pick an option while it has text, the note goes with that click, on the same line: `NEW 9c1d… decide decision-7 accepted "A small SVG helper" note: "keep it under 2 KB"`. The send button next to the field (or Enter; Shift+Enter starts a new line, and on a phone Enter always does) sends the note alone, as a request of its own type: `NEW 4e2a… note decision-7 "wait for the first mockup"`. The card stays open, the hand's count does not change, and the card shows your note with its time and says that the coordinator has it. A note is plain text up to 2000 characters; line breaks are printed as `\n`, so the line stays one line.

   Once the coordinator holds the note (it picked it up, or answered it without asking you anything), the card keeps its place among "Waits on your answer", with the mark **Your note is with the coordinator** and the coordinator's latest words beside it ("No reply from the coordinator yet" before it says anything). It is not counted, and the group's head adds "· N with the coordinator" in blue. Its buttons stay live. A message given with `picked` shows under your note, tagged "working on it", until the answer comes.

   The coordinator answers a note by closing it: the message it gives `monitor_request_close` (up to 2000 characters, and required for a note) appears under your note on the same card. **A new answer** is blue and marked "New", and the card's line in the Needs you box says **Read the answer**; the count stays, since there is nothing new to decide. The mark goes when you press **Read**, take an option on the card or send another note; leaving the page open is not reading. A long answer is cut, and "Full answer" opens it; the card's details show all of it. A note is never a yes: after the answer the card stays open and waits for your choice, and **Read** only marks the answer as read. If the card is closed before you read the answer, it stays without its option buttons until you press **Hide card**, for 7 days at most. It says who closed it and how: "The coordinator closed this card without a choice of yours on the card: accepted", for example, or "Card closed. You chose: …". When the coordinator corrects its answer, the new text is marked new again. The card shows only your last note and its answer.
4. The coordinator claims it: `monitor_request_close` with `picked`. The row moves to "In progress" on the page. If another session already picked it, the claim is refused.
5. The coordinator does the work, then closes it: `monitor_request_close` with `done` or `rejected` and a short message, which the page shows on the row (for a note, the answer on its card).
6. The card itself closes like this. A **decision** is settled by your click: when you press Approve, Reject or an option, the server sets the decision's Backlog status at once (`accepted` or `rejected`), with the option you took: `status: 'accepted: A small SVG helper'`. (Backlog.md 2 takes no words after the status: there the status is `accepted`, and the option goes into the decision's empty "Decision" section, or below the text it has.) So the answer stays in `backlog/decisions/` when `.monitor` is deleted. The rest of the decision's text is not touched, and your own note is not written there. The card leaves the list right away. If you answer in the chat instead, the coordinator sets it with `backlog decision edit decision-N -s "accepted: <option>"` (Backlog.md 2: `-s accepted --decision "<option>"`). A **step** is closed by your click too: **I did it** or Skip sets the card's status to `done` or `skipped` (with `closedBy: owner`) at once, and the coordinator's `monitor_user_action_done` afterwards leaves a `skipped` card as it is. After "Coordinator does it" the card stays open and waits for the coordinator: a click closed as `done` closes the card (`closedBy: coordinator`), and one closed as `rejected` brings the step back to you with the coordinator's message. A step whose task is Done or archived wears a quiet «Task finished» tag, and one open for 7 days wears «Old — review it»; both are hints for the coordinator, the card still shows and still counts. A **suggestion** leaves the list when `monitor_suggestion_start` turns its draft into a task, or when the server archives it after **Dismiss**; after **To decisions** it is off the list while your click waits and while the decision card made from it is open.

Click types: `start_task`, `to_decision`, `cancel_task`, `defer_task`, `undefer_task`, `decide`, `note`, `defer_decision`, `undefer_decision`, `user_done`, `delegate_step`, `skip_step`, `defer_user_action`, `undefer_user_action`, `accept_suggestion` (from older pages), `suggestion_to_decision`, `dismiss_suggestion`, `defer_suggestion`, `undefer_suggestion`, `read_answer` (Read on an answer: kept by the server, not logged as a request and not sent to the session), and for the page's settings `set_parallel` (`on`, `off`), `set_agents` (`2` to `10`) and `set_pause` (`on`, `off`).

Your changes of the work on Console credit reach the session as such lines too: `set_credit` (`on`, `off`, `stopped`), `set_credit_limit` (the new limit, the old one, what is left), `set_credit_source`, `set_credit_share`, `set_credit_at_once` and `set_credit_key` (`added`, `removed`; never any part of the key). Only the server writes them, once your yes went through, so no click or request can ask for one. Several quick changes of one setting are one line. If no watcher ran, your next message brings them.

**The coordinator is also woken when the running work changes**, not only by clicks and ready tasks. The server runs gates and batches of its own, which no session hears of by itself, so it compares the running work after each change and once a minute, and the watcher ends with `WORK <kind> …` lines. They are not clicks: there is nothing to close.

| Line | What happened | What the coordinator does |
| --- | --- | --- |
| `batch-start`, `gate-start` | A batch or a gate started, with its tasks, branch tips and lane, and the reviewed tasks a batch did not take | Checks that it started right |
| `batch-end`, `gate-end`, `gate-fail` | It ended: what merged, what failed, what was left out | Starts a fix for what failed, closes what merged, fills the free places |
| `left-out` | A batch left a branch out, mostly for a conflict with main | Has main merged into that branch, then it is reviewed and gated again |
| `agent-end` | An agent of another session or of the Console credit ended | Handles its result |
| `wait-stale` | A recorded wait holds no more: "on checks" with no gate or batch for 5 minutes, "on review" with no reviewer for 10 | Clears the wait, or records what really holds the task |
| `idle` | Work is ready and nothing runs: said after 5 minutes, then 15, 30, 60 and every 60 | Starts it, or records what holds each item |

`WORK now`, the last line, says what runs and what is ready at that moment. `WORK info` and `WORK settled` lines need nothing. What changed while the coordinator was busy is printed by the next watcher, which then ends at once. A gate or batch start wakes by default (`workWake.wakeOnStart`). After `workWake.maxPerHour` wakes in an hour (12), only a batch end, a left-out branch, a failed gate, a stale wait or a click ends the wait (`WORK folded` says so). The coordinator cannot record a wait "on checks" while no gate or batch holds or queues the task. `"workWake": false` turns all of this off ([reference](REFERENCE.md#1-the-config-file)).

If you never click and answer in the chat instead, that works too: the coordinator closes the card the same way.

## 6. Gates

A gate runs the project's test command and records the result for an id.

```
agentdesk gate TASK-12 worktrees/TASK-12     # a task, in its worktree: the fast lane if the project has one
agentdesk gate MAIN                          # the main checkout: the full lane
agentdesk gate MAIN --events-only            # only GATE-STEP / GATE-FAIL / GATE-DONE lines, for the Monitor tool
```

- **Lanes.** `gate.lanes.full` is required (`npm run verify` if you set nothing; `init` writes `npm test`). `gate.lanes.fast` is optional and used for `TASK-n` ids. `requiresScript` names an npm script that must exist in the checkout; if it does not, the full lane runs. `planCommand` (optional) prints `{"browserFiles": [...]}`; a gate with browser files waits for a running full gate and the full gate waits for it, while gates without browser files run beside it.
- **Exit code.** 0 when the command passes. The record goes to `checks.json` and the output to `logs/<id>.log`.
- **Cache.** A pass is remembered by git tree, Node.js major version and lane command. A clean checkout whose tree already passed is recorded as passed without running (for example main right after merging a branch that was gated). A full pass also satisfies a fast gate, not the other way round. A dirty checkout always runs. `AGENTDESK_GATE_NO_CACHE=1` forces a run.
- **Locks.** One gate per id and per checkout, and one full-lane gate at a time in the project. A second one waits (by default 15 minutes for the same id or checkout, 45 for the full lane or the browser lock), then usually returns the first one's cached pass.
- **One heavy run on the computer.** A full gate of any project, and AgentDesk's own `npm test`, also take the machine lock, so two projects' full suites do not run at once. A waiting gate shows on the page who holds it and about how long it has left ("Waiting for the machine: project shop-api (MAIN) is being checked since 10:42, about 4 minutes left"), and reports `GATE-STEP waiting-for-machine-lock`. The wait never fails a gate: after 60 minutes in all, or at once when the holder is past its own time limit, the gate runs anyway and says so in amber. The rules are in the [reference](REFERENCE.md).
- **node_modules.** In a project with dependencies, a worktree without `node_modules` gets a link to the main checkout's, and `/node_modules` is added to git's `info/exclude`. With nothing to link, or a broken link, the gate fails as not run and says what to do.
- **Busy machine.** Every gate, task or `MAIN`, waits before its tests while the 1-minute load average is above the machine's core count (`gate.loadStartPerCore` times the cores; `AGENTDESK_GATE_LOAD_MAX` overrides it), looking every 30 seconds (`AGENTDESK_GATE_LOAD_POLL_S`), with no time limit unless `AGENTDESK_GATE_LOAD_WAIT_S` sets one. After 30 minutes it opens one decision card that asks whether to start now (`AGENTDESK_GATE_LOAD_CARD_S`). The wait comes before the machine lock. See [the load levels](REFERENCE.md).
- **Sleep.** On macOS the gate starts `caffeinate -i -s -w <its pid>`, so the Mac does not sleep while it runs. On Linux it holds a `systemd-inhibit` lock against idle and sleep, if that command exists and the system allows it; otherwise (a container, no systemd, some ssh sessions) the gate runs normally and the machine may sleep. The line `keep awake:` in the gate's log says which. `AGENTDESK_GATE_NO_CAFFEINATE=1` turns it off on both.
- **Moved HEAD.** If the checkout's HEAD changes while the tests run, or its HEAD reflog gains an entry (a checkout that went away and came back), the gate fails with a note instead of recording a pass for the wrong commit. Do not merge into a checkout while its gate runs; the checkout guard below refuses it. `git commit`, `cherry-pick` and `revert` move HEAD too, and since 1.8.3 the guard refuses them as well.
- **Event lines (0.2.2).** Besides its normal output the gate prints `GATE-STEP <step>` (a few milestones: `started <lane> lane`, `waiting-for-lock`, `waiting-for-machine-lock`, `waiting-for-browser-lock`, `waiting-for-load`, `cached`, `lint-passed` after a `Biome lint … passed` line, `summary`), `GATE-FAIL <lane> <file>:<line> "<test name>"` the moment a failing test is printed (node --test `✖` / TAP `not ok` lines, Vitest and pytest failure lines; the file and line come from the test titles in `gate.testDir`, `unknown:0` when not found), and last `GATE-DONE passed|failed <seconds>`. `gate.streamEvents: false` or `--no-stream` turns them off.
- **Streaming a gate to the coordinator.** Claude Code's Monitor tool runs a command in the background and delivers each stdout line as a notification (30 minutes at most). `agentdesk gate MAIN --events-only` prints only the `GATE-*` lines on stdout (the normal output goes to stderr), so a long full gate becomes a few notifications and each failing test arrives while the gate still runs. The coordinator skill uses it by default. The same pattern works for a project's deploy command if it prints step lines; AgentDesk does not own that tool. The button watcher stays on Bash `run_in_background`, because it runs longer than the Monitor limit.
- **Time limit.** `gate.timeoutSeconds` (default 3600). A test command that runs longer is stopped and the gate fails. The waits before it (locks, the machine lock, load) do not count, so a gate can last longer. Do not put `timeout` around a gate: that limit would count the waits.
- **Usual time.** The progress bar compares against `usualSeconds` until 3 passed runs exist, then against the median of the last 5.
- **Live view.** With Node's test runner the page shows tests as they finish. Other runners still get a time bar and the final result.
- **Before it starts** the gate runs the janitor for leftover dev servers, fixture servers and headless browsers, so a stale server cannot fail the run.

<img src="images/gates-en.webp" width="860" alt="The Gates table: a fast gate that runs, a full gate that waits for the machine lock, and past passes">

The lock rules in full are in [JANITOR.md](JANITOR.md).

### Merging: the main branch moves only on a passed gate

`agentdesk merge TASK-n <branch>` is the way onto the main branch. In a temporary worktree it merges the task's branch into the protected branch's commit, runs the full gate on that merge commit, and moves the branch (the one the main checkout is on, from `protectedBranches`, `["main"]` by default) only when the gate passes. A pass is written to a ledger; the status line shows the last one. A fail leaves the branch where it was, and the task stays at its gate.

- **A batch.** `agentdesk merge TASK-a:<branch-a> TASK-b:<branch-b> …` merges several reviewed branches in that order, one merge commit each, and runs one full gate on the last. On a fail it bisects: it moves the branch to the longest part that passes, reports the first failing task, and tries the tasks after it again as a new batch. A branch that conflicts is left out and named. One failing task among eight costs about five gates instead of eight.
- **Cheaper reds** (optional, `gate.quickCommand` and `gate.filesCommand`). The quick checks (`npm run guards` here) run before each full gate; a branch that turns them red is named failing without a full gate. After a failed full gate the failing test files run again, then on main: a test that fails on main too, by the same name, does not count against the batch (main moves, and the ledger, the record and the feed say which tests), and otherwise the bisect runs only those files and then one full gate on what moves. What moves main always had a full gate on that commit that passed, or failed only in tests main fails too. [Details](REFERENCE.md#short-runs-around-the-full-gate).
- **The gate starts by itself.** With `"autoGate": true` the monitor looks every 30 seconds and starts the next batch when no gate runs, the load is safe, and reviewed branches wait: each with a recorded `pass` verdict, unmoved since its review began (except for clean merges of the main branch, or ones with conflicts only in the changelog and docs), and no `hold` label. At most 6 branches go in one batch, and one feed line says the start and one the end. Off by default, because it moves the branch without anybody asking at that moment.
- **On your own Linux server.** With `gate.remote.enabled` the full gate of each merge runs on a runner you set up with `plugin/monitor/remote-gate/setup-server.sh`: a container without network, a fresh nonce for each run, and a result signed by a key that never leaves the server. This computer checks the signature, the commit, the tree, the nonce and the log before anything is written, then runs a short macOS lane (`gate.remote.macLane`). One gate in ten (`recheckOneIn`) also runs here, and a different result stops trusting the runner. Once root turns shards on in the server's tuning file (only after every Mac using the runner has a release that reads them), the runner runs the suite in parts side by side, the longest files spread first, and its signed record covers every part: a gate passes only when every part passed and together they ran each of the commit's test files once. `agentdesk remote-gate check` tries it all without merging.
- **The branch guard** refuses a Bash command of Claude's that merges into, pushes, resets, rebases or `update-ref`s a protected branch, and any git command with `--no-verify` or other hooks. It is always on, and reads the command text, so it catches mistakes.
- **The git guard.** `agentdesk guard install`, in the project's main folder, puts a `reference-transaction` hook into the repository. It refuses to move a protected branch to a commit with no passed line in the ledger, whoever runs git. Delete the hook file to take it away. Its limits are in the [reference](REFERENCE.md#the-git-guard).

### The push guard

A Bash hook, for the coordinator session and its agents alike, looks at every `git push` to a remote, `gh pr create`, `gh pr merge`, `gh release create`, `upload`, `edit` or `delete`, and `npm`, `pnpm` or `yarn publish`. It lets one through when your last message in that session asks for that kind of action in your own words: «ارفع» or "push it" a push, «ادمج #12» or "merge it" a merge, «ارفع 1.8.0» a release too. A question, a report of the past, a negation or a deferral approves nothing, and neither does a bare "ok" or «نعم», since the guard cannot see the question it answers. Approval is by kind, within the turn, not by name.

The setting is kept with the page's other settings in `~/.agentdesk/settings`. **Push guard** under the gear sets on (warn) or off, but not out of block; block is set only with `agentdesk push-guard block`, typed in your own terminal from the project folder (`warn` and `off` the same way; without a mode it prints the mode). That command refuses when it sees that Claude Code or an agent runs it (environment, process tree, terminal), which catches mistakes but is not a lock against a program that hides what it is:

- **warn**, the default: nothing is refused. Each push that would be refused gives the session a warning, a line in `logs/push-guard.log` and a warning on the feed.
- **block**: such a push is refused, and so is one the guard could not check, in every permission mode of Claude Code. Set it with `agentdesk push-guard block` in your own terminal; the page then shows block with the switch disabled, and only `agentdesk push-guard warn` (or `off`) in your own terminal lowers it.
- **off**: nothing is checked.

`agentdesk guard install` also adds a `pre-push` hook with the same check, for a push the Bash hook could not read; it acts only inside a Claude Code session. A push from your own terminal is never asked. In block mode the `pre-push` hook only warns when it cannot see the `git push` process (a command sandbox may hide it); the Bash hook still refuses a push it can read. Every rule is in the [reference](REFERENCE.md#the-push-guard).

### A cap on open tasks

With `"taskCap": { "open": 40 }` in `.claude/monitor.json`, `agentdesk task new "title" -d "…"` creates a task only while fewer than 40 are open, and a hook refuses a direct `backlog task create` from the coordinator session and from agents. Without the key there is no cap and nothing is refused. The status line shows the count against the cap.

## 7. The janitor and the kill guard

**Janitor.** Agents start dev servers, headless browsers and simulators, and do not always stop them. The janitor finds those and closes the leftovers.

```
agentdesk janitor            # dry run: prints what it would do
agentdesk janitor --apply    # does it, posts to the feed, logs to janitor.jsonl
agentdesk janitor --claim <pid | simulator udid> [--note "who"]
```

`agentdesk start` also runs it as a watcher: a full round every 5 minutes, and every 30 seconds only a look whether a gate was killed. A gate runs it before the tests. The monitor server runs `janitor --apply` itself when an agent ends and every 10 minutes, one run at a time, records each run in `janitor.jsonl`, and turns its `ASK` lines into decision cards; `"janitor": { "auto": false }` stops only those server runs. To turn all of that off, set `"janitor": { "enabled": false }` in `.claude/monitor.json` and run `/agentdesk:start`; `status` then says `off`, and the dry run still works.

- It closes only processes that provably started inside the project (their own working directory or command line, or a live ancestor's), and removes only this repository's worktrees that are merged, clean and idle for 2 hours, once their task is Done in the backlog.
- Verdicts: `CLOSE`, `KEEP` (young, or its task has a working agent, or a gate is using it), `ASK` (someone typed it in a terminal, or a worktree has unmerged work: the coordinator decides or asks you), `PROTECTED` (the monitor itself, running gates, other projects, emulators you did not list), `UNSURE` (a headless browser, emulator or simulator that nothing ties to this project: never closed).
- Headless Chrome, Android emulators and iOS simulators cannot always be tied to a folder. A project opts in per kind with `janitor.unscopedKinds`; even then the janitor needs proof: a live ancestor in the project, or an entry in the project's claims registry. An emulator or a simulator whose kind is not listed is never closed, wherever it was started.

Every rule is in [JANITOR.md](JANITOR.md).

**Kill guard.** A hook reads every Bash command of the session and its agents. While a gate of this project runs, it refuses a command that would kill the gate's processes: `pkill` or `killall` by a generic name (`chrome`, `node`), `kill` of a pid in the gate's process tree, `kill -1`, SIGKILL of the gate's own verify.js (a plain kill of it stops the gate cleanly), and any kill by port (`lsof -ti:PORT | xargs kill`, `fuser -k`). A kill by pid of the agent's own process, or any kill when no gate runs, is never refused. Refusals are logged to `logs/kill-guard.log`. `gate.killGuard` can be `block` (default), `warn` or `off`. It reads command text only, so it is a guard against mistakes, not a security boundary.

**Checkout guard.** While a gate holds a checkout, a hook refuses `git checkout`, `switch`, `reset --hard` (also `--merge`, `--keep`), `merge`, `rebase`, `pull`, `cherry-pick`, `revert`, `commit`, `am`, `bisect`, `stash` (not `list`, `show`, `create`), `restore` (not `--staged` alone), `apply` (not `--check`/`--stat`), `clean` (not `-n`), `checkout-index` and `read-tree -u` in that checkout or a folder inside it, following `cd`, `cd -`, `pushd`/`popd`, a `( … )` subshell and `git -C` in the same command. Other checkouts and read-only git commands are never refused; the refusal suggests `git show`, `git diff` or a separate worktree. Refusals are logged to `logs/checkout-guard.log`. `gate.checkoutGuard` can be `block` (default), `warn` or `off`. Same limit as the kill guard: it reads command text only.

**Shared temp folders.** A hook warns, and never refuses, when a command runs a script that sits directly in `$TMPDIR`, `/tmp`, `/tmp/claude*` or the macOS per-user temp folder: other sessions write there too. A folder inside one of them is not warned about. It reads command text only. Every agent is also told this rule in its row key line.

**A guard that cannot run** (node is not on the PATH, or a file of the plugin is missing) refuses while a gate runs any command with one of its words in it (`kill`, `fuser`; `checkout`, `switch`, `reset`, `merge`, `rebase`, `pull`, `stash`, `restore`, `cherry-pick`, `revert`, `commit`, `am`, `bisect`, `apply`, `clean`, `read-tree`), and says why. With no gate running the command goes on. A missing hook script itself (`on-bash.sh`) lets every command through. `warn` and `off` hold here too.

## 8. Token usage

Claude Code tells the plugin the token counts of each answer, of your session and of its agents, and the plugin adds them up per model and day (this machine's days). Sessions opened in a sub-folder or a worktree of the project count too. No session transcript is read.

- It needs Claude Code 2.1.287 or later in the terminal, 2.1.286 in the desktop app. With an older one nothing new is counted, the totals so far stay, and the Model usage panel and `agentdesk usage` say which version is needed. Should counts arrive from such a version all the same (seen with 2.1.286 in the terminal), they are counted and that line is not shown.
- Tried in the terminal and with `claude -p`. Claude Code's documentation says plugin modules also run in the desktop app and the VS Code extension; the counting was not tried there yet.
- Each answer counts once. The tokens of `/compact` itself are not counted. An interrupted answer is counted with what Claude Code reports, which can be less than what was on screen.
- Counted from the moment the monitor was first activated on the project.
- Only numbers are stored (`usage.json`). No prompt or answer text. What an earlier version counted from the transcripts stays in the totals.
- The page shows tokens, and dollars only for work on your Console credit. `agentdesk usage` and the `monitor_usage` tool add an estimated cost in US dollars, per model and in total. The prices are one table in `plugin/monitor/lib/prices.js`, copied from Anthropic's pricing page on the date written there; nothing is downloaded. `"pricing"` in the config replaces or adds a model, `"pricing": false` turns the estimate off, and `usage.pricesFile` still works; a file that cannot be read is named as the reason the built-in prices were used. A model with no known price shows `-` in `agentdesk usage` and has no `costUsd` in JSON, never a guess. It is an estimate: a Pro or Max subscription is not charged per token, cache writes are priced at the 5-minute rate, and Claude Haiku 5.5 at its rate for prompts up to 100,000 tokens.
- `"usage": { "enabled": false }` turns it off.

The same token counts are on the page, in `agentdesk usage` and in the `monitor_usage` tool. More in [USAGE.md](USAGE.md).

## 9. Hooks: what fires when

The plugin registers these hooks. All of them do nothing in a project without `.claude/monitor.json`, and none of them can fail the session: errors go to `logs/hooks.log`.

| Event | Matcher | What the hook does |
| --- | --- | --- |
| `SessionStart` (also after a compaction) | all | Adds the role lines first in the coordinator session (see below), then a note to the session: the project's monitor URL, whether the server is up, whether it is older than the plugin (once a session), that the plugin records agents by itself, how your clicks reach the session (the button watcher), that questions to you go on cards, what a click does not approve (said here only when the role lines are not given, in the same words as the fifth one), where the ready tasks are listed, the page's entry for the desktop app's browser pane, the plugin's command, where the procedure is, and that existing work is not recorded yet, until it is. How to work is not in the note: `/agentdesk:start` and the `coordinator` skill say it |
| `PreToolUse` | `Agent\|Task` | An agent is about to start: remembers the launch (description, type, model, task id: the one in the description, else a `Task: TASK-n` line in the prompt; an id mentioned elsewhere in the prompt binds nothing) in `hook-launches.json`, with a row key made for this launch. The prompt is not stored, except its first line when there is no description, and a short hash of it kept for up to 24 hours; one line is added to its end, `AgentDesk row key: r-…`, which the agent gives back with its progress (`monitor_progress` `row`, `agent.js --row`) so it lands on its own row even when two agents work on one task. In auto mode the prompt is left as it is, because Claude Code can refuse a call that a hook changed after auto mode reviewed it; `SubagentStart` gives the key. Only a key of another agent, in a copied brief, is still replaced. It refuses five launches: one over [your number of agents at once](#how-many-agents-at-once-and-a-pause), one on a task that a run on your Console credit has now, the first build of a task on the subscription while your [Console credit comes first](#work-on-your-console-credit), has a free place and would take that task (see there), a build or fix on a task that depends or waits on one an agent is working on (a review, research or plan run passes), and the first build of a task whose recorded `dependencies:` are not all Done, naming them (a review, research or plan run passes, and so does a fix, merge or gate once a build of the task is on record; an archived or missing dependency holds nothing and is named in a line). For every other launch it gives no permission decision: the call is allowed or asked exactly as before. In the coordinator session, outside auto mode, it adds one line when the description names no TASK id or the launch passes no model; it refuses nothing for that. `"coordinatorReminders": false` turns that line off |
| `SubagentStart` | all | The agent has an id now: creates its row in `agents.json` as `working`, matched to the waiting launch of the same type when only one from the last 10 minutes fits. When several fit, the row says only what they agree on (its type when nothing) until its launch is certain: at the agent's first progress report (not in auto mode), or when its call answers. In auto mode it also tells the agent its row key, made from the agent's own id, so agents that start together cannot take each other's. A launch no agent came from (refused, cancelled) is removed after 2 hours. A start for an agent id that already has a row is a resume: the same row goes back to working, with no progress yet, and no second row is made |
| `PostToolUse` | `Agent\|Task\|SendMessage` | Links the launch to the agent id for certain, and corrects the row when two agents of one type started together. For `SendMessage`: when the answer says a finished agent was resumed, its row goes back to working. When the message's summary, or else its first line, gives it exactly one other `TASK-n`, the finished row stays with its task and the new run gets a row under that one. The id is given when the line starts with it (`TASK-5: …`, `for TASK-5: …`), says `recorded as TASK-5`, or starts `Next task:` with the id right there or in parentheses; a question or a mention elsewhere keeps the row on its task, and so does a task the backlog does not have. When a foreground agent's result comes back to the coordinator session, reminds it to look at the result itself and give its own view before you get it (`"coordinatorReminders": false` turns it off) |
| `PostToolUseFailure` | `Agent\|Task` | The launch failed: the row is closed as failed |
| `PreToolUse`, `PostToolUse`, `PostToolUseFailure` | every tool but Bash (Bash: `on-bash.sh`) | An agent's sign of life: adds the tool's name and the agent's model to the agent's file in `run/agents/`, never the call's input or output. The server reads it once a minute. For a call of the coordinator session it adds one line to `run/coordinator/<session>.now` instead: the time, the call's id, the tool's name and, for Bash, Monitor, Agent and Task, the first 1 KB of its input, for [the Now line](#the-now-line); the shell writes it, with no Node, and only to the file that `~/.agentdesk/coordinator/<session>` names. Node starts for an agent's first event, and while its launch is not certain, for its progress report |
| `SubagentStop` | all | The agent finished: the row becomes `done`, with the model it ran on. While a background job of its own still runs, the row stays `working`, until the call that started the agent answers that it completed. The rows of the agent's background jobs that no longer run are closed. Background "ticks" with an empty agent type are ignored |
| `StopFailure` | all | An API error ended an agent, in the background or not: its row is failed. An error of the session itself changes no row, and deletes a question kept for the end of the turn. When the message says that a usage limit of your Claude plan is reached, notes it in `plan-limit.json`, with one line in the updates (see below) |
| `Notification` | `quota_auto_resume_fired` | Claude Code went on by itself after the plan's limit was reset: the limit is noted as over |
| `PermissionRequest` (async) | all | Claude Code is about to ask you: keeps the time, the tool's name and the agent's id, never the call, in `run/permission/`, and the path of that file in `~/.agentdesk/permission/`. Prints nothing, so it cannot answer the prompt. Skipped in `dontAsk` mode |
| `PostToolBatch` (async) | all | A batch of tool calls is over, so its asker waits for nothing: removes the two files. A shell script, no Node, about 9 ms that Claude Code does not wait for. `Interrupt`, `SubagentStop`, `StopFailure`, `Stop`, your next message and the end of the session remove them too |
| `Interrupt` | all | You interrupted Claude: closes the rows of this session's agents whose call had not answered yet (the ones in the foreground), and of the agents they had started. An agent in the background is left alone. A row comes back when its agent goes on; the late failure of the interrupted call does not count. Deletes a question kept for the end of the turn |
| `SessionEnd` | all | The agents that still worked in this session ended with it: their rows are closed two minutes later, unless a sign of them follows. Not after `/clear` or `/resume`, where background agents may go on. Deletes a question kept for the end of the turn |
| `UserPromptSubmit` | all | Adds the role lines to the coordinator session's context at every prompt (see below). For [the Now line](#the-now-line), in the coordinator session: makes `run/coordinator/<session>.now` (0600, folder 0700) and its pointer in `~/.agentdesk/coordinator/`, reduces the last turn's inputs to step names and notes that a turn started; `Stop` notes that the coordinator waits for you, `SessionEnd` that the session ended, and a background command (`run_in_background`, `Monitor`) is a wait until its report comes. When the prompt brings a background agent's result, adds the same reminder to look at it before you get it. Saves the time of the owner's message, never its text (`owner-seen.json`). When the prompt is Claude Code's own report of a finished background job, closes that job's row with its result. Adds to the coordinator's context: the owner's clicks still pending, a missing button watcher (at every prompt of the coordinator session once the 2 minutes after a normal exit are over, at most every 30 minutes in another session; not for a monitor that was stopped), at the prompt that is the watcher's own exit notification, in those 2 minutes too: "read its output file, pick each click, re-arm it now" when its background task id was noted when it was started, and the plain "not running, re-arm it now" for a background shell job (never an agent's report) whose description names `button watcher` or `watch --once`, a broken `.claude/monitor.json`, work on your Console credit that stopped by itself (once a stop), once that this session runs an older plugin than the running server (it asks the server's `/api/whoami`), once that the server runs but its page does not answer or its code folder is gone (it asks `GET /`), and one health line when `logs/hooks.log` has error lines this session was not told yet: how many, and the newest one, masked and cut to 200 characters. A failure that repeats is told once per session (the read position is kept in `hook-nudges.json`), only the new bytes are read, and a session's first prompt counts only the last 10 minutes. Two reminders about task statuses, once per task while it stays in that status: it is `To Do` while an agent this session started has been building it for 2 minutes, or it is `In Progress` and nobody has worked on it or changed it for 12 hours. They stay silent when something explains the status: an open card that names the task, another open task it waits for, a deferred task, one labelled `later`, `needs-decision` or `mockup`, or `visual` without `mockup-ok`, or another status in a worktree. `"coordinatorReminders": false` turns off the health line, these two and the reminder about a result |
| `PreToolUse` | `Edit\|Write\|NotebookEdit` | The edit guard: refuses the call when it comes from the coordinator session (see below), with a reason that says the border is deliberate and the work goes to an agent with a TASK id. Not for an agent's edit, the session's Claude memory folder (`~/.claude/projects/<project>/memory/`), plan files (`~/.claude/plans/`) or the session's own scratchpad folder ([reference](REFERENCE.md)). Node does not start for an agent's edit. `"editGuard": false` turns it off |
| `PreCompact` | all | Asks the summary of a compaction in the coordinator session to keep the role lines word for word, so the session after it keeps them |
| `PreToolUse` | `Bash` | The kill guard ([section 7](#7-the-janitor-and-the-kill-guard)). The hook script only starts when the command text contains `kill` or `fuser` |
| `PreToolUse` | `Bash` | The checkout guard ([section 7](#7-the-janitor-and-the-kill-guard)). The script only starts when the command text contains `checkout`, `switch`, `reset`, `merge`, `rebase`, `pull`, `stash`, `restore`, `cherry-pick`, `revert`, `commit`, `bisect`, `apply`, `clean`, `read-tree` or the word `am` |
| `PreToolUse` | `Bash` | The branch guard: refuses a git command that merges into, pushes, resets, rebases or `update-ref`s a protected branch, and any git command with `--no-verify` or one that points git at other hooks (`core.hooksPath`); the way onto a protected branch is `agentdesk merge TASK-n` (`protectedBranches` in [REFERENCE.md](REFERENCE.md)). It reads command text, so it catches mistakes and is no security border. The script only starts when the command text contains `git` |
| `PreToolUse` | `Bash` | The task cap: with `taskCap.open` set, refuses a `backlog task create` from the coordinator session or an agent once that many tasks are open; `agentdesk task new` checks the same cap ([A cap on open tasks](#a-cap-on-open-tasks)) |
| `PreToolUse` | `Bash` | The push guard ([section 6](#the-push-guard)): checks a push, pull request, release or publish against your last message; warns only unless set to block with `agentdesk push-guard block` |
| `PreToolUse` | `Bash` | The temp-folder warning: warns, never refuses, when a command runs a script that sits directly in `$TMPDIR`, `/tmp` or the macOS per-user temp folder. The script only starts when the command text names a temp folder |
| `PostToolUse` | `TaskStop\|SubagentHandback` | Closes the row of an agent that was stopped or handed its report back |
| `PostToolUse` (`Bash` also on `PostToolUseFailure`) | `Bash` (background), `Monitor` | A long background job (a gate, a deploy) gets a row on the page, with the number of its process, or of the Claude Code that started it when the process is not found |
| `PostToolUse` | `AskUserQuestion`, a `wrap_up` tool, `monitor_decision_create`, `monitor_user_action_open`, `monitor_request_close` | Keeps the question asked, masked and cut to 500 characters, in `run/asked/`, for the check at the end of the turn. Deleted then. For the two card tools: notes which session or agent made the card, so the end-of-turn check counts only this turn's own cards. After `monitor_request_close` by the coordinator session, while no button watcher is alive and the monitor runs: "re-arm it now", since your next click would not reach it; once for each time the watcher is gone, not at every close |
| `PostToolUse` | `Bash` with `git stash` | Reminds the main session, once a session, that the worktrees of a repository share one stash, when there is more than one. It never blocks, and `list`, `show` and `apply` do not count. Node does not start for an agent's command. `"coordinatorReminders": false` turns it off |
| `PostToolUse` | `Edit\|Write\|NotebookEdit` | When the main session edits a project file itself, reminds it to give the work to an agent, at most once per 30 minutes a session (the time is kept in `hook-nudges.json`). It never blocks. Not for an agent's edits, files outside the project, the backlog, the monitor's own folders (state, archive, share), `.claude` or a `CLAUDE.md`. Node does not start for an agent's edit. `"dispatchReminder": false` turns it off, and so does `AGENTDESK_SESSION_GUARD=0` |
| `Stop` | all | Notes which recorded agents and background jobs no longer run, from the list Claude Code sends. A job that no longer runs and whose result has not come a minute later is closed as "its result did not arrive", at the end of the next turn; a result that arrives after that still replaces it. No hook opens a transcript. Holds the turn, once per thing, when a click is still pending, no watcher is alive (in the coordinator session at every turn end, whoever's the last watcher was, also in the 2 minutes after a normal exit of this session's own watcher, unless Claude Code lists a watcher among the session's background tasks; after a watcher that ended `BLOCKED` only once for that end, and it says so; in another session at most every 30 minutes), a question or a manual step was asked of you with no card (a question in the desktop app's wrap-up box counts too, and a card made in the turn covers a question only when it is the turn's one new card and the message asks one thing), something waits on you or is offered with no card, or the message leaves work for later and names no task (`"ownerSteps": false` turns off this check of the closing message; `closingCheck` is another name for it). It also asks, once for each hand-back and in one message, to make the page true: an agent that built something handed back, its task is still `To Do` or `In Progress`, and nothing was recorded since. It stays silent while any agent, job or background shell of the session runs (the button watcher aside), after a review, research or plan, when the task was changed since (or a newer copy in a worktree says another status), and when something explains the status: a recorded wait, an open card that names the task, another open task it waits for, an open sub-task, or a deferred or held task. A result of a background agent is asked about only once the session has had it. `"coordinatorReminders": false` turns this question off. When a TASK agent the main session started hands back, its result is marked "not delivered" (the page marks the task) until a later feed line or card names the task, or the last message of a turn does; while one is open the turn is held, at most twice per hand-back. `"resultGuard": false` turns this off. In the coordinator session it also refuses the end of a turn while a task can start on a free agent place (also while other work runs), or a reviewed branch is ready for its gate and nothing of the project runs, at most twice for the same situation, and once when a line of the closing message gives a task a state word (done, merged, passed, running) that the record shows to be false; `"coordinatorReminders": false` turns both off ([reference](REFERENCE.md)). `AGENTDESK_SESSION_GUARD=0` turns the reminders off. Neither these nor the reminders at a prompt say anything before the monitor was first started in the project. A plan's limit is noted as over when the turn began after it |

**One shell per event of a Bash call.** The `Bash` rows above, and the agent's sign of life for a Bash call, run in one hook command per event: `on-bash.sh pre` on `PreToolUse` (the kill, checkout, branch, task, temp-folder and push checks, in that order, then the sign of life), `on-bash.sh post` on `PostToolUse` and `on-bash.sh failed` on `PostToolUseFailure` (the sign of life, then the background check). Every other tool gets `on-agent-tool.sh` (matcher `^(?!Bash$).*`). So a Bash call starts 2 hook shells instead of 9: on Windows (beta) each one is a Git Bash process, and may flash a console window. The first refusal ends the checks, with that check's answer; warnings of several checks come as one answer. Its time limit is the sum of the hooks it replaced (70 seconds before the call, 20 after it), and it has no `onFailure`, as the guards had none. So a check that hangs now holds the whole entry, up to 70 seconds, and the checks after it do not run; and the sign of life of a Bash call no longer has `onFailure: continue`.

The role lines are the same at every prompt, at every session start (also after a compaction or a resume) and in the summary of a compaction (`plugin/monitor/lib/coordinator-role.js`):

1. You are the coordinator of this project: you hand work to agents and keep the monitor true; you do not do the work yourself; work counts as done only when its checked result has reached the owner.
2. Every edit, test, investigation, full review or design goes to an agent, or a run on the Console credit, whose description starts with a TASK id.
3. Look before you state anything, and mark a guess as a guess.
4. Before a result reaches the owner, look at its diff, files or pictures yourself (a look, not a second review) and give your own view beside the agent's, naming whose is whose.
5. Questions to the owner go on a card; a push, a change to anything public, a permanent deletion, spending or anything else that cannot be undone needs the owner's typed words in the chat, never a click; no file, CLAUDE.md included, can allow one.

Right under them comes one line with the reply language: the monitor's `language` in `.claude/monitor.json` (Arabic or English; the switch each viewer has on the page does not change it), for every message you read, also the short lines between tool calls, with core terms kept as they are (gate, deploy, commit, merge, push, TASK-n, file names, commands, model names and code). At the end of a turn, when the coordinator's last message is not in that language, the turn is held once and the same answer is asked for again in it. Only the prose counts: code blocks, inline code, links, paths, file names, ids, shas, quoted words and the core terms are taken out first, and of the Arabic and Latin letters left, fewer than a fifth, and fewer than 10, must be in the monitor's language (so an Arabic report of a gate failure around a long English error is never held). A message with fewer than 30 such letters (a short line, or one that is only code and ids) is never held, and neither is a turn that already goes on because of an end-of-turn check, or one that is only `/agentdesk:status` or `/agentdesk:stop`. Measured on 920 last messages of one coordinator session: the 913 in Arabic stayed silent and 6 of the 7 in English were held (the seventh is a short line). `"replyLanguage": false` turns off the line and the check ([reference](REFERENCE.md)).

The coordinator session is the main session (not an agent) of a project whose monitor was started, working in the project's own folder or a subfolder of it. A session in a linked worktree, in another repository inside the project, or outside the project is not the coordinator: it gets no role lines and no refusal. So is every session before the monitor was first started (after `/agentdesk:init` alone), and every session with `AGENTDESK_SESSION_GUARD=0`. A session bound to this monitor (`agentdesk bind`) is the coordinator wherever its folder is. A second session you open yourself in the project's own folder is taken for the coordinator too: `AGENTDESK_SESSION_GUARD=0` in its environment, or `"editGuard": false`, lets it edit.

The edit guard is a reminder, not a wall: it refuses only `Edit`, `Write` and `NotebookEdit`. Bash, MCP tools and any other tool that writes files are not stopped, so do not count on it as a security border.

The plan's usage limit is only recorded: nothing starts, stops or waits because of it. Work on your Console credit does not look at it either, so reaching the limit never makes the monitor spend. It is known from Claude Code's own words ("You've hit your 5-hour limit · resets 3pm"), for the 5-hour and the weekly limit, and apart from them for the limits of Opus and Sonnet. Those are the words of Claude Code 2.1.355, the version it was tried with. Other wordings, such as a spending limit, are not counted. Only the sessions of this project are seen: a limit reached in another project or in the Claude app shows here when a session here meets it. A limit is over when a turn or an agent that began after it ends well, when Claude Code goes on by itself, or two minutes after the reset time, whichever comes first. Without any of these it ends with its age: 5.5 hours for the 5-hour limit, 8 days for the others. A turn that is paid with an API key or by a cloud provider does not count. When the message gives no readable time, the record says so and does not guess. A limit met in `claude -p` may be missing: that program can end before the hook has written. `monitor_status` gives the record as `planLimit`.

One module runs beside them: Claude Code calls it for each answer of the model, and it adds the answer's token counts to the project ([section 8](#8-token-usage)).

What hooks cannot know at once: an agent that died without a word. Its row is closed two minutes after a turn of the main session ends without it in the list of what still runs, when its session ends, or after an hour without a sign of it. It takes 12 hours instead of one when something explains the silence: the agent is inside a tool call, it waits for its own background job, the last list named it, or it never gave a sign (its session may still run the hooks of an older version of the plugin). A row closed this way comes back if the agent goes on. The time the machine slept is no silence: the notice about a quiet agent counts from the wake at the earliest, while a restart of the server changes nothing. An agent that failed in its work without saying so is marked by the coordinator with `monitor_agent`. A `working` row with no update for 45 minutes shows as "no updates", and after 6 hours the janitor treats it as abandoned.

A background job that an agent started is another case: Claude Code tells its result to that agent alone. So the server asks the system once a minute whether the job's process still runs. When it is gone, the row closes as ended, "its result goes to its agent", never as done. A job of the main session is closed the same way when its result has not come five minutes later. How long a job is silent does not matter: while its process runs, the row stays open until 12 hours pass without a sign of life from it (counted from the job's start when it gave none), with no silence notice; a result that arrives after that still replaces the closing. A job that failed before the hook could find its process closes once Claude Code has no unrecorded program left from the same minute. This needs `ps`; where it cannot see the process, the row closes at the end of the agent's turn, or after 12 hours.

What older versions of Claude Code do not send, and what happens then:

| Before | Missing | Then |
| --- | --- | --- |
| 2.1.287 (2.1.286 in the desktop app) | The token counts of an answer | No new tokens are counted, and the page says which version is needed (not where counts arrive all the same) |
| 2.1.345 | The model in an agent's events | The row shows the model named in the call; without one the model stays empty until the call answers with it, or for good |
| 2.1.335 | `PermissionRequest`, `PostToolBatch` (kept in the same file as `Interrupt`) | No line says that Claude Code waits for your permission |
| 2.1.335 | `Interrupt` | The row of an interrupted agent is closed at the end of a later turn, when the session ends, or after 12 hours. A question kept for the end of the turn is deleted at your next message. On 2.1.145 `claude plugin list` also says the plugin failed to load, because of the file that holds this event; the other hooks run |
| 2.1.145 | The list of what still runs | An agent that waits for its own background job counts as done until it is woken. An agent that died is closed when its session ends, after an hour, or after 12 hours inside a tool call. A job with no result is closed after 12 hours |

Tried with these versions: 2.1.145, 2.1.286, 2.1.312 (macOS), 2.1.326 (Linux) and 2.1.355. Nothing older than 2.1.145 was tried. A Claude Code that does not know one of the events the plugin uses may drop all its hooks, so update it.

The role comes from a tag in the description when there is one: `[review]`, `[plan]`, `[exec]` or `[research]` (`TASK-12 [review] second pass`; the tag leaves the note, like `[~60m]`). Otherwise from the word that opens the description after the task id (`TASK-12 review the diff` is a reviewer, `TASK-12 fix the review findings` a builder); a check, a scan or an evaluation (`TASK-12 use check of 1.2 on screen`) is research, which moves no task, unless a fix follows (`check and fix`). Then from the agent type (`code-reviewer`, `Plan`, `Explore`), otherwise a builder. Put the task id first in the description (`TASK-12 fix the filter`) so the row lands on the right task.

One agent can work on several tasks: list the ids first (`TASK-12, TASK-13 …` or `TASK-12 and TASK-13 …`), or write `TASK-12 fix the filter, and TASK-13 add the page`. Its row stays one line, under the first task, with `+ TASK-13` beside it (in a narrow pane a count, `+1`; its tooltip names the tasks); the others count as being worked on in Remaining, Ready now and their details. An id named as context (`the fix from TASK-9`, `after TASK-9`) or in brackets (`(TASK-9)`) binds nothing. For a task given later by a message, the coordinator says so: `monitor_agent` with `agentId` and `addTask`.

A subagent that another subagent started, with no task of its own, is shown under its parent's task. It never moves that task's stage, and once the parent has ended it no longer counts for the task.

## 10. The state folder, file by file

Default: `<project>/.monitor/state`. Everything is JSON or JSON lines. Files that are rewritten keep one previous copy beside them (`*.prev`), and a file that becomes unreadable is restored from it and reported in the feed.

| File | Written by | Content |
| --- | --- | --- |
| `agents.json` | Hooks, `agentdesk agent`, `monitor_agent` | One row per agent: id, harness agent id and type, role, status, task (`alsoTasks`: further ones), note, model, session, the agent that started it (`parentAgentId`; `sideOf`: the task is its parent's), start and update times |
| `hook-launches.json` | Hooks | Launches waiting to be matched to an agent id: description, type, model, task, the agent that made the launch, and a short hash of the brief (not its text) that tells whether a launch is the same one sent again. Only you can read the file. A launch is kept for up to 24 hours, 2 when no agent came from it, and removed at the next launch after that |
| `feed.jsonl` | `agentdesk feed`, `monitor_feed`, the janitor, the state guard | One update per line: id, time, kind, reference, text |
| `requests.jsonl` | The server (clicks), `card request-close` | One line per click and one per status change: id, type, target, choice, note, status, message |
| `owner-seen.json` | Hooks | The time of the owner's last message, without its text |
| `plan-limit.json` | Hooks, the server | The last time each usage limit of the Claude plan was reached here: kind, when, the reset time, when it was over and how that was known. Also the shape of up to 5 messages that could not be read, only common words of such messages, the rest as `?` and `#` |
| `task-waits.json` | `agentdesk wait`, `monitor_task_wait`, the server (ended waits) | Why a task waits, one wait for each task: on what, the reason (secrets masked, at most 200 characters), when it was set, the task's status then, the awaited task or moment, and for a release the version tags there were |
| `takeover.json` | `agentdesk init`, `agentdesk survey --done` | Whether the work the project had before the setup still has to be recorded (`pending`) or is (`done`). Not there in a project that started empty |
| `user-actions.json` | `card action-open` / `action-done` | Step and question cards: id, title, detail, command, risk, status (`open`, `done`, `skipped`), `closedBy` (`owner` when your click closed it), times |
| `read-answers.json` | The server | Which answers to your notes you marked as read: the note's id and a fingerprint of the answer |
| `applied-decisions.json` | The server, `card request-close` | Per decision, the id of the click that reached its file: tells a decision opened again from a click whose write was lost. Once the server has seen it open again, that click no longer counts as your choice |
| `details.json` | `card decision` / `details` | Explanations for decisions, tasks and drafts: summary, options, recommendation |
| `deferred-decisions.json`, `deferred-user-actions.json`, `deferred-tasks.json` | The server | Ids you parked with Defer |
| `checks.json` | `agentdesk gate` | Latest gate record per id: lane, result, exit code, commit, tree, times, seconds, log path, counts |
| `gate-cache.json` | `agentdesk gate` | Passed trees per lane (kept 30 days) |
| `gate-runs.json` | `agentdesk gate` | Durations of recent passed runs per lane, for the usual time |
| `gate-tally.json` | `agentdesk gate`, the remote gate | How many gates passed and failed since the counter started (`since`), for the **Whole project** panel |
| `locks/` | `agentdesk gate` | `id-<ID>.lock` and `dir-<name>-<hash>.lock` while a gate runs |
| `deploy.json` | `agentdesk deploy`, `monitor_record_deploy` | The last deploy (release, commit, time, backup name) and up to 30 earlier ones |
| `usage.json` | The token hook, `agentdesk usage --reset` | Token counts per day and model, the activation time, the ids of the last answers counted; while the server of a version up to 1.1.0 still runs, the newest answers with their time |
| `usage-seen.txt` | Versions up to 1.1.0 | Ids of answers counted from transcripts. Not read any more; an earlier version needs it if you go back |
| `janitor.jsonl` | `agentdesk janitor --apply` | What each round closed or removed |
| `janitor-claims.json` | The janitor, a running gate, `--claim` | Processes and simulators this project provably started |
| `janitor-worktrees.json` | The janitor | Worktrees already reported as needing a decision |
| `ready-log.jsonl` | The scheduler | What "Ready now" showed each time it changed, and when the coordinator read it: task ids and steps, no titles. At most 1 MB; `agentdesk ready-stats` reads it. The `sched-*` files of version 0.2.51 and older are not read; the server deletes them 30 days after their last change |
| `../../.claude/launch.json` (outside the state folder) | `agentdesk init`, `agentdesk start` | One entry that lets the Claude desktop app open the monitor in its browser pane. Not written when `openInBrowser` is `false` |
| `~/.agentdesk/owner-prompts/<session id>.json` (outside the project) | Hooks, at your messages (and other prompts, such as a scheduled one) | For [the push guard](#the-push-guard); an agent's notification or a reminder that follows a message you typed writes nothing. About the last message recorded: the session's id, an id of the message, the time, whether you typed it and the kinds of action it asks for (push, pull request, merge, release, publish), never its text. A file not changed for 30 days is deleted when a later message is recorded |
| `~/.agentdesk/settings/<hash of the project path>.json` (outside the project) | The server, `agentdesk push-guard` | The project's folder, parallel work, the number of agents, the pause, the push guard's setting and when they were written. Made when you first change one of them; stays until you delete it |
| `~/.agentdesk/ports.json` (outside the project) | `init`, `start` | The computer's port list: each port and its project's folder. `init` gives no new project a port listed here. An entry counts only while that project's `monitor.json` still names the port |
| `~/.agentdesk/locks/` (outside the project) | Gate runs, the server | The lock for one heavy test run at a time on this computer. `heavy.klock`, `heavy-2.klock`: empty, they stay. `heavy.holder.json`, `heavy-2.holder.json`: who holds it (process numbers, the project's name, the task, the lane, times), emptied when the run ends cleanly. On Linux and Windows (beta) also `heavy.lock` and `heavy-2.lock`: process number, start time, project and task, deleted on release. After a killed run these stay until a later run takes the lock |
| `~/.agentdesk/sessions/<session id>.json`, `~/.agentdesk/processes/<pid>.json` (outside the project) | `agentdesk bind` and `unbind`, hooks | A bound session: its id, the other monitor's config file, folder and name, earlier ones, the session's folder and the time. Per Claude Code process number: the session id and the time, from the first bind on. A process note goes when its process has ended, a session's record after 90 days without use |
| `~/.agentdesk/credit/<project id>.json`, `key-owners.json` (outside the project) | The server, the credit host | Work on your Console credit: the project's folder, the setting, the limit, why it was stopped, the tasks tried, each run's task, model, time and estimated cost, and sums. `key-owners.json`, for all projects: each project's folder and name, when its key was saved or typed, and a fingerprint of the key, never the key |
| `~/.agentdesk/credit/<project id>.host` (outside the project) | The credit host | The project's folder, the host's process number and start time, its version, since when it runs and, while it waits for a restarted monitor, the path of its socket. Removed when the host ends; after a killed one, replaced by the next |
| `~/.agentdesk/credit/waiting/<id>.json` (outside the project) | The monitor, while it waits for a key you type | The project's name, the amount, the waiting process's number, where to hand the key over and until when. Removed when the wait ends |
| `run/` | `agentdesk start`, hooks | Pid records of the server and the janitor watcher; `permission/`: who waits for your permission (the tool's name and the time); `claude-code.json`: Claude Code's version and where it runs; `agents/`: one small file per running agent, with the names of the tools it called, the id of its model and the ids of its own background jobs, and empty marker files beside it. Removed when the agent ends; when the monitor concluded the end itself, a day later, because the agent may go on, and only while the monitor runs. `coordinator/`: what the coordinator session does, for [the Now line](#the-now-line): one line per tool call and turn in `<session>.now` (the last 80 are kept, raw inputs reduced to step names at each message, turn end and session end), its background waits in `<session>.waits.json`, removed after two days without a sign. `asked/`: the question Claude asked with a tool in the current turn, removed when the turn or the session ends, on an interrupt, at the next message, or after a day. Only you can read the files in these folders |
| `page-last-good.json` | The server | The last copy of the page whose scripts compiled, shown while `index.html` or `i18n.js` does not compile. Can be deleted: the server writes it again when it next builds the page (the first opening after a start or a change of the page's files). Until then there may be no good copy to show |
| `run/issued-requests.json` | The server | The ids of the requests the server wrote itself, with what it recorded for each: after a restart only these count as yours. Do not delete it: a server that starts without it takes every line of `requests.jsonl` as its own, also a line it did not write |
| `run/button-watcher.json` | The button watcher (`watch`) | The watcher's process number and the time of its last sign of life, or of its normal end; the hooks read it to tell the coordinator that no watcher runs. Can be deleted: a running watcher writes it again within 20 seconds, and until then the hooks may say that none runs |
| `logs/` | Everything | `server.log`, `janitor-watch.log`, `<gate id>.log`, `hooks.log`, `kill-guard.log`. Old gate logs are gzipped |
| `archive/` | The server | Agent rows older than 24 hours (`agents-before-*.json`) |
| `service-area.geojson`, `places-points.json` | The optional `/map` page | Only if the project uses `pages.map` |

Beside the state folder, the archive folder (`.monitor/archive` by default) holds old feed entries (`feed-<YYYY-MM>.jsonl`), closed requests, closed step cards and old gate records. Old data is moved there, never deleted.

Do not edit state files by hand while agents run. Use the tools; `agentdesk state-set` is the locked fallback. These files and their formats are internal and may change in any version; an update carries your data over ([Stability](REFERENCE.md#7-stability)).

You can delete the whole `.monitor` folder at any time while the monitor is stopped. You lose the feed, the cards that are not Backlog.md files, gate history and usage counts; tasks and decisions live in `backlog/` and are untouched.

## 11. Several projects, upgrading, uninstalling

**Several projects.** Give each one its own `.claude/monitor.json` and its own port, and enable the plugin in each. Every command, hook and tool finds its project by walking up from the working directory (hooks: from the session's project folder) to the nearest `.claude/monitor.json`. A git worktree counts as its main checkout. No config means no effect: hooks exit silently and tools return an error.

**Upgrading.**

1. *Automatic, turned on once.* In a Claude Code session type `/plugin`, open the **Marketplaces** tab, choose `agentdesk` and turn auto-update on. It is off by default for every marketplace that is not Anthropic's, and a plugin's author cannot turn it on for you. Claude Code then looks for a new version in the background, within about ten minutes of your first message in a session. The new version loads the next time you start Claude Code, or at once with `/reload-plugins`. ([Claude Code's page on this](https://code.claude.com/docs/en/plugins/install#turn-auto-update-on-or-off-for-a-marketplace))
2. *By hand.* In a terminal, from the project root:

   ```
   claude plugin update agentdesk@agentdesk
   ```

   It refreshes the marketplace first and updates the copy installed for this project. Then restart Claude Code, or type `/reload-plugins`. In Claude Code before 2.1.281 add `--scope local`. If it says you have the latest version although the [changelog](../CHANGELOG.md) shows a newer one, run `claude plugin marketplace update agentdesk` before it: the refresh can be skipped when the list was fetched a short while ago.

**If the version does not change.** A project with several git worktrees can have one install record per folder. `claude plugin update` may then update the record of another worktree and say "already at the latest version", while the main folder keeps the old one. Running it again does not help. In the main folder, remove the plugin and install it again; the monitor's state stays:

```
claude plugin uninstall agentdesk@agentdesk --scope local
claude plugin install agentdesk@agentdesk --scope local
```

**Then restart the monitor.** A monitor that is already running keeps the old version until you run `/agentdesk:stop` and then `/agentdesk:start`, whichever way you updated. `agentdesk start` and `agentdesk status` name both versions while the server is the older one, and say so when it was started from another install of the plugin, a new session is told once, and the report window on the page says it too. Wait while a gate or a deploy runs.

If you installed from a clone, run `git -C ~/tools/agentdesk pull` instead of both, then restart Claude Code and the monitor. Read [CHANGELOG.md](../CHANGELOG.md) first; a release that needs more than this says so in [MIGRATION.md](../MIGRATION.md). The state folder needs no conversion between releases so far.

**Uninstalling.** In each project that should lose it:

```
# 1. if you saved a Console key: delete it first, on the page or with `agentdesk credit-key delete`
# 2. type /agentdesk:stop in a session of the project (or run `agentdesk stop`, if you added that function)
# 3. then, in a terminal in the project root:
claude plugin uninstall agentdesk@agentdesk --scope local
rm -rf .monitor .claude/monitor.json                        # the project's state and config
```

This takes AgentDesk out of this project only; other projects keep it. When **no project on this machine** uses it any more, also remove the marketplace:

```
claude plugin marketplace remove agentdesk            # uninstalls AgentDesk from every project
rm -rf ~/tools/agentdesk                                    # the clone, if you made one
```

Do not run it while another project still uses AgentDesk, not even with `--scope local`: Claude Code then uninstalls the plugin from every project, while their settings still say it is enabled and their monitors go on running.

Also remove the `.monitor/` line from `.gitignore`, any AgentDesk permission rules (`mcp__plugin_agentdesk_monitor__…`, and the `Bash(…)` rule that ends in `watch --once`) from the project's settings, the `agentdesk` entry under `extraKnownMarketplaces` from `.claude/settings.local.json`, the monitor's entry from `.claude/launch.json`, the `agentdesk` function from your shell's start file, and the AgentDesk lines from your `CLAUDE.md`. The `backlog/` folder and `AGENTS.md` belong to Backlog.md and stay. AgentDesk also keeps files in `~/.agentdesk`, outside the project folder ([section 10](#10-the-state-folder-file-by-file) lists them). The push guard's records of your messages and the lock for heavy test runs are written there also when you never [bound a session](#one-session-for-another-projects-monitor), changed a setting on the page or used your Console credit. Delete `~/.agentdesk` when no project uses AgentDesk any more. A Console key is in your system's key store, not in these files, so removing them does not delete it: that is why it comes first above, in each project that has one. Claude Code keeps its own copies of the plugin and the marketplace under its config folder, and makes an empty data folder there, `plugins/data/agentdesk-agentdesk`, that AgentDesk does not use: delete it if it is left.

### One session for another project's monitor

A session uses the monitor of the folder it is open in. When its work belongs to another project that has a monitor of its own, say so in that session: "bind this session to the monitor of `~/work/other-project`". Claude runs `agentdesk bind <project folder>`. The session is not restarted, and other sessions in the same folder change nothing. `bind` (and `unbind`) writes one small file under `~/.agentdesk`, outside the project, so Claude Code's command sandbox may refuse it (`EPERM`) until it runs outside the sandbox ([who approves that](#the-command-sandbox)).

- From then on its agents, background jobs, cards, clicks, end-of-turn check, MCP tools and AgentDesk commands go to that monitor. The text at session start and `status` say that it is bound, and to what. An agent that was already working stays on the monitor it is on, and is closed there.
- Claude then starts the button watcher again: the old one still waits for the other monitor's clicks. `backlog` commands run in the other project's folder.
- The guards that protect a running gate and its checkout work for both projects.
- `agentdesk bind` alone shows the binding, `agentdesk unbind` undoes it. Run by you in your own terminal, a command always follows the folder.
- It lasts through a compaction and a resume. `/clear`, a branch or a fork makes a new session, which is not bound; after the first two in the same window, Claude is told so.
- If the other project's config file is gone or cannot be read, nothing is recorded anywhere and Claude says so. It never moves to another monitor by itself.
- The binding is a small file in `~/.agentdesk`, not in a project, so a cloned repository cannot redirect a session. A session that is not started or resumed for 90 days loses it.
- The janitor of the folder the session is open in closes nothing and removes no worktree while an agent of the session works for the other monitor, or while that monitor cannot be read. After that it cleans up as usual. A row left on `working` there holds it back too, for up to 7 days ([what to do](JANITOR.md)).
- Not covered: tokens are counted for the folder the session is open in.

## 12. Limits and known issues

- **Not a security boundary.** Any program running as you can change the state files or produce a click. Keep irreversible or costly actions behind your typed consent in the chat.
- **One user, one machine.** The server listens on `127.0.0.1` only. There is no login and no remote access, on purpose.
- **The watcher ends after each batch.** `agentdesk watch --once` exits once it has printed a batch of clicks or a changed setting; the coordinator runs it again. Clicks in between are printed as `OPEN` by the next one. (Run under the Monitor tool, a watcher is stopped after 30 minutes at most: do not use that tool for it.) The re-arm depends on the coordinator, so the hooks ask for it at every turn end and every prompt while none runs. One watcher per session: a second `watch --once` while a live one of the same session beats prints one `ALREADY …` line and ends with exit 0 (a stale heartbeat or a dead pid refuses nothing). A `watch --once` whose output goes to `/dev/null` (`&` in a foreground shell) prints `REFUSED …` on stderr and ends with exit 2 without a heartbeat, since nobody would read it while the hooks counted it alive.
- **Hooks miss cancels.** See [section 9](#9-hooks-what-fires-when).
- **Two lanes.** The page draws a fast and a full lane, no more.
- **Live test view** reads Node's test runner, Vitest and pytest summaries (0.2.1).
- **macOS is the development platform.** On Linux the full test suite runs on Ubuntu in GitHub Actions at every change, beside macOS, and was also run in a Debian 12 container (Node 22). Not tried: `systemd-inhibit`, a machine that reaches its inotify limit, a Linux desktop, and other distributions. Windows is not supported; there is an [early trial (Windows beta)](WINDOWS-BETA.md).
- **A project folder moved or renamed while its monitor ran.** `start` ends the old server and janitor and starts new ones, and `stop` ends them. Both do it only when the process is proven to be this project's; otherwise nothing is ended and the message says what to do.
- **One project folder in two containers, or in a sandbox with its own process numbers.** Writes and gates wait for each other. What was started on one side cannot be checked or stopped from the other: run `stop` where `start` ran. A gate that was killed on the other side holds its lock for 3 hours; the message says which folder to delete it from.
- **Backlog.md is the only task source.**

Problems met in real use, with their fixes, are in [KNOWN-ISSUES.md](KNOWN-ISSUES.md).

## 13. Troubleshooting and FAQ

**The page does not open.** Run `agentdesk status`. If the server is not running, run `/agentdesk:start`. If the sandbox blocked it, that command has to run [outside the sandbox](#the-command-sandbox). If it says `PORT CONFLICT`, another program has the port: change `port` in the config. Then look at `.monitor/state/logs/server.log`, or run the command with `diagnostics`, which prints its last errors.

**A folder is refused as "leads outside the project root through a symlink".** Since 0.2.45 the project's folders are checked after following symlinks. Remove the link, or point the key at a folder inside the project. "Is a symlink in the place of a file the monitor writes" is the same check for a link that stays inside: writing through it would change another file of the project. Remove that link too; a linked folder inside the project is accepted.

**`no .claude/monitor.json found in … or any parent folder`.** The command was run outside a project that has `.claude/monitor.json`. `cd` into the project, or run `agentdesk init`.

**`agentdesk: command not found`.** The plugin no longer puts a command on the PATH. In a session use the slash commands; for a terminal see [step 3](#step-3-optional-the-command-in-your-own-terminal).

**Agents do not appear on the page.** The plugin is not enabled for this project, or the session started before it was. Check `/plugin` in the session, then start a new session. Then look at `.monitor/state/logs/hooks.log`: new lines there are also named to the coordinator at the next prompt.

**An agent stays "working" for ever.** It failed or was cancelled, and no hook fired. The coordinator sets it with `monitor_agent` (`status: stopped` or `failed`).

**I clicked and nothing happened.** The row says "waiting for the coordinator": the watcher is not armed. Ask the coordinator to arm it (`/agentdesk:start`); the click is printed as `OPEN`. If the row says "The monitor was restarted; click again", do that.

**A card will not go away.** A step closes when you click **I did it** or Skip (status `done` / `skipped`), or with `monitor_user_action_done`; closing the request alone does not close it. A decision closes when you click an answer, or when its Backlog status changes (`backlog decision edit decision-N -s accepted`). If the `backlog` command is missing, the click is still recorded and the card is treated as answered while its request is open or done.

**The gate says "waiting, another gate is running".** One gate per id and per checkout. If no gate is really running, check `pgrep -fl monitor/verify.js`, then delete the stale file in `.monitor/state/locks/`.

**The gate fails only when the machine is busy.** Look for the line about high load at the top of the page. A timing failure under heavy load is environmental: run it again when the load is lower.

**The janitor closed something I wanted.** It only closes what started inside the project and is older than 10 minutes with no working agent or gate using it. Start long-lived services from your own terminal (it asks instead of closing), or outside the project folder. What it closed and why is in `janitor.jsonl`, and [it can be turned off](JANITOR.md#turning-it-off). See [JANITOR.md](JANITOR.md).

**The usage numbers look low.** Counting starts when the monitor was first activated on the project, and only for sessions opened in this project. A session that was open during the update to the version that stopped reading transcripts counts again after `/reload-plugins` or a restart. See [USAGE.md](USAGE.md).

**Can two people use one monitor?** No. It is local to one machine and one user.

**Can I use it without Backlog.md?** Yes, without task lists, decision cards and suggestions. The feed, agents, step cards, gates, janitor and usage work.

**Can I use it without deploying anything?** Yes. Never record a deploy; tasks finish when their Backlog status is Done.

**Does it work with other agent tools?** No. Claude Code only.

**Does it send my code or prompts anywhere?** No. Its only regular network use is a `ping` to 1.1.1.1 for the connection icon, which carries no project data (`"net": false` turns it off). See the [privacy policy](../PRIVACY.md).

**How do I get the light page?** There is no switch. The page follows the Claude desktop app's Theme setting when it is open in the app's browser pane, and the system's light or dark setting in an ordinary browser.

**I turned notifications on and get none.** They are shown only while the page is not in front and focused. If the gear has an amber mark, the browser blocks them: allow notifications for `127.0.0.1` in the browser's settings. You do not have to turn them on again.

**How do I change the language?** The switch in the header, per browser. The default for everyone, and the language of lines the janitor writes into the feed, is `language` in the config (`ar` or `en`).

## 14. Glossary

| Term | Meaning |
| --- | --- |
| **Owner** | You: the person who decides and follows the page |
| **Coordinator** | The main Claude Code session. It starts agents, runs `agentdesk merge`, deploys, and talks to you. It does not edit project files itself |
| **Agent** | A subagent started by the coordinator: a builder (executor), reviewer or planner |
| **Monitor** | The local server and its page for one project |
| **Feed** | The list of short updates on the page |
| **Card** | Something on the page that wants your answer: a decision, a step, a question, a suggestion |
| **Decision** | A card with choices; a Backlog.md decision file |
| **Step / user action** | A card for something only you can do by hand |
| **Suggestion** | An optional idea; a Backlog.md draft |
| **Request** | One click of yours, on its way to the coordinator: pending → picked → done or rejected |
| **Watcher** | `agentdesk watch`: prints requests into the session |
| **Gate** | A run of the project's tests whose result is recorded for an id (`TASK-n`, `MAIN`) |
| **Lane** | Which test command a gate runs: fast (task branches) or full |
| **Task gate / full gate** | The gate of one task's branch; the gate that `agentdesk merge` runs on a merge commit before the main branch moves (or `agentdesk gate MAIN` on the main checkout) |
| **Gated merge** | `agentdesk merge`: the main branch moves only to a merge commit whose full gate passed; several branches can share one gate |
| **Role line** | The line on the Work tab that counts the agents the coordinator handed work to and the files it edited itself |
| **Pipeline** | Build → review → task gate → merge with the full gate → deploy → verified live |
| **Worktree** | A git worktree for one task, under `worktreesDir` |
| **Janitor** | The cleaner for leftover processes and merged worktrees |
| **Claim** | A record that this project started a process or simulator, so the janitor may close it later |
| **Kill guard** | The hook that refuses commands that would kill a running gate's processes |
| **Branch guard, git guard** | The Bash hook, and the optional git hook, that keep the protected branches for `agentdesk merge` |
| **State folder** | The folder with all of AgentDesk's files for one project (`.monitor/state`) |
| **Side work** | An agent that works without a task |
