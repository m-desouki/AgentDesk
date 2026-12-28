#!/bin/bash
# AgentDesk remote gate, on the gate server: the only command the Mac's runner key may run (authorized_keys restrict,command=).
# Installed by setup-server.sh as /usr/local/libexec/agentdesk-gate/gate, owned by root; it runs as the user agentdesk-gate, whose
# rootless Docker has no network at all.
#   SSH_ORIGINAL_COMMAND="run <commit> <nonce>"  with a git bundle of that commit on stdin
#   SSH_ORIGINAL_COMMAND="info"                  the runner's name, the image and its digest
# A run: the bundle goes into a folder of its own (removed on exit), the commit is checked out from it, its tree is computed here,
# the suite runs in a fixed `docker run --network none`, and the record of the run is signed with the runner's own key
# (ssh-keygen -Y sign -n agentdesk-gate), which never leaves this server. Output: framed text that plugin/monitor/lib/remote-gate.js reads.
# Nothing here writes to the Mac's ledger: the Mac checks the signature, commit, tree, nonce and skips, and writes it itself.
set -uo pipefail
umask 022

LIB=/usr/local/libexec/agentdesk-gate
IMAGE=agentdesk-gate:node26
# The gate has all the server's cores: one test file per core. --cpu-shares 512 lets the server's own services go first when both
# want the CPU. nproc, not a fixed number: on 6 cores, 2 files at once load only about 2 of them.
CORES=$(nproc)
CPUS=$CORES
CONCURRENCY=$CORES
MEMORY=8g
TIMEOUT_S=2700
MAX_BUNDLE=$((256 * 1024 * 1024))
# what the bundle's commit may unpack to (its checkout), and the run's log: the Mac refuses a log over 256 MB too
MAX_TREE=$((1024 * 1024 * 1024))
MAX_LOG=$((256 * 1024 * 1024))
MAX_ENTRIES=200000 # files in the commit: so many small files would use up the disk's inodes
KEY="$HOME/.gate/runner_signing_key"
RUNNER=$(cat "$LIB/runner" 2>/dev/null)
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DOCKER_HOST="unix://$XDG_RUNTIME_DIR/docker.sock"

fail() { printf 'AGENTDESK-GATE-ERROR %s\n' "$*"; exit 3; }

read -r verb commit nonce extra <<<"${SSH_ORIGINAL_COMMAND:-}"
[ -n "$RUNNER" ] || fail "the runner has no name ($LIB/runner)"
digest=$(docker image inspect --format '{{.Id}}' "$IMAGE" 2>/dev/null) || fail "the image $IMAGE is not there"

case "$verb" in
  info)
    [ -z "${commit:-}" ] || fail "usage: info"
    printf 'AGENTDESK-GATE-INFO {"runner":"%s","image":"%s","imageDigest":"%s","cpus":%s,"concurrency":%s}\n' "$RUNNER" "$IMAGE" "$digest" "$CPUS" "$CONCURRENCY"
    exit 0 ;;
  run) ;;
  *) fail "usage: run <commit> <nonce> | info" ;;
esac
[[ "${commit:-}" =~ ^[0-9a-f]{40}$ ]] || fail "the commit must be 40 hex digits"
[[ "${nonce:-}" =~ ^[0-9a-f]{32}$ ]] || fail "the nonce must be 32 hex digits"
[ -z "${extra:-}" ] || fail "usage: run <commit> <nonce>"

# one run at a time on this server; the bundle waits on stdin meanwhile
mkdir -p "$HOME/r" && chmod 700 "$HOME/r"
exec 9>"$HOME/r/.lock"
flock -w 3600 9 || fail "another gate held the runner for an hour"

run=$(mktemp -d "$HOME/r/XXXXXX") || fail "no run folder"
name="agentdesk-gate-${nonce:0:12}"
cleanup() { docker rm -f "$name" >/dev/null 2>&1; rm -rf "$run"; }
trap cleanup EXIT
trap 'exit 130' INT TERM HUP
trap '' PIPE  # a write to a closed connection fails instead of killing the script before its cleanup; the keepalive stops it

