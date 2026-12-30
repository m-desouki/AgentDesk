#!/bin/bash
# One-time setup of the AgentDesk remote gate on a Linux server with Docker (docker-ce + docker-ce-rootless-extras) already installed.
# Run as root, from a folder holding gate.sh and summarize.js:
#   bash setup-server.sh '<the Mac runner key: ssh-ed25519 AAAA... comment>' '<runner name, e.g. agentdesk-gate@gate.example.com>'
# It makes, and touches nothing else:
#   - the user agentdesk-gate (no password, not in the docker group, no sudo)
#   - rootless Docker for that user only: its own daemon with NO network (rootlesskit --net=none, no port driver, no iptables),
#     so no container of it can reach anything or publish a port; the root daemon and the firewall stay as they are
#   - a systemd drop-in for that user's manager only (user@<uid>.service) that gives it the cpu controller, for --cpus
#   - the gate image, copied from the root daemon with docker save | docker load (no download)
#   - the runner's signing key, made here, readable only by agentdesk-gate; only its public half is printed
#   - /usr/local/libexec/agentdesk-gate/{gate,summarize.js,runner}, owned by root
#   - /etc/ssh/agentdesk-gate/authorized_keys, owned by root: the Mac key, limited to the gate command (restrict,command=), and
#     /etc/ssh/sshd_config.d/60-agentdesk-gate.conf, which makes sshd read that file for this user only (Match User). Never a file in
#     the gate user's home: that user owns the folder and could swap .ssh for a link between root's check and root's write.
#     An authorized_keys an older version wrote in /home/agentdesk-gate/.ssh is no longer read.
# Run it again to update the scripts or the key; it keeps an existing signing key.
# It never writes $LIB/tuning (shards, files per shard, memory per shard: gate.sh), which root writes by hand when wanted.
set -euo pipefail
U=agentdesk-gate
IMAGE=agentdesk-gate:node26
LIB=/usr/local/libexec/agentdesk-gate
HERE=$(cd "$(dirname "$0")" && pwd)
CLIENT_KEY=${1:?the Mac runner public key}
RUNNER=${2:?the runner name}
[[ "$CLIENT_KEY" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ [A-Za-z0-9@._-]+)?$ ]] || { echo "not an ssh-ed25519 public key" >&2; exit 2; }
[[ "$RUNNER" =~ ^[A-Za-z0-9@._-]+$ ]] || { echo "bad runner name" >&2; exit 2; }
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 2; }

# Root never writes through a symbolic link in the gate user's home: that user could point one at any file of the server.
refuse_link() { local p; for p; do [ ! -L "$p" ] || { echo "$p is a symbolic link: refused (remove it and run this again)" >&2; exit 1; }; done; }

id "$U" >/dev/null 2>&1 || useradd -m -s /bin/bash -c "AgentDesk remote gate" "$U"
UID_N=$(id -u "$U")
grep -q "^$U:" /etc/subuid && grep -q "^$U:" /etc/subgid || { echo "no subuid/subgid range for $U" >&2; exit 1; }
refuse_link "/home/$U"
chmod 700 "/home/$U"

# A gate that runs holds the runner's lock: the restarts below would end its containers. The lock is held until this script ends, so no
# gate starts meanwhile either.
refuse_link "/home/$U/r" "/home/$U/r/.lock"
if [ -e "/home/$U/r/.lock" ]; then
  exec 8<"/home/$U/r/.lock"
  flock -n 8 || { echo "a gate is running: run this again when it ended" >&2; exit 1; }
fi

# the cpu controller for this user's manager only (RHEL 9 delegates only pids and memory)
mkdir -p "/etc/systemd/system/user@$UID_N.service.d"
DELEGATE="/etc/systemd/system/user@$UID_N.service.d/delegate.conf"
before=$(cat "$DELEGATE" 2>/dev/null || true)
printf '[Service]\nDelegate=cpu cpuset io memory pids\n' > "$DELEGATE"
systemctl daemon-reload
loginctl enable-linger "$U"
# the user's manager is restarted only when its drop-in changed
if [ "$before" != "$(cat "$DELEGATE")" ]; then systemctl restart "user@$UID_N.service"; else systemctl start "user@$UID_N.service"; fi
for _ in $(seq 1 20); do [ -S "/run/user/$UID_N/bus" ] && break; sleep 0.5; done

