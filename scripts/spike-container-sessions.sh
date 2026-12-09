#!/bin/bash
# Spike [lc34] helper: a THROWAWAY herdr session inside a rootless Podman container, driven by the HOST herdr CLI.
# Reproduces the facts of docs/spike-container-sessions.md (mounts, pi in a pane, pty size lookup by host pid, limits).
# Safety: everything lives in one temp dir, the container is named hspike-*, no real credentials are mounted, the real
# herdr config root and the real sessions are never touched (the host CLI runs with its own XDG_CONFIG_HOME).
#   usage: scripts/spike-container-sessions.sh up|check|down [dir]     (dir default /tmp/hspike-demo)
# Needs: podman (rootless), the host herdr binary (static), network once for the `hspike-base` image build.
set -u
CMD=${1:-}; T=${2:-/tmp/hspike-demo}
case "$T" in /tmp/hspike-*) ;; *) echo "refusing: dir must be /tmp/hspike-*" >&2; exit 2;; esac
NAME=hspike-demo; SESS=spike
HB=$(command -v herdr) || { echo "herdr not found" >&2; exit 1; }
E="env -i PATH=$PATH HOME=$T/hosthome XDG_CONFIG_HOME=$T/cfg LANG=C.UTF-8"
hh() { $E herdr --session $SESS "$@"; }
jget() { python3 -c "import sys,json; d=json.load(sys.stdin); print($1)"; }

up() {
  podman image exists localhost/hspike-base || {
    printf 'FROM docker.io/library/debian:13-slim\nRUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends git openssh-client curl ca-certificates procps python3-minimal iproute2 util-linux >/dev/null && rm -rf /var/lib/apt/lists/* && useradd -u 1000 -m -s /bin/bash agent\n' > "$T.Containerfile"
    podman build -q -t hspike-base -f "$T.Containerfile" /tmp >/dev/null; rm -f "$T.Containerfile"; }
  rm -rf "$T"; mkdir -p "$T"/{hosthome,proj,uploads,cache,home/.pi/agent/extensions,home/.local/share/pi-node}; chmod 700 "$T"
  # narrow mount: ONLY this session's directory is visible in the container (other sessions' sockets stay out)
  mkdir -p "$T/cfg/herdr/sessions/$SESS"; chmod 700 "$T/cfg"
  git -C "$T/proj" init -q -b main && git -C "$T/proj" -c user.name=t -c user.email=t@t commit -q --allow-empty -m init
  echo hello > "$T/uploads/pic.txt"
  # a FRESH pi agent dir: no auth.json; the extensions are copies
  local PA=$HOME/.pi/agent
  if [ -d "$PA/install" ]; then
    mkdir -p "$T/home/.pi/agent/bin"; cp "$PA/bin/pi" "$T/home/.pi/agent/bin/pi"
    for x in herdr-agent-state.ts quota-guard usage-export; do cp -r "$PA/extensions/$x" "$T/home/.pi/agent/extensions/" 2>/dev/null; done
    ln -s node-v22.23.5-linux-x64 "$T/home/.local/share/pi-node/current"
  fi
  local mounts=(-v "$T/cfg/herdr/sessions/$SESS:/cfg/herdr/sessions/$SESS" -v "$T/home:/home/agent" -v "$HB:/usr/local/bin/herdr:ro"
    -v "$T/proj:$T/proj" -v "$T/uploads:$T/uploads:ro" -v "$T/cache:$T/cache")
  [ -d "$PA/install" ] && mounts+=(-v "$PA/install:/home/agent/.pi/agent/install:ro" -v "$HOME/.local/share/pi-node/node-v22.23.5-linux-x64:/home/agent/.local/share/pi-node/node-v22.23.5-linux-x64:ro")
  podman run -d --name $NAME --userns=keep-id --user 1000:1000 --label herdr-webui.session=$SESS \
    --memory 512m --cpus 1 --pids-limit 1024 "${mounts[@]}" \
    -e HOME=/home/agent -e SHELL=/bin/bash -e XDG_CONFIG_HOME=/cfg -e LANG=C.UTF-8 \
    -e PATH=/home/agent/.pi/agent/bin:/home/agent/.local/share/pi-node/current/bin:/usr/local/bin:/usr/bin:/bin \
    hspike-base /usr/local/bin/herdr --session $SESS server >/dev/null
  for _ in $(seq 1 60); do $E herdr session list --json 2>/dev/null | grep -q '"running":true' && break; sleep 0.1; done
  hh workspace create --cwd "$T/proj" --label demo --no-focus | jget 'd["result"]["root_pane"]["pane_id"]' > "$T/pane"
  echo "up: container $NAME, pane $(cat "$T/pane"), config root $T/cfg (host CLI: XDG_CONFIG_HOME=$T/cfg herdr --session $SESS ...)"
}

check() {
  local P; P=$(cat "$T/pane")
  echo "socket on host: $(stat -c 'uid=%u mode=%a' "$T/cfg/herdr/sessions/$SESS/herdr.sock") (host uid $(id -u))"
  hh pane run "$P" "id -u; touch $T/proj/f $T/cache/f; cat $T/uploads/pic.txt; (echo x > $T/uploads/w) 2>&1 | head -1; stty size; pi --version" >/dev/null; sleep 6
  echo "--- pane output"; hh pane read "$P" --lines 12
  echo "--- ownership on the host: $(stat -c '%u' "$T/proj/f" "$T/cache/f" | tr '\n' ' ')(host uid $(id -u))"
  echo "--- pty size of the pane: container pid -> host pid (pure /proc), then stty on the proc magic link"
  local cp init
  cp=$(hh pane process-info --pane "$P" | jget 'd["result"]["process_info"]["shell_pid"]'); init=$(podman inspect $NAME --format '{{.State.Pid}}')
  python3 - "$init" "$cp" <<'EOF'
import sys, subprocess, time
init, cpid = int(sys.argv[1]), sys.argv[2]
t = time.time()
cg = open(f"/proc/{init}/cgroup").read().strip().split("::")[1]
for p in open(f"/sys/fs/cgroup{cg}/cgroup.procs").read().split():
    for l in open(f"/proc/{p}/status"):
        if l.startswith("NSpid:") and l.split()[-1] == cpid:
            r = subprocess.run(["stty", "-F", f"/proc/{p}/fd/0", "size"], capture_output=True, text=True)
            print(f"container pid {cpid} = host pid {p}: rows cols = {r.stdout.strip()} ({int((time.time()-t)*1000)} ms)")
EOF
  echo "--- listening socket is NOT in the host's /proc/net/unix, but in the container's netns:"
  echo "host: $(grep -c " 00010000 0001 01 .*$SESS/herdr.sock" /proc/net/unix) listening rows; container (/proc/$init/net/unix): $(grep -c " 00010000 0001 01 .*$SESS/herdr.sock" /proc/$init/net/unix)"
}

down() {
  podman rm -f -t 2 $NAME >/dev/null 2>&1
  [ -d "$T" ] && rm -rf "$T"
  podman image rm localhost/hspike-base >/dev/null 2>&1 && echo "image removed"
  echo "down: container, temp dir and image removed"
}

case "$CMD" in up) up;; check) check;; down) down;; *) sed -n 2,8p "$0"; exit 2;; esac
