# Container sessions: setup

> Prepare your machine once so the new-session dialog offers **Run in a container**: Podman, the image, optional credentials and the config block.

## What it is

Container sessions need a few things on the host and a block in `config.json`. Every step is run **by you, as your own user**; the setup scripts in
`deploy/containers/` never use `sudo`. Until all checks pass, the dialog simply does not offer the option and tells you why (see the last section),
and everything else keeps working. Background: [Container sessions](Container-sessions.md).

**The setup wizard can do most of this for you:** `deploy/setup.sh install --features containers` (interactive) checks Podman and its helpers, builds the image and the package tree, creates the signing key and writes the `containers` block, after showing the risk texts and asking. It is optional; every step below still works by hand. See [Setup wizard](Setup-wizard.md).

## How to use it

### 1. Check what you have

| You need | Check |
|---|---|
| **Podman 5, rootless** | `podman info --format '{{.Host.Security.Rootless}}'` prints `true` |
| `newuidmap` and `newgidmap` (package `uidmap`) | `command -v newuidmap newgidmap` |
| A rootless network helper (`passt`/`pasta` or `slirp4netns`). The containers run with no network, but Podman still wants its helper installed | `command -v pasta slirp4netns` finds at least one |
| **cgroup v2 with `cpu memory pids` handed to your user manager** (needed for the limits) | `cat /sys/fs/cgroup/user.slice/user-$(id -u).slice/user@$(id -u).service/cgroup.controllers` contains `cpu memory pids` |
| The tools the container mounts: `herdr`, node, a pi install (`~/.pi/agent/install`) and optionally the `claude` command | the same ones you already use on the host |

If `cpu`, `memory` or `pids` is missing in the last check, your system does not delegate those controllers to user services. That is a systemd setting
(`Delegate=` for the user manager). An administrator adds a drop-in with `sudo systemctl edit user@.service` containing `[Service]` and
`Delegate=cpu cpuset io memory pids`; then restart your user manager: reboot, or `sudo systemctl restart user@$(id -u).service` (this stops every
user service, including herdr-webui and the sessions started from the browser). Logging out and in is not enough while lingering is on.

### 2. Build the image

```bash
deploy/containers/build.sh
```

It builds `localhost/herdr-webui-agent` (Debian 13 slim plus bash, git, openssh-client, ca-certificates, curl, procps, socat and jq, the team start script `team-run.sh` and the label `herdr-webui.image-rev`) with **your** user and
group id, and prints the image id, the digest and the package list. It needs the network once. It refuses to run as root or with an id below 1000.
`--tag NAME[:TAG]` builds under another name (then set `containers.image` to match). Containers always start with `--pull=never`: a missing image
refuses the start, and nothing is ever downloaded at run time.

Optional: `deploy/containers/smoke.sh` runs a throwaway container that checks the forwarder, herdr and that there is no network.

### 3. The Claude token (only if the agents should use Claude)

1. Create a dedicated long-lived token with `claude setup-token`.
2. Store it as **one line** in `~/.config/herdr-webui/container-claude-token` and run `chmod 600` on it.

Do not copy `~/.claude/.credentials.json`: a token refresh inside a container would log your host login out. The file must be a regular file owned by
you with mode exactly `0600`, one line of letters, digits and `._-`. Anything else gives the container **no token at all** (never a partial one).
The token reaches the container through a private `0600` file, never on a command line, and it is in the environment of every pane there.

The token **expires**. When Claude stops authenticating in containers, run `claude setup-token` again and overwrite the file; new and restarted
sessions pick it up. Without the file the container has no Claude access (Ollama still works when you have an `ollama-cloud` key).

`~/.pi/agent/auth.json` must exist and be a JSON object (it may lack the `ollama-cloud` entry), otherwise a container session refuses to start. The
container gets a **derived** `auth.json` with only the `ollama-cloud` entry; your other providers and every other file in `~/.pi/agent` stay out.

### 4. The shared git key and the signing agent (only if the agents should sign and push)

```bash
deploy/containers/install-keys.sh
```

This creates **one** dedicated key pair under `~/.config/herdr-webui/container-keys/`, installs and starts the user unit
`herdr-webui-signing-agent.service` (it holds only that key) and prints the **public** key. Register that public key at your git host
(`git.example.internal` in these pages) as a **signing key**, and as a **deploy key** for each repository the agents should push to.

