#!/bin/bash
# Spike [lc40] T0: can the web UI start a team with a server-built `podman exec` from its own systemd unit?
# THROWAWAY: names hspike-exec-*, work dir /tmp/hspike-exec, --network none, FAKE credentials only, nothing of the real
# herdr config, the real herdr sessions or herdr-webui.service is touched. Needs the image (default: localhost/hspike-exec-agent,
# a copy of what deploy/containers/build.sh builds; override with IMG=...). The image only has to contain bash, procps, coreutils.
#   usage: scripts/spike-container-exec.sh run | down      (run = steps 1-5 with a cleanup trap, prints "R:" result lines)
set -u
CMD=${1:-}
IMG=${IMG:-localhost/hspike-exec-agent}
W=/tmp/hspike-exec; CTR=hspike-exec-c; CUNIT=hspike-exec-ctr
UIDG="$(id -u):$(id -g)"
PODMAN=$(command -v podman); NODE=$(command -v node)
# the service's properties (spec 4.1 "What a web-UI restart does")
PROPS=(-p NoNewPrivileges=yes -p KillMode=control-group -p TasksMax=64 --collect)
n=0
# run a command in a transient user unit like the service, wait, propagate its exit code and stdout
export HSPIKE_CMD=; export HSPIKE_LINGER=0 HSPIKE_BOUND=30000
inunit() { n=$((n+1)); systemd-run --user --wait --quiet -P -E HSPIKE_CMD -E HSPIKE_LINGER -E HSPIKE_BOUND "${PROPS[@]}" --unit "hspike-exec-u$n-$$" -- "$@"; }
ctrx() { "$PODMAN" exec --user "$UIDG" "$ID" "$@"; }       # same argv shape the app builds (minus team-run.sh)
now() { date +%s%N; }
ms() { echo $(( ($2 - $1) / 1000000 )); }
R() { echo "R: $*"; }

down() {
  systemctl --user stop "$CUNIT.service" >/dev/null 2>&1
  for u in $(systemctl --user list-units 'hspike-exec-*' --all --no-legend 2>/dev/null | awk '{print $1}' | grep -E '^hspike-exec-'); do
    systemctl --user stop "$u" >/dev/null 2>&1; systemctl --user reset-failed "$u" >/dev/null 2>&1
  done
  "$PODMAN" rm -f -t 1 "$CTR" >/dev/null 2>&1
  "$PODMAN" image rm hspike-exec-label >/dev/null 2>&1
  rm -rf "$W"
}

