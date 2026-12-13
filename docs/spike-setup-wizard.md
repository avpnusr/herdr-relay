# Spike [lc41] T0: facts the setup wizard plan depends on

Measured 2026-12-11 on the reference host (Debian 13, bash 5.2.37, util-linux flock 2.41.5, git 2.47.3, node 22.23.5, podman 5.4.2, systemd 257, herdr 0.9.5).
Script: `scripts/spike-setup-wizard.sh` (prints `R:` lines; throwaway dirs only under `$HOME/.cache/hw-spike-setup`, a throwaway COPY of the repo for the build, removed at the end; no container, no unit, no secret). The raw output of the final run is at the end.

## Verdict per item

| Item | Verdict |
|---|---|
| (a) `flock -n 9` in bash, then `exec node`: fd 9 stays in the child; the kernel releases the lock when the child dies, also with SIGKILL; `command -v flock` | **plan assumption confirmed**, with two additions (below) |
| (b) `npm run build -- --outDir ../dist/web.next` produces `dist/web.next/index.html`, `dist/web` untouched | **plan assumption confirmed** (the path is relative to vite's `root: web`, as decision 15 says) |
| (c) `git -c protocol.file.allow=never pull --ff-only` fails from a local-path remote and works from `git://127.0.0.1:<port>`; `git daemon` is present | **plan assumption confirmed** |
| (d) exact outputs of herdr / systemctl / loginctl / getenforce / podman info / ELF magic | **plan assumption confirmed**; exact shapes recorded below (`getenforce` is absent here) |
| (e) `readlink /proc/self/fd/9` shape | **plan assumption confirmed** (plus the `(deleted)` suffix case) |

## (a) the lock follows the exec'd child

- `command -v flock` = `/usr/bin/flock` (util-linux 2.41.5). A host without it must make the door refuse (package: util-linux).
- Door = `exec 9>"$lock"; flock -n 9 || exit 7; export HERDR_SETUP_LOCK_FD=9; exec node ...`. The door's pid **becomes** node (`exec`, no fork); the child sees `/proc/self/fd/9 -> <dir>/.setup.lock`, `HERDR_SETUP_LOCK_FD=9`, `fstat(9).isFile()`.
- While the child lives a second `flock -n` on the file is refused (rc 1); a second door exits **7**. After **SIGKILL** of the child the next `flock -n` succeeds at once (rc 0); after a normal exit the same (door exit code 0).
- **Addition 1 (node's own children never extend the lock):** a grandchild started with `child_process.spawn("sleep", ..., {detached: true, stdio: "ignore"})` has **no fd 9** (libuv does not pass it), so after SIGKILL of the wizard the lock is free although the grandchild still runs. With `closeSync(9)` first: same. No stale-lock logic and no lock leak through npm/git/systemctl children of the wizard.
- **Addition 2 (the door's own children DO inherit it):** a background child started by the bash door before its `exec` (e.g. whatever the pull phase forks; measured with `(sleep 24 &)`) inherits fd 9 and **keeps the lock after the door is gone** (flock -n rc 1 until it ends). The door and `setup-pull.sh` must start every external command with `9>&-` (git can daemonize `gc --auto`, `fsmonitor`), or take the lock only after the pull. This is a new constraint for the door (T3) and `setup-pull.sh` (T4).

## (b) the staged build

In a throwaway copy (`git archive HEAD`, `node_modules` symlinked) with a sentinel `dist/web/SENTINEL` and a fake `dist/web/index.html`:
`npm run build -- --outDir ../dist/web.next` -> rc 0 (`> vite build --config web/vite.config.ts --outDir ../dist/web.next`), `dist/web.next/index.html` exists (relative assets: `src="./assets/index-<hash>.js"`, `base: ./`), 11 files with an `assets/` dir, only the usual chunk-size warning. `dist/web` before and after: the same tree hash, `SENTINEL` and the old `index.html` intact. The live checkout's `dist/web` was never built into (its `index.html` mtime was not changed by the spike). `vite.config.ts` has a fresh `__BUILD_ID__` per build, so a rebuilt tree always differs from the live `dist/web`: never use a rebuild to detect "changed"; compare the fingerprint inputs.

## (c) the hardened pull

- Plain local-path remote (`remote.origin.url` = `/path/to/remote.git`): `git -c protocol.file.allow=never pull --ff-only` -> **rc 1, `fatal: transport 'file' not allowed`**; the same pull without the flag works (control). So a clone whose origin is a local path cannot be updated by the wizard: it must say so ("use a git://, https:// or ssh:// remote, or pull by hand and pass `--no-pull`").
- `git daemon --export-all --base-path=<dir> --listen=127.0.0.1 --port=<p> --reuseaddr <dir>` is available (`/usr/lib/git-core/git-daemon`). With `remote.origin.url = git://127.0.0.1:<p>/remote.git` the full hardened pull (`GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null git -c core.hooksPath=/dev/null -c core.fsmonitor=false -c protocol.file.allow=never pull --ff-only`) -> rc 0, fast-forwards, and `git log --oneline OLD..NEW` prints the new commit. The T4 test can use this as its remote (a free port in 20000-40000, the daemon killed in a `finally`).

## (d) host facts (exact outputs)

| Probe | Output |
|---|---|
| `herdr --version` | `herdr 0.9.5` (rc 0, one line, `herdr <semver>`) |
| `systemctl --user is-system-running` | `running` (rc 0); other values: `degraded` (rc 1), `offline`... |
| `loginctl show-user $USER -p Linger` | `Linger=yes` (`Linger=no` otherwise) |
| `getenforce` | **absent** (`command -v getenforce` rc 1): treat as "no SELinux" |
| `podman info --format json` | `.host.security.rootless` = `true`; `.host.ociRuntime.name` = `"runc"`; `.host.ociRuntime.version` first line = `"runc version 1.5.3"`; `.host.cgroupManager` = `"systemd"`; `.version.Version` = `"5.4.2"` |
| `claude` | `command -v claude` = `~/.local/bin/claude`, a **symlink** to `~/.local/share/claude/versions/2.1.332`; the realpath is a regular file, mode 700, 402 MB; first 4 bytes `7f 45 4c 46` (ELF) |
| an npm-style JS shim | first 4 bytes `23 21 2f 75` (`#!/u...`); the real `npm-cli.js` launcher is the same |

Consequences: the Claude check must **realpath first** and read the magic from the resolved regular file (a `~/.local/bin` symlink is the normal shape); a `#!` file is refused as "not the single ELF" (the container mount needs the ELF).

## (e) `readlink /proc/self/fd/9`

`~/.cache/hw-spike-setup/a/.setup.lock` (absolute path, no suffix) for a flock'd file: `ends with /.setup.lock` = yes. If the lock file is deleted while held, readlink gives `<path>/.setup.lock (deleted)`: the strict ends-with check then refuses, which is the safe direction.

## Raw output of the final run

```
=== (a) flock in the door, exec node, the lock follows the child
R: command -v flock: /usr/bin/flock ; flock from util-linux 2.41.5
R: a1 child saw: {"pid":728672,"fd9":"~/.cache/hw-spike-setup/a/.setup.lock","env":"9","isFile":true}
R: a1 the door's pid became the child's (exec, no fork): door bash pid 728672 is now: ~/.local/share/pi-node/current/bin/node ~/.cache/hw-spike-se
R: a1 /proc/728672/fd/9 -> ~/.cache/hw-spike-setup/a/.setup.lock
R: a1 second flock -n while the child lives: rc=1 (1 = refused, as wanted)
R: a2 after SIGKILL of the child: flock -n rc=0 (0 = the kernel released it)
R: a3 door exit code after a normal child exit: 0 ; flock -n afterwards rc=0
R: a3b a second door while the first holds the lock: exit code 7 (7 = flock -n refused, as wanted)
R: a4 grandchild: grandchild pid 728724 has fd 9: NO fd 9
R: a4 grandchild: after SIGKILL of the child (grandchild alive: yes): flock -n rc=0 (0 = released although the grandchild lives; 1 would mean the grandchild inherited fd 9)
R: a4 grandchild-closed: grandchild pid 728758 has fd 9: NO fd 9
R: a4 grandchild-closed: after SIGKILL of the child (grandchild alive: yes): flock -n rc=0 (0 = released although the grandchild lives; 1 would mean the grandchild inherited fd 9)
R: a5 a background child started by the door before its exec/exit keeps the lock after the door is gone: flock -n rc=1 (1 = still held: start door-side children with 9>&-)
R: a5b after that child ended: flock -n rc=0
=== (e) readlink shape
R: e1 readlink /proc/self/fd/9 of the flock'd file: ~/.cache/hw-spike-setup/a/.setup.lock ; ends with /.setup.lock: yes
R: e2 the lock file deleted while held: readlink -> '~/.cache/hw-spike-setup/a/.setup.lock (deleted)' (a '(deleted)' suffix breaks a strict ends-with check: refuse, which is the safe direction)
=== (b) vite build into dist/web.next in a throwaway COPY
R: b1 npm run build -- --outDir ../dist/web.next: rc=0 ; > vite build --config web/vite.config.ts --outDir ../dist/web.next|- Adjust chunk size limit for this warning via build.chunkSizeWarningLimit.|
R: b2 dist/web.next/index.html exists: yes ; files: 11 ; assets dir: yes
R: b3 the old dist/web untouched (sentinel + index.html + tree hash equal): yes
R: b4 the staged index.html references relative assets (base ./): src="./assets/index-B9Dgx5-4.js"
R: b5 the live checkout's dist/web mtime unchanged by this spike (we never built there): 2026-12-11 14:57:16
=== (c) git -c protocol.file.allow=never pull --ff-only
R: c0 git version: git version 2.47.3; remote.origin.url of the clone: <W>/c/remote.git
R: c1 local-path remote with protocol.file.allow=never: rc=1 ; fatal: transport 'file' not allowed|
R: c1b the same pull WITHOUT the hardening (control): rc=0 ;  1 file changed, 1 insertion(+)
R: c2 git daemon present: 1 ; /usr/lib/git-core/git-daemon
R: c3 git://127.0.0.1:<port> via git daemon --export-all --base-path, with the full hardening: rc=0 ; head: e59ce06 two|2433e1f one| ;  f | 1 +| 1 file changed, 1 insertion(+)|
R: c4 the range the wizard prints: e59ce06 two
=== (d) host facts
R: d1 herdr --version: 'herdr 0.9.5' (rc 0)
R: d2 systemctl --user is-system-running: 'running' (rc 0)
R: d3 loginctl show-user $USER -p Linger: 'Linger=yes'
R: d4 getenforce: absent (command -v rc=1); the wizard treats a missing getenforce as no SELinux
R: d5 podman info host.security.rootless = true; host.ociRuntime.name = "runc"; version first line = "runc version 1.5.3"; host.cgroupManager = "systemd"; version.Version = "5.4.2"
R: d6 claude: command -v -> ~/.local/bin/claude ; realpath -> ~/.local/share/claude/versions/2.1.332 ; first 4 bytes:  7f 45 4c 46 (7f 45 4c 46 = ELF)
R: d7 an npm-style JS shim (a #! script): first 4 bytes  23 21 2f 75 ; the real npm launcher ~/.local/share/pi-node/node-v22.23.5-linux-x64/lib/node_modules/npm/bin/npm-cli.js:  23 21 2f 75
R: d8 the real claude is a single ELF file: regular file, mode 700, size 402325736; is it a symlink chain: yes (~/.local/bin/claude -> ~/.local/share/claude/versions/2.1.332)
R: d9 node: ~/.local/share/pi-node/current/bin/node v22.23.5; bash 5.2.37(1)-release; flock from util-linux: flock from util-linux 2.41.5
=== done; cleanup runs now
```

## Cleanup
Every throwaway removed (`~/.cache/hw-spike-setup` absent, no `sleep` straggler, no unit, no container); the main checkout was not built into.
```

## Cleanup
Every throwaway removed (`~/.cache/hw-spike-setup` absent, no `sleep` straggler, no unit, no container); the main checkout was not built into.

# T10 live check (2026-12-11, HEAD 8b44dc8 / wizard T1-T9 + security fixes)

Scope: plan Task 10 steps 1-3 (step 4, the owner's fresh-account run, is not done here). Nothing below touched the live service, the live image tag, port 8787 or the owner's config: the owner's HOME was only read by `status` / `--dry-run`; the install and update ran in `$HOME/.cache/hw-run-setup/` (a throwaway HOME, a clone of the repo as `repo/`, removed at the end).

## Step 1: read-only against the owner's real HOME (via the door)

`deploy/setup.sh status`, `--dry-run install --no-features`, `update --dry-run --no-pull`, `adopt --dry-run`. Before/after snapshots (hashes of the **content** of `~/.config/herdr-webui`, the file list of `~/.local/share/herdr-webui` (4453 entries), the unit list + MainPID of `herdr-webui.service`, `~/.config/systemd/user`, the served page of the live app, the `dist/web` tree, the live image id): **IDENTICAL**. No secret was printed (token, keys: none of the outputs contain a value).

| Command | rc | What it said (owner's hand-made install, no `install.json`) |
|---|---|---|
| `status` | 0 | `version: unknown (not a git checkout)` and `the web UI as a user service: not installed` (all features "not installed") although this IS a git checkout with a running service; two false warnings (below); the real facts were right (linger enabled, signing key present, project root exists, Claude meter risk line) |
| `--dry-run install --no-features` | 0 | a correct plan (resolved binaries, 9 steps) and `Config changes: herdrBin = ..., cookieSecure = false` (the live config has `cookieSecure: true`: the plan lists the flip, which would need a `y`) |
| `update --dry-run --no-pull` | **1** | `setup: .../.git/config sets 'gpg.format', which can run a program or redirect git: refusing to pull (...pass --no-pull)` (bug B3: `--no-pull` does not avoid it) |
| `adopt --dry-run` | 0 | `install.json would be written with core, origin, quota, ideas`; claude, ollama, containers "detected in the config but NOT adopted (answer y to adopt it)"; the three risk texts on stderr; `team` (`teamSetupDir` is set in the live config) is not mentioned |

## Step 2: throwaway install and update

Environment: `env -i HOME=<T>/home USER XDG_RUNTIME_DIR=/run/user/1000 PATH=<T>/stubs:<real node dir>:/usr/local/bin:/usr/bin:/bin`. **The plan's "remove the real XDG_RUNTIME_DIR" is impossible**: the preflight blocks unless `XDG_RUNTIME_DIR` is exactly `/run/user/<uid>`. The live manager is protected instead by (1) stub `systemctl` / `loginctl` / `pi` first on PATH (the stub log shows only `is-system-running`, `daemon-reload`, `enable --now herdr-webui-signing-agent.service`, `is-active`, `show`, `restart herdr-webui`: all answered by the stub), (2) `--no-start` and `enable:false`, (3) a **throwaway podman storage** (`<T>/home/.config/containers/{storage,containers}.conf`: own graphroot, runroot, tmp/static dir, `cgroup_manager = cgroupfs`, file events), so `build.sh` built into `<T>` and the live `localhost/herdr-webui-agent` (id unchanged) was never touched. The "update" remote is a local `git daemon` (`git://127.0.0.1:<port>/remote.git`) of a bare clone of the repo; the app was started by hand (`node src/server/main.ts serve`, port 18787, its own `HERDR_WEBUI_CONFIG`), and the stub `systemctl restart` restarts exactly that process.

`install --yes --features core,quota,ideas,team,containers --accept-risk containers,signing-key --token-file <0700 dir>/login.token --answers <file> --no-start` -> **rc 0, 26.8 s** (warm npm cache; base image pulled into the new storage; cold caches not measured): `npm ci --ignore-scripts`, vite build into `dist/web.next` and the swap, quota + ideas + team installers, `build.sh` (image id `dec78000...`, label rev read), `bridge.sh` (LOCKED, from copies of the three pi packages + lock), `install-keys.sh`, `install.sh`, `install.json` written (0600, strict v1, `remoteUrl` recorded). Files: `config.json` / `install.json` / `token.hash` 0600 in a 0700 dir; the token file 0600 (44 bytes, never printed: a scan of every output/log for its value found nothing). `dist/web` exists, `.setup.lock` is 0664 (harmless inside the 0700 dir).

- **verify against the hand-started app: FAILS, always** (bug B4). The app rewrites `index.html` when serving it (`<html data-palette="teal" ...>`, one merged `theme-color` meta; 668 bytes served vs 769 on disk, sha256 `1f79bdfb...` vs `cf5ac71f...`). `verify.active` and `verify.token` pass, `verify.served` cannot.
- `update --yes --no-pull` (nothing changed): **26.2 s**, rc **1**. Only the containers piece re-ran (core, quota, team: "unchanged, nothing re-run"), `dist/web.prev` was created (the swap works), the unit was regenerated, the restart ran, then `Failed: core: the served web page did not match the fresh build within 20 s`. `install.json` was **not** rewritten (written last, only on success).
- Containerfile-only commit (a comment) pushed to the daemon remote, `update --yes --pull`: the door printed `remote.origin.url`, the one-line log and the diffstat, fast-forwarded the checkout (`dc952d3`), then **26.7 s**, only the containers installer re-ran (`deploy/containers/Containerfile changed: re-running its installer` -> `rebuild the container image` -> `read the image-rev label`); core, quota, team untouched. Second update works (`dist/web` + `dist/web.prev`). Same failure at the end (B4); `install.json` still says `repoCommit 8b44dc8` / `prevCommit null` while the checkout is at `dc952d3`, so `status` reports the old version and "up to date".
- `status` afterwards: see B2, B5, B6 (ideas "missing artifact", containers "adopted ...", two warnings that do not apply).

## Step 3: cleanliness and the live service

`podman ps -a` empty; `podman images` = `debian:13-slim` and `localhost/herdr-webui-agent` id `9a15f6a380f3` (unchanged); no `hspike*` image; `systemctl --user list-units 'herdr-webui*' 'hspike*'` = the four live units, same state; the throwaway app and git daemon stopped; the isolated podman storage removed (`podman unshare rm -rf` then `rm -rf`), no leftover mount; `ls /tmp/hspike*` and `$HOME/.cache/hw-run-setup` empty/absent. After snapshot vs before: **IDENTICAL** (config hash, data list, unit list + MainPID 618035, unit files, served page, `dist/web` tree, image id).

## Product bugs found (for the lead; repro in each line; nothing in src/** was changed)

| # | Severity | Repro | What is wrong |
|---|---|---|---|
| B4 | **high** | any `update` against a running app (above) | `verifyService` compares the served `index.html` byte for byte with `dist/web/index.html`, but the app rewrites the page on serve (palette attribute, theme-color meta). `verify.served` can never pass: every update ends rc 1 with "Failed: core", `install.json` is never written, the state never advances, and each update re-runs the same containers rebuild. Compare something stable instead (the `/assets/index-<hash>.js` reference of the fresh `index.html` appears in the served page), or hash the same transform |
| B5 | medium | status / update right after an install | the containers fingerprint pieces `packages` and `treeSha` are always `null`: the build step's fact regex `^npm:(.+)$` matches nothing `build.sh` prints (and its `image id:` regex misses `build.sh`'s `image id : `), and `bridge.sh` has no fact capture. Result: `status` warns "adopted (no fingerprint recorded)" forever and **every update rebuilds the image** ("no fingerprint recorded: reinstalling once", printed twice) |
| B6 | medium | fresh `install --features ideas`, then `status` | the ideas detect looks for `ideas-cli/p/.herdr-webui-installed`, the installer writes `ideas-cli/.herdr-webui-installed` (`p` is only its stage directory): "missing artifact" right after a successful install and a manual step on every update |
| B7 | medium | `install --features containers` on a host with the live image | the image tag is hard-coded to `localhost/herdr-webui-agent` in the build step (`build.sh` without `--tag`), the label probe and the fingerprint; `containers.image` from the config is ignored and the answers cannot set it, so the wizard rebuilds/re-tags the live image in place (it never builds a throwaway tag). This run was safe only because of the isolated podman storage |
| B2 | low-medium | `status` on any host | (a) `the node path baked into the unit (...) no longer exists`: the unit's `ExecStart="<node>" "<main.ts>"` is quoted and the regex `ExecStart=(\S+)` keeps the quote, so the `lstat` always fails; (b) `the installed commands use a different node (...current/bin/node) than the running one (...node-v22.../bin/node)`: the wrapper's baked path is compared to `process.execPath` without realpath, a false positive for any symlinked node dir (version managers) |
| B3 | medium | `deploy/setup.sh update --dry-run --no-pull` in a checkout whose `.git/config` has `gpg.format = ssh` (SSH-signed commits, the owner's case) | the config scan's `gpg.*` denylist is too wide (only `gpg.program` / `gpg.<fmt>.program` run a program) and it runs before the `--no-pull` branch, so the owner can neither pull nor update through the wizard |
| B1 | low | `status` on a hand-made install without `install.json` | prints "version: unknown (not a git checkout)" and "web UI as a user service: not installed" although both are false; it should say "no install.json: run `setup.sh adopt`" and show what adopt would detect |
| B8 | low | `--answers {"port": 18787}` | the port is only probed, never written to `config.json`; the install keeps the default and `verify` polls the config's port. A non-default port needs a hand edit |
| minor | | | the four risk texts are printed 4x each on stderr; plan lines show raw step ids (`core.clear-staging`, `core.swap-dist`); a verification failure after the restart exits 1 (spec: 3); the rollback hints mention `dist/web.back` next to `dist/web.prev`; with a stubbed `ControlGroup` the update warns "the running processes could not be read" (stub artifact, not a bug) |

# T10 live check, run 2 (2026-12-11, HEAD e8dd8bd: backend fixes B1-B8, door fixes B3 + remote pin)

Same method and safety as run 1 (throwaway HOME `$HOME/.cache/hw-run-setup/`, a clone of the repo, a local `git daemon` remote, stub `systemctl`/`loginctl`/`pi` first on PATH, `--no-start`, an isolated podman storage, the app started by hand on port 18787; the live HOME only read). New this run: the answers file also carries `containers.image = localhost/hspike-agent`, a stub flag `norestart` (the stub restart leaves the app stopped), and `rotate` / `--accept-token-change`. Before/after snapshots of the live side (config hash, data file list, unit list + MainPID, unit files, served page, `dist/web` tree, live image id `9a15f6a380f3`): **IDENTICAL**; `podman ps -a` empty, no hspike image/unit, the throwaway app and daemon stopped, the isolated storage removed, directories absent. No secret in any output (the login token, the rotated token and the fake keys were scanned for in every output and log).

| | Item | Result |
|---|---|---|
| a | `update` ends rc 0 and `install.json` advances | **PASS**. After the Containerfile update: `repoCommit 402328ff`, `prevCommit e8dd8bd0`; `remoteUrl: null`, `remoteUrlSha256` present (64 hex), `tokenFp` present, the containers fingerprint has **0 null pieces** (`packages` = the three locked versions, `treeSha`, `image`, the file hashes, `ARG BASE`). rc 0 in 4-5 s (warm caches) |
| b | no change = nothing re-runs; a Containerfile-only commit re-runs only the image build with the throwaway tag | **PARTIAL**. No change: five lines "unchanged, nothing re-run", the image's created time unchanged, no build call: **PASS**. Containerfile-only commit: only the containers installer re-ran (core, quota, ideas, team untouched): **PASS**, **but the update's rebuild runs `build.sh` WITHOUT `--tag`** (`reapply`, `containers.ts` ~l.396), so it built the DEFAULT tag `localhost/herdr-webui-agent` while the configured `localhost/hspike-agent` stayed old: after a commit adding a real layer the default tag changed (`3d94f1ed` -> `8f98b654`), `hspike-agent` stayed `3d94f1ed`, and the recorded `image` fingerprint is the stale tag's id (**bug B9**). The install itself used `--tag localhost/hspike-agent` correctly (plan line, label probe and config key `containers.image`). The live tag stayed untouched here only because of the isolated storage; on a real host with a custom `containers.image` the update would (re)build the default tag, possibly the live one |
| c | `status` | **PASS**. After install: every feature "installed and up to date", no "adopted", no "node path ... no longer exists", no "different node". On the owner's hand-made install (live HOME, read-only): `version: e8dd8bd (a git checkout, no install record)`, `the web UI as a user service: installed and active (hand-made, no install record)`, manual step `adopt this install: setup.sh adopt (...)`. Small flaws: the unadopted live status also prints a second, contradictory line `the web UI as a user service: not installed`, and the signing-key manual step is printed twice |
| d | `update --dry-run --no-pull` on the owner's checkout | **PASS** for B3: the door no longer refuses (`setup: dry run: not pulling`); the wizard then answers `no install.json: nothing to update - run install first (or adopt ...)` / `Failed: core: not installed`, rc 1, which is correct for an unadopted host |
| e | the served-asset verify against the real built app | **PASS**: `the served page's asset references match the fresh build` on every update (the app's rewritten `index.html` with `data-palette` no longer matters; relative `./assets/...` refs) |
| f | exit codes | **PASS**. Stub restart leaves the app stopped: rc **3**, `Failed: core: the herdr-webui service is not active after the restart (inactive)`, rollback text names `dist/web.prev`, `install.json` not advanced. A pushed commit that breaks the web build: rc **1**, `the build failed (exit 1) - the live dist/web is untouched`; the `dist/web` tree hash, the `dist/` listing and `install.json` are byte-identical before and after, the app still answers 200. (Cosmetic: after a failed BUILD the rollback list still says "swap dist/web.prev back" although nothing was swapped) |
| g | `rotate` then update | **PASS**. `rotate` rc 0 (its output went to a 0600 file, not read). `update` (new commit pulled, built, swapped, service active, assets match) ends rc **3**: `the login token CHANGED ... if you ran rotate, run update --accept-token-change`; `install.json` not advanced (tokenFp `a618b58a`, repoCommit unchanged). `update --accept-token-change` rc 0: `the login token change was ACCEPTED`, `install.json` written with `tokenFp 3a65c40c` and the new commit; the next plain update rc 0 |

## Bugs and notes from run 2

| # | Severity | What |
|---|---|---|
| B9 | **medium** | the update's container image rebuild (`reapply`) calls `build.sh` without `--tag` (the label probe uses the configured tag): a host with `containers.image` set gets the DEFAULT tag rebuilt and its own image stale; the stored `image` fingerprint then tracks the stale image. Repro: install with `containers.image: localhost/hspike-agent`, commit a layer change to `deploy/containers/Containerfile`, `update --yes --pull`, compare `podman images` ids |
| B10 | low | a no-op update (nothing pulled) overwrites `prevCommit` with the current commit (`prevCommit == repoCommit` after any plain update), losing the recorded previous version |
| B11 | low | the unadopted `status` prints both `installed and active (hand-made ...)` and `not installed` for the web UI; the signing-key manual step appears twice (the install hint and the generic one) |
| note | | `the running processes could not be read - the restart may cut off a running host team start` is an artifact of the stubbed `ControlGroup`; a real service cgroup was not exercised |

# T10 live check, run 3 (2026-12-12, HEAD d6d4236: whole-feature review fixes, remote pin never silent, install verification)

Same method and safety as runs 1-2 (throwaway HOME `$HOME/.cache/hw-run-setup/`, a clone of the repo, a local `git daemon` remote, stub `systemctl` / `loginctl` / `pi` first on PATH, an isolated podman storage, the app started by hand on port 18787 with the throwaway tag `localhost/hspike-agent`; the live HOME only read). New stubs: `systemctl enable --now herdr-webui` starts the throwaway app (so a started install can verify), a `norestart` flag leaves it stopped, and `systemctl show -p ControlGroup` can return a REAL cgroup path. Live before/after snapshots (config hash, data file list, unit list + MainPID, unit files, served page, `dist/web` tree, live image id `9a15f6a380f3`): **IDENTICAL**. After cleanup: no container, no hspike image/unit, no mount, no directory; the live service, units and image untouched. A scan of every output and log for the login token and the fake keys found nothing.

| | Item | Result |
|---|---|---|
| a | custom image tag: update rebuilds only that tag | **PASS**. A stand-in default tag (`podman tag hspike-agent herdr-webui-agent`, in the isolated storage) was `dff4de8f`; after a Containerfile commit with a real layer and `update --yes --pull` (6.5 s): `hspike-agent` -> `f9e9a5e4`, the default tag still `dff4de8f`, the stored `image` fingerprint = `f9e9a5e4`. The no-op update after two pulls re-ran nothing (0 rebuild lines) |
| b | prevCommit | **PASS**. Pull 1: `prev d6d4236d`, `repo a9b9e406`. Pull 2 right after: `prev a9b9e406`, `repo 37fba4d4`. A no-op `update --no-pull`: prev stays `a9b9e406`. (One corner: on a FRESH install `prevCommit` is `null`; the first no-op update then sets it to the current commit, `prev == repo`; harmless but not "keeps null") |
| c | remote pin | **PASS**. Install pins (`remoteUrl: null`, `remoteUrlSha256` = sha256 of the raw URL, checked against my own computation). `remote.origin.url` changed (`127.0.0.1` -> `localhost`) + `update --no-pull`: rc 0, `remote.origin.url changed since it was pinned: NOT re-pinned (check the URL, then re-pin with: setup.sh update --repin-remote)`, pin byte-identical. `update --pull` with the changed URL: the door refuses (rc 1, `the remote URL differs from the one install.json pinned (sha256): refusing to pull`), the checkout did not move. `update --no-pull --repin-remote`: `the remote pin was RE-PINNED ...`, the pin = sha256 of the new URL. The next `update --pull` pulls (`0f33c01`) and keeps the pin. (Note: the refusing door prints the CHANGED URL (credentials stripped) before it refuses; the wiki says neither URL is printed) |
| d | install verification | **PASS**. A started install (stub `enable --now` starts the app): rc 0 in 23 s with `the service is active`, `the served page's asset references match the fresh build`, `the login token is unchanged`, `the app's own container pre-flight passes` (real podman, the configured tag), then `install.json` written (`prevCommit null`, `remoteUrl null`, `remoteUrlSha256` 64 hex, core fingerprint `lockfile, tokenFp, unit`, five features). With the app left stopped: rc **3**, `Failed: core: the herdr-webui service is not active after the restart (inactive)`, `install.json` still written with all five features; the next `update --yes --no-pull` (app allowed to start) sees them all (`unchanged, nothing re-run`), service active, assets match, rc 0. A wrong-build variant (app serving different assets) was not driven live (unit-only). Wording nit: an INSTALL failure says "after the restart" |
| e | adding a feature to a running install | **PASS**. `--yes --features origin` (config change): host-team warning line, then restart under `--yes` (`the service restarted (the config change is active)`), a config backup `config.json.bak-<UTC>` made. `--yes --no-restart --features ollama`: no restart call, `Manual steps: restart the service to activate the config change: systemctl --user restart herdr-webui`. `--yes --features claude --accept-risk claude` with a host team start running in the (real) cgroup: `WARNING: 2 host team start(s) run in the app's own cgroup and will be cut off by the restart` listing the pids, the restart is SKIPPED and listed (`NOT done: 2 host team start(s) would be cut off`), rc 0. The interactive `restart now?` question needs a TTY and was not run live (unit rows). A consent-only refusal on an installed host (`--features claude` without the token): rc 2, `refused: consent for "claude" is required (...)`, config byte-identical, no restart |
| f | exit 2 cases | **PASS**. `HERDR_WEBUI_CONFIG` pointing at a 0700 dir elsewhere: install, update and adopt each rc **2** (`the service only ever reads <HOME>/.config/herdr-webui ... unset it or point it there`), nothing written in HOME; `--dry-run` accepts it. Bad `--token-file`: a 0755 directory, a missing directory: rc 2 `must be an existing 0700 directory owned by this user`; a relative path: rc 2 usage error; nothing written except the 0700 config directory and an EMPTY `.setup.lock` the door creates first (also in the foreign config dir of the first case). Consent-only refusal on a FRESH host: rc **3** and core IS installed (the docs define exit 2 for "nothing would be applied"; on a fresh host core is applied, so 3 matches the docs, not the spec's "refused, nothing written" line); on an installed host it is rc 2 (item e) |
| g | owner's live hand-made HOME (read-only) | **PASS**. `status`: `version: d6d4236 (a git checkout, no install record)`, ONE `the web UI as a user service: installed and active (hand-made, no install record)` line, no contradiction, ONE signing-key line (the install-specific duplicate is gone too), manual step `adopt this install: setup.sh adopt (...)`, no false node warnings. `adopt --dry-run`: `install.json would be written with core, origin, quota, ideas, team` (team is new), claude/ollama/containers listed as "detected in the config but NOT adopted"; rc 0, the three risk texts once each. `update --dry-run --no-pull`: `no install.json: nothing to update` rc 1 (correct) |
| h | the real cgroup check | **PASS (kernel side) / stubbed (systemd side)**. The wizard read the REAL `/sys/fs/cgroup/<ControlGroup>/cgroup.procs` (210 procs) and `/proc/<pid>/cmdline` and found a decoy `bash herdr-team-full.sh` I started in that cgroup. Only the answer of `systemctl show -p ControlGroup herdr-webui` was supplied by the stub (a real `systemctl` call for the live service's property was made once, outside the wizard, to compare the format: `ControlGroup=/user.slice/user-1000.slice/user@1000.service/app.slice/herdr-webui.service`, the same shape the stub returned). The detection is `cmdline includes "herdr-team-full.sh"`, so any process that merely mentions the script (here my own shell command line) is listed too: it errs on the safe side |

## Bugs and notes from run 3

| # | Severity | What |
|---|---|---|
| B12 | low | the `origin` feature's hint says `point a reverse proxy at 127.0.0.1:8787` although the configured port is 18787 (hard-coded 8787) |
| B13 | low | the door creates `<config dir>/.setup.lock` (and the 0700 config dir, also the foreign one named by `HERDR_WEBUI_CONFIG`) before the wizard refuses a bad `--token-file` or a foreign config path: "nothing written" holds except these |
| note | | the host-team detection is a substring match (see h); a fresh install's `prevCommit` becomes the current commit after the first no-op update; the refusing door prints the changed remote URL (credentials stripped) although the wiki says neither URL is printed; an install verification failure says "after the restart" |
| fixed since run 2 | | B9 (custom tag), B10 (prevCommit), B11 (status duplicates), the verify, the pin, `status`/`adopt` on the hand-made install, exit codes |
