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
The token is shown once and cannot be shown again. Run `node src/server/main.ts rotate` on the host to create a new one, then restart the service; the old token works until then, and the new token ends all saved browser logins on the restart. See [Security model](Security-model.md).

**How long do I stay signed in?**
A browser login lives 30 days and survives a restart of the service. **Log out all browsers** in the **Account** menu at the foot of the sidebar ends all logins at once; **Log out** ends this browser, and a new token (`rotate` + restart) ends all of them. See [First login and the phone app](First-login-and-phone.md).

**I lost my phone.**
Open the app on another device and use **Log out all browsers** in the **Account** menu at the foot of the sidebar: every login ends and the stored push subscriptions are deleted. Then run `node src/server/main.ts rotate` on the host and restart the service so the old token stops working. See [Security model](Security-model.md) and [First login and the phone app](First-login-and-phone.md).

**Everyday use**

**Why can't I type in a terminal?**
Panes open [read-only](Home.md#read-only-and-control) on purpose. Press **Take control** in the [pane](Home.md#pane) header to type, and **Release** when you are done. See [Terminals: reading, control and history](Terminals-fill-and-control.md).

**Can I answer an agent without taking control?**
Yes. In the [Team room](Team-room.md) the request card has a reply field and quick-reply chips; on the terminals page **Reply** (or the key `r`) does the same. Neither takes control. See [Replying to agents](Replying-to-agents.md).

**What is "Needs your answer"?**
The lead of a team asked you a question on purpose (`herdr-queue ask`). The request card shows it with one button per answer the lead offered, plus **Answer in your own words** and **Already answered**. A tap on an option sends an answer that names that question by its 8-character id, so only that question closes; the others stay. A plain message closes nothing, and the question otherwise lasts 72 hours. See [Worker queue](Worker-queue.md#ask-the-owner).

**Why is Reply disabled for an agent?**
An agent that is `idle` or `done` accepts a reply, and so does a working pi agent (pi reads the message after its current step). A blocked agent, a working agent of another kind and a plain shell are refused, and the dialog says why. See [Replying to agents](Replying-to-agents.md).

**Where are the terminals?**
A session opens on its [Team room](Team-room.md). Tap **Terminals** at the foot of the sidebar (on a phone: **More**, then **Terminals**), or **Open live terminal** in an agent's drawer. See [Sessions and the pane grid](Sessions-and-the-pane-grid.md).

**Can I write to an agent that is not waiting for me?**
Yes, with the **Message** button on its card in the Team room, if it is idle, finished or a working pi agent. See [Team room](Team-room.md).

**How do I get the dark look?**
Open **Settings > Appearance** and choose **Dark** under **Color palette**. The default, **Auto**, follows your device. The terminals are dark in every palette. See [Settings, palettes and backgrounds](Settings-palettes-and-backgrounds.md).

**Why do some panes say "No live stream (4 panes are live at most)"?**
A browser connection holds at most four live panes. Press **Go live** on a pane to swap it in. See [Sessions and the pane grid](Sessions-and-the-pane-grid.md).

**Why did the terminal size change when I opened the page?**
[Fill mode](Home.md#fill-mode) resizes the real pane to the size of its cell or view on every device, including phones, tablets and narrow windows. The device in use sets the size; an idle device gives way. A waiting device says "Fitted to your other device. Tap or click to fit it here." and takes the size again when the other device leaves or you use this one. Use `?fill=off` in the address to keep the panes at their size. See [Terminals: reading, control and history](Terminals-fill-and-control.md).

**Moving to a new host**

**How do I move herdr-webui to a new host?**
Make an encrypted backup with `node src/server/main.ts backup backup.hwbak`, install the service on the new host without starting it, copy the file over and run `node src/server/main.ts restore backup.hwbak`. Log in to Claude again there, and stop the service on the old host. See [Backup and restore](Backup-and-restore.md#moving-to-a-new-host).

**Alerts and limits**

**I get no push alerts on my iPhone.**
You need iOS 16.4 or newer, HTTPS, and the app opened from the Home Screen icon (a Safari tab cannot receive pushes). Then turn on **Alerts** in Settings > Alerts and press **Send test notification**. See [Notifications and activity](Notifications-and-activity.md).

**Why do I only get an alert after a few minutes?**
The "Finished" alert waits until the whole team is quiet, by default 2 minutes. Change **Wait before alerting** in Settings, down to **Right away**. See [Notifications and activity](Notifications-and-activity.md).

**How do I stop alerts at night?**
Use **Snooze alerts** (1 h or until 07:00) or **Quiet hours** in Settings > Alerts. A muted **Needs your input**, **Finished** or usage alert is dropped, not saved for later, but the activity log still records it and the [Work timeline](Work-timeline.md) shows it as a marker. The opt-in question and result alerts and the monthly limit alerts are held instead and sent once when snooze or quiet hours end, if they still apply. See [Notifications and activity](Notifications-and-activity.md).

**Why do I get no alert when the lead asks a question or a result is ready?**
Those two alerts are opt-in and off by default. Switch on **Alert when the lead asks a question** or **Alert when a result needs approval** in **Settings > Alerts**; push alerts must also be on for the device. See [Notifications and activity](Notifications-and-activity.md).

**Why does the Claude meter show an old value or `0% · reset`?**
Without the optional usage poll the meter updates only when some pi [session](Home.md#session) gets a Claude reply; with the poll it asks Anthropic's usage endpoint itself. After the reset time of a window it shows `0% · reset` until the next reading arrives. See [Usage and quota](Usage-and-quota.md).

**The OpenAI meter says "openai login rejected".**
The provider refused the stored login. Sign in again with pi (the ChatGPT login). See [Troubleshooting](Troubleshooting.md).

**An agent seems stuck at "working" near my limit.**
It may be the quota guard: it waits until the quota window is back instead of failing. Switch the guard off in **Settings > Quota** to let it run now. See [Usage and quota](Usage-and-quota.md).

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
