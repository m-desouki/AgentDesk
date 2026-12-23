#!/bin/sh
# Called by record-tokens.mjs with token counts on stdin: a cheap filter in front of record-tokens.js. Node starts only in a project that
# has a monitor; in any other one the counts end here and are kept nowhere. Tokens count for the folder the session is open in, also when
# the session is bound to another project's monitor.
event=$(cat)
# a .git FILE is a linked worktree: its config is in the main checkout, and node finds it
for start in "$CLAUDE_PROJECT_DIR" "$PWD"; do
  dir=$start
  while [ -n "$dir" ]; do
    if [ -f "$dir/.claude/monitor.json" ] || [ -f "$dir/.git" ]; then
      printf '%s' "$event" | node "${CLAUDE_PLUGIN_ROOT}/hooks/record-tokens.js"
      exit
    fi
    case "$dir" in */*) dir=${dir%/*} ;; *) dir= ;; esac
  done
done
exit 0
