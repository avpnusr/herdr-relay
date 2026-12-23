# Container sessions: daily use

> Create, use, stop, start and delete container sessions, and know what to do when the app refuses something or flags a git change.

## What it is

Once the [setup](Container-sessions-setup.md) is done, a container session feels like any other session. The differences are one checkbox when you
create it, a small **container** tag in the sessions list, a few refusals that protect your project, and a git check around every start and stop.

## How to use it

### Create a container session

1. In the sessions list, click **new**.
2. Type the **Start directory**. It must be a real folder **inside one of your `roots`** (the config key `containers.roots`).
3. Check the **Session name** (the dialog suggests one from the folder name). Use a short one: see [session names](#session-names) below.
4. Tick **Run in a container**. The box sits under the Team choice and can be combined with it. If it is missing, read
   [If the dialog does not offer the box](Container-sessions-setup.md#if-the-dialog-does-not-offer-the-box).
5. Click **Create session**. The steps run as for any session: *starting server*, *opening workspace*, *starting pi*. A container session also starts
   its proxy and checks that the herdr server that answers is really the one in your container.

If the folder is a link to another folder, the dialog says *"This directory resolves to ... Use that path?"* and asks you to confirm.

The session then shows in the list with a **container** tag. Open it, read its terminals, Take control, Reply: all of that works as for a host session.

### What is different in the screens

- **Team** and **Run in a container** can be combined: the whole team (the lead and the workers) runs in ONE container. The confirm screen then adds one line: *"N agents in one container; they share one Claude token and one Ollama key; project problems appear after the session exists."* The server does not look into your project before the session exists, so a project that already has `.herdr-team/` state or a tracked `.herdr-team` shows up afterwards as a failed team panel, not as a refusal in the dialog. More: [Teams in a container](Container-sessions-setup.md#teams-in-a-container-optional).
- In the **Reply** box the **Attach picture** row is replaced by a hint.
- All version 1 limits are listed once, in [Container sessions](Container-sessions.md#good-to-know).

### Stop, Start and Delete

Open the **⋯** menu of the session row:

- **Stop *name*…** asks you to type the session name, then stops the herdr server and removes the container and its proxy. Your project files and
  the session's saved layout stay. At stop the app also runs the git check (below); it waits up to 30 seconds for the container to be really gone.
- **Start *name*** creates a **new** container for the same session directory, so herdr restores your workspaces. A container session always starts as
  a container, never on the host. A second Start while it runs answers that the session already exists.
- **Delete *name*…** (only for a stopped session; type the name) removes the session directory, the private agent home, the token file and the proxy
  files. Your **project directory is not touched**.

After a reboot every container session is stopped; click **Start**.

### Session names

A container session's sockets live in a path that must fit the 107 characters a unix socket allows. The longest one is
`herdr-client.sock`, so the rule is:

`length of your data directory + 45 + length of the session name  <=  107`

The data directory is `~/.local/share/herdr-webui` written out in full: 35 characters when your home directory path is 10 characters long, 37 when it is 12. That allows names up
to **27** characters (35), or **25** (37). A longer name is refused with *"This session name is too long for a container session."* before anything
is created. Session names may contain letters (also uppercase), digits, `.`, `_` and `-`, and must start with a letter or a digit.

### If the app refuses

A refused create or start shows one fixed sentence in the dialog:

| Message | What to do |
|---|---|
| This folder is not allowed for container sessions. | the folder is outside `roots`, or one of the [forbidden folders](#which-folders-are-allowed); for a team also: `teamSetupDir` is unset, untrusted or not the exact deployed copy |
| The project's .git/config changed since the last container run: review it, then remove and recreate the container session. | see [the git guard](#what-the-git-guard-does) |
| The container session limit is reached. Delete one first. | `containers.maxSessions` (default 2) counts all container sessions, **stopped ones too**, so only deleting one frees a place (or raise `maxSessions`); team containers have their own cap `containers.maxTeamSessions` (default 1) |
| The container mode file is unreadable. Check the server log. | see [the escape hatch](#the-escape-hatch) |
| This session name is too long for a container session. | a shorter name |
| The container image is missing or too old for this feature. Rebuild it on the server. | for a team: run `deploy/containers/build.sh` and `deploy/containers/bridge.sh` again ([setup](Container-sessions-setup.md#teams-in-a-container-optional)) |
| Podman (or its OCI runtime) is missing or too old on the server. | for a team: runc must be 1.2.8 / 1.3.3 / 1.4.x or newer (crun is refused) |
| The name or directory was refused. | a **host** session cannot be created in a folder that overlaps a container session's folder; use another folder or delete the container session |
| The network proxy is not ready. | wait a moment and try again; see [Troubleshooting](Troubleshooting.md#container-sessions) |
| A session with this name already exists, or the server could not start (see the journal). | the name is in use, or a start failed: read the journal |

### Which folders are allowed

The folder must be a real directory **inside one of `roots`**, after every link is resolved. It is refused when it equals, contains or lies inside:

- your **home directory itself**, or any **dot-directory directly under it** (`~/.config`, `~/.ssh`, `~/.gnupg`, `~/.local`, `~/.pi`, `~/.cache` ...);
- the herdr config directory, the web UI's data directory, the **checkout the service runs from**, the team setup directory, any directory of
  `sessionPath` and the directories of the credentials above;
- **another container session's project** (in either direction: no nesting).

A `.git` **file** (a worktree or submodule pointer) and a `.git/modules` directory (submodules) are refused in version 1. A root may not equal or
contain your home directory (a root *inside* your home, like `/home/<user>/projects`, is fine).

### What the git guard does

The project is writable from the container, so an agent can also edit `.git`. A planted hook or a setting like `core.fsmonitor` would run **on your
host** the next time *you* run git there. The guard works like this:

- `.git/hooks` and `.git/config` are mounted **read-only**. That only stops the casual case, so the app does not trust it alone.
- At **every start and every stop** the app scans `.git`: it must be a real directory, `hooks/` may hold only `*.sample` files, and the config may not
  contain keys that run code or redirect git (hook paths, `core.fsmonitor`, `core.sshCommand`, editors and pagers, `!`-aliases, filters, credential
  helpers, `url.*.insteadOf`, includes, custom diff and merge drivers and similar). A project that legitimately has such a hook or key is refused in
  version 1.
- At the first start it records a **hash of `.git/config`** and the **identity of the `.git` directory**. Later it compares them.

**git tamper.** The hash or the identity changed (or the scan found something). The next start is refused with the sentence in the table above, the
audit log gets a line and **Settings > System health** lists the session under *Container projects to review* with the sentence *"Container session flagged a .git change: review the project before the next start"* (and the verdict says Not ready). Before you
touch the project on the host: look at it. `ls .git/hooks` (anything that is not `*.sample`), `git config --local --list`, `ls -a` for a stray
`.git.old`, then `git remote -v`. Remove the session and create a new one only when you are satisfied.

**git unverified.** At stop the app waits up to 30 seconds for the container to be gone before it scans. If it is still alive then (a hostile process
that ignores the stop), the scan could not run. The session is marked **unverified**, **Settings > System health** lists it with the sentence *"Container session stopped without the .git
review completing: review the project before the next start"*, and the mark survives a restart of the service. The scan then runs **first** at the next
start (with the container down): clean clears the mark, anything else becomes a tamper. Treat an unverified project like a tampered one until it
clears: do not run host tools in it.

If the project had **no** `.git` when the session started (the agent runs `git init` or `git clone` in an empty folder), the new `.git` is checked
against a strict allowlist instead: remote URLs only `https://`, `ssh://` or `user@host:path` (no `ext::`, `file:` or local paths), branch and fetch
settings and a few core flags.

## Good to know

### The escape hatch

If the mode file (`~/.local/share/herdr-webui/session-backends.json`, which says which sessions are container sessions) is corrupt, the app refuses
to start container sessions, and stopping a *running* one through the UI fails safe (it does nothing on the host). **Prefer to fix the file.** It also
holds the git baselines and the git marks of every container session, so removing it loses them. If you must remove it: first stop every container
session by hand (below), treat every project they used as flagged (review it as in [git tamper](#what-the-git-guard-does)), then remove the file and
clean up the forgotten sessions with `podman ps -a` and `systemctl --user list-units 'herdr-webui-*'`. A running container can always be stopped by hand:

```bash
systemctl --user list-units 'herdr-webui-*'                    # find the unit
systemctl --user stop herdr-webui-<name>-<hex>.service         # the container unit, exact name
```

The container unit is `herdr-webui-<name>-<8 hex>.service` (the 8 hex characters are random for each start). Its proxy unit
`herdr-webui-<name>-<8 hex>-net.service` has a **different** 8-hex suffix (derived from the session, the same for every start) and follows the container down by itself.

### Seeing what is there

- `podman ps` lists one container `herdr-webui-<name>-<8 hex>` per running container session.
- The proxy's refusals are in the journal of its unit: [network and security](Container-sessions-network-and-security.md#the-proxy-and-its-journal).
- Anything the agent did stays in your project. Review its changes before you run anything from it on the host.

## See also

- [Container sessions](Container-sessions.md)
- [Container sessions: network and security](Container-sessions-network-and-security.md)
- [Diagnostics](Diagnostics.md) (the flagged projects)
- [Notifications and activity](Notifications-and-activity.md) (the activity log)
- [Troubleshooting](Troubleshooting.md#container-sessions)
