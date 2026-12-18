# herdr-relay

> Your [herdr](https://herdr.dev) sessions in a browser: live terminals, agent states, and a push alert on your phone when the lead agent needs you.

![The pane grid: four panes of one tab, each with its agent state](docs/screenshots/grid-desktop.png)

herdr-relay is a web app (and installable phone app) for the herdr sessions of **one Linux host**. It is one small Node service for one user, built for working from machines that have no terminal, above all a phone. You see every session, tab and pane with the state of the agent in it, read the live terminals, answer an agent with one tap, and get a push alert when it needs you.

| On the phone | Settings: the alerts tab |
|---|---|
| ![A single pane on a phone: a one-line status bar with the connection dot, the two usage meters below it, and the pane header lowered to its buttons](docs/screenshots/phone-terminal.png) | ![The settings panel on a phone with the four tabs Look, Alerts, Quota and Replies: the Alerts tab is open, with the alerts switch, the snooze buttons, the wait before alerting chips and the quiet hours row](docs/screenshots/phone-settings.png) |

> **Naming:** the project is called **herdr-relay**; the app, its systemd unit, its directories (`~/.config/herdr-webui`, `~/.local/share/herdr-webui`) and its
> browser storage keys still carry the historical name **herdr-webui**. They are not renamed so existing installs keep working.

## What you get

- **Sessions and the whole tree:** list, start, stop and delete sessions; every space, tab and pane with its agent state. [Sessions and the pane grid](docs/wiki/Sessions-and-the-pane-grid.md)
- **Live terminals:** read-only by default, an explicit **Take control** to type, and panes that fill their cell at its real size. A read-only **History** view with a conversation for pi agents and search. [Terminals](docs/wiki/Terminals-fill-and-control.md)
- **Reply box:** answer a waiting agent without a terminal; quick-reply chips; attach a picture. [Replying to agents](docs/wiki/Replying-to-agents.md)
- **Teams:** pick a preset (Small, Medium, Full), change roles and models per role, and the app starts a lead plus the workers. [New sessions and teams](docs/wiki/New-sessions-and-teams.md)
- **A phone app:** add it to the Home Screen and get push alerts when the lead agent finishes or is blocked, with snooze and quiet hours. A tap on an alert opens that agent's pane and its Reply box. [Notifications and activity](docs/wiki/Notifications-and-activity.md)
- **Usage meters:** your Claude (5-hour and 7-day), Ollama and Radius limits with a pace tick, a quota guard that makes agents wait for a reset, or move to the same model on Radius when a provider is used up, and usage alerts. [Usage and quota](docs/wiki/Usage-and-quota.md)
- **Today by session:** in Settings > Quota, each herdr session's share of today's estimated pi spend, read from pi's own session files. [Usage and quota](docs/wiki/Usage-and-quota.md)
- **Work timeline:** one chart of the day (or 7 or 30 days): a row per agent, grouped by team, bars for the time they worked, lines for the handoffs between them and a marker when the lead needed you. Read from pi's own session files. [Work timeline](docs/wiki/Work-timeline.md)
- **Spend limits:** a monthly budget per herdr session in Settings > Quota; at 80 % you get a push alert, at 100 % the session's agents pause (new turns wait) until you raise the limit or tap Continue. [Spend limits](docs/wiki/Spend-limits.md)
- **Diagnostics:** one verdict line (Ready / Busy / Not ready / Unknown) with reasons, the real disk, load and memory numbers, the four version ids compared, and a warning when a container project's `.git` was flagged, in Settings. [Diagnostics](docs/wiki/Diagnostics.md)
- **Ideas:** a shared list of ideas, tasks and wishes per session. [Ideas](docs/wiki/Ideas.md)
- **Worker queue:** the lead queues briefs for each worker; the server feeds the next one when the worker has acknowledged the last, and tells the lead when a worker is free or stuck; a read-only queue page shows what is running and waiting. [Worker queue](docs/wiki/Worker-queue.md)
- **Your look:** three color palettes, your own order of the sessions, text size per device, pictures behind the terminals. [Settings, palettes and backgrounds](docs/wiki/Settings-palettes-and-backgrounds.md)
- **Container sessions (opt-in):** a session can run in a rootless Podman container that sees only its mounts and reaches only an allowlist; a whole team (lead plus workers) can run in one container too. [Container sessions](docs/wiki/Container-sessions.md)
- **Backup and restore:** one encrypted file with the configuration, the login and the settings, to move the service to a new host quickly. [Backup and restore](docs/wiki/Backup-and-restore.md)
- **A quiet header:** one bright button per pane (Reply, only while the agent waits), everything you read once (directory, size, Zoom) in a **⋯** menu. [Sessions and the pane grid](docs/wiki/Sessions-and-the-pane-grid.md)
- **Safe by default:** loopback bind, a login token, Host and Origin checks, read-only terminals enforced on the server. [Security model](docs/wiki/Security-model.md)

## Quick start

**With the setup wizard (recommended):** it checks your machine, asks what you want, prints one plan, installs it and shows your login token once. It runs from a fresh clone.

```bash
git clone <your clone URL> herdr-webui && cd herdr-webui
deploy/setup.sh              # install; later: deploy/setup.sh update  and  deploy/setup.sh status
```

Every option, consent token and exit code: [Setup wizard](docs/wiki/Setup-wizard.md). The wizard installs no proxy and has no uninstaller.

**With an AI agent:** if Claude Code, pi or another agent is already running, tell it: *"Read https://raw.githubusercontent.com/avpnusr/herdr-relay/v0.1.5/INSTALL-WITH-AN-AGENT.md and install herdr-webui for me. Repository: https://github.com/avpnusr/herdr-relay.git, tag v0.1.5, commit 06dbc326b897cc731b6f00641b62f8ee87fea79b."* It then drives the same wizard, asks you for every choice and for a clear yes to every risk, and never sees your login token. [INSTALL-WITH-AN-AGENT.md](INSTALL-WITH-AN-AGENT.md)

**By hand** (the same steps, one at a time):

1. **Get it and build it:**

   ```bash
   git clone https://github.com/avpnusr/herdr-relay && cd herdr-relay
   npm ci --ignore-scripts && npm run build   # installs the packages, builds the client into dist/web
   ```

2. **Create your login token** (printed once: put it into a password manager):

   ```bash
   node src/server/main.ts init
   ```

3. **Try it locally:** the service needs a config file, and `cookieSecure: false` allows plain `http://` for a first look only.

   ```bash
   mkdir -p ~/.config/herdr-webui
   echo '{ "cookieSecure": false }' > ~/.config/herdr-webui/config.json
   node src/server/main.ts      # open http://127.0.0.1:8787 and sign in with the token. Stop it with Ctrl-C.
   ```

4. **Run it as a service:**

   ```bash
   deploy/install.sh                           # writes the systemd user unit; starts nothing
   systemctl --user enable --now herdr-webui
   loginctl enable-linger $USER                # otherwise the service stops when you log out
   journalctl --user -u herdr-webui -f         # the log and the audit trail
   ```

5. **Use it from a phone:** put an HTTPS reverse proxy in front of the service, add its address to `allowedOrigins`, open it on the phone, sign in and add the app to the Home Screen. The walk-through (Caddy, nginx, firewall, Tailscale) is in [Install](docs/wiki/Install.md); the phone side is in [First login and the phone app](docs/wiki/First-login-and-phone.md).

## Documentation

The full user guide lives in [`docs/wiki/`](docs/wiki/Home.md) (also published as the repository wiki).

**Start here:** [Home](docs/wiki/Home.md) · [Install](docs/wiki/Install.md) · [Setup wizard](docs/wiki/Setup-wizard.md) · [First login and the phone app](docs/wiki/First-login-and-phone.md) · [FAQ](docs/wiki/FAQ.md)

**Everyday use:** [Sessions and the pane grid](docs/wiki/Sessions-and-the-pane-grid.md) · [Terminals: reading, control and history](docs/wiki/Terminals-fill-and-control.md) · [Replying to agents](docs/wiki/Replying-to-agents.md) · [New sessions and teams](docs/wiki/New-sessions-and-teams.md) · [Ideas](docs/wiki/Ideas.md) · [Worker queue](docs/wiki/Worker-queue.md)

**Stay informed:** [Usage and quota](docs/wiki/Usage-and-quota.md) · [Work timeline](docs/wiki/Work-timeline.md) · [Spend limits](docs/wiki/Spend-limits.md) · [Diagnostics](docs/wiki/Diagnostics.md) · [Notifications and activity](docs/wiki/Notifications-and-activity.md)

**Personalize:** [Settings, palettes and backgrounds](docs/wiki/Settings-palettes-and-backgrounds.md)

**Container sessions:** [Overview](docs/wiki/Container-sessions.md) · [Setup](docs/wiki/Container-sessions-setup.md) · [Daily use](docs/wiki/Container-sessions-daily-use.md) · [Network and security](docs/wiki/Container-sessions-network-and-security.md)

**Reference:** [Backup and restore](docs/wiki/Backup-and-restore.md) · [Configuration reference](docs/wiki/Configuration-reference.md) · [Security model](docs/wiki/Security-model.md) · [Troubleshooting](docs/wiki/Troubleshooting.md) · [Known limits and untested cases](docs/wiki/Known-limits-and-untested-cases.md) · [Development and testing](docs/wiki/Development-and-testing.md)

**Developers:** [container sessions architecture](docs/container-sessions-architecture.md) · [team-setup/](team-setup/README.md) (the team start scripts, bundled) · [deploy/README.md](deploy/README.md) (install, systemd, HTTPS, residual risks) · [docs/e2e.md](docs/e2e.md) (browser tests) · [docs/spike-m0.md](docs/spike-m0.md) (herdr behaviour we rely on, verified against 0.9.5) · [docs/superpowers/specs/](docs/superpowers/specs/) (design specs).

Development: `npm test` runs the unit tests, `npm run e2e` the browser suite against a real herdr, `npm run dev` the Vite dev server.

## Security in one paragraph

A web terminal is a remote shell as your user. The service binds to loopback, requires a login token, checks Host and Origin on every request and WebSocket upgrade, opens terminals read-only and enforces that on the server (a per-pane controller lease), treats everything a pane prints as hostile, and writes an audit line per sensitive action to the journal. It does **not** defend against a process already running as your user: such a process can drive herdr directly. Details: [Security model](docs/wiki/Security-model.md).

## Requirements

- Linux with a systemd **user** instance and cgroup v2.
- [Node.js](https://nodejs.org) **22.18 or newer** (it runs the `.ts` files directly) and npm.
- [herdr](https://herdr.dev) **0.9.5** (protocol 22), usually `~/.local/bin/herdr`.
- A modern browser; iOS 16.4+ or Android Chrome for push.
- Optional: HTTPS in front of the service (needed for a phone), Podman 5 for container sessions, the bundled `team-setup/` scripts (deployed with `scripts/deploy-team-setup.sh`) for teams, an Ollama key file for the Ollama meter, a Radius key file for the Radius meter and the provider failover.

Runtime packages are only `ws`, `@xterm/xterm` and `web-push`. Details: [Install](docs/wiki/Install.md).

## Scope

herdr-relay drives the sessions, tabs and panes that herdr already has. It does not yet do layout actions (splitting and moving panes) or worktrees. It is for one user on one host, not a multi-user service.
