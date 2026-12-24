# Security

## What AgentDesk is, in security terms

A local tool for one user on one machine. It is not a security boundary and does not try to be one.

- The server listens on `127.0.0.1` only. There is no login and no remote access.
- It refuses requests whose `Host` is not its own `127.0.0.1` or `localhost` port, which stops DNS-rebinding from another site. Every URL it prints uses `127.0.0.1`.
- A click (`POST /api/action`) needs the page's own `Origin`, a custom header and a token that changes at every server start. That stops other web pages, blind requests and replays. The page gets the token only as an `HttpOnly`, `SameSite=Strict` cookie; local tools read it from `action-token` in the state folder, a file only you can read (mode `0600`). Browsers send a cookie to every port of a host, so a page you open on another `127.0.0.1` port also receives it; a click from there is still refused by the `Origin` check and the custom header.
- The button watcher asks the server whether it wrote each request before showing it, and prints anything else as `UNVERIFIED`.
- The page has a content security policy that allows only its own inline code and requests back to the same server. It loads nothing from the network.
- Text you type on a card is printed to the session as a quoted string, and the coordinator skill tells the session to treat it as data.
- The command on a step card has no invisible characters (control, zero-width, direction marks), so its Copy button adds nothing hidden. A long command is shown shortened on the card, and Copy gives all of it.
- Hooks store a one-line description of each agent, never its prompt. Command lines written to logs are masked for common secret patterns.
- A project's config file can only point at folders inside that project, so a cloned repository's config cannot make the hooks write elsewhere. `mainBranch`, which is handed to git, must be a branch name: a value that git would read as an option is refused. Symlinks are followed before the check: a configured folder, or an entry in the state or archive folder or in the subfolders the monitor writes to, that leads out of the project is refused.

## What it does not protect against

- **A program running as you.** It can edit the state files, or load the page from the local server, keep its token cookie and post a click. The loopback port has no per-user check, so another account on the same machine can load the page too. "The gate passed" and "the owner clicked" are as trustworthy as the processes on your machine. An imitated click on the page's settings can at worst allow 8 agents at once, switch parallel work, or start or lift a pause; the server takes no other value, and none of them approves a task that waits for you.
- **A malicious project.** The gate runs the test command from the project's config, like `npm test` would. The optional `/map` page is a file of the project served by the monitor itself, so a hostile one could post clicks.
- **Prompt injection through project content.** Task titles, feed lines and agent notes are shown on the page (escaped) and can be read by the session.

So keep anything irreversible or costly behind your own typed words in the chat, and say so in the project's `CLAUDE.md`. A click is a convenience, not consent for such actions.

## What is stored and sent

Everything is stored in plain files inside the project folder (the state and archive folders). The one exception is `~/.agentdesk`. It holds the setting and the estimated costs of work on Console credit (never the key); the page's settings for starting work (parallel work, the number of agents, the pause), one file per project, written when you first change one; and session records, written only after you first bind a session to another project's monitor (from then on every session start notes its session id and process number there, and a session's record is deleted after 90 days without use). It is outside every project so that a cloned repository cannot redirect a session, start more agents or pause the work, and a file that is a link, too large or that another user could write is not used. None of it is sent anywhere: AgentDesk has no telemetry and no update check. A run on Console credit sends its task and the files it reads to Anthropic, as Claude Code does; while you have that turned on, such runs start by themselves. Apart from that it uses the network by itself in two places only. A problem report reaches GitHub only when you press its button, and is published only when you press Submit there. The diagnostics of a report are not part of that link: they stay folded until you press Show, and leave the page only when you copy them. The connection icon sends one ICMP `ping` to 1.1.1.1 every 10 seconds, which carries no project data (`"net": false` in the project's config turns it off). The optional example map page loads a map library and map tiles in your browser if you choose to serve it.

## Work on Console credit

