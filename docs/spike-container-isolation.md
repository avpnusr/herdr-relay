# Spike S1 (isolation): reaching and hardening a container session ([lc35] task 0)

Scope: spike S1.1 to S1.6 of the container sessions plan (+ Amendments A1) for the design `docs/superpowers/specs/2026-12-08-container-sessions-design.md` (rev 2). Builds on `docs/spike-container-sessions.md` ([lc34]). The network half (S2) is in `docs/spike-container-network.md`.
Everything was measured on this host (Debian 13, Podman 5.4.2 + runc, pasta, cgroup v2, rootless, Linger=yes, herdr 0.9.5, node 22.23.5, pi 1.8.0) with throwaway state only: temp dirs, containers/units `hspike-*`, a second host herdr session `tgt` with its OWN config root as the "host target", fake tokens, throwaway keys. No real session, key or credential was touched; `herdr session list` was identical before and after. Paths below use `$HOME`; the owner's Gitea host is written `git.example.internal`; no real network address appears.
Reproduce the central experiment with `scripts/spike-container-reach.sh` (about 30 s, cleans up after itself).

The container used everywhere is launched like the T4 unit would: `systemd-run --user --collect --unit=<u>.service --property=KillMode=control-group --property=TimeoutStopSec=20 -- podman run --rm --pull=never --init --name <u> --label ... --userns=keep-id --user 1000:1000 --network none --cap-drop=ALL --security-opt=no-new-privileges --read-only --tmpfs /tmp:rw,nosuid,nodev --stop-timeout=10 --memory 2g --cpus 2 --pids-limit 4096 --mount type=bind,src=...,dst=... <image> /usr/local/bin/herdr --session c1 server`.

## Result table

| Item | Result | One line |
|---|---|---|
| S1.1 CLI + socket through the chosen reach | **PASS** (branch 2) | every subcommand the app uses works through a pinned hard-linked synthetic root; `requestOnce` ping/`session.snapshot`/`events.subscribe` work through the pinned fd path |
| S1.2 (1) absolute symlink escape | **PASS (escape confirmed)** | host path AND `/proc/<init>/root/...` both reach a host socket; relative links do not |
| S1.2 (2) pin | **PASS** | `O_PATH|O_NOFOLLOW` + `fstat` + `connect("/proc/self/fd/N")`: 0 of 1000 reached the host target under attack; a swap after the pin still hits the original inode |
| S1.2 (3) CLI with inherited fd 3 | **FAIL for streams** | `HERDR_SOCKET_PATH=/proc/self/fd/3` works only without `--session`; `terminal session observe/control` cannot work (client socket name is derived) |
| S1.2 (4) hard-linked synthetic root | **PASS** | `linkat(AT_SYMLINK_FOLLOW)` of the pinned fd, for `herdr.sock` and `herdr-client.sock`; the CLI works with `XDG_CONFIG_HOME=<synth> --session <name>` |
| S1.2 (5) global CLI calls | **DANGER found** | `herdr session stop <name>` on the container's real dir followed a planted symlink and STOPPED a host session; `session list` follows; `session delete` refuses a "running" session and never follows a symlinked decoy dir |
| S1.2 (6) net unit ordering | **PASS** | see the network doc (BindsTo + After + Restart) |
| S1.3 hardening flags | **PASS** | herdr, pi, git (signed), claude, node work with every flag; extra writable paths: none beyond `/home/agent` + `/tmp`; `/cfg`, `/cfg/herdr`, `/cfg/herdr/sessions` are READ-ONLY rootfs and herdr does not mind; **the `.git` rename bypass WORKS: host code execution** (scan required) |
| S1.4 claude CLI + token | **PASS** | single ELF + bundled SDK binary; fake `CLAUDE_CODE_OAUTH_TOKEN` takes the Bearer path; plan gap: the bridge package tree |
| S1.5 real cgroup layout | **PASS** | recorded below; the container scope is NOT inside the unit's cgroup |
| S1.6 all subcommands via the reach | **PASS** | table below |

