#!/bin/sh
# Claude Code hook (Bash calls): a cheap filter in front of the node hooks. Every Bash call of the session comes through here, so node
# starts only when the event text holds a word the hook cares about; any other call ends at once, silently.
# It lives in a file, not inline in hooks.json, because a hook command there may only name files under the plugin root.
#   on-bash.sh kill        PreToolUse   -> guard-kill.js
#   on-bash.sh checkout    PreToolUse   -> guard-checkout.js
#   on-bash.sh background  PostToolUse  -> session-guard.js
event=$(cat)
case "$1" in
  kill)
    case "$event" in *kill*|*fuser*) printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/guard-kill.js" ;; esac ;;
  checkout)
    case "$event" in *checkout*|*switch*|*reset*|*merge*|*rebase*|*pull*) printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/guard-checkout.js" ;; esac ;;
  background)
    case "$event" in *run_in_background*|*'"backgroundTaskId":"'*) printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/session-guard.js"; exit 0 ;; esac
    # git stash is a reminder for the main session only: a subagent's event has a real "agent_id" field
    case "$event" in *'"agent_id":"'*) ;; *git*stash*) printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/session-guard.js" ;; esac ;;
esac
