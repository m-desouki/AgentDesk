# Privacy policy

*Last changed: 2026-12-24.*

AgentDesk is a Claude Code plugin that runs on your own machine. **Its developer receives no data from it.** There is no account, no telemetry, no update check and no server of ours.

## What it reads

Only in a project you set up with `/agentdesk:init`, except for the token counts (their line below says how):

- what Claude Code hands to the plugin's hooks as it works: your message, Claude's last message of a turn (or the error that ended it), which tool is called and with what, and when an agent starts and stops. The hooks use it to follow agents and background jobs, and to notice a question that has no card. What is kept of it is listed below;
- for each answer of the model, the four token counts and the model's name that Claude Code reports, to count tokens per model. Claude Code hands them over in every project where the plugin is on; in one without a monitor they are dropped at once and stored nowhere;
- Claude Code's version and where it runs, for the diagnostics of a problem report;
- the project's git history, its Backlog.md files if it has any, and the machine's process list;
- when the monitor is set up, and when you ask for it: branches, names of uncommitted files, stashes, and plan files such as `TODO.md`, to record the work that is already under way. Files that git ignores are not opened for this.

It does not open Claude Code's session files (transcripts). The part that counts tokens takes the numbers and never the text of a prompt or an answer.

## What it stores, and where

Plain files in the project's `.monitor` folder: a short description of each agent and background job (of a job also the number of its process, or of the Claude Code that started it), updates, cards and the notes you type on them, test results and logs, deploy records, token counts with the ids of the last answers counted and the version numbers of the Claude Code that sent them (and, while the server of a version up to 1.1.0 still runs after an update, the newest answers' counts with their time), for each running agent the names (never the input or output) of the tools it called, the id of its model and the ids of its own background jobs (deleted when it ends; when the monitor had to conclude that it ended, a day later, and only while the monitor runs), which task ids the list of ready work showed, the time of your last message without its text, and when a usage limit of your Claude plan was reached, which one, when it resets and when it was over. Of a limit message it cannot read, only common words of such messages are kept, everything else as `?` or `#`. It does not store your prompts or Claude's answers in full. A question Claude asks you with a tool is kept in a file only you can read, cut to 500 characters and with common secrets masked, until that turn ends, you interrupt it or the session ends. If Claude Code was killed first, it goes with the session's next message, or after a day while the monitor runs. If you change parallel work or the pause on the page, one small file in `~/.agentdesk/settings` holds the project's folder, those settings and the time, until you delete it. If you bind a session to another project's monitor, `~/.agentdesk` holds the session's id, the names and folders of the projects involved, and Claude Code's process number. From the first bind on, every session start notes its session id and process number there; a note goes when its process has ended, a session's record after 90 days without use. If you turn on work on your Console credit, `~/.agentdesk/credit` holds the project's folder, the setting, the limit, why it was stopped, the ids of the tasks that were tried, the task, model, time and estimated cost of each run, what earlier runs cost as sums, the number and sum of the known costs, and, in a file for all projects (`key-owners.json`), each project's folder and name, when its key was saved or typed, and a fingerprint of the key, so that one key is not used in two projects. The key cannot be worked out from the fingerprint. An entry goes when you delete the project's key; where the project's folder is gone, when another project saves the same key. While the monitor waits for a key you type, a small file in `~/.agentdesk/credit/waiting` names the project, the amount and the number of the monitor's process; it goes when the wait ends. The key itself is in your system's key store and, while this is on, in the memory of the monitor's server; it is not in our files. The files are listed one by one in the [guide](docs/GUIDE.md#10-the-state-folder-file-by-file).

## What leaves your machine

- One `ping` to 1.1.1.1 every 10 seconds while the monitor runs. It carries no project data, and `"net": false` in `.claude/monitor.json` turns it off.
- Work on your Console credit, only while you have it turned on: the monitor then starts tasks with the `credit-ok` label by itself, without asking for each. The text of each and the project files it reads go to Anthropic, under your Console account's terms. Before each start the monitor opens one connection to Anthropic's service, through your proxy if you have one, to see whether it can be reached. It carries no key, no request and no project data; a proxy, when one is set, gets the host name and its own sign-in, as it does from claude itself. To an `http:` proxy that sign-in travels unencrypted, also as it does from claude itself.
- The remote gate, only when you turn it on (`gate.remote.enabled` in `.claude/monitor.json`, off by default): each merge sends the merge commit with the whole history of the repository to the server you named in `gate.remote.host`, over `ssh`, and gets the test log back. That server, and whoever runs it, can read all of it. The key this computer uses for it and the runner's public key are kept in `.monitor/state/remote-gate/` unless you set other paths; keep `.monitor/` in `.gitignore`.
- A problem report, only when you choose to send one. You read and edit the text first. The button opens a filled-in form on github.com, so the text reaches GitHub at that moment; it is published when you press Submit there. The optional diagnostics are not in that link; they leave the page only when you copy them. GitHub's own privacy terms apply to what you send.

Nothing is sold or shared.

## How long it is kept

Until you delete it. Old entries move to an archive folder inside `.monitor`; a few internal files are trimmed by age. To remove everything, run `/agentdesk:stop`, delete `.monitor` and `.claude/monitor.json`, and remove the monitor's entry from `.claude/launch.json`. If you ever bound a session, changed parallel work or the pause on the page, or used work on your Console credit, delete `~/.agentdesk` too. `agentdesk credit-key delete` removes the key from your system's key store; run it first. Claude Code itself makes an empty data folder for the plugin, `plugins/data/agentdesk-agentdesk` under its config folder (`~/.claude`); AgentDesk puts nothing in it, and you can delete it.

## Children

AgentDesk is a tool for software developers and is not directed at children.

## Questions and changes

Ask in the [issues](https://github.com/m-desouki/AgentDesk/issues), or write to the contact on the [plugin's page](plugin/README.md#help-and-contact). A change to this policy is a change to this file, and is noted in the [changelog](CHANGELOG.md).
