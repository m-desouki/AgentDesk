#!/bin/bash
# AgentDesk remote gate, on the gate server: the only command the Mac's runner key may run (authorized_keys restrict,command=).
# Installed by setup-server.sh as /usr/local/libexec/agentdesk-gate/gate, owned by root; it runs as the user agentdesk-gate, whose
# rootless Docker has no network at all.
#   SSH_ORIGINAL_COMMAND="run <commit> <nonce>"  with a git bundle of that commit on stdin
#   SSH_ORIGINAL_COMMAND="info"                  the runner's name, the image and its digest
# A run: the bundle goes into a folder of its own (removed on exit), the commit is checked out from it, its tree is computed here,
# the suite runs in fixed `docker run --network none` containers, one per shard (part of the suite) side by side, and the record of
# the run, which covers every shard, is signed with the runner's own key
# (ssh-keygen -Y sign -n agentdesk-gate), which never leaves this server. Output: framed text that plugin/monitor/lib/remote-gate.js reads.
# Nothing here writes to the Mac's ledger: the Mac checks the signature, commit, tree, nonce and skips, and writes it itself.
set -uo pipefail
umask 022

LIB=/usr/local/libexec/agentdesk-gate
IMAGE=agentdesk-gate:node26
# The gate has all the server's cores. --cpu-shares 512 lets the server's own services go first when both want the CPU. nproc, not a
# fixed number: on 6 cores, 2 files at once load only about 2 of them.
# Shards (TASK-651), off until root turns them on: with no $LIB/tuning, or shards=1 in it, the run is one container as before
# (CONCURRENCY = the cores, the memory below) and the record is version 1, which every Mac reads. A file $LIB/tuning, root's like this script, may set
# shards=<1-32>, concurrency=<1-32> and memory=<n>g (per part), one per line; anything else in it stops the run. Set shards= only after
# every Mac that uses this runner has a release that reads version 2 records: an older one takes each of them for no result.
# With shards=n > 1 the suite runs as n parts side by side, each in a container of its own that may use every core, CONCURRENCY files
# at a time in each (default 1: `node --test` runs a part's files in name order, so one at a time balances best; but the suite mostly
# waits, and on a Mac, TASK-651, 6 parts x 1 took longer than one part of 6 files at once, 6 x 2 about as long as one part of 12: the
# time follows the files at once, so try concurrency=2 once peakMemory shows room), MEMORY each (default
# three quarters of the server's memory split among the parts; n x memory may not pass the server's MemTotal). scripts/test.js of the
# commit cuts it (AGENTDESK_TEST_SHARD=<i>/<n>): the longest files first, each into the part with the least time so far, and prints
# each part's files. A commit whose scripts/test.js cannot be cut (another project, an old commit) runs whole, as with shards=1.
# Memory (TASK-666): one container may use three quarters of the server's memory, at most 8g (8g when /proc/meminfo cannot be read),
# and every test container runs with --oom-score-adj 1000, so when the server runs short the kernel kills a test, not cloudflared
# or sshd, which dropped the Mac's connection with no answer. The record then says so (oomKilled, oomKills, peakMemory).
CORES=$(nproc)
CPUS=$CORES
SHARDS=1
CONCURRENCY=
MEMORY=
MEM_TOTAL_G=$(awk '/^MemTotal:/ { print int($2 / 1048576) }' /proc/meminfo 2>/dev/null)
MEM_TOTAL_G=${MEM_TOTAL_G:-0}
TIMEOUT_S=2700
MAX_BUNDLE=$((256 * 1024 * 1024))
# what the bundle's commit may unpack to (its checkout), and the run's log: the Mac refuses a log over 256 MB too
MAX_TREE=$((1024 * 1024 * 1024))
MAX_LOG=$((256 * 1024 * 1024))
MAX_ENTRIES=200000 # files in the commit: so many small files would use up the disk's inodes
PROC_FS=/proc
CGROUP_FS=/sys/fs/cgroup
KEY="$HOME/.gate/runner_signing_key"
RUNNER=$(cat "$LIB/runner" 2>/dev/null)
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DOCKER_HOST="unix://$XDG_RUNTIME_DIR/docker.sock"

