#!/bin/sh
# Claude Code hook (Bash calls): a cheap filter in front of the node hooks. Every Bash call of the session comes through here, so node
# starts only when the event text holds a word the hook cares about; any other call ends at once, silently.
# How hooks.json starts its scripts (the same text is read by sh, dash, Git Bash and, on Windows without Git Bash, by PowerShell 5.1):
#   sh "<script>" <argument>; exit 0
#   exec node "<script>"; exit 0
# The command of a shell script ends with 0 whatever the script does: `sh <missing file>` ends with 2 in dash, and 2 refuses the call, so a
# script that is missing or cannot be read must not pass its code on. So a guard refuses with its JSON answer (permissionDecision), never
# with an exit code. A guard script with a syntax error lets the call go on. Windows PowerShell 5.1 has no `exec` and goes on to `exit 0`:
# where it finds no `sh` nothing runs, and where a sh.exe is on PATH the script runs and the command still ends with 0. Node ends with 1
# for a missing file: a notice, never a refusal.
# It lives in a file, not inline in hooks.json, because a hook command there may only name files under the plugin root.
#   on-bash.sh kill        PreToolUse   -> guard-kill.js
#   on-bash.sh checkout    PreToolUse   -> guard-checkout.js
#   on-bash.sh branch      PreToolUse   -> guard-branch.js
#   on-bash.sh task        PreToolUse   -> guard-task.js
#   on-bash.sh temp        PreToolUse   -> guard-temp.js
#   on-bash.sh push        PreToolUse   -> guard-push.js
#   on-bash.sh background  PostToolUse, PostToolUseFailure -> session-guard.js
# A guard that could not run (no node, a file of the plugin missing, node crashed):
#   kill, checkout  refuse the command, but only while a gate of this project runs. With no gate there is nothing to guard, and a broken
#                   install must not cost the user every kill and git command.
#   push            in a monitored project, refuses a publishing command when the push guard is set to block, else warns (nothing when off)
#   branch, task    in a monitored project, warn
#   temp, background  say nothing: they only remind and count
event=$(cat)
newline='
'
names_kill() { case "$1" in *kill*|*fuser*) return 0 ;; esac; return 1; }
names_move() { case "$1" in *checkout*|*switch*|*reset*|*merge*|*rebase*|*pull*) return 0 ;; esac; return 1; }
names_task() { case "$1" in *backlog*create*) return 0 ;; esac; return 1; }
names_git() { case "$1" in *git*) return 0 ;; esac; return 1; }
names_publish() { case "$1" in *git*push*|*npm*publish*|*yarn*publish*|*'gh '*pr*merge*|*'gh '*pr*create*|*'gh '*release*) return 0 ;; esac; return 1; }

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

