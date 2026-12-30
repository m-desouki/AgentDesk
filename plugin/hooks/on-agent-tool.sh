#!/bin/sh
# Claude Code hook (every tool call: "start" before it, "end" after it or when it failed): the sign of life of a subagent. It appends one
# short line, the tool's name and the agent's model, to the trail the recorder opened for that agent (lib/agent-beat.js). It runs for
# every call, so it starts no other program than cat (and head for a large event): a call of the main session ends at the first test, and node starts only when the
# recorder asked for it (.wake: the next event; .unsure: an event that holds a row key).
#   on-agent-tool.sh start   PreToolUse
#   on-agent-tool.sh end     PostToolUse
#   on-agent-tool.sh fail    PostToolUseFailure
# For a Bash call on-bash.sh reads this file in a subshell of its own, the event on stdin, so a Bash call starts one shell per event.
LC_ALL=C
newline='
'
# a file that cannot be read or written costs one sign, not a line in the session; what node says still goes there
exec 3>&2 2>/dev/null
event=$(cat)
# what comes before the call's own input: nothing a tool was given or answered is looked at here. Of a large event only its start: a search
# in megabytes of text takes the shell seconds, and Claude Code puts these fields first
head=$event
[ ${#event} -le 65536 ] || head=$(printf '%s' "$event" | head -c 8192)
head=${head%%\"tool_input\"*}
case "$head" in *'"agent_id":"'*) ;; *) exit 0 ;; esac

field() {
  value=
  case "$head" in *"\"$1\":\""*) value=${head#*\"$1\":\"}; value=${value%%\"*} ;; esac
}
field agent_id; id=$value
case "$id" in ''|*[!A-Za-z0-9_-]*) exit 0 ;; esac
field tool_name; tool=$value
field model; model=$value
field session_id; session=$value
case "$1" in start) mark=+ ;; fail) mark=f ;; *) mark=- ;; esac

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
  config=$(head -c 65536 "$1/.claude/monitor.json")
  root=$1; state=.monitor/state
  case "$config" in *'"stateDir"'*) state=${config#*\"stateDir\"}; state=${state#*\"}; state=${state%%\"*} ;; esac
  if [ "$1/.claude/monitor.json" = "${AGENTDESK_CONFIG:-$MONITOR_CONFIG}" ]; then
    case "$config" in *'"root"'*) root=${config#*\"root\"}; root=${root#*\"}; root=${root%%\"*} ;; esac
  fi
  case "$state" in /*) try "$state" ;; *) try "$root/$state" ;; esac
}

# the project a folder belongs to, as findConfigFile in lib/config.js looks for it: a linked worktree stands for its main checkout
look() {
  dir=$1; jumped=; jumps=0
  while [ -n "$dir" ]; do
    if [ -f "$dir/.git" ] && [ "$dir" != "$jumped" ]; then
      main=$(head -c 4096 "$dir/.git"); main=${main%%$newline*}
      case "$main" in
        "gitdir: "*/.git/worktrees/*)
          main=${main#gitdir: }; main=${main%/.git/worktrees/*}
          case "$main" in /*) ;; *) main="$dir/$main" ;; esac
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
binding="${AGENTDESK_HOME:-$HOME/.agentdesk}/sessions/$session.json"
if [ -f "$binding" ]; then
  while IFS= read -r bound; do
    case "$bound" in *'/.claude/monitor.json"'*) bound=${bound%/.claude/monitor.json\"*}; bound=${bound##*\"}; [ -f "$bound/.claude/monitor.json" ] && project "$bound" ;; esac
  done < "$binding"
fi
finish