Off by default. It works only with a key from Anthropic's Claude Console. Once you turn it on, the monitor's server starts ready tasks by itself, paid with your Console API key, until the month's limit is used up. It does not ask for each task. The sum of the month (a calendar month in UTC) is kept in a plain file in `~/.agentdesk/credit` and is our estimate: it stops mistakes. **The only limit that always holds is the one Anthropic enforces, the spend limit of the key's workspace in Console.** So use one workspace for each project, with a limit of its own, and make that project's key in it. Another program running as you can load the page and imitate any click on it, so a click alone is not taken as your word.

What needs your yes in a window of the system, which names the amount, "each month" and the project:

- turning this on, and turning it on again after the monitor restarted, after you stopped it, or after it stopped itself;
- raising the limit while tasks may start.

Deleting the key asks in such a window too. No command and no MCP tool can say this yes. The clicks need a cookie that is given out only with the page; the token that local tools read from the state folder is refused. Turning this off, lowering the limit and stopping need no window. The server itself takes only a limit of 0, with which nothing starts, or whole dollars from $5 to $500, and starts no task beyond the one you agreed to, whatever its file says. Turning it off, stopping, and deleting or replacing the key end the runs at once.

The key is read from the system's store once, after your yes, and stays in the memory of the monitor's server until it is turned off, stopped or restarted. A run gets it from there: its `claude` asks the server once it has the task, over a connection inside this computer, and keeps the key in its memory until the run ends. The key is in no environment variable, on no command line and in no file. Any program on this computer can try to ask there, so the server first has the system tell it which process holds the other end of that very connection, and answers only the `claude` it started and what that one started. When that cannot be told, the run fails. The connection is closed when the run ends, and also when the monitor is killed. Where the system cannot show a window or keep a key, the key is not stored and typing it in your terminal is the yes: the command names the project and the amount first. The key goes to that one server through a private socket that only your account can open, never over the monitor's port.

Node.js has a debugger that can read all of a program's memory, and on macOS and Linux a signal opens it. The server and `credit-key` do not react to that signal. While a debugger is open on them all the same, for example because `NODE_OPTIONS` asks for one, they take no key, and the page or the command says why. If one opens while your yes holds, the server drops the key and ends the runs within about a second.

One key works for one project. Each project has its own item in the system's store, and a key that another project on this computer uses is refused, also where it is only typed. To compare, no other project's item is read: `~/.agentdesk/credit/key-owners.json`, which only your account can read, holds a fingerprint of each key (HMAC-SHA256 with a random value of this computer). The key cannot be worked out from it, but who can read the file and already has a key can check whether it is the same one. This stops mistakes, such as two projects that spend from one limit. It is not a boundary: a program running as you can change that file, other computers do not know of it, and two keys of one workspace still share its limit. A file that cannot be read or is damaged is refused: no key is saved, used or deleted until you remove the file. A project whose folder is gone does not hold its key.

Where work goes, credit first or a share of the tasks, is set without a window: it only chooses which side starts a task, and the yes and the month's limit are checked before every start all the same. What starts by itself is limited: only a task with the `credit-ok` label that waits for nobody and depends on nothing unmerged, each task once, with Sonnet, in a worktree of its own, without commands, hooks, web or MCP tools. A run ends once it has cost $0.50; its last answer can take it to $1.08 at most, both by our estimate, and that much is set aside before it starts. Two failures in a row, three runs in a row that change nothing, a refused key or an empty balance stop it, and so do 6 results that nobody has reviewed. No run pushes, publishes, merges, deploys or deletes. A run that changed settings, hooks, CI files, `CLAUDE.md` or `AGENTS.md`, or a file for keys counts as failed, and its files stay in its worktree for you to see.

A run ends when the monitor ends, also when it is killed: a small process beside the run sees to that. If both are killed in the same moment, the run goes on alone until its own limit ($0.50 by our estimate, or 60 turns). Its cost is counted in full when the monitor starts again.

