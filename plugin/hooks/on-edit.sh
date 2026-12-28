#!/bin/sh
# Claude Code hook (PreToolUse and PostToolUse of Edit, Write, NotebookEdit): a cheap filter in front of session-guard.js. Node starts
# only for an edit by the main session in a project that has a monitor; a subagent's edit, or any other project, ends here silently.
# PreToolUse refuses the main session's edit there (lib/coordinator-role.js), PostToolUse reminds it to dispatch.
# read by the shell that Claude Code starts; should that be zsh, a pattern without a file would end the hook without a word
[ -z "${ZSH_VERSION:-}" ] || emulate sh 2>/dev/null
home=$HOME
slashes() { value=$1; }
if [ -d /proc/registry/HKEY_LOCAL_MACHINE ] && [ -r "${CLAUDE_PLUGIN_ROOT}/hooks/windows.sh" ]; then . "${CLAUDE_PLUGIN_ROOT}/hooks/windows.sh"; else event=$(cat); fi
# only a real field matches: inside a file's text the quotes are escaped (\"agent_id\")
case "$event" in *'"agent_id":"'*) exit 0 ;; esac
# a session bound to another project's monitor (lib/session-binding.js): its folder need not have one
if [ -n "$CLAUDE_CODE_SESSION_ID" ] && [ -f "${AGENTDESK_HOME:-$home/.agentdesk}/sessions/$CLAUDE_CODE_SESSION_ID.json" ]; then
  printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/session-guard.js"
  exit 0
fi
# a .git FILE is a linked worktree: its config is in the main checkout, and node finds it
for start in "$CLAUDE_PROJECT_DIR" "$PWD"; do
  slashes "$start"; dir=$value
  while [ -n "$dir" ]; do
    if [ -f "$dir/.claude/monitor.json" ] || [ -f "$dir/.git" ]; then
      printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/session-guard.js"
      exit 0
    fi
    case "$dir" in */*) dir=${dir%/*} ;; *) dir= ;; esac
  done
done
exit 0
