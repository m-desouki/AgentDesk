#!/bin/sh
# Claude Code hook (every tool call: "start" before it, "end" after it or when it failed): the sign of life of a subagent. It appends one
# short line, the tool's name and the agent's model, to the trail the recorder opened for that agent (lib/agent-beat.js). It runs for
# every call, so it starts no other program than cat (and head for a large event; on Windows neither), and node only when the recorder asked
# for it (.wake: the next event; .unsure: an event that holds a row key).
# A call of the coordinator session (no agent_id) adds one line to its own <state>/run/coordinator/<session>.now instead (TASK-702): its
# mark, the time, the call's id and the tool's name, and for Bash, Monitor, Agent and Task the first 1 KB of what it was given, as raw
# text (lib/coordinator-now.js masks it and names the step for the page's «Now» line; hooks/session-guard.js reduces it to that name at
# each prompt, Stop and session end). Only where hooks/session-guard.js made that file for the coordinator, and named it in the pointer
# <AgentDesk home>/coordinator/<session>: one test of a file for any other session. That costs `date` once (not in bash 5); nothing else.
#   on-agent-tool.sh start   PreToolUse
#   on-agent-tool.sh end     PostToolUse
#   on-agent-tool.sh fail    PostToolUseFailure
# For a Bash call on-bash.sh reads this file in a subshell of its own, the event on stdin, so a Bash call starts one shell per event.
LC_ALL=C
newline='
'
# a file that cannot be read or written costs one sign, not a line in the session; what node says still goes there
exec 3>&2 2>/dev/null
# what windows.sh has another answer for: paths, the start of a file, two names of one file, the home folder
root_of=/; home=$HOME
slashes() { value=$1; }
json_path() { value=$1; }
start_of() { value=$(head -c "$1" "$2"); }
same_file() { [ "$1" = "$2" ]; }
# head: what comes before the call's own input: nothing a tool was given or answered is looked at here. Of a large event only its start: a
# search in megabytes of text takes the shell seconds, and Claude Code puts these fields first
if [ -d /proc/registry/HKEY_LOCAL_MACHINE ] && [ -r "${CLAUDE_PLUGIN_ROOT}/hooks/windows.sh" ]; then . "${CLAUDE_PLUGIN_ROOT}/hooks/windows.sh"
else
  event=$(cat)
  head=$event
  [ ${#event} -le 65536 ] || head=$(printf '%s' "$event" | head -c 8192)
fi
whole=$head
head=${head%%\"tool_input\"*}
lead=
case "$head" in *'"agent_id":"'*) ;; *) lead=1 ;; esac

field() {
  value=
  case "$head" in *"\"$1\":\""*) value=${head#*\"$1\":\"}; value=${value%%\"*} ;; esac
}
field tool_name; tool=$value
field session_id; session=$value
case "$1" in start) mark=+ ;; fail) mark=f ;; *) mark=- ;; esac
if [ -z "$lead" ]; then
  field agent_id; id=$value
  case "$id" in ''|*[!A-Za-z0-9_-]*) exit 0 ;; esac
  field model; model=$value
fi

# the coordinator's line (TASK-702). The call's id is the event's last "tool_use_id": Claude Code writes it after the call's input and
# answer, where any quote of its own is escaped. Only searched in an event of up to 64 KB (dash takes seconds for megabytes). What the call
# was given, for the four tools whose input names the step: its first line (an event is one line of JSON; the rest of a large one is cut
# off already), at most 1 KB of it on the line
lead_line() {
  stamp=${EPOCHSECONDS:-}
  case "$stamp" in ''|*[!0-9]*) stamp=$(date +%s) ;; esac
  call=-
  if [ ${#event} -le 65536 ]; then case "$event" in *'"tool_use_id":"'*) call=${event##*\"tool_use_id\":\"}; call=${call%%\"*} ;; esac; fi
  case "$call" in ''|*[!A-Za-z0-9_-]*) call=- ;; esac
  input=
  case "$mark:$tool" in
    +:Bash|+:Monitor|+:Agent|+:Task) case "$whole" in *'"tool_input":'*) input=${whole#*\"tool_input\":}; input=${input%%$newline*} ;; esac ;;
  esac
  printf '%s %s %s %s %.1024s\n' "$mark" "$stamp" "$call" "$tool" "$input" >> "$1"
}
# node may not accept AGENTDESK_HOME (lib/session-binding.js homeOf) and then writes to the account's own folder: both are looked at.
# The pointer names the file; only a file of that name, there, and no link, gets the line
if [ -n "$lead" ]; then
  case "$session" in ''|*[!A-Za-z0-9_-]*) exit 0 ;; esac
  case "$tool" in ''|*[!A-Za-z0-9_.:-]*) exit 0 ;; esac
  for folder in ${AGENTDESK_HOME:+"$AGENTDESK_HOME/coordinator"} "$home/.agentdesk/coordinator"; do
    pointer="$folder/$session"
    [ -f "$pointer" ] && [ ! -L "$pointer" ] || continue
    now=
    IFS= read -r now < "$pointer"
    json_path "$now"; now=$value
    case "$now" in */run/coordinator/"$session.now") ;; *) continue ;; esac
    [ -f "$now" ] && [ ! -L "$now" ] || continue
    lead_line "$now"
    exit 0
  done
  exit 0