head -c $((MAX_BUNDLE + 1)) >"$run/in.bundle"
size=$(stat -c %s "$run/in.bundle")
[ "$size" -gt 0 ] && [ "$size" -le "$MAX_BUNDLE" ] || fail "the bundle is empty or larger than $MAX_BUNDLE bytes"
git init -q "$run/src" && cd "$run/src" || fail "git init"
git bundle verify -q "$run/in.bundle" >/dev/null 2>&1 || fail "not a complete git bundle"
git fetch -q --no-tags "$run/in.bundle" "+HEAD:refs/remotes/bundle/head" 2>/dev/null || fail "the bundle could not be read"
git cat-file -e "$commit^{commit}" 2>/dev/null || fail "the bundle does not hold $commit"
# the commit's own .gitattributes must not make the checkout bigger than its blobs (ident, working-tree-encoding, eol=crlf, a filter):
# info/attributes wins over them, and the files are written byte for byte as committed
mkdir -p .git/info && printf '* -text -ident -filter -working-tree-encoding\n' >.git/info/attributes || fail "no info/attributes"
entries=$(git ls-tree -r "$commit" | wc -l)
[ "$entries" -le "$MAX_ENTRIES" ] || fail "the commit has $entries files, more than $MAX_ENTRIES"
# the objects stay packed until the checkout: what it would write is summed first, and what it wrote is measured after
unpacked=$(git ls-tree -r -l "$commit" | awk '$4 ~ /^[0-9]+$/ { s += $4 } END { print s + 0 }')
[ "$unpacked" -le "$MAX_TREE" ] || fail "the commit unpacks to $unpacked bytes, more than $MAX_TREE"
git -c advice.detachedHead=false checkout -q -B main "$commit" 2>/dev/null || fail "the bundle does not hold $commit"
unpacked=$(du -sb --exclude=.git "$run/src" | cut -f1)
[ "$unpacked" -le "$MAX_TREE" ] || fail "the checkout is $unpacked bytes, more than $MAX_TREE"
tree=$(git rev-parse --verify "$commit^{tree}") || fail "no tree"
git update-ref -d refs/remotes/bundle/head
rm -f "$run/in.bundle"

started=$(date -u +%Y-%m-%dT%H:%M:%SZ)
# A line a minute while the tests run: it keeps a tunnel in front of sshd from closing a quiet connection, and once the Mac has hung
# up the write fails and the run stops (the EXIT trap removes the container and the folder).
main_pid=$$
( trap '' PIPE; while sleep 60; do echo AGENTDESK-GATE-WAIT 2>/dev/null || { kill -TERM "$main_pid"; exit 0; }; done ) &
keepalive=$!
cleanup() { kill "$keepalive" 2>/dev/null; docker rm -f "$name" >/dev/null 2>&1; rm -rf "$run"; }
# A short TMPDIR inside the container: Chrome dies on a socket path over ~100 characters.
# The log keeps at most MAX_LOG + 1 bytes: past that the container is removed (which ends the run) and the rest is thrown away.
( timeout -k 30 "$TIMEOUT_S" docker run --rm --name "$name" --network none --cpus "$CPUS" --cpu-shares 512 \
    --memory "$MEMORY" --memory-swap "$MEMORY" --pids-limit 4096 --security-opt no-new-privileges --cap-drop ALL --init --shm-size 1g \
    -e TMPDIR=/tmp -v "$run/src:/src:ro" "$IMAGE" \
    sh -c "cp -a /src/. /work/ && cd /work && exec npm test -- --test-reporter=tap --test-concurrency=$CONCURRENCY" 2>&1
  echo $? >"$run/status"
) | (
  head -c $((MAX_LOG + 1)) >"$run/log"
  [ "$(stat -c %s "$run/log")" -le "$MAX_LOG" ] || docker rm -f "$name" >/dev/null 2>&1
  cat >/dev/null
) &
wait $!
status=$(cat "$run/status" 2>/dev/null || echo 1)
kill "$keepalive" 2>/dev/null
finished=$(date -u +%Y-%m-%dT%H:%M:%SZ)
docker rm -f "$name" >/dev/null 2>&1
[ "$(stat -c %s "$run/log")" -le "$MAX_LOG" ] || fail "log too large: the run wrote more than $MAX_LOG bytes"

docker run --rm --network none --user 0:0 --cpus 1 --memory 1g --security-opt no-new-privileges --cap-drop ALL \
  -v "$run/log:/gate/log:ro" -v "$LIB/summarize.js:/gate/summarize.js:ro" "$IMAGE" \
  node /gate/summarize.js /gate/log "$commit" "$tree" "$nonce" "$RUNNER" "$digest" "$status" "$started" "$finished" "$CPUS" "$CONCURRENCY" \
  >"$run/record.json" 2>"$run/summarize.err" || fail "the log could not be read: $(head -c 300 "$run/summarize.err")"
ssh-keygen -Y sign -q -f "$KEY" -n agentdesk-gate "$run/record.json" 2>"$run/sign.err" || fail "the record could not be signed: $(head -c 300 "$run/sign.err")"

echo AGENTDESK-GATE-RECORD
cat "$run/record.json"
echo AGENTDESK-GATE-SIGNATURE
cat "$run/record.json.sig"
echo AGENTDESK-GATE-LOG
gzip -c "$run/log" | base64 -w 76
echo AGENTDESK-GATE-END
