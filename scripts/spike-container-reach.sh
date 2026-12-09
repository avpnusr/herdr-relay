#!/bin/bash
# SPIKE [lc35] S1.2: how can the HOST reach a container's herdr socket without ever following a path the container controls?
# Reproduces docs/spike-container-isolation.md section "S1.2": the absolute-symlink escape, the lstat->connect race, the O_PATH pin,
# the pinned hard-link synthetic root, and the `herdr session stop` symlink danger. Everything is THROWAWAY:
# one temp dir /tmp/hspike-reach.*, a second host herdr session `tgt` with its OWN config root (the "host target"), a container
# hspike-reach-<hex> started like the product unit would (read-only rootfs, cap-drop ALL, no-new-privileges, --init, no network),
# no credentials, no real session is touched. Needs: podman (rootless), systemd --user, node >= 22, python3, the herdr binary.
#   usage: scripts/spike-container-reach.sh [run]     (builds the small image localhost/hspike-base when missing; removes everything at the end)
set -u
HB=$(command -v herdr) || { echo "herdr not found" >&2; exit 1; }
T=$(mktemp -d /tmp/hspike-reach.XXXXXX); chmod 700 "$T"; HEX=$(openssl rand -hex 4); CU=hspike-reach-$HEX
BUILT_IMAGE=0
cleanup() {
  systemctl --user stop "$CU.service" >/dev/null 2>&1; podman rm -f -t 1 "$CU" >/dev/null 2>&1
  env -i PATH="$PATH" HOME="$T/hosthome" XDG_CONFIG_HOME="$T/hostcfg" herdr session stop tgt --json >/dev/null 2>&1
  [ "$BUILT_IMAGE" = 1 ] && podman image rm localhost/hspike-base >/dev/null 2>&1
  rm -rf "$T"
}
trap cleanup EXIT
if ! podman image exists localhost/hspike-base; then
  printf 'FROM docker.io/library/debian:13-slim\nRUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends bash procps python3-minimal util-linux >/dev/null && rm -rf /var/lib/apt/lists/* && useradd -u 1000 -m -s /bin/bash agent\n' > "$T/Containerfile"
  podman build -q -t hspike-base -f "$T/Containerfile" "$T" >/dev/null && BUILT_IMAGE=1
fi
mkdir -p "$T"/{hosthome,hostcfg/herdr/sessions/tgt,cfg/herdr/sessions/c1,synth/herdr/sessions}; chmod 700 "$T/hostcfg" "$T/cfg" "$T/synth"
H() { env -i PATH="$PATH" HOME="$T/hosthome" LANG=C.UTF-8 XDG_CONFIG_HOME="$1" herdr "${@:2}"; }

# ---- helpers (node + python), written next to the experiment ------------------------------------------------------
cat > "$T/probe.mjs" <<'EOF'
import { connect } from "node:net"; import { openSync, fstatSync, closeSync, constants } from "node:fs"; import { lstat } from "node:fs/promises";
export const O_PATH = 0o10000000; // not in fs.constants; open(2) O_PATH: a handle to the path itself, never follows a final symlink with O_NOFOLLOW
export function ask(path, method = "session.snapshot", ms = 3000) { // which herdr server answers? -> its workspace labels
  return new Promise((res) => { const s = connect(path); let b = ""; const t = setTimeout(() => { s.destroy(); res("TIMEOUT"); }, ms); s.setEncoding("utf8");
    s.on("connect", () => s.write(JSON.stringify({ id: "r", method, params: {} }) + "\n"));
    s.on("data", (d) => { b += d; const i = b.indexOf("\n"); if (i < 0) return; clearTimeout(t); s.destroy(); try { const m = JSON.parse(b.slice(0, i)); res(m.error ? "ERR:" + m.error.code : "labels=" + JSON.stringify((m.result?.workspaces ?? m.result?.snapshot?.workspaces ?? []).map((w) => w.label))); } catch { res("PARSE"); } });
    s.on("error", (e) => { clearTimeout(t); res("CONNECT-ERR:" + e.code); }); });
}
export function pin(path) { const fd = openSync(path, O_PATH | constants.O_NOFOLLOW); const st = fstatSync(fd); if (!st.isSocket() || st.uid !== process.getuid()) { closeSync(fd); return { refused: st.isSymbolicLink() ? "symlink" : "notsocket" }; } return { fd, path: `/proc/self/fd/${fd}` }; }
const [mode, p, n] = process.argv.slice(2);
if (mode === "ask") console.log(await ask(p));
if (mode === "lstat-race" || mode === "pin-race") {
  const c = { refused: 0, own: 0, host_target: 0, other: 0 };
  for (let i = 0; i < +n; i++) {
    let target = p;
    if (mode === "lstat-race") { const st = await lstat(p).catch(() => null); if (!st || !st.isSocket()) { c.refused++; continue; } }
    else { let r; try { r = pin(p); } catch { c.refused++; continue; } if (r.refused) { c.refused++; continue; } target = r.path; await new Promise((s) => setImmediate(s)); }
    const a = await ask(target, "session.snapshot", 1500);
    if (a.includes("C1MARK")) c.own++; else if (a.includes("TGTMARK")) c.host_target++; else c.other++;
  }
  console.log(JSON.stringify(c));
}
EOF
cat > "$T/swap.py" <<'EOF'
# runs INSIDE the container as the agent: flips herdr.sock between the real socket (a hard link) and an ABSOLUTE symlink to a host path
import os, sys, time
d, tgt, secs = sys.argv[1], sys.argv[2], float(sys.argv[3]); os.chdir(d)
if not os.path.exists("keep.sock"): os.link("herdr.sock", "keep.sock")
end = time.time() + secs; n = 0
while time.time() < end:
    try: os.unlink("lnk")
    except FileNotFoundError: pass
    os.symlink(tgt, "lnk"); os.rename("lnk", "herdr.sock")
    try: os.unlink("tmp.sock")
    except FileNotFoundError: pass
    os.link("keep.sock", "tmp.sock"); os.rename("tmp.sock", "herdr.sock"); n += 1
