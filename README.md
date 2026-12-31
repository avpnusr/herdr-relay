<p align="center"><img src="docs/logo.png" alt="The Herdr Relay logo: a dog with a terminal prompt for eyes" width="180"></p>

# herdr-relay

> Your [herdr](https://herdr.dev) sessions in a browser: live terminals, agent states, and a push alert on your phone when the lead agent needs you.

![The Team room, the home of a session, shown in the light theme on the left and the dark theme on the right: the Decision inbox (1) link in the header, the request that needs you with its answer options, Answer in your own words, Already answered, the reply field and Make this an assignment, the team summary and a card per agent, with the four usage rings in the top bar](docs/screenshots/team-room-themes.png)

Every agent has a face that shows its state: idle, working, needs you, finished, or paused.

![Animation of three team members, Milo, Kit and Ada, each in five states. Idle: breathes and blinks. Working: looks around with running dots and a blue light. Needs you or waits: tilts to the side with an amber light. Finished: bounces once, smiles, green light. Paused or unknown: holds still](docs/screenshots/avatar-states.webp)

herdr-relay is a web app (and installable phone app) for the herdr sessions of **one Linux host**. It is one small Node service for one user, built for working from machines that have no terminal, above all a phone. The app opens on Home, with every session, what needs you and the health of the host. You open a session on its Team room, see every agent with its state, read the live terminals, answer an agent with one tap, give the team new work and read what it hands in, and get a push alert when it needs you.

| On the phone | Settings: the alerts tab |
|---|---|
| ![A single pane on a phone: the session switcher, search and a usage ring on top, the Team room link and Spaces, the tabs, and the pane with its Take control, History, Reply and more buttons](docs/screenshots/phone-terminal.png) | ![The settings panel on a phone with the seven tabs Appearance, Alerts, Quota, Replies, Providers & models, Integrations and System health: the Alerts tab is open, with the alerts switch, the snooze buttons, the wait before alerting chips and the quiet hours row](docs/screenshots/phone-settings.png) |

| A mission: its assignments and their state | What an agent handed in |
|---|---|
| ![The mission page of Guest checkout: the header with Needs attention, Message Milo and the actions button; the briefing from Milo · Mission lead with the newest result and that one result is ready and one assignment is queued; Assignments 3 of 5 complete with rows for Define the guest flow, Allow orders without a login, Build the payment form, Test desktop checkout (Ready for your review) and Verify guest checkout on mobile with a declined card retry (Queued, Waiting: the agent is busy); New assignment and Review results; and the Objective with its success criteria](docs/screenshots/mission-page.png) | ![The Deliverables viewer for Test desktop checkout: Pip · Tester, Guest checkout, the time, Ready for your review and the expand button; the Report, Screenshot and Code tabs with Report selected; the file desktop-report.md; the report heading Guests can now pay without an account, its paragraph and three bullets; Copy and Download; the Evidence section with Requested, Delivered and Independent review; and the buttons Mission, Assignment, Ask a question, Request changes and Approve](docs/screenshots/deliverable-viewer.png) |

| Your own assistant asks, you decide | What each assistant may do |
|---|---|
| ![A request from a connected assistant on a phone: Check the guest checkout, Waiting for your approval, the note that it runs with your user's rights on this computer, who it is from, the session, the assistant's rights and limits, when its access ends, when the request arrived and expires, and the start of the request text](docs/screenshots/phone-request-approval.png) | ![Settings, Integrations on a phone: under Waiting for you the request Check the guest checkout from docs for the session shop; below it the assistant docs, marked Active, with its expiry and last use, its request counts, its access to the session shop with the rights in words, and the buttons Add access, Remove access, Raise limits, Extend, New token and Revoke](docs/screenshots/phone-integrations.png) |

The app has one design (the Team look) in light, dark and high contrast.

> **Naming:** the project is called **herdr-relay**; the app, its systemd unit, its directories (`~/.config/herdr-webui`, `~/.local/share/herdr-webui`) and its
> browser storage keys still carry the historical name **herdr-webui**. They are not renamed so existing installs keep working.

## What you get

- **Set it up in the browser:** on a new machine one command prints a one-time code, and eight guided steps check the machine, set up access, install pi and its add-ons, connect one provider or a local model and start your first team. [Setup wizard](docs/wiki/Setup-wizard.md#first-start-in-the-browser)
- **Home:** the starting page on every device: all sessions, what needs you, the host's health, spend and limits, with one tap into a session. [Home page](docs/wiki/Home-page.md)
- **Providers and models:** every provider with its login, listed models, billing and destination; **Test reply** and **Test tools**; browser key entry for OpenAI, Anthropic and OpenRouter; local and custom OpenAI-compatible servers; and one default model for new sessions. [Install pi and providers](docs/wiki/Install-pi-and-providers.md)
- **Sessions and the whole tree:** list, start, stop and delete sessions; every space, tab and pane with its agent state; the terminals under **Terminals**. [Sessions and the pane grid](docs/wiki/Sessions-and-the-pane-grid.md)
- **Live terminals:** read-only by default, an explicit **Take control** to type, and panes that size themselves to the device in use, phone included. A read-only **History** view with a conversation for pi agents and search. [Terminals](docs/wiki/Terminals-fill-and-control.md)
- **Reply box:** answer a waiting agent without a terminal; see the end of the agent's last message above the chips; quick-reply chips; attach a picture. [Replying to agents](docs/wiki/Replying-to-agents.md)
- **Give work from the browser:** describe what the team should accomplish and let the lead coordinate, or pick teammates; set the priority, start now or when they are free, ask for your approval or an independent review, and edit, reassign, cancel or stop it later. [New assignment](docs/wiki/New-assignment.md)
- **Missions:** a larger goal with its assignments, progress, blockers, open questions and a briefing written from the team's records. [Missions](docs/wiki/Missions.md)
- **Deliverables:** the files agents hand in, in one searchable library with a viewer for reports, code, changes and pictures; approve the version you read or send it back with feedback. [Deliverables](docs/wiki/Deliverables.md)
- **Hand work over from your own assistant (opt-in, off by default):** another assistant or script gets its own token for the sessions you name, submits a request and follows it; nothing runs before you approve it on your phone, and it only receives the files you release. REST, an MCP adapter, and a remote `/mcp` address with sign-in. [Agent API](docs/wiki/Agent-API.md)
- **Teams:** pick a preset (Pair, Small, Medium, Full), change roles and models per role, and the app starts a lead plus the workers. Each pi agent reports the model it is set to, before its first reply. [New sessions and teams](docs/wiki/New-sessions-and-teams.md)
- **Change a running team:** add, edit, duplicate and remove members from the sidebar, give each one a name, a face, a model and its own role instructions, and keep your own specialists as templates. [Managing your team](docs/wiki/Managing-your-team.md)
- **A phone app:** add it to the Home Screen and get push alerts when the lead agent finishes or is blocked, with snooze and quiet hours. A tap on an alert opens the Team room with that agent's reply field. [Notifications and activity](docs/wiki/Notifications-and-activity.md)
- **Usage meters:** your Claude (5-hour and 7-day), Ollama, Radius and OpenAI subscription limits as rings in the top bar, each with its provider's mark, a popover with pace ticks and reset times, and a page **Usage & budget** with the full picture; a quota guard that makes agents wait for a reset, or move to the same model on Radius when a provider is used up, and usage alerts. [Usage and quota](docs/wiki/Usage-and-quota.md)
- **Today by session:** on the Usage & budget page, each herdr session's share of today's estimated pi spend, read from pi's own session files. [Usage and quota](docs/wiki/Usage-and-quota.md)
- **Activity:** **Highlights** with the newest results and what needs you, **By mission**, and the **Timeline** chart of the day (or 7 or 30 days): a row per agent, bars for the time they worked, lines for the handoffs and a marker when the lead needed you. Read from the session's work records and pi's session files. [Activity](docs/wiki/Work-timeline.md)
- **Spend limits:** a monthly budget per herdr session on the Usage & budget page; at 80 % you get a push alert, at 100 % the session's agents pause (new turns wait) until you raise the limit or tap Continue. [Spend limits](docs/wiki/Spend-limits.md)
- **Diagnostics:** one verdict line (Ready / Busy / Not ready / Unknown) with reasons, the real disk, load and memory numbers, the four version ids compared, a warning when a container project's `.git` was flagged, and a redacted summary to share, in Settings. [Diagnostics](docs/wiki/Diagnostics.md)
- **Ideas:** a shared list of ideas, tasks and wishes per session. [Ideas](docs/wiki/Ideas.md)
- **Worker queue:** the lead queues briefs for each worker and records every assignment with a title; the server feeds the next one when the worker has acknowledged the last, and tells the lead when a worker is free or stuck; the queue screen in the Team room shows what is running, waiting and done, with the result of a review. [Worker queue](docs/wiki/Worker-queue.md)
- **Team room (the home of a session):** a card per agent with a moving face for its state, its provider's logo, its status and, while it works, its **Current task**; the requests that need you at the top with quick replies and a reply field (an agent can also ask you a question with options through `herdr-queue ask`); a drawer per agent; a **Message** button for any agent; handoffs between agents; **New assignment** and the active missions; and the lines agents exchange (a message feed, and each agent's own thread above the reply box; messages shown with their markdown formatted). [Team room](docs/wiki/Team-room.md)
- **Your look:** one design in four palettes (Auto follows the device, Light, Dark, High contrast; the terminals stay dark), your own order of the sessions, text size per device, pictures behind the terminals. [Settings, palettes and backgrounds](docs/wiki/Settings-palettes-and-backgrounds.md)
- **Container sessions (opt-in):** a session can run in a rootless Podman container that sees only its mounts and reaches only an allowlist; a whole team (lead plus workers) can run in one container too. [Container sessions](docs/wiki/Container-sessions.md)
- **Backup and restore:** one encrypted file with the configuration, the login, the settings and the work records (not the handed-in files), to move the service to a new host quickly. Pi's own files, provider connections and test results are not in it. [Backup and restore](docs/wiki/Backup-and-restore.md)
- **A quiet pane header:** one bright button per pane (Reply, only while the agent waits), everything you read once (directory, size, Zoom) in a **⋯** menu. [Sessions and the pane grid](docs/wiki/Sessions-and-the-pane-grid.md)
- **Find anything fast:** the command menu (Ctrl or Cmd + K) jumps to a page, a session, an agent, an assignment, a report, a setting or an idea.
- **Safe by default:** loopback bind, a login token, Host and Origin checks, read-only terminals enforced on the server. [Security model](docs/wiki/Security-model.md)

## Quick start

**In the browser (recommended):** you need Linux with systemd, Node.js 22.18 or newer and npm; the pages check the rest, and can install pi and its add-ons.

```bash
git clone <your clone URL> herdr-webui && cd herdr-webui
deploy/setup.sh web          # prints the address and a one-time setup code
```

Open the address, enter the code, save the login token and follow the eight steps. Step 1 offers your existing pi setup, connecting a provider (subscription or API key), a local model, or only monitoring your sessions; a first team can be as small as a **Pair** (lead and reviewer) on one model. Installing features changes nothing before you press **Apply**; connecting a provider, saving a key, tests and the model choice are each confirmed and saved at once. On a remote server the printed `ssh -L` command gets you to the page. The browser setup has not yet been tried on a real clean machine.

[Install pi and providers](docs/wiki/Install-pi-and-providers.md) · [Provider compatibility](docs/wiki/Provider-compatibility.md) · [Local models and offline use](docs/wiki/Local-models-and-offline.md)

 [First start in the browser](docs/wiki/Setup-wizard.md#first-start-in-the-browser)

**In the terminal:** the same install as questions and one plan; it runs from a fresh clone and does not install pi or its three add-ons.

```bash
deploy/setup.sh              # install; later: deploy/setup.sh update  and  deploy/setup.sh status
```

Every option, consent token and exit code: [Setup wizard](docs/wiki/Setup-wizard.md). The project installs no proxy and has no uninstaller.

**With an AI agent:** if Claude Code, pi or another agent is already running, tell it: *"Read https://raw.githubusercontent.com/avpnusr/herdr-relay/v0.7.0/INSTALL-WITH-AN-AGENT.md and install herdr-webui for me. Repository: https://github.com/avpnusr/herdr-relay.git, tag v0.7.0, commit 4a10e9ee5e8b466676befd9d93957d43d5e38bc9."* It then drives the same wizard, asks you for every choice and for a clear yes to every risk, and never sees your login token. [INSTALL-WITH-AN-AGENT.md](INSTALL-WITH-AN-AGENT.md)

**By hand** (the same steps, one at a time):

1. **Get it and build it:**

   ```bash
    git clone https://github.com/avpnusr/herdr-relay && cd herdr-relay
    npm ci --ignore-scripts                    # installs the packages
    deploy/setup.sh deploy --no-restart        # builds HEAD into its own release folder under ~/.local/share/herdr-webui/app/
   ```

2. **Create your login token** (printed once: put it into a password manager):

   ```bash
   node src/server/main.ts init
   ```

3. **Try it locally:** the service needs a config file, and `cookieSecure: false` allows plain `http://` for a first look only.

   ```bash
   mkdir -p ~/.config/herdr-webui
   echo '{ "cookieSecure": false }' > ~/.config/herdr-webui/config.json
   node ~/.local/share/herdr-webui/app/current/src/server/main.ts   # open http://127.0.0.1:8787 and sign in with the token. Stop it with Ctrl-C.
   ```

4. **Run it as a service:**

   ```bash
   deploy/install.sh                           # writes the systemd user unit; starts nothing
   systemctl --user enable --now herdr-webui
   loginctl enable-linger $USER                # otherwise the service stops when you log out
   journalctl --user -u herdr-webui -f         # the log and the audit trail
   ```

   The service runs a fixed copy of one commit, so editing or pulling the checkout changes nothing until you deploy. Update with `git pull && npm ci --ignore-scripts && deploy/setup.sh deploy`; `deploy/setup.sh back` returns to the previous release.

5. **Use it from a phone:** put an HTTPS reverse proxy in front of the service, add its address to `allowedOrigins`, open it on the phone, sign in and add the app to the Home Screen. The walk-through (Caddy, nginx, firewall, Tailscale) is in [Install](docs/wiki/Install.md); the phone side is in [First login and the phone app](docs/wiki/First-login-and-phone.md).

## Documentation

The full user guide lives in [`docs/wiki/`](docs/wiki/Home.md) (also published as the repository wiki).

**Start here:** [Home](docs/wiki/Home.md) · [Install](docs/wiki/Install.md) · [Setup wizard](docs/wiki/Setup-wizard.md) · [Install pi and providers](docs/wiki/Install-pi-and-providers.md) · [Provider compatibility](docs/wiki/Provider-compatibility.md) · [Local models and offline use](docs/wiki/Local-models-and-offline.md) · [First login and the phone app](docs/wiki/First-login-and-phone.md) · [FAQ](docs/wiki/FAQ.md)

**Everyday use:** [Home page](docs/wiki/Home-page.md) · [Sessions and the pane grid](docs/wiki/Sessions-and-the-pane-grid.md) · [Terminals: reading, control and history](docs/wiki/Terminals-fill-and-control.md) · [Replying to agents](docs/wiki/Replying-to-agents.md) · [New sessions and teams](docs/wiki/New-sessions-and-teams.md) · [Managing your team](docs/wiki/Managing-your-team.md) · [Ideas](docs/wiki/Ideas.md) · [Team room](docs/wiki/Team-room.md) · [New assignment](docs/wiki/New-assignment.md) · [Missions](docs/wiki/Missions.md) · [Deliverables](docs/wiki/Deliverables.md) · [Worker queue](docs/wiki/Worker-queue.md) · [Agent API](docs/wiki/Agent-API.md)

**Stay informed:** [Usage and quota](docs/wiki/Usage-and-quota.md) · [Activity](docs/wiki/Work-timeline.md) · [Spend limits](docs/wiki/Spend-limits.md) · [Diagnostics](docs/wiki/Diagnostics.md) · [Notifications and activity](docs/wiki/Notifications-and-activity.md)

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
- Optional: HTTPS in front of the service (needed for a phone), the `herdr-queue` command (`deploy/queue/install.sh`, or the wizard's `ideas` feature) for assignments and the worker queue, Podman 5 for container sessions, the bundled `team-setup/` scripts (deployed with `scripts/deploy-team-setup.sh`) for teams, an Ollama key file for the Ollama meter, a Radius key file for the Radius meter and the provider failover, a pi login for OpenAI (`openaiAuthFile`) for the OpenAI meter.

Runtime packages are only `ws`, `@xterm/xterm`, `@xterm/addon-search`, `web-push`, and for the agent API `@modelcontextprotocol/server` and `oidc-provider`. Details: [Install](docs/wiki/Install.md).

## Scope

herdr-relay drives the sessions, tabs and panes that herdr already has. It does not yet do layout actions (splitting and moving panes) or worktrees. It is for one user on one host, not a multi-user service.
