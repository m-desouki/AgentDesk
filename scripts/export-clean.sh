#!/usr/bin/env bash
# Makes a fresh copy of the current tree with a single commit and a neutral author, ready to publish.
# This repository's own history is left alone; the copy has none of it.
#
#   scripts/export-clean.sh [target-folder] [ref]
#
#   target-folder   default: ../agentdesk-public (beside this repository). Must not exist yet.
#   ref             default: HEAD. Only files tracked at that commit are copied (nothing untracked or ignored).
#
# After the copy it searches the result for things that must not be published and fails if it finds any:
#   - home-folder paths and e-mail addresses (built in; the manifests' contact address is allowed in its own places);
#   - every line of a deny list, if there is one: .export-deny in the repository root (git-ignored), or the file named by
#     EXPORT_DENY_FILE. One extended regular expression per line, matched without regard to case; # at the start or after a space starts a comment.
#     A line grep cannot read as a pattern fails the export. Binary files (pictures) are not searched, but their names are.
#   Each check also searches every tracked file and folder name and the target of every tracked symbolic link: a word that is only in a
#   name (mockups/<project>/1.png) or in where a link points (/Users/<name>/…) is published all the same.
#     Put project names, host names, people's names and ports there. The list itself is never copied.
#   - what the owner typed on the monitor, in every file (scripts/owner-text-check.js --all; skipped where there is no monitor
#     state). It fails the export like the others: what is published cannot be taken back.
#     A file that must hold such a text (a button's wording) is named with its request id in .owner-text-allow; see that script.
# It creates no remote and pushes nothing.
set -euo pipefail

repo="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
target="${1:-$repo/../agentdesk-public}"
ref="${2:-HEAD}"
deny_file="${EXPORT_DENY_FILE:-$repo/.export-deny}"
# a worktree has no ignored files of its own: fall back to the main checkout's list
if [ ! -f "$deny_file" ]; then
  main_checkout="$(dirname "$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)")"
  [ -f "$main_checkout/.export-deny" ] && deny_file="$main_checkout/.export-deny"
fi

if [ -e "$target" ]; then echo "export-clean: $target already exists; remove it or name another folder" >&2; exit 1; fi
mkdir -p "$target"
target="$(cd "$target" && pwd)"

git -C "$repo" archive --format=tar "$ref" | tar -x -C "$target"
version="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$target/package.json" | head -1)"

export GIT_AUTHOR_NAME="AgentDesk contributors" GIT_AUTHOR_EMAIL="noreply@agentdesk.invalid"
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
git -C "$target" init -q -b main
git -C "$target" add -A
git -C "$target" -c commit.gpgsign=false commit -q -m "AgentDesk ${version:-0.0.0}"

# ---- the check ----
found=0
# every tracked path of the copy, then the target of every tracked symbolic link, one per line
names="$(git -C "$target" -c core.quotepath=off ls-files
  git -C "$target" -c core.quotepath=off ls-files -s | awk -F '\t' '$1 ~ /^120000 / { print $2 }' | while IFS= read -r link; do readlink "$target/$link" || true; done)"