## Gates (the lead decides; my recommendation)

- **G1 reach: branch 2 (pinned hard link into a host-owned synthetic root).** Branch 1 (inherited fd + `HERDR_SOCKET_PATH`) cannot serve terminal streams; the relay (T6B) is not needed. In-process connects (`requestOnce`, `HerdrSocket`, the hub) use the pin; every CLI child and `terminal session` stream gets `XDG_CONFIG_HOME=<synthetic root>` + `--session <name>`. `session stop`/`session list` status/`session delete` must never run against the container's real session dir.
- **G2 network:** see `docs/spike-container-network.md` (GO with adjustments).
- **G3 hardening:** no flag has to be dropped. Add to the T3/T4 rules: the `.git` integrity scan is mandatory and must also compare the recorded `.git` dev/ino (details in S1.3), `/run` is not writable by uid 1000 (a root-owned tmpfs: mount sockets as directories from the host, nothing writes there), `SHELL=/bin/bash` must be set.
- **G4 claude:** the CLI is one ELF file (`~/.local/share/claude/versions/<ver>`, `~/.local/bin/claude` is a symlink to it); the bridge uses the SDK's own bundled binary unless `claude-bridge.json` names one. A fake token takes the `Authorization: Bearer` path. The plan misses the **bridge package tree** (below).

## S1.1 and S1.6: every subcommand the app uses through the chosen reach

Reach used: a synthetic config root `<synth>/herdr/sessions/<name>/{herdr.sock,herdr-client.sock}` that are HARD LINKS of the pinned inodes (see S1.2 (4)); `XDG_CONFIG_HOME=<synth>`, `--session <name>`, a clean env.

| Call | Result |
|---|---|
| `workspace create --cwd D --label L --no-focus`, `workspace list`, `pane list` | OK |
| `pane process-info --pane P` | OK (container pids, as in [lc34]) |
| `pane read P --lines N`, `pane run P <cmd>` | OK |
| `api snapshot` | OK |
| `agent start pi --kind pi --pane P --timeout 40000` | OK in 3 s, pi idle, extensions listed (note: `--timeout` is in ms, min 3001; `40` is refused as `invalid_agent_timeout`) |
| `agent list` | OK |
| `terminal session observe P --cols 90 --rows 10` | OK (a `terminal.frame` of 90x10) |
| `terminal session control P ...` with `{"type":"terminal.input","text":"echo X\r"}` on stdin, `terminal.release` | OK (typed text echoed) |
| `session list --json` | OK (lists the synth entry as running) |
| `session stop c1 --json` through the synth root | OK, container exits in 237 ms |
| `server.stop` over the PINNED socket (`requestOnce` style, no CLI) | OK, unit inactive after 515 ms |
| `ping` (version 0.9.5), `session.snapshot` over `/proc/self/fd/N` | OK |
| `events.subscribe` (`pane.output_matched`) over `/proc/self/fd/N` | OK: `subscription_started`, then `pane.output_matched` when the pane printed the marker |
| global `session list` / `session delete` against the REAL dir | see S1.2 (5): `list` follows symlinks, `delete` does not follow dir symlinks |

`HERDR_CLIENT_SOCKET_PATH` exists in the binary's strings but the CLI did not honour it: with `HERDR_SOCKET_PATH=/proc/self/fd/3` the observe/control error is `Socket path: /proc/self/fd/3-client.sock` (the client socket name is derived from the API socket path by a stem + `-client.sock` rule).

## S1.2 the symlink question (measured)

