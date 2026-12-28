# Container sessions: network and security

> Decide which hosts a container may reach, read the proxy's journal, and understand what the container does and does not protect.

## What it is

A container session has **no network of its own**. Its only way out is a **policy proxy**: one small process per session, started as its own systemd
user unit, that the container reaches through a unix socket. The proxy accepts only `CONNECT host:port` requests, matches them against the **allowlist**
in your config, and refuses everything else. This page explains the allowlist, the proxy's journal and the security picture.

## The allowlist

The allowlist is the list `containers.allow` in `config.json`. Each entry looks like this:

```json
{ "host": "git.example.internal", "ports": [2222], "proto": "ssh", "allowPrivate": true }
```

| Field | Meaning |
|---|---|
| `host` | an **exact** lowercase host name with at least one dot (`api.example.com`), or a **wildcard** `*.example.net` |
| `ports` | list of 1 to 16 ports; the default is `[443]` |
| `proto` | `"tls"` (default) or `"ssh"` |
| `allowPrivate` | `true` lets this **exact** host resolve to a private, loopback, link-local or carrier-grade-NAT address; default `false` |

**Hosts.**

- A wildcard `*.example.net` matches **one** label: `a.example.net` yes, `a.b.example.net` no. The part after `*.` needs at least two labels.
- A wildcard may **never** cover a user-hosting or public zone. The config refuses it for names such as `amazonaws.com`, `cloudfront.net`,
  `github.io`, `githubusercontent.com`, `vercel.app`, `workers.dev`, `herokuapp.com`, `googleapis.com`, `github.com`, `gitlab.com`, `npmjs.org` and for
  public suffixes such as `co.uk`. An **exact** entry inside such a zone (for example `github.com`) is allowed: that is your explicit choice.
- **No IP addresses** (not even in other forms such as decimal or hex), **no international names** (`xn--...`), no uppercase.
- At most 64 entries.

**Protocols.**

- `tls` (default): the first bytes through the tunnel must be a TLS hello whose server name equals the host that was asked for, without the
  encrypted-client-hello extension. A host that shares a CDN with an allowed one therefore cannot be reached under the allowed name.
- `ssh`: a raw tunnel to exactly `host:port`. It needs explicit `ports`. An ssh server on a port you did not list is simply unreachable. Use `ssh` for
  every git-over-ssh entry; a `tls` entry for an ssh port waits for a hello that never comes.

**Private addresses.** Without `allowPrivate` the proxy refuses to connect to private, loopback, link-local and carrier-grade-NAT addresses. With it,
that one exact host may resolve to such an address (needs explicit `ports`). The host's **own interface addresses are always refused**, so the web UI
can never be reached through the proxy.

**Defaults.** If you give no `allow` list, you get `api.anthropic.com:443`, `ollama.com:443`, `github.com:443` and `ssh.github.com:443` (ssh).
**A list you give REPLACES the defaults**, so repeat the ones you still want. npm (`registry.npmjs.org`) is **not** in the defaults: add it if the
agents should run `npm install`.

**Examples.**

```json
"allow": [
  { "host": "api.anthropic.com" },
  { "host": "ollama.com" },
  { "host": "registry.npmjs.org" },
  { "host": "*.docs-site.example" },
  { "host": "git.example.internal", "ports": [2222], "proto": "ssh", "allowPrivate": true }
]
```

After a change, restart the service: `systemctl --user restart herdr-webui`. There is no allowlist screen in the web UI. A running container session keeps
its proxy until it is stopped; start it again to be sure it uses the new list.

## The proxy and its journal

