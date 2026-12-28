#!/bin/sh
# Claude Code hook (Bash calls): a cheap filter in front of the node hooks. Every Bash call of the session comes through here, so node
# starts only when the event text holds a word the hook cares about; any other call ends at once, silently.
# How hooks.json starts its scripts (the same text is read by sh, dash, Git Bash and, on Windows without Git Bash, by PowerShell 5.1):
#   set -- <argument> "<script>"; eval '[ ! -r "$2" ] || . "$2"; exit'; exit 0
#   exec node "<script>"; exit 0
# A shell script that is missing or cannot be read ends with 0: `sh <missing file>` ends with 2 in dash, and 2 refuses the call. That goes
# for the guards too. Without its script nothing knows whether a gate runs, so the only other choice is to refuse every Bash call, wherever
# the plugin's folder was removed or this shell cannot see it (the bash of WSL and a Windows path). Node ends with 1 there: a notice, never
# a refusal. The script is read by the shell Claude Code started and node takes its place: no process more (a shell takes 0.2 to 0.4 seconds
# to start in Git Bash), and the script's own exit code; the last `exit 0` is not reached. PowerShell has no `eval` and no `exec`: it goes on
# to that `exit 0`, so there every hook does nothing, in silence. Its `set` makes a variable. It cannot read `||` outside of quotes.
# A guard script with a syntax error does not refuse everywhere: it ends with 1 under an older bash (3.2, the sh of macOS), which lets the
# call go on, and with 2 under dash and bash 5.
# It lives in a file, not inline in hooks.json, because a hook command there may only name files under the plugin root.
#   on-bash.sh kill        PreToolUse   -> guard-kill.js
#   on-bash.sh checkout    PreToolUse   -> guard-checkout.js
#   on-bash.sh branch      PreToolUse   -> guard-branch.js
#   on-bash.sh task        PreToolUse   -> guard-task.js
#   on-bash.sh temp        PreToolUse   -> guard-temp.js
#   on-bash.sh push        PreToolUse   -> guard-push.js
#   on-bash.sh background  PostToolUse, PostToolUseFailure -> session-guard.js
# A guard that could not run (no node, a file of the plugin missing, node crashed) refuses the command, but only while a gate of this
# project runs. With no gate there is nothing to guard, and a broken install must not cost the user every kill and git command.
# read by the shell that Claude Code starts; should that be zsh, a pattern without a file would end the hook without a word
[ -z "${ZSH_VERSION:-}" ] || emulate sh 2>/dev/null
# On Windows no gate starts yet (stopRefusal in lib/platform/windows.js), so the gate guards (kill, checkout) have nothing to protect:
# they end here, without node, and the start of a session says so (record-agent.js). The other guards run as elsewhere.
if [ -d /proc/registry/HKEY_LOCAL_MACHINE ] && [ -r "${CLAUDE_PLUGIN_ROOT}/hooks/windows.sh" ]; then . "${CLAUDE_PLUGIN_ROOT}/hooks/windows.sh"; case "$1" in kill|checkout) exit 0 ;; esac
else event=$(cat); fi
newline='
'
names_kill() { case "$1" in *kill*|*fuser*) return 0 ;; esac; return 1; }
names_move() { case "$1" in *checkout*|*switch*|*reset*|*merge*|*rebase*|*pull*) return 0 ;; esac; return 1; }
names_task() { case "$1" in *backlog*create*) return 0 ;; esac; return 1; }

# Everything from here to guard() is used only after a guard failed.

# Does a gate that runs now hold one of these locks (lib/gate-lock.js)? Its process must be alive and have the start time in the lock: the
# number of a gate that died may belong to another program by now. Without that proof (ps cannot tell) the answer is no.
gate_runs() {
  for lock in "$1/locks/$2"-*.lock; do
    [ -f "$lock" ] && [ ! -L "$lock" ] || continue
    { holder=$(head -c 4096 "$lock"); } 2>/dev/null
    case "$holder" in *'"pid":'[1-9]*) ;; *) continue ;; esac
    pid=${holder#*\"pid\":}; pid=${pid%%[!0-9]*}
    kill -0 "$pid" 2>/dev/null || continue
    start=$(ps -o lstart= -p "$pid" 2>/dev/null)
    start=${start#"${start%%[! ]*}"}; start=${start%"${start##*[! ]}"}
    [ -n "$start" ] || continue
    case "$holder" in *"\"procStart\":\"$start\""*) return 0 ;; esac
  done
  return 1
}