fail() { printf 'AGENTDESK-GATE-ERROR %s\n' "$*"; exit 3; }

if [ -f "$LIB/tuning" ]; then
  while IFS='=' read -r key value || [ -n "$key" ]; do
    case "$key" in
      ''|'#'*) ;;
      shards) [[ "$value" =~ ^[1-9][0-9]?$ ]] && [ "$value" -le 32 ] || fail "$LIB/tuning: shards must be 1 to 32"; SHARDS=$value ;;
      concurrency) [[ "$value" =~ ^[1-9][0-9]?$ ]] && [ "$value" -le 32 ] || fail "$LIB/tuning: concurrency must be 1 to 32"; CONCURRENCY=$value ;;
      memory) [[ "$value" =~ ^[1-9][0-9]?g$ ]] || fail "$LIB/tuning: memory must be like 3g"; MEMORY=$value ;;
      *) fail "$LIB/tuning: unknown setting ${key:0:40}" ;;
    esac
  done <"$LIB/tuning"
fi
# the settings of a run of SHARDS parts, from the tuning (CONCURRENCY and MEMORY empty when it does not set them)
settle() {
  local budget=8
  if [ "$MEM_TOTAL_G" -gt 0 ]; then budget=$((MEM_TOTAL_G * 3 / 4)); [ "$budget" -ge 1 ] || budget=1; fi
  if [ "$SHARDS" -eq 1 ]; then
    [ "$budget" -le 8 ] || budget=8
    CONCURRENCY=${CONCURRENCY:-$CORES}; MEMORY=${MEMORY:-${budget}g}; return
  fi
  local share=$((budget / SHARDS))
  [ "$share" -ge 1 ] || share=1
  CONCURRENCY=${CONCURRENCY:-1}; MEMORY=${MEMORY:-${share}g}
  [ "$MEM_TOTAL_G" -gt 0 ] || fail "$LIB/tuning: shards=$SHARDS, but the server's memory cannot be read (/proc/meminfo)"
  [ $((SHARDS * ${MEMORY%g})) -le "$MEM_TOTAL_G" ] || fail "$LIB/tuning: $SHARDS shards x $MEMORY is more than the server's ${MEM_TOTAL_G}g"
}
settle

read -r verb commit nonce extra <<<"${SSH_ORIGINAL_COMMAND:-}"
[ -n "$RUNNER" ] || fail "the runner has no name ($LIB/runner)"
digest=$(docker image inspect --format '{{.Id}}' "$IMAGE" 2>/dev/null) || fail "the image $IMAGE is not there"

case "$verb" in
  info)
    [ -z "${commit:-}" ] || fail "usage: info"
    printf 'AGENTDESK-GATE-INFO {"runner":"%s","image":"%s","imageDigest":"%s","cpus":%s,"shards":%s,"concurrency":%s,"memory":"%s","memTotal":"%sg"}\n' "$RUNNER" "$IMAGE" "$digest" "$CPUS" "$SHARDS" "$CONCURRENCY" "$MEMORY" "$MEM_TOTAL_G"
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
# A line a minute while this run waits for the lock and while it works: it keeps a tunnel in front of sshd from closing a quiet
# connection, and once the Mac has hung up the write fails and the run stops (the EXIT trap removes the containers and the folder).
# Its sleep holds neither the ssh stdout nor the runner lock (fd 9), and stop_keepalive ends that sleep too: a `sleep 60` left behind
# kept sshd from closing the answer, and the lock held, for up to a minute after the run.
main_pid=$$
start_keepalive() {
  ( trap '' PIPE; trap 'kill "$nap" 2>/dev/null; exit 0' TERM
    while :; do
      sleep "$1" >/dev/null 2>&1 </dev/null &
      nap=$!
      wait "$nap"
      echo AGENTDESK-GATE-WAIT 2>/dev/null || { kill -TERM "$main_pid"; exit 0; }
    done ) 9>&- &
  keepalive=$!
}
stop_keepalive() { kill "$keepalive" 2>/dev/null; wait "$keepalive" 2>/dev/null; }
locking=
cleanup() { [ -z "$locking" ] || kill "$locking" 2>/dev/null; stop_keepalive; }
trap cleanup EXIT
trap 'exit 130' INT TERM HUP
trap '' PIPE  # a write to a closed connection fails instead of killing the script before its cleanup; the keepalive stops it
start_keepalive 60
# in the background: bash runs a trap only after a command in the foreground ends, and a stop would wait out the lock
flock -w 3600 9 &
locking=$!
wait "$locking" || { locking=; fail "another gate held the runner for an hour"; }
locking=
# the test containers are no longer --rm (they are read after they end): any left now are of a run that was killed before its cleanup
docker ps -aq --filter 'name=^agentdesk-gate-' | xargs -r docker rm -f >/dev/null 2>&1