**Read [the shared signing key](Container-sessions-network-and-security.md#the-shared-signing-key) before you register it.** Every container session
can use this one key, and every process of your user can read the private key file. Prefer **read-only** deploy keys where no push is needed.

### 5. The bridge package tree (only for Claude through pi)

```bash
deploy/containers/bridge.sh
```

It builds a read-only copy of the `pi-claude-bridge`, `pi-ollama-cloud` and `pi-intercom` packages (and `tsx`, esbuild and the other dependencies) as ONE tree in `~/.local/share/herdr-webui/container-assets/bridge` (about
370 MiB), from your installed versions (all three must be installed; the script says which one is missing). This **downloads code from the public npm registry** that then runs in the container next to the Claude token:
compare the printed checksum with the last run and review what changed before you trust an update. Re-run it to update. It installs **only from your own `package-lock.json`** (the exact versions and hashes you already run) and **stops with a message** when that lock is missing or unusable; the old tree stays. `bridge.sh --unlocked` installs from the registry without your lock (dependency versions are chosen at that moment): use it only if you accept that.

### 6. The `claude` command (only if you use the bridge)

The command is one executable file, usually `~/.local/share/claude/versions/<version>` (`~/.local/bin/claude` is a link to it). Give its **resolved
file path** as `containers.credentials.claudeCli`. When Claude updates itself, the version in that path changes: update the config value.

### 7. Write the config block and restart

Put a `containers` block into `~/.config/herdr-webui/config.json`:

```json
{
  "containers": {
    "enabled": true,
    "roots": ["/home/<user>/projects"],
    "limits": { "memory": "2g", "cpus": 2, "pids": 4096 },
    "maxSessions": 2,
    "credentials": {
      "claudeCli": "/home/<user>/.local/share/claude/versions/<version>"
    },
    "allow": [
      { "host": "api.anthropic.com" },
      { "host": "ollama.com" },
      { "host": "github.com" },
      { "host": "ssh.github.com", "ports": [443], "proto": "ssh" },
      { "host": "git.example.internal", "ports": [2222], "proto": "ssh", "allowPrivate": true }
    ]
  }
}
```

`roots` are the directories your container projects may live in. Every key is explained in the
[Configuration reference](Configuration-reference.md#the-containers-block); the allowlist in
[network and security](Container-sessions-network-and-security.md#the-allowlist). Then restart: `systemctl --user restart herdr-webui`.

### 8. Try it

Click **new** in the sessions list. If the pre-flight passes, the dialog shows a **Run in a container** box under the Team choice. Details:
[daily use](Container-sessions-daily-use.md). You can see what was created with `podman ps` (one container `herdr-webui-<name>-<8 hex>` per session)
and `systemctl --user list-units 'herdr-webui-*'` (two units per session).

## Good to know

- **Check results are cached for about a minute.** After you fix something, wait a moment (or reopen the dialog) before you look again.
- The pre-flight asks Podman, so a stuck Podman helper can make it say `podman`; it gives up after 10 seconds.
- Anything the setup created lives in your home: `~/.config/herdr-webui/container-*`, `~/.local/share/herdr-webui/container-assets`,
  `container-sessions`, `container-agents`, `container-env`, `container-net`, `signing-agent`, and the file `session-backends.json`.

### Updating the image

The image is referenced by its tag and always started with `--pull=never`. The app does **not** compare the image id before a start, so after a
rebuild you only need to stop and start the container sessions to use the new image. To rebuild: run `deploy/containers/build.sh` again (the same tag
or a new one; for a new tag set `containers.image`). The base image in `deploy/containers/Containerfile` is pinned by digest: to take a newer Debian
build, change the digest there, rebuild and read the printed package list. Security updates of the packages inside the image arrive only with a
rebuild.

**After an update with container teams** run `build.sh` AND `bridge.sh` again: the team start needs the image label `herdr-webui.image-rev=2` and a tree that contains `pi-intercom`, `pi-ollama-cloud` and `tsx`. A running container keeps the old tree (kept as `bridge.prev` until the next successful `bridge.sh` run) and image until you restart it; restart container sessions to use the new tree, and restart them before running `bridge.sh` again (the next run removes the previous tree).

### Teams in a container (optional)

A team (lead + workers) can run inside one container. In addition to the steps above you need:

- the image and the tree **rebuilt** (see above);
- `teamSetupDir` set in `config.json` and its copy refreshed with `scripts/deploy-team-setup.sh`. The copy must have **exactly** the deployed shape (`DEPLOYED_FROM`, `herdr-team-full.sh`, `herdr-team-small.sh`, `lib/` with `herdr-team-lib.sh`, `personas/`, `specialists.json`, `templates/`); an extra file refuses the team start. It is mounted read-only into the container;
- an OCI runtime of at least **runc 1.2.8, 1.3.3 or 1.4.x** (`podman info --format '{{.Host.OCIRuntime.Version}}'`). **crun is refused** (no safe version is known) and so is a pre-release or distro-suffixed runc: starting a team uses `podman exec`, which puts a host-side runtime process into the container's namespaces;
- the persona files of your pi (`~/.pi/agent/agents/*.md`) are copied into the container; the `agents` folder and the files must be yours and not writable by group or others (`chmod 0755 ~/.pi/agent/agents`; otherwise the team start fails with a generic failure), and a team home with no valid persona is refused;
- if you refresh the team scripts with `scripts/deploy-team-setup.sh` while a team container is running, the container still sees the old, emptied folder: the lead's `herdr-team status|relaunch|down` fails there until you **Stop and Start** the session (Start mounts the new copy; no delete needed). A refresh in the few seconds while a team is being started makes that start fail with a failed-team panel.

Two optional keys in the `containers` block: `teamLimits` (default 8g memory, 4 CPUs, 4096 processes for the **whole** team; one team container can take half the RAM of a 16 GB machine) and `maxTeamSessions` (default 1; 0 = no team containers). Every container now also gets a **swap limit equal to its memory limit**.

Only a team start refuses on these checks, before anything is created, with a fixed text (*image missing or too old*, *Podman or its OCI runtime too old*, *folder not allowed*). **Before you downgrade** to a version without container teams, delete the team container sessions first: the old version cannot read the new `team` entry and would refuse every container session. The same applies to the `stopScanned` entry that newer versions write at every container start and stop: before going back, stop the service and remove the `stopScanned` keys from `~/.local/share/herdr-webui/session-backends.json`, or every session start is refused. A running container session gets the key when the service starts, so stop all container sessions before the first deploy of this version; if a deploy switched back by itself, stop the service, remove the keys and start it again. If you go back to a version before 0.4.1, delete `~/.config/herdr-webui/sessions.json` afterwards: those versions ignore it, and a login you ended there can come back with the next update.

### Uninstall container sessions

1. Delete the container sessions in the UI.
2. Remove the `containers` block from `config.json` and restart the service.
3. `systemctl --user disable --now herdr-webui-signing-agent.service`, delete `~/.config/systemd/user/herdr-webui-signing-agent.service`, then run
   `systemctl --user daemon-reload`.
4. Delete the directories above, plus `~/.local/share/herdr-webui/r` (the reach directories) and `~/.config/herdr-webui/container-*`.
5. `podman rmi localhost/herdr-webui-agent`, and remove the public key at your git host.

## If the dialog does not offer the box

When container sessions are switched on but a check fails, the dialog shows **no checkbox**, only one line with a fixed reason. The checks run in
this order, and the first failure wins:

| Reason | Message in the dialog | Cause and fix |
|---|---|---|
| `off` | Container sessions are not enabled on this server. | no `containers` block, or `enabled` is not `true`. Nothing is shown at all in that case |
| `podman` | Podman (or its OCI runtime) is missing or too old on the server. | the binary at `containers.podmanBin` (default `/usr/bin/podman`) is missing, or `podman info` fails or hangs. Fix the path or Podman itself |
| `rootless` | Podman on the server is not running rootless. | `podman info --format '{{.Host.Security.Rootless}}'` must print `true`; do not run the web UI as root |
| `cgroup` | The server's user may not limit container resources (cgroup delegation is missing). | `cpu memory pids` are not delegated to your user manager (check above). The check reads the cgroup of the running web UI: a web UI started by hand from a login terminal **always** gets `cgroup` (it lives in a session scope, not under your user manager), even when delegation is fine. Run it as your systemd **user service** |
| `image` | The container image is missing or too old for this feature. Rebuild it on the server. | run `deploy/containers/build.sh` (a team also needs the current image and `bridge.sh` tree), or set `containers.image` to the name you built |
| `uidmap` | The server is missing newuidmap, which rootless containers need. | install the `uidmap` package (both `newuidmap` and `newgidmap`); the service's `PATH` must contain their directory |
| `net` | The network proxy is not ready. | the proxy script or the node binary is missing or not readable (the app runs the proxy with the same node that runs the web UI). Right after a restart it can also show for a moment while the app re-adopts running proxies: ask again |

More symptoms: [Troubleshooting](Troubleshooting.md#container-sessions).

## See also

- [Container sessions](Container-sessions.md)
- [Container sessions: daily use](Container-sessions-daily-use.md)
- [Container sessions: network and security](Container-sessions-network-and-security.md)
- Script reference and the asset layout: [deploy/containers/README.md](../../deploy/containers/README.md)
