#!/bin/bash
# Spike [lc41] T0: the facts the setup wizard plan depends on, measured on THIS host. THROWAWAY: everything lives under
# $HOME/.cache/hw-spike-setup (removed at the end, also on error), a throwaway COPY of the repo for the build (the main checkout's dist/web
# is served by the live service and is never touched), no podman container (only `podman info`), no secret printed (field names only).
#   usage: scripts/spike-setup-wizard.sh      prints `R:` result lines
set -u
REPO=$(cd "$(dirname "$0")/.." && pwd)
W=$HOME/.cache/hw-spike-setup
NODE=$(command -v node)
R() { echo "R: $*"; }
DPID=""
cleanup() {
  [ -n "$DPID" ] && kill "$DPID" 2>/dev/null
  pkill -f "^sleep 24$" 2>/dev/null   # a detached grandchild of step a4, if it is still around
  rm -rf "$W"
}
trap cleanup EXIT
rm -rf "$W"; mkdir -p "$W"

# ------------------------------------------------------------------------------------------------------------------------------ (a) + (e) flock
echo "=== (a) flock in the door, exec node, the lock follows the child"
R "command -v flock: $(command -v flock) ; $(flock --version 2>&1 | head -1)"
mkdir -p "$W/a"
LOCK=$W/a/.setup.lock
cat > "$W/a/door.sh" <<'EOF'
#!/bin/bash
# the door: take the lock on fd 9, export the marker, exec node (no fork: the fd and the pid are the child's)
exec 9>"$1" || exit 6
flock -n 9 || exit 7
export HERDR_SETUP_LOCK_FD=9
exec "$2" "${@:3}"
EOF
cat > "$W/a/child.mjs" <<'EOF'
import { readlinkSync, writeFileSync, fstatSync, closeSync } from "node:fs";
import { spawn } from "node:child_process";
const mode = process.argv[2];
const out = { pid: process.pid, fd9: (() => { try { return readlinkSync("/proc/self/fd/9"); } catch (e) { return "ERR " + e.code; } })(), env: process.env.HERDR_SETUP_LOCK_FD, isFile: (() => { try { return fstatSync(9).isFile(); } catch { return false; } })() };
if (mode === "grandchild" || mode === "grandchild-closed") {
  if (mode === "grandchild-closed") closeSync(9);
  const c = spawn("sleep", ["24"], { detached: true, stdio: "ignore" }); c.unref(); // default libuv spawn: does a plain inherited fd 9 reach the grandchild?
  out.grandchild = c.pid;
}
writeFileSync(process.argv[3], JSON.stringify(out));
if (mode === "quick") process.exit(0);
setTimeout(() => process.exit(0), 60_000);
EOF
tryflock() { ( exec 8>"$LOCK"; flock -n 8 ) ; echo $?; }   # 0 = we got the lock, 1 = held by somebody
for mode in hold; do
  bash "$W/a/door.sh" "$LOCK" "$NODE" "$W/a/child.mjs" "$mode" "$W/a/out-$mode.json" >/dev/null 2>&1 &
  CP=$!
  for _ in $(seq 1 50); do [ -s "$W/a/out-$mode.json" ] && break; sleep 0.1; done
  R "a1 child saw: $(cat "$W/a/out-$mode.json")"
  R "a1 the door's pid became the child's (exec, no fork): door bash pid $CP is now: $(tr '\0' ' ' < /proc/$CP/cmdline | cut -c1-80)"
  R "a1 /proc/$CP/fd/9 -> $(readlink /proc/$CP/fd/9)"
  R "a1 second flock -n while the child lives: rc=$(tryflock) (1 = refused, as wanted)"
  kill -KILL "$CP"; wait "$CP" 2>/dev/null; sleep 0.3
  R "a2 after SIGKILL of the child: flock -n rc=$(tryflock) (0 = the kernel released it)"
