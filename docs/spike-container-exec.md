# Spike [lc40] T0: team start by `podman exec` from a systemd unit

Script: `scripts/spike-container-exec.sh run` (throwaway `hspike-exec-*`, `--network none`, fake credentials, cleans up after itself).
Run on the reference host 2026-12-11: podman 5.4.2, runc 1.5.3, systemd 257, node 22.23.5, rootless uid 1000.
Image: a build of `HEAD`'s `deploy/containers/Containerfile` + `entry.sh` (no `jq`, no `team-run.sh`, no label), tagged `localhost/hspike-exec-agent`
(`localhost/herdr-webui-agent` does **not** exist on this host; the spike image was removed afterwards). The exec client was started like the
service: `systemd-run --user -p NoNewPrivileges=yes -p KillMode=control-group -p TasksMax=64 --collect`; the container ran in its own unit.
Numbers are from the final script run (it was run twice in its final form; the figures agreed within the noise).

## Verdict: **GO for T5**, with three spec corrections (below)

`podman exec --user 1000:1000 <64-hex id> ...` works from a transient unit with the service's properties, exit codes propagate unchanged,
and the exec client resolves on `exit` even with an in-container grandchild holding the pipes. What a web-UI restart does differs from the
spec text (correction 1).

## Results

### Step 1: exec from a unit, exit codes (c)
| in-container command | client exit code |
|---|---|
| `exit 0` / `exit 3` | 0 / 3 (unchanged) |
| `timeout -s TERM -k 2 1 sleep 30` (TERM honoured) | **124** |
| `timeout -s TERM -k 1 1 ...` with TERM ignored (KILL follows) | **137** |
| missing binary / not executable (0644) | **127** / **126** |
| directory as the binary | 255 |
| `bash -c 'kill -9 $$'` (main killed by a signal) | 1 (not 137) |
| unknown / non-running container id | **125** (podman's own error) |

Mapping for the runner: 0 = started, 124 = timedOut, everything else (1, 125-127, 137, 255, `code === null` after a signal) = script_failed.
Note 137 (a TERM-ignoring script that `timeout -k` had to KILL) is **script_failed, not timedOut**.
`podman exec` latency from a unit: 146-173 ms for `true` (cold 154 ms). The exec client + its **conmon both live in the caller's cgroup**
(`systemd-cgls` of the exec unit: `podman` + `conmon`, ~11 tasks), so an in-flight team exec costs the web service two processes of its `TasksMax`.

### Step 2: client with `stdio: "ignore"` (node `spawn`, `detached:true`) vs a grandchild holding the pipes
- `sleep 20 &` left running (stdout/stderr not redirected): client `exit` fired **30 ms** after the in-container main process ended, code 0; `close` came in the same millisecond.
- grandchild with redirected fds: **83 ms** (one run 56), `close` 1 ms after `exit`.
- the grandchild keeps running in the container after the client has gone (both cases: 2 survivors). The run does **not** wait for grandchildren; nothing hangs.
- hard bound (main never ends, bound 4 s): `process.kill(-pid, "SIGKILL")` ended the client at 4008 ms with `signal: SIGKILL, code: null`.

### Step 3: web-UI restart simulation (shape of `team-run.sh`: main process is `exec timeout -s TERM -k 2 8 <script>`)
| event on the exec unit | in-container run |
|---|---|
| `systemctl stop` (SIGTERM to client + conmon = what a service restart does) | the script sees **TERM 8 ms later**; **gone at +1 s** (0 processes), never finishes normally; the unit needed **2.08 s** to stop |
| `systemctl kill -s KILL` (service crash / OOM kill) | **survives** (3 processes at +1 s), ended by its own inner `timeout` (TERM at +6.1 s = the 8 s deadline); 0 processes at +12 s |
| `podman stop -t 2` of the container with an exec running | container gone (`podman ps -a` empty, no `sleep`, no conmon, unit inactive); the stop took **5.2 s** (vs 0.03-0.2 s when idle) |

### Step 4: SIGTERM / SIGKILL to the exec client's process group (exec unit, hence conmon, left alive)
- SIGTERM: client exited **4 ms** later with **code 1** (podman handles TERM); SIGKILL: **3 ms**, `signal: SIGKILL`.
- the in-container run **survives both** (3 processes at +1.5 s) and ends only by its inner `timeout` (TERM at +8.13 s after start); no straggler afterwards.
  The conmon is a separate session (not in the client's process group), so `process.kill(-pid)` never reaches it.

### Step 5: values for the plan
**(a) `podman info --format json` OCI runtime** (`.host.ociRuntime`):
```
{"name":"runc","package":"containerd.io_2.4.2-4~debian.13~trixie_amd64","path":"/usr/bin/runc",
 "version":"runc version 1.5.3\ncommit: v1.5.3-0-g46365c62\nspec: 1.3.0\ngo: go1.27.4\nlibseccomp: 2.6.0"}
```
`name` = `"runc"`; `version` is a **multi-line** string whose first line is `runc version 1.5.3`. Parse the first line with
`^([a-z]+) version (\d+)\.(\d+)\.(\d+)` (jq `capture` verified: `runc 1.5.3`); no match = refuse (`why: podman`). Do not rely on `name` alone. A fixed crun
version: **unknown** (crun not installed here, nothing measured) -> `MIN_CRUN` stays undefined = refuse.

**(b) image label read** `podman image inspect --format '{{index .Labels "herdr-webui.image-rev"}}' <image>`:
missing label (image has other labels): **empty string** + `\n`, rc 0; image whose `.Labels` is `null`: **empty string** + `\n`, rc 0 (never `<no value>`);
label `"2"`: `2\n`, rc 0; unknown image: stderr `Error: ... image not known`, **rc 125**, empty stdout. So: trim, `^[0-9]+$`, else `why: image`.

**(c)** exit-code mapping: see the table of step 1.

**exec environment**: `podman exec` inherits the container's `--env`/`--env-file` environment. Keys seen by the exec'd process (names only):
`ALL_PROXY CLAUDE_CODE_OAUTH_TOKEN container GIT_SSH_COMMAND HOME HTTP_PROXY HTTPS_PROXY LANG NODE_OPTIONS NODE_USE_ENV_PROXY NO_PROXY OLLAMA_API_KEY PATH SHELL SSH_AUTH_SOCK XDG_CONFIG_HOME`
= the run template's constants + the env file keys + the image `ENV` (`LANG`, `PATH`) + `container=podman`. Compared with PID 1's environment the only
difference is that the exec'd process lacks `HOSTNAME`; no extra variable is injected. `HOME=/home/agent`, `SSH_AUTH_SOCK=/run/hw/agent/agent.sock`. `team-run.sh`
therefore sees the token, which `herdr-team-full.sh` and its children need (one trust domain, spec section 6.4).

## Spec corrections for T5/T8

> **Live-check correction (2026-12-11, real app):** correction 1 below was measured in a *transient unit*, which puts the exec's conmon into the unit's cgroup. On the real app the conmon lives in `libpod-conmon-<ctr>.scope`, so a normal service restart does **not** cut the run off: it runs on (see `docs/container-sessions-architecture.md` sections 11 and 12).
1. **4.1 "What a web-UI restart does" is wrong for a normal restart.** A `systemctl restart/stop` SIGTERMs the whole cgroup, including the exec's conmon, and conmon
   terminates the in-container run within ~10 ms (gone in < 1 s): the team `up` is **cut off mid-run** (what it already created stays in the container's herdr server;
   nothing keeps running). Only a hard kill of the service (SIGKILL, OOM) lets it run on to the inner timeout. Either way it is bounded and nothing outlives the deadline;
   the runner must expect a restart to leave a partly built team in a live container (`adopt` sees whatever panes exist) - the same as a host restart killing the script.
2. **`abort()` (kill the client's process group) does not stop the in-container run** while the web service lives (conmon is not in that group). That matches the spec's
   "no second exec, the inner timeout is the bound"; Stop works because it removes the container. The spec sentence "logout-all: the in-container `up` runs on" holds.
3. **Mapping**: 137 (TERM-ignoring script killed by `timeout -k`) and a client killed by signal (`code null`) are `script_failed`; only 124 is `timedOut`. A client SIGTERMed
   by the runner exits with code 1.

## Cleanup
Every `hspike-exec-*` unit, container, image and `/tmp/hspike-exec*` path removed (`podman ps -a`, `podman images`, `systemctl --user list-units 'hspike*'` checked).