report_names() { # report_names <what> <pattern> [allowed matches] [where in the deny list]
  local named status=0 keep
  named="$(printf '%s\n' "$names" | grep -iE -e "$2")" || status=$?
  if [ "$status" -ge 2 ]; then found=1; echo "export-clean: could not search the names for $1${4:+ ($4)}: grep ended with $status" >&2; return 0; fi
  if [ -n "${3:-}" ] && [ -n "$named" ]; then
    # as for the lines: a name stays when one of its matches is not an allowed one
    keep="$({ printf '%s\n' "$named" | grep -noiE -e "$2" || true; } | { grep -viE -e "^[0-9]+:[^:]*($3)" || true; } | cut -d: -f1 | sort -un)"
    named="$(printf '%s\n' "$named" | KEEP="$keep" awk 'BEGIN { n = split(ENVIRON["KEEP"], k, "\n"); for (i = 1; i <= n; i++) if (k[i] != "") kept[k[i]] = 1 } (NR in kept)')"
  fi
  if [ -n "$named" ]; then found=1; echo "export-clean: found $1 in a file name or link target:" >&2; printf '%s\n' "$named" | sed 's|^|  |' | cut -c1-220 | head -40 >&2; fi
}
report() { # report <what> <pattern> [allowed matches] [where in the deny list] [allowed file:line:match]
  report_names "$1" "$2" "${3:-}" "${4:-}"
  local hits status=0 keep
  # grep: 1 is "no match", 2 or more is "could not look", which must never read as clean
  hits="$(grep -rnIiE --exclude-dir=.git -e "$2" "$target")" || status=$?
  if [ "$status" -ge 2 ]; then found=1; echo "export-clean: could not search for $1${4:+ ($4)}: grep ended with $status" >&2; return 0; fi
  if [ -n "${3:-}" ] && [ -n "$hits" ]; then
    # each match is judged by itself: an allowed one does not hide another on the same line. A line is shown when one of its matches stays.
    keep="$({ grep -rnoIiE --exclude-dir=.git -e "$2" "$target" || true; } | { grep -viE -e ":[0-9]+:[^:]*($3)" || true; } | { grep -viE -e "${5:-^$}" || true; } | sed -E 's/^(.*:[0-9]+):[^:]*$/\1/' | sort -u)"
    hits="$(printf '%s\n' "$hits" | KEEP="$keep" awk 'BEGIN { n = split(ENVIRON["KEEP"], k, "\n"); for (i = 1; i <= n; i++) if (k[i] != "") kept[k[i]] = 1 }
      match($0, /:[0-9]+:/) && (substr($0, 1, RSTART + RLENGTH - 2) in kept)')"
  fi
  if [ -n "$hits" ]; then found=1; echo "export-clean: found $1:" >&2; printf '%s\n' "$hits" | sed "s|^$target/|  |" | cut -c1-220 | head -40 >&2; fi
}
# test files use made-up paths under /Users/dev, /Users/x and /home/dev
report "a home-folder path" '(/Users/|/home/)[A-Za-z0-9._-]+' '(/Users/|/home/)(dev|x|me|you|name)([/ :"'"'"'`]|$)|/Users/\.\.\.|/home/\.\.\.'
# the one real address is the author's contact, and only in the places meant for it
contact="$(sed -n 's/.*"email": *"\([^"]*\)".*/\1/p' "$target/plugin/.claude-plugin/plugin.json" | head -1 | sed 's/[.]/[.]/g')"
contact_files='/(\.claude-plugin/marketplace\.json|plugin/\.claude-plugin/plugin\.json|plugin/README\.md)'
report "an e-mail address" '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}' '@([a-z0-9.-]+\.)?(example|invalid|local)\b|@example\.|noreply@|\.invalid' "" "${contact:+$contact_files:[0-9]+:$contact\$}"
if [ -f "$deny_file" ]; then
  number=0
  while IFS= read -r line || [ -n "$line" ]; do
    number=$((number + 1))
    # a comment starts the line or follows a space: "C#" stays part of a pattern
    line="$(printf '%s' "$line" | sed -E 's/(^|[[:space:]])#.*//; s/[[:space:]]*$//')"
    [ -z "$line" ] && continue
    report "a deny-list match" "$line" "" "deny list line $number"
  done < "$deny_file"
  echo "export-clean: deny list checked ($(grep -cvE '^[[:space:]]*(#|$)' "$deny_file") patterns)"
else
  echo "export-clean: no deny list ($deny_file); only the built-in checks ran"
fi
node "$repo/scripts/owner-text-check.js" "$target" --all || found=1
authors="$(git -C "$target" log --format='%an <%ae> / %cn <%ce>' | sort -u)"
echo "export-clean: $(git -C "$target" rev-list --count HEAD) commit, $(git -C "$target" ls-files | wc -l | tr -d ' ') files, author: $authors"
if [ "$found" -ne 0 ]; then echo "export-clean: NOT clean. Fix the source tree, delete $target and run again." >&2; exit 2; fi
echo "export-clean: clean copy at $target (no remote; nothing pushed)"