run=$(mktemp -d "$HOME/r/XXXXXX") || fail "no run folder"
name="agentdesk-gate-${nonce:0:12}"
remove_containers() { local i; for i in $(seq 1 "$SHARDS"); do docker rm -f "$name-$i" >/dev/null 2>&1; done; }
cleanup() { stop_keepalive; remove_containers; rm -rf "$run"; }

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
# A commit whose npm test cannot be cut (no AGENTDESK_TEST_SHARD in its scripts/test.js: another project, an old commit) runs whole,
# as with shards=1, instead of running the whole suite in every part. The two files are read from git, never from the checkout (a
# link there could point at /dev/zero or at any file of the gate user), at most 1 MB each, and only as regular files of the commit.
committed() { # <path> <pattern>: the commit holds <path> as a regular file whose first MB matches <pattern>
  git ls-tree "$commit" -- "$1" 2>/dev/null | grep -Eq '^100(644|755) blob ' || return 1
  git show "$commit:$1" 2>/dev/null | head -c 1048576 | grep -E "$2" >/dev/null
}
if [ "$SHARDS" -gt 1 ] && ! { committed scripts/test.js 'AGENTDESK_TEST_SHARD' && committed package.json '"test": *"node scripts/test.js'; }; then
  SHARDS=1; CONCURRENCY=; MEMORY=; settle
fi

started=$(date -u +%Y-%m-%dT%H:%M:%SZ)
# <container> <file>: while the container runs, its cgroup's peak memory and the kernel's oom_kill count (cgroup v2), read every 2 s
# into <file> as "<bytes> <kills>"; the last read stays when the container ends (its cgroup goes with it). Nothing when there is no
# cgroup v2 or memory.peak (Linux before 5.19): the record then has no peakMemory.
watch_memory() {
  local pid=0 cg peak kills _
  for _ in $(seq 1 60); do
    pid=$(docker inspect -f '{{.State.Pid}}' "$1" 2>/dev/null)
    [[ "$pid" =~ ^[0-9]+$ ]] && [ "$pid" -gt 0 ] && break
    pid=0; sleep 1
  done
  [ "$pid" -gt 0 ] || return 0
  cg=$(awk -F: '$1 == "0" { print $3; exit }' "$PROC_FS/$pid/cgroup" 2>/dev/null)
  [ -n "$cg" ] || return 0
  while peak=$(cat "$CGROUP_FS$cg/memory.peak" 2>/dev/null) && [[ "$peak" =~ ^[0-9]+$ ]]; do
    kills=$(awk '$1 == "oom_kill" { print $2 }' "$CGROUP_FS$cg/memory.events" 2>/dev/null)
    printf '%s %s\n' "$peak" "${kills:-0}" >"$2"
    sleep 2
  done
}
# One container per shard, all at once, each with the whole time limit. TIMEOUT_S is the only limit: AGENTDESK_TEST_TIMEOUT_S=0 turns
# off scripts/test.js's own (1800 s by default), which would cut a slow run before it. A short TMPDIR inside: Chrome dies on a socket path over ~100
# characters. The container is kept until it has been read (docker inspect: out of memory, exit status) and removed after the wait;
# watch_memory reads its peak memory meanwhile. Each shard's log keeps at most SHARD_LOG + 1 bytes (the shards share MAX_LOG): past that its container is removed (which
# ends that shard with no result) and the rest is thrown away. A shard that ends with no status file (killed) has no result.
SHARD_LOG=$(((MAX_LOG - 65536) / SHARDS)) # the shards share MAX_LOG, with room for the lines that name them
mkdir "$run/logs" || fail "no log folder"
pids=()
for i in $(seq 1 "$SHARDS"); do
  shard_env=()
  [ "$SHARDS" -eq 1 ] || shard_env=(-e "AGENTDESK_TEST_SHARD=$i/$SHARDS")
  ( watch_memory "$name-$i" "$run/logs/shard-$i.mem" </dev/null >/dev/null 2>&1 &
    watcher=$!
    timeout -k 30 "$TIMEOUT_S" docker run --name "$name-$i" --network none --cpus "$CPUS" --cpu-shares 512 --oom-score-adj 1000 \
      --memory "$MEMORY" --memory-swap "$MEMORY" --pids-limit 4096 --security-opt no-new-privileges --cap-drop ALL --init --shm-size 1g \
      -e TMPDIR=/tmp -e AGENTDESK_TEST_TIMEOUT_S=0 "${shard_env[@]}" -v "$run/src:/src:ro" "$IMAGE" \
      sh -c "cp -a /src/. /work/ && cd /work && exec npm test -- --test-reporter=tap --test-concurrency=$CONCURRENCY" 2>&1
    echo $? >"$run/logs/shard-$i.status"
    docker inspect -f '{{.State.Status}} {{.State.OOMKilled}} {{.State.ExitCode}}' "$name-$i" >"$run/logs/shard-$i.state" 2>/dev/null
    kill "$watcher" 2>/dev/null; wait "$watcher" 2>/dev/null
  ) 9>&- | (
    head -c $((SHARD_LOG + 1)) >"$run/logs/shard-$i.log"
    [ "$(stat -c %s "$run/logs/shard-$i.log")" -le "$SHARD_LOG" ] || docker rm -f "$name-$i" >/dev/null 2>&1
    cat >/dev/null
  ) 9>&- &
  pids+=($!) # the job's log reader: waited for, never signalled (a stop removes the containers, which ends each job)
