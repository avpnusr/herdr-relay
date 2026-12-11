#!/usr/bin/env bash
# Smoke test of the agent image and entry.sh in ONE throwaway container (name hspike-smoke-<hex>, temp dir, no credentials, no real
# session): the container is started like the product starts it (rootless, --network none, --read-only, --cap-drop=ALL, --init),
# with a stand-in "proxy" (a tiny unix-socket HTTP responder) in the net directory. It proves: the forwarder listens on
# 127.0.0.1:3128 inside, a request through it reaches the responder, herdr serves the session, the container has no route out,
# and entry.sh refuses a bad session name. Everything is removed at the end. Run by the owner or the e2e gate; needs the image.
#   usage: smoke.sh [IMAGE]       default localhost/herdr-webui-agent
set -u
img="${1:-localhost/herdr-webui-agent}"
herdr="$(command -v herdr || true)"; node="$(command -v node || true)"
[ -n "$herdr" ] && [ -n "$node" ] || { echo "smoke: herdr and node must be in PATH" >&2; exit 1; }
podman image exists "$img" || { echo "smoke: image $img not found (run build.sh)" >&2; exit 1; }
t="$(mktemp -d /tmp/hspike-smoke.XXXXXX)"; hex="$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"; c="hspike-smoke-$hex"; fails=0
# shellcheck disable=SC2329  # invoked by the EXIT trap
cleanup() { podman rm -f -t 1 "$c" >/dev/null 2>&1; [ -n "${srv:-}" ] && kill "$srv" 2>/dev/null; podman unshare rm -rf "$t" 2>/dev/null || rm -rf "$t"; }
trap cleanup EXIT
ok() { echo "PASS  $1"; }
bad() { echo "FAIL  $1"; fails=$((fails + 1)); }
mkdir -p "$t/cfg/herdr/sessions/smoke" "$t/net" "$t/home"; chmod 700 "$t" "$t/net"

# the stand-in proxy: a unix-socket HTTP responder in the directory that is mounted at /run/hw/net
"$node" -e 'require("net").createServer((s)=>{s.on("data",()=>{s.end("HTTP/1.1 200 OK\r\nContent-Length: 14\r\nConnection: close\r\n\r\nsmoke-proxy-ok")})}).listen(process.argv[1])' "$t/net/p.sock" &
srv=$!
for _ in $(seq 1 30); do [ -S "$t/net/p.sock" ] && break; sleep 0.1; done

uid="$(id -u)"; gid="$(id -g)"
flags=(--rm --pull=never --init --userns=keep-id --user "$uid:$gid" --network none --cap-drop=ALL --security-opt=no-new-privileges --read-only
  --tmpfs "/tmp:rw,nosuid,nodev" --stop-timeout=10 --memory 512m --cpus 1 --pids-limit 512
  --env HOME=/home/agent --env XDG_CONFIG_HOME=/cfg
  --mount "type=bind,src=$t/cfg/herdr/sessions/smoke,dst=/cfg/herdr/sessions/smoke" --mount "type=bind,src=$t/home,dst=/home/agent"
  --mount "type=bind,src=$herdr,dst=/usr/local/bin/herdr,ro" --mount "type=bind,src=$t/net,dst=/run/hw/net,ro")

podman run -d --name "$c" "${flags[@]}" "$img" /usr/local/bin/entry.sh smoke >/dev/null || { echo "smoke: podman run failed" >&2; exit 1; }
for _ in $(seq 1 50); do [ -S "$t/cfg/herdr/sessions/smoke/herdr.sock" ] && break; sleep 0.2; done

if podman exec "$c" grep -q ' 0100007F:0C38 00000000:0000 0A ' /proc/net/tcp; then ok "forwarder listens on 127.0.0.1:3128"; else bad "forwarder does not listen"; fi
body="$(podman exec "$c" curl -sS -m 5 -x http://127.0.0.1:3128 http://smoke.example/ 2>&1)"
if [ "$body" = "smoke-proxy-ok" ]; then ok "a request through the forwarder reached the unix-socket responder"; else bad "forwarder path: '$body'"; fi
out="$(podman exec "$c" curl -sS -m 4 --noproxy '*' http://192.0.2.1/ 2>&1)"
case "$out" in *"unreachable"*|*"Could not connect"*|*"Couldn't connect"*) ok "no route out of the container (--network none)";; *) bad "unexpected direct network result: $out";; esac
st="$(env -i PATH="$PATH" HOME="$t/hosthome" XDG_CONFIG_HOME="$t/cfg" "$herdr" session list --json 2>/dev/null | "$node" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const x=JSON.parse(s).sessions.find(v=>v.name==="smoke");console.log(x&&x.running?"running":"not-running")}catch{console.log("error")}})')"
if [ "$st" = "running" ]; then ok "herdr serves the session (host CLI sees it running)"; else bad "herdr session state: $st"; fi
podman exec "$c" pkill -x socat >/dev/null 2>&1
restarted=no
for _ in $(seq 1 40); do
  if podman exec "$c" grep -q ' 0100007F:0C38 00000000:0000 0A ' /proc/net/tcp; then restarted=yes; break; fi
  sleep 0.1
done
if [ "$restarted" = yes ]; then ok "a killed forwarder is restarted by entry.sh"; else bad "the forwarder did not come back"; fi
if [ "$(podman exec "$c" id -u)" = "$uid" ]; then ok "runs as the host uid ($uid)"; else bad "wrong uid"; fi
if [ "$(podman exec "$c" sh -c 'grep CapEff /proc/self/status | tr -d "[:space:]"')" = "CapEff:0000000000000000" ]; then ok "no capabilities"; else bad "capabilities present"; fi
if podman exec "$c" jq --version >/dev/null 2>&1; then ok "jq is installed"; else bad "jq is missing"; fi
if podman exec "$c" test -x /usr/local/bin/team-run.sh; then ok "team-run.sh is installed and executable"; else bad "team-run.sh is missing or not executable"; fi
if [ "$(podman image inspect "$img" --format '{{index .Config.Labels "herdr-webui.image-rev"}}' 2>/dev/null)" = 2 ]; then ok "image label herdr-webui.image-rev=2"; else bad "image label herdr-webui.image-rev is not 2"; fi
podman rm -f -t 2 "$c" >/dev/null 2>&1
podman run --rm --name "$c-bad" "${flags[@]}" "$img" /usr/local/bin/entry.sh '../x' >/dev/null 2>&1
rc=$?
if [ "$rc" = 2 ]; then ok "entry.sh refuses a bad session name (exit 2)"; else bad "bad session name was not refused with exit 2 (rc $rc)"; fi
[ "$fails" -eq 0 ] && echo "smoke: all passed" || echo "smoke: $fails failed"
exit "$fails"
