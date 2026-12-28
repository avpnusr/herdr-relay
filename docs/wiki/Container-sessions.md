# Container sessions

> Run a session's agents inside a rootless Podman container that sees only what you mount, has no network of its own and reaches only the hosts you allow.

## What it is

Normally a session runs as you, on the host: its agents can read your SSH keys, your other projects and the web UI's own files. A **container
session** is a normal session whose herdr server, agents and shells run inside a **rootless Podman container** instead. The web UI stays on the host
and drives the session like any other one: the session list, the tree, live terminals, Take control, Reply, resizing, alerts, Stop and Delete all
work the same way. A container session opens on its [Team room](Team-room.md) like any other session; the [worker queue](Worker-queue.md) does not feed container sessions, so its screen has nothing to show for them.

It is **opt-in**. Without a `containers` block in `config.json` the option does not exist and nothing changes for your normal sessions.

Use it when you let agents run commands you do not review, in a project where a mistake or a hostile instruction (for example from a web page or a
dependency) should not be able to reach the rest of your machine. Do **not** expect it to be a perfect jail: read [the residual risks](Container-sessions-network-and-security.md#residual-risks).

## What a container guarantees

1. **Mounts only.** The container sees its own session directory, **the project directory (read-write)**, a private agent home, and read-only copies
   of the tools it needs (the `herdr` binary, the pi install, node, the `claude` command, the bridge package tree). It never sees `~/.ssh`,
   `~/.config`, `~/.claude`, your whole `~/.pi/agent`, your other projects, the uploads directory or the app's data directory.
2. **No network of its own.** The container has only a loopback interface. Nothing in it can reach your LAN, the host's addresses or the web UI.
3. **An allowlist.** The only way out is a small proxy per session on the host, reached through a unix socket. It tunnels connections to the hosts
   **you** list and refuses everything else. It also checks that the TLS name matches the host that was asked for, and it never connects to a private
   or local address unless an entry says so explicitly.

On top of that: a read-only root file system, all Linux capabilities dropped, `no-new-privileges`, memory, CPU and process limits per container, a
cap on how many container sessions can exist, and a git check that stops a hostile agent from planting something that would run on your host later.

## How to use it

The path in short:

1. [Set it up once](Container-sessions-setup.md): Podman, the image, the config block. The setup scripts need no `sudo` (installing Podman itself may).
2. [Use it every day](Container-sessions-daily-use.md): tick **Run in a container** when you create a session; a **container** tag shows in the
   session list.
3. [Tune the network and read the security notes](Container-sessions-network-and-security.md): which hosts the agents may reach, and what the
   container does and does not protect.

## How it fits together

Read this as a picture in words:

- **Your browser** talks to the **web UI on the host**, as always.
- The web UI talks to **herdr inside the container** through one socket that it pins before it connects, so a path the container controls cannot
  redirect it. It never follows a path inside the container's directories.
- **Inside the container** the agents work in your project directory. Their traffic goes to `127.0.0.1:3128`, which a small forwarder relays through
  the mounted socket to the **policy proxy**. Each container session has its own proxy, started as its own systemd user unit next to the container.
- The proxy checks every request against your allowlist and writes every refusal to **its own journal**.
- Your **git key** is never inside the container. Signing and pushing go through one shared signing agent, and
  [that has a real risk](Container-sessions-network-and-security.md#the-shared-signing-key).

## Good to know

Version 1 has deliberate limits:

- **No Attach picture** in a container session: the Reply box shows a short hint instead of the Attach row.
- **A team can run in a container, as ONE trust domain.** The lead and all workers share one container, one uid, one home, one Claude token, one Ollama key
  and the signing agent. Any worker can read the others' environment and **impersonate the lead or another role** through the in-container intercom, so a
  reviewer's or security reviewer's verdict is **not independent**. A hostile team can also ignore the quota guard and use up the shared Claude quota.
  Setup and limits: [setup](Container-sessions-setup.md#teams-in-a-container-optional), [New sessions and teams](New-sessions-and-teams.md).
- **The quota guard does not wait inside containers.** It fails open there. The usage meters in the top bar still work.
- **Projects with submodules, or a `.git` that is a file (a worktree or submodule pointer), are refused.** A project with a hand-made git hook or
  a code-running git setting is refused too (see [git guard](Container-sessions-daily-use.md#what-the-git-guard-does)).
- **After a reboot a container session is stopped.** Click **Start**; it always starts as a container again.
- **The private agent home is rebuilt at each start, except pi's history and `.claude`.** `.pi/agent/sessions` and `.claude` are moved from the old home into the new one, with no size or file limit. If they cannot be moved, the old home stays under `~/.local/share/herdr-webui/container-agents/.old-<name>-*`, is never removed, and the audit log records `container_home_move_failed` with the session name; the session still starts. Deleting the session removes such a folder too.
- **Only rootless Podman.** No Docker, no virtual machine. The allowlist has no screen in the web UI: edit `config.json` and restart.
- **Paths with spaces or colons cannot be mounted.**
- **Short session names.** The container's sockets must fit a fixed path length, so very long names are refused with a clear message.
- **A project used by a container session is untrusted for your host tools afterwards**: review its changes before you run `npm install`, `make`, an
  editor with project settings or a git hook of another repository there.
- **Never attach a host terminal UI to a container session** (`herdr --session <name>` in a terminal). With the container stopped it could start a
  server for that session on the host, outside the container. Use the web UI.

## Settings

All settings sit in the `containers` block of `config.json`. The full list with defaults is in the
[Configuration reference](Configuration-reference.md#the-containers-block). The switch is `containers.enabled`.

## See also

- [Container sessions: setup](Container-sessions-setup.md)
- [Container sessions: daily use](Container-sessions-daily-use.md)
- [Container sessions: network and security](Container-sessions-network-and-security.md)
- Design notes for maintainers: [architecture](../container-sessions-architecture.md)
