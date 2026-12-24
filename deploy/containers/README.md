# Container sessions: deploy fragments (owner-run, no sudo)

The user-facing description (what it does, the config keys, the allowlist, the residual risks) is the README's "Container sessions" section and the install order is in `deploy/README.md`; this file is the **script reference** (keys and signing agent, the image, the bridge tree, the asset layout). Placeholders: your Git host is `git.example.internal` (ssh port 2222).

## 1. The dedicated container key pair and the signing agent

Container sessions never see your own keys. They use ONE dedicated, unencrypted ed25519 pair, held by ONE host-wide `ssh-agent` user unit; only the agent's socket DIRECTORY is mounted (read-only) into a container, the private key never enters it.

```bash
deploy/containers/install-keys.sh          # creates the pair (if absent), installs and starts the agent unit
# or only the key pair:  deploy/containers/make-keys.sh [--key-dir DIR]
```

- Key pair: `~/.config/herdr-webui/container-keys/container-signing{,.pub}` (dir 0700, private key 0600). An existing key is never overwritten; `~/.ssh` is never read or written.
- Unit: `~/.config/systemd/user/herdr-webui-signing-agent.service` (rendered from `herdr-webui-signing-agent.service.in`): `ExecStartPre` removes a stale socket, `ssh-agent -D -a <agent dir>/agent.sock`, `ExecStartPost` waits up to 2 s for the socket then `ssh-add` of the dedicated key. The unit is sandboxed (`NoNewPrivileges`, `PrivateTmp`, `ProtectSystem=strict`, `ProtectHome=read-only` with `ReadWritePaths=<agent dir>`, `RestrictAddressFamilies=AF_UNIX`, `LockPersonality`, `RestrictRealtime`, `SystemCallArchitectures=native`); verified live that `ssh-agent` and `ssh-add` still work with the key read from under the home. The key dir, agent dir and unit dir must not be (or lie below) a symlink: pass real paths. Agent dir default `~/.local/share/herdr-webui/signing-agent` (the config key `containers.signingAgentDir`); the unit is `enable --now`.
- Check: `SSH_AUTH_SOCK=~/.local/share/herdr-webui/signing-agent/agent.sock ssh-add -l` lists exactly one key (`herdr-webui-container`).
- **Read this before you register the key. The key is deliberately shared:** (i) ONE agent holds it and its socket is visible to **every** container session, so any container can authenticate as this key, sign any data with it, and push to **every** repository where it is registered as a deploy key. Register it ONLY where you accept that, with the least privilege: a **read-only** deploy key where pushes are not needed, write access only per repository you choose. (ii) The private key is an unencrypted `0600` file, readable by **every process of your user on the host** (every host pi / agent / tool), so those can use it too. It never enters a container, but it is not protected from your own host processes. (A key per project would need a per-session agent: not what is installed here.)
- Register the printed PUBLIC key at your Git host as (1) a **signing key** (Gitea: Settings > SSH / GPG Keys; GitHub: Settings > SSH and GPG keys > "Signing Key") and (2) a **deploy key with write access** on each repository the containers push to. Do not add it to your account's login keys when a deploy key is enough.
- Verify a container-made commit on the host: `allowed="$(mktemp)"; printf 'container@example.invalid %s\n' "$(cut -d' ' -f1,2 ~/.config/herdr-webui/container-keys/container-signing.pub)" > "$allowed"; git -c gpg.ssh.allowedSignersFile="$allowed" log --show-signature -1; rm -f "$allowed"`.
- Residuals (documented, by design): the agent is a **signing oracle** for every container session while its socket is mounted (it can sign any payload, it cannot reveal the key); the key is unencrypted at rest (mode 0600 in a 0700 dir); `ssh-add -c` (confirm every use) cannot be answered by a headless unit and is therefore off.
- Remove: `systemctl --user disable --now herdr-webui-signing-agent.service`, delete the unit file and, if you want, the key dir; remove the public key at your Git host.

## 2. The image: `localhost/herdr-webui-agent`

