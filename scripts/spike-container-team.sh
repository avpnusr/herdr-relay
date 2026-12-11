#!/bin/bash
# Spike [lc40]: can a whole herdr team (team-setup/ `up --roles`) run INSIDE a container session?
# THROWAWAY: one temp dir /tmp/hspike-team, container + image named hspike-*, --network none, no real
# credentials (fake auth key), idle pi agents (no model calls). Nothing of the real herdr config root is touched.
# Spike-only shortcut: the host's whole ~/.pi/agent/npm/node_modules is mounted read-only (production would
# build a reduced tree like deploy/containers/bridge.sh).
#   usage: scripts/spike-container-team.sh up [roles] | models | status | down
set -u
CMD=${1:-}; ROLES=${2:-explorer,backend,tests,reviewer}
T=/tmp/hspike-team; NAME=hspike-team; SESS=hspiketeam; IMG=localhost/hspike-team
REPO=$(cd "$(dirname "$0")/.." && pwd); PA=$HOME/.pi/agent
HB=$(command -v herdr); NODE=$(readlink -f "$HOME/.local/share/pi-node/current"); PIINST=$(readlink -f "$PA/install")
ex() { podman exec -e HOME=/home/agent -e XDG_CONFIG_HOME=/cfg -e HERDR_BIN=/usr/local/bin/herdr -e LANG=C.UTF-8 \
  -e PATH=/home/agent/.pi/agent/bin:/home/agent/.local/share/pi-node/current/bin:/usr/local/bin:/usr/bin:/bin -w "$T/proj" "$NAME" "$@"; }
hx() { ex /usr/local/bin/herdr --session $SESS "$@"; }

settings() { # $1 = space separated package names under /opt/hw/npm/node_modules
  local p first=1 out='{"packages":['
  for p in $1; do [ $first = 1 ] || out+=,; first=0; out+="\"/opt/hw/npm/node_modules/$p\""; done
  printf '%s]}' "$out" > "$T/home/.pi/agent/settings.json"; }

up() {
  podman image exists $IMG || { printf 'FROM docker.io/library/debian:13-slim\nRUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends bash git openssh-client ca-certificates curl procps socat jq && rm -rf /var/lib/apt/lists/* && groupadd -g %s agent && useradd -u %s -g %s -m -d /home/agent -s /bin/bash agent && mkdir -p /cfg /opt/hw\n' "$(id -g)" "$(id -u)" "$(id -g)" > "$T.Containerfile"
    podman build -q -t $IMG -f "$T.Containerfile" /tmp >/dev/null; rm -f "$T.Containerfile"; }
  rm -rf "$T"; mkdir -p "$T"/{proj,home/.pi/agent/{bin,extensions,agents},home/.local/share/pi-node,cfg/herdr/sessions/$SESS}; chmod 700 "$T"
  git -C "$T/proj" init -q -b main && git -C "$T/proj" -c user.name=t -c user.email=t@t commit -q --allow-empty -m init
  cp "$PA/bin/pi" "$T/home/.pi/agent/bin/pi"
  for x in herdr-agent-state.ts quota-guard usage-export; do cp -r "$PA/extensions/$x" "$T/home/.pi/agent/extensions/"; done
  cp "$PA"/agents/*.md "$T/home/.pi/agent/agents/"
  ln -s /opt/hw/pi-install "$T/home/.pi/agent/install"; ln -s /opt/hw/pi-node "$T/home/.local/share/pi-node/current"
  printf '{"ollama-cloud":{"type":"api_key","key":"fake-ollama-key-0000"}}' > "$T/home/.pi/agent/auth.json"; chmod 600 "$T/home/.pi/agent/auth.json"
  settings "pi-claude-bridge pi-intercom pi-ollama-cloud"   # spike finding: without pi-ollama-cloud no ollama-cloud model exists (see `models`)
  podman run -d --rm --name $NAME --init --userns=keep-id --user "$(id -u):$(id -g)" --network none --cap-drop=ALL \
    --security-opt=no-new-privileges --read-only --tmpfs /tmp:rw,nosuid,nodev --memory 2g --cpus 2 --pids-limit 4096 --ulimit nofile=4096:4096 \
    -e HOME=/home/agent -e SHELL=/bin/bash -e XDG_CONFIG_HOME=/cfg -e LANG=C.UTF-8 \
    -e PATH=/home/agent/.pi/agent/bin:/home/agent/.local/share/pi-node/current/bin:/usr/local/bin:/usr/bin:/bin \
    --mount type=bind,src="$T/cfg/herdr/sessions/$SESS",dst=/cfg/herdr/sessions/$SESS \
    --mount type=bind,src="$T/proj",dst="$T/proj" --mount type=bind,src="$T/home",dst=/home/agent \
    --mount type=bind,src="$HB",dst=/usr/local/bin/herdr,ro --mount type=bind,src="$PIINST",dst=/opt/hw/pi-install,ro \
    --mount type=bind,src="$NODE",dst=/opt/hw/pi-node,ro --mount type=bind,src="$PA/npm/node_modules",dst=/opt/hw/npm/node_modules,ro \
    --mount type=bind,src="$REPO/team-setup",dst=/opt/hw/team,ro \
    $IMG /usr/local/bin/herdr --session $SESS server >/dev/null || exit 1
  for _ in $(seq 1 60); do hx workspace list >/dev/null 2>&1 && break; sleep 0.25; done
  local P; P=$(hx workspace create --cwd "$T/proj" --label $SESS --no-focus | jq -r '.result.root_pane.pane_id')
  echo "lead pane: $P"
  hx agent start lead --kind pi --pane "$P" --timeout 90000 -- --name "$SESS.lead" --model claude-bridge/claude-sonnet-5-5 | head -c 300; echo
  echo "--- team up ($ROLES) inside the container"
  ex env HERDR_SESSION=$SESS bash /opt/hw/team/herdr-team-full.sh up --session $SESS --dir "$T/proj" --roles "$ROLES" 2>&1 | tail -25
}

models() { # the ollama question: which providers does the container's pi know? then with pi-ollama-cloud added
  echo "--- production package set (bridge + intercom)"; ex pi --list-models 2>&1 | awk 'NR==1||/ollama|claude/' | head -8
  settings "pi-claude-bridge pi-intercom pi-ollama-cloud"
  echo "--- + pi-ollama-cloud"; ex pi --list-models 2>&1 | awk 'NR==1||/ollama/' | head -6
  settings "pi-claude-bridge pi-intercom pi-ollama-cloud"
}

status() {
  echo "--- panes/agents"; hx pane list 2>&1 | jq -r '.result.panes[]? | "\(.pane_id) \(.agent // "-") \(.agent_status // "")"' 2>/dev/null | head -12
  echo "--- processes: pi / broker"; ex sh -c 'ps -eo pid,rss,args | grep -E "pi-coding|tsx|broker|node" | grep -v grep | cut -c1-140' | head -20
  echo "--- intercom dir"; ex ls -la /home/agent/.pi/agent/intercom 2>&1 | head
  echo "--- memory / pids"; podman stats --no-stream --format '{{.MemUsage}} pids={{.PIDs}} cpu={{.CPUPerc}}' $NAME
  echo "--- project files written by the script"; ls -la "$T/proj/.herdr-team" 2>&1 | head
}

down() { podman rm -f -t 2 $NAME >/dev/null 2>&1; podman unshare rm -rf "$T" 2>/dev/null; rm -rf "$T"; podman image rm $IMG >/dev/null 2>&1; echo "down"; }

case "$CMD" in up) up;; models) models;; status) status;; down) down;; *) sed -n 2,9p "$0"; exit 2;; esac
