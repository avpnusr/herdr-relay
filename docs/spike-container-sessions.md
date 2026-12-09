# Spike: herdr sessions in rootless Podman containers (idea c6355036, [lc34])

Question: can each project's herdr session (lead, workers, pi) live in a rootless **Podman** container while the web UI stays on the HOST and drives it through the host `herdr` CLI + the session socket?
Verdict for THIS machine (Debian 13, Podman 5.4.2 + runc + pasta, cgroup v2, no SELinux/AppArmor, Linger=yes): **CONDITIONAL GO.** Everything the user sees (stream, Take control, typing, Reply, status, fill resize, reconnect) worked against a container session with the **unchanged** web UI; four things must be built first (listed at the end), and two risks need a decision: the network (a container can reach every non-loopback address of the host, including the WireGuard address) and the "start" path (a stopped container session can silently be started on the HOST).

Method: throwaway everything under `/tmp/hspike-*` (own config root + temp HOME per experiment), containers `hspike-*`, image `localhost/hspike-base` (= `debian:13-slim` + git, openssh-client, curl, procps, python3, iproute2; user `agent` uid 1000), the host's static `herdr` 0.9.5 mounted read-only, a **second web UI instance** from a build copy (a script that copies the checkout and builds it there) with `XDG_CONFIG_HOME` = the temp config root, so its hub saw only the container session. The live service, its config and `dist/` were not touched. `herdr session list` before and after: identical (default, myproject, docs-site running; release-bot, trading-bot stopped). All containers, the image, temp dirs, ssh-agents, test HTTP servers and the build copy were removed (`podman ps -a`, `podman images` (only `debian:13-slim` was there before), `ls /tmp/hspike*` all clean). Reproduce the base setup with `scripts/spike-container-sessions.sh up|check|down`.

