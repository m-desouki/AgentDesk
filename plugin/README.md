# AgentDesk

AgentDesk is a local page that shows what your Claude Code agents are doing and what is waiting for you. Subagents appear on it by themselves, with their task, role, model and time. Test runs and deploys show there too, and when Claude needs a decision, a card appears that you answer with a click.

It runs on your machine only, needs no account, has no dependencies, and does nothing in a project until you set that project up.

This page says how to start and exactly what the plugin does on your machine. Pictures, a tour and the full guide are in the [main README](https://github.com/m-desouki/AgentDesk#readme).

## Requirements

Claude Code (terminal, or the Code tab of the desktop app) on macOS or Linux, Node.js 20 or later, and git. [Backlog.md](https://github.com/MrLesk/Backlog.md) is optional and adds tasks and decision cards. Windows, claude.ai chat and cloud sessions are not supported: the page has to run on the same machine as Claude Code. It also needs `ps` and `lsof`. Commands to check and install everything: the [guide](https://github.com/m-desouki/AgentDesk/blob/main/docs/GUIDE.md#step-1-check-the-requirements).

## Install

Add it from the Claude plugin directory. Or, in Claude Code 2.1.275 or later:

```
/plugin install agentdesk --marketplace m-desouki/AgentDesk
```

To install it for one project only, see the [guide](https://github.com/m-desouki/AgentDesk/blob/main/docs/GUIDE.md#step-2-add-the-plugin-to-your-project).

## Start

1. Once in each project, in a Claude Code session: `/agentdesk:init my-app 6400`. `my-app` and `6400` are examples: choose any name, and any free port number from 1024 to 65535 that no other project's monitor uses. Both are optional: without them it takes the folder's name and the first free port from 6400.
2. In each session: `/agentdesk:start`. It prints the page's address, here `http://127.0.0.1:6400`.
   If the project already has work under way, that first session records it on the page as tasks, and asks you only about what needs you. The tasks need Backlog.md (`backlog init`). It starts and changes nothing.
3. Add `.monitor/` to the project's `.gitignore`.

`/agentdesk:status` says whether it runs, and `/agentdesk:stop` turns it off.

## Update

- **Automatic, turned on once:** in a session type `/plugin`, open the **Marketplaces** tab, choose the marketplace you installed AgentDesk from and turn auto-update on. It is off by default for marketplaces that are not Anthropic's. New versions load the next time you start Claude Code, or with `/reload-plugins`.
- **By hand:** `claude plugin update agentdesk@agentdesk` in a terminal, from the project's root. After an install from the plugin directory, or from version 0.2.53 or before (`agentdesk-local`), the part after `@` is another name: `claude plugin list` shows it. If it finds nothing new although a newer version is out, run `claude plugin marketplace update` with the name after `@` first. Then restart Claude Code or type `/reload-plugins`.

A monitor that is already running keeps the old version until you run `/agentdesk:stop` and then `/agentdesk:start`.

## Three things to try

- `/agentdesk:init my-app 6400`, then `/agentdesk:start`: the empty page opens.
- "Start two agents: one to review the login code, one to write tests for it." Both appear on the page by themselves.
- "I need to choose between SQLite and Postgres. Put the decision on the monitor with your recommendation." A card appears, and your click goes back to the session. (Decision cards need Backlog.md.)

## What the plugin does on your machine

In a project without `.claude/monitor.json` the hooks do nothing and the tools answer with an error. The rest of this section is about projects you set up.

### Hooks

| When | What the hook does |
| --- | --- |
| A session starts | Adds a note to the session: the page's address, that the session coordinates and agents do the work, that ready tasks start without being told (unless your `CLAUDE.md` says to wait), what needs the owner's typed words, how to run the plugin's command and, once each, that the plugin was installed under its marketplace's old name and that work the project already had is not recorded yet |
| You send a message | Saves the time of the message, never its text. Adds a reminder when a click of yours is unanswered, nothing is listening for clicks, a hook failed, or a task's status does not match who works on it (To Do while an agent builds it, In Progress with nobody on it for 12 hours). It reads the backlog's task files for that |
| An agent is about to start | Records the launch and **adds one line to the end of the agent's prompt**, `AgentDesk row key: r-…`, so its progress reaches the right row. Makes no permission decision |
| An agent starts, stops, is resumed or fails | Updates its row on the page |
| You interrupt Claude | Closes the rows of the agents that were running in the foreground of that session. A row comes back if its agent goes on |
| Any tool is called, and when it answers | For an agent it recorded: adds the tool's name and the agent's model to that agent's activity file, so the page knows it is alive. For your own session it does nothing. A small shell script, about 10 ms |
| A long background command starts (tests, a deploy) | Adds a row for it |
| The main session edits a project file itself | Reminds it, at most once in 30 minutes, to give the work to an agent. Never blocks. `"dispatchReminder": false` turns it off |
| The main session runs `git stash` and the repository has more than one worktree | Reminds it, once a session, that they all share one stash. Never blocks |
| A Bash command runs **while a test gate is running** | **Refuses it** if it would kill the gate's processes or switch the checkout under test. `gate.killGuard` and `gate.checkoutGuard` change this to a warning or turn it off |
| Claude ends its turn | **Can keep Claude going**, once per item, when a click is unanswered, nothing is listening for clicks, or a question, a manual step or leftover work in the last message has no card or task |

`"coordinatorReminders": false` in `.claude/monitor.json` turns off the reminders about failed hooks, task statuses and `git stash`. `AGENTDESK_SESSION_GUARD=0` in the environment turns off all the reminders and the end-of-turn hold. The hooks never approve a command and never change Claude's settings or permissions.

### Conversation files it reads

- Claude Code's session files of this project, to count tokens per model.

Nothing else opens a conversation file. The rest comes from what Claude Code hands to the hooks: your message, Claude's last message of the turn, and the tool calls.

They can hold anything you typed. They are read on your machine, never changed and never sent. What is kept from them is listed below.

### Project files it reads

Git status, history and worktrees, and Backlog.md files. When the monitor is set up, and when you ask for it, also what the project already has under way: branches, names of uncommitted files, stashes, and plan files by name (`TODO.md`, `PLAN.md`, `ROADMAP.md` and the like). Files that git ignores, such as `.env`, are never opened for this, and no remote is contacted.

### Data it stores

Plain files in the project's `.monitor/` folder: a one-line description, task, role, model and times of each agent (the first line of its brief when it has no description), while it runs the names of the tools it called (never their input or output), background jobs, updates, cards and the notes you type on them, test results and logs, deploy records, token counts, and which task ids the list of ready work showed. Never your prompts or Claude's answers in full. A question Claude asks you with a tool is kept in a file only you can read, cut to 500 characters and with common secrets masked, until that turn ends, you interrupt it or the session ends. If Claude Code was killed first, it goes with the session's next message, or after a day while the monitor runs. Claude Code's version and where it runs are kept for the diagnostics. Common kinds of secrets in command lines are masked, as well as it can.

It also writes `.claude/monitor.json` (made by `init`), **one entry in `.claude/launch.json`** (kept by `init` and `start`, so that the desktop app can show the page beside the chat; `"openInBrowser": false` turns it off), and Backlog.md files if you use Backlog.md. Outside the project, only if you bind a session to another project's monitor: small files in `~/.agentdesk` with the session's id, the names and folders of the projects involved, and Claude Code's process number. From the first bind on, every session start notes its session id and process number there; a note goes when its process has ended, a session's record after 90 days without use.

Everything stays until you delete it (stop the monitor and delete `.monitor/`), except the `sched-*` files of older versions, which the server deletes 30 days after their last change. More in the [privacy policy](https://github.com/m-desouki/AgentDesk/blob/main/PRIVACY.md).

### Network

No telemetry, no update check, no remote server. The page is served on `127.0.0.1` only. Two things leave the machine:

- One `ping` to 1.1.1.1 every 10 seconds while the monitor runs, for the connection icon. `"net": false` turns it off.
- A problem report, only if you choose to send one: you read and edit the text, a button opens a filled-in form on GitHub, and it is published when you press Submit there. The optional diagnostics are not in that link: they leave the page only when you copy them.

If you add your own optional map page, that page can load a map library and tiles in your browser.

### Programs it runs

| Program | Why |
| --- | --- |
| `node` | The plugin's own scripts: hooks, tools, the page's server, and the janitor, which wakes every 30 seconds while the monitor runs |
| `ps`, `lsof` | To find this project's processes and ports. `ps` lists **every process on the machine**; the list is used locally |
| `git` | To read status, history and worktrees. The janitor removes this project's idle, clean, fully merged worktrees and their branches, never by force. It also deletes links in the worktrees folder that point nowhere, and runs `git worktree prune`, which clears git's records of worktrees whose folder is gone |
| Your test command | From `.claude/monitor.json`, when a gate runs |
| `caffeinate` (macOS), `systemd-inhibit` (Linux, if present) | Keeps the machine awake while a gate runs |
| `ping` | The connection icon |
| `backlog` | If you use Backlog.md |
| `xcrun simctl`, `adb` | If present: to find and close simulators and emulators this project started |

It stops processes too: its own server and janitor, a gate it started, and Next.js dev servers, test servers, headless browsers, emulators, simulators or test runs left behind that it can tie to this project. What it cannot tie to the project is left alone.

This janitor works every 5 minutes while the monitor runs, before a gate, and when Claude runs it after an agent finishes. `janitor` without `--apply` only lists what it would do. What it closed or removed is in the updates on the page and in `.monitor/state/janitor.jsonl`. `"janitor": { "enabled": false }` in `.claude/monitor.json`, then `/agentdesk:start`, turns it off. The [janitor page](https://github.com/m-desouki/AgentDesk/blob/main/docs/JANITOR.md) has the exact rules.

### The sandbox

[Claude Code's command sandbox](https://code.claude.com/docs/en/sandbox-setup) is off unless you turn it on. With it on, these need to run outside it:

| Command | Why | If it does not run outside |
| --- | --- | --- |
| `start`, `restart` | They need `ps`, `lsof` and `git`, and a server that stays running on a port your browser can reach | Nothing is started or stopped |
| `stop` | It needs `ps` to find the server | The server may keep running |
| `gate`, `janitor` | They need `ps` and `lsof` | No test result you can trust; nothing is closed by this run |
| `status` | Only to check the janitor | The rest of the report is still given |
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

**An allow rule can also approve it without asking you.** This includes a "Yes, and don't ask again" you chose earlier. It also includes the plugin's own commands: `/agentdesk:init`, `start`, `status` and `stop` pre-approve the commands they run (`allowed-tools`; `start` also covers `restart` and the click watcher) until your next message after that turn. So you may get no question there, even in Manual mode.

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
- Contact: [eng.mohameddesouki@gmail.com](mailto:eng.mohameddesouki@gmail.com)

MIT licence. An independent project, not affiliated with or endorsed by Anthropic.
