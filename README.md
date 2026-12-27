<div align="center">

<img src="docs/images/agentdesk-scene.webp" width="440" alt="A coordinator robot with a headset and two helper robots at a desk with progress bars, in front of a large monitor">

# AgentDesk

**One page that shows what your Claude Code agents are doing, and what is waiting for you.**

[![Tests](https://github.com/m-desouki/AgentDesk/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/m-desouki/AgentDesk/actions/workflows/test.yml)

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

You need Claude Code on macOS or Linux, Node.js 20 or later, git, `ps` and `lsof`. Backlog.md is optional: without it there are no tasks and no decision cards. ([Full requirements](docs/GUIDE.md#step-1-check-the-requirements))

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

Node.js 24, from NodeSource (the `nodejs` package of your distribution can be older than 20):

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

If this computer already has AgentDesk from version 0.2.53 or before, the second command finds no marketplace called `agentdesk`: it was called `agentdesk-local` then. [Migration](MIGRATION.md#the-marketplace-is-now-agentdesk) has the commands.

**2. Set the project up, once.** In a new Claude Code session in the project, run:

```
/agentdesk:init my-app 6400
```

`my-app` and `6400` are examples: choose any name, and any free port number from 1024 to 65535 that no other project's monitor uses. Both are optional: `/agentdesk:init` alone takes the folder's name and the first free port from 6400, and prints them.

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

In the desktop app the page opens beside the chat. In a terminal, open the address it prints (`http://127.0.0.1:6400` with the port above) in any browser. Add `.monitor/` to the project's `.gitignore`. If the page does not open, run `/agentdesk:status`: it says whether the monitor is running, and where.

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

**A project with work under way** does not start empty: the first session lists what is there (branches, uncommitted changes, plan files, open tasks), records it as tasks and asks you, on a card, only about what needs you. The tasks and cards need Backlog.md, so run `backlog init` first. It starts and changes nothing in that step. Later, ask Claude to "record the existing work".

**Your tests are not `npm test`?** Put your command in `.claude/monitor.json`: see [gates](docs/GUIDE.md#6-gates).

**A second project** adds the plugin there too and runs `init` with its own port: see [several projects](docs/GUIDE.md#11-several-projects-upgrading-uninstalling).

From here, work as usual: ask Claude to start agents, and they appear on the page by themselves. The [guide](docs/GUIDE.md#2-first-time-setup) walks through the first setup with the output to expect at each step.

## What you see

### The whole day on one page

<img src="docs/images/monitor-en.webp" width="860" alt="The monitor in a wide window: usage, live operations, gates, deploys and recent changes">

*In a wide window the page uses two columns: the work, then deploys and news.*

| On the page | What it tells you |
| --- | --- |
| **The top of the page** | Five cells: agents at work, the gate, the deploy, the machine's load and what the project has used. Under them, only when there is something to say: a failed gate or agent, a run far past its usual time |
| **Finished since your last message** | What ended while you were away, the failed ones first |
| **Live operations** | Each running task: its progress and stage, its model, and the elapsed time against the usual time. A task that does not run shows what it waits for. ≈ marks an estimate |
| **Remaining** | Open tasks that are not running, and what each one waits for |
| **Gates** | Test runs, live and past |
| **Deploys and recent changes** | The last release and a feed of short updates |

Also on the page:

- Click a task's row for its plan, acceptance criteria, notes and gate result, updated as they change.
- A task labelled `bug` shows a bug icon on its row, so a bug is told from other work at a glance.
- Search tasks, decisions and suggestions, archived tasks and closed decisions too.
- The bulb holds ideas that Claude writes down, with **Do it**, **Later** and **Dismiss**. It needs Backlog.md.

### Cards that wait for you

<img src="docs/images/panel-waiting-en.webp" width="480" alt="The waiting-on-you panel: decisions, one with your note and the coordinator's answer, a question to answer by typing, and a step">

When Claude needs you, a card appears under the hand icon:

- **A decision**, with the options, what each one does and a recommendation.
- **A question** to answer in your own words.
- **A step** only you can do, such as renewing a key.

Click or type, and the session receives it and carries on.

You need not watch the page: under the gear you can turn on desktop notifications and a sound for a new card or a failed gate.

### Light or dark, English or Arabic

| Dark | Light |
| --- | --- |
| <img src="docs/images/monitor-en.webp" width="420" alt="The page in dark"> | <img src="docs/images/monitor-light-en.webp" width="420" alt="The page in light"> |

- **Theme:** the page follows the theme you chose in the Claude app. In an ordinary browser it follows your system. There is nothing to set.
- **Language:** English by default, or Arabic, right to left, if you set the project up in Arabic. Switch it in the header, or set `"language"` in `.claude/monitor.json`.

## What it does for you

**It keeps the record.** Agents are recorded when they start and finish: task, role, model, time. Tokens are counted per model from what Claude Code reports for each answer.

**It follows a task to the end.** Build → review → task gate → merge → full gate → deploy → verified live, worked out from the agents, the test results, git and the deploy record.

**It runs your tests as a gate.** Before a merge the coordinator runs your project's test command, shows it live, remembers a pass, and never runs two gates in one checkout.

**It shows what is ready now**: the tasks that can start, in order, what each of the others waits for, and how much room the machine has. It only suggests.

**It cleans up.** Agents leave things running. The janitor runs with the monitor, every 5 minutes, before each test gate, and when an agent finishes:

- **Closes** Next.js dev servers, test servers, headless browsers and test runs that started in this project and that nobody uses any more. **Removes** a worktree only when it is merged, clean and idle for 2 hours.
- **Never touches** other projects, your own browser, a running gate, or work that is not merged. When in doubt it reports and leaves it alone.
- **Preview:** ask Claude to run the janitor without `--apply`. It lists what it would do and closes nothing. What it did is in the updates and in `.monitor/state/janitor.jsonl`.
- **Turn it off:** `"janitor": { "enabled": false }` in `.claude/monitor.json`, then `/agentdesk:start`.

All the rules are on the [janitor page](docs/JANITOR.md).

**What it does not do.** It does not start agents, merge or deploy by itself: your Claude session does. One thing is different, and off until you turn it on: [work on your Console credit](docs/GUIDE.md#how-many-agents-at-once-and-a-pause), where the monitor itself starts tasks that fit, paid with your own key from Anthropic's Claude Console, the only kind of key it takes. While the credit comes first and has a free place, the first build that your session starts for a task the credit would take is refused until the task is left to the credit or the launch says why it cannot be. After `/agentdesk:start`, or once Claude loads the plugin's coordinator skill, that session starts recorded tasks that nothing blocks without asking each time, which uses tokens. It is told not to start a task that waits for your decision, an idea you only noted (a draft), or the build of a visual change before you approve a picture of it. It takes one task after another unless you turn on parallel work on the page, with 2 to 10 agents at once. There you can also [pause new tasks](docs/GUIDE.md#how-many-agents-at-once-and-a-pause); to decide each start yourself, write in your `CLAUDE.md`: "Do not start recorded tasks until I say so." It also does not record every tool call; for full traces, use an observability tool beside it.

<img src="docs/images/panel-credit-en.webp" width="480" alt="The Claude Console credit panel, turned on: the key is saved, $0.73 of the $20 limit is spent, at most 2 tasks at once, and work goes to the credit first">

## How it works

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
| ✅ macOS, Linux | Developed on macOS. On Linux: the full test suite in a Debian 12 container, and daily use on an Ubuntu 24.04 server; a Linux desktop has not been tried |
| ❌ Windows | Not supported |
| ❌ claude.ai web chat, cloud sessions | The page must run on the same machine as Claude Code |
| ❌ Codex, Gemini CLI, Cursor, Copilot | The plugin is built on Claude Code's own hooks and tools |

Any way of running Claude Code works: a subscription or an API key. AgentDesk costs nothing; the agents you run use your plan's limits or your API credit as always. If you turn on [work on your Console credit](docs/GUIDE.md#how-many-agents-at-once-and-a-pause), those tasks are paid from it, up to a total that you choose. If you give it only a share of the tasks, it does not step in when your plan is at its limit: it waits until the subscription starts a task again, or until you choose credit first.

## Privacy and safety

**Your data stays on your machine.** The server listens on `127.0.0.1` only. There is no telemetry and no update check, and the page loads nothing from the network. Two things touch it, and a third only if you turn it on:

- **The connection icon** sends one `ping` to 1.1.1.1 every 10 seconds. `"net": false` turns it off.
- **A problem report**, only if you choose to send one. You read and edit the text first, a button opens a filled-in form on GitHub, and it is published only when you press Submit there.
- **Work on your Console credit**, off until you turn it on. Each task's text and the project files it reads go to Anthropic, and such tasks then start by themselves ([SECURITY.md](SECURITY.md#work-on-console-credit)).

### What the plugin does in your sessions

A plugin runs code on your machine, so here is what it does. In a project without `.claude/monitor.json` the hooks do nothing.

- **Reads** what Claude Code hands to its hooks (messages, tool calls, when agents start and stop), to follow agents and background jobs and to notice a question that has no card. For each answer of the model it takes the token counts and the model's name, not the text; in a project without a monitor it drops them at once. It never opens Claude Code's session files. From your message it saves only the time, never the text.
- **Adds** one line with a row key to the prompt of each agent it records (in auto mode, to what the agent is told at its start), and reminders to the session. At the end of a turn it can keep Claude going once, when a click or a question without a card would be missed. `AGENTDESK_SESSION_GUARD=0` turns off the reminders and that hold.
- **Refuses**, only while a gate runs, a command that would kill the tests or switch the checkout under them. You can set this to warn or turn it off.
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

If `claude plugin list` shows `agentdesk@agentdesk-local`, use that name here and in the **Marketplaces** tab: it still gets updates, or [move to the new name](MIGRATION.md#the-marketplace-is-now-agentdesk).

Then restart Claude Code, or type `/reload-plugins`. Coming from 0.2.x, read [From 0.2.x to 1.0.0](MIGRATION.md#from-02x-to-100): some exit codes changed, and from 0.2.51 or older, lines such as `agentdesk gate …` in your `CLAUDE.md` or scripts no longer work.

**Either way, restart the monitor too.** A monitor that is already running keeps the old version until you run `/agentdesk:stop` and then `/agentdesk:start`.

What changed is in the [changelog](CHANGELOG.md). To remove it, see [Uninstalling](docs/GUIDE.md#11-several-projects-upgrading-uninstalling).

## Documentation

| I want to | Read |
| --- | --- |
| Set it up step by step, tour the page, fix a problem | [Guide](docs/GUIDE.md) |
| Look up a setting, a command or a tool | [Reference](docs/REFERENCE.md) |
| Know which names will not change until 2.0.0 | [Stability](docs/REFERENCE.md#7-stability) |
| Know what the janitor may close, and turn it off | [Janitor](docs/JANITOR.md) |
| Know how tokens are counted | [Token usage](docs/USAGE.md) |
| Update from 0.2.x, or from the old name dockstrator | [Migration](MIGRATION.md#from-02x-to-100) |
| Try the demo or change the code | [Contributing](CONTRIBUTING.md) |

Found a problem or have an idea? Use **Report a problem** under the gear at the top of the page, or [open an issue](https://github.com/m-desouki/AgentDesk/issues/new/choose).

## Licence

[MIT](LICENSE). Icon notices are in [THIRD_PARTY.md](THIRD_PARTY.md). AgentDesk is an independent project, not affiliated with or endorsed by Anthropic.
