<div align="center">

<img src="docs/images/agentdesk-scene.webp" width="440" alt="A coordinator robot with a headset and two helper robots at a desk with progress bars, in front of a large monitor">

# AgentDesk

**One page that shows what your Claude Code agents are doing, and what is waiting for you.**

[Install](#install) · [What you see](#what-you-see) · [Privacy](#privacy-and-safety) · [Guide](docs/GUIDE.md) · [العربية](README.ar.md)

</div>

When Claude Code runs several agents on your project, the chat soon stops telling you who is working, what is finished and what needs an answer. AgentDesk is a Claude Code plugin that puts this on a small web page on your own machine:

- **Follow** every agent and task, from the first line of code to the deploy.
- **Decide** by clicking a card. Your answer goes straight back to the Claude session.
- **Talk to one session.** It only coordinates: it hands the work to agents and brings you the results.
- **Trust the result**: run your tests before a merge, and watch them run.

It is free, has no dependencies, needs no account, and keeps its data in your project folder.

<img src="docs/images/beside-chat-en.webp" width="860" alt="The chat on the left and the monitor in the browser pane on the right">

*Beside the chat, in the Claude desktop app: the recommended way to use it. The page is real with demo data; the chat is drawn.*

## Install

You need Claude Code on macOS or Linux, Node.js 20 or later, and git. [Backlog.md](https://github.com/MrLesk/Backlog.md) is optional and adds tasks and decision cards. ([Full requirements](docs/GUIDE.md#step-1-check-the-requirements))

**1. Add the plugin.** In a terminal, from your project's root:

```bash
claude plugin marketplace add m-desouki/AgentDesk --scope local
claude plugin install agentdesk@agentdesk-local --scope local
```

**2. Set the project up, once.** In a new Claude Code session in the project, give the monitor a name and a port of its own:

```
/agentdesk:init my-app 6400
```

**3. Start it, in each session.**

```
/agentdesk:start
```

In the desktop app the page opens beside the chat. In a terminal, open `http://127.0.0.1:6400` in any browser. Add `.monitor/` to the project's `.gitignore`.

From here, work as usual: ask Claude to start agents, and they appear on the page by themselves. The [guide](docs/GUIDE.md#2-first-time-setup) walks through the first setup with the output to expect at each step.

## What you see

### The whole day on one page

<img src="docs/images/monitor-en.webp" width="860" alt="The monitor in a wide window: health strip, live operations, gates, deploys and recent changes">

*In a wide window the page uses two columns: the work, then deploys and news.*

| On the page | What it tells you |
| --- | --- |
| **Health strip** | Agents running, expected finish, last gate, release, machine load, tokens today and this week. Alerts show under it |
| **Finished since your last message** | What ended while you were away, the failed ones first |
| **Live operations** | Each running task: its stage, its progress and its time against the usual time. ≈ marks an estimate |
| **Remaining** | Open tasks that are not running, and what each one waits for |
| **Gates** | Test runs, live and past |
| **Deploys and recent changes** | The last release and a feed of short updates |

### Cards that wait for you

<img src="docs/images/panel-waiting-en.webp" width="480" alt="The waiting-on-you panel with decisions, a typed answer and a step">

When Claude needs you, a card appears under the hand icon:

- **A decision**, with the options, what each one does and a recommendation.
- **A question** to answer in your own words.
- **A step** only you can do, such as renewing a key.

Click or type, and the session receives it and carries on.

### Light or dark, English or Arabic

| Dark | Light |
| --- | --- |
| <img src="docs/images/monitor-en.webp" width="420" alt="The page in dark"> | <img src="docs/images/monitor-light-en.webp" width="420" alt="The page in light"> |

- **Theme:** the page follows the theme you chose in the Claude app. In an ordinary browser it follows your system. There is nothing to set.
- **Language:** English by default, or Arabic, right to left, if you set the project up in Arabic. Switch it in the header, or set `"language"` in `.claude/monitor.json`.

## What it does for you

**It keeps the record.** Agents are recorded when they start and finish: task, role, model, time. Tokens are counted per model from Claude Code's own session files.

**It follows a task to the end.** Build → review → task gate → merge → full gate → deploy → verified live, worked out from the agents, the test results, git and the deploy record.

**It runs your tests as a gate.** `agentdesk gate TASK-12 <worktree>` runs your project's test command, shows it live, remembers a pass, and never runs two gates in one checkout.

**It suggests the next step** within limits you set on load and heavy models. It only suggests.

**It cleans up.** The janitor closes the dev servers, headless browsers and merged worktrees this project's agents left behind, and nothing else.

**What it does not do.** It does not start agents, merge or deploy by itself: your Claude session does. It also does not record every tool call; for full traces, use an observability tool beside it.

## How it works

**You talk to one Claude Code session, the coordinator. It only coordinates; agents do the work.** It starts an agent for each job, runs the gates, merges, and keeps the page up to date. When it edits project files itself, the plugin reminds it to use an agent. Your `CLAUDE.md` can say otherwise.

<img src="docs/images/how-it-works-en.webp" width="860" alt="You talk to the Claude Code session, the coordinator. It starts agents, which hooks record on the AgentDesk page, and sends updates and cards there. Your clicks go back to the session.">

**Which model?** A recommendation, not a requirement: run the coordinator session on Opus 5.6 at Medium effort. The coordinator picks each agent's model by the kind of work, for example a light model for a rename and a stronger one for a hard build. You choose the session's model and effort in Claude Code; AgentDesk cannot set them. [More in the guide](docs/GUIDE.md#which-model-for-which-work).

- **One config file**, `.claude/monitor.json`, turns AgentDesk on for a project. Without it the plugin does nothing there.
- **Hooks** record the agents and tell the session that it is the coordinator.
- **A skill** gives the session its working rules. Rules in your own `CLAUDE.md` come first.
- **A watcher** in the session waits for your clicks and prints them there.

Each project has its own port and its own files, so several projects on one machine never mix. More in the [guide](docs/GUIDE.md#1-the-idea-in-five-lines).

## Works with

| Where | Details |
| --- | --- |
| ✅ Claude Code | In the terminal, and in the Code tab of the Claude desktop app |
| ✅ macOS, Linux | Developed on macOS, used on Linux in a real project |
| ❌ Windows | Not supported |
| ❌ claude.ai web chat, cloud sessions | The page must run on the same machine as Claude Code |
| ❌ Codex, Gemini CLI, Cursor, Copilot | The plugin is built on Claude Code's own hooks and tools |

Any way of running Claude Code works: a subscription or an API key. AgentDesk costs nothing; the agents you run use your plan's limits or your API credit as always.

## Privacy and safety

**Your data stays on your machine.** The server listens on `127.0.0.1` only. There is no telemetry and no update check, and the page loads nothing from the network. Two things touch it:

- **The connection icon** sends one `ping` to 1.1.1.1 every 10 seconds. `"net": false` turns it off.
- **A problem report**, only if you choose to send one. You read and edit the text first, a button opens a filled-in form on GitHub, and it is published only when you press Submit there.

### What the plugin does in your sessions

A plugin runs code on your machine, so here is what it does. In a project without `.claude/monitor.json` the hooks do nothing.

- **Reads** the recent part of the session transcript at each prompt and at the end of each turn, to close finished background jobs and to notice a question that has no card. It also reads Claude Code's session files for this project, to count tokens. From your message it saves only the time, never the text.
- **Adds** one line with a row key to the prompt of each agent it records, and reminders to the session. At the end of a turn it can keep Claude going once, when a click or a question without a card would be missed. `AGENTDESK_SESSION_GUARD=0` turns both off.
- **Refuses**, only while a gate runs, a command that would kill the tests or switch the checkout under them. You can set this to warn or turn it off.
- **Stores** plain files in the project's `.monitor/` folder: agents and background jobs with a one-line description, updates, cards, test results and token counts. Never your prompts or Claude's answers in full.

### Know the limits

AgentDesk is a tool for one user, not a security boundary. **A click is a convenience, not proof that it was you**: any program running under your user could make one. Keep deletions, spending and production changes behind words you type in the chat, and say so in your `CLAUDE.md`.

Details are in [SECURITY.md](SECURITY.md), the [full hook list](docs/GUIDE.md#9-hooks-what-fires-when) and the [known issues](docs/KNOWN-ISSUES.md).

## Update or remove

```bash
claude plugin marketplace update agentdesk-local
claude plugin update agentdesk@agentdesk-local --scope local
```

Restart Claude Code, then run `/agentdesk:stop` and `/agentdesk:start`. What changed is in the [changelog](CHANGELOG.md). To remove it, see [Uninstalling](docs/GUIDE.md#11-several-projects-upgrading-uninstalling).

## Documentation

| I want to | Read |
| --- | --- |
| Set it up step by step, tour the page, fix a problem | [Guide](docs/GUIDE.md) |
| Look up a setting, a command or a tool | [Reference](docs/REFERENCE.md) |
| Know what the janitor may close | [Janitor](docs/JANITOR.md) |
| Know how tokens are counted | [Token usage](docs/USAGE.md) |
| Move from the old name, dockstrator | [Migration](MIGRATION.md) |
| Try the demo or change the code | [Contributing](CONTRIBUTING.md) |

Found a problem or have an idea? Use the speech-bubble button at the top of the page, or [open an issue](https://github.com/m-desouki/AgentDesk/issues/new/choose).

## Licence

[MIT](LICENSE). Icon notices are in [THIRD_PARTY.md](THIRD_PARTY.md). AgentDesk is an independent project, not affiliated with or endorsed by Anthropic.