Setup: container session `c1` (session dir bind-mounted rw at `/cfg/herdr/sessions/c1`), host target `tgt` (a second host herdr session with its own config root, workspace label `TGTMARK`; `c1`'s workspace label is `C1MARK`, so the answer of a connect says WHICH server replied). The container, as its own uid 1000, replaces `herdr.sock`.

**(1) the escape.**
- `ln -s <absolute host socket path> herdr.sock` (the path does not even exist inside the container): connect through the HOST path (`<cfg>/herdr/sessions/c1/herdr.sock`) -> `labels=["TGTMARK"]`; connect through `/proc/<init host pid>/root/cfg/herdr/sessions/c1/herdr.sock` -> `labels=["TGTMARK"]`. `/proc/<pid>/root` is NOT a chroot: the kernel resolves an ABSOLUTE symlink against the caller's root.
- `lstat` sees a symlink in both cases (`symbolic link`; `stat -L` says `socket`), so a steady-state `lstat` check refuses it.
- A RELATIVE symlink (`../../../..` x8 + host path) through `/proc/<init>/root`: `ENOENT` (`..` at the container root stays inside); through the host path it works (that path is the host's own tree).
- The race: the container flips `herdr.sock` between the real socket (a hard link `keep.sock`) and the absolute symlink about 1.1 million times in 25 s (`rename(2)`, atomic); a victim does what `checkSocketPath` + `connect` do (`await lstat` -> `isSocket()` -> connect): **147 of 1000 iterations passed the lstat check and then connected to the HOST target** (host path), 186 of 1000 through `/proc/<init>/root`; 808 / 769 were refused as symlinks. A plain lstat-then-connect is exploitable.

**(2) the pin.** `fd = openSync(path, O_PATH | O_NOFOLLOW)` (`O_PATH = 0o10000000`, not in `fs.constants`: hard-code it with a comment and a test that fails if it is dropped), `fstatSync(fd)` must be `S_IFSOCK` and `uid == getuid()` (a symlink yields `S_IFLNK`: refused without any race), then `net.connect({ path: "/proc/self/fd/<fd>" })`.
- Same attack, 1000 iterations through the host path: `{refused: 837, own server: 163, host target: 0}`; through `/proc/<init>/root`: `{806, 194, 0}`.
- "A swap after the pin still hits the original": pin the real socket, THEN let the container replace the name with the symlink, connect through the pinned fd -> `C1MARK`; connecting through the NAME at that point -> `TGTMARK`.
- Caveat for the ownership proof: the inode numbers in `/proc/<init>/net/unix` are the SOCKET inodes, not the filesystem inode that `fstat` of the pinned fd reports (they differ, e.g. 191571928 vs 1593338), and the table shows the IN-CONTAINER path (`/cfg/herdr/sessions/c1/herdr.sock`), not the host path. `hub.inodeOf` must keep using the pinned fd's `fstat` ino; `containerOwns` matches the in-container path string and the holder.

**(3) the CLI with an inherited fd 3.** `HERDR_SOCKET_PATH=/proc/self/fd/3` plus `stdio: [..., fd]`: works for `pane list/process-info/read/run`, `workspace create/list`, `api snapshot`, `agent list` **only without `--session`**; `--session c1` ignores the variable (`server_not_running ... <XDG>/herdr/sessions/c1/herdr.sock`); `session list|stop` ignore it; `terminal session observe|control` fail (derived `/proc/self/fd/3-client.sock`). Branch 1 is therefore insufficient.

**(4) the hard-linked synthetic root.** Host side, after the container's server is up (wait for BOTH socket files):
```python
fd = os.open(f"{session_dir}/{name}", os.O_PATH | os.O_NOFOLLOW); st = os.fstat(fd)
assert stat.S_ISSOCK(st.st_mode) and st.st_uid == os.getuid()
os.link(f"/proc/self/fd/{fd}", f"{synth}/herdr/sessions/<name>/{name}", follow_symlinks=True)   # linkat(AT_SYMLINK_FOLLOW)
```
for `herdr.sock` and `herdr-client.sock`. The link count becomes 2, the synth name is the pinned inode forever (a later rename/replace of the container's name does not change it). Then `XDG_CONFIG_HOME=<synth>` + `--session <name>` serves every row of S1.1. Constraints measured: **same filesystem only** (a link from tmpfs `/tmp` to the ext4 home failed with `Invalid cross-device link`; put the synth root under the same filesystem as the herdr sessions dir, e.g. next to `~/.config/herdr`); the link must be redone after every container start (the server binds NEW inodes; the old files stay behind after a stop, so wait for the new server's ping before linking and re-link both files); `herdr` may rebind on `server.live_handoff`/restart (not tested: re-link after any restart event). The synthetic root path is host-owned and about 60-70 characters (under `sun_path`).

**(5) global CLI calls against the REAL dir (container-controlled contents).**
- `herdr session list --json`: a session dir whose `herdr.sock` is an absolute symlink to a RUNNING host socket is reported `running: true` (the CLI connected through the symlink).
- `herdr session stop <name>`: with `herdr.sock` -> the host target's socket, **the host session `tgt` went from running to stopped.** A hostile container could stop any host herdr session (any session of the owner included) whenever the app calls `session stop` for it by name against the real root. Never do that for container sessions: use the unit stop, `server.stop` over the pinned socket, or the synthetic root.
- `herdr session delete <name>`: refuses while "running" (`session c2 is running; stop it before deleting`, nothing stopped); a symlinked decoy DIR inside the session dir (`session-snapshots -> <outside dir>`) is removed as a link, the outside dir and its files stay intact (also for a nested decoy). So T7 may let herdr delete a stopped container session's dir, or do its own no-follow removal; both leave the decoy intact.

## S1.3 hardening: `--read-only`, `--cap-drop=ALL`, `no-new-privileges`, `--init`, `--tmpfs /tmp`, `--stop-timeout=10`

Evidence from a battery run in a pane of the container (uid 1000, `CapEff: 0000000000000000`, `NoNewPrivs: 1`, pid 1 is `podman-init`, the host's catatonit):
- Writable? `/` no, `/cfg` no, `/cfg/herdr` no, `/cfg/herdr/sessions` no (read-only rootfs), `/cfg/herdr/sessions/c1` yes (the mount), `/home/agent` yes, `/tmp` yes (tmpfs), `/var/tmp` yes (podman adds a tmpfs), `/run` NO (`Permission denied`: a root-owned tmpfs), `/usr/local/bin` no. herdr runs fine with `XDG_CONFIG_HOME=/cfg` on that layout (it only touches its session dir); `herdr session list` inside shows only `default` and itself.
- No extra writable path was needed for: herdr server, interactive `pi` (agent dir under `/home/agent`), `pi -p`, `git commit` signed through the agent socket, `npm view`, `claude -p` (writes `~/.claude`, `~/.claude.json`, `~/.claude/{backups,plugins,projects,sessions,telemetry}`: needs a writable, per-session HOME; fresh `.claude` per session as the spec says).
- The pi launcher resolves symlinks of itself: `/home/agent/.pi/agent/bin/pi -> /opt/pi/bin/pi` with `~/.pi/agent/install` mounted at `/opt/pi/install` (`PI_MANAGED_INSTALL_ROOT=/opt/pi/install`), node at `/opt/node` on `PATH`: works; pi lists `[Extensions] herdr-agent-state.ts, quota-guard, usage-export`. `agent start pi` took 3 s.
- Stop times: `systemctl --user stop <unit>` 216 ms; `herdr session stop` through the synth root 237 ms; `server.stop` over the pinned socket 515 ms; a pane process that ignores SIGTERM (`trap "" TERM; sleep 600 &`) did not delay the stop (220 ms).
- Signed commit: `commit.gpgsign=true`, `gpg.format=ssh`, public key file in the agent home, `SSH_AUTH_SOCK=/run/hw/agent/agent.sock` (the agent's socket DIR bind-mounted `ro` at `/run/hw/agent`; connect works on a ro mount): `git log` shows a `BEGIN SSH SIGNATURE` object. (`%G?` is `N` inside because no `allowedSignersFile` is configured there; verification happens on the host as in [lc34].)
- **The `.git` read-only mounts and the rename bypass.** With `.git/hooks` and `.git/config` bind-mounted `ro` over the rw project: writing into them fails (`Read-only file system`, `Device or resource busy`). But `mv .git .git.old` **succeeds** (the mounts move along with the directory), after which the container runs `git init`, writes `.git/hooks/post-commit` and `git config core.fsmonitor '<cmd>'` in the NEW `.git`. On the host, `git commit` in that project executed the planted `post-commit` hook and `git status` executed the planted `core.fsmonitor` (both wrote marker files in a throwaway dir: real host code execution as the owner). The `gitIntegrity` scan of A1 catches both (`.git/hooks` holding a non-`*.sample` file; `core.fsmonitor` in `.git/config`), and the leftover `.git.old` shows that `.git` itself was replaced: also record `.git`'s dev/ino at start and refuse a changed one. The ro sub-mounts stay as a casual-case defence only.

## S1.4 the Claude client and its token

- `~/.local/bin/claude` -> `~/.local/share/claude/versions/2.1.332` (one 384 MB ELF, dynamic glibc: runs in the Debian 13 image). Mounting that single file `ro` (e.g. at `/opt/claude/claude`) is enough for the CLI; `claude --version` -> `2.1.332 (Claude Code)`.
- The claude-bridge (`pi-claude-bridge` 0.13.2, a pi package living in `~/.pi/agent/npm/node_modules`, 1.1 GB in total with every package the owner installed: NEVER mount that dir) resolves the executable as `pathToClaudeCodeExecutable` from `~/.pi/agent/claude-bridge.json`, else the SDK's own platform binary `@anthropic-ai/claude-agent-sdk-linux-x64/claude` (327 MB, `2.1.321`, also runs in the container). **Plan gap:** the container needs the bridge package and its dependency tree. Measured recipe: `npm install --omit=dev --prefix <dir> pi-claude-bridge@0.13.2` (14 s, public registry) -> 523 MB `node_modules` that, mounted `ro` at `<agent home>/.pi/agent/npm/node_modules`, plus a fresh `settings.json` (`{"packages":["npm:pi-claude-bridge"], ...}`) and a `claude-bridge.json`, makes `pi --list-models` list the `claude-bridge` models (fable/haiku/mythos/opus ...) inside the container. T8/T15 must prepare such a tree once (host side, outside every mount, versioned) and mount it read-only.
- Token path with a FAKE token (`CLAUDE_CODE_OAUTH_TOKEN=fake-claude-token-0000` through `--env-file`, a local fake API server inside the container as `ANTHROPIC_BASE_URL`): both binaries sent `POST /v1/messages?beta=true` with `Authorization: Bearer ...0000` (no `x-api-key`), got the fake 401 and printed `Failed to authenticate. API Error: 401 invalid token (fake server)`: the expected PASS. The CLI first does a `HEAD /api/hello` against the base URL host (a connectivity probe: the proxy allowlist for `api.anthropic.com:443` covers it). The env var is inherited by EVERY process in every pane (it comes through herdr's own environment), as the spec accepts; `podman inspect` would show it (use the narrow `--format` of A1).
- `claude -p` writes into `$HOME` as listed above, so the agent HOME is rw and per session.

## S1.5 the real cgroup layout (container launched exactly like the unit, with `--init`)

- `podman inspect --format '{{.State.Pid}}'` is the init (`podman-init`, `comm` = `podman-init`), `NSpid: <host pid> 1` (two fields: index = fields - 1 = 1); herdr is a child (`NSpid: <host> 8`), then bash, pi.
- `/proc/<init>/cgroup`: `0::/user.slice/user-1000.slice/user@1000.service/user.slice/libpod-<64 hex id>.scope`; that scope's `cgroup.procs` lists the init, herdr, shells, pi (all in the container pid namespace `pid:[...]`).
- The UNIT's cgroup (`.../user@1000.service/app.slice/<unit>.service`) holds only `podman` and `conmon` (no `pasta` with `--network none`): the container processes are NOT in the unit's cgroup. So `MainPID` of the unit is `podman`, and the proof must go through `podman inspect` + the libpod scope, never the unit's `cgroup.procs`.
- `podman inspect --format '{{.State.Pid}}|{{.Id}}|{{json .Config.Labels}}|{{range .Mounts}}{{.Source}}>{{.Destination}},{{end}}'` returns exactly what the proof needs (a narrow format: nothing else is read, so env values never leave podman).
- `/proc/<init>/net/unix` (readable by the host user) lists the listening sockets as `00010000 0001 01 <socket inode> /cfg/herdr/sessions/c1/herdr.sock` (and `herdr-client.sock`): the IN-container path; the host's own `/proc/net/unix` has no such row ([lc34] showed the same).
- Pane size mapping (as in [lc34]): scope `cgroup.procs` + `NSpid` last field = the container pid, then `stty -F /proc/<hostpid>/fd/0 size`.

## What the plan must change (concrete)

1. **Reach (T5/T6):** implement `pinSocket` + `linkSynthRoot(session)` (wait for both sockets, link, verify `fstat` of both is our socket, re-link after every start and every restart event); CLI children and `terminal session` streams use `XDG_CONFIG_HOME=<synth root>` and `--session`; `run()`/`StreamOpts` get a per-session `configRoot`, never an fd. Global `listSessions` rows for container sessions must not be trusted for "running" (use unit/inspect state); `stopSession` for a container session = unit stop or `server.stop` over the pin; `deleteSession` only after the container is gone.
2. **T3 `.git`:** `gitIntegrity` scan at start and stop (A1) PLUS recorded `.git` dev/ino; the rename bypass is a documented, measured attack.
3. **T8/T15:** the bridge package tree (derived `npm install`, ro mount, `settings.json` + `claude-bridge.json` in the agent home), `claude` single-file mount, `SHELL=/bin/bash`, `/run` is root-owned (mount agent and proxy dirs, never write there), per-session writable HOME with a fresh `.claude`.
4. **T9a:** `containerOwns` reads `/proc/<init>/net/unix` and matches the IN-CONTAINER path; the socket inode there differs from `fstat` ino of the pinned file.
5. **agent start:** `--timeout` is milliseconds, 3001..300000.
6. **Nested mountpoints leave subuid-owned directories on the host (cleanup trap).** A bind mount whose destination lies INSIDE another rw host-backed mount (e.g. the bridge tree at `/home/agent/.pi/agent/npm/node_modules`, `/home/agent/.pi/agent/install`) makes runc create the missing mountpoint directory in the HOST directory behind the outer mount, owned by a SUBUID (`100000`, mode 755), not by the host user: afterwards `rm -rf` of the agent home as the host user fails with `Permission denied` (it needed `podman unshare rm -rf`). So T8's agent-home refresh and T7/T16's delete must either avoid nesting (mount at top-level paths such as `/opt/...` and point pi at them with `PI_CODING_AGENT_DIR`-style settings or symlinks created by the host), or pre-create every mountpoint as the host user before the start so podman reuses it (NOT tested), or tolerate and remove them with `podman unshare`. Measured with the 523 MB tree mount and `.pi/agent/install`.

## Not tested (S1)
`server.live_handoff` / herdr self-update rebinding the socket; the hub's behaviour under a hostile server (T6 hardening is plan work); mount TOCTOU dev/ino checks; Quadlet; podman versions other than 5.4.2; SELinux hosts; a real model turn and real tokens; running the e2e harness against a container session (that is T20).