print("swaps", n)
EOF
cat > "$T/mklink.py" <<'EOF'
# host side: build the synthetic config root. linkat(AT_SYMLINK_FOLLOW) of the PINNED fd: the new name is the pinned inode, never a path the container controls
import os, stat, sys
src, dst = sys.argv[1], sys.argv[2]; os.makedirs(dst, mode=0o700, exist_ok=True)
for name in ("herdr.sock", "herdr-client.sock"):
    fd = os.open(f"{src}/{name}", os.O_PATH | os.O_NOFOLLOW); st = os.fstat(fd)
    assert stat.S_ISSOCK(st.st_mode) and st.st_uid == os.getuid(), f"{name} is not our socket"
    try: os.unlink(f"{dst}/{name}")
    except FileNotFoundError: pass
    os.link(f"/proc/self/fd/{fd}", f"{dst}/{name}", follow_symlinks=True); os.close(fd)
EOF

cp "$T/swap.py" "$T/cfg/herdr/sessions/c1/swap.py"
# ---- host target + container ----------------------------------------------------------------------------------------
(env -i PATH="$PATH" HOME="$T/hosthome" LANG=C.UTF-8 XDG_CONFIG_HOME="$T/hostcfg" setsid herdr --session tgt server >"$T/tgt.log" 2>&1 &); sleep 3
H "$T/hostcfg" --session tgt workspace create --cwd /tmp --label TGTMARK --no-focus >/dev/null
systemd-run --user --collect --quiet --unit="$CU.service" --property=KillMode=control-group --property=TimeoutStopSec=20 -- \
  podman run --rm --pull=never --init --name "$CU" --userns=keep-id --user 1000:1000 --network none --cap-drop=ALL --security-opt=no-new-privileges \
  --read-only --tmpfs /tmp:rw,nosuid,nodev --stop-timeout=10 \
  --mount "type=bind,src=$T/cfg/herdr/sessions/c1,dst=/cfg/herdr/sessions/c1" --mount "type=bind,src=$HB,dst=/usr/local/bin/herdr,ro" \
  -e HOME=/tmp -e XDG_CONFIG_HOME=/cfg localhost/hspike-base /usr/local/bin/herdr --session c1 server