start_ctr() {
  # the container runs in ITS OWN unit (like the production container unit), the exec runs in another
  systemd-run --user --quiet --collect --unit "$CUNIT" "$PODMAN" run --rm --pull=never --init --name "$CTR" \
    --userns=keep-id --user "$UIDG" --network none --cap-drop=ALL --security-opt=no-new-privileges --read-only \
    --tmpfs /tmp:rw,nosuid,nodev --stop-timeout=10 --memory 1g --memory-swap 1g --cpus 1 --pids-limit 512 \
    --ulimit nofile=4096:4096 --env-file "$W/env" \
    --env HOME=/home/agent --env SHELL=/bin/bash --env XDG_CONFIG_HOME=/cfg \
    --env HTTP_PROXY=http://127.0.0.1:3128 --env HTTPS_PROXY=http://127.0.0.1:3128 --env ALL_PROXY=http://127.0.0.1:3128 \
    --env NO_PROXY=127.0.0.1,localhost --env NODE_USE_ENV_PROXY=1 --env SSH_AUTH_SOCK=/run/hw/agent/agent.sock \
    --env 'NODE_OPTIONS=--disable-warning=UNDICI-EHPA' --env 'GIT_SSH_COMMAND=ssh -o ProxyCommand="socat - PROXY:127.0.0.1:%h:%p,proxyport=3128"' \
    "$IMG" /bin/sleep infinity || return 1
  for _ in $(seq 1 60); do ID=$("$PODMAN" inspect -f '{{.Id}}' "$CTR" 2>/dev/null) && [ ${#ID} = 64 ] && return 0; sleep 0.25; done
  return 1
}

# ---- node helper: the exec client exactly like the planned runner (spawn, stdio ignore, detached, resolve on 'exit')
mk_helper() {
  mkdir -p "$W/node"
  cat > "$W/node/helper.mjs" <<'EOF'
import { spawn } from "node:child_process";
// argv: podman id uid:gid mode [sig] ; the in-container command is in env HSPIKE_CMD
const [podman, id, user, mode, sig] = process.argv.slice(2);
const t0 = Date.now();
const c = spawn(podman, ["exec", "--user", user, id, "/bin/bash", "-c", process.env.HSPIKE_CMD], { stdio: "ignore", detached: true });
const out = { pid: c.pid };
c.on("exit", (code, signal) => { out.exitAtNs = BigInt(Date.now()) * 1000000n; out.exit = Date.now() - t0; out.code = code; out.signal = signal; });
c.on("close", () => { out.close = Date.now() - t0; });
const done = (ms) => setTimeout(() => { console.log(JSON.stringify(out, (k, v) => typeof v === "bigint" ? String(v) : v)); process.exit(0); }, ms);
if (mode === "wait") {                 // wait for 'exit' (and a little longer to see whether 'close' ever follows)
  c.on("exit", () => done(Number(process.env.HSPIKE_LINGER ?? 0)));
  setTimeout(() => { out.bound = true; try { process.kill(-c.pid, "SIGKILL"); } catch {} done(500); }, Number(process.env.HSPIKE_BOUND ?? 30000));
} else if (mode === "kill") {          // signal the client's process GROUP after 2 s, time until 'exit'
  setTimeout(() => { out.killedAt = Date.now() - t0; process.kill(-c.pid, sig); }, 2000);
  c.on("exit", () => { out.sinceKill = out.exit - out.killedAt; done(Number(process.env.HSPIKE_LINGER ?? 0)); });
  setTimeout(() => { out.bound = true; done(0); }, Number(process.env.HSPIKE_BOUND ?? 12000));
}
EOF
}
helper() { # $1 mode, $2 sig, $3 linger ms, $4 bound ms ; HSPIKE_CMD from caller
  HSPIKE_LINGER=${3:-0} HSPIKE_BOUND=${4:-30000} inunit "$NODE" "$W/node/helper.mjs" "$PODMAN" "$ID" "$UIDG" "$1" "${2:-}"
}

run() {
  trap down EXIT
  down; mkdir -p "$W"; chmod 700 "$W"
  printf 'CLAUDE_CODE_OAUTH_TOKEN=fake-token-0000\nOLLAMA_API_KEY=fake-ollama-0000\n' > "$W/env"; chmod 600 "$W/env"
  "$PODMAN" image exists "$IMG" || { echo "image $IMG missing"; exit 2; }
  mk_helper
  start_ctr || { echo "container did not start"; exit 2; }
  R "versions: $("$PODMAN" --version) | $(systemd-run --version | head -1) | node $("$NODE" --version)"
  R "container id: ${#ID} chars, running=$("$PODMAN" inspect -f '{{.State.Running}}' "$CTR")"

  echo "=== STEP 1: exec from a transient unit (NoNewPrivileges, KillMode=control-group, TasksMax=64) + exit codes"
  t=$(now); out=$(inunit "$PODMAN" exec --user "$UIDG" "$ID" /bin/bash -c 'echo hello $(id -u):$(id -g) $HOME'); rc=$?; t2=$(now)
  R "step1 exec ok: rc=$rc out='$out' wall=$(ms "$t" "$t2")ms (cold client from a unit)"
  for i in 1 2 3; do t=$(now); inunit "$PODMAN" exec --user "$UIDG" "$ID" /bin/true; t2=$(now); echo -n "$(ms "$t" "$t2") "; done > "$W/lat"
  R "step1 exec latency (true, 3 runs, ms): $(cat "$W/lat")"
  code() { # $1 label, rest = in-container argv
    local l=$1; shift; inunit "$PODMAN" exec --user "$UIDG" "$ID" "$@" >/dev/null 2>&1; R "exit-code $l -> $?"; }
  code "exit 0"                       /bin/bash -c 'exit 0'
  code "exit 3"                       /bin/bash -c 'exit 3'
  code "timeout -s TERM -k 2 1 sleep 30 (TERM honoured)" /usr/bin/timeout -s TERM -k 2 1 /bin/sleep 30
  code "timeout -s TERM -k 1 1 (TERM ignored -> KILL)"   /usr/bin/timeout -s TERM -k 1 1 /bin/bash -c 'trap "" TERM; while :; do sleep 0.2; done'
  code "inner SIGKILL (kill -9 \$\$)"  /bin/bash -c 'kill -9 $$'
  code "missing binary"               /usr/local/bin/does-not-exist
  code "not executable (mode 0644)"   /bin/bash -c 'x=/tmp/noexec.sh; echo hi > $x; chmod 644 $x; exec $x'
  code "directory as binary"          /tmp
  inunit "$PODMAN" exec --user "$UIDG" "0000000000000000000000000000000000000000000000000000000000000000" /bin/true >/dev/null 2>&1; R "exit-code unknown container id -> $?"
  inunit "$PODMAN" exec --user 4242:4242 "$ID" /bin/true >/dev/null 2>&1; R "exit-code --user 4242:4242 (no passwd entry) -> $?"
  inunit "$PODMAN" exec --user "$UIDG" "$ID" /bin/true x >/dev/null 2>&1; R "exit-code true with extra arg -> $?"

  echo "=== STEP 2: exec client (node spawn, stdio ignore) vs an in-container grandchild that keeps the pipes open"
  ctrx /bin/bash -c 'rm -f /tmp/main_end*'
  # in-container: the main process writes its absolute end time (ns); the client writes its absolute exit time (JSON exitAtNs); delay = difference
  delay() { local j=$1 m=$2; echo "$(( ($(echo "$j" | jq -r .exitAtNs) - m) / 1000000 ))"; }
  HSPIKE_CMD='sleep 20 & echo started; sleep 1; date +%s%N > /tmp/main_end_A'
  outA=$(helper wait "" 2000 30000); mA=$(ctrx /bin/cat /tmp/main_end_A)
  R "step2 A grandchild keeps stdout/stderr open (sleep 20 &): client exit minus in-container main end = $(delay "$outA" "$mA") ms; client exit code/signal: $(echo "$outA" | jq -c '[.code,.signal]'); 'close' event at $(echo "$outA" | jq .close) ms vs exit at $(echo "$outA" | jq .exit) ms"
  HSPIKE_CMD='sleep 20 >/dev/null 2>&1 </dev/null & sleep 1; date +%s%N > /tmp/main_end_B'
  outB=$(helper wait "" 2000 30000); mB=$(ctrx /bin/cat /tmp/main_end_B)
  R "step2 B grandchild redirected: client exit minus main end = $(delay "$outB" "$mB") ms; close at $(echo "$outB" | jq .close) ms vs exit at $(echo "$outB" | jq .exit) ms"
  R "step2 grandchildren still alive in the container after the client exited (A+B): $(ctrx /bin/bash -c 'ps -eo args | grep "^sleep 20" | grep -v grep | wc -l')"
  ctrx /usr/bin/pkill -f 'sleep 20'; sleep 1
  HSPIKE_CMD='exec sleep 20'; outC=$(helper wait "" 0 4000)
  R "step2 C main never ends, hard bound 4 s: the runner kills the client's process group with SIGKILL: $outC"
  R "step2 C in-container sleep after the client was killed: $(ctrx /bin/bash -c 'ps -eo args | grep "^sleep 20" | grep -v grep | wc -l') (measured after the helper's unit ended: the unit's TERM to conmon killed it, see step 3a)"
  ctrx /usr/bin/pkill -f 'sleep 20'; sleep 1

  echo "=== STEP 3: web-UI restart simulation (the exec unit is stopped / killed mid-run; shape = team-run.sh: main process is GNU timeout)"
  B64=$(base64 -w0 <<'CH'
echo $$ > /tmp/cpid
for s in HUP TERM INT PIPE QUIT; do trap "echo $s \$(date +%s%N) >> /tmp/sig" $s; done
for i in $(seq 1 100); do sleep 0.2; done
echo fin >> /tmp/fin
CH
)
  ctrx /bin/bash -c "echo $B64 | base64 -d > /tmp/child.sh"
  INNER='exec timeout -s TERM -k 2 8 /bin/bash /tmp/child.sh'          # inner deadline 8 s, kill delay 2 s
  alive() { ctrx /bin/bash -c 'ps -eo args | grep -E "^(timeout -s TERM|/bin/bash /tmp/child.sh|sleep 0.2)" | grep -v grep | wc -l'; }
  report() { # $1 label $2 t_event(ns)
    R "$1: in-container procs at +1s: $(alive)"
    sleep 11
    R "$1: in-container procs at +12s: $(alive); finished-normally marker: $(ctrx /bin/bash -c '[ -e /tmp/fin ] && echo yes || echo no')"
    R "$1: signals the child saw (ms after the event): $(ctrx /bin/cat /tmp/sig 2>/dev/null | awk -v t="$2" '{printf "%s +%d; ", $1, ($2 - t) / 1000000}')"
  }
  start_exec_unit() { # $1 unit
    ctrx /bin/bash -c 'rm -f /tmp/sig /tmp/fin /tmp/cpid'
    systemd-run --user --quiet "${PROPS[@]}" --unit "$1" "$PODMAN" exec --user "$UIDG" "$ID" /bin/bash -c "$INNER"
    sleep 2
    R "$1: exec unit cgroup members (comm): $(systemd-cgls --user-unit "$1.service" --no-pager 2>/dev/null | grep -oE '(podman|conmon)' | sort | uniq -c | tr '\n' ' ')"
  }
  U3=hspike-exec-restartA-$$; start_exec_unit "$U3"
  ts=$(now); systemctl --user stop "$U3.service"; te=$(now)
  R "step3a systemctl stop (SIGTERM to client + conmon; what a service restart does): unit stop took $(ms "$ts" "$te")ms"
  report "step3a" "$ts"
  U3=hspike-exec-restartB-$$; start_exec_unit "$U3"
  ts=$(now); systemctl --user kill -s KILL "$U3.service"; sleep 1; systemctl --user stop "$U3.service" >/dev/null 2>&1
  R "step3b systemctl kill -s KILL (service crash / OOM): unit active=$(systemctl --user is-active "$U3.service" 2>&1 | head -1)"
  report "step3b" "$ts"
  # podman stop of the container mid-exec leaves nothing
  ctrx /bin/bash -c 'timeout -s TERM -k 2 60 sleep 101 </dev/null >/dev/null 2>&1 &'
  sleep 1
  R "step3c before podman stop: container procs=$(ctrx /bin/bash -c 'ps -eo args | grep "^sleep 101" | grep -v grep | wc -l'), host procs 'sleep 101'=$(pgrep -fxc 'sleep 101')"
  ts=$(now); "$PODMAN" stop -t 2 "$CTR" >/dev/null 2>&1; te=$(now)
  sleep 1
  R "step3c podman stop took $(ms "$ts" "$te")ms; podman ps -a hspike rows=$("$PODMAN" ps -a --format '{{.Names}}' | grep -c hspike); host stragglers: sleep 101=$(pgrep -fxc 'sleep 101'), conmon of the container=$(pgrep -fa '^/usr/bin/conmon' | grep -c hspike-exec-c); container unit=$(systemctl --user is-active "$CUNIT.service" 2>&1 | head -1)"
  start_ctr || { echo "container did not restart"; exit 2; }   # fresh container (new id) for steps 4-5
  ctrx /bin/bash -c "echo $B64 | base64 -d > /tmp/child.sh"

  echo "=== STEP 4: SIGTERM / SIGKILL to the exec client's process group (exec unit, hence conmon, stays alive 13 s)"
  for SIG in SIGTERM SIGKILL; do
    ctrx /bin/bash -c 'rm -f /tmp/sig /tmp/fin /tmp/cpid'
    export HSPIKE_CMD="$INNER"; tk=$(now)
    helper kill "$SIG" 13000 20000 > "$W/k.out" &
    hp=$!; sleep 3.5     # the helper kills at +2 s
    R "step4 $SIG +1.5s after the kill: in-container procs: $(alive)"
    wait $hp
    R "step4 $SIG client JSON (exit/sinceKill in ms): $(cat "$W/k.out")"
    sleep 1
    R "step4 $SIG at the end (+~16s): in-container procs: $(alive); finished-normally: $(ctrx /bin/bash -c '[ -e /tmp/fin ] && echo yes || echo no'); signals the child saw (ms after helper start): $(ctrx /bin/cat /tmp/sig 2>/dev/null | awk -v t="$tk" '{printf "%s +%d; ", $1, ($2 - t) / 1000000}')"
  done

  echo "=== STEP 5: values (a) OCI runtime (b) label read (c) exit-codes above; exec env"
  R "(a) podman info host.ociRuntime: $("$PODMAN" info --format json | jq -c '.host.ociRuntime')"
  R "(a) version string first line: '$("$PODMAN" info --format json | jq -r '.host.ociRuntime.version | split("\n")[0]')' ; name='$("$PODMAN" info --format json | jq -r '.host.ociRuntime.name')'"
  R "(a) parsed (regex ^[a-z]+ version (\\d+)\\.(\\d+)\\.(\\d+)): $("$PODMAN" info --format json | jq -r '.host.ociRuntime.version | split("\n")[0] | capture("^(?<n>[a-z]+) version (?<M>[0-9]+)\\.(?<m>[0-9]+)\\.(?<p>[0-9]+)") | "\(.n) \(.M).\(.m).\(.p)"')"
  lab() { "$PODMAN" image inspect --format '{{index .Labels "herdr-webui.image-rev"}}' "$1" 2>&1; echo "[rc=$?]"; }
  R "(b) label read, image WITHOUT the label: $(lab "$IMG" | od -c | head -3 | tr -s ' ' | tr '\n' '|')"
  printf 'FROM %s\nLABEL herdr-webui.image-rev="2"\n' "$IMG" > "$W/Containerfile.label"
  "$PODMAN" build -q -t hspike-exec-label -f "$W/Containerfile.label" "$W" >/dev/null 2>&1
  R "(b) label read, image WITH the label=2: $(lab hspike-exec-label | od -c | head -3 | tr -s ' ' | tr '\n' '|')"
  R "(b) .Labels of the unlabeled image: $("$PODMAN" image inspect --format '{{json .Labels}}' "$IMG")"
  R "(b) .Labels of the plain debian base (maybe null): $("$PODMAN" image inspect --format '{{json .Labels}}' docker.io/library/debian:13-slim) -> read: $(lab docker.io/library/debian:13-slim | od -c | head -2 | tr -s ' ' | tr '\n' '|')"
  R "(b) label read, nonexistent image: $(lab localhost/hspike-exec-none | tr '\n' ' ' | cut -c1-160)"
  envkeys=$(ctrx /usr/bin/env | sort | cut -d= -f1 | tr '\n' ' ')
  R "step5 podman exec env KEYS: $envkeys"
  R "step5 podman exec HOME=$(ctrx /bin/bash -c 'echo $HOME') SSH_AUTH_SOCK=$(ctrx /bin/bash -c 'echo $SSH_AUTH_SOCK') (non-secret values)"
  R "step5 CLAUDE_CODE_OAUTH_TOKEN present in exec env: $(ctrx /bin/bash -c '[ -n "${CLAUDE_CODE_OAUTH_TOKEN:-}" ] && echo yes || echo no')"
  R "step5 container (PID 1 sees the same keys): $(ctrx /bin/bash -c 'tr "\0" "\n" < /proc/1/environ | cut -d= -f1 | sort | tr "\n" " "')"
  echo "=== done; cleanup runs now"
}

case "$CMD" in run) run;; down) down; echo down;; *) sed -n 2,7p "$0"; exit 2;; esac