Common run line (the lead's finding, kept): `podman run -d --name hspike-X --userns=keep-id --user 1000:1000 -v <session dir> -v <home> -v <herdr>:/usr/local/bin/herdr:ro -e HOME=/home/agent -e XDG_CONFIG_HOME=<cfg> ... hspike-base /usr/local/bin/herdr --session <name> server`. The container's pid 1 is the herdr server; `herdr session stop <name>` from the host makes it exit 0 and the container stops.

## Summary table

| # | Item | Verdict |
|---|---|---|
| 1 | pi (+ extensions) in a container pane | **GO** |
| 2 | project / uploads / cache mounts, ownership | **GO** |
| 3 | signed commits in the container | **GO** (agent socket, dedicated agent; see caveats) |
| 4 | the real web UI against a container session | **CONDITIONAL**: works; `ptysize` and the ownership proof need the container variant |
| 5 | pane size from the host | **GO** with the host-pid `/proc` mapping (2 ms); (a) `podman exec` is feasible but slow (130 ms); (b) NO; (c) `--pid=host` **NO-GO** |
| 6 | lifecycle (start / stop / delete / proof) | **CONDITIONAL**: transient `systemd-run` + `podman run` works; the proof must be rewritten; a host-start bypass must be blocked |
| 7 | resource limits | **GO** (pids-limit must be generous: a fork storm starves the herdr server inside the container) |
| 8 | network | **CONDITIONAL**: default = open outbound + host-address access; an allowlist is a separate piece of work |

## 1. pi in the container (GO)

- Mounts (all read-only, same Debian 13 glibc): `~/.pi/agent/install` -> `/home/agent/.pi/agent/install`, `~/.local/share/pi-node/node-v22.23.5-linux-x64` -> `/home/agent/.local/share/pi-node/...`; the **fresh** agent dir `/home/agent/.pi/agent` (rw, host temp dir) holds a copy of the `bin/pi` launcher, `extensions/herdr-agent-state.ts`, `extensions/quota-guard`, `extensions/usage-export` and NO `auth.json` (pi created an empty `{}` one). The launcher resolves everything relative to its own location, so no path change is needed; node is found through `$HOME/.local/share/pi-node/current/bin` (a relative `current` symlink in the fresh home).
- `pi --version` in a herdr pane as uid 1000 (`id` = `uid=1000(agent)`): `1.8.0`, rc 0.
- Interactive `pi` in the pane prints `[Extensions] herdr-agent-state.ts, quota-guard, usage-export` (all three LOAD, no error) and `Warning: No models available. Use /login ...` (no credentials, as intended).
- herdr detects it: `herdr agent list` -> `{"agent":"pi","agent_status":"idle","source":"herdr:pi", ...}` and `pane get` shows `agent: pi` (the managed `herdr-agent-state.ts` extension reports over the container's socket through `HERDR_SOCKET_PATH`).
- A real model turn was not possible (no credentials). pi shows `Error: No API key found for the selected model.` after a prompt: that proves the prompt reached pi (see item 4, Reply).
- **Findings:** (1) pi tries to download `fd` and `ripgrep` into `<agent>/bin` on first start (`fd not found. Downloading...`): it needs outbound network, or copy the host's `~/.pi/agent/bin/{fd,rg}` into the fresh agent dir. (2) The quota-guard's paths are **baked absolute host paths** (`/home/<user>/.cache/herdr-webui/claude-usage.json`, `ollama-usage.json`, `/home/<user>/.config/herdr-webui/settings.json`, written by its install script): they must exist at the same absolute paths inside the container (a mount of the cache dir at the baked path worked: the container created the intermediate directories; `settings.json` was not mounted, so the guard would fail open = off). Whether the guard actually WAITS was not tested (needs a model turn). (3) herdr runs the pane shell as `/bin/sh` (dash) unless `-e SHELL=/bin/bash`. (4) herdr's own update check runs in the container (outbound; the binary is mounted `:ro`, so it cannot replace itself).

## 2. Mounts (GO)

Same absolute path inside and outside, uid 1000 on both sides (`--userns=keep-id --user 1000:1000`):
- throwaway git repo `/tmp/hspike-1/proj` rw: `git status` inside sees it; files created by the pane show `1000:1000` on the host; `.git` owned by the host user.
- uploads dir `/tmp/hspike-1/uploads` `:ro`: `cat` works, `echo x > .../w.txt` -> `Read-only file system`.
- cache dir (stand-in for `~/.cache/herdr-webui`) rw, mounted at `/home/<user>/.cache/herdr-webui`: file and sub-directory created in the container are `1000:1000` on the host.
- The pane's umask is 022 (files 644, the host user's is 002 -> 664): harmless.
- **Narrow config mount (important):** mount ONLY `<cfg>/herdr/sessions/<name>` at `/cfg/herdr/sessions/<name>` with a private `XDG_CONFIG_HOME=/cfg`. Tested: the container's own `herdr session list` shows only its session (`default` + itself), the host's other sessions (their sockets, state, `config.toml`) are invisible, so an agent in the container cannot talk to or stop the owner's other sessions. Mounting the whole `~/.config/herdr` would hand every container the sockets of all sessions (including the lead's): do not. The host CLI keeps using the real path (the socket file is the same inode), the pane env has the container paths (`HERDR_SOCKET_PATH=/cfg/herdr/sessions/narrow/herdr.sock`, `HERDR_BIN_PATH`, `HERDR_SESSION`).
- Socket path limit (`sun_path` 108): the container binds the SHORT in-container path (`/cfg/...`), only the HOST path counts. A 123-char host path made `herdr session list` say `unavailable` and the CLI fail with `local socket name length exceeds capacity of sun_path`, while the container itself ran fine. Real paths (`/home/<user>/.config/herdr/sessions/<name>/herdr.sock`, name <= 41 chars) are about 90 chars: no problem, same limit as today.
- Socket file seen by the host: `srw------- 1000 (host user)`, so `src/server/herdr/socket.ts` `checkSocketPath` (socket, owned by the user, under the config root) PASSES unchanged.
- Mount side effects: Podman created the missing mountpoint directories inside the host temp dir that holds the fresh home (e.g. `.pi/agent/install`, `.local/share/pi-node/...`) as the host user.

## 3. Signed git commits in the container (GO)

