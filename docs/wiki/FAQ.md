# FAQ

> Short answers to the questions people ask first, with a link to the page that has the details.

## What it is

Each answer is two or three sentences. If you need more, follow the link under it.

## How to use it

Scan the questions, open the page behind the answer.

**Getting started**

**Do I need a terminal to use it?**
Only once, on the host, to build the app and create the login token. After that everything works from a browser, including a phone. See [Install](Install.md).

**Why does my phone need HTTPS?**
Installing the app on the Home Screen and push alerts do not work over plain `http://`. Put a reverse proxy with HTTPS in front of the service. See [First login and the phone app](First-login-and-phone.md).

**I lost the login token. What now?**
The token is shown once and cannot be shown again. Run `node src/server/main.ts rotate` on the host to create a new one, then restart the service; the old token works until then. See [Security model](Security-model.md).

**How long do I stay signed in?**
A browser login lives 24 hours. "Log out all browsers" in the sidebar ends all logins at once. See [First login and the phone app](First-login-and-phone.md).

**I lost my phone.**
Open the app on another device and use **Log out all browsers** in the sidebar: every login ends and the stored push subscriptions are deleted. Then run `node src/server/main.ts rotate` on the host and restart the service so the old token stops working. See [Security model](Security-model.md) and [First login and the phone app](First-login-and-phone.md).

**Everyday use**

**Why can't I type in a terminal?**
Panes open [read-only](Home.md#read-only-and-control) on purpose. Press **Take control** in the [pane](Home.md#pane) header to type, and **Release** when you are done. See [Terminals: reading, control and history](Terminals-fill-and-control.md).

**Can I answer an agent without taking control?**
Yes. **Reply** (or the key `r`) sends text to an agent that waits for you, and quick-reply chips send a saved text in one tap. See [Replying to agents](Replying-to-agents.md).

**Why is Reply disabled for an agent?**
Only an agent that is `idle` or `done` accepts a reply. A working or blocked agent, or a plain shell, is refused, and the dialog says why. See [Replying to agents](Replying-to-agents.md).

**Why do some panes say "No live stream (4 panes are live at most)"?**
A browser connection holds at most four live panes. Press **Go live** on a pane to swap it in. See [Sessions and the pane grid](Sessions-and-the-pane-grid.md).

**Why did the terminal size change when I opened the page?**
[Fill mode](Home.md#fill-mode) resizes the real pane to the size of its cell on a desktop. Use `?fill=off` in the address to keep the panes at their size. See [Terminals: reading, control and history](Terminals-fill-and-control.md).

**Moving to a new host**

**How do I move herdr-webui to a new host?**
Make an encrypted backup with `node src/server/main.ts backup backup.hwbak`, install the service on the new host without starting it, copy the file over and run `node src/server/main.ts restore backup.hwbak`. Log in to Claude again there, and stop the service on the old host. See [Backup and restore](Backup-and-restore.md#moving-to-a-new-host).

**Alerts and limits**

**I get no push alerts on my iPhone.**
You need iOS 16.4 or newer, HTTPS, and the app opened from the Home Screen icon (a Safari tab cannot receive pushes). Then turn on **Alerts** in Settings > Alerts and press **Send test notification**. See [Notifications and activity](Notifications-and-activity.md).

**Why do I only get an alert after a few minutes?**
The "Finished" alert waits until the whole team is quiet, by default 2 minutes. Change **Wait before alerting** in Settings, down to **Right away**. See [Notifications and activity](Notifications-and-activity.md).

**How do I stop alerts at night?**
Use **Snooze alerts** (1 h or until 07:00) or **Quiet hours** in Settings > Alerts. A muted alert is dropped, not saved for later, but the activity log still records it and the [Work timeline](Work-timeline.md) shows it as a marker. See [Notifications and activity](Notifications-and-activity.md).

**Why does the Claude meter show an old value or `0% · reset`?**
Claude has no polling interface; the meter updates when some pi [session](Home.md#session) gets a Claude reply. After the reset time of a window it shows `0% · reset` until the next reply brings a new reading. See [Usage and quota](Usage-and-quota.md).

**An agent seems stuck at "working" near my limit.**
It may be the quota guard: it waits until the quota window is back instead of failing. Switch the guard off in Settings to let it run now. See [Usage and quota](Usage-and-quota.md).

**Teams and containers**

**What does "Team" do?**
It starts a [lead agent](Home.md#agent-lead-and-worker) plus the workers you pick, after you pick a preset (Small, Medium or Full) and adjust roles and models. You confirm the number of agents first. See [New sessions and teams](New-sessions-and-teams.md).

**Can a team run in a container?**
Yes: tick **Run in a container** with a team picked. The lead and all workers share ONE container and its tokens, so they are one trust domain (a reviewer's verdict is not independent). It needs a rebuilt image and package tree. See [Container sessions: setup](Container-sessions-setup.md#teams-in-a-container-optional).

**There is no Team choice or no "Run in a container" box.**
Both are opt-in. The Team choice needs the `teamSetupDir` setting; the container box needs the container setup and shows a hint if a check fails. See [New sessions and teams](New-sessions-and-teams.md) and [Container sessions](Container-sessions.md).

**Is it safe to run agents here?**
The web app protects the way in (login, origin checks, read-only terminals) but not against a process that already runs as your user. For more isolation use [container sessions](Home.md#container-session), where agents see only what is mounted and reach only an allowlist of hosts. See [Security model](Security-model.md) and [Container sessions](Container-sessions.md).

## Good to know

- Most settings are shared by all your devices; text size and the background switch are per device. See [Settings, palettes and backgrounds](Settings-palettes-and-backgrounds.md).
- After an update, swipe the app away and open it once on each device.
- Something not listed here? Look at [Troubleshooting](Troubleshooting.md).

## See also

- [Home](Home.md)
- [Troubleshooting](Troubleshooting.md)
- [Security model](Security-model.md)