# A folder with .claude/monitor.json, its state folder found as in on-agent-tool.sh: what the guard's setting makes of a gate that runs there.
judge() {
  { config=$(head -c 65536 "$1/.claude/monitor.json"); } 2>/dev/null
  state=.monitor/state
  case "$config" in *'"stateDir"'*) state=${config#*\"stateDir\"}; state=${state#*\"}; state=${state%%\"*} ;; esac
  case "$state" in /*) ;; *) state="$1/$state" ;; esac
  mode=block
  case "$config" in *"\"$setting\""*) mode=${config#*\"$setting\"}; mode=${mode#*\"}; mode=${mode%%\"*} ;; esac
  case "$mode" in block|warn) ;; *) return 0 ;; esac
  gate_runs "$state" "$locks" || return 0
  if [ "$mode" = block ]; then verdict=block; elif [ -z "$verdict" ]; then verdict=warn; fi
}

# The project a folder belongs to, as findConfigFile in lib/config.js looks for it: a linked worktree stands for its main checkout.
look() {
  dir=$1; jumped=; jumps=0
  while [ -n "$dir" ]; do
    if [ -f "$dir/.git" ] && [ "$dir" != "$jumped" ]; then
      { main=$(head -c 4096 "$dir/.git"); } 2>/dev/null; main=${main%%$newline*}
      case "$main" in
        "gitdir: "*/.git/worktrees/*)
          main=${main#gitdir: }; main=${main%/.git/worktrees/*}
          case "$main" in /*) ;; *) main="$dir/$main" ;; esac
          jumped=$main; dir=$main; jumps=$((jumps + 1))
          # .git files that name each other would lead round for ever: nothing found
          [ "$jumps" -le 4 ] || return 1 ;;
      esac
    fi
    if [ -f "$dir/.claude/monitor.json" ]; then judge "$dir"; return 0; fi
    case "$dir" in */*) dir=${dir%/*} ;; *) dir= ;; esac
  done
  return 1
}

# The project of the session, and those it is or was bound to (lib/session-binding.js).
judge_all() {
  verdict=
  look "$CLAUDE_PROJECT_DIR" || look "$PWD"
  session=; case "$event" in *'"session_id":"'*) session=${event#*\"session_id\":\"}; session=${session%%\"*} ;; esac
  case "$session" in ''|*[!A-Za-z0-9_-]*) return 0 ;; esac
  binding="${AGENTDESK_HOME:-$HOME/.agentdesk}/sessions/$session.json"
  [ -f "$binding" ] || return 0
  while IFS= read -r bound; do
    case "$bound" in *'/.claude/monitor.json"'*) bound=${bound%/.claude/monitor.json\"*}; bound=${bound##*\"}; [ ! -f "$bound/.claude/monitor.json" ] || judge "$bound" ;; esac
  done < "$binding"
}

# guard <kill|checkout> <its node hook> <its setting> <the locks it looks at> <the test for its words>
guard() {
  { said=$(printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/$2" 2>&1 >&3); } 3>&1 2>/dev/null # not the shell's own "Killed"; what node says is in $said
  code=$?
  case "$code" in 0|2) ;; *)
    setting=$3; locks=$4; verdict=
    # the word must be in the call itself, not in the name of a folder
    ! "$5" "${event#*\"tool_input\"}" || judge_all
    if [ -n "$verdict" ]; then
      why="node ended with code $code"
      [ "$code" != 127 ] || why='node was not found'
      # cut before it is searched: dash takes seconds for a long text
      start=$(printf '%.4000s' "$said")
      case "$start" in *'Error: '*) start=${start#*Error: }; why="$why: $(printf '%.200s' "${start%%$newline*}")" ;; esac
      if [ "$verdict" = block ]; then
        printf '%s\n' "Refused by the AgentDesk $1 guard: it could not check this command ($why), and a gate of this project is running. Wait until the gate has ended, then run the command again. If this happens again, tell the user: the guard needs node on the PATH of Claude Code and a complete AgentDesk plugin (reinstall or update it)." >&2
        exit 2
      fi
      printf '%s' "{\"hookSpecificOutput\":{\"hookEventName\":\"PreToolUse\",\"additionalContext\":\"Warning from the AgentDesk $1 guard: it could not check this command (node ended with code $code), and a gate of this project is running. Do not stop the gate's processes or move the checkout it tests.\"}}"
      exit 0
    fi ;;
  esac
  [ -z "$said" ] || printf '%s\n' "$said" >&2
  exit "$code"
}

case "$1" in
  kill) ! names_kill "$event" || guard kill guard-kill.js killGuard id names_kill ;;
  checkout) ! names_move "$event" || guard checkout guard-checkout.js checkoutGuard dir names_move ;;
  # has nothing to do with a running gate, so without node it lets the command through (node's own exit code is never 2)
  branch) case "$event" in *git*) printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/guard-branch.js" ;; esac ;;
  # not a guard of a gate: when node cannot run it, the command goes on
  task) ! names_task "$event" || printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/guard-task.js" ;;
  # only warns, so like task it lets the command through when node cannot run it
  temp) case "$event" in *TMPDIR*|*/tmp*|*/var/folders/*) printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/guard-temp.js" ;; esac ;;
  # warns by default (TASK-532); when node cannot run, the command goes on: the shell cannot read the page's setting. In block mode the
  # node hook refuses a check that fails (fails closed) as long as node itself starts.
  # also a word that a backslash or a quote splits (pu\sh, pu"s"h: push to the shell); the guard reads them exactly
  push) case "$event" in *push*|*publish*|*'gh '*|*p[\\\"\']*u*s*h*|*pu[\\\"\']*s*h*|*pus[\\\"\']*h*) printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/guard-push.js" ;; esac ;;
  background)
    case "$event" in *run_in_background*|*'"backgroundTaskId":"'*) printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/session-guard.js"; exit 0 ;; esac
    # git stash is a reminder, and what the main session writes is counted on the role line (lib/role-line.js): the main session only,
    # a subagent's event has a real "agent_id" field
    case "$event" in *'"agent_id":"'*) ;; *git*stash*|*'>'*|*'tee '*|*'sed '*|*'cp '*|*'mv '*) printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/session-guard.js" ;; esac ;;
esac