done
wait "${pids[@]}"
stop_keepalive
finished=$(date -u +%Y-%m-%dT%H:%M:%SZ)
remove_containers
# checked on its own: inside the redirected loop below, the error would be written into the log instead of to the Mac
for i in $(seq 1 "$SHARDS"); do
  [ "$(stat -c %s "$run/logs/shard-$i.log")" -le "$SHARD_LOG" ] || fail "log too large: shard $i/$SHARDS wrote more than $SHARD_LOG bytes"
done
# the run's one log: every shard's, in order, each under a line that names it (one shard: its log as it is, as before shards)
for i in $(seq 1 "$SHARDS"); do
  if [ "$SHARDS" -eq 1 ]; then cat "$run/logs/shard-1.log"; break; fi
  printf '# AgentDesk remote gate: shard %s/%s, exit status %s\n' "$i" "$SHARDS" "$(cat "$run/logs/shard-$i.status" 2>/dev/null || echo none)"
  cat "$run/logs/shard-$i.log"
  [ -z "$(tail -c 1 "$run/logs/shard-$i.log")" ] || echo
done >"$run/logs/all.log"

docker run --rm --network none --user 0:0 --cpus 1 --memory 1g --security-opt no-new-privileges --cap-drop ALL \
  -v "$run/logs:/gate/logs:ro" -v "$LIB/summarize.js:/gate/summarize.js:ro" "$IMAGE" \
  node /gate/summarize.js /gate/logs "$commit" "$tree" "$nonce" "$RUNNER" "$digest" "$SHARDS" "$started" "$finished" "$CPUS" "$CONCURRENCY" "$MEMORY" \
  >"$run/record.json" 2>"$run/summarize.err" || fail "the log could not be read: $(head -c 300 "$run/summarize.err")"
ssh-keygen -Y sign -q -f "$KEY" -n agentdesk-gate "$run/record.json" 2>"$run/sign.err" || fail "the record could not be signed: $(head -c 300 "$run/sign.err")"

echo AGENTDESK-GATE-RECORD
cat "$run/record.json"
echo AGENTDESK-GATE-SIGNATURE
cat "$run/record.json.sig"
echo AGENTDESK-GATE-LOG
gzip -c "$run/logs/all.log" | base64 -w 76
echo AGENTDESK-GATE-END
