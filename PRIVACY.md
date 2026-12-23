# Privacy policy

*Last changed: 2026-12-23.*

AgentDesk is a Claude Code plugin that runs on your own machine. **Its developer receives no data from it.** There is no account, no telemetry, no update check and no server of ours.

## What it reads

Only in a project you set up with `/agentdesk:init`:

- what Claude Code hands to the plugin's hooks as it works: your message, Claude's last message of a turn, which tool is called and with what, and when an agent starts and stops. The hooks use it to follow agents and background jobs, and to notice a question that has no card. What is kept of it is listed below;
- Claude Code's session files (transcripts) of that project, to count tokens per model, and for nothing else;
- Claude Code's version and where it runs, for the diagnostics of a problem report;
- the project's git history, its Backlog.md files if it has any, and the machine's process list;
- when the monitor is set up, and when you ask for it: branches, names of uncommitted files, stashes, and plan files such as `TODO.md`, to record the work that is already under way. Files that git ignores are not opened for this.

Transcripts can hold anything you typed. They are read locally and never changed.

## What it stores, and where

Plain files in the project's `.monitor` folder: a short description of each agent and background job, updates, cards and the notes you type on them, test results and logs, deploy records, token counts, for each running agent the names (never the input or output) of the tools it called, the id of its model and the ids of its own background jobs (deleted when it ends; when the monitor had to conclude that it ended, a day later, and only while the monitor runs), which task ids the list of ready work showed, and the time of your last message without its text. It does not store your prompts or Claude's answers in full. A question Claude asks you with a tool is kept in a file only you can read, cut to 500 characters and with common secrets masked, until that turn ends, you interrupt it or the session ends. If Claude Code was killed first, it goes with the session's next message, or after a day while the monitor runs. If you bind a session to another project's monitor, `~/.agentdesk` holds the session's id, the names and folders of the projects involved, and Claude Code's process number. From the first bind on, every session start notes its session id and process number there; a note goes when its process has ended, a session's record after 90 days without use. The files are listed one by one in the [guide](docs/GUIDE.md#10-the-state-folder-file-by-file).

## What leaves your machine

- One `ping` to 1.1.1.1 every 10 seconds while the monitor runs. It carries no project data, and `"net": false` in `.claude/monitor.json` turns it off.
- A problem report, only when you choose to send one. You read and edit the text first. The button opens a filled-in form on github.com, so the text reaches GitHub at that moment; it is published when you press Submit there. The optional diagnostics are not in that link; they leave the page only when you copy them. GitHub's own privacy terms apply to what you send.

Nothing is sold or shared.

## How long it is kept

Until you delete it. Old entries move to an archive folder inside `.monitor`; a few internal files are trimmed by age. To remove everything, run `/agentdesk:stop`, delete `.monitor` and `.claude/monitor.json`, and remove the monitor's entry from `.claude/launch.json`. If you ever bound a session, delete `~/.agentdesk` too.

## Children

AgentDesk is a tool for software developers and is not directed at children.

## Questions and changes

Ask in the [issues](https://github.com/m-desouki/AgentDesk/issues), or write to the contact on the [plugin's page](plugin/README.md#help-and-contact). A change to this policy is a change to this file, and is noted in the [changelog](CHANGELOG.md).
