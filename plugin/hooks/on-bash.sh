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
# hooks.json starts one shell per event of a Bash call (TASK-86.7): on Windows each hook command is a Git Bash process, and maybe a console
# window, so the agent's sign of life and the six checks share it. on-agent-tool.sh has every other tool (matcher "^(?!Bash$).*").
#   on-bash.sh pre         PreToolUse          -> kill, checkout, branch, task, temp, push in this order, then on-agent-tool.sh start
#   on-bash.sh post        PostToolUse         -> on-agent-tool.sh end, then background
#   on-bash.sh failed      PostToolUseFailure  -> on-agent-tool.sh fail, then background
# One check alone, as each was its own hook before (the tests use them):
#   on-bash.sh kill        -> guard-kill.js
#   on-bash.sh checkout    -> guard-checkout.js
#   on-bash.sh branch      -> guard-branch.js
#   on-bash.sh task        -> guard-task.js
#   on-bash.sh temp        -> guard-temp.js
#   on-bash.sh push        -> guard-push.js
#   on-bash.sh background  -> session-guard.js
# In "pre" the first refusal ends it (an answer that denies, or exit code 2): its answer, its stderr and its code are the hook's, and the
# checks after it do not run. Answers that only add context become one answer, as Claude Code joins those of several hooks.
# A guard that could not run (no node, a file of the plugin missing, node crashed):
#   kill, checkout  refuse the command, but only while a gate of this project runs. With no gate there is nothing to guard, and a broken
#                   install must not cost the user every kill and git command.
#   push            in a monitored project, refuses a publishing command when the push guard is set to block, else warns (nothing when off)
#   branch, task    in a monitored project, warn
#   temp, background  say nothing: they only remind and count
# On Windows (windows.sh: Git Bash) no gate starts yet (stopRefusal in lib/platform/windows.js), so the gate guards (kill, checkout) have
# nothing to protect: they end here, without node. The other checks run as elsewhere.
windows=
if [ -d /proc/registry/HKEY_LOCAL_MACHINE ] && [ -r "${CLAUDE_PLUGIN_ROOT}/hooks/windows.sh" ]; then . "${CLAUDE_PLUGIN_ROOT}/hooks/windows.sh"; windows=1; else event=$(cat); fi
newline='
'
names_kill() { case "$1" in *kill*|*fuser*) return 0 ;; esac; return 1; }
# the git commands lib/checkout-guard.js knows (decision-401); `am` only as a word, it is in too many others
names_move() { case "$1" in *checkout*|*switch*|*reset*|*merge*|*rebase*|*pull*|*stash*|*restore*|*cherry-pick*|*revert*|*commit*|*bisect*|*apply*|*clean*|*read-tree*|*' am '*|*' am'|*' am"'*|*' am\'*) return 0 ;; esac; return 1; }
names_task() { case "$1" in *backlog*create*|*backlog*draft*promote*) return 0 ;; esac; return 1; }
names_git() { case "$1" in *git*) return 0 ;; esac; return 1; }
# gh with a tab arrives as gh\t in the event's JSON; `npm pu`, `npm pub` … publish too (TASK-642)
names_publish() { case "$1" in *git*push*|*npm*publish*|*npm*' pu'*|*yarn*publish*|*'gh '*pr*merge*|*'gh '*pr*create*|*'gh '*release*|*'gh '*api*|*'gh '*repo*create*|*'gh\t'*) return 0 ;; esac; return 1; }

# Everything from here to guard() is used only after a guard failed.

# Does a gate that runs now hold one of these locks (lib/gate-lock.js)? Its process must be alive and have the start time in the lock: the
# number of a gate that died may belong to another program by now. Without that proof (ps cannot tell) the answer is no.
# The lock holds the start time read in C and UTC (lib/platform startOf), so it is read so here too, in any session language and zone. A lock
# of an older version holds it as its gate read it: most likely as this session reads it, so that is tried as well.
lstart_of() {
  if [ "$2" = own ]; then found=$(ps -o lstart= -p "$1" 2>/dev/null); else found=$(LC_ALL=C TZ=UTC0 ps -o lstart= -p "$1" 2>/dev/null); fi
  found=${found#"${found%%[! ]*}"}; found=${found%"${found##*[! ]}"}
}
gate_runs() {
  for lock in "$1/locks/$2"-*.lock; do
    [ -f "$lock" ] && [ ! -L "$lock" ] || continue
    { holder=$(head -c 4096 "$lock"); } 2>/dev/null
    case "$holder" in *'"pid":'[1-9]*) ;; *) continue ;; esac
    pid=${holder#*\"pid\":}; pid=${pid%%[!0-9]*}
    kill -0 "$pid" 2>/dev/null || continue
    for way in c own; do
      lstart_of "$pid" "$way"
      [ -n "$found" ] || continue
      case "$holder" in *"\"procStart\":\"$found\""*) return 0 ;; esac
    done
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