Each container session has a proxy unit named `herdr-webui-<name>-<8 hex>-net.service` (its 8 hex characters are derived from the session and stay the
same; the container unit's suffix is random for each start, so the two differ). It starts after the container unit and stops with it. If the proxy
crashes it comes back within about a second and the session keeps running (until then it simply has no network). It runs sandboxed, with its own
memory and task limits, and only its own directory is writable.

Its refusals go to **its own journal**, not to the web UI's audit log:

```bash
journalctl --user -u 'herdr-webui-*-net.service'
```

One refusal is one JSON line: `{"ts":...,"session":"<name>","host":"<host>","port":443,"why":"<word>"}`. It never holds a URL, a path or a header.
At most one line per second per reason is written. The reasons:

| `why` | Meaning |
|---|---|
| `host` | the host is not on the allowlist (the one you will see most) |
| `port` | the host is listed, but not on this port |
| `addr` | the host resolves to a private or local address and the entry has no `allowPrivate` |
| `own` | the host resolves to one of this machine's own addresses |
| `resolve` | the name could not be resolved |
| `proto` | the traffic does not match the entry (an ssh banner on a `tls` entry, or the other way round) |
| `sni` | the TLS server name is missing or differs from the host |
| `ech` | the TLS hello asks for encrypted client hello, which is refused |
| `hello` | the first bytes were not a complete, valid TLS hello |
| `method`, `line`, `headers` | the request was not a well-formed `CONNECT host:port` |
| `name` | the host part of the request was empty (a malformed host is logged as `host`) |
| `connect` | the upstream could not be reached in time |
| `handshake` | the request did not finish within about 5 seconds |
| `cap` | too many tunnels at once (32 per session) |

A refused `CONNECT` is answered with `403 Forbidden`; a refusal later, inside an accepted tunnel, just closes it without any text. Either way a tool in the
container usually reports a plain connection error. When an agent says "it cannot reach X": look for a line with `"host":"X"` in the journal, then add X to the allowlist if you want it.

## What is isolated

The container's file system, in plain words:

| What the agent sees | How |
|---|---|
| its **own session directory** | read-write |
| **your project directory** | read-write, but `.git/hooks` and `.git/config` read-only and checked by the [git guard](Container-sessions-daily-use.md#what-the-git-guard-does) |
| a **private agent home** (`/home/agent`) | read-write, built fresh from a safe template with pi's history (`.pi/agent/sessions`) and `.claude` moved over from the old home; only the `ollama-cloud` key and the Claude token you allowed |
| `herdr`, the pi install, node, the `claude` command, the bridge tree | read-only copies |
| the usage cache | read-only |
| the signing agent's socket directory | read-only |
| the proxy's socket directory | read-only |
| a small `/tmp` | memory-backed |
| everything else | **not there**: no `~/.ssh`, no `~/.config`, no `~/.claude`, no pi auth file, no other projects, no uploads, no web UI data |

- **The Claude credentials file never enters a container.** With `claudeCredentialsFile` set (the host reads it for the usage poll), the file and its directory are never mounted: a project that contains the file, or that is its directory, is refused, and a read-only mount source that overlaps the file's directory refuses the mounts. Keep the file in its own directory - a file placed directly in the home directory protects the whole home directory, and then the default mounts (the pi install and the node directory, both under the home) are refused: every container session refuses to start.
- **The OpenAI auth file never enters a container.** With `openaiAuthFile` set (the host reads it for the usage poll), the file is never mounted: a project that is the file, or that contains it, is refused, and a read-only mount source that is the file or that contains it refuses the mounts. Its **directory** is not protected: the pi install lives inside `~/.pi/agent` and can still be mounted.

Everything else about the container: a **read-only root file system**, **all capabilities dropped**, `no-new-privileges`, the host's `catatonit` as
init, memory, CPU and process limits from `containers.limits` (a fork storm only starves that container), and the cap `containers.maxSessions`.
The app never lets the web request choose mounts, image, environment or allowlist: those come from your config only.

How the web UI talks to a hostile directory: it **pins** the container's herdr socket (it checks that it really is a socket it owns, then keeps
that open file) and connects through the pinned file, never through a path the container could swap for a link to a host socket. This was tested
with a container that planted exactly such a link: the decoy host socket received zero connections.

Folder rules (what a project may be): see [which folders are allowed](Container-sessions-daily-use.md#which-folders-are-allowed).

## The shared signing key

To let agents sign commits and push, `deploy/containers/install-keys.sh` creates **one** dedicated key and runs **one** host-wide `ssh-agent` unit
that holds it. Only the agent's socket directory is mounted into containers; the private key never enters one. **But the key is shared on purpose:**

- **Every container session can use the agent.** Any container can authenticate as this key, **sign anything** with it, and **push to every
  repository where you registered it as a deploy key**. It cannot read the private key.
- **The private key is an unencrypted `0600` file** that every process of your user on the host can read, so every host tool or agent can use it too.
- Your own key is never used. A key per project would need a per-session agent; version 1 does not have one.

So register it only where you accept that: a **read-only deploy key** where no push is needed, write access only on repositories you choose, and
never as a login key of your account when a deploy key is enough. To check a commit made in a container on the host, see
[deploy/containers/README.md](../../deploy/containers/README.md).

## Good to know

Version 1 limits that touch security:

- **A shared read-write project.** The agent can edit every file of the project; that is the point. Treat the project as untrusted for host tools
  afterwards (`npm install`, `make`, `direnv`, editors with project settings, git hooks of *other* repositories) until you reviewed the changes.
- **Do not use a container session's folder from the host.** Creating a host session in it is refused, but a host session or terminal that already worked there before the container session took the folder is not detected (host shells, git and pi there run on files the container can change).
- **Nested repositories are checked only at start and stop.** The guard walks the project with `opendir` and `lstat` only and refuses nested `.git`
  symlinks, nested `.git/modules`, wrong-case `.GIT` folders, bare repository layouts (a folder holding `HEAD` and either `commondir` or both
  `objects` and `refs`), invalid `.git` layouts and a symlink resolving into `.git` or the app data directory; a nested `.git` file is accepted only
  as a regular file with valid UTF-8 pointing on disk under this project's `.git/worktrees` (with its `commondir` exactly `../..` after only line
  breaks), and every nested real `.git` config is scanned. Limits (1,000,000 entries or 20 seconds) refuse a tree rather than half check it. While the
  container runs, a nested repository can still be created or changed, and a host `git status` in that folder before the next stop would enter it; do
  not run host `git` in a container session's folder while it is active, and treat an unverified stop like an active run.
- **Allowed hosts are tunnels.** The allowlist limits *where* data can go, not whether a determined agent sends it. A write-capable host (a git
  server) is a way out for data. A `Host:` header *inside* an allowed TLS connection can still reach another site on some shared CDNs, because
  the proxy sees only the TLS server name.
- **Every mounted token is readable by every process in the container** and can be sent out through the allowlist. Use dedicated, revocable tokens.
- **A stolen web login** can create container sessions (inside `roots`, within the forbidden-folder rules and the cap) and send traffic to the
  allowlist from inside. It cannot change mounts, the image, limits or the allowlist; those live in `config.json` only.
- **A team in a container is one trust domain**: the workers share the uid, the home, the tokens and the signing agent and can impersonate each other (details in [Container sessions](Container-sessions.md#good-to-know)).
- The other version 1 limits (short names, no Attach picture, host terminal UI) are listed in [Container sessions](Container-sessions.md#good-to-know).

## Residual risks

Not covered, by design: a process already running as your user on the host (it can use the signing key and drive herdr directly); the points
above; and everything a container escape would give an attacker (rootless Podman, dropped capabilities and a read-only root file system make that
hard, not impossible). **Host-header fronting.** The proxy checks the TLS server name against the host the container asked for, but it cannot see the HTTP `Host:` header
that travels *inside* the encrypted connection. On a shared CDN, an allowlisted CDN host can therefore be used to reach **another site on the same
CDN**. Allow a host on a shared CDN only if you accept that.

Things that were **not tested** on a real setup: a real `pi` turn with real tokens, a real signed push to your git server,
real allowlisted traffic, a reboot, and other hosts (SELinux, cgroup v1, other Podman versions, other architectures).

## See also

- [Container sessions](Container-sessions.md)
- [Container sessions: daily use](Container-sessions-daily-use.md)
- [Security model](Security-model.md)
- [Configuration reference](Configuration-reference.md#the-containers-block)
