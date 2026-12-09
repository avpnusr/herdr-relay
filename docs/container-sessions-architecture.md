# Container sessions: architecture note for maintainers

Audience: someone who has not seen this work and has to change, debug or review it. This note describes the code **as implemented** (module headers and behaviour were read from the source; where an earlier design differs from the code, the code wins and the difference is called out). The user-facing description (what it does, the config keys, the allowlist, the install order) lives in the README's "Container sessions" section and `deploy/README.md`; the owner-run assets (image, signing agent, bridge tree) in `deploy/containers/README.md`. Placeholders only: the owner's Git host is `git.example.internal` (ssh port 2222), a home directory is `/home/<user>`, the in-container home of the agent user is written `$AGENT_HOME`.

**Superseded design.** An early design reached a container session through `/proc/<pid>/root/...`. That design is **dead** (it is an escape hatch, see section 3). Nothing in the code accepts a `/proc` path as a reach. Ignore any older text that describes it.

## 0. What it is, in one paragraph

A *container session* is a normal herdr session (list, tree, streams, Take control, Reply, resize, alerts) whose herdr **server** runs inside a rootless Podman container instead of on the host. The container sees only the project directory, its own session directory and agent home, read-only code (herdr, pi, node, the Claude CLI, the Claude bridge), and **no network except a per-session allowlisting CONNECT proxy** reached over a unix socket. The web UI (host) talks to the container's herdr through a **pinned, hard-linked socket**, never through a path the container controls. Everything is opt-in: with `containers` absent or `enabled: false` the app behaves byte for byte as before (GUARD rows pin this).

## 1. Threat model (10 lines)

1. The agent in the container is **hostile or compromised** (prompt injection, a malicious dependency). It runs as the owner's uid inside a user namespace (`--userns=keep-id`), all capabilities dropped, no-new-privileges, read-only rootfs, `/tmp` tmpfs.
2. It fully **controls**: the project directory (rw), its session directory (rw; includes the `herdr.sock` / `herdr-client.sock` inodes), and its agent home (rw). It can plant symlinks, FIFOs, swap files, rename `.git`, write hooks and git config.
3. The host must therefore **never**: follow a path inside those trees, connect to a socket path it did not pin, `stat`/`read` them without no-follow + fd checks, run git on them with a config it did not scan, or execute anything it wrote (hooks, `core.fsmonitor`, `core.sshCommand`, ...).
4. The container must reach **nothing off the allowlist**: no web UI, no host loopback, no private ranges, no host interface addresses, no IP literals; a hostname is matched by name AND must match the TLS SNI.
5. **Credentials are minimal**: one provider key (ollama) derived from the owner's auth file, one Claude token in a 0600 env file, one shared signing key reachable only through an ssh-agent socket. Nothing is ever in argv, an audit line or a log.
6. A *request* (the ws `session.new`) can only say "container: true" and pick a directory: it cannot choose mounts, flags, image, env or allowlist entries. Every path in the podman argv is built server-side from validated names and a realpath'd directory.
7. Failing closed beats working: a corrupt mode file refuses every start, a failed scan refuses the next start, an unproven container is rolled back.
8. Residuals that are accepted and documented: domain fronting on shared CDNs (the allowlist is name-level), the shared signing key (section 6), verbatim copy of zlib/JPEG payload bytes in uploads (not container-related), a legitimate owner git hook makes a project refused in v1.
9. The proxy and the status code run as the owner uid; the proxy is itself sandboxed (section 7).
10. A stolen web login could create container sessions inside `roots`, the forbidden table and the cap; it cannot choose what the container sees.

## 2. Module map

| Module | Role |
|---|---|
| `src/shared/containers.ts` | `CONTAINER_WHY` token list, `ContainersStatus` (browser-bundled, no `node:` imports) |
| `src/server/containersconfig.ts` | the strict `containers` config validator, `AllowEntry`, defaults |
| `src/server/containerpreflight.ts` | read-only pre-flight, returns the first failing `why` |
| `src/server/containerpaths.ts` | forbidden-directory table, `checkProjectDir`, the exact mount table (`containerMounts`), `gitIntegrity` |
| `src/server/gitguard.ts` | the START/STOP `.git/config` hash + `.git` identity guard, fixed texts |
| `src/server/sessionmodes.ts` | the mode file (`session-backends.json`), `MOUNT_PATH_RE`, `modeOf` |
| `src/server/podmanargv.ts` | the constant `podman run` template, `ENV_CONSTANTS`, `assertSafePodmanArgv` |
| `src/server/containerassets.ts` | per-session agent home, derived auth, env file, cleanup |
| `src/server/containerreach.ts` | `pinSocket`, `createReachRoot`, `removeReachRoot` |
| `src/server/herdr/cli.ts`, `socket.ts`, `stream.ts` | session-scoped plumbing (`Reach`), `setReachDataDir`, `validReachRoot` |
| `src/server/containerproc.ts` | `resolveInit`, `containerOwns` (the ownership proof), `containerPaneSize` |
| `src/server/containerruntime.ts` (+ `.types.ts`) | the runtime assembly: `begin` / `stopped` / `remove` / `adopt` / `reachOf` |
| `src/server/netproxy.ts`, `netallow.ts` | the CONNECT-only proxy and the pure allowlist matcher |
| `src/server/netunit.ts` | the systemd unit manager of the proxy (`NetUnits`) |
| `src/server/containerreconcile.ts` | startup reconcile (adopt vs orphan removal) |
| `src/server/containerseams.ts`, `containerunits.ts` | the real fs/proc/exec seams, `activeStateIsLive` |
| `src/server/containertree.ts` | hardening of a container herdr's snapshots (the container's herdr is adversarial) |
| `src/server/containers.ts` | `containersFor`: the one wiring helper `main.ts` calls |
| `src/server/lifecycle.ts` | the lifecycle seam that calls the runtime (`containers?: ContainerRuntime`) |
| `web/src/containers.ts` (+ dialog/sidebar/reply dialog) | status signal, fixed texts per token, the checkbox, the tag |
| `deploy/containers/*` | Containerfile, `entry.sh`, `build.sh`, `bridge.sh`, `install-keys.sh`, signing-agent unit |

The lifecycle depends only on the `ContainerRuntime` interface (`containerruntime.types.ts`); it never touches podman, paths or the mode file itself.

## 3. The reach (how the host talks to a hostile directory)

**Problem.** The container's herdr server creates `herdr.sock` and `herdr-client.sock` inside the session directory, which is a rw bind mount the container controls. The container can replace `herdr.sock` with an **absolute symlink** to a host socket. `/proc/<pid>/root/...` is not a chroot: the kernel resolves an absolute symlink against the *caller's* root, so both the host path and the `/proc/<init>/root` path reached the host target (measured: 147 of 1000 lstat-then-connect races). Therefore:

