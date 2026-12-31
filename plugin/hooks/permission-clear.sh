#!/bin/sh
# Claude Code hook (PostToolBatch, "async": true): every call of a batch has been answered or refused, so this asker waits for no
# permission any more (lib/permission-wait.js wrote what is removed here). It runs after every batch of tool calls: a shell, dd and
# cat, no node, and it prints nothing.
LC_ALL=C
exec 2>/dev/null
# node may not accept AGENTDESK_HOME (lib/session-binding.js homeOf) and then writes to the account's own folder: both are looked at
own="$HOME/.agentdesk/permission"
named=${AGENTDESK_HOME:+$AGENTDESK_HOME/permission}
# The payload holds every answer of the batch and can be megabytes: it is read only as far as needed, and always to its end, so that
# Claude Code can finish writing it. No folder: nobody ever waited.
[ -d "$own" ] || [ -d "$named" ] || { cat >/dev/null; exit 0; }
# The ids stand before "tool_calls" (session_id, ..., agent_id, agent_type, ..., hook_event_name, tool_calls: seen with Claude Code
# 2.1.358), so the start of the payload is enough. dd and not head: head takes more off a pipe than it gives, and the rest is searched.
head=$(dd bs=1024 count=8)
start=$head
# looked for first: cutting at a word that is not there costs the shell time that grows with the square of the length
case "$head" in *'"tool_calls"'*) head=${head%%\"tool_calls\"*} ;; esac
field() {
  value=
  case "$head" in *"\"$1\":\""*) value=${head#*\"$1\":\"}; value=${value%%\"*} ;; esac
}
field session_id; session=$value
field agent_id; agent=$value
# Should a later version put agent_id behind the calls, a subagent's batch would look like the main session's. So while a main session
# waits, the whole payload is searched (streamed, the start in front of the rest): a batch with both of a subagent's fields ends the
# hook. One of them alone can be a tool's own parameter.
if [ -z "$agent" ]; then
  main=
  for one in "$own"/*.main "$named"/*.main; do [ ! -f "$one" ] || main=1; done
  if [ -n "$main" ]; then
    found=$({ printf '%s' "$start"; cat; } | grep -oF -e '"agent_id":"' -e '"agent_type":"')
    case "$found" in *agent_id*) case "$found" in *agent_type*) exit 0 ;; esac ;; esac
  fi
  agent=main
fi
cat >/dev/null
case "$session" in ''|*[!A-Za-z0-9_-]*) exit 0 ;; esac
case "$agent" in *[!A-Za-z0-9_-]*) exit 0 ;; esac
for folder in "$named" "$own"; do
  pointer="$folder/$session.$agent"
  [ -n "$folder" ] && [ -f "$pointer" ] && [ ! -L "$pointer" ] || continue
  marker=
  IFS= read -r marker < "$pointer"
  case "$marker" in */run/permission/"$session.$agent") rm -f -- "$marker" ;; esac
  rm -f -- "$pointer"
done
exit 0