fi

# an agent with no trail while the existing work is not recorded (<state>/takeover.json, lib/takeover.js) ran before the monitor was set up:
# node records it. A marker seen on the way is only remembered: a trail may be in a folder looked at later (a bound monitor's). The marker is
# read with the shell alone
pending=
unrecorded() {
  [ "$mark" = + ] && [ -z "$pending" ] && [ -f "$1/takeover.json" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in *'"pending"'*) pending=1 ;; esac
    line=
  done < "$1/takeover.json"
}
# no trail anywhere: node, once, when a marker was seen (an event with no agent type is no agent's, as for hooks/record-agent.js)
finish() {
  field agent_type
  [ -z "$pending" ] || [ -z "$value" ] || printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/record-agent.js" seen 2>&3
  exit 0
}

# a state folder: when the trail is in it, the line is written and the hook is done
try() {
  trail="$1/run/agents/$id"
  # never through a link: the recorder makes none, so one that is there came with the repository
  [ ! -L "$trail.log" ] || return 0
  [ -f "$trail.log" ] || { unrecorded "$1"; return 0; }
  printf '%s %s %s\n' "$mark" "$tool" "$model" >> "$trail.log"
  if [ -f "$trail.wake" ]; then printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/record-agent.js" seen 2>&3
  elif [ "$mark" = + ] && [ -f "$trail.unsure" ]; then
    case "$event" in *'"row":"r-'*|*'--row r-'*|*'--row=r-'*|*'--row \"r-'*|*'--row=\"r-'*|*"--row 'r-"*|*"--row='r-"*) printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/record-agent.js" seen 2>&3 ;; esac
  fi
  exit 0
}

# a folder with .claude/monitor.json: its state folder is .monitor/state, or what "stateDir" says. The file is not parsed: the text after the
# first "stateDir" of its first 64 KB is taken, as init writes it. Whatever it says, only a line is added, and only to a trail that is there.
# As in node, "root" counts in a file named by AGENTDESK_CONFIG alone: a project's own file cannot move its root
project() {
  try "$1/.monitor/state"
  start_of 65536 "$1/.claude/monitor.json"; config=$value
  root=$1; state=.monitor/state
  case "$config" in *'"stateDir"'*) state=${config#*\"stateDir\"}; state=${state#*\"}; state=${state%%\"*}; json_path "$state"; state=$value ;; esac
  if same_file "$1/.claude/monitor.json" "${AGENTDESK_CONFIG:-$MONITOR_CONFIG}"; then
    case "$config" in *'"root"'*) root=${config#*\"root\"}; root=${root#*\"}; root=${root%%\"*}; json_path "$root"; root=$value ;; esac
  fi
  case "$state" in /*|$root_of*) try "$state" ;; *) try "$root/$state" ;; esac
}

# the project a folder belongs to, as findConfigFile in lib/config.js looks for it: a linked worktree stands for its main checkout
look() {
  slashes "$1"; dir=$value; jumped=; jumps=0
  while [ -n "$dir" ]; do
    if [ -f "$dir/.git" ] && [ "$dir" != "$jumped" ]; then
      start_of 4096 "$dir/.git"; slashes "${value%%$newline*}"; main=$value
      case "$main" in
        "gitdir: "*/.git/worktrees/*)
          main=${main#gitdir: }; main=${main%/.git/worktrees/*}
          case "$main" in /*|$root_of*) ;; *) main="$dir/$main" ;; esac
          jumped=$main; dir=$main; jumps=$((jumps + 1))
          # .git files that name each other would lead round for ever: nothing found
          [ "$jumps" -le 4 ] || return 0 ;;
      esac
    fi
    if [ -f "$dir/.claude/monitor.json" ]; then project "$dir"; return 0; fi
    case "$dir" in */*) dir=${dir%/*} ;; *) dir= ;; esac
  done
}

look "$CLAUDE_PROJECT_DIR"
[ "$PWD" = "$CLAUDE_PROJECT_DIR" ] || look "$PWD"

# a session bound to another project's monitor (lib/session-binding.js), now or when this agent started
case "$session" in ''|*[!A-Za-z0-9_-]*) finish ;; esac
binding="${AGENTDESK_HOME:-$home/.agentdesk}/sessions/$session.json"
if [ -f "$binding" ]; then
  while IFS= read -r bound; do
    json_path "$bound"; bound=$value
    case "$bound" in *'/.claude/monitor.json"'*) bound=${bound%/.claude/monitor.json\"*}; bound=${bound##*\"}; [ -f "$bound/.claude/monitor.json" ] && project "$bound" ;; esac
  done < "$binding"
fi
finish