Throwaway ed25519 key + `allowed_signers` (principal `spike@example.invalid`), repo mounted rw, `git -c gpg.format=ssh -c user.signingkey=<pub> -c commit.gpgsign=true commit`:
- (a) key file mounted `:ro` (private + `.pub` in `/home/agent/.ssh`, mode 600, owner `agent`): signed commit; host `git -c gpg.ssh.allowedSignersFile=... log --format='%G?'` -> `G`, `verify-commit`: `Good "git" signature ... ED25519`, and a manual `ssh-keygen -Y verify -f allowed_signers -I ... -n git -s sig < payload` -> `Good "git" signature`.
- (b) a throwaway `ssh-agent -a <dir>/a.sock` with the key, ONLY the `.pub` file in the container, the agent socket mounted: `ssh-add -l` lists the key, commit signed and verified on the host the same way. The socket arrives owned by `agent` (uid 1000) mode 600: `keep-id` makes permissions just work.
- **Safer: (b) agent socket**, the private key never enters the container (a compromised agent process cannot copy it). Caveats: (1) any process in the container can ask the agent to sign ANY payload while the socket is mounted (a signing oracle; use a **dedicated agent holding only the signing key**, never the owner's login agent with other keys, optionally `ssh-add -c`); (2) mount the socket's **directory**, not the socket file: after an agent restart the file mount points at the dead inode (`Connection refused`), the directory mount followed the new socket (tested); (3) a key file `:ro` is simpler but the key is readable by every agent process in the container.

## 4. The real web UI against a container session (CONDITIONAL)

Second app instance (`HERDR_WEBUI_CONFIG` + `XDG_CONFIG_HOME=<temp cfg>`, own port and token), chromium via Playwright, session `spike` in a container. Observed:

| Check | Result |
|---|---|
| Login, sidebar, hub list | `spike` listed (`running`), `default` listed `stopped` (the temp root's own); tree subscription delivered (`tree` frames), no console/page errors |
| Pane stream (observe) | live screen text, header `π - proj | idle | <cwd> | 42 rows | Take control | History | Reply` |
| Fill resize | UI sent `term.resize 108x42`; real pty (`stty size` in the pane) = `42 108`: the UI's belief equals the container pty |
| Take control + typing | `echo WEBUI-TYPED-$((6*7))` -> `WEBUI-TYPED-42` on screen; audit `take_control` lease 1, 2 |
| Reply dialog (real pi in the pane, agent `idle`) | `pane-reply` visible; sending `hello from the web ui` -> audit `prompt_sent result ok`, pi answered `Error: No API key found ...` (it received the prompt) |
| Reconnect after `podman restart -t 3` (449 ms) | banner `Stream closed (server is shutting down). Reconnect`, then the page recovered and showed output of a command run afterwards; the session came back with its workspaces/panes (see item 6) |
| `unknown session`, ownership or `lstat` trust errors | none: the socket is user-owned, under the config root, and answers |

**What breaks (the only functional gap): `src/server/ptysize.ts`.** `pane process-info` returns CONTAINER pids (e.g. shell `65`, later `13`/`17`), and `livePtySize` reads `/proc/<pid>/fd/0` on the HOST. On this host those low pids are root-owned kernel threads (`kworker/...`, `ksoftirqd/0`): readlink fails, `livePtySize` returns `undefined` and `streams.ts` falls back (audit `take_control ... "size_source":"estimate"` instead of `"pty"`). The fallback is `hub.paneSize` (the snapshot size) which is NOT the pty size (herdr's layout rect is `120x40` while the pty is `40 119`, see item 5). Measured regression: a pane widened to 90 cols (`stty size` = `25 90`) opened with fill OFF and **Take control reset it to `25 119`**: exactly what `ptysize` exists to prevent. (A pid collision with a host process of the same user would silently give a wrong size; with `pid_max` 4194304 and container pids below ~500 that is unlikely but possible on a host with low pids.) With the prototype below (build copy only) the same test kept `25 90` and the audit showed `"size_source":"pty"`.

Other things the web UI does that I could NOT test against a container: starting a team (`teamSetupDir` scripts), `session_new` through the lifecycle, push/activity alerts, the History overlay, uploads/attachments flow.

## 5. The pane-size problem (decision: host-pid mapping)

- (a) **`podman exec <ctr> sh -c 'stty size < /proc/<pid>/fd/0'`** with the container pid: correct (`40 119`), **121-163 ms** per lookup (5 runs, ~140 avg) + a process spawn; feasible, slow enough to matter when Take control is clicked.
- (d, NEW, recommended) **map the container pid to a HOST pid and run `stty -F /proc/<hostpid>/fd/0 size` on the host.** Container processes of a rootless `keep-id` container are ordinary processes owned by the host user, visible in the host's `/proc`. The `/proc/<hostpid>/fd/0` magic link opens the container's pty slave across mount namespaces (the **readlink target `/dev/pts/0` is NOT usable**: on the host it is a different pty, `stty -F /dev/pts/0` printed `71 365`, silently wrong). Mapping: `podman top <ctr> pid hpid` (31 ms) works, but a pure-`/proc` version is better and was measured at **2 ms**: read the container init host pid once (`podman inspect --format '{{.State.Pid}}'`, cache per container run), take its cgroup (`/proc/<init>/cgroup`), list `/sys/fs/cgroup<cg>/cgroup.procs`, pick the process whose `/proc/<p>/status` `NSpid:` last field equals the container pid, then `stty -F /proc/<p>/fd/0 size` (3 ms). Result `40 119`, identical to the in-container `stty size`. The accepted fd target must be relaxed from the `^/dev/pts/\d+$` readlink check to "the `/proc/<hostpid>/fd/N` magic link of a pid proven to belong to the container's cgroup" (the stty call then runs on the opened tty). I prototyped it in the build copy (`podman top` variant) and re-ran the fill-off Take control test: size preserved, `size_source: pty`.
- (b) **a size in herdr's API or frames: NO.** `terminal.frame` carries `width`/`height` of the requested observe/control size, not the pty (`pane` observe `--cols 100 --rows 12` -> frame 100x12). `pane get` gives only `scroll.viewport_rows` (40). `pane layout`/`api snapshot` give a rect `120x40` while the real pty is `119x40` (off by one) and after a client resized the pane to 90 cols the snapshot still said 119: not usable as the real size. `herdr api schema` has no pty field.
- (c) **`--pid=host`: NO-GO.** With `--pid=host` and `keep-id` the container saw 200 pids and could READ `/proc/<pid>/environ` of **76 host processes** (the owner's pi/herdr/bash processes, whose environments carry the API tokens) and signal them; without it only 4 pids are visible. Not an acceptable trade-off for a sandbox whose point is isolation. (The pid-mapping above needs no pid sharing.)

## 6. Lifecycle (CONDITIONAL)

Today (`src/server/lifecycle.ts`): `systemd-run --user` transient unit `herdr-webui-<name>-<hex>` runs `herdr --session <name> server`; the ownership proof (`owns`, lines ~198-225) matches the listening socket's inode in the HOST `/proc/net/unix` (`unixInodesFor`: flags `00010000`, state `01`) against processes in the unit's cgroup (`/proc/<mainPid>/cgroup` + `cgroup.procs`).

- **The host `/proc/net/unix` does NOT list the container's listening socket** (separate netns: host listed 0 listening rows for the path; the only host row for the path was a CONNECTED client end from the CLI). The container's table does: `/proc/<init host pid>/net/unix` -> `... 00010000 0001 01 <inode> /…/herdr.sock`, readable by the host user. The container's init (herdr itself) holds that inode (`/proc/<hostpid>/fd/4` -> `socket:[inode]`). So the proof stays "inode of the exact socket path is held by a process of OUR container", only the table and the process set change (`/proc/<init>/net/unix` and the container's libpod scope `cgroup.procs`, e.g. `.../user@1000.service/user.slice/libpod-<id>.scope`). Unchanged `owns()` would answer false for every container session.
- **Identity beyond the proof:** `podman inspect` gives labels, mounts and the init pid: label `herdr-webui.session=<name>` + the mount source of `/cfg/herdr/sessions/<name>` equal to the host session dir + container name `herdr-webui-<name>-<rand>`. Labels were visible with `podman ps --format '{{.Labels}}'`.
- **Preferred start mechanism (keeps `lifecycle.ts`' shape):** a transient unit that runs `podman run` in the foreground: `systemd-run --user --collect --unit=herdr-webui-<name>-<hex>.service --property=KillMode=control-group --property=TimeoutStopSec=20 -- podman run --rm --name herdr-webui-<name>-<hex> --label herdr-webui.session=<name> ...`. Tested: unit active (`MainPID` = `podman`, its cgroup holds `podman`, `conmon`, `pasta`, NOT the container processes, which live in the libpod scope), `systemctl --user stop <unit>` stopped and removed the container in 206 ms and the session showed `stopped`. It survives a web-UI restart exactly like today's units. `podman run -d` from the app also survives (the container is owned by conmon), but then nothing ties it to systemd and a reboot loses it.
- Alternatives: `--restart` plain: `on-failure:2` restarted a crashing container exactly 2 times (RestartCount 2, status exited); `podman-restart.service` is installed but disabled (needed for restarts at boot). **Quadlet** is available (`/usr/libexec/podman/quadlet`, `podman-user-generator` present); a `.container` file parsed fine in a dry run (`Memory=` is not a supported key in 5.4: use `PodmanArgs=--memory 512m`; `PidsLimit=` is). Quadlet = static files per session in `~/.config/containers/systemd/`, then `daemon-reload`: more moving parts than a transient unit for sessions created on the fly. **Recommendation: transient `systemd-run` + foreground `podman run --rm`.**
- Stop: from the host `herdr session stop <name>` (socket) -> the server exits 0 -> the container exits 0 (verified), or `podman stop -t`/unit stop (267 ms for `podman stop -t 5`). Cold start: `podman run -d` -> session `running` in **181 ms**; first host CLI call 103 ms, then 7 ms.
- **State on stop/start:** the session dir is the mounted host dir (`session.json`, `session-snapshots/`, logs): after `podman stop` + `start`, the workspaces and panes came back (`w1` + panes `w1:p1`, `w1:p2`, cwd kept), shells restarted fresh, `agent_status` `unknown` until an agent re-reports (same as a host restart). The web UI page reconnected.
- Delete: `herdr session delete` works on the (stopped) host dir; the container is `--rm`, so nothing else; remove an orphan with `podman rm -f herdr-webui-<name>-*` guarded by the label.
- **Isolation bypass to block (tested):** with the container stopped, a HOST `herdr --session narrow server` started the same session from the same dir and restored it **on the host** (shell pid in the host pid namespace). The herdr CLI itself never auto-starts a server (`server_not_running` for list/create/agent commands), so the only path is the web UI's own `startSession`: it must look up the session's remembered mode and refuse to start a container session on the host. Keep the remembered mode OUTSIDE the mounted session dir (app data dir), else the agent could edit it.

## 7. Resource limits (GO)

cgroup v2 delegation: `/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/cgroup.controllers` = `cpu memory pids` (no `cpuset`, no `io`). Container with `--memory 512m --cpus 1 --pids-limit 256`: cgroup shows `memory.max=536870912`, `cpu.max=100000 100000`, `pids.max=256`.
- Memory hog (python allocating 50 MiB chunks) in a pane: killed (`Killed`, exit 137), `memory.events oom_kill 1`; herdr, the container and the host were fine (`OOMKilled=false` in `podman inspect` because only the child died).
- CPU: three busy loops under `--cpus 1`: `cpu.stat nr_throttled 105`, `throttled_usec ~20.4 s`: enforced; the host stayed idle (load 0.69).
- Fork storm (400 `sleep 20 &`): `pids.current=256`, `pids.events max 4`; **herdr's own API became unresponsive** (`Os { code: 104, kind: ConnectionReset }` on every CLI call while the pids cgroup was full) and recovered in about 20 s when the sleeps ended; the host was unaffected. The pids limit protects the host but the server shares the cgroup with the agents: use a generous limit (the spike's final script uses 1024) and expect a short hub outage when an agent forks wildly.
- Idle overhead (one container, herdr server, one web client): about **8 MB** cgroup memory (herdr RSS 23 MB), CPU 5415 us per second = about 0.5 % of one core, 13 pids.

## 8. Network (CONDITIONAL)

Default rootless mode here = **pasta** (netavark). Test servers on the host: `python3 -m http.server` on `127.0.0.1`, on the WireGuard address `10.0.0.2` and on `0.0.0.0` (the live UI on `10.0.0.2:8787` was NOT contacted; a throwaway server on the same address class stands in for it).

| From the container | Result |
|---|---|
| `https://example.com` | 200 (outbound works) |
| `127.0.0.1:<port>` (container's own loopback) | refused |
| host `127.0.0.1`-only server via `host.containers.internal` | refused (host loopback is NOT reachable by default) |
| host `0.0.0.0` server via `host.containers.internal` | **200** |
| server bound to the host's WireGuard address `10.0.0.2` | **200** (pasta connects out from the host netns, so every host-routable address works, including the wg network and its peers) |
| the host's own eth0 address, loopback-only server | refused |

Variants: `--network none` -> no outbound at all (also breaks pi, git push and the fd/rg download); `--network slirp4netns:allow_host_loopback=false` -> `10.0.2.2` (host loopback) refused but the wg address and `0.0.0.0` services STILL reachable; `slirp4netns:allow_host_loopback=true` and `pasta:--map-host-loopback,169.254.1.2` -> host loopback REACHABLE (do not use); `pasta:--no-map-gw` changes nothing for these. **Consequence:** the live web UI (listening on the wg address) would be reachable from an agent in a container (login still needs the token and is rate limited, but it is a path to the control plane). An allowlist is therefore real work (not implemented here): either (1) `--network none` plus an HTTP(S) CONNECT proxy on the host reached through a mounted unix socket with a domain allowlist (pi/git/curl via `HTTPS_PROXY`), or (2) a container netns firewall (rootless user namespaces own the netns, so an init step with `CAP_NET_ADMIN` inside the container can load nftables rules dropping RFC1918/link-local/wg destinations, then drop to uid 1000), or (3) bind the live UI to a socket/interface that pasta cannot reach. Pick (1) or (2) before offering the mode for untrusted agent work; for "same trust as today, just tidier" the default is acceptable.

## Surprises
- `pane process-info` pids are container-namespace pids (the lead's finding) and `readlink` targets (`/dev/pts/N`) are per-mount-namespace: both are traps for any host-side lookup.
- The pi extensions bake absolute host paths (quota guard, usage export); pi downloads fd/rg on first start; the pane shell is `/bin/sh` unless `SHELL` is set.
- herdr 0.9.5 as non-root with `HOME` and `XDG_CONFIG_HOME` pointing at mounted dirs: no plugin/lock-file issues seen; state is only `session.json`, `session-snapshots/`, logs under the session dir (nothing in `.local/state`); herdr created a `default` entry in the temp config root (shown `stopped`).
- No SELinux/AppArmor here, so no `:Z`/`:z` labels were needed (a different host would need them on every bind mount).
- Container names/labels survive nothing: with `--rm` the container is gone after stop, the session dir is the only persistent state.

## Product changes and build order (effort sketch, about 3 to 5 days incl. tests)
1. **Container helpers (pure, unit-testable), 0.5 d:** `containerPaneSize` (init host pid -> cgroup -> `NSpid` map -> `stty -F /proc/<p>/fd/0`), `containerOwns` (`/proc/<init>/net/unix` + container cgroup procs), plus a relaxed fd-target rule in `src/server/ptysize.ts` (keep the old host path unchanged).
2. **Backend seam in the lifecycle, 1 d:** a `SessionBackend` interface (spawn, unit state, stop, owns, pane size) with today's code as `host` and a `podman` implementation (`systemd-run --user ... podman run --rm --name herdr-webui-<name>-<hex> --label ...`); `lifecycle.ts` calls it instead of `spawnServer/unitState/stopUnit/owns` directly. New config key `sessionBackend: "host" | "podman"` (default host, global default for new sessions) plus the container options (`containerImage`, `containerMounts`, limits).
3. **Per-session remembered mode + refusal, 0.5 d:** a small app-owned file (`~/.local/share/herdr-webui/session-backends.json`, outside any mount); `startSession` of a podman session always uses the container backend (never host); `streams`/`ptysize` pick the pane-size path by the session's mode.
4. **Image and mounts, 1 d:** a Containerfile under `deploy/` (debian:13-slim + git, openssh-client, ca-certificates, curl, procps), a build/install step, the per-session mount set (project dir rw at the same path, uploads dir ro, cache dir at the baked path, narrow session dir, fresh per-session pi agent dir with copied extensions, fd/rg, dedicated signing-agent socket dir, herdr + pi install + node `:ro`), `SHELL=/bin/bash`, limits.
5. **Team scripts and UI, 0.5-1 d:** the team start preflight (`teamPreflight`/`teamEnv`: host paths versus container paths), a backend choice at "New session" in the UI.
6. **Tests and docs, 1 d:** unit tests for 1 to 3, an e2e that skips without Podman (container session: stream, take control, fill size, reconnect after `podman restart`), `docs/e2e.md`, deploy docs; network allowlist (item 8) as a separate decision.

## What I could NOT test
- A real model turn in the container (no credentials): so no real quota-guard WAIT, no `usage-export` write, no pi session files, no real agent flow beyond idle detection and prompt delivery.
- Starting a team through the web UI / herdr-team-setup scripts, `session_new` through `lifecycle.ts`, push/activity alerts, uploads/attachments through the app, the History overlay in a container.
- Rebooting the machine (restart policy at boot, `podman-restart.service`, Linger) and a systemd-managed quadlet unit end to end (only a dry run).
- rootless Docker (the lead's earlier finding stands), other hosts (SELinux, cgroup v1, older Podman, a non-1000 uid), networks other than pasta/slirp4netns, `--network none` with a proxy.
- Pid-mapping under heavy churn (many containers, pid reuse), and the exact failure mode of a pane whose foreground process exits between `process-info` and the stty.
- An untracked empty file `oom` appeared in the repo root at 11:04 during the memory test; I did not create it on purpose and did not delete it.
