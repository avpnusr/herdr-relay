<p align="center"><img src="../logo.png" alt="The Herdr Relay logo: a dog with a terminal prompt for eyes" width="180"></p>

# herdr-relay

> Your [herdr](https://herdr.dev) sessions in a browser: live terminals, agent states, and a push alert on your phone when an agent needs you.

![The Team room, the home of a session, shown in the light theme on the left and the dark theme on the right: the header with New assignment, Decision inbox (1) and Focus; the request that needs you with its answer options, Answer in your own words, Already answered, the reply field and Make this an assignment; the Team summary; the Working now cards and the Team roster tiles with faces and states, between the sidebar and the Live collaboration panel](../screenshots/team-room-themes.png)

The app has one design, in light, dark and high contrast.

> **Naming:** the project is called **herdr-relay**; the app, its systemd unit, its directories (`~/.config/herdr-webui`, `~/.local/share/herdr-webui`) and its
> browser storage keys still carry the historical name **herdr-webui**. They are not renamed so existing installs keep working.

## What it is

herdr-relay is a web app (and installable phone app) for the herdr sessions of **one Linux host**. It is one small Node service for one user. It is built for working from machines that have no terminal, above all a phone.

The app opens on the [Home page](Home-page.md): every session, what needs you and the machine's health. A session opens on its [Team room](Team-room.md): a summary of how the team is doing, the request that needs you at the top, and a card per agent with its face, the logo of its model provider and its state (`working`, `blocked`, `done` or `idle`). Under **Terminals** you see every tab and every pane. You can read the live terminals, answer an agent with one tap, and get a push alert when the lead agent of a session needs you or has finished.

From the browser you can also give the team work ([New assignment](New-assignment.md)), follow it as a [mission](Missions.md), and read and approve what it hands in ([Deliverables](Deliverables.md)).

The top bar has the session switcher, a **Search** button (**Ctrl/Cmd+K** opens the command menu: pages, sessions, agents, assignments, reports, bookmarks, settings tabs and ideas) and the usage rings. The sidebar starts with **Home** and lists the sessions, the pages of the selected session, its team, and at its foot **Usage & budget**, **Settings**, **Diagnostics**, the connection state and the **Account** menu.

## The three promises

1. **It works from a phone.** Big buttons, a touch keyboard row, push alerts, and an app you add to the Home Screen. See [First login and the phone app](First-login-and-phone.md).
2. **It is safe by default.** The service listens on loopback only, asks for a login token, checks where every request comes from, and opens terminals read-only. Typing needs an explicit **Take control**. See [Security model](Security-model.md).
3. **Extras are opt-in.** Push alerts, usage meters, teams and container sessions do nothing until you switch them on. Without them the app works as before.

## Quick start

1. Get the code: `git clone <your clone URL> herdr-webui && cd herdr-webui`.
2. On a first start, run `deploy/setup.sh web`. It builds and starts the app, prints the address and a one-time setup code valid for 60 minutes. Open the address, enter the code and save the login token the page shows once. The eight steps check the machine, set up access, install pi and its add-ons, connect a provider or a local model, choose the default model and start your first team from **Pair**. Every step is in [Setup wizard](Setup-wizard.md#first-start-in-the-browser); the pi, provider and Pair details are in [Install pi and providers](Install-pi-and-providers.md).
3. Open the address the command printed (`http://127.0.0.1:8787` for a local start), sign in with the token and start on Home. Later, `deploy/setup.sh update` brings the install up to date and `deploy/setup.sh status` shows what is installed.
4. For a phone: put HTTPS in front of the service, open the address on the phone and add the app to the Home Screen.
5. Optional: in **Settings > Alerts** switch on the alerts.

Prefer the terminal wizard? `deploy/setup.sh` does the same checks and installs the same features without the browser steps; it does not install pi or the three pi packages. To do every step yourself (build, token, config, service), see "By hand" on [Install](Install.md). The full steps (systemd unit, HTTPS, updating) are there too.

## Where to find what

**Start here**

- [Install](Install.md): requirements, the wizard, doing it by hand, the service, HTTPS, updating.
- [Setup wizard](Setup-wizard.md): `deploy/setup.sh` install, update, status and adopt; every option, consent token and exit code.
- [Install pi and providers](Install-pi-and-providers.md): install pi and its add-ons, connect a provider or local model, choose the default model and start a team from **Pair**.
- [Provider compatibility](Provider-compatibility.md): the providers Relay knows by name, what each row says, and what has been tested with stand-ins rather than a real provider.
- [Local models and offline use](Local-models-and-offline.md): connect Ollama, LM Studio, vLLM or another OpenAI-compatible server, remove it again, and stop pi's own startup network calls.
- [First login and the phone app](First-login-and-phone.md): the token, the Home Screen app, phone tips.
- [FAQ](FAQ.md): short answers to the first questions.

**Everyday use**

- [Home page](Home-page.md): what opens when, all sessions, filters, Needs you, health and spend, stopped, disconnected and incompatible sessions, phone use, and what "cannot be checked" means.
- [Team room](Team-room.md): the home of a session: the team summary, the requests that need you (also the lead's questions with answer buttons, results ready for your review and the active missions), a card per agent with its face and state, live collaboration between the agents, and their conversations.
- [New assignment](New-assignment.md): hand work to the lead or directly to teammates from the browser: the brief, priority, an optional mission and reviewer, and your approval; edit, reassign, cancel, stop or assign again.
- [Missions](Missions.md): a larger goal with an objective and success criteria, the assignments that work towards it, progress, blockers, decisions, results and estimated cost.
- [Deliverables](Deliverables.md): the files agents hand in, a searchable library and a viewer for reports, pictures, code and diffs; ask a question, request changes, approve.
- [Sessions and the pane grid](Sessions-and-the-pane-grid.md): the session list, status dots, the terminals page with its grid and tabs, your own order, renaming a tab.
- [Terminals: reading, control and history](Terminals-fill-and-control.md): reading versus typing, Take control, fill mode, the History view.
- [Replying to agents](Replying-to-agents.md): the Reply box, the agent's last message, the `r` shortcut, quick replies, attaching a picture.
- [New sessions and teams](New-sessions-and-teams.md): start, stop and delete a session, start a team.
- [Ideas](Ideas.md): a shared list of ideas and tasks for each session, written in the browser or by the agents.
- [Managing your team](Managing-your-team.md): add, edit, copy and remove the agents of a running team, templates, restart, and what survives a herdr restart.
- [Worker queue](Worker-queue.md): the `herdr-queue` command: the lead queues briefs per worker and the server feeds the next one when the worker has acknowledged the last; recorded assignments with titles, hand-ins, waits between agents and questions to you (`ask`) show in the browser; a queue screen shows the queue in the browser.

**Stay informed**

- [Usage and quota](Usage-and-quota.md): the Claude, Ollama, Radius and OpenAI meters, the **Usage & budget** page, the quota guard, usage alerts.
- [Diagnostics](Diagnostics.md): the System health tab - one verdict with reasons, the real machine numbers, a redacted provider summary to copy, and the four versions.
- [Notifications and activity](Notifications-and-activity.md): push alerts (also the two opt-in alerts for a question of the lead and a result that needs approval), snooze and quiet hours, the activity log and the icon badge.
- [Activity: highlights, timeline and missions](Work-timeline.md): three views over recorded work and pi session files: Highlights (briefing and expandable entries), Timeline (who worked when, handoffs and alerts on one chart) and By mission.
- [Spend limits](Spend-limits.md): a monthly budget per herdr session; at the limit its agents pause and you get a push alert, until you continue.

**Personalize**

- [Settings, palettes and backgrounds](Settings-palettes-and-backgrounds.md): the seven Settings tabs - Appearance (palette, text size, backgrounds, profile), Alerts, Quota, Replies, **Providers & models** (default model and provider setup), Integrations and System health - with the design in light, dark, high contrast or the device's choice.

**Container sessions**

- [Container sessions](Container-sessions.md) · [Setup](Container-sessions-setup.md) · [Daily use](Container-sessions-daily-use.md) · [Network and security](Container-sessions-network-and-security.md)

**Reference**

- [Backup and restore](Backup-and-restore.md): one encrypted file with the configuration, the login and the settings, to move the service to a new host.
- [Agent API](Agent-API.md): connect an AI assistant to submit work to a team, follow its requests and download released files, over REST, a local MCP adapter or a remote `/mcp` address.
- [Configuration reference](Configuration-reference.md) · [Security model](Security-model.md) · [Troubleshooting](Troubleshooting.md) · [Known limits and untested cases](Known-limits-and-untested-cases.md) · [Development and testing](Development-and-testing.md)

## Words used in this guide

### Session

One herdr server with all its spaces, tabs and panes. You start, stop and delete sessions in the sidebar.

### Space

A group of tabs inside a session. herdr calls it a **workspace**: the sidebar says "spaces" and the progress steps of a new session say "opening workspace". They are the same thing.

### Tab

A page of a space. A tab shows one or more panes.

### Team room

The page a session opens on: the team summary, the request that needs you and a card per agent. The terminals are one tap away under **Terminals**.

### Pane

One terminal. If an agent runs in it, the pane has an agent state.

### Agent, lead and worker

An **agent** is a program such as pi or Claude Code that does work in a pane. In a session the **lead** is the agent you talk to (its herdr name is empty or `lead`); the **workers** are the other agents of a team. Agent alerts are only about the lead.

### Agent states

`working` (busy), `blocked` (waits for an approval in the terminal), `done` (finished, waits for you) and `idle` (waits at its own input line).

### Read-only and control

A pane opens **read-only**: you watch, nothing you type reaches it. **Take control** gives your browser the **control lease**, the one right to type; only one browser holds it at a time. **Release** gives it back.

### Fill mode

On every device the real pane is resized to the size of its cell or view, so the terminal fits the screen: desktop, phone, tablet, narrow window and zoom. The device in use sets the size; an idle device gives way, and a pane where you pressed Take control is left alone. It is the default; `?fill=off` turns it off.

### Journal

The service log, read with `journalctl --user -u herdr-webui`. It also holds one audit line for each sensitive action, and never terminal text.

### Container session

A session that runs inside a rootless Podman container with no network of its own. It is opt-in.

## Good to know

- herdr-webui does **not** protect you from a process that already runs as your user: such a process can drive herdr directly. The web UI is a remote shell as your user, so treat the login token like a password.
- Not built yet: layout actions (splitting and moving panes) and worktrees.
- You need herdr **0.9.5** installed on the same host. The app reads and drives herdr; it does not replace it.

## See also

- [Install](Install.md)
- [Setup wizard](Setup-wizard.md)
- [First login and the phone app](First-login-and-phone.md)
- [FAQ](FAQ.md)