```bash
deploy/containers/build.sh                 # rootless podman, as YOUR user; needs network once (apt inside the build); prints the installed package list (dpkg-query -W) for your record
deploy/containers/smoke.sh                 # optional: a throwaway container proves forwarder + herdr + no network + the name check
```

- `Containerfile`: `debian:13-slim` **pinned by digest** (the multi-arch index digest, with the amd64 manifest digest recorded in the comment) + `bash git openssh-client ca-certificates curl procps socat jq`; user `agent` with YOUR uid/gid (build args; `keep-id` mounts keep their owner); no sudo, no sshd, no catatonit (`podman run --init` injects the host's), no secrets, no `curl | sh`. herdr, node, pi, the claude CLI and the bridge tree are mounted read-only from the host, so updating them never needs a rebuild.
- **Rebuild after a base bump:** pull the new tag, read its digest (`podman image inspect debian:13-slim --format '{{.Digest}}'` is the amd64 manifest, `{{.RepoDigests}}` also lists the index), replace `ARG BASE=...@sha256:...` in the Containerfile, run `build.sh`, review the package diff. Security updates of the packages inside the image arrive only with a rebuild (do it when `apt` advisories for git/openssh/curl/socat matter).
- `entry.sh <session>` (the run template's command): validates the session name (same rule as the app), starts `socat TCP-LISTEN:3128,fork,bind=127.0.0.1,reuseaddr UNIX-CONNECT:/run/hw/net/p.sock` (the container has no network; the proxy variables point at this forwarder), waits up to 10 s (polling; a healthy start returns at once) until it listens (exit 1 and no herdr when it does not), then `exec /usr/local/bin/herdr --session <name> server`. It prints nothing and never touches the environment. The forwarder runs under a one-line supervisor loop (`while :; do socat ...; sleep 1; done &`): if socat dies it is restarted within a second (smoke.sh kills it and checks); until then the session has no network (fail closed).
- `team-run.sh <session> <roles-csv> <deadline-s> <dir>` ([lc40], `/usr/local/bin`, 0755): the target of the app's team `podman exec`. It repeats the app's argument rules (session regex, 1..16 role keys `^[a-z][a-z0-9]{0,19}$`, deadline 1..600, an absolute normalised dir whose `pwd -P` equals the argument), exports `HERDR_BIN=/usr/local/bin/herdr` and `exec`s `timeout -s TERM -k 2 <deadline> /bin/bash /opt/hw/team/herdr-team-full.sh up --session ... --dir ... --roles ...` (no fork, no `setsid`, no pid file: the exec ends when `up` ends, exit 124 when the timeout fired). Any invalid argument prints one fixed line and exits 2. `/opt/hw/team` is mounted read-only from `containers`' `teamSetupDir` for team entries only.
- The image label `herdr-webui.image-rev="2"` is what the app compares before a team start (missing or lower = the `image` refusal). **Rebuild after updating** (`build.sh`); `smoke.sh` checks `jq`, `team-run.sh` and the label.
- The image sets `PATH=/home/agent/.pi/agent/bin:/home/agent/.local/share/pi-node/current/bin:/usr/local/bin:/usr/bin:/bin` and `LANG=C.UTF-8`. The host side (`ensureAgentHome`) must therefore create inside the agent HOME: `.pi/agent/bin/pi` (the launcher), `.local/share/pi-node/current` (-> the mounted node dir, same host path inside the container) and copies of `fd`/`rg`.

## 3. The package tree (Claude and Ollama through pi, plus pi-intercom for teams)

```bash
deploy/containers/bridge.sh                # owner-run; --from DIR / --data-dir DIR to override; --unlocked = registry install without your lock (see below)
```

Reads the versions of YOUR installed `pi-claude-bridge` (`--from`), `pi-intercom` and `pi-ollama-cloud` (the sibling dirs of `--from`; only their `package.json` files; all three are required, 0.13.3 / 0.19.0 / 0.13.1 at the time of writing) and builds **ONE tree** in **`<dataDir>/container-assets/bridge/`** (0700 parent; `node_modules` inside, about 370 MiB incl. the SDK's own linux-x64 `claude`; the musl build and the peer packages are not installed). `pi-intercom` brings `tsx` and esbuild's `@esbuild/linux-x64` binary package, which the lock must pin because `--ignore-scripts` leaves no postinstall fallback: the script dies (old tree kept) when `node_modules/tsx` or `node_modules/@esbuild/linux-x64` is missing from the staged tree. The mount point and the config key (`bridgeDir`) are unchanged. **Re-run it after updating to a build with container teams.** A failed run keeps the old tree. The tree is mounted read-only at `/opt/hw/bridge/node_modules`; your own `~/.pi/agent/npm` (every package you ever installed) is never mounted.

- **Locked mode (the default, and it **fails closed**):** the `package-lock.json` next to the `node_modules` that holds the package (`~/.pi/agent/npm/package-lock.json`) is required. `bridge-lock.mjs` (`node bridge-lock.mjs <lock> <out dir> <name@version>...`) cuts the closure of the three packages out of it (dependencies + optionalDependencies, node resolution, no peers) and refuses any kept entry that is a `link`, has no `integrity` hash or does not resolve to `https://registry.npmjs.org/`; then `npm ci --omit=dev --legacy-peer-deps --ignore-scripts` installs exactly the versions and integrity hashes you already run. No lock file, a lock that cannot be cut or a failed `npm ci` **stops the script** with a clear message and the old tree kept.
- **`--unlocked` (explicit, never automatic):** `npm install pi-claude-bridge@<v> pi-intercom@<v> pi-ollama-cloud@<v>` with the dependency ranges resolved by npm just now (the lock is not read at all); the script prints `UNLOCKED`. **Why it fails closed:** the registry fallback resolves dependency ranges at install time, so a compromised or newly published dependency version would land in the tree that runs next to the Claude token; a missing lock must be a decision, not a silent downgrade of the guarantee.
- npm runs **inside the staging directory** with `--userconfig`/`--globalconfig` pointing at two EMPTY files and `--registry=https://registry.npmjs.org/`: your `~/.npmrc` (a registry override, an auth token) is never read. (`/dev/null` for both is refused by npm: "double-loading config".)
- The script prints the sha256 of `node_modules/.package-lock.json` (the resolved tree); compare it with the last run before you trust an update. **Supply chain:** the code runs in the container next to the Claude token; install scripts are disabled; review the printed versions, re-run to update, delete the directory to remove it.

## Asset layout (all under `<dataDir>` = `~/.local/share/herdr-webui`)

| Path | Written by | Mounted at |
|---|---|---|
| `container-assets/bridge/node_modules` | `bridge.sh` (bridge + ollama + intercom + tsx) | `/opt/hw/bridge/node_modules` (ro) |
| `<teamSetupDir>` (the `scripts/deploy-team-setup.sh` copy; exactly `DEPLOYED_FROM`, `herdr-team-full.sh`, `herdr-team-small.sh`, `lib/` with only `herdr-team-lib.sh`, `personas/`, `specialists.json`, `templates/`) | `scripts/deploy-team-setup.sh` | `/opt/hw/team` (ro, team container sessions only) |
| `signing-agent/` (socket dir) | the agent unit (`install-keys.sh`) | `/run/hw/agent` (ro), `SSH_AUTH_SOCK=/run/hw/agent/agent.sock` |
| `container-agents/<name>/` (agent HOME) | the app (`ensureAgentHome`) | `/home/agent` (rw) |
| `container-sessions/<name>/cfg/herdr/sessions/<name>` | the app | `/cfg/herdr/sessions/<name>` (rw) |
| the proxy socket dir `<name>` | the proxy unit | `/run/hw/net` (ro), socket `p.sock` |
| the `claude` CLI file `~/.local/share/claude/versions/<ver>` | the owner's Claude install | `/opt/hw/claude/claude` (ro), see `credentials.claudeCli` |