* **`/proc` is never a reach path.** `validReachRoot` refuses every root under `/proc` (self/root/task/cwd, doubled slashes, `/./`), checked on the *resolved* path, before any spawn. `socket.ts` does the same for `XDG_CONFIG_HOME`.
* **The pin** (`pinSocket`, `containerreach.ts`): `open(path, O_PATH | O_NOFOLLOW)` (`O_PATH = 0o10000000`, hard-coded because node's `fs.constants` lacks it), then `fstat` **the fd**: a symlink opens successfully with `O_PATH` and fstats as `S_IFLNK` (that is the refusal, race-free), anything that is not an `S_IFSOCK` owned by our uid is refused. Connects use `/proc/self/fd/<n>` of the *pinned fd*: the one place a `/proc` shape appears, and only inside the process, never accepted from outside. A path swap after the pin cannot redirect it (0 of 1000 under attack).
* **Hard links into a synthetic root.** The herdr *CLI* children and the terminal stream client need a config root (`XDG_CONFIG_HOME` + `--session <name>`); fd inheritance with `HERDR_SOCKET_PATH` does not work for `--session` calls or the client socket. So after the ownership proof (section 4) `createReachRoot` builds `<dataDir>/r/<8 hex>/herdr/sessions/<name>/` (the one-letter dir `r` keeps the path short; `begin` still refuses a too-long name with why `name` - the budget is the LONGEST socket `herdr-client.sock`: `len(dataDir) + 11 + 16 + len(name) + 18 <= 107`, i.e. names up to 27 for a 35-char dataDir, up to 25 for the owner's 37) (all levels lstat-checked top-down: real dir, our uid, mode 0700, realpath equals itself; each missing level created non-recursively 0700) and links both sockets into it: a child `/bin/ln -L /proc/self/fd/3 <temp>` with the pinned fd inherited as fd 3 (`linkat(AT_SYMLINK_FOLLOW)`; node has no linkat-by-fd), then lstat the temp (socket, our uid, **same ino as the pinned fd**), then atomic `rename` into place (a stale link from an earlier start is replaced). Every CLI child and `HerdrSocket` of a container session uses `XDG_CONFIG_HOME=<reach root>`. A restart re-binds new inodes; stale links answer `ECONNREFUSED`, which is safe, and `begin` re-links after every start.
* **The trusted dataDir.** `setReachDataDir(dataDir)` is called **once** at startup by `containersFor` (realpath'd); a second call with a different value throws (a same-process divergence is audited as `container_reach_datadir_divergence`). `validReachRoot` and `createReachRoot` derive the root from *that* value only, never from a per-call argument: a forged `{root, dataDir}` pair cannot pass. Until `setReachDataDir` ran, `validReachRoot` fails closed. The accepted shape is exactly `<dataDir>/r/<8 lowercase hex>`.
* **Never the real config root.** Container session directories live under `<dataDir>/container-sessions/<name>/cfg/herdr/sessions/<name>` (outside the real herdr config root), so the host's own `herdr session list/stop/delete` never sees or follows them. `session stop`/`delete` against a container's real dir followed a planted symlink and stopped a *host* session in an early experiment. A container session is therefore stopped through the reach root (or the unit), and **deleted by us with a no-follow walk**, never by `herdr session delete`.

## 4. The lifecycle, in the order the code runs

### 4.1 `begin` (new or start; `containerruntime.ts`)

Pinned order (as implemented):

1. **Pre-flight** (`deps.preflight`, cached 60 s by `containersFor`): not ok -> refuse with its `why`.
2. **Mode file corrupt** -> `failed` (fail closed, before anything else).
3. **Stored `gitTamper`** (a previous STOP verdict) -> `why: git`.
4. **Live-unit check** for an existing entry (`unitActive`, an exec error counts as live): a still-running unit -> `exists`.
5. **Stored `gitUnverified`** (a previous stop whose scan could not run): the scan runs *first*, container is down; tamper -> persist `gitTamper`, audit, activity record, `why: git`; clean -> the mark clears.
6. **Cap**: `modes.names().length` + this name if new + a hub-running session of that name, against `maxSessions` -> `why: cap`.
7. **Socket-path caps**: (a) the proxy dir is HEX-keyed - `<dataDir>/container-net/<8 hex>/p.sock` (hex = first 8 of sha256(instance + name); it is the suffix of the **net** unit and the name of the reach root dir, **not** of the container unit, whose suffix is random per start) - so that path stays ~70 chars for any legal name; the 100-char cap is only a safety net for a pathological dataDir: `why: net`. (b) The reach budget: `len(dataDir) + 11 (/r/<8hex>) + 16 (/herdr/sessions/) + len(name) + 18 (/herdr-client.sock) <= 107` (`reachSocketPathLen`; the longest socket in a session dir, a real run shows exactly `herdr.sock` and `herdr-client.sock` as unix sockets there): longer -> `why: name`, before anything is created. libuv truncates a longer path silently and the connect reports a bare ENOENT, so a session that only fit `herdr.sock` used to be created, look running and be unusable.
8. **Directory rules** (`checkProjectDir`): realpath, charset, real directory, not `$HOME`, not the sensitive home set, any dot-dir under `$HOME`, not overlapping the forbidden table or another container session's project (both directions), inside `roots` (realpath'd at use). Failure -> `why: root`.
9. **`guardStart`** (section 8): submodules refused, `.git` scan, baseline compare/record. Failure -> `why: git`.
10. **`ensureAgentHome`** (section 6): derive auth, read token, build the new home in a sibling temp, swap at the top level. Failure -> `failed`.
11. **Session dir + marker**: create `<sessionDir>` with the ideas-dir rules (0700, uid, no symlink in the chain; for a start an existing dir is checked then `chmod 0700`), then write the host-owned `.hw-container` marker.
12. **Mounts** (`containerMounts`, section 5) and the **dev:ino records** of every source (`stat`).
13. **Mode entry** written (`modes.set`, atomic) *before* the spec is returned. A write failure rolls everything back.
14. **Proxy dir** `<dataDir>/container-net/<8 hex>` (0700, netDirHex). The net unit is **not** started here.
15. **Spec**: `podmanRunArgv(...)` (the constant template, section 5).

Any refusal after step 10 rolls back through one path: for a *new* session the net unit, agent home + env file (the token!), the session dir and the entry go; for a *start* only the runtime-owned bits and the marker file (the session dir holds herdr's saved state and stays). `begin` is wrapped: it audits `container_started {name, unit}` on success and `container_refused {name, code}` on refusal.

### 4.2 Spawn, `afterSpawn`, proof, reach (called by the lifecycle after `spawnServer`)

1. `cli.spawnServer` builds the systemd-run argv itself: it **derives** the env-file path from the trusted data dir, requires the unit props to equal the constant pair (`StandardError=journal`, `TimeoutStopSec=20`), and runs `assertSafePodmanArgv` (a structural, position-by-position scan: exact flags in exact order, each value by its own rule, mounts as `--mount type=bind,...` only) before any child exists.
2. **`afterSpawn`**: start the **net unit** with `PartOf=`, `BindsTo=` and `After=` the container unit. It is started **after** the container unit exists because `BindsTo` on a not-yet-existing unit fails on real systemd (measured). The *container* unit has **no** dependency on the net unit: a proxy crash must never kill the session (`Restart=on-failure` brings the proxy back in about 1 s; the container's read-only dir mount follows a re-created socket). The start waits <= 5 s for `p.sock`; failure stops the container (mandatory: it is already running), rolls back, `why: net`.
3. **Ownership proof**: `podman inspect --format '{{json .ID}}\n{{json .State.Pid}}\n{{json .Config.Labels}}\n{{json .Mounts}}'` (narrow format; retried every 250 ms up to 5 s; the output shape is validated field by field and a malformed shape fails closed) -> `resolveInit` (labels `herdr-webui.session` and `herdr-webui.instance` match, a mount whose *source* is exactly our session dir sits at `/cfg/herdr/sessions/<name>`, and `/proc/<pid>/cgroup`'s `0::` path **ends in `/libpod-<the inspected 64-hex id>.scope`**: a reused pid shows another scope) -> the **mount TOCTOU check** (for every recorded mount, `lstat` of `/proc/<pid>/root<dst>` must not be a symlink and must have the recorded dev:ino; a mismatch audits `container_mount_mismatch`, stops the net unit, fails; this is a read-only comparison, not a reach) -> `containerOwns`.
4. **`containerOwns`**: in the container's own `/proc/<init>/net/unix` the in-container path `/cfg/herdr/sessions/<name>/herdr.sock` must have **exactly one** listening row, and that socket inode must be held through an open fd by a pid in the container scope's `cgroup.procs`. The inode seen inside the container namespace deliberately **differs** from the host `fstat` ino of the pinned file; the two are never compared. The fd walk is bounded (4096 fds per pid, 16 384 links in total; the argv pins `--ulimit nofile=4096:4096`).
5. **Reach** (`createReachRoot`, section 3), then the init is cached; every later call re-validates the cgroup line still names the same scope.

The lifecycle's `confirmOurs` uses the runtime's `socket()`/`owns()` for container sessions (never `listSessions`' entry), and every failure there is *ours*: roll back, never "someone else won".

### 4.3 Stop

`lifecycle.stopSession` for a podman name: `herdr session stop` **through the reach root**; if that fails, `stopUnit` (the container stop through podman by the unit's container name from the entry; the unit's name segment must be this session) and the error surfaces; if the reach is gone, `stopUnit` directly (never the host stop path, which would run against the real root). In a `finally` the runtime's `stopped(name)` always runs, so nothing leaks:

1. net unit stopped and removed (proxy dir + `allow.json`), reach root removed;
2. **poll `unitActive`** (250 ms steps, bound `stopBoundMs` default 30 s; an exec error counts as live): at +10 s a nudge `podman stop --time 2 <ctr>`; still active at the bound -> persist `gitUnverified: true`, audit `container_git_unverified`, activity record, keep the state (a later stop/start retries): **the scan is never dropped and a live repo is never scanned as final**;
3. only when the unit is inactive: `guardStop` (section 8). A failing scan persists `gitTamper: true` (retried once; `container_git_tamper_unstored` if it still cannot be stored), audits `container_git_tamper` and writes an activity-feed row.

### 4.4 Delete (`remove`)

`remove` is only for a podman name; **dirs first, the mode entry last**: net stop+remove, reach root, `removeAgentHome` (agent home + env file, no-follow `rm`; on failure the guarded `podman unshare rm -rf` fallback runs only after realpath/lstat re-checks), `rm -rf <dataDir>/container-sessions/<name>` (same fallback). Any failure throws and the **entry survives** so a retry works. A host name that only has a stale entry uses `forget` (entry only). `herdr session delete` is never used for a container session.

### 4.5 Restart and adoption

After a web-UI restart the in-memory state is gone; the entry (dir + unit of the last start) rebuilds it. `adopt(name)` marks live; the ownership proof is **re-run lazily** by the reach. The net units are adopted first from the production record layout `<dataDir>/container-net/<8 hex>/allow.json` (see section 9): a sweep that looks for any other layout adopts nothing and the hub lists every running container session as stopped (without that sweep a restart adopts nothing). `stopped()` rebuilds a missing state from the entry so the STOP scan still runs after a restart. Section 9 covers the startup reconcile.

## 5. The mount table (`containerMounts`) and the nested-mountpoint trap

In this exact order (every `src` and `dst` must match `MOUNT_PATH_RE`: absolute, `[A-Za-z0-9._@+=/-]`, <= 1024 chars, no `..`):

| # | Source (host) | Destination (container) | Mode |
|---|---|---|---|
| 1 | `<dataDir>/container-sessions/<n>/cfg/herdr/sessions/<n>` | `/cfg/herdr/sessions/<n>` | rw |
| 2 | `<sessionDir>/.hw-container` | `/cfg/herdr/sessions/<n>/.hw-container` | ro (the marker; host-created first, a mountpoint cannot be unlinked) |
| 3 | the project dir (realpath'd) | the same path | rw |
| 3b | `<project>/.git/hooks`, `<project>/.git/config` | same paths | ro (only when `.git` is a real directory; hooks is created empty 0755 on the host if absent, non-recursive mkdir; a missing config, a `.git` *file* or symlink refuses `root`) |
| 4 | `<dataDir>/container-agents/<n>` | `$AGENT_HOME` | rw |
| 5 | `herdrBin` | `/usr/local/bin/herdr` | ro |
| 6 | pi install dir (realpath) | `/opt/hw/pi-install` | ro |
| 7 | `realpath(<nodeDir>/current)` | `/opt/hw/pi-node` | ro |
| 8 | the Claude CLI **file** (optional) | `/opt/hw/claude/claude` | ro |
| 9 | `<bridgeDir>/node_modules` | `/opt/hw/bridge/node_modules` | ro |
| 10 | `<dataDir>/container-assets/usage-cache` | `/opt/hw/usage-cache` | ro |
| 11 | the signing-agent socket **directory** | `/run/hw/agent` | ro (the directory, never the socket file: an agent restart re-creates the socket and a file mount would keep the dead inode) |
| 12 | `<dataDir>/container-net/<8 hex>` | `/run/hw/net` | ro (`p.sock`, `allow.json`) |

Rules enforced on the table: the ro *code/config* sources are realpath'd and must not be, contain or lie inside `$HOME`, `~/.ssh`, `~/.claude`, `~/.config`, the key dir, the token file's directory, or the data dir (exact-realpath exemptions only for the product's own `container-assets/bridge/node_modules` and `usage-cache`); the Claude CLI must be a regular file whose *basename* does not look like a credential; pi/node/bridge sources must be real directories.

**The nested-mountpoint trap.** A bind mount whose destination lies *inside another rw host-backed mount* makes runc create the missing mountpoint directory in the **host** directory behind it, owned by a **sub-uid** of the user namespace; `rm -rf` of the agent home then fails and only `podman unshare rm -rf` can remove it. So: no rw destination strictly inside another rw destination, and an ro destination inside a rw mount only if the host pre-created that exact mountpoint (the marker, `.git/hooks`, `.git/config`). All read-only assets live under `/opt/hw/*` and are reached from the agent home by two fixed in-container symlinks created on the host side: `$AGENT_HOME/.pi/agent/install -> /opt/hw/pi-install` and `$AGENT_HOME/.local/share/pi-node/current -> /opt/hw/pi-node`. After a start/stop cycle `find <agent home> <session dir> ! -user <uid>` must be empty (integration expectation).

`/run` inside the image is root-owned and not writable by the agent uid: only mount directories there, never write.

The podman argv template (constant; `podmanargv.ts`): `run --rm --pull=never --init --name <herdr-webui-<n>-<hex8>> --label herdr-webui.session=<n> --label herdr-webui.instance=<hex8> --userns=keep-id --user <uid>:<gid> --network none --cap-drop=ALL --security-opt=no-new-privileges --read-only --tmpfs /tmp:rw,nosuid,nodev --stop-timeout=10 --memory M --cpus C --pids-limit P --ulimit nofile=4096:4096 --env-file <server-owned> --env <fixed constants>... --mount ... <image> /usr/local/bin/entry.sh <n>`. The fixed `--env` set (`ENV_CONSTANTS`): `HOME`, `SHELL=/bin/bash`, `XDG_CONFIG_HOME=/cfg`, `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY=http://127.0.0.1:3128`, `NO_PROXY`, `NODE_USE_ENV_PROXY=1`, `NODE_OPTIONS=--disable-warning=UNDICI-EHPA`, `SSH_AUTH_SOCK=/run/hw/agent/agent.sock`, `GIT_SSH_COMMAND` (ssh over the proxy with `socat PROXY`). No request-chosen env, ever.

## 6. Credentials

* **Provider key (ollama).** The source is `<piAgentFrom>/auth.json` (may be a symlink: resolved **once** with realpath, then read fd-based with `O_NOFOLLOW|O_NONBLOCK`, regular file, owner checked, <= 256 KiB). Only the `ollama-cloud` entry crosses, only its `type` and `key` fields (strings, no control characters, `key` printable ASCII 8..2048). Anything else (other providers, refresh tokens, extra fields) is dropped; an entry without a key, a non-object or an unreadable source refuses the start; a missing entry yields `{}`. Written 0600 as `$AGENT_HOME/.pi/agent/auth.json`.
* **Claude token.** Read from `claudeTokenFile` only if it is a **0600, uid-owned, single-line, <= 4 KiB regular file** (fd-based) matching `^[A-Za-z0-9._-]{8,2048}$`. It lands **only** in the 0600 env file `<dataDir>/container-env/<name>.env` as `CLAUDE_CODE_OAUTH_TOKEN=<token>` (the file's *path* is in argv, its *content* is read by podman and never rides argv, an audit line, a log or the web UI process env). Any failure (0644, symlink, FIFO, foreign owner, two lines, a space) produces an **empty** env file: never a partial secret. A refused credential never leaves anything behind (everything is read and validated before anything is created). Renewal: re-run `claude setup-token` and replace the file; it takes effect on the next start (the env file is rewritten at every start).
* **Agent home content** (built whole in `<dataDir>/container-agents/.new-<n>`, swapped at the **top level only**: old aside -> new in place -> no-follow removal of the old, so a planted symlink at any depth dies with the old tree): the pi launcher/`fd`/`rg` copies and the managed extensions (`quota-guard`, `usage-export`, `herdr-agent-state.ts`) copied with a no-follow tree copy (symlink entries are skipped), `settings.json` (a `packages` entry pointing at the bridge mount), `claude-bridge.json` (`pathToClaudeCodeExecutable` = `/opt/hw/claude/claude`), the two fixed symlinks, and a fresh `.claude`. **Kept** across refreshes: `.pi/agent/sessions` and `.claude`, copied out of the old (hostile) home with a bounded no-follow walk (<= 4096 files, 64 MiB, depth 24; only regular files and dirs; each file read fd-based; FIFOs/sockets/symlinks skipped, never a wedge).
* **Signing agent and the shared-key residual.** `deploy/containers/install-keys.sh` creates ONE dedicated unencrypted ed25519 pair and a host-wide `ssh-agent` user unit; only the agent's socket **directory** is mounted (ro) into every container. If `signing` is configured, `ensureAgentHome` writes `.gitconfig` (`gpg.format=ssh`, `user.signingkey=<public key>`, `commit.gpgsign=true`, values validated: no control characters, no leading `[`/`]`) and `.ssh/config` (ssh hosts from the allow list's `proto: "ssh"` entries, `IdentityAgent` = the agent socket, `ProxyCommand socat - PROXY:127.0.0.1:%h:%p,proxyport=3128`), plus an optional `known_hosts` copy. **Residual, by design:** the key is shared: every container can authenticate as it, sign any payload (the agent is a *signing oracle*; it cannot reveal the key), and push to every repository where the public key is registered as a deploy key; the private key is an unencrypted 0600 file readable by every host process of the owner. Register it only with least privilege (read-only deploy keys where pushes are not needed). A key per project would need a per-session agent.

## 7. The network path

* **One proxy process per session**, started as its own systemd user unit `herdr-webui-<name>-<hex8>-net.service` by `netunit.ts` (`hex8` = first 8 hex of `sha256(instance + name)`, stable per session; the **container** unit `herdr-webui-<name>-<8 hex>.service` has a random suffix per start). It is `Type=simple`, `PartOf`/`BindsTo`/`After` the container unit, `Restart=on-failure`, `RestartSec=1`, `--collect`, and sandboxed: `MemoryMax=128M`, `TasksMax=64`, `KillMode=control-group`, `NoNewPrivileges=yes`, `ProtectSystem=strict`, `ProtectHome=read-only`, `ReadWritePaths=<proxy dir>` (the only writable path), `PrivateTmp=yes`, `RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK`, `SystemCallFilter=@system-service`, `--setenv=HW_NET_SESSION=<name>`.
  * **Trap: `AF_NETLINK` is required** in `RestrictAddressFamilies`: node's `os.networkInterfaces()` (used to compute the host's own addresses) throws without it. **Trap: `PrivateTmp=yes` hides `/tmp` inside the unit**, so the proxy script must not live under `/tmp`; production runs the checkout's own `netproxy.ts` (derived from `import.meta.url`, readable under `ProtectHome=read-only`), never a data-dir copy.
* **argv and config.** `node <netproxy.ts> <proxyDir>/p.sock <proxyDir>/allow.json`. The allowlist reaches the unit through the 0600 JSON file `allow.json` (`{instance, hex, unit, allow}`), **never argv**; it is written with `flag: "wx"` after removing a stale one (a symlink planted in between makes the write fail). The proxy dir is `<dataDir>/container-net/<8 hex>` (the same hex as the unit; the directory the container mounts ro at `/run/hw/net`); it is **not** under `XDG_RUNTIME_DIR` (the argv scan refuses `/run/user` sources). The socket is `p.sock` 0600 in a 0700 dir, total path <= 100 chars. **Record layout:** the only record is that `allow.json` (`{instance, hex, unit, allow}`); there is no flat `<name>.json`.
* **In the container.** `entry.sh <name>` (validates the session name with the app's rule) runs a supervised `socat TCP-LISTEN:3128,fork,bind=127.0.0.1,reuseaddr UNIX-CONNECT:/run/hw/net/p.sock` forwarder, waits up to 10 s until it listens, then `exec`s `herdr --session <name> server`. The container has `--network none`; all proxy-aware tools (curl, node fetch with `NODE_USE_ENV_PROXY=1`, git https, git ssh via `ProxyCommand`, npm, the Claude CLI) go through `127.0.0.1:3128`.
* **Proxy rules** (`netproxy.ts`, `netallow.ts`). Only `CONNECT host:port HTTP/1.x` (uppercase method; absolute-form and everything else refused). The request line is capped at 1 KiB before parsing, headers at 8 KiB. The host is normalised (`normaliseHost`: printable ASCII tested *before* lowercasing, one trailing dot stripped, labels 1..63 of `[a-z0-9-]`, no IDN/`xn--`, **every IP form refused**: dotted, decimal, hex, octal, short) and matched by `matchAllow`: exact host, or `*.suffix` matching **one label only**; the port must be listed on the entry; first match wins. The name is resolved **once** (`dns.promises.lookup`, honours `/etc/hosts`/nsswitch, raced with a 2 s bound), the addresses are filtered with `net.BlockList` on parsed addresses (public only unless the entry has `allowPrivate`; the host's **own interface addresses are re-read per connect and refused**, including mapped/compat/NAT64 embedded forms), and the upstream connects to the **checked literal** (never the name; no re-resolution). After `200 Connection Established` the first bytes decide: TLS entries require a ClientHello (first byte `0x16`) whose **SNI equals the CONNECT host**; ECH/ESNI extensions refuse; a duplicate SNI refuses; an SSH banner is only accepted on `proto: "ssh"` entries (those skip the peek and connect at once). A hello fragmented across TLS records is refused. Every failure after the 200 is silent (no error text).
* **Caps per proxy process:** 32 concurrent tunnels per session, 128 per process (the slot is reserved synchronously at the cap check and released exactly once), 5 s to complete the request + headers + hello (slowloris), 5 s upstream connect, 5 min idle, ClientHello <= 16 KiB.
* **Log shape.** One JSON line per refusal on stdout (the journal): exactly `{ts, session, host, port, why}`; `host` is re-validated (a plain lowercase dotted name or the literal `invalid`); at most one line per second per `why`. Refusal words: `line`, `headers`, `method`, `connect`, `name`, `host`, `port`, `proto`, `hello`, `sni`, `ech`, `addr`, `own`, `resolve`, `handshake`, `cap`. The proxy's refusals go to **its own journal**, not the app's audit.
* **Defaults and config.** `allow` **replaces** the defaults when present. Defaults: `api.anthropic.com:443`, `ollama.com:443`, `github.com:443`, `ssh.github.com:443` (`proto: ssh`). Opt-in via config only: `registry.npmjs.org:443`, and the owner's Git host on port 2222 with `allowPrivate: true, proto: "ssh"`. An ssh entry MUST be `proto: "ssh"` (a TLS entry deadlocks 5 s on the server banner). Wildcards are refused over public suffixes, user-hosting zones and the write-capable code hosts; an exact entry inside such a zone stays allowed (the owner's explicit choice).
* **Names.** `netproxy.ts` validates `HW_NET_SESSION` with the shared `isSessionName` (the earlier lowercase-only check made an uppercase name end in `why: net` after the 5 s wait; fixed since). The unit regexes (`ctrOf`, the adopt sweep) accept `[A-Za-z0-9._-]`.

## 8. The mode file and the git guard

### 8.1 `session-backends.json` (`sessionmodes.ts`)

`<dataDir>/session-backends.json`, mode 0600 in the 0700 data dir, **outside every mount**. Format `{"v":1,"sessions":{"<name>":{...entry...}}}`. A *missing* file means "no container sessions"; an unreadable or corrupt file (wrong mode/owner, not a regular file, > 1 MiB, bad JSON, `v` != 1, a name failing `isSessionName`, an entry with an unknown or wrongly typed key, a non-normalised `dir`, a data dir that is not 0700/our uid/realpath-equal) marks the store **corrupt**: `modeOf` answers `"refused"` for *every* name, `set`/`remove` answer `"failed"`, and one `container_modes_corrupt` audit line is written per incident. The read is fd-based (`O_NOFOLLOW|O_NONBLOCK`, fstat regular + uid). Writes are one synchronous section: temp file `wx` 0600, fsync, rename; torn temps (`.session-backends.<hex>.tmp`) older than 10 minutes are swept; a failed write restores memory to what the disk holds. Names are the only path-derived input and are validated first.

Every key of an entry (`ModeEntry`; the validator accepts **exactly** these):

| Key | Type | Meaning |
|---|---|---|
| `backend` | `"podman"` (required) | the container marker |
| `dir` | absolute, normalised, `MOUNT_PATH_RE` (required) | the realpath'd project directory |
| `gitSha` | 64 hex | sha256 of `.git/config` at the first START |
| `gitIno` | `<realpath>\|<ino>` | the `.git` directory's identity at the first START (btrfs/NFS renumber `dev`, so only the ino counts) |
| `hadGit` | boolean | whether `.git` existed at the first START |
| `gitTamper` | boolean | a STOP-side tamper verdict, persisted: the next start refuses `why: git` |
| `unit` | `herdr-webui-<name>-<8hex>.service` | the unit of the **last** start, so `stopUnit`/`stopped` work from the entry alone after a restart |
| `gitUnverified` | boolean | a stop whose scan could not run (the unit would not die): the next start scans first |

### 8.2 The git guard (`gitguard.ts`, `containerpaths.ts`)

Reason: the project is rw, so a hostile agent can plant `.git/hooks/*` or `core.fsmonitor`/`core.hooksPath`/`core.sshCommand`; the **next host git** run on that tree would execute it **on the host as the owner** (measured: `mv .git .git.old; mkdir .git` bypasses the ro sub-mounts and a planted hook plus `core.fsmonitor` ran on the host). The sub-mounts are therefore *casual-case only*; the scan is the control.

* `gitIntegrity(dir)`: `.git` must be a real directory; `.git/hooks` and every module's hooks must be real directories holding only regular `*.sample` files; `.git/modules` walked recursively (depth <= 4, <= 64 entries per level, lstat at every level); linked worktrees' `config.worktree` (<= 64). **Configs are parsed by git itself** (`git config --file <f> --no-includes --null --list`, absolute git binary, clean env: no system/global config, `HOME` = a temp dir, `cwd` = a temp dir, 5 s, 256 KiB cap, its own process group so the kill reaches children); a parse error **is** a tamper. The **main** config is scanned with a *denylist* (`core.hookspath`, `core.fsmonitor`, `core.sshcommand`, `core.askpass`, `core.editor`, `core.pager`, `core.gitproxy`, `core.worktree`, `core.alternaterefscommand`, `credential.helper`, `gpg.program`, `diff.external`, `sequence.editor`, `interactive.diffFilter`, whole sections `filter`/`pager`/`include`/`includeif`, `*.sshCommand`, `diff.*.textconv`, `merge.*.driver`, `url.*.insteadOf`, `protocol.*.allow`, `remote.*.uploadpack`/`receivepack`, `submodule.*.update`, and `alias.*` starting with `!`). Every **writable** config (module configs, `config.worktree`, worktree configs, and the main config of a `.git` created during the run) goes through an *allowlist* instead: `core.repositoryformatversion/filemode/bare/logallrefupdates/ignorecase/precomposeunicode/symlinks`, `extensions.worktreeconfig`, `remote.*.fetch`, `remote.*.url` only for `https://`, `ssh://` (not `ssh://-...`) or scp-style `user@host:path` (no `ext::`, `file:`, local paths, whitespace), `branch.*.remote/merge`, `submodule.*.url/active`, and `core.worktree` only relative with at most one `..`.
* `guardStart(dir, stored)`: a `.git/modules` directory means a **submodule repo: refused in v1** (`GIT_SUBMODULE_TEXT`). A stored `hadGit === false` (no `.git` at the first start) rescans with the writable allowlist and **never re-baselines**. Otherwise scan, then compare the **stored baselines first** (`gitSha`, `gitIno`; a mismatch refuses with `GIT_TAMPER_TEXT`: "the project's .git/config changed since the last container run: review it, then remove and recreate the container session"), and only a session *without* a baseline records one (a crash between start and stop must never re-baseline a tampered config).
* `guardStop(dir, stored)` at STOP: submodules, the scan (writable allowlist for the main config when `hadGit === false`), then the sha and ino compares. A stored sha is also compared against a `.git/config` that cannot be read as a regular file: `gitConfigSha` answers `"tamper"` (never the hash of an empty read).
* Consequence to document for owners: a project with a **legitimate** custom hook, `core.hooksPath` or a submodule is refused in v1.

## 9. Reconcile, adoption and the seams

**Startup (`containersFor(...).reconcile()`, called by `main.ts` after the hub starts; failure is non-fatal).** First `netUnits.adopt()`: lists `herdr-webui-*-net.service` (`--plain`, so a failed unit's leading bullet cannot shift the columns), sweeps `<dataDir>/container-net/<8 hex>/allow.json` (the production layout; an earlier version looked for flat `<name>.json` files that nothing had written for a long time, so a restart adopted nothing). The record gives the **instance** and, through its `unit` string, the session **name**; the hex is then **re-derived** from instance + name and must equal the directory name (the pin), and the unit and dir are derived from the name, so a hand-edited or forged record can neither stop an arbitrary unit nor delete another session's live dir (it is skipped); active units are adopted (their process keeps running), this instance's *inactive* leftovers get a `systemctl --user stop -- <unit>` and their proxy dir removed; another instance's units/dirs are never touched. Each adopted name becomes live in the runtime. Then `reconcile`: `podman ps -a --filter label=herdr-webui.instance=<this instance> --format {{.Names}}` (another instance's containers never appear); each name must match `^herdr-webui-<name>-<hex8>$`; a unit whose `ActiveState` is live (`activating`/`deactivating`/`reloading` count as live; a *thrown* runner reads as unknown = **live**, so the destructive path fails closed) is adopted; a container whose unit is gone is an **orphan**: `podman rm -f` (audit `container_orphan_removed {count}`, or `container_orphan_remove_failed {name}`). Mode-file entries whose session directory is gone count as stale (`container_modes_stale {count}`); the entry itself is the owner's data and is never touched. The **instance** id is the first 8 hex of `sha256(<realpath'd dataDir>)` (per HOME, so two installs sharing a HOME share the mode file and the id).

**Status.** `containersFor(...).status()` = the cached pre-flight plus whether the net-unit manager finished `adopt()`: `{enabled, ok, why?, containerSessions}`; enabled but not ready -> `ok: false, why: "net"`. The ws answer to `containers.status` is **per ask** behind a fixed 4/s window per connection (the refusal is `{t:"error", code:"limit", ref:"containers"}`, once per window; without a runtime the answer is `why: "off"`);

**The three fs seams and procFs (and why).** The container controls the trees these read, so *every* read of a container-writable path goes through an fd-based seam with `O_NOFOLLOW|O_NONBLOCK`, a regular-file check and a cap: a planted FIFO or a `/proc`-style endless file must never wedge a libuv thread (four planted FIFOs would hang every fs/crypto/dns call of the web UI) and a refused read **throws** (never returns `""`, which would hash to a baseline and make a tamper invisible).
* `FsSeam` (`containerpaths.ts`, used by paths + git guard): `realpath`, `lstat`, `mkdir`, `readdir`, `readFile` (`readPrivateFile`, 1 MiB cap).
* `FsAssets` (`containerassets.ts`, used by the agent-home code and the runtime's own lstat/stat/rm/rename): the full mutating surface incl. `readPrivate` (uid/mode checks, `skipUid` only for the kept container-written content) and `rmdir` (non-recursive, for `failed()`).
* `ProcFs` (`containerproc.ts`): `readFile` (a bounded read-until-EOF loop: procfs/cgroupfs files report size 0, so no regular-file size gate there, cap 1 MiB), `readdir`, `readlink`, `stat` (following; for the pty rdev) and `lstat` (the leaf compare of the mount TOCTOU). The two stat seams are separate **on purpose**.
Runners (`mkRunner`, `mkUnitActive`): absolute-path binaries, the `childEnv` allowlist (+ `HOME=podmanHome`), a 10 s bound (code -1), argv arrays, never a shell. `unitActive` = `systemctl --user show -p ActiveState --value <unit>` through `activeStateIsLive` (live unless exactly `inactive` or `failed`). Raw podman output never reaches an audit line, log or error (narrow `--format` only).

**Pane size.** `containerPaneSize` maps a container pane to a host pty without ever walking `/proc/<ctr-pid>`: the init's `NSpid` field count fixes the container-level index; host pids come from the scope's `cgroup.procs` only; `openPty` opens `/proc/<hostpid>/fd/0` once (`O_RDONLY|O_NONBLOCK|O_NOCTTY`), fstats **that fd** (must be a character device in the pty major range 136..143), re-checks the scope and the same `NSpid` mapping after the open, then exactly one `stty` attempt with the opened fd as stdio (no `-F` path re-resolved). Any failure falls back to the caller's estimate; the host sizer never runs on container pids.

**Hub hardening (`containertree.ts`).** A container's herdr is adversarial: its snapshots are capped and revalidated before they touch hub state: <= 256 panes, <= 256 tabs per tree, <= 64 workspaces, strings capped at 200 (`sanitizeLabel`), unknown agent statuses become `unknown`, ids failing the rules are dropped with their subtree; a tree that fails hardening disconnects. A host session never passes through this module.

## 10. Audit events and `why` tokens (as implemented)

Audit lines carry fixed words and integers only; **never** a field named `bytes`, `text`, `data`, `note`, `label` (`DENY_KEYS` in `audit.ts`), never a path, token or agent text.

| Event | Fields | Written by |
|---|---|---|
| `container_started` | `name`, `unit` | runtime `begin` (success) |
| `container_refused` | `name`, `code` (<= 40 chars of the error message) | runtime `begin` (every refusal) |
| `container_preflight` | `ok` (`"true"`/`"false"`), `why`? | `containersFor`, once per 60 s window |
| `container_mount_mismatch` | `name` | the dev:ino TOCTOU check |
| `container_git_tamper` | `name` | STOP-side or start-side verdict (also an activity-feed row) |
| `container_git_tamper_unstored` | `name` | the verdict could not be persisted |
| `container_git_unverified` | `name` | a stop whose unit would not die (also an activity-feed row) |
| `container_modes_corrupt` | none | mode file incident (one per incident) |
| `container_modes_stale` | `count` | reconcile: entries whose session dir is gone |
| `container_orphan_removed` | `count` | reconcile |
| `container_orphan_remove_failed` | `name` | reconcile |
| `container_cleanup_failed` | `name` | agent-home / env-file removal failed (the unshare fallback may follow), and the net unit's proxy-dir cleanup (`netunit.ts`) |
| `container_list_collision` | `name` | the hub's merge of the runtime's container list with `herdr session list` found the same name in both (the container entry wins); once per name and episode (`main.ts`) |
| `container_reach_datadir_divergence` | none | a second `setReachDataDir` with a different value |
| `session_new_refused` / `session_start_refused` | `name`, `reason: "mode"` (+ the browser fp) | lifecycle, corrupt mode file |

**Reserved / unused:** an early design listed `container_net_refused`; it does **not** exist in the code (the proxy's refusals go to its own journal, section 7).

`CONTAINER_WHY` tokens (16; the browser maps each to a fixed text in `WHY_TEXT`, a `Record` over the list so a new token without a text does not compile). Producers, grep-verified:

| Token | Produced by |
|---|---|
| `off` | lifecycle (`container: true` without a runtime); `containers.status` without a runtime (the config disabled/absent) |
| `podman` | pre-flight (`podman info` fails/unparsable) |
| `rootless` | pre-flight (`host.security.rootless !== true`) |
| `image` | pre-flight (`podman image exists` fails) |
| `cgroup` | pre-flight (cpu/memory/pids not delegated to the user manager) |
| `uidmap` | pre-flight (`newuidmap`/`newgidmap` not found on PATH or not executable) |
| `root` | `begin`: directory rules, forbidden table, `.git` shape (file/symlink/missing config), mounts overlap |
| `git` | `begin`: stored `gitTamper`, an unverified-scan tamper, `guardStart` refusal (submodule, hash/ino mismatch, scan) |
| `cap` | `begin`: `maxSessions` reached (code `limit`) |
| `mode` | lifecycle: corrupt/unreadable mode file on a new (`failed`, with the container discriminator) |
| `team_container` | lifecycle: the request asked for `team` and `container` (refused before `begin`) |
| `net` | pre-flight (no proxy script / node), `status()` when the net manager is not ready, proxy socket path > 100, net unit failed to start |
| `name` | `begin`: the reach socket budget (`len(dataDir) + 45 + len(name) > 107`), before anything is created; the fixed text *"This session name is too long for a container session."* |
| `team`, `busy` | **reserved, not produced by any server code today** |
| `attach` | **client-side text only** (the reply dialog hides Attach picture for container sessions; the upload route has no session) |

The `session.progress` message carries `container: true` as a discriminator, so the browser never reads a *team* refusal text for a container refusal (`why` values `off` and `cap` exist in both vocabularies).

## 11. Real-host facts (measured on the reference host; re-verify on a different one)

Reference host: Debian 13, Podman 5.4.2 with runc, pasta, cgroup v2, rootless, `Linger=yes`, herdr 0.9.5, node 22.23.x, pi 1.8.x. These are measurements, not guarantees.

* **`podman inspect`**: `{{json .Id}}` fails template evaluation; `{{json .ID}}` works and prints the full **64-hex** string. `{{json .Mounts}}` has **capitalised** keys (`Source`, `Destination`). `{{json .Config.Labels}}` contains extra buildah labels besides ours. `podman info --format json` puts the rootless flag at **`host.security.rootless`** (`host.rootless` is absent).
* **cgroups**: the container init's `/proc/<init>/cgroup` is `0::/user.slice/user-<uid>.slice/user@<uid>.service/user.slice/libpod-<64 hex id>.scope` (it **ends** in `libpod-<id>.scope`, no `/container` suffix). The container processes are **not** in the systemd unit's cgroup: the unit (`.../app.slice/<unit>.service`) holds only `podman` and `conmon`, so the unit's `MainPID` is `podman` and the proof must go through `podman inspect` and the libpod scope. The init is `podman-init` with `NSpid: <host pid> 1` (index = fields - 1); herdr is a child. cgroup delegation for the pre-flight: the controllers live at `/sys/fs/cgroup/<path up to and including user@<uid>.service>/cgroup.controllers`; there is **no** `/sys/fs/cgroup/user-<uid>.slice` form.
* **`/proc/<init>/net/unix`** (readable by the host user) lists listening sockets as `00010000 0001 01 <inode> <in-container path>`; the host's own table has no such row.
* **systemd ordering**: `BindsTo=` a unit that does not exist yet **fails** (so the net unit starts after the container unit). With the net unit `BindsTo`+`After`+`Restart=on-failure RestartSec=1`: stopping the container unit stops the net unit; `herdr session stop` makes the container exit and the net unit follows; `kill -9` of the proxy leaves the net unit `activating` and `active` about 1 s later; the container's ro dir mount follows a re-created socket. `systemd-run`'s *unit* `ActiveState` of a collected stopped unit and a never-existed unit are **both** `inactive`: `is-active` can never prove a container existed.
* **Stop timing**: `herdr session stop` through the reach: the container exits in about 240 ms; the unit goes inactive in about 150-500 ms. The container's own stop uses `--stop-timeout=10`; the unit has `TimeoutStopSec=20`; the runtime polls up to 30 s and nudges with `podman stop --time 2` at +10 s so the kill stays inside the window.
* **Filesystem**: `/`, `/cfg`, `/cfg/herdr`, `/cfg/herdr/sessions` are on the read-only rootfs (herdr does not mind); the only writable paths are the session dir, the project, `$AGENT_HOME` and `/tmp`. `/run` is root-owned.
* **herdr CLI**: `--session` ignores `HERDR_SOCKET_PATH`; the terminal client socket name is derived from the API socket path (`-client.sock`), which is why fd inheritance cannot serve `terminal session observe/control`; `herdr agent start --timeout` is in **milliseconds** (minimum 3001); every subcommand the app uses works through the hard-linked synthetic root.
* **Claude**: the CLI is one ELF file (`<claude data dir>/versions/<ver>`), mountable as a single read-only file; a fake `CLAUDE_CODE_OAUTH_TOKEN` takes the Bearer path; the bridge needs its own package tree (a derived `npm install`, `deploy/containers/bridge.sh`), never the owner's whole pi package directory. Node 22.23 warns on every proxied fetch without `--disable-warning=UNDICI-EHPA`.

## 12. Known gaps and claims not to rely on without checking

* **Gaps of earlier versions that are now closed (verified by the e2e):** the hub discovers container sessions (a started one is listed `running` with its tag, also after a web-UI restart: row 7 of the e2e); the status is **pushed** to every connection when it changes; uppercase session names work in the proxy; the first Take control uses the container's real pty size (`size_source: pty`) and a re-take within a fill lease starts at the applied size (a control spawn uses the applied size first, then the pty read, then the estimate).
* The real-host facts above come from measurements on a real host and the module comments; the unit rows use a fake podman (`fakepodman.mjs`) and injected seams, so they do **not** prove the real shapes: that is what the integration file is for.

## 13. How to test

* **Unit rows** (`src/server/container*.test.ts`, `netproxy|netunit|netallow|gitguard|sessionmodes|podmanargv|lifecycle-container|containers-ws .test.ts`, `deploy/containers/*.test.ts`, `web/src/containers*.test.ts`): `npm test`. **No** podman, no systemd, no root: a fake podman (a state file + an argv log), injected fs/proc seams, a fake systemd runner. They pin the argv template and mount table exactly, the begin order, rollbacks, the git guard on crafted trees, the proxy against crafted bytes, every `why`.
* **Real-podman integration** (`tests/integration/container.test.ts`): a built image, rootless podman, the real systemd user manager. **Outside** the `npm test` and e2e globs on purpose (nothing in `npm test` may start a container). Run only from a throwaway build copy. It pins the *real* shapes the unit rows cannot: the exact `INSPECT_FMT` output, `resolveInit`/`containerOwns` against a real container, the container pane size equals the container's own `stty size`, the G1 kernel proof (a container-planted absolute symlink is refused by the pin and a decoy host socket gets zero connections), the `ActiveState` semantics, the net unit's ordering and `AF_NETLINK`/`PrivateTmp` behaviour. Throwaway names only: containers and units `hspike-*`.
* **Browser e2e** (`tests/e2e/container.test.ts`, ten ordered rows): the real image, systemd, the real proxy, a real browser, the app as a transient unit (production shape, so `restartApp()` is real); one shared container session (`maxSessions: 1`); a credentials-path guard refuses a path under the real home. It needs the **short layout**: harness HOME `/dev/shm/hXXXXXX` (`shortBase`), session names of 21 characters, a build copy under `$HOME` (never `/tmp`: the net unit has `PrivateTmp`). It **skips with one clear line** without podman, the image or the real pi install; a skip is **not** a pass at the release gate.
* **Never in the live checkout:** `npm run build` replaces `dist/web`, which the owner's live service serves. Run integration and e2e only from a throwaway copy of the working tree that is built there (the procedure is in `docs/e2e.md`, "Container sessions"), and clean up afterwards: `podman ps -a`, `podman images`, `systemctl --user list-units 'herdr-webui-*' 'hspike*'`, and `<dataDir>/container-sessions`, `container-agents`, `container-env`, `container-net`, `r` of the test home must be empty.
* Fixtures use placeholders only (`git.example.internal`, TEST-NET addresses `203.0.113.x`/`198.51.100.x`, fake tokens like `fake-claude-token-0000`, throwaway key pairs); no real credential, key or host name is ever written to a test, fixture or doc.

## 14. Real-host lessons (why the production-defaults smoke row and the integration file exist)

Every item below passed all unit rows and failed on the first real run. They are the reason `tests/integration/container.test.ts` exists and why one unit row drives the **production defaults** (the real wiring with no injected seam) through `afterSpawn`.

1. **cgroup path:** the init's cgroup ends in `libpod-<id>.scope` (no `/container` suffix); the unit's own cgroup holds only `podman` + `conmon`. The proof goes through `podman inspect` + the scope, never the unit's `MainPID`.
2. **`podman inspect` `.ID`:** `{{json .Id}}` fails, `{{json .ID}}` works (64 hex).
3. **`host.security.rootless`:** the pre-flight read `host.rootless`, which does not exist.
4. **`newuidmap` PATH:** the pre-flight probed the bare name; the service's PATH may not contain it. Probe absolute paths.
5. **The usage-cache exemption:** the forbidden table refused the product's own `container-assets/usage-cache` mount; the exact-realpath exemption was missing.
6. **`ProcFs.readFile` returned `""`** for procfs files (size 0): a bounded read-until-EOF loop is required (and a refused read must throw, never return `""`).
7. **`confirmOurs` polling:** a real container needs about 1 s to bind `herdr.sock`; a single `socket()` call made the first start fail. It polls (200 ms steps, <= 20 s) and the ping carries the reach env.
8. **The `sun_path` budget:** the reach root `<dataDir>/container-reach/<hex>` was too long, and then the budget measured `herdr.sock` instead of the longest socket `herdr-client.sock`. One function (`reachSocketPathLen`) now serves the pre-check and the tests; short layouts are required in the e2e.
9. **The adopt record layout:** the sweep read a flat `<name>.json` that production no longer wrote; the fixtures wrote it, so every unit row was green and a restart adopted nothing.
10. **`AF_NETLINK`:** the proxy's `os.networkInterfaces()` throws under `RestrictAddressFamilies` without it, so every CONNECT answered a generic failure.
11. **BindsTo ordering:** `BindsTo=` a unit that does not exist yet fails; the net unit starts after the container unit.
12. **`processInfo` without the reach** made the pty size fall back to the estimate silently; **a re-take after the fill lease** spawned control at a stale pty size. Both are fixed (the control spawn takes the applied size first, then the pty read, then the estimate).
13. **The fixtures-mirror-code trap:** a fixture written by the same assumptions as the code under test proves nothing (items 6, 9 and the fake podman). Rows that matter use the **production layout and the real shapes** (real `podman inspect` output, the real record written by `createNetUnits`), and the real-host rows run on a real host before release.
