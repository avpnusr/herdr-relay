# Configuration reference

> Every key of `config.json` with its type, default and meaning, plus the files and environment variable around it.

## What it is

The service reads one file, `~/.config/herdr-webui/config.json`, **once at start**. Change it, then run `systemctl --user restart herdr-webui`.
The file must exist (it may be just `{}`), it must be valid JSON, and **an unknown key is an error**, so a typo stops the service with a message that
names the key instead of being ignored. The service prints the reason (it shows up in the journal) and exits.

The environment variable `HERDR_WEBUI_CONFIG` overrides the path of the file (the systemd unit sets it to `~/.config/herdr-webui/config.json`). One more
variable matters for special cases: `NODE_TLS_REJECT_UNAUTHORIZED=0` (if it is set in the service's environment, the Ollama fetch, the Claude usage poll, the Radius poll and the OpenAI poll all refuse to run). The
login token hash, the settings file, the push files, the provider connection records (`providers.json`) and test marks (`provider-marks.json`) live in the **same directory** as the config file. The last two are written when you use those features and are not in backups.

Examples use placeholders: replace `/home/<user>`, hosts and origins with your own.

## How to use it

To find a setting: look it up in the tables below, edit `config.json`, restart. The web setup wizard writes these keys for you: `deploy/setup.sh web` on a first start, and **Run setup again** in **Settings > System health** later ([Setup wizard](Setup-wizard.md)). A rerun merges only what it changes, leaves your hand-written keys alone, keeps a `config.json.bak-<UTC stamp>` backup. If an Apply did not finish, its progress box can put back the configuration from before that Apply. It cannot set up the Radius or OpenAI meters (`radiusKeyFile`, `openaiAuthFile`); set those by hand. A minimal file for a first look on one machine:

```json
{ "cookieSecure": false }
```

A typical file for a phone behind an HTTPS proxy (see [Install](Install.md)):

```json
{
  "host": "192.168.1.10",
  "allowExternalBind": true,
  "allowedOrigins": ["https://webui.example.lan"],
  "cookieSecure": true,
  "ollamaKeyFile": "/home/<user>/.config/herdr-webui/ollama.key",
  "claudeCredentialsFile": "/home/<user>/.claude/.credentials.json",
  "radiusKeyFile": "/home/<user>/.config/herdr-webui/radius.key",
  "openaiAuthFile": "/home/<user>/.pi/agent/auth.json"
}
```

## Settings

### Network and login

| Key | Type | Default | Meaning |
|---|---|---|---|
| `port` | integer 1 to 65535 | `8787` | the port the service listens on |
| `host` | string without spaces | `"127.0.0.1"` | the bind address. Anything that is not loopback (`127.x.x.x`, `localhost`, `::1`) is refused unless `allowExternalBind` is `true` |
| `allowExternalBind` | `true` / `false` | `false` | allows a non-loopback `host`. Only with TLS in front |
| `allowedOrigins` | list of up to 100 origins | `[]` | the origins (`https://webui.example.lan`, scheme and host, optional port, **no path, no trailing slash**) the browser may use. A request that changes something must carry exactly one of them in its `Origin` header. The host part is added to the Host allowlist automatically. `http` and `https` are accepted; use `https` for anything but loopback |
| `allowedHosts` | list of up to 100 `host[:port]` | `[]` | extra accepted `Host` headers, for special setups only. Normally the host of each `allowedOrigins` entry is enough |
| `cookieSecure` | `true` / `false` | `true` | the login cookie is `__Host-hw_session` with `Secure`. `false` switches to plain `hw_session` without `Secure`, for `http://` development. Never set it to `false` behind HTTPS. A warning is printed at start when it is `false` while the service listens externally or has a plain `http://` origin |

The service always accepts the loopback names and its own bind address on its port, in addition to what you list.

### Sessions

| Key | Type | Default | Meaning |
|---|---|---|---|
| `herdrBin` | absolute path | `~/.local/bin/herdr` | the `herdr` binary. The service runs it with a reduced environment (`PATH HOME USER LANG LC_* TERM XDG_RUNTIME_DIR XDG_CONFIG_HOME`) |
| `systemdRunBin` | absolute path | `/usr/bin/systemd-run` | used to start sessions as units. Never looked up through `PATH` |
| `systemctlBin` | absolute path | `/usr/bin/systemctl` | used to stop and inspect units. Never looked up through `PATH` |
| `sessionPath` | colon-separated absolute directories, at most 2048 characters | the service's `PATH`, plus `~/.linuxbrew/bin` if it exists | the `PATH` inside sessions you start from the browser. It must contain the directory of your `pi` launcher (`~/.local/bin`), and the directories of `sops` and `jq` if your pi launcher needs them |
| `sessionNamePrefix` | `""` or a name prefix | `""` | when set, new, start, stop and delete refuse every session name that does not start with it. A prefix is a letter or digit, then up to 40 letters, digits, `.`, `_`, `-` |
| `alertIgnoreSessions` | list of up to 20 name prefixes (same form as above) | `["webui-test-"]` | sessions whose names start with one of these never produce push alerts or activity-log rows. `[]` watches every session |
| `hideSessions` | list of up to 20 name prefixes (same form as above) | `["webui-test-"]` | sessions whose names start with one of these are left out of the session list in the sidebar and pages (a link to one by name still works). `[]` lists every session |

### Usage meters and push

| Key | Type | Default | Meaning |
|---|---|---|---|
| `ollamaKeyFile` | absolute path | unset | a file that holds only your Ollama API key (up to 4 KiB, no whitespace inside). Unset means no Ollama meter and **no network call to Ollama, ever**. The file is read again on every fetch, so a rotated key works without a restart. It must be a regular file (not a link) and should not be readable by others (a warning is logged once if it is) |
| `claudeCredentialsFile` | absolute path | unset | the Claude Code OAuth credentials file the **Claude usage poll** reads. Unset means **no poll and no network call to Anthropic, ever**. On this host it is `~/.claude/.credentials.json`. It must be a regular file (not a link, not a FIFO) of your own user, mode **exactly `0600`**, at most 64 KiB. The service only reads it, **never** writes to `~/.claude` and **never** refreshes the token; it reads it again on every poll, so a token that Claude Code renews works without a restart. The token goes only to `https://api.anthropic.com/api/oauth/usage` (TLS verification must be on) and never into a log line, an audit line, an error or the browser |
| `claudeUsageFile` | absolute path | `~/.cache/herdr-webui/claude-usage.json` | the Claude usage cache that the `usage-export` pi extension writes and the service reads. The extension learns this path at install time, so re-run the quota-guard installer after you change it. The spend-limit state file `budget-state.json` (mode `0600`) is kept in the same folder, see [Spend limits](Spend-limits.md) |
| `radiusKeyFile` | absolute path | unset | a file that holds **only** your Radius API key (up to 4 KiB, printable characters, no whitespace inside). Unset means **no Radius meter, no network call to Radius and no provider failover, ever**. The file must be a regular file (not a link) of your own user, mode **exactly `0600`**; the service only reads it, never writes to it and never refreshes it. The key goes only to `https://radius.pi.dev` (GET only, redirects refused) and never into a log line, an audit line, an error or the browser. The Radius key is never read from `~/.pi/agent/auth.json` (the OpenAI meter is the one reader of that file, and only of its `openai-codex` entry). With the key set, the service polls the plan credit and writes `radius-usage.json` next to `claudeUsageFile` (no second config key) |
| `openaiAuthFile` | absolute path | unset | the file with pi's OpenAI (ChatGPT) login, normally `~/.pi/agent/auth.json`. Unset means **no OpenAI meter and no network call to the provider, ever**. The service reads **only** the `openai-codex` entry of it: the file must be a regular file (not a link, not a FIFO) of your own user, mode **exactly `0600`**, at most 256 KiB. The token goes only to `https://chatgpt.com` (GET only, redirects refused) and never into a log line, an audit line, an error or the browser. The service **never** refreshes the token and never writes to the file: pi renews the login when you use it. The reading stays in memory (no file is written) and the service polls every 5 minutes |
| `pushSubject` | `https://` URL (no user or password) or `mailto:` address, at most 256 characters | the first `https:` entry of `allowedOrigins` | the VAPID `sub` claim sent with push notifications. It goes to Apple and Google, so it is never your personal mail address by default. Without an `https:` origin and without this key the service starts and serves the app, but push is off |

More: [Usage and quota](Usage-and-quota.md), [Notifications and activity](Notifications-and-activity.md).

### Teams

| Key | Type | Default | Meaning |
|---|---|---|---|
| `teamSetupDir` | absolute, normalized path (at most 1024 characters) | unset | a read-only copy of the bundled `team-setup/` directory (`scripts/deploy-team-setup.sh`). Without it the **Team** choice is not shown and a team start is refused. For a team in a container the copy must have exactly the deployed shape (see [Container sessions: setup](Container-sessions-setup.md#teams-in-a-container-optional)) |
| `teamAgentCap` | integer 0 to 200 | `30` | how many agents may run on the host, counted with the new team and its lead. `0` turns the guard off. The count is approximate |

With `teamSetupDir` set, the directory is checked before **every** run (owners, write permissions, no symlinks); a failed check turns the feature
off and writes one `team_unavailable` line to the journal. See [New sessions and teams](New-sessions-and-teams.md).

### The containers block

The key `containers` is an object. Without it, or with `enabled: false`, container sessions do not exist. Unknown keys inside it are errors too.
**Every path must be absolute and normalized** (no `..`, no trailing slash) and may only contain letters, digits and `._@+=/-`, at most 1024
characters: **no spaces, no colons**, because such a path cannot be mounted. Guide: [Container sessions](Container-sessions.md).

| Key | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | `true` / `false` | `false` | the switch |
| `podmanBin` | absolute path | `/usr/bin/podman` | the Podman binary |
| `podmanHome` | absolute path | unset | an alternative `HOME` for every Podman call. Leave it unset in normal use |
| `image` | image name, `^[a-z0-9./:_@-]{1,128}$` | `localhost/herdr-webui-agent` | the image; it must exist locally (the app never pulls) |
| `roots` | list of up to 10 absolute paths | `[]` | a container session's project must lie inside one of them. A root may not be, or contain, your home directory (a root inside it is fine) |
| `limits.memory` | `"512m"` or `"2g"` style, 64m to 256g | `"2g"` | memory limit per container. The swap limit is set **equal to it on every container** (no extra swap) |
| `limits.cpus` | number 0.5 to 64 | `2` | CPU limit per container |
| `limits.pids` | integer 64 to 32768 | `4096` | process limit per container |
| `maxSessions` | integer 1 to 16 | `2` | how many container sessions may exist at once (running or stopped) |
| `teamLimits.memory` | `"512m"` or `"2g"` style, 64m to 256g | `"8g"` | memory limit of a **team** container (the lead and all workers together) |
| `teamLimits.cpus` | number 0.5 to 64 | `4` | CPU limit of a team container |
| `teamLimits.pids` | integer 64 to 32768 | `4096` | process limit of a team container |
| `maxTeamSessions` | integer 0 to 16 | `1` | how many **team** containers may exist at once; `0` = no team containers. The smaller of this and `maxSessions` binds. The app logs `container_team_ram_warning` once when the configured team and solo memory limits together may exceed the host RAM |
| `credentials.piAgentFrom` | absolute path | `~/.pi/agent` | where the pi extensions, `fd`/`rg` and the `ollama-cloud` key are taken from (read, never mounted as a whole) |
| `credentials.piInstallDir` | absolute path | `~/.pi/agent/install` | the pi install, mounted read-only |
| `credentials.nodeDir` | absolute path | `~/.local/share/pi-node` | the node install (its `current` link is resolved), mounted read-only |
| `credentials.claudeCli` | absolute path to a **file** | unset | the resolved `claude` executable; unset means no `claude` in the container |
| `credentials.bridgeDir` | absolute path | `~/.local/share/herdr-webui/container-assets/bridge` | the tree `bridge.sh` builds (pi-claude-bridge, pi-ollama-cloud, pi-intercom and their dependencies) |
| `credentials.claudeTokenFile` | absolute path | `~/.config/herdr-webui/container-claude-token` | the Claude token file (mode `0600`) |
| `credentials.keyDir` | absolute path | `~/.config/herdr-webui/container-keys` | the dedicated key pair directory |
| `signingAgentDir` | absolute path | `~/.local/share/herdr-webui/signing-agent` | the signing agent's socket **directory**, mounted read-only |
| `allow` | list of up to 64 entries | the four defaults below | the allowlist. **A list you give replaces the defaults** |

An `allow` entry is `{ "host", "ports"?, "proto"?, "allowPrivate"? }`:

| Field | Type | Default | Meaning |
|---|---|---|---|
| `host` | lowercase name with a dot, or `*.suffix` | required | no IP addresses, no `xn--` names; a wildcard needs at least two labels after `*.` and never covers a user-hosting zone or a public suffix |
| `ports` | list of 1 to 16 integers, 1 to 65535 | `[443]` | required for `proto: "ssh"` and for `allowPrivate` |
| `proto` | `"tls"` or `"ssh"` | `"tls"` | `ssh` is a raw tunnel to exactly `host:port` |
| `allowPrivate` | `true` / `false` | `false` | exact hosts only; lets the host resolve to a private address |

Default list: `api.anthropic.com:443`, `ollama.com:443`, `github.com:443`, `ssh.github.com:443` (ssh). Full grammar with examples:
[network and security](Container-sessions-network-and-security.md#the-allowlist).

The credential paths are only checked when the feature is on (or when you give credential keys or `signingAgentDir` yourself), so a home path with a space does not break a config that has `enabled: false`.

## Good to know

- **Settings you change in the web UI are not in `config.json`.** They are stored in `settings.json` next to the config file. The service writes it
  (mode `0600`), and it is shared by all your devices. A missing file means the defaults; a corrupt one gives the defaults plus one journal line. Do
  not edit it by hand. Which settings exist and what they do: [Settings, palettes and backgrounds](Settings-palettes-and-backgrounds.md).
- **The Agent API is not configured here.** It has no keys in `config.json`: Integrations and remote sign-in settings live in `integrations.json` and registered remote clients in `agent-oauth.json` in the config folder, with requests, tombstones, audit and last-use files under `agent-api/` in the data folder. None of them is in a backup; see [Agent API](Agent-API.md) and [Security model](Security-model.md#agent-api).
- **Text size** is stored per device in the browser, not on the server.
- **Fixed limits** (not keys): the login rate limit, the cookie lifetime and the connection caps are described in
  [Security model](Security-model.md#login).
- **Offline mode is not a Relay key.** `PI_OFFLINE` or pi's `--offline` applies to pi, not to this service, and Relay passes only `PATH`, `HOME`, `USER`, `LANG`, `LC_*`, `TERM`, `XDG_RUNTIME_DIR` and `XDG_CONFIG_HOME` to herdr and sessions from the browser. Setting `PI_OFFLINE=1` only in the `herdr-webui` unit does not reach panes. Relay's own model probe, setup checks and key helper already run with `--offline` or `PI_OFFLINE=1`. See [Local models and offline use](Local-models-and-offline.md#run-fully-offline).
- **Provider connections and keys live outside `config.json`.** Relay writes its local/custom connection records in `providers.json` and last test marks in `provider-marks.json` (no keys). API keys are saved by pi's own login into pi's `auth.json`, and local/custom entries in pi's `models.json`. `modelDefault` is in `settings.json`, not here.
- Errors name the key, for example `config: port must be an integer from 1 to 65535` or `config: containers.limits.memory must be from 64m to 256g`.

## See also

- [Install](Install.md)
- [Install pi and providers](Install-pi-and-providers.md)
- [Provider compatibility](Provider-compatibility.md)
- [Local models and offline use](Local-models-and-offline.md)
- [Settings, palettes and backgrounds](Settings-palettes-and-backgrounds.md)
- [Setup wizard](Setup-wizard.md)
- [Container sessions: setup](Container-sessions-setup.md)
- [Agent API](Agent-API.md)
- [Security model](Security-model.md)
- [Troubleshooting](Troubleshooting.md)