# For check() below, per monitored folder. The push guard's setting is in ~/.agentdesk/settings, one file per project (lib/work-settings.js):
# read here as text, so without its hash. A folder whose name holds a quote or a backslash is not found, and gets the warning.
push_setting() {
  real=$(cd "$1" 2>/dev/null && pwd -P)
  found=warn
  for file in "$HOME/.agentdesk/settings"/*.json "${AGENTDESK_HOME:-$HOME/.agentdesk}/settings"/*.json; do
    [ -f "$file" ] && [ ! -L "$file" ] || continue
    { held=$(head -c 4096 "$file"); } 2>/dev/null
    case "$held" in *"\"project\": \"$real\","*) ;; *) continue ;; esac
    case "$held" in *'"pushGuard": "block"'*) found=block ;; *'"pushGuard": "off"'*) [ "$found" = block ] || found=off ;; esac
  done
  case "$found" in block) verdict=block ;; warn) [ -n "$verdict" ] || verdict=warn ;; esac
}
monitored() { verdict=warn; }
capped() { { config=$(head -c 65536 "$1/.claude/monitor.json"); } 2>/dev/null; case "$config" in *'"taskCap"'*) verdict=warn ;; esac; }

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
    if [ -f "$dir/.claude/monitor.json" ]; then "$each" "$dir"; return 0; fi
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
    case "$bound" in *'/.claude/monitor.json"'*) bound=${bound%/.claude/monitor.json\"*}; bound=${bound##*\"}; [ ! -f "$bound/.claude/monitor.json" ] || "$each" "$bound" ;; esac
  done < "$binding"
}

# guard <kill|checkout> <its node hook> <its setting> <the locks it looks at> <the test for its words>
guard() {
  { said=$(printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/$2" 2>&1 >&3); } 3>&1 2>/dev/null # not the shell's own "Killed"; what node says is in $said
  code=$?
  case "$code" in 0) ;; *)
    setting=$3; locks=$4; verdict=; each=judge
    # the word must be in the call itself, not in the name of a folder
    ! "$5" "${event#*\"tool_input\"}" || judge_all
    if [ -n "$verdict" ]; then
      why="node ended with code $code"
      [ "$code" != 127 ] || why='node was not found'
      # cut before it is searched: dash takes seconds for a long text
      start=$(printf '%.4000s' "$said")
      case "$start" in *'Error: '*) start=${start#*Error: }; why="$why: $(printf '%.200s' "${start%%$newline*}")" ;; esac
      if [ "$verdict" = block ]; then
        # what node said goes into JSON: without quotes, backslashes and control characters (in the shell: no program more to need)
        rest=$why; why=
        while [ -n "$rest" ]; do
          char=${rest%"${rest#?}"}; rest=${rest#?}
          case "$char" in '"'|\\) char= ;; [[:cntrl:]]) char=' ' ;; esac
          why=$why$char
        done
        printf '%s' "{\"hookSpecificOutput\":{\"hookEventName\":\"PreToolUse\",\"permissionDecision\":\"deny\",\"permissionDecisionReason\":\"Refused by the AgentDesk $1 guard: it could not check this command ($why), and a gate of this project is running. Wait until the gate has ended, then run the command again. If this happens again, tell the user: the guard needs node on the PATH of Claude Code and a complete AgentDesk plugin (reinstall or update it).\"}}"
        exit 0
      fi
      printf '%s' "{\"hookSpecificOutput\":{\"hookEventName\":\"PreToolUse\",\"additionalContext\":\"Warning from the AgentDesk $1 guard: it could not check this command (node ended with code $code), and a gate of this project is running. Do not stop the gate's processes or move the checkout it tests.\"}}"
      exit 0
    fi ;;
  esac
  [ -z "$said" ] || printf '%s\n' "$said" >&2
  exit "$code"
}

# check <branch|task|push> <its node hook> <the test for its words> <what a monitored folder makes of a failure>
check() {
  { said=$(printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/$2" 2>&1 >&3); } 3>&1 2>/dev/null
  code=$?
  verdict=
  if [ "$code" != 0 ] && "$3" "${event#*\"tool_input\"}"; then each=$4; judge_all; fi
  what="it could not check this command (node ended with code $code)"
  fix='the guard needs node on the PATH of Claude Code and a complete AgentDesk plugin (reinstall or update it)'
  case "$verdict" in
    block) printf '%s' "{\"hookSpecificOutput\":{\"hookEventName\":\"PreToolUse\",\"permissionDecision\":\"deny\",\"permissionDecisionReason\":\"Refused by the AgentDesk $1 guard: $what, and it is set to block. Tell the user: $fix.\"}}"; exit 0 ;;
    warn) printf '%s' "{\"hookSpecificOutput\":{\"hookEventName\":\"PreToolUse\",\"additionalContext\":\"Warning from the AgentDesk $1 guard: $what, so it was not checked and nothing was refused. Tell the user: $fix.\"}}"; exit 0 ;;
  esac
  [ -z "$said" ] || printf '%s\n' "$said" >&2
  exit "$code"
}

case "$1" in
  kill) ! names_kill "$event" || guard kill guard-kill.js killGuard id names_kill ;;
  checkout) ! names_move "$event" || guard checkout guard-checkout.js checkoutGuard dir names_move ;;
  # none of these three is a guard of a gate: check() says what becomes of one that node cannot run
  branch) ! names_git "$event" || check branch guard-branch.js names_git monitored ;;
  task) ! names_task "$event" || check task guard-task.js names_task capped ;;
  # only warns, so it lets the command through without a word when node cannot run it
  temp) case "$event" in *TMPDIR*|*/tmp*|*/var/folders/*) printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/guard-temp.js" ;; esac ;;
  # warns by default (TASK-532); the node hook itself refuses a check that fails in block mode, check() one that node cannot run
  push) case "$event" in *push*|*publish*|*'gh '*) check push guard-push.js names_publish push_setting ;; esac ;;
  background)
    case "$event" in *run_in_background*|*'"backgroundTaskId":"'*) printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/session-guard.js"; exit 0 ;; esac
    # git stash is a reminder, and what the main session writes is counted on the role line (lib/role-line.js): the main session only,
    # a subagent's event has a real "agent_id" field
    case "$event" in *'"agent_id":"'*) ;; *git*stash*|*'>'*|*'tee '*|*'sed '*|*'cp '*|*'mv '*) printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/session-guard.js" ;; esac ;;
esac