done
bash "$W/a/door.sh" "$LOCK" "$NODE" "$W/a/child.mjs" quick "$W/a/out-quick.json" >/dev/null 2>&1; R "a3 door exit code after a normal child exit: $? ; flock -n afterwards rc=$(tryflock)"
bash "$W/a/door.sh" "$LOCK" "$NODE" "$W/a/child.mjs" hold "$W/a/out-h2.json" >/dev/null 2>&1 &
H2=$!; sleep 0.6
bash "$W/a/door.sh" "$LOCK" "$NODE" "$W/a/child.mjs" quick "$W/a/out-q3.json" >/dev/null 2>&1; R "a3b a second door while the first holds the lock: exit code $? (7 = flock -n refused, as wanted)"
kill -KILL "$H2"; wait "$H2" 2>/dev/null
# a4: the lock follows the FD, so a grandchild that inherited fd 9 keeps the lock after the child died
for mode in grandchild grandchild-closed; do
  bash "$W/a/door.sh" "$LOCK" "$NODE" "$W/a/child.mjs" "$mode" "$W/a/out-$mode.json" >/dev/null 2>&1 &
  CP=$!
  for _ in $(seq 1 50); do [ -s "$W/a/out-$mode.json" ] && break; sleep 0.1; done
  GC=$(sed -n 's/.*"grandchild":\([0-9]*\).*/\1/p' "$W/a/out-$mode.json")
  R "a4 $mode: grandchild pid $GC has fd 9: $(ls -l /proc/$GC/fd/9 2>&1 | sed 's/.*-> //; s/.*cannot access.*/NO fd 9/')"
  kill -KILL "$CP"; wait "$CP" 2>/dev/null; sleep 0.3
  R "a4 $mode: after SIGKILL of the child (grandchild alive: $(kill -0 "$GC" 2>/dev/null && echo yes || echo no)): flock -n rc=$(tryflock) (0 = released although the grandchild lives; 1 would mean the grandchild inherited fd 9)"
  kill "$GC" 2>/dev/null; sleep 0.3
done
# a5: a child of the DOOR itself (bash, before the exec: e.g. the pull phase's git) DOES inherit fd 9 and outlives the door
bash -c 'exec 9>"$1"; flock -n 9; (sleep 24 &) ; exit 0' _ "$LOCK"; sleep 0.3
R "a5 a background child started by the door before its exec/exit keeps the lock after the door is gone: flock -n rc=$(tryflock) (1 = still held: start door-side children with 9>&-)"
pkill -f "^sleep 24$" 2>/dev/null; sleep 0.3
R "a5b after that child ended: flock -n rc=$(tryflock)"
echo "=== (e) readlink shape"
exec 9>"$LOCK"; flock -n 9
R "e1 readlink /proc/self/fd/9 of the flock'd file: $(readlink /proc/self/fd/9) ; ends with /.setup.lock: $([[ "$(readlink /proc/self/fd/9)" == */.setup.lock ]] && echo yes || echo no)"
rm -f "$LOCK"
R "e2 the lock file deleted while held: readlink -> '$(readlink /proc/self/fd/9)' (a '(deleted)' suffix breaks a strict ends-with check: refuse, which is the safe direction)"
exec 9>&-