# wants <check>: does the event hold a word the check cares about? Any other call ends at once, silently, with no node
wants() {
  case "$1" in
    kill) [ -z "$windows" ] && names_kill "$event" ;;
    checkout) [ -z "$windows" ] && names_move "$event" ;;
    branch) names_git "$event" ;;
    task) names_task "$event" ;;
    temp) case "$event" in *TMPDIR*|*/tmp*|*/var/folders/*) return 0 ;; esac; return 1 ;;
    # also a word that a backslash or a quote splits (pu\sh, pu"s"h: push to the shell); the guard reads them exactly
    push) case "$event" in *push*|*publish*|*'gh '*|*'gh\t'*|*npm*|*p[\\\"\']*u*s*h*|*pu[\\\"\']*s*h*|*pus[\\\"\']*h*) return 0 ;; esac; return 1 ;;
    *) return 1 ;;
  esac
}
# run <check>, once wants said yes. guard() and check() end the shell: in "pre" each runs in its own subshell
run() {
  case "$1" in
    kill) guard kill guard-kill.js killGuard id names_kill ;;
    checkout) guard checkout guard-checkout.js checkoutGuard dir names_move ;;
    # none of these three is a guard of a gate: check() says what becomes of one that node cannot run
    branch) check branch guard-branch.js names_git monitored ;;
    task) check task guard-task.js names_task capped ;;
    # only warns, so it lets the command through without a word when node cannot run it
    temp) printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/guard-temp.js" ;;
    # warns by default (TASK-532); the node hook itself refuses a check that fails in block mode, check() one that node cannot run
    push) check push guard-push.js names_publish push_setting ;;
  esac
}

# beat <start|end|fail>: the agent's sign of life, as on-agent-tool.sh writes it for every other tool. It runs in a subshell of this shell,
# with the event on its stdin: its exits, its LC_ALL and its stderr stay there. Its stdout is dropped: a word printed there would stand in
# front of a check's JSON, and a deny that is no JSON lets the call run. A call of the main session starts nothing, unless it is the
# coordinator's and hooks/session-guard.js left the pointer to its «Now» file (<AgentDesk home>/coordinator/<session>, TASK-702)
beat() {
  case "$event" in
    *'"agent_id":"'*) ;;
    *'"session_id":"'*)
      lead=${event#*\"session_id\":\"}; lead=${lead%%\"*}
      case "$lead" in ''|*[!A-Za-z0-9_-]*) return 0 ;; esac
      [ -f "${home:-$HOME}/.agentdesk/coordinator/$lead" ] || { [ -n "$AGENTDESK_HOME" ] && [ -f "$AGENTDESK_HOME/coordinator/$lead" ]; } || return 0 ;;
    *) return 0 ;;
  esac
  [ -r "${CLAUDE_PLUGIN_ROOT}/hooks/on-agent-tool.sh" ] || return 0
  ( set -- "$1"; . "${CLAUDE_PLUGIN_ROOT}/hooks/on-agent-tool.sh" ) >/dev/null <<EOF
$event
EOF
}

# context_of <answer>: the text of an answer that only adds context, as it stands in its JSON; any other text is made a JSON string here
context_of() {
  inner=$1
  case "$inner" in '{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"'*'"}}')
    inner=${inner#'{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"'}; inner=${inner%'"}}'}; return 0 ;;
  esac
  rest=$(printf '%.4000s' "$inner"); inner=
  while [ -n "$rest" ]; do
    char=${rest%"${rest#?}"}; rest=${rest#?}
    case "$char" in '"'|\\) char="\\$char" ;; [[:cntrl:]]) char=' ' ;; esac
    inner=$inner$char
  done
}
# add <answer>: the first answer as it is; a second one joins it into one answer
answer=
add() {
  if [ -z "$answer" ]; then answer=$1; return 0; fi
  context_of "$answer"; first=$inner
  context_of "$1"
  answer="{\"hookSpecificOutput\":{\"hookEventName\":\"PreToolUse\",\"additionalContext\":\"$first\\n\\n$inner\"}}"
}

# in "pre" the sign of life comes after the checks: a slow one cannot hold them up or use their time
case "$1" in post) beat end ;; failed) beat fail ;; esac

case "$1" in
  kill|checkout|branch|task|temp|push) ! wants "$1" || run "$1" ;;
  pre)
    ended=0; refused=
    for one in kill checkout branch task temp push; do
      wants "$one" || continue
      said=$(run "$one"); code=$?
      case "$code:$said" in 2:*|*'"permissionDecision":"deny"'*) refused=1; break ;; esac
      [ "$ended" != 0 ] || ended=$code
      [ -z "$said" ] || add "$said"
    done
    beat start
    if [ -n "$refused" ]; then [ -z "$said" ] || printf '%s' "$said"; exit "$code"; fi
    [ -z "$answer" ] || printf '%s' "$answer"
    exit "$ended" ;;
  post|failed|background)
    case "$event" in *run_in_background*|*'"backgroundTaskId":"'*) printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/session-guard.js"; exit 0 ;; esac
    # git stash is a reminder, and what the main session writes is counted on the role line (lib/role-line.js): the main session only,
    # a subagent's event has a real "agent_id" field
    case "$event" in *'"agent_id":"'*) ;; *git*stash*|*'>'*|*'tee '*|*'sed '*|*'cp '*|*'mv '*) printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/session-guard.js" ;; esac ;;
esac
