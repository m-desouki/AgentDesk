#!/bin/sh
# Claude Code hook (PreToolUse and PostToolUse of Edit, Write, NotebookEdit): a cheap filter in front of session-guard.js. Node starts
# only for an edit by the main session in a project that has a monitor; a subagent's edit, or any other project, ends here silently.
# PreToolUse refuses the main session's edit there (lib/coordinator-role.js), PostToolUse reminds it to dispatch. When node cannot run
# the check before an edit in a monitored project (no node, a file of the plugin missing), the edit goes on with a warning.
# windows.sh: Git Bash on Windows, where a path may be C:\x and the account's folder is not always $HOME
home=$HOME
slashes() { value=$1; }
if [ -d /proc/registry/HKEY_LOCAL_MACHINE ] && [ -r "${CLAUDE_PLUGIN_ROOT}/hooks/windows.sh" ]; then . "${CLAUDE_PLUGIN_ROOT}/hooks/windows.sh"; else event=$(cat); fi
# only a real field matches: inside a file's text the quotes are escaped (\"agent_id\")
case "$event" in *'"agent_id":"'*) exit 0 ;; esac
# is there a monitor in this folder, or in the main checkout of this linked worktree, or does the session's binding name one?
monitored() {
  [ ! -f "$1/.claude/monitor.json" ] || return 0
  [ -f "$1/.git" ] || return 1
  { main=$(head -c 4096 "$1/.git"); } 2>/dev/null
  main=${main#gitdir: }; main=${main%%/.git/worktrees/*}
  case "$main" in /*) ;; *) main="$1/$main" ;; esac
  [ -f "$main/.claude/monitor.json" ]
}
# run_guard <the monitored folder, or "" for a bound session>
run_guard() {
  printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/session-guard.js"
  code=$?
  [ "$code" != 0 ] || exit 0
  case "$event" in *'"hook_event_name":"PreToolUse"'*) ;; *) exit 0 ;; esac
  if [ -n "$1" ]; then
    monitored "$1" || exit 0
    { config=$(head -c 65536 "$1/.claude/monitor.json"); } 2>/dev/null
    case "$config" in *'"editGuard"'*) rest=${config#*\"editGuard\"}; case "${rest%%[,\}]*}" in *false*) exit 0 ;; esac ;; esac
  fi
  printf '%s' "{\"hookSpecificOutput\":{\"hookEventName\":\"PreToolUse\",\"additionalContext\":\"Warning from the AgentDesk edit guard: it could not check this edit (node ended with code $code), so it was not refused. The coordinator session leaves project edits to an agent. Tell the user: the guard needs node on the PATH of Claude Code and a complete AgentDesk plugin (reinstall or update it).\"}}"
  exit 0
}
# a session bound to another project's monitor (lib/session-binding.js): its folder need not have one
if [ -n "$CLAUDE_CODE_SESSION_ID" ] && [ -f "${AGENTDESK_HOME:-$home/.agentdesk}/sessions/$CLAUDE_CODE_SESSION_ID.json" ]; then
  run_guard ''
fi
# a .git FILE is a linked worktree: its config is in the main checkout, and node finds it
for start in "$CLAUDE_PROJECT_DIR" "$PWD"; do
  slashes "$start"; dir=$value
  while [ -n "$dir" ]; do
    if [ -f "$dir/.claude/monitor.json" ] || [ -f "$dir/.git" ]; then
      run_guard "$dir"
    fi
    case "$dir" in */*) dir=${dir%/*} ;; *) dir= ;; esac
  done
done
exit 0
