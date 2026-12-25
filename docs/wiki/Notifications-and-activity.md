# Notifications and activity

> Get a push alert on your phone when the lead agent needs you, silence it when you want, and look back at what you missed.

## What it is

The server can push an alert to your phone when the **lead agent** of a [session](Home.md#session) needs you. The push goes through Apple's and Google's push service, so the phone shows it even when the browser is closed.

Only the [lead agent](Home.md#agent-lead-and-worker) alerts. A lead [pane](Home.md#pane) is an agent pane whose herdr agent name is empty or exactly `lead`. A team has many workers and they finish all the time, so alerts for all of them would be spam.

There are two alerts: **Needs your input** (`blocked`) and **Finished, waiting for you** (`finished`). Every alert, and every one that was held back, is written to a small **activity log**. The log is not a screen of its own any more: its alerts show as markers on the lead's row of the [Activity](Work-timeline.md) page (the work timeline).

The alerts themselves are switched on in the settings panel: on a phone it is a sheet with the five tabs **Appearance**, **Alerts**, **Quota**, **Replies** and **System health**, and the **Alerts** tab holds the switch for the lead agent.

![The settings panel on a phone with the five tabs Appearance, Alerts, Quota, Replies and System health: the Alerts tab is open, with the row Alerts for the lead agent, the snooze buttons, the wait before alerting chips and the quiet hours row](../screenshots/phone-settings.png)

## How to use it

**Switch alerts on (per device)**

1. Open the app on the phone. On an iPhone it must be the Home Screen app (see [First login and the phone app](First-login-and-phone.md)).
2. Open **Settings > Alerts**, row **Alerts for the lead agent**, and tap **Alerts**. Allow the permission prompt.
3. The row now says "On" and shows **Send test notification**. Tap it: a real push goes to this device.
4. Tapping an alert opens the app at that session's [Team room](Team-room.md). See **Tap a push** below.

**Tap a push**

1. Tap the alert. The app opens the [Team room](Team-room.md) of that session with the agent's reply field focused (on a phone: the full-screen agent drawer on its Conversation tab, with the message field focused).
2. A **blocked** agent gets its drawer only, with no message field: a reply would answer a permission prompt blind. Use **Open live terminal** and **Take control** there.
3. The tap sends nothing. Only the ids of the session, the tab and the pane travel with it.
4. If the pane is gone or is a plain shell, nothing opens. If the session does not show up within 20 seconds, the tap is forgotten.

**Choose how long to wait before an alert**

1. On the same **Alerts** tab, row **Wait before alerting**, pick **Right away**, **1 min**, **2 min** (default), **5 min**, **10 min** or **15 min**.
2. This is one server setting for all your devices.
3. Row **What happens next** shows two lines for right now: what the server would do if the lead asked for input now, and if it finished now with no worker working. They come from the snooze, quiet hours and wait chosen above: each line says **an alert right away**, **an alert after N min**, **no alert, alerts are snoozed** or **no alert, that is inside quiet hours** (snooze and quiet hours are judged at the time the alert would be sent). If alerts are not on for this device it says so above them. The note below says nothing is sent while you are looking at that tab, or right after the same alert.

**Snooze alerts**

1. Row **Snooze alerts**, right under the alerts switch (the one you want quickly): tap **1 h** or **Until 07:00** (the next 07:00 in your own local time). **Cancel** ends it.
2. The top bar of **every** device shows "Alerts snoozed until 14:32".

**Set quiet hours**

1. On the same tab, row **Quiet hours**: turn the switch on and set **From** and **To**. The window can be at most **16 hours** long. The default is 22:00 to 07:00, off.
2. While it applies the top bar shows "Quiet hours now". A tap on either indicator opens **Settings > Alerts**.

**Look back at what you missed**

1. Open the [Activity](Work-timeline.md) page (sidebar **Activity**), then choose the **Timeline** view as described there. A diamond on the lead's row marks each alert: orange for **Needs your input**, green for **Finished, waiting for you**.
2. The markers cover the last **500** alerts. The older feed screen with its **clear all** chip is gone; the log itself is still kept and still backed up.

## Good to know

**What triggers an alert**

- **"Finished, waiting for you"** waits for the whole team to be quiet: the lead has finished **and** no worker of that session is still working. A worker that is blocked does not hold it back. The **"Needs your input"** alert of the lead is not delayed and ignores the workers. A session without workers behaves the same way.
- In practice, mostly **Finished** fires: a pi lead has no approval-style prompt, so a lead that waits for your answer reports `idle` or `done`. You get one alert per reply while you are not using the app on that tab; with workers, one per finished piece of work.
- **No alert while you are there.** The browser tells the server which tab it shows, but only while the page is visible, focused and you touched it in the last 60 seconds. A report older than 45 seconds counts as gone.
- **Numbers.** A 3 second debounce for a blocked alert and for **Right away**. The finished alert waits the delay you chose, counted from the moment the team became quiet. A worker starting again, or you answering the lead, cancels the wait; when the team is quiet again the full delay starts over. A changed delay applies from the next finish, and a restart of the service drops a running wait. Also: a 30 second cooldown per pane, 30 alerts per minute in total.

**Requirements and setup**

- **HTTPS** is required. Push does not work over plain `http://`.
- **iOS 16.4 or newer**, and the app **added to the Home Screen** and opened from there. A Safari tab cannot receive pushes; the row says "Add herdr to your Home Screen first, then open it from there."
- **The app never re-subscribes by itself.** If alerts stop (iOS can delete subscriptions silently) the row shows "Off" and one tap fixes it. That is deliberate: an automatic re-subscribe would undo a "log out all browsers" or a removed device.
- If the row says "Push is not set up on the server", the server needs an `https:` entry in `allowedOrigins` or a `pushSubject`. If it says "Notifications are blocked for herdr", allow them in the system or browser settings.
- `pushSubject` is the contact address in the push signature; it goes to Apple and Google. The default is the first `https:` entry of `allowedOrigins`, never your personal mail address. If Apple rejects an `https:` subject (`BadJwtToken`), set it to a `mailto:` address.

**Privacy**

- The text is fixed ("Needs your input", "Finished, waiting for you"), the title is the session name, and nothing else is sent: no terminal text, no prompt, no pane title, no directory. Push keys and endpoints never reach the [journal](Home.md#journal).
- **A tap carries only ids.** The link of a tapped alert holds the ids of the session, the tab and the pane, nothing else. The tap itself sends nothing: it only opens the room.
- **Ignored sessions.** `alertIgnoreSessions` in `config.json` is a list of session-name prefixes that never alert (default `["webui-test-"]`; `[]` watches everything; at most 20 entries). An ignored session gets no push, no cooldown and no log row. Usage alerts are not affected.
- **Logs.** `journalctl --user -u herdr-webui` shows the journal (the service log); see [Troubleshooting](Troubleshooting.md) if alerts do not arrive.
- **Revoking.** "Log out all browsers" deletes every stored push subscription. `rotate` plus a restart empties the store as well. A device whose endpoint died is removed on the next send that answers 404 or 410.

**Snooze and quiet hours**

- While alerts are quiet, **no push goes to any device**. A suppressed alert is **dropped, not queued**: a lead that finished during the night stays silent at 07:00. The activity log still records it, and the timeline shows it as a marker.
- The time zone is the one of the **device that saved last** (a phone abroad moves the window with it).
- A snooze further than 7 days ahead is stored as "no snooze". "Log out all browsers" clears a standing snooze; quiet hours stay, because they are a setting.
- The **test notification** is never suppressed.
- A device clock that is much wrong can show "Not confirmed" for a snooze, or hide the indicator while the server still mutes.

## The activity log

- **What it lists.** The decisions of the alert paths: a lead that **needs input**, one that **finished**, and **usage alerts**. A row is either **pushed** (handed to the push service; it does not prove a device got it) or **held back: snooze** / **held back: quiet hours**.
- **Where you see it.** Only the **blocked** and **finished** rows of the last 500 events, as markers on the [Activity](Work-timeline.md) page. The Activity screen, its unread count, its **clear all** chip and the dot on the phone's menu button were removed. Usage rows are not shown anywhere in the app now; they stay in the file. The container `.git` warnings are on the [System health](Diagnostics.md) tab.
- **No log without push.** The alert paths exist only when push is configured; without it there are no markers.
- **A bridge for later.** The server still answers `activity.list` and `activity.clear` over the websocket, but no screen in the app sends them. To empty the log, stop the service and remove the file (see the operator notes below).
- A marker of a session you deleted simply stays on its row until it leaves the window.
- **What a stolen login can read:** the last 200 events of any age (session names, when your agents finished, your snooze and quiet-hours schedule), and the same from the markers. The pushes themselves never reach a thief. The remedy is **Log out all browsers**, then change the token.
- **Fake `view` reports can keep rows out:** a client that claims "the owner is looking at that tab" suppresses that alert and its row.

## The app icon badge

- The Home Screen icon only ever shows how many events happened while the app was closed. Opening the app clears it. Held-back events count too.
- The badge is **per device** and needs the notification permission: iOS 16.4 or newer (and the per-app **Badges** switch in iOS Settings). Android and desktop browsers have no or only a partial Badging API; the icon then stays empty.
- After the service is updated, swipe the app away and open it once on each device. The badge starts after that first open.

## Settings

| Setting | Where | Default |
|---|---|---|
| Alerts for the lead agent | Settings > Alerts | off, per device |
| Wait before alerting | same tab | 2 min |
| Snooze alerts | same tab | none |
| Quiet hours | same tab | off, 22:00 to 07:00, at most 16 h |
| `alertIgnoreSessions` | `config.json` | `["webui-test-"]` |
| `pushSubject` | `config.json` | the first `https:` entry of `allowedOrigins` |

Files next to `config.json`: `push.json` (device subscriptions) and `vapid.json` (the key pair), both mode 0600.

## Details for operators

- **The log** is `~/.local/share/herdr-webui/activity/events.jsonl` (directory 0700, file 0600). It holds one JSON line per event, at most 512 bytes: kind, outcome, a running number `seq`, the time and the ids of session, tab and pane. **No terminal text, no paths, no tokens.** The server keeps the last 500 events in memory; the file is rewritten when it grows past 1000 lines.
- **Brakes.** A held-back row is logged at most once per pane and kind per 10 minutes (a usage row once per window), with a global budget of 30 held-back rows per minute and 200 per hour. They stop accidents such as a flapping pane. **They are not a security record**: any program of your user can edit the log or fake a status.
- **One server per home.** A second instance would write its own numbers into the same file; there is no lock yet.
- **If the log is lost,** numbering starts again at 1 and a device whose cursor is above the new number counts every event as new.
- Two cursors per device live in the browser's IndexedDB (`hw-activity`): `badgeSeq` (what the app had seen when last open) and `feedSeq` (what you saw in the feed). `feedSeq` was the cursor of the removed feed screen; it is still kept so that older devices and the log stay compatible.

## See also

- [Usage and quota](Usage-and-quota.md)
- [Replying to agents](Replying-to-agents.md)
- [Settings, palettes and backgrounds](Settings-palettes-and-backgrounds.md)
- [Configuration reference](Configuration-reference.md)
