# AgentDesk

[العربية](README.ar.md)

<img src="docs/images/agentdesk-scene.webp" width="560" alt="A coordinator robot with a headset and two helper robots at a desk with progress bars, in front of a large monitor">

A local control desk for one person who runs many Claude Code agents on a project.

AgentDesk is a Claude Code plugin plus a small web page on your own machine. The page shows who is working on what, where each task stands between "an agent is building it" and "it is deployed", the tests of a running gate, a feed of short updates, and the cards that wait for you: decisions to make, steps to do by hand, suggestions. When you click a button on a card, the click reaches the Claude Code session that coordinates the work.

**Start here.** In a Claude Code session in your project, run these two commands:

1. `/agentdesk:init my-app 6400`: once per project. It names the project's monitor and gives it a port of its own.
2. `/agentdesk:start`: in each session. It starts the monitor and, in the desktop app, opens it beside the chat.

**Best in the built-in browser.** Keep the monitor in the Claude desktop app's own browser pane, next to the conversation: you see the cards and click their buttons without leaving the session. If you work in a terminal, open the address in any browser.

<img src="docs/images/beside-chat-en.webp" width="800" alt="The chat on the left and the monitor in the browser pane on the right">

*The monitor is the real page with demo data; the chat around it is drawn.*

Details are in [Quick start](#quick-start).

**It works with Claude Code only.** It is not for Codex, Gemini CLI, Cursor, Copilot or the claude.ai web chat. AgentDesk is an independent project and is not affiliated with or endorsed by Anthropic.

![The monitor page with made-up data](docs/images/monitor-en.webp)

*The page with made-up data (`scripts/make-demo.js`). Arabic version: [docs/images/monitor-ar.webp](docs/images/monitor-ar.webp).*

## Contents

- [What it does](#what-it-does)
- [How it works](#how-it-works)
- [How it differs from agent dashboards](#how-it-differs-from-agent-dashboards)
- [Compatibility and requirements](#compatibility-and-requirements)
- [Install](#install)
- [Update](#update)
- [Quick start](#quick-start)
- [The page in one minute](#the-page-in-one-minute)
- [Screenshots](#screenshots)
- [Documentation](#documentation)
- [Security and privacy](#security-and-privacy)
- [Limits](#limits)
- [Development](#development)
- [Licence](#licence)

## What it does

- **Records agents by itself.** Plugin hooks write every subagent the session starts into the project's state: its task, role, model and a one-line description, and close the row when the agent hands back. Nobody records agents by hand.
- **Is an operations console.** A health strip (agents, the expected finish while work runs, gate, release, load, today's and the week's tokens), alerts under it, and a table of live operations with a percentage and a bar for each row. Agents can report their own progress (`agentdesk agent --task TASK-12 --progress 40 --step "writing the tests"`); where they do not, the page estimates it from the usual time and marks it ≈. The coordinator can set a run's expected time (`[~60m]` in the Agent description, or `--expect 60`); otherwise the usual time is the median of the same role, model and kind of work (task or side), see [the guide](docs/GUIDE.md#live-operations).
- **Shows the pipeline of each task.** Build → review → task gate → merge → full gate → deploy → verified live, worked out from the agents, the gate records, the merges on the main branch and the last deploy record.
- **Runs gates.** `agentdesk gate TASK-12 <worktree>` runs the project's test command, shows the tests live on the page, caches a pass by git tree, and locks the checkout so two gates never run in it together. With `--events-only` it prints one `GATE-FAIL` line per failing test while it runs, so Claude Code's Monitor tool can hand each failure to the coordinator at once.
- **Puts your decisions on cards.** The coordinator asks with a decision card (options, what each one does, a recommendation) or a step card ("renew this key", "answer this question"). Your click or typed answer goes back to the session through a watcher, and the coordinator closes the request.
- **Suggests what to start next.** A line under the health strip names the next steps (a build, a review, a gate, a merge, a deploy) within limits on load, gates and heavy models. It only suggests; nothing runs by itself. See [the guide](docs/GUIDE.md#next-suggestion).
- **Cleans up after agents.** The janitor closes dev servers, headless browsers, simulators and merged worktrees that this project left behind, and nothing else. While a gate runs, a kill guard refuses agent commands that would kill the gate's processes.
- **Counts tokens per model.** Read from Claude Code's own session transcripts, for today, the last 7 days and since the monitor was first used on the project. The page shows tokens only; the `agentdesk usage` command and the `monitor_usage` tool can also give an estimated cost.
- **Speaks two languages, in light and dark.** Arabic (right-to-left) and English, with a switch in the header. The page follows the Claude app's theme, or the system's in an ordinary browser.
- **Tells you when you are needed.** The tab title carries the number of cards waiting on you, and optional desktop notifications announce a new card, a failed gate and a finished deploy.

One project has one config file, one port and one state folder. Several projects on one machine never share anything.

## How it works

How does the monitor know the project's paths, and how does a session know it is the coordinator? Five pieces:

1. **The config file.** `agentdesk init` creates `.claude/monitor.json` in the project: its name, title, port and language; where the repository, the worktrees and the state folder are; the main branch; and the gate commands. Everything else reads this file. A project without it is left alone: the plugin's hooks do nothing there and its tools return an error.
2. **The hooks.** At session start a hook tells the session that this project has a monitor, where it is, that subagents are recorded automatically, and to use the `agentdesk:coordinator` skill. That note is what makes the session act as the coordinator. Other hooks record each agent when it starts and finishes, and one guards a running gate against kill commands.
3. **The coordinator skill.** The working rules for the session: how to dispatch agents, the review → gate → merge → deploy order, when to post a feed line, how to open cards and answer your clicks, when to run the janitor.
4. **Your project's `CLAUDE.md`.** Rules that are yours belong there, not in the monitor: the language to write in, which model for which work, what needs your typed approval. They win over the skill.
5. **The button watcher.** `agentdesk watch --once`, run as a background Bash command, waits for your clicks, prints them into the session and exits; the coordinator runs it again after each batch. It lives inside the session, so it has to be armed again in every new session and after every context compaction (`/agentdesk:start` does it).

More detail: [docs/GUIDE.md](docs/GUIDE.md#1-the-idea-in-five-lines).

## How it differs from agent dashboards

Most tools in this space are observability dashboards: they show sessions, events and token counts. AgentDesk also carries the owner's decisions back into the session and tracks the path from a finished change to a deploy.

| | Observability dashboards | AgentDesk |
| --- | --- | --- |
| Agents and their status | yes | yes, recorded by hooks |
| Token usage per model | usually | yes |
| Owner decisions that reach the session | no | decision cards, step cards, typed answers, a watcher that prints each click into the session |
| Pipeline after the agent finishes | no | review → gate → merge → full gate → deploy, per task |
| Running the project's tests as a gate | no | yes, with a live test view, a cache and checkout locks |
| Cleaning up leftover processes | no | janitor with proof of origin, plus a kill guard while a gate runs |
| Interface languages | English | Arabic and English |
| Storage | often a database | plain files in the project |
| Dependencies | a framework and a database, often | none (Node.js built-ins only) |

It is not a replacement for those tools if you want traces of every tool call. It does not record them.

## Compatibility and requirements

**Works with**

- Claude Code in the terminal (the `claude` command).
- The Code tab of the Claude desktop app. The plugin was developed in it.

**Does not work with**

- Codex, Gemini CLI, Cursor, GitHub Copilot or any other agent tool. The plugin uses Claude Code's hooks, plugin format and tools.
- The claude.ai web chat, and cloud sessions that run on another machine. The monitor must run on the same machine as Claude Code, because it reads the project's files and listens on `127.0.0.1`.

**What you need**

| | Requirement | Status |
| --- | --- | --- |
| Claude Code | A recent version with plugin support. The plugin uses: plugin hooks (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `SubagentStart`, `SubagentStop`, `Stop`), a plugin MCP server, the plugin `bin/` folder on the Bash tool's PATH, and Bash background commands (for the button watcher) | Developed and tested on 2.1.312; also used on 2.1.326 (Linux). The lowest version that works is **not verified** |
| Node.js | 20 or later (`engines` in `package.json`) | Developed on Node 26; also used on Node 20.20.2 (Linux). Node 20 is the declared minimum and is **not re-tested** on every change |
| git | Any recent version. The page reads branches, worktrees and merges | Tested with git 2.56 |
| Operating system | macOS, Linux | Developed on macOS. Used on Linux in a real project (Node 20.20.2, Claude Code 2.1.326); the issues found there are fixed in 0.2.1. Windows is **not supported** |
| `ps` and `lsof` | Both on the PATH. `start`, `stop` and the janitor use them to identify processes. macOS has both; some Linux installs need the `lsof` package | |
| [Backlog.md](https://github.com/MrLesk/Backlog.md) (`backlog` command) | Optional. Tasks, decisions and suggestions are Backlog.md files in the project. Without it the feed, agents, step cards, gates, janitor and usage still work; there are no task lists, decision cards or suggestions | Tested with 1.55.3 |
| Docker | Not needed | |

**Account and cost**

- AgentDesk needs no particular plan. It works with any way of running Claude Code: a subscription plan or an API key.
- AgentDesk is free, and its only network traffic is the connection icon's `ping` (`"net": false` turns it off). A problem report opens GitHub only when you press its button.
- What you spend depends on how many agents you run. Many agents in parallel use up a subscription's limits sooner, and with an API key every token is billed. The usage panel shows the tokens per model so you can watch it.

**Machine**

AgentDesk itself is light: one small Node.js server, one watcher that wakes up every 30 seconds, and plain files. The machine you need depends on how many agents you run in parallel and on your project's own tests. Claude Code's own system requirements are on its [setup page](https://code.claude.com/docs/en/setup).

**What it does not do**

- It does not start agents. The Claude Code session does that; AgentDesk records and tracks them, and gives the coordinator tools.
- It does not upload anything. Everything stays in files inside your project folder.
- It does not merge or deploy by itself. The coordinator session runs those steps; AgentDesk shows where each task stands and records the deploy when told.

## Install

From your project's root, in a normal terminal:

```
claude plugin marketplace add m-desouki/AgentDesk --scope local
claude plugin install agentdesk@agentdesk-local --scope local
```

Then start a new Claude Code session in the project. `agentdesk-local` is the marketplace's name, also when it comes from GitHub.

`--scope local` keeps the plugin to this project on this machine (`.claude/settings.local.json`). Use `--scope project` on both commands to declare it in `.claude/settings.json`, which is committed with the project. Do not use `--scope user`: a monitor belongs to one project. (`marketplace add` without `--scope` declares the marketplace in your user settings.)

### From a clone (terminal use, the demo, development)

With the GitHub route the `agentdesk` command is on the PATH inside Claude Code sessions only. To run it from your own terminal, to try the demo or to work on the code, clone the repository outside your project and add the clone as the marketplace instead:

```
git clone https://github.com/m-desouki/AgentDesk.git ~/tools/agentdesk
cd /path/to/your/project
claude plugin marketplace add ~/tools/agentdesk --scope local
claude plugin install agentdesk@agentdesk-local --scope local
```

To try it for one session without changing any settings:

```
claude --plugin-dir ~/tools/agentdesk/plugin
```

### What the plugin does in your sessions

A plugin runs code on your machine, and Claude Code reminds you to trust it before you install. In a project that has `.claude/monitor.json`, this is what AgentDesk's hooks and tools do; in any other project the hooks do nothing.

- **They read the session.** At each prompt and at the end of each turn a hook reads the recent part of the session transcript, to close finished background jobs on the page and, at the end of a turn, to notice a question or a step asked of you with no card. Claude Code also hands the hook the text of your prompt; the hook does not use it. It can then add a reminder, or keep the turn going once. `AGENTDESK_SESSION_GUARD=0` turns the reminders off.
- **They change one thing in a tool call.** When an agent is started, one line with a row key (`AgentDesk row key: r-…`) is added to the end of its prompt. The prompt is not stored (only its first line, when the agent has no description), and no permission decision is made for the call.
- **They can refuse a command, during a gate only.** Two Bash guards refuse a command that would kill the running gate's processes, or move the checkout it is testing (`gate.killGuard`, `gate.checkoutGuard`: `block`, `warn` or `off`).
- **They record.** Agents and long background jobs are written to the project's state folder.

The full list is in [the guide](docs/GUIDE.md#9-hooks-what-fires-when).

## Update

```
claude plugin marketplace update agentdesk-local
claude plugin update agentdesk@agentdesk-local --scope local
```

Restart Claude Code, then run `/agentdesk:stop` and `/agentdesk:start`, so the server runs the new code. With a clone, run `git -C ~/tools/agentdesk pull` first. Read [CHANGELOG.md](CHANGELOG.md) before you update.

## Quick start

Inside a Claude Code session in the project:

```
/agentdesk:init my-app 6400
/agentdesk:start
```

The page starts in the language you wrote to Claude in, Arabic or English. The switch in the header changes it for your browser; `"language"` in `.claude/monitor.json` (`ar` or `en`) sets the default.

Or from your own terminal, in the project root (this needs the [clone](#from-a-clone-terminal-use-the-demo-development); `agentdesk` is not on your terminal's PATH):

```
node ~/tools/agentdesk/plugin/bin/agentdesk init --name my-app --port 6400 --language en
node ~/tools/agentdesk/plugin/bin/agentdesk start
```

Then open `http://127.0.0.1:6400`. Add `.monitor/` to the project's `.gitignore`. From here the coordinator session posts updates with the MCP tools, and every subagent it starts appears on the page by itself.

The full first-time walkthrough, with the output to expect at each step, is in [docs/GUIDE.md](docs/GUIDE.md#2-first-time-setup).

### The monitor beside the chat

In the Claude desktop app the monitor sits next to the conversation, in the Code tab's built-in browser pane. This is set up for you:

- `agentdesk init` (and `agentdesk start`, if the entry is missing) adds an entry to the project's `.claude/launch.json`. It has a `url` and no command, so the pane attaches to the server that is already running and never starts one:

  ```json
  {
    "version": "0.0.1",
    "configurations": [
      { "name": "monitor", "url": "http://127.0.0.1:6400", "port": 6400 }
    ]
  }
  ```

  Other entries in the file are left alone. If the name `monitor` is already used by an entry with its own command, the entry is added as `agentdesk`.
- At session start the plugin asks the session to open the monitor in the pane once the server is running. A hook cannot open the pane itself, so the session does it. In a terminal session there is no pane, and the session just tells you the URL.
- To turn both off, set `"openInBrowser": false` in `.claude/monitor.json`.
- Background jobs that run on a server get a server icon. To mark your own hosts, list them in `"remoteHosts"` in `.claude/monitor.json` (see [docs/REFERENCE.md](docs/REFERENCE.md)).

The page also works in any ordinary browser, but the built-in pane is the recommended place. (The `launch.json` format belongs to the desktop app and may change; the entry was written from the app's own description of it.)

### A demo without a project

To look at the page without a project of your own, from a clone:

```
cd ~/tools/agentdesk
node scripts/make-demo.js /tmp/agentdesk-demo --language en
```

and run the two lines it prints.

## The page in one minute

| Where | What it shows |
| --- | --- |
| Header, row 1 | The title `AgentDesk - <project>`, a verdict pill (healthy, or the number of alerts) with the time of the last update, a chip that says whether work runs on your machine (a laptop), on the model's servers (a cloud) or both, the language switch, the notification bell and the sound switch |
| Header, row 2 | The tabs (Work, Feed, Agents), then all tasks, search, the archive, suggestions (bulb) and "waiting on you" (hand), each an icon and a number. Decisions and suggestions open only from the hand and the bulb |
| Health strip | Six cells: agents running, gate, release, load, today's tokens, the week's tokens; and the expected finish while work runs or waits for its next step. Alerts appear under it, and the next suggestion when there is one |
| Live operations | One row per running task or side agent, with a percentage and a bar (≈ marks an estimate; an agent can report its own progress) and the time against the usual time |
| Gates | Results with the duration drawn against the lane's usual time |
| Deploys, recent changes, recent agents, today | The last release, the feed, the agents that just finished, and the day's counts with the tokens per model |
| Feed, Agents tabs | The full timeline by day; every agent of the last 24 hours, and the tokens per model |

The page fills the window, uses the Claude app's colours in light and dark, and is in English or Modern Standard Arabic.

<img src="docs/images/panel-waiting-en.webp" alt="The waiting-on-you panel" width="560">

Every panel and button is described in [docs/GUIDE.md](docs/GUIDE.md#3-a-tour-of-the-page).

## Screenshots

All taken from the demo project (`scripts/make-demo.js`); every name and number in them is made up. The page follows the app's or the system's light or dark theme; most shots are dark.

| | English | Arabic |
| --- | --- | --- |
| Whole page, 1440 px | [monitor-en](docs/images/monitor-en.webp) | [monitor-ar](docs/images/monitor-ar.webp) |
| Whole page, light | [monitor-light-en](docs/images/monitor-light-en.webp) | [monitor-light-ar](docs/images/monitor-light-ar.webp) |
| Laptop, 1024 px | [laptop-en](docs/images/laptop-en.webp) | [laptop-ar](docs/images/laptop-ar.webp) |
| Narrow, 390 px | [narrow-en](docs/images/narrow-en.webp) | [narrow-ar](docs/images/narrow-ar.webp) |
| Waiting on you | [panel-waiting-en](docs/images/panel-waiting-en.webp) | [panel-waiting-ar](docs/images/panel-waiting-ar.webp) |
| A decision, opened | [panel-decision-en](docs/images/panel-decision-en.webp) | [panel-decision-ar](docs/images/panel-decision-ar.webp) |
| Agents | [panel-agents-en](docs/images/panel-agents-en.webp) | [panel-agents-ar](docs/images/panel-agents-ar.webp) |
| Feed | [panel-feed-en](docs/images/panel-feed-en.webp) | [panel-feed-ar](docs/images/panel-feed-ar.webp) |
| Model usage | [panel-usage-en](docs/images/panel-usage-en.webp) | [panel-usage-ar](docs/images/panel-usage-ar.webp) |

<img src="docs/images/panel-decision-en.webp" alt="A decision card with its options" width="380"> <img src="docs/images/panel-usage-en.webp" alt="The model usage panel" width="380">

<img src="docs/images/narrow-en.webp" alt="The page in a narrow window" width="260"> <img src="docs/images/narrow-ar.webp" alt="The same in Arabic" width="260">

## Documentation

| Document | What is in it |
| --- | --- |
| [docs/GUIDE.md](docs/GUIDE.md) | First-time setup step by step, the page tour, the life of a task, how cards and clicks work, gates, hooks, every file in the state folder, upgrading, uninstalling, troubleshooting, glossary |
| [docs/REFERENCE.md](docs/REFERENCE.md) | Every config key, every command, every MCP tool, environment variables, the local HTTP endpoints |
| [docs/JANITOR.md](docs/JANITOR.md) | The janitor's rules in full |
| [docs/USAGE.md](docs/USAGE.md) | How tokens are counted, and the optional cost estimate |
| [docs/KNOWN-ISSUES.md](docs/KNOWN-ISSUES.md) | Problems met in real use, and what was done about each |
| [MIGRATION.md](MIGRATION.md) | Moving from the old name (dockstrator), and from an in-repo copy of the monitor |
| [CHANGELOG.md](CHANGELOG.md), [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) | The usual |
| [README.ar.md](README.ar.md), [docs/ar/](docs/ar/) | The same in Arabic |

## Security and privacy

- **Local only.** The server listens on `127.0.0.1`. It refuses requests whose `Host` or `Origin` is not its own port on `127.0.0.1` (or `localhost`).
- **Nothing is sent anywhere.** AgentDesk has no telemetry and no update check. The page loads no fonts, scripts or images from the network; its content security policy allows only its own inline code and requests back to the same server. The monitor's connection icon sends one ICMP `ping` to 1.1.1.1 every 10 seconds (`"net": false` turns it off); nothing else leaves the machine by itself. When a part of AgentDesk fails, the page offers a report: it shows you the text, with paths, the project's name and values that look like secrets hidden, and a button opens a filled-in issue form on GitHub in your browser. The text goes to GitHub when you press that button, and is published only when you press Submit there. The other exception is the optional example map page (`examples/demo/map.html`), which loads a map library and tiles in your browser if you choose to use it.
- **What is stored.** Plain files in the project's state folder (`.monitor/state` by default): agent rows, the feed, cards, gate results and logs, janitor logs, and token counts. For agents it keeps a one-line description and a one-line last message, not the prompt (its first line stands in when there is no description). For usage it keeps counts only, never prompt or answer text. Command lines written to logs are masked for common secret patterns.
- **What is read.** The project's files and git state, the process list (janitor), and Claude Code's session transcripts under `~/.claude/projects/` for this project (token counts, and what the hooks read, described under Install).
- **A click is a convenience, not proof of identity.** See [Limits](#limits).

Details: [SECURITY.md](SECURITY.md) and [docs/GUIDE.md](docs/GUIDE.md#12-limits-and-known-issues).

## Limits

AgentDesk is a local tool for one user. It is not a security boundary.

- Any program running as the same user can read and change the state files, or ask the local server for its token and post a click. The server and the watcher stop other web pages, replayed requests and lines that something else appended to the request file. They cannot stop a program that acts as you.
- So keep anything irreversible or costly (deleting data, production changes, spending) behind your own typed words in the chat, never behind a click alone. Say so in the project's `CLAUDE.md`.
- The hooks cannot know that an agent failed or was cancelled with Esc. The coordinator marks those by hand.
- The button watcher (`agentdesk watch --once`) exits after each batch of clicks and has to be run again by the coordinator. Between a batch and the next run, a click waits in the file and is printed as `OPEN` by the next watcher.

More in [docs/KNOWN-ISSUES.md](docs/KNOWN-ISSUES.md).

## Development

```
npm test                       # outside the Claude Code sandbox: the tests start servers and need ps and git
claude plugin validate plugin
```

There are no dependencies to install. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

MIT, see [LICENSE](LICENSE). Notices for the icons copied into the page are in [THIRD_PARTY.md](THIRD_PARTY.md).
