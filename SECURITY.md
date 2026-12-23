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

- **A program running as you.** It can edit the state files, or load the page from the local server, keep its token cookie and post a click. The loopback port has no per-user check, so another account on the same machine can load the page too. "The gate passed" and "the owner clicked" are as trustworthy as the processes on your machine. An imitated click on the page's settings can at worst allow 4 agents at once, switch parallel work, or start or lift a pause; the server takes no other value, and none of them approves a task that waits for you.
- **A malicious project.** The gate runs the test command from the project's config, like `npm test` would. The optional `/map` page is a file of the project served by the monitor itself, so a hostile one could post clicks.
- **Prompt injection through project content.** Task titles, feed lines and agent notes are shown on the page (escaped) and can be read by the session.

So keep anything irreversible or costly behind your own typed words in the chat, and say so in the project's `CLAUDE.md`. A click is a convenience, not consent for such actions.

## What is stored and sent

Everything is stored in plain files inside the project folder (the state and archive folders). The one exception is `~/.agentdesk`. It holds the page's settings for starting work (parallel work, the number of agents, the pause), one file per project, written when you first change one; and session records, written only after you first bind a session to another project's monitor (from then on every session start notes its session id and process number there, and a session's record is deleted after 90 days without use). It is outside every project so that a cloned repository cannot redirect a session, start more agents or pause the work, and a file that is a link, too large or that another user could write is not used. None of it is sent anywhere: AgentDesk has no telemetry and no update check. It uses the network by itself in two places only. A problem report reaches GitHub only when you press its button, and is published only when you press Submit there. The diagnostics of a report are not part of that link: they stay folded until you press Show, and leave the page only when you copy them. The connection icon sends one ICMP `ping` to 1.1.1.1 every 10 seconds, which carries no project data (`"net": false` in the project's config turns it off). The optional example map page loads a map library and map tiles in your browser if you choose to serve it.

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