as_user() { runuser -u "$U" -- env HOME="/home/$U" XDG_RUNTIME_DIR="/run/user/$UID_N" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$UID_N/bus" PATH=/usr/bin:/usr/sbin:/bin "$@"; }

# rootless Docker without any network: nothing to reach, nothing to publish
as_user mkdir -p "/home/$U/.config/docker" "/home/$U/.config/systemd/user/docker.service.d"
as_user sh -c "printf '%s\n' '{ \"iptables\": false, \"ip6tables\": false, \"bridge\": \"none\", \"log-driver\": \"local\" }' > /home/$U/.config/docker/daemon.json"
as_user sh -c "printf '[Service]\nEnvironment=DOCKERD_ROOTLESS_ROOTLESSKIT_NET=none\nEnvironment=DOCKERD_ROOTLESS_ROOTLESSKIT_PORT_DRIVER=none\nEnvironment=DOCKERD_ROOTLESS_ROOTLESSKIT_DETACH_NETNS=false\n' > /home/$U/.config/systemd/user/docker.service.d/no-network.conf"
if ! as_user systemctl --user is-active -q docker.service; then
  as_user dockerd-rootless-setuptool.sh install --skip-iptables
fi
as_user systemctl --user daemon-reload
as_user systemctl --user restart docker.service
as_user systemctl --user enable docker.service >/dev/null 2>&1 || true
DH="unix:///run/user/$UID_N/docker.sock"
for _ in $(seq 1 40); do as_user env DOCKER_HOST="$DH" docker info >/dev/null 2>&1 && break; sleep 0.5; done
as_user env DOCKER_HOST="$DH" docker info --format 'rootless daemon: {{.ServerVersion}} {{.SecurityOptions}} cgroup {{.CgroupVersion}}'

# the image, from the root daemon, unless the same one is there
want=$(docker image inspect --format '{{.Id}}' "$IMAGE")
have=$(as_user env DOCKER_HOST="$DH" docker image inspect --format '{{.Id}}' "$IMAGE" 2>/dev/null || true)
if [ "$want" != "$have" ]; then docker save "$IMAGE" | as_user env DOCKER_HOST="$DH" docker load -q; fi

# the runner's signing key: made here, never leaves this server
as_user mkdir -p -m 700 "/home/$U/.gate"
[ -f "/home/$U/.gate/runner_signing_key" ] || as_user ssh-keygen -q -t ed25519 -N '' -C "$RUNNER" -f "/home/$U/.gate/runner_signing_key"
as_user chmod 600 "/home/$U/.gate/runner_signing_key"

# TASK-666: gate.sh runs every test container with --oom-score-adj 1000; a rootless Docker that refuses it would fail every run
as_user env DOCKER_HOST="$DH" docker run --rm --network none --oom-score-adj 1000 --entrypoint true "$IMAGE" || {
  echo "this rootless Docker refuses --oom-score-adj 1000: nothing installed" >&2; exit 1; }

install -d -o root -g root -m 755 "$LIB"
install -o root -g root -m 755 "$HERE/gate.sh" "$LIB/gate"
install -o root -g root -m 644 "$HERE/summarize.js" "$LIB/summarize.js"
printf '%s\n' "$RUNNER" > "$LIB/runner" && chmod 644 "$LIB/runner"

# The Mac key, where only root writes (TASK-644, audit A6-5): a new file in a root folder, renamed into place, then sshd told to read it
# for this user. Every path here is root's own; nothing is written in the gate user's home.
KEYS=/etc/ssh/agentdesk-gate
DROPIN=/etc/ssh/sshd_config.d/60-agentdesk-gate.conf
grep -Eqs '^[[:space:]]*Include[[:space:]]+/etc/ssh/sshd_config\.d/\*\.conf' /etc/ssh/sshd_config || {
  echo "/etc/ssh/sshd_config has no 'Include /etc/ssh/sshd_config.d/*.conf' line: add it at its top and run this again" >&2; exit 1; }
install -d -o root -g root -m 755 "$KEYS" /etc/ssh/sshd_config.d
printf 'restrict,command="%s" %s\n' "$LIB/gate" "$CLIENT_KEY" > "$KEYS/authorized_keys.new"
chmod 644 "$KEYS/authorized_keys.new" && mv -f "$KEYS/authorized_keys.new" "$KEYS/authorized_keys"
printf 'Match User %s\n    AuthorizedKeysFile %s/authorized_keys\n' "$U" "$KEYS" > "$DROPIN.new"
chmod 644 "$DROPIN.new" && mv -f "$DROPIN.new" "$DROPIN"
sshd -t || { rm -f "$DROPIN"; echo "sshd refused $DROPIN: it was removed, nothing else changed in its config" >&2; exit 1; }
# the file sshd now reads for the gate user must be that one (a Match block earlier in the config could win)
# (not a pipe: with pipefail, grep -q ending first would fail sshd with SIGPIPE and the check with it)
grep -qx "authorizedkeysfile $KEYS/authorized_keys" <<<"$(sshd -T -C "user=$U,host=localhost,addr=127.0.0.1")" || {
  echo "sshd does not read $KEYS/authorized_keys for $U (another Match block or AuthorizedKeysFile wins): see sshd -T -C user=$U,host=localhost,addr=127.0.0.1" >&2; exit 1; }
systemctl reload ssh 2>/dev/null || systemctl reload sshd

echo "runner public key (for allowed_signers):"
printf '%s namespaces="agentdesk-gate" %s\n' "$RUNNER" "$(cut -d' ' -f1,2 "/home/$U/.gate/runner_signing_key.pub")"