**What another program running as you could spend.** While this is on, everything that is left of the month's limit, each month, without a question to you: it only has to write tasks with the label into the project. A task that comes with a pull, or with somebody else's repository, counts the same, so turn this on only in projects whose tasks you trust. With the key itself it could spend everything the key's workspace allows in Console, and where you set no limit there, your whole balance:

- It may read the memory of the monitor's server, where the key is while your yes holds, and of the `claude` of a run while that works, with a debugger of the system, where the system lets your account use one on your own programs. Node.js's own debugger is closed in the server (see above). Runs come by themselves now, so there can be one at any time while this is on.
- It can change the temporary folder of a run while that starts, or the `claude` program itself, and so take the place of a program that may ask for the key.
- On macOS it can read the saved key without a question once you chose "Always Allow". **On Linux it can read it at any time:** a secret service does not ask which program wants the key while your session is unlocked.
- It can change the plugin's own files, or the record of what was spent.
- It can control your screen and press the button, or open a window that looks like ours and wait for your yes. Say yes only to a window that follows your own click.

Against such a program only the spend limit of the key's workspace in Console holds. Before you add a key, make a workspace for this project in Console, set its spend limit, and make the key in it.

More about a run:

- A small process beside it ends it when the monitor is gone, killed too, and when its 30 minutes are up. If something ends both by force at the same moment, the run's own cost cap and limit of 60 turns remain.
- It can create or change any file of the project in its worktree except Claude Code's settings and git's own files, so also `CLAUDE.md`, `package.json` scripts or CI workflows. Look at the list of changed files before you run anything there or start Claude in that folder.
- The caps count our estimate, for each project folder separately. A second project has its own cap.
- The key is handed only to a `claude` that is outside the project and that no other user of the machine can change, nor any folder on the way to it. Members of the administrators' group on macOS are not counted as other users: they can change everything anyway.
- The run gets the proxy and certificate settings the monitor was started with, except those the project's own Claude Code settings mention. Variables another tool set for the project in your terminal (direnv, for example) cannot be told apart from yours. An added certificate file could let its owner read the connection, so it has to pass the same checks as the program.

## What it stops and removes

The janitor ends processes and removes git worktrees without asking each time, with your user's rights. It acts only on processes of your user that it can tie to the project, by their folder, their command line, a live parent process or its own record; it sends SIGTERM, and SIGKILL after 10 seconds. It removes a worktree only when it is merged, clean and idle for 2 hours, with git's own checks and never by force. These rules prevent accidents. They are not a boundary: a program running as you can edit the records they read. `"janitor": { "enabled": false }` in `.claude/monitor.json`, then `/agentdesk:start`, turns it off. The exact rules, the preview and the log are in [docs/JANITOR.md](docs/JANITOR.md).

## The diagnostics of a problem report

`GET /api/diagnostics`, the report window and the command `node "<plugin folder>/cli/agentdesk.js" diagnostics` give the same text. It is meant to be pasted in a public issue, so it is built from fixed words: numbers, `TASK-n` ids, and states, roles and models from fixed lists (anything else prints `other`). It holds no titles, notes, agent names, branch names, gate ids, paths or URLs. It names Claude Code's version and where it runs (desktop app or terminal), as the last session start noted them.

The error messages in it are the exception, because they are free text. Quoted text, paths, addresses, emails, values that look like keys, and the names of this project's branches, agents and tasks are replaced. This works by pattern: a private word that stands alone in a message, without quotes, can be missed. Read those lines before you paste. Errors of the page itself carry only their kind, function, line and column.

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use the repository's private vulnerability reporting ("Report a vulnerability" under the Security tab) so the report reaches the maintainers only. Include what you did, what happened, and the version (`package.json`).

You should get a first answer within a week. This is a volunteer project; there is no bounty.

## Supported versions

Only the latest 1.x release gets fixes. The 0.2.x releases get none: [update](MIGRATION.md#from-02x-to-100).