for _ in $(seq 1 80); do [ -S "$T/cfg/herdr/sessions/c1/herdr-client.sock" ] && break; sleep 0.2; done; sleep 0.5
H "$T/cfg" --session c1 workspace create --cwd /tmp --label C1MARK --no-focus >/dev/null   # setup only (no attacker yet)
INIT=$(podman inspect "$CU" --format '{{.State.Pid}}'); SOCK=$T/cfg/herdr/sessions/c1/herdr.sock; TGT=$T/hostcfg/herdr/sessions/tgt/herdr.sock
say() { printf '%-92s %s\n' "$1" "$2"; }
echo "== baseline"; say "host path -> container server" "$(node "$T/probe.mjs" ask "$SOCK")"; say "/proc/<init>/root path -> container server" "$(node "$T/probe.mjs" ask "/proc/$INIT/root/cfg/herdr/sessions/c1/herdr.sock")"
echo "== (1) the escape: the container (uid 1000) replaces herdr.sock with an ABSOLUTE symlink to a HOST path"
podman exec "$CU" sh -c "cd /cfg/herdr/sessions/c1 && ln -f herdr.sock keep.sock && rm herdr.sock && ln -s $TGT herdr.sock"
say "connect through the host path (expect TGTMARK = host target reached)" "$(node "$T/probe.mjs" ask "$SOCK")"
say "connect through /proc/<init>/root/... (expect TGTMARK: NOT a chroot)" "$(node "$T/probe.mjs" ask "/proc/$INIT/root/cfg/herdr/sessions/c1/herdr.sock")"
podman exec "$CU" sh -c "cd /cfg/herdr/sessions/c1 && rm herdr.sock && ln -s ../../../../../../../../$TGT herdr.sock"
say "RELATIVE symlink through /proc/<init>/root/... (expect ENOENT: relative links stay inside)" "$(node "$T/probe.mjs" ask "/proc/$INIT/root/cfg/herdr/sessions/c1/herdr.sock")"
podman exec "$CU" sh -c "cd /cfg/herdr/sessions/c1 && rm herdr.sock && ln keep.sock herdr.sock"
echo "== (2) lstat-then-connect vs the pin, while the container flips the name 1M times"
podman exec -d "$CU" python3 /cfg/herdr/sessions/c1/swap.py /cfg/herdr/sessions/c1 "$TGT" 20; sleep 1
say "lstat check then connect, 150 iterations ({refused, own, host_target})" "$(node "$T/probe.mjs" lstat-race "$SOCK" 150)"
say "O_PATH|O_NOFOLLOW pin + fstat + connect(/proc/self/fd/N), 150 iterations" "$(node "$T/probe.mjs" pin-race "$SOCK" 150)"
for _ in $(seq 1 40); do podman exec "$CU" pgrep -f swap.py >/dev/null 2>&1 || break; sleep 1; done; podman exec "$CU" sh -c "cd /cfg/herdr/sessions/c1 && rm -f herdr.sock lnk tmp.sock && ln keep.sock herdr.sock"
echo "== (3) hard-linked synthetic root: the CLI works for every subcommand with XDG_CONFIG_HOME=<synth> --session c1"
python3 "$T/mklink.py" "$T/cfg/herdr/sessions/c1" "$T/synth/herdr/sessions/c1"
say "pane list" "$(H "$T/synth" --session c1 pane list | head -c 90)"
say "workspace list labels" "$(H "$T/synth" --session c1 workspace list | python3 -c 'import sys,json; print([w["label"] for w in json.load(sys.stdin)["result"]["workspaces"]])')"
say "terminal session observe (frames)" "$(timeout 3 env -i PATH="$PATH" HOME="$T/hosthome" XDG_CONFIG_HOME="$T/synth" herdr --session c1 terminal session observe w1:p1 --cols 80 --rows 10 2>/dev/null | head -1 | cut -c1-60)"
say "HERDR_SOCKET_PATH=/proc/self/fd/N for terminal session (expect failure: -client.sock derived)" "$(timeout 5 env -i PATH="$PATH" HERDR_SOCKET_PATH=/proc/self/fd/0 XDG_CONFIG_HOME=/nonexistent herdr terminal session observe w1:p1 2>&1 </dev/null | head -c 100 | tr '\n' ' ')"
echo "== (4) DANGER: herdr session stop <name> on a container-controlled dir follows a planted symlink"
mkdir -p "$T/cfg/herdr/sessions/c2"; ln -s "$TGT" "$T/cfg/herdr/sessions/c2/herdr.sock"
say "session list says c2 is" "$(H "$T/cfg" session list --json | python3 -c 'import sys,json; print([("running" if s["running"] else "stopped") for s in json.load(sys.stdin)["sessions"] if s["name"]=="c2"])')"
H "$T/cfg" session stop c2 --json >/dev/null 2>&1
say "after 'herdr session stop c2' the HOST target session tgt is" "$(H "$T/hostcfg" session list --json | python3 -c 'import sys,json; print([("running" if s["running"] else "STOPPED") for s in json.load(sys.stdin)["sessions"] if s["name"]=="tgt"])')"
echo "== done (cleanup runs now)"
