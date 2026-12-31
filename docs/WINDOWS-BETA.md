# AgentDesk on Windows: an experimental trial (beta)

[العربية](ar/WINDOWS-BETA.md)

**Windows is not supported, and this is experimental.** It is a trial for people who want to help. Nothing here was tried on Windows: what follows comes from reading the code.

## Expected to work, untried

- `/agentdesk:init`, `/agentdesk:start`, `/agentdesk:status` and `/agentdesk:stop`.
- The page, in Arabic and in English.
- Agents showing on the page and finishing.
- Tasks and decision cards, with Backlog.md installed.

## What does not work, or cannot be relied on

On Windows, AgentDesk asks the system about processes and ports with PowerShell and `netstat`. It only reads: it does not stop processes on Windows yet, and it cannot tell which folder or user a process belongs to. So:

- **The janitor does not work**: nothing closes leftover processes or merged worktrees.
- **Background work of agents is not closed automatically.**
- **Do not rely on the guards**: the kill and checkout guards refuse nothing there, and the branch, task, temp-file and push guards were not tried on Windows and may stop nothing.
- **Without Git Bash the hooks do nothing**, and no error is shown.
- **Token counts may be missing.**
- **The load is not known**: Windows gives no load average, and the page says so.
- **Nothing keeps the computer awake** while work runs.
- **`bind`** (using another project's page from a session) is left out of this trial. Do not use it.
- **No work on Console credit.**
- **The gate does not start**: it must be able to stop its tests.

## Before you start

- You need the **Claude desktop app** with its **Code** tab. The `claude` command in a terminal is not needed.
- Install [Node.js](https://nodejs.org/en/download) 22 or later and [Git for Windows](https://git-scm.com/download/win) (it includes Git Bash). Then quit the app and open it again.
- Use a **throwaway project**, not one you care about. This makes one, in PowerShell:

  ```powershell
  mkdir $HOME\agentdesk-try
  cd $HOME\agentdesk-try
  git init
  git -c user.name=trial -c user.email=trial@example.com commit --allow-empty -m start
  ```

## The list

Do the steps in order. For each, write down: worked, or failed, with the text you saw. When a step fails, go on with what you still can.

1. **Versions.** In PowerShell: `winver`, `node --version` and `git --version`. Add the desktop app's version if you find it.
2. **Install, in the app.** In the Code tab, start a local session on the `agentdesk-try` folder. **Adding a third-party marketplace from inside the app has not been verified**, so write down exactly what you see. Send these two messages, one at a time:

   ```text
   /plugin marketplace add m-desouki/AgentDesk
   ```

   ```text
   /plugin install agentdesk@agentdesk
   ```

   If the app does not accept them, press **+** beside the message box, then **Plugins**, and look for a way to add the marketplace `m-desouki/AgentDesk` there. If you are asked where to install, choose this project only (local).

   **Only if PowerShell knows a `claude` command** (`claude --version` prints a version), you may install from the project's folder instead:

   ```powershell
   claude plugin marketplace add m-desouki/AgentDesk --scope local
   claude plugin install agentdesk@agentdesk --scope local
   ```

   If neither way installs it, stop here and send what you saw. That is a useful result.

3. **Set up.** Start a new session on the same folder and send `/agentdesk:init`. Expected: the file `.claude/monitor.json` appears.
4. **Start.** Send `/agentdesk:start`. Expected: a link to the page, a warning that the monitor runs without its janitor because AgentDesk does not stop processes on Windows yet, and a line that lists what is off on Windows. Note the port number in the link.
5. **The page.** Does it open beside the chat? If not, open the link in a browser. Does it show? Does the language switch between Arabic and English?
6. **An agent.** Ask Claude: "start a subagent that counts the project's files". Does the agent appear on the page and then finish? Did a hook error show in the session?
7. **Status.** Send `/agentdesk:status`. Copy what it says.
8. **Stop.** Send `/agentdesk:stop` and copy what it says. Expected: the server is stopped (AgentDesk asks it to end itself). Then reload the page. If it still works, stop the server from PowerShell, with the port number in place of `PORT`:

   ```powershell
   Get-NetTCPConnection -LocalPort PORT -State Listen | ForEach-Object { Get-Process -Id $_.OwningProcess }
   ```

   Check that the name is `node`, then run `Stop-Process -Id` with the process number (the `Id` column).
9. **Remove.** In the app, press **+**, then **Plugins**, and uninstall `agentdesk`. If you installed it with the `claude` command: `claude plugin uninstall agentdesk@agentdesk --scope local`

## Send the result

Open an issue in [the project's repository](https://github.com/m-desouki/AgentDesk/issues) with the result of each step. Before you send it, take out your name, your folder paths and any key.