# ------------------------------------------------------------------------------------------------------------------------------ (b) staged build
echo "=== (b) vite build into dist/web.next in a throwaway COPY"
C=$W/repo
mkdir -p "$C"
git -C "$REPO" archive HEAD | tar -x -C "$C"
ln -s "$REPO/node_modules" "$C/node_modules"
mkdir -p "$C/dist/web"; echo sentinel > "$C/dist/web/SENTINEL"; echo "<!--old-->" > "$C/dist/web/index.html"
BEFORE=$(cd "$C/dist/web" && find . -type f | sort | xargs sha256sum | sha256sum | cut -c1-16)
( cd "$C" && npm run build -- --outDir ../dist/web.next > "$W/build.log" 2>&1 ); BRC=$?
R "b1 npm run build -- --outDir ../dist/web.next: rc=$BRC ; $(grep -iE 'warn|outDir|empty' "$W/build.log" | head -3 | tr '\n' '|' | cut -c1-240)"
R "b2 dist/web.next/index.html exists: $([ -s "$C/dist/web.next/index.html" ] && echo yes || echo NO) ; files: $(cd "$C/dist/web.next" 2>/dev/null && find . -type f | wc -l) ; assets dir: $([ -d "$C/dist/web.next/assets" ] && echo yes || echo no)"
AFTER=$(cd "$C/dist/web" && find . -type f | sort | xargs sha256sum | sha256sum | cut -c1-16)
R "b3 the old dist/web untouched (sentinel + index.html + tree hash equal): $([ "$BEFORE" = "$AFTER" ] && [ -f "$C/dist/web/SENTINEL" ] && echo yes || echo NO)"
R "b4 the staged index.html references relative assets (base ./): $(grep -o 'src="[^"]*"' "$C/dist/web.next/index.html" | head -1)"
R "b5 the live checkout's dist/web mtime unchanged by this spike (we never built there): $(stat -c %y "$REPO/dist/web/index.html" 2>/dev/null | cut -c1-19)"

# ------------------------------------------------------------------------------------------------------------------------------ (c) hardened pull
echo "=== (c) git -c protocol.file.allow=never pull --ff-only"
G=$W/c; mkdir -p "$G"
GITC=(git -c user.name=t -c user.email=t@t.invalid -c commit.gpgsign=false)
"${GITC[@]}" init -q -b main "$G/src"; ( cd "$G/src" && echo 1 > f && "${GITC[@]}" add f && "${GITC[@]}" commit -q -m one )
git clone -q --bare "$G/src" "$G/remote.git"
git clone -q "$G/remote.git" "$G/work"     # a plain local-path remote (remote.origin.url = a path)
( cd "$G/src" && echo 2 >> f && "${GITC[@]}" commit -q -am two && git push -q "$G/remote.git" main )
R "c0 git version: $(git --version); remote.origin.url of the clone: $(git -C "$G/work" config remote.origin.url | sed "s#$W#<W>#")"
OUT=$(cd "$G/work" && git -c protocol.file.allow=never pull --ff-only 2>&1); RC=$?
R "c1 local-path remote with protocol.file.allow=never: rc=$RC ; $(echo "$OUT" | head -2 | tr '\n' '|' | sed "s#$W#<W>#g" | cut -c1-200)"
OUT=$(cd "$G/work" && git pull --ff-only 2>&1); RC=$?
R "c1b the same pull WITHOUT the hardening (control): rc=$RC ; $(echo "$OUT" | tail -1 | cut -c1-100)"
( cd "$G/work" && git reset -q --hard HEAD~1 )   # back one commit so the daemon pull has something to fetch
R "c2 git daemon present: $(git help -a 2>/dev/null | grep -c '^ *daemon ') ; $(ls /usr/lib/git-core/git-daemon 2>/dev/null)"
PORT=$((20000 + RANDOM % 20000))
git daemon --export-all --base-path="$G" --listen=127.0.0.1 --port="$PORT" --reuseaddr "$G" >/dev/null 2>&1 &
DPID=$!
for _ in $(seq 1 30); do (exec 3<>/dev/tcp/127.0.0.1/$PORT) 2>/dev/null && break; sleep 0.1; done
git -C "$G/work" remote set-url origin "git://127.0.0.1:$PORT/remote.git"
OUT=$(cd "$G/work" && GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null git -c core.hooksPath=/dev/null -c core.fsmonitor=false -c protocol.file.allow=never pull --ff-only 2>&1); RC=$?
R "c3 git://127.0.0.1:<port> via git daemon --export-all --base-path, with the full hardening: rc=$RC ; head: $(git -C "$G/work" log --oneline | head -2 | tr '\n' '|') ; $(echo "$OUT" | tail -2 | tr '\n' '|' | cut -c1-160)"
R "c4 the range the wizard prints: $(git -C "$G/work" log --oneline HEAD~1..HEAD | head -1)"
kill "$DPID" 2>/dev/null; DPID=""

# ------------------------------------------------------------------------------------------------------------------------------ (d) host facts
echo "=== (d) host facts"
R "d1 herdr --version: '$(herdr --version 2>&1 | head -1)' (rc $?)"
R "d2 systemctl --user is-system-running: '$(systemctl --user is-system-running 2>&1 | head -1)' (rc $(systemctl --user is-system-running >/dev/null 2>&1; echo $?))"
R "d3 loginctl show-user \$USER -p Linger: '$(loginctl show-user "$USER" -p Linger 2>&1 | head -1)'"
if command -v getenforce >/dev/null 2>&1; then R "d4 getenforce: $(getenforce 2>&1)"; else R "d4 getenforce: absent (command -v rc=$(command -v getenforce >/dev/null 2>&1; echo $?)); the wizard treats a missing getenforce as no SELinux"; fi
PI=$(podman info --format json 2>/dev/null)
R "d5 podman info host.security.rootless = $(echo "$PI" | jq -c '.host.security.rootless'); host.ociRuntime.name = $(echo "$PI" | jq -c '.host.ociRuntime.name'); version first line = $(echo "$PI" | jq -c '.host.ociRuntime.version | split("\n")[0]'); host.cgroupManager = $(echo "$PI" | jq -c '.host.cgroupManager'); version.Version = $(echo "$PI" | jq -c '.version.Version')"
CL=$(command -v claude); CLR=$(readlink -f "$CL")
R "d6 claude: command -v -> $CL ; realpath -> $CLR ; first 4 bytes: $(head -c4 "$CLR" | od -An -tx1 | tr -s ' ') (7f 45 4c 46 = ELF)"
mkdir -p "$W/d"; printf '#!/usr/bin/env node\nconsole.log(1)\n' > "$W/d/claude-shim"
R "d7 an npm-style JS shim (a #! script): first 4 bytes $(head -c4 "$W/d/claude-shim" | od -An -tx1 | tr -s ' ') ; the real npm launcher $(readlink -f "$(command -v npm)" | sed "s#$HOME#~#"): $(head -c4 "$(readlink -f "$(command -v npm)")" | od -An -tx1 | tr -s ' ')"
R "d8 the real claude is a single ELF file: $(stat -c '%F, mode %a, size %s' "$CLR"); is it a symlink chain: $([ "$CL" = "$CLR" ] && echo no || echo "yes ($CL -> $CLR)")"
R "d9 node: $NODE $($NODE --version); bash $BASH_VERSION; flock from util-linux: $(flock --version 2>&1 | head -1)"
echo "=== done; cleanup runs now"
