#!/bin/bash
# The container's entry point: `entry.sh <session name>` (the run template passes exactly that). It starts the in-container
# forwarder 127.0.0.1:3128 -> the per-session policy proxy's unix socket (the container has no network of its own), then
# replaces itself with the herdr server of the session. Reads and echoes nothing secret: the credentials already are in the
# environment podman gave the container, and this script never prints the environment.
set -eu

name="${1-}"
# the session-name rule of src/server/ids.ts: starts alphanumeric, then [A-Za-z0-9._-], at most 64 characters, no ".."
if ! [[ "$name" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ ]] || [[ "$name" == *..* ]]; then
  echo "entry: invalid session name" >&2
  exit 2
fi

# the forwarder is restarted when it dies (a crashed socat would otherwise silently cut the session off from its allowlisted network)
while :; do
  socat TCP-LISTEN:3128,fork,bind=127.0.0.1,reuseaddr UNIX-CONNECT:/run/hw/net/p.sock || true
  sleep 1
done &
fwd=$!

# wait up to 10 s (polling every 0.1 s, so a healthy start returns at once) until the forwarder LISTENS on 127.0.0.1:3128
# (0100007F:0C38, state 0A) without connecting to it; the window also covers one supervisor restart (1 s) on a loaded host
ready=0
tries=0
while [ "$tries" -lt 100 ]; do
  if ! kill -0 "$fwd" 2>/dev/null; then
    echo "entry: the proxy forwarder supervisor exited" >&2
    exit 1
  fi
  if grep -q ' 0100007F:0C38 00000000:0000 0A ' /proc/net/tcp 2>/dev/null; then
    ready=1
    break
  fi
  sleep 0.1
  tries=$((tries + 1))
done
if [ "$ready" != 1 ]; then
  kill "$fwd" 2>/dev/null || true
  echo "entry: the proxy forwarder did not start" >&2
  exit 1
fi

exec /usr/local/bin/herdr --session "$name" server
